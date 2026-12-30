import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, open, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { continuationRoute } from './budget.mjs';
import { loadSettings } from './configure.mjs';
import { trustedExecutable, inside, sandboxedVerification, assertVerificationSandbox, safeVerificationFailure, assertUnchangedHead, gitIdentity, assertVisibleIndex } from './security.mjs';

const run = promisify(execFile);
const { values } = parseArgs({ options: {
  plan: { type: 'string' }, config: { type: 'string' }, ledger: { type: 'string' }, state: { type: 'string' },
} });
for (const key of ['plan', 'config', 'ledger', 'state']) if (!values[key]) throw new Error(`Falta --${key}`);
const planFile = path.resolve(values.plan);
const configFile = path.resolve(values.config);
const ledgerFile = path.resolve(values.ledger);
const stateFile = path.resolve(values.state);
const raw = (await readFile(planFile, 'utf8')).replace(/^\uFEFF/, '');
const plan = JSON.parse(raw);
if (plan.approved !== true || plan.checkpoint !== true || !Array.isArray(plan.tasks) || !plan.tasks.length) throw new Error('Se requiere un plan aprobado, con checkpoints locales autorizados y tareas concretas.');
const checkout = await realpath(path.resolve(path.dirname(planFile), plan.checkout));
const workDir = path.dirname(stateFile);
if ([planFile, configFile, ledgerFile, stateFile, workDir].some(file => inside(checkout, file))) throw new Error('Guarda el plan, configuración, ledger y estado fuera del checkout aislado.');
await mkdir(workDir, { recursive: true });
for (const file of [planFile, configFile, ledgerFile, stateFile, workDir]) {
  const resolved = await realpath(file).catch(async error => {
    if (error.code !== 'ENOENT') throw error;
    return path.join(await realpath(path.dirname(file)), path.basename(file));
  });
  if (inside(checkout, resolved)) throw new Error('Un archivo de control resuelve dentro del checkout aislado.');
}
const recordFile = `${stateFile}.metrics.jsonl`;
const config = await loadSettings(configFile, checkout);
if (!config.allowImplementation || config.delegationPercent === 0) throw new Error('La implementación delegada está desactivada.');
const hash = createHash('sha256').update(raw).digest('hex');
const gitExecutable = await trustedExecutable('git', checkout);
const lockFile = `${stateFile}.lock`;
const lock = await open(lockFile, 'wx');
await lock.writeFile(String(process.pid));

const git = args => run(gitExecutable, ['-C', checkout, '-c', 'core.fsmonitor=false', '-c', 'core.ignoreStat=false', ...args], { maxBuffer: 2 * 1024 * 1024 });
const head = async () => (await git(['rev-parse', 'HEAD'])).stdout.trim();
const changes = async () => (await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'])).stdout.split('\0').filter(Boolean).map(entry => entry.slice(3));
const safePath = name => typeof name === 'string' && name && !path.posix.isAbsolute(name) && !path.win32.isAbsolute(name) && !name.includes('\\') && !name.split('/').some(part => part === '..' || part === '.' || part === '.git');
const allowed = (task, file) => task.paths.some(scope => file === scope || file.startsWith(`${scope}/`));
const haveFile = async file => { try { await access(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } };
const script = name => fileURLToPath(new URL(name, import.meta.url));

let state;
async function save() {
  await writeFile(`${stateFile}.tmp`, JSON.stringify(state, null, 2));
  await rename(`${stateFile}.tmp`, stateFile);
}

async function refreshBudget() {
  const result = await run(process.execPath, [script('./budget.mjs'), '--config', configFile, '--ledger', ledgerFile], { timeout: 35000 });
  return JSON.parse(result.stdout);
}

async function verify(task) {
  await assertVerificationSandbox(checkout, planFile);
  try {
    await sandboxedVerification(task.verify.command, task.verify.args, checkout, config.timeoutSeconds * 1000);
    return { ok: true };
  } catch (error) {
    return { ok: false, diagnostic: safeVerificationFailure(error) };
  }
}

async function delegate(task, repair, failure = '') {
  const instructionFile = path.join(workDir, `handoff-${task.id}.txt`);
  await writeFile(instructionFile, `${task.instructions}\nVerificación aprobada: ${JSON.stringify(task.verify)}\n${failure ? `Fallo a reparar:\n${failure}` : ''}`);
  const args = [script('./delegate.mjs'), instructionFile, '--config', configFile, '--budget', ledgerFile, '--cwd', checkout, '--kind', 'implementation', '--complexity', task.complexity ?? 'medium', '--task', task.id, '--record', recordFile, '--continuation'];
  for (const scope of task.paths) args.push('--allow', scope);
  if (task.model) args.push('--model', task.model);
  if (repair) args.push('--repair');
  try {
    const result = await run(process.execPath, args, { maxBuffer: 8 * 1024 * 1024, timeout: (config.timeoutSeconds + 40) * 1000 });
    return JSON.parse(result.stdout);
  } catch (error) {
    try { return JSON.parse(error.stdout); } catch { throw new Error('La ejecución delegada falló antes de emitir métricas.'); }
  }
}

async function local(task) {
  const edits = task.localEdits;
  if (!Array.isArray(edits) || !edits.length) throw new Error('No hay instrucciones locales exactas aprobadas para esta tarea.');
  const schema = { type: 'object', properties: { status: { enum: ['ready', 'blocked'] }, edits: { type: 'array', items: { type: 'object', properties: { file: { type: 'string' }, find: { type: 'string' }, replace: { type: 'string' } }, required: ['file', 'find', 'replace'], additionalProperties: false } } }, required: ['status', 'edits'], additionalProperties: false };
  const start = performance.now();
  const response = await fetch('http://127.0.0.1:11434/api/generate', { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120000), body: JSON.stringify({ model: plan.localModel ?? 'qwen2.5-coder:7b', prompt: `Copy the approved exact replacements into the JSON response with status ready. You may not invent edits or commands. If unclear, return blocked. Approved replacements: ${JSON.stringify(edits)}`, format: schema, stream: false, options: { temperature: 0, num_ctx: 4096, num_predict: 1024, ...(plan.localCpu !== false ? { num_gpu: 0 } : {}) } }) });
  if (!response.ok) throw new Error(`Ollama HTTP ${response.status}`);
  const result = await response.json();
  const proposal = JSON.parse(result.response);
  if (proposal.status !== 'ready' || proposal.edits.length !== edits.length || !edits.every((edit, i) => ['file', 'find', 'replace'].every(key => edit[key] === proposal.edits[i][key]))) throw new Error('Ollama no reprodujo exactamente los pasos aprobados.');
  const pending = new Map();
  for (const { file, find, replace } of edits) {
    if (!safePath(file) || !allowed(task, file) || typeof find !== 'string' || !find || typeof replace !== 'string') throw new Error('Edición local inválida.');
    const target = await realpath(path.join(checkout, file));
    const relative = path.relative(checkout, target);
    const canonical = relative.split(path.sep).join('/');
    if (!inside(checkout, target) || !safePath(canonical) || !allowed(task, canonical)) throw new Error('La ruta local resuelve fuera del alcance aprobado.');
    const content = pending.get(target) ?? await readFile(target, 'utf8');
    if (content.indexOf(find) < 0 || content.indexOf(find) !== content.lastIndexOf(find)) throw new Error('El contenido base no coincide de forma única con el plan.');
    pending.set(target, content.replace(find, () => replace));
  }
  for (const [target, content] of pending) await writeFile(target, content);
  return { status: 'SUCCESS', model: result.model, seconds: Number(((performance.now() - start) / 1000).toFixed(2)), inputTokens: result.prompt_eval_count, outputTokens: result.eval_count };
}

try {
  const root = (await git(['rev-parse', '--show-toplevel'])).stdout.trim();
  if (path.relative(checkout, path.resolve(root)) !== '') throw new Error('Usa la raíz del checkout aislado.');
  try { await git(['symbolic-ref', '-q', 'HEAD']); throw new Error('Usa un worktree aislado con HEAD desvinculado.'); } catch (error) { if (error.code !== 1) throw error; }
  const ids = new Set();
  for (const task of plan.tasks) {
    if (!/^[a-zA-Z0-9_-]+$/.test(task.id) || ids.has(task.id) || typeof task.instructions !== 'string' || !task.instructions.trim() || !Array.isArray(task.paths) || !task.paths.length || !task.paths.every(safePath) || typeof task.verify?.command !== 'string' || !Array.isArray(task.verify.args) || !task.verify.args.every(arg => typeof arg === 'string')) throw new Error('Tarea inválida en el plan.');
    ids.add(task.id);
  }
  state = await haveFile(stateFile) ? JSON.parse(await readFile(stateFile, 'utf8')) : { planHash: hash, head: await head(), completed: [], status: 'ready' };
  if (state.planHash !== hash || state.head !== await head() || (await changes()).length) throw new Error('El plan, checkpoint o checkout cambió; requiere revisión antes de reanudar.');
  const initialIdentity = await gitIdentity(git);
  await assertUnchangedHead(git, state.checkpointIdentity ?? initialIdentity);
  state.checkpointIdentity = initialIdentity;
  if (state.completed.length < plan.tasks.length) await assertVerificationSandbox(checkout, planFile);
  for (const task of plan.tasks) {
    if (state.completed.some(item => item.id === task.id)) continue;
    if (await haveFile(`${stateFile}.stop`)) { state.status = 'paused'; await save(); break; }
    const ledger = await refreshBudget();
    let route = continuationRoute(ledger, config.lastResort, Boolean(task.localEdits?.length));
    if (route === 'pending') { state.status = 'paused'; state.reason = 'Cuotas no disponibles para continuar de forma autorizada'; await save(); break; }
    state.status = 'running'; state.activeTask = task.id; state.activeAgent = route; delete state.reason; await save();
    const taskHead = state.checkpointIdentity;
    await assertUnchangedHead(git, taskHead);
    let result;
    try { result = route === 'antigravity' ? await delegate(task, false) : await local(task); }
    catch (error) {
      await assertUnchangedHead(git, taskHead);
      if (route !== 'ollama' || config.lastResort !== 'antigravity' || (await changes()).length || continuationRoute(await refreshBudget(), 'ollama', false) !== 'antigravity') throw error;
      route = 'antigravity';
      state.activeAgent = route; await save();
      result = await delegate(task, false);
    }
    await assertUnchangedHead(git, taskHead);
    if (result.status === 'HEAD_CHANGED' || !(await changes()).every(file => allowed(task, file))) throw new Error(`Cambios fuera del alcance en ${task.id}; se conserva el checkout.`);
    let verification = await verify(task);
    await assertUnchangedHead(git, taskHead);
    for (let attempt = 0; route === 'antigravity' && !verification.ok && result.status !== 'SCOPE_VIOLATION' && attempt < config.repairAttempts; attempt++) {
      if (continuationRoute(await refreshBudget(), config.lastResort, false) !== 'antigravity') break;
      result = await delegate(task, true, verification.diagnostic);
      await assertUnchangedHead(git, taskHead);
      if (!(await changes()).every(file => allowed(task, file))) throw new Error(`Reparación fuera del alcance en ${task.id}; se conserva el checkout.`);
      verification = await verify(task);
      await assertUnchangedHead(git, taskHead);
    }
    const modified = await changes();
    if (!verification.ok || !['SUCCESS', 'NO_CHANGES'].includes(result.status) || !modified.every(file => allowed(task, file))) throw new Error(`La tarea ${task.id} requiere revisión; se conserva el checkout.`);
    if (modified.length) {
      await assertUnchangedHead(git, taskHead);
      await git(['--literal-pathspecs', 'add', '--', ...modified]);
      const staged = (await git(['diff', '--cached', '--name-only', '-z', '--no-renames'])).stdout.split('\0').filter(Boolean);
      if (!staged.every(file => allowed(task, file))) throw new Error('El índice Git contiene cambios fuera del alcance.');
      await git(['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Agent Budget PoC', '-c', 'user.email=agent-budget-poc@example.invalid', 'commit', '-m', `Checkpoint aprobado: ${task.id}`]);
      const finalIdentity = await gitIdentity(git);
      const parent = (await git(['rev-parse', 'HEAD^'])).stdout.trim();
      const committed = (await git(['diff', '--name-only', '-z', '--no-renames', taskHead.head, finalIdentity.head])).stdout.split('\0').filter(Boolean);
      if (parent !== taskHead.head || finalIdentity.ref !== taskHead.ref || finalIdentity.gitDir !== taskHead.gitDir || finalIdentity.root !== taskHead.root || !committed.every(file => allowed(task, file))) throw new Error('Checkpoint Git inesperado. Se conserva para revisión, sin dar por aceptada la tarea.');
      await assertVisibleIndex(git);
    }
    state.head = await head();
    state.checkpointIdentity = await gitIdentity(git);
    state.completed.push({ id: task.id, agent: route, checkpoint: state.head, verified: true, modified, result: { model: result.model, seconds: result.seconds, usage: result.usage ?? null, inputTokens: result.inputTokens ?? null, outputTokens: result.outputTokens ?? null } });
    delete state.activeTask; delete state.activeAgent;
    state.status = 'running';
    await save();
    console.log(`Completado ${task.id} con ${route}, checkpoint ${state.head}`);
  }
  if (state.completed.length === plan.tasks.length) { state.status = 'completed'; delete state.reason; await save(); }
} catch (error) {
  if (state) { state.status = 'blocked'; state.reason = error.message; await save(); }
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await lock.close();
  await unlink(lockFile);
}
