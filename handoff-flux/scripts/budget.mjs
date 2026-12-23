import { readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadSettings } from './configure.mjs';

const windows = [
  ['codex5hBudget', 'codex', q => q.windowMinutes === 300],
  ['codexWeeklyBudget', 'codex', q => q.windowMinutes === 10080],
  ['antigravityWeeklyBudget', 'antigravity', q => q.window === 'weekly'],
];

export function updateBudget(config, previous, snapshot) {
  const limits = {};
  for (const [key, service, match] of windows) {
    const cap = config[key];
    const quota = snapshot[service]?.quota?.find(match);
    const remaining = quota?.remainingPercent;
    const old = previous?.limits?.[key];
    const observed = typeof remaining === 'number' && Number.isFinite(remaining);
    const hadReading = typeof old?.remaining === 'number';
    const sameWindow = hadReading && old.resetAt === quota?.resetAt;
    const uncertain = Boolean(old?.uncertain || (observed && hadReading && !sameWindow));
    const used = (old?.used ?? 0) + (observed && sameWindow ? Math.max(0, old.remaining - remaining) : 0);
    const unknown = !observed || uncertain;
    limits[key] = { cap, used: Number(used.toFixed(6)), remaining: observed ? remaining : old?.remaining ?? null, resetAt: observed ? quota?.resetAt ?? null : old?.resetAt ?? null, unknown, uncertain,
      state: cap === null ? 'unlimited' : used >= cap ? 'reached' : unknown ? 'unknown' : 'available' };
  }
  return { checkedAt: snapshot.checkedAt, limits, providers: { codex: snapshot.codex?.state, antigravity: snapshot.antigravity?.state }, canDispatch: Object.values(limits).every(item => ['available', 'unlimited'].includes(item.state)) };
}

export function agentState(ledger, service) {
  const entries = windows.filter(([, name]) => name === service).map(([key]) => ledger.limits?.[key]);
  if (ledger.providers?.[service] === 'exhausted' || entries.some(entry => entry?.state === 'reached')) return 'exhausted';
  if (ledger.providers?.[service] !== 'available' || entries.some(entry => entry?.state === 'unknown')) return 'unknown';
  return 'available';
}

export function continuationRoute(ledger, lastResort = 'ollama', hasLocalPlan = true) {
  const codex = agentState(ledger, 'codex');
  const antigravity = agentState(ledger, 'antigravity');
  if (lastResort === 'none' && codex !== 'available') return 'pending';
  if (lastResort === 'antigravity' && codex === 'exhausted' && hasLocalPlan) return 'ollama';
  if (antigravity === 'available') return 'antigravity';
  if (lastResort === 'ollama' && codex === 'exhausted' && antigravity === 'exhausted' && hasLocalPlan) return 'ollama';
  return 'pending';
}

export async function checkBudget(config, ledgerFile, workerOnly = false) {
  const applicable = windows.filter(([, service]) => !workerOnly || service === 'antigravity');
  const enabled = applicable.some(([key]) => config[key] !== null);
  if (workerOnly && !ledgerFile) throw new Error('La continuación requiere una lectura de cuota.');
  if (!enabled && !workerOnly) return;
  if (!ledgerFile) throw new Error('Configura --budget con el archivo de control de cuotas.');
  const ledger = JSON.parse(await readFile(ledgerFile, 'utf8'));
  if (workerOnly && agentState(ledger, 'antigravity') !== 'available') throw new Error('Antigravity no tiene cuota disponible confirmada.');
  for (const [key] of applicable) {
    if (config[key] === null) continue;
    const entry = ledger.limits?.[key];
    if (entry?.cap !== config[key] || entry.unknown || !Number.isFinite(entry.used) || entry.used >= config[key] || entry.remaining <= 0 || (entry.resetAt && Date.parse(entry.resetAt) <= Date.now())) {
      throw new Error(`Presupuesto ${key} alcanzado, desconocido o desactualizado.`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { config: { type: 'string' }, ledger: { type: 'string' }, snapshot: { type: 'string' } } });
  if (!values.ledger) throw new Error('Uso: node budget.mjs --config <config> --ledger <archivo> [--snapshot <lectura-json>]');
  const config = await loadSettings(values.config, process.cwd());
  let previous;
  try { previous = JSON.parse(await readFile(values.ledger, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const snapshot = values.snapshot ? JSON.parse((await readFile(values.snapshot, 'utf8')).replace(/^\uFEFF/, '')) : JSON.parse((await promisify(execFile)(process.execPath, [fileURLToPath(new URL('./status.mjs', import.meta.url))], { timeout: 30000 })).stdout);
  const ledger = updateBudget(config, previous, snapshot);
  await writeFile(values.ledger, JSON.stringify(ledger, null, 2));
  console.log(JSON.stringify(ledger, null, 2));
}
