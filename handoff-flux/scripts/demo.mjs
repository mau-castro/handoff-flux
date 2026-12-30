import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { trustedExecutable } from './security.mjs';

const run = promisify(execFile);
const dirOption = process.argv.indexOf('--dir');
const demo = dirOption >= 0 && process.argv[dirOption + 1]
  ? path.resolve(process.argv[dirOption + 1])
  : await mkdtemp(path.join(os.tmpdir(), 'agent-budget-poc-'));
const sourceFile = 'slug.mjs';
const originalLine = 'return text.trim().toLowerCase().replaceAll(" ", "-");';
const original = `export function slug(text) {\n  ${originalLine}\n}\n`;
const accepted = new Set([
  'return text.trim().toLowerCase().replace(/\\s+/g, "-");',
  "return text.trim().toLowerCase().replace(/\\s+/g, '-');",
  'return text.trim().toLowerCase().replaceAll(/\\s+/g, "-");',
  "return text.trim().toLowerCase().replaceAll(/\\s+/g, '-');",
]);

const handoff = {
  id: 'fix-slug-whitespace',
  author: 'Codex',
  approved: true,
  risk: 'low',
  allowedFile: sourceFile,
  currentLine: originalLine,
  approvedReplacement: 'return text.trim().toLowerCase().replace(/\\s+/g, "-");',
  instructions: [
    'Corrige la función para sustituir cada secuencia de espacios en blanco por un solo guion.',
    'Conserva trim() y toLowerCase(). Usa una expresión regular global de espacios en blanco.',
    'Devuelve únicamente la línea return nueva, sin modificar otras líneas.',
    'Si no puedes cumplir este plan, devuelve blocked.',
  ],
  verification: ['Espacios consecutivos', 'Tabuladores y saltos de línea', 'Recorte y minúsculas'],
};

const schema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['ready', 'blocked'] },
    file: { type: 'string' },
    replacement: { type: 'string' },
  },
  required: ['status', 'file', 'replacement'],
  additionalProperties: false,
};

function selectAgent(quotas, task, prepared) {
  if (quotas.codex === 'available' && task === 'complex') return 'codex';
  if (quotas.antigravity === 'available' && task === 'simple') return 'antigravity';
  if (quotas.codex === 'available') return 'codex';
  if (quotas.antigravity === 'available') return 'pending-review';
  if (quotas.codex === 'exhausted' && quotas.antigravity === 'exhausted' &&
      prepared?.approved === true && prepared.risk === 'low' && task === 'simple') {
    return 'ollama';
  }
  return 'pending';
}

function proposalPrompt(prepared) {
  return `You are an execution worker. The coordinator already planned and approved this edit. Return a JSON object with status ready, file equal to allowedFile, and replacement equal to approvedReplacement if those instructions are clear. The coordinator will apply the edit and run the checks. You do not need to edit files yourself. If the plan is incomplete use status blocked.\n${JSON.stringify(prepared)}`;
}

async function applyAndVerify(candidate, targetDir) {
  await mkdir(targetDir, { recursive: true });
  const target = path.join(targetDir, sourceFile);
  await writeFile(target, original);
  const replacement = candidate?.replacement?.trim();
  if (candidate?.status !== 'ready' || candidate.file !== sourceFile || !accepted.has(replacement)) {
    return { applied: false, verified: false, status: 'blocked' };
  }
  await writeFile(target, original.replace(originalLine, replacement));
  const { slug } = await import(`${pathToFileURL(target).href}?run=${Date.now()}`);
  assert.equal(slug('  Hola    Mundo  '), 'hola-mundo');
  assert.equal(slug('Uno\tDos\nTres'), 'uno-dos-tres');
  assert.equal(slug('Ya-Bien'), 'ya-bien');
  assert.equal(slug('   '), '');
  return { applied: true, verified: true, checks: 4, replacement };
}

async function queryOllama(prepared) {
  const start = performance.now();
  const response = await fetch('http://127.0.0.1:11434/api/generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'qwen2.5-coder:7b',
      prompt: proposalPrompt(prepared),
      format: schema,
      stream: false,
      options: { temperature: 0, num_ctx: 2048, num_predict: 150,
        ...(process.argv.includes('--cpu') ? { num_gpu: 0 } : {}) },
      keep_alive: '2m',
    }),
    signal: AbortSignal.timeout(90000),
  });
  if (!response.ok) throw new Error(`Ollama HTTP ${response.status}: ${(await response.json()).error}`);
  const result = await response.json();
  return {
    candidate: JSON.parse(result.response),
    model: result.model,
    seconds: Number(((performance.now() - start) / 1000).toFixed(2)),
    loadSeconds: Number(((result.load_duration ?? 0) / 1e9).toFixed(2)),
    inputTokens: result.prompt_eval_count,
    outputTokens: result.eval_count,
  };
}

async function queryAntigravity(prepared, schemaFile, targetDir) {
  await mkdir(targetDir, { recursive: true });
  const start = performance.now();
  const executable = await trustedExecutable(process.platform === 'win32' ? 'agy.exe' : 'agy', targetDir);
  const result = await run(executable, [
    '-p', proposalPrompt(prepared),
    '--model', 'gemini-helium-low',
    '--mode', 'plan',
    '--sandbox',
    '--disable-slash-commands',
    '--output-format', 'json',
    '--json-schema', schemaFile,
    '--print-timeout', '60s',
  ], { cwd: targetDir, timeout: 80000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
  const parsed = JSON.parse(result.stdout);
  const candidate = parsed.structured_output ?? (typeof parsed.response === 'string' ? JSON.parse(parsed.response) : parsed.response);
  return {
    candidate,
    model: 'gemini-helium-low',
    seconds: Number(((performance.now() - start) / 1000).toFixed(2)),
    usage: parsed.usage ?? null,
  };
}

await mkdir(demo, { recursive: true });
const handoffFile = path.join(demo, 'handoff.json');
const schemaFile = path.join(demo, 'response-schema.json');
await writeFile(handoffFile, JSON.stringify(handoff, null, 2));
await writeFile(schemaFile, JSON.stringify(schema, null, 2));
const prepared = JSON.parse(await readFile(handoffFile, 'utf8'));

// The quotas are simulated to exercise the router without exhausting accounts.
const scenarios = [
  { name: 'Ambas cuotas disponibles, tarea compleja', codex: 'available', antigravity: 'available', task: 'complex', expected: 'codex' },
  { name: 'Ambas cuotas disponibles, tarea sencilla', codex: 'available', antigravity: 'available', task: 'simple', expected: 'antigravity' },
  { name: 'Solo Codex agotado', codex: 'exhausted', antigravity: 'available', task: 'simple', expected: 'antigravity' },
  { name: 'Solo Antigravity agotado', codex: 'available', antigravity: 'exhausted', task: 'simple', expected: 'codex' },
  { name: 'Ambos agotados, plan aprobado', codex: 'exhausted', antigravity: 'exhausted', task: 'simple', expected: 'ollama' },
  { name: 'Ambos agotados, sin plan', codex: 'exhausted', antigravity: 'exhausted', task: 'simple', noPlan: true, expected: 'pending' },
  { name: 'Cuota desconocida', codex: 'unknown', antigravity: 'exhausted', task: 'simple', expected: 'pending' },
  { name: 'Ambos agotados, tarea compleja', codex: 'exhausted', antigravity: 'exhausted', task: 'complex', expected: 'pending' },
];

const routing = scenarios.map(scenario => {
  const selected = selectAgent(scenario, scenario.task, scenario.noPlan ? null : prepared);
  assert.equal(selected, scenario.expected, scenario.name);
  return { name: scenario.name, selected, passed: true };
});
console.log('Rutas verificadas:', routing.length);

const invalid = await applyAndVerify({ status: 'ready', file: '../otro.mjs', replacement: 'return 42;' }, path.join(demo, 'blocked'));
assert.equal(invalid.applied, false);
console.log('Cambio no autorizado: bloqueado.');

let antigravity = { status: 'not-requested' };
if (process.argv.includes('--google')) {
  console.log('Probando delegación real a Antigravity con una tarea de ejemplo.');
  try {
    const result = await queryAntigravity(prepared, schemaFile, path.join(demo, 'google-sandbox'));
    const verification = await applyAndVerify(result.candidate, path.join(demo, 'google-result'));
    antigravity = { ...result, ...verification };
    console.log('Antigravity:', antigravity);
  } catch (error) {
    antigravity = { status: 'failed', message: error.code ?? error.name };
    console.log('Antigravity:', antigravity);
  }
}

console.log('Simulando ambas cuotas agotadas. Ejecutando Ollama con el plan guardado.');
const actualRoute = selectAgent({ codex: 'exhausted', antigravity: 'exhausted' }, 'simple', prepared);
assert.equal(actualRoute, 'ollama');
const localResult = await queryOllama(prepared);
const verification = await applyAndVerify(localResult.candidate, path.join(demo, 'local-result'));
const ollama = { ...localResult, ...verification };
console.log('Ollama:', ollama);

const report = { quotasSimulated: true, routing, invalidChangeBlocked: !invalid.applied, antigravity, ollama };
const reportPath = path.join(demo, 'resultado.json');
await writeFile(reportPath, JSON.stringify(report, null, 2));
console.log('Informe:', reportPath);
assert.equal(verification.verified, true, 'La propuesta de Ollama no pasó la validación.');
console.log('Prueba completa.');
