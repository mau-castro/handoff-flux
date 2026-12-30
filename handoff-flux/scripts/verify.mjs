import path from 'node:path';
import { parseArgs } from 'node:util';
import { assertVerificationSandbox, sandboxedVerification, safeVerificationFailure } from './security.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  cwd: { type: 'string' },
  control: { type: 'string' },
  timeout: { type: 'string', default: '240' },
} });
if (!values.cwd || !values.control || !positionals.length) throw new Error('Uso: node verify.mjs --cwd <checkout> --control <archivo fuera del checkout> [--timeout segundos] -- <ejecutable> [args]');
const timeout = Number(values.timeout);
if (!Number.isInteger(timeout) || timeout < 1 || timeout > 86400) throw new Error('Tiempo de verificación inválido.');
const checkout = path.resolve(values.cwd);
await assertVerificationSandbox(checkout, path.resolve(values.control));
try {
  await sandboxedVerification(positionals[0], positionals.slice(1), checkout, timeout * 1000);
  console.log(JSON.stringify({ status: 'SUCCESS', verification: 'isolated' }));
} catch (error) {
  console.log(JSON.stringify({ status: 'FAILED', verification: 'isolated', diagnostic: safeVerificationFailure(error) }));
  process.exitCode = 1;
}
