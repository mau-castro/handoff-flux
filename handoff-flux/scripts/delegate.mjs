import { execFile } from 'node:child_process';
import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { chooseModel, loadSettings } from './configure.mjs';
import { checkBudget } from './budget.mjs';
import { trustedExecutable, gitIdentity, assertVisibleIndex } from './security.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  config: { type: 'string' },
  cwd: { type: 'string' },
  kind: { type: 'string', default: 'review' },
  complexity: { type: 'string' },
  model: { type: 'string' },
  allow: { type: 'string', multiple: true, default: [] },
  effort: { type: 'string' },
  task: { type: 'string' },
  record: { type: 'string' },
  budget: { type: 'string' },
  repair: { type: 'boolean', default: false },
  continuation: { type: 'boolean', default: false },
} });

if (positionals.length !== 1) throw new Error('Uso: node delegate.mjs <instrucciones> [--kind implementation|review] [--complexity low|medium|high]');
if (!['implementation', 'review'].includes(values.kind)) throw new Error('--kind debe ser implementation o review.');
const prompt = await readFile(positionals[0], 'utf8');
if (!prompt.trim()) throw new Error('El archivo no contiene instrucciones.');
const cwd = path.resolve(values.cwd ?? process.cwd());
const config = await loadSettings(values.config, cwd);
await checkBudget(config, values.budget, values.continuation);
const implementation = values.kind === 'implementation';
if (config.delegationPercent === 0) throw new Error('La delegación está desactivada en esta configuración.');
if (implementation && !config.allowImplementation) throw new Error('La implementación delegada está desactivada.');
const complexity = values.complexity ?? (implementation ? 'medium' : 'low');
const model = chooseModel(config, complexity, values.model);
const effort = values.effort === undefined ? null : Number(values.effort);
const taskId = values.task ?? path.basename(positionals[0]);
if (values.repair) {
  if (!implementation || !values.record || !values.task) throw new Error('Una reparación requiere --kind implementation, --task y --record del trabajo original.');
  const entries = (await readFile(values.record, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const prior = entries.filter(entry => entry.task === taskId && entry.kind === 'implementation');
  if (!prior.length || prior.filter(entry => entry.repair).length >= config.repairAttempts) throw new Error('No hay una tarea previa o se alcanzó el límite de reparaciones.');
}
if (effort !== null && (!Number.isFinite(effort) || effort <= 0)) throw new Error('--effort debe ser un número positivo.');

const run = promisify(execFile);
const mode = implementation ? 'auto' : 'plan';
const agyExecutable = await trustedExecutable(process.platform === 'win32' ? 'agy.exe' : 'agy', cwd);
const gitExecutable = implementation ? await trustedExecutable('git', cwd) : null;
const git = args => run(gitExecutable, ['-C', cwd, '-c', 'core.fsmonitor=false', '-c', 'core.ignoreStat=false', ...args]);
let headBefore = null;
const allowedPaths = values.allow.map(item => {
  const normalized = item.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/$/, '');
  if (!normalized || normalized === '.' || path.win32.isAbsolute(normalized) || path.posix.isAbsolute(normalized) || normalized.split('/').includes('..')) {
    throw new Error(`Ruta no permitida: ${item}`);
  }
  return normalized;
});

async function changedPaths() {
  const { stdout } = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']);
  return stdout.split('\0').filter(Boolean).map(entry => entry.slice(3));
}

if (implementation) {
  if (!allowedPaths.length) throw new Error('La implementación requiere --allow con cada archivo o directorio asignado.');
  const { stdout } = await git(['rev-parse', '--show-toplevel']);
  if (path.relative(path.resolve(stdout.trim()), cwd) !== '') throw new Error('Usa la raíz de un worktree Git aislado.');
  const existing = await changedPaths();
  if (existing.length && (!values.repair || existing.some(file => !allowedPaths.some(allowed => file === allowed || file.startsWith(`${allowed}/`))))) throw new Error('El worktree necesita estar limpio, o contener exclusivamente los cambios autorizados de una reparación.');
  if (values.repair && config.repairAttempts === 0) throw new Error('Las reparaciones están desactivadas.');
  await assertVisibleIndex(git);
  headBefore = await gitIdentity(git);
}

const instruction = implementation
  ? `${values.repair ? 'Repara la implementación existente según los fallos indicados.' : 'Implementa la tarea completa en el checkout proporcionado.'} Eres responsable del entregable y de sus pruebas. Modifica exclusivamente estas rutas del checkout: ${allowedPaths.join(', ')}. No hagas commits, pushes, cambios de configuración global ni instalaciones. Ejecuta las verificaciones, corrige tus errores y vuelve a probar hasta ${config.repairAttempts} ciclos de corrección. Entrega únicamente un resumen breve, comandos y resultados de pruebas, y cualquier bloqueo concreto pendiente.\n${prompt}`
  : `Trabaja sobre esta tarea acotada en modo plan. Devuelve una propuesta verificable a Codex.\n${prompt}`;

const start = performance.now();
let result;
let error;
try {
  const { stdout } = await run(agyExecutable, [
    '-p', instruction,
    '--model', model, '--mode', mode, '--sandbox', '--disable-slash-commands',
    ...(implementation ? ['--no-server'] : []),
    '--output-format', 'json', '--print-timeout', `${config.timeoutSeconds}s`,
  ], { cwd, timeout: (config.timeoutSeconds + 20) * 1000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  result = JSON.parse(stdout);
} catch (failure) {
  error = failure.code ?? failure.name;
}

const changes = implementation ? await changedPaths() : [];
const headAfter = implementation ? await gitIdentity(git) : null;
const headChanged = implementation && Object.keys(headBefore).some(key => headBefore[key] !== headAfter[key]);
if (implementation) await assertVisibleIndex(git);
const outsideScope = changes.filter(file => !allowedPaths.some(allowed => file === allowed || file.startsWith(`${allowed}/`)));
const status = headChanged ? 'HEAD_CHANGED' : error ? 'ERROR' : outsideScope.length ? 'SCOPE_VIOLATION'
  : implementation && changes.length === 0 ? 'NO_CHANGES' : result?.status ?? 'ERROR';
const metrics = {
  task: taskId,
  repair: values.repair,
  kind: values.kind,
  complexity,
  effort,
  model,
  mode,
  seconds: Number(((performance.now() - start) / 1000).toFixed(2)),
  usage: result?.usage ?? null,
  providerStatus: result?.status ?? null,
  status,
  changedPaths: changes,
  outsideScope,
  headBefore: headBefore?.head ?? null,
  headAfter: headAfter?.head ?? null,
  error: error ?? null,
};
if (values.record) await appendFile(values.record, `${JSON.stringify(metrics)}\n`, 'utf8');
console.log(JSON.stringify({ ...metrics, response: result?.response ?? null }, null, 2));
if (status !== 'SUCCESS') process.exitCode = 1;
