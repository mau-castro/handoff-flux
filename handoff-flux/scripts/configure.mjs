import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';

const profiles = {
  conservative: { delegationPercent: 25, maxParallel: 1 },
  balanced: { delegationPercent: 60, maxParallel: 2 },
  aggressive: { delegationPercent: 80, maxParallel: 3 },
};

function integer(value, min, max, name) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} debe ser un entero entre ${min} y ${max}.`);
  }
  return value;
}

export function resolveSettings(input = {}) {
  const profile = input.profile ?? 'balanced';
  if (!Object.hasOwn(profiles, profile)) throw new Error(`Perfil desconocido: ${profile}`);
  const config = {
    profile,
    ...profiles[profile],
    allowImplementation: true,
    model: 'adaptive',
    timeoutSeconds: 240,
    codex5hBudget: null,
    codexWeeklyBudget: null,
    antigravityWeeklyBudget: null,
    repairAttempts: 2,
    lastResort: 'ollama',
    ...input,
  };
  integer(config.delegationPercent, 0, 100, 'delegationPercent');
  integer(config.maxParallel, 1, Number.MAX_SAFE_INTEGER, 'maxParallel');
  integer(config.timeoutSeconds, 1, 86400, 'timeoutSeconds');
  integer(config.repairAttempts, 0, 10, 'repairAttempts');
  if (!['ollama', 'antigravity', 'none'].includes(config.lastResort)) throw new Error('lastResort debe ser ollama, antigravity o none.');
  for (const key of ['codex5hBudget', 'codexWeeklyBudget', 'antigravityWeeklyBudget']) {
    if (config[key] !== null && (!Number.isFinite(config[key]) || config[key] < 0 || config[key] > 100)) throw new Error(`${key} debe estar entre 0 y 100 puntos porcentuales o null.`);
  }
  if (typeof config.allowImplementation !== 'boolean') throw new Error('allowImplementation debe ser booleano.');
  if (typeof config.model !== 'string' || !config.model.trim()) throw new Error('model debe ser adaptive o un modelo de agy.');
  return config;
}

export async function loadSettings(file, cwd) {
  try {
    return resolveSettings(JSON.parse((await readFile(file ?? path.join(cwd, '.agent-budget-poc.json'), 'utf8')).replace(/^\uFEFF/, '')));
  } catch (error) {
    if (!file && error.code === 'ENOENT') return resolveSettings();
    throw error;
  }
}

export function chooseModel(config, complexity, requestedModel) {
  if (!['low', 'medium', 'high'].includes(complexity)) throw new Error('complexity debe ser low, medium o high.');
  if (requestedModel) return requestedModel;
  if (config.model !== 'adaptive') return config.model;
  return `gemini-helium-${complexity === 'low' ? 'low' : 'medium'}`;
}

export async function guidedSettings(current, ask, say = console.log) {
  async function prompt(label, defaultValue, parse, valid) {
    for (;;) {
      const raw = (await ask(`${label} [${defaultValue}]: `)).trim();
      const value = raw ? parse(raw) : defaultValue;
      if (valid(value)) return value;
      say('Valor inválido. Elige una de las posibilidades indicadas.');
    }
  }
  const start = resolveSettings(current);
  say('HandoffFlux — configuración guiada. Enter conserva el valor indicado.');
  const profile = await prompt('Perfil (conservative 25%, balanced 60%, aggressive 80%)', start.profile, String, value => Object.hasOwn(profiles, value));
  const defaults = profile === start.profile ? start : { ...start, ...profiles[profile] };
  const int = (label, value, min, max) => prompt(label, value, Number, n => Number.isInteger(n) && n >= min && n <= max);
  const delegationPercent = await int('Porcentaje objetivo de implementación delegada (0–100)', defaults.delegationPercent, 0, 100);
  const maxParallel = await int('Delegaciones simultáneas', defaults.maxParallel, 1, Number.MAX_SAFE_INTEGER);
  const allowImplementation = await prompt('¿Permitir implementar? (true/false)', defaults.allowImplementation, text => text === 'true' ? true : text === 'false' ? false : null, value => typeof value === 'boolean');
  const model = await prompt('Modelo (adaptive o ID de agy, p. ej. gemini-helium-medium)', defaults.model, String, value => Boolean(value));
  const budget = async (label, cap) => {
    const value = await prompt(`${label} (puntos porcentuales 0–100, off sin límite)`, cap ?? 'off', text => text === 'off' ? 'off' : Number(text), n => n === 'off' || (Number.isFinite(n) && n >= 0 && n <= 100));
    return value === 'off' ? null : value;
  };
  const codex5hBudget = await budget('Presupuesto Codex en 5 horas', defaults.codex5hBudget);
  const codexWeeklyBudget = await budget('Presupuesto Codex semanal', defaults.codexWeeklyBudget);
  const antigravityWeeklyBudget = await budget('Presupuesto Antigravity semanal', defaults.antigravityWeeklyBudget);
  const repairAttempts = await int('Reparaciones adicionales por entrega (0–10)', defaults.repairAttempts, 0, 10);
  const timeoutSeconds = await int('Tiempo máximo de cada ejecución, segundos (1–86400)', defaults.timeoutSeconds, 1, 86400);
  say('Último recurso al agotar Codex: ollama = Antigravity primero, Ollama al agotarse ambas cuotas; antigravity = Ollama primero si hay pasos locales exactos, Antigravity si no puede; none = pausar.');
  const lastResort = await prompt('Último recurso (ollama/antigravity/none)', defaults.lastResort, String, value => ['ollama', 'antigravity', 'none'].includes(value));
  return resolveSettings({ profile, delegationPercent, maxParallel, allowImplementation, model, codex5hBudget, codexWeeklyBudget, antigravityWeeklyBudget, repairAttempts, timeoutSeconds, lastResort });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: {
    profile: { type: 'string' },
    delegation: { type: 'string' },
    parallel: { type: 'string' },
    implementation: { type: 'string' },
    model: { type: 'string' },
    timeout: { type: 'string' },
    'codex-5h': { type: 'string' },
    'codex-weekly': { type: 'string' },
    'antigravity-weekly': { type: 'string' },
    repairs: { type: 'string' },
    'last-resort': { type: 'string' },
    wizard: { type: 'boolean', default: false },
    output: { type: 'string' },
  } });
  const overrides = {};
  if (values.profile) overrides.profile = values.profile;
  if (values.delegation !== undefined) overrides.delegationPercent = Number(values.delegation);
  if (values.parallel !== undefined) overrides.maxParallel = Number(values.parallel);
  if (values.implementation !== undefined) {
    if (!['true', 'false'].includes(values.implementation)) throw new Error('--implementation debe ser true o false.');
    overrides.allowImplementation = values.implementation === 'true';
  }
  if (values.model) overrides.model = values.model;
  if (values.timeout !== undefined) overrides.timeoutSeconds = Number(values.timeout);
  if (values.repairs !== undefined) overrides.repairAttempts = Number(values.repairs);
  if (values['last-resort']) overrides.lastResort = values['last-resort'];
  for (const [option, key] of [['codex-5h', 'codex5hBudget'], ['codex-weekly', 'codexWeeklyBudget'], ['antigravity-weekly', 'antigravityWeeklyBudget']]) {
    if (values[option] !== undefined) overrides[key] = values[option] === 'off' ? null : Number(values[option]);
  }
  let current = {};
  if (values.output) {
    try {
      current = JSON.parse((await readFile(values.output, 'utf8')).replace(/^\uFEFF/, ''));
      resolveSettings(current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (overrides.profile && overrides.profile !== current.profile) {
    delete current.delegationPercent;
    delete current.maxParallel;
  }
  let config = resolveSettings({ ...current, ...overrides });
  if (values.wizard) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { config = await guidedSettings(config, question => rl.question(question)); }
    finally { rl.close(); }
  }
  const json = JSON.stringify(config, null, 2);
  if (values.output) await writeFile(values.output, `${json}\n`);
  console.log(json);
}
