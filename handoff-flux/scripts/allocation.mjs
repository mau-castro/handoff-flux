import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { loadSettings } from './configure.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  config: { type: 'string' },
} });
if (positionals.length !== 1) throw new Error('Uso: node allocation.mjs <plan.json> [--config <config.json>]');
const config = await loadSettings(values.config, process.cwd());
const tasks = JSON.parse((await readFile(positionals[0], 'utf8')).replace(/^\uFEFF/, ''));
if (!Array.isArray(tasks)) throw new Error('El plan debe ser un array de entregables.');

let total = 0;
let delegated = 0;
let completed = 0;
let delegatedAccepted = 0;
let reviews = 0;
const ids = new Set();

for (const task of tasks) {
  if (typeof task.id !== 'string' || !task.id || ids.has(task.id)) throw new Error('Cada entregable requiere un id único.');
  ids.add(task.id);
  if (task.kind === 'review') {
    reviews += 1;
    continue;
  }
  if (task.kind !== 'implementation') throw new Error(`Tipo de entregable inválido: ${task.id}`);
  if (!['codex', 'antigravity'].includes(task.owner)) throw new Error(`Propietario inválido: ${task.id}`);
  const effort = task.effort;
  const accepted = task.completedEffort ?? 0;
  const acceptedByDelegate = task.delegatedAcceptedEffort ?? 0;
  if (!Number.isFinite(effort) || effort <= 0 || !Number.isFinite(accepted) || accepted < 0 || accepted > effort ||
      !Number.isFinite(acceptedByDelegate) || acceptedByDelegate < 0 || acceptedByDelegate > accepted) {
    throw new Error(`Esfuerzo inválido para ${task.id}.`);
  }
  total += effort;
  if (task.owner === 'antigravity') delegated += effort;
  completed += accepted;
  delegatedAccepted += acceptedByDelegate;
}

const percent = (part, whole) => whole > 0 ? Math.round(part / whole * 1000) / 10 : null;
const target = config.allowImplementation ? config.delegationPercent : 0;
const planned = percent(delegated, total);
console.log(JSON.stringify({
  targetDelegationPercent: target,
  plannedDelegationPercent: planned,
  targetGapPercentagePoints: planned === null ? null : Math.max(0, target - planned),
  implementationEffort: total,
  plannedDelegatedEffort: delegated,
  completedEffort: completed,
  acceptedDelegatedEffort: delegatedAccepted,
  acceptedDelegationPercent: percent(delegatedAccepted, completed),
  completionPercent: percent(completed, total),
  reviewTasks: reviews,
}, null, 2));
