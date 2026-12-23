import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  plan: { type: 'string' }, config: { type: 'string' }, ledger: { type: 'string' }, state: { type: 'string' },
} });
const args = [fileURLToPath(new URL('./supervise.mjs', import.meta.url))];
for (const key of ['plan', 'config', 'ledger', 'state']) {
  if (!values[key]) throw new Error(`Falta --${key}`);
  args.push(`--${key}`, path.resolve(values[key]));
}
const state = path.resolve(values.state);
await mkdir(path.dirname(state), { recursive: true });
const log = `${state}.log`;
const file = await open(log, 'a');
try {
  const child = spawn(process.execPath, args, { detached: true, windowsHide: true, stdio: ['ignore', file.fd, file.fd] });
  await once(child, 'spawn');
  child.unref();
  console.log(JSON.stringify({ pid: child.pid, state, log, pauseFile: `${state}.stop` }, null, 2));
} finally { await file.close(); }
