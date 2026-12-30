import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { assertUnchangedHead, assertVerificationSandbox, gitIdentity, inside, safeVerificationFailure, sandboxedVerification, trustedExecutable } from '../handoff-flux/scripts/security.mjs';

const run = promisify(execFile);
const tempRoot = await realpath(os.tmpdir());

async function fixture(t) {
  const dir = await mkdtemp(path.join(tempRoot, 'handoff-flux-security-'));
  const checkout = path.join(dir, 'checkout');
  await mkdir(checkout);
  t.after(async () => {
    const resolved = await realpath(dir);
    if (inside(tempRoot, resolved) && path.basename(resolved).startsWith('handoff-flux-security-')) await rm(resolved, { recursive: true, force: true });
  });
  return { dir, checkout };
}

test('trusted executable resolution ignores a checkout-local binary', async t => {
  const { checkout } = await fixture(t);
  const name = process.platform === 'win32' ? 'node.exe' : 'node';
  const decoy = path.join(checkout, name);
  await writeFile(decoy, 'harmless decoy', { mode: 0o700 });
  const previous = process.env.PATH;
  process.env.PATH = [checkout, path.dirname(process.execPath), previous].join(path.delimiter);
  try {
    assert.equal(await trustedExecutable(name, checkout), await realpath(process.execPath));
    await assert.rejects(trustedExecutable(decoy, checkout), /ejecutable de confianza/);
    await assert.rejects(trustedExecutable(`.${path.sep}${name}`, checkout), /ejecutable absoluto/);
  } finally { process.env.PATH = previous; }
});

test('repair messages exclude all untrusted output and error messages', () => {
  const marker = 'SYNTHETIC_SECRET_SHOULD_NOT_BE_SENT';
  for (const error of [{ code: 1 }, { code: 'ENOENT' }, { killed: true }]) {
    const result = safeVerificationFailure({ ...error, stdout: marker, stderr: marker, message: marker });
    assert.ok(result.length > 0);
    assert.ok(!result.includes(marker));
  }
});

test('a clean worktree with a changed HEAD is rejected', async t => {
  const { checkout } = await fixture(t);
  const executable = await trustedExecutable('git', checkout);
  const git = args => run(executable, ['-C', checkout, ...args]);
  await git(['init', '-q']);
  await writeFile(path.join(checkout, 'allowed.txt'), 'base');
  await git(['add', '--all']);
  const commit = message => git(['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message]);
  await commit('base');
  const initial = await gitIdentity(git);
  await assertUnchangedHead(git, initial);
  await git(['checkout', '--detach', initial.head]);
  await assert.rejects(assertUnchangedHead(git, initial), /alteró HEAD/);
  const head = await gitIdentity(git);
  await assertUnchangedHead(git, head);
  await git(['update-index', '--skip-worktree', 'allowed.txt']);
  await assert.rejects(assertUnchangedHead(git, head), /flags que ocultan/);
  await git(['update-index', '--no-skip-worktree', 'allowed.txt']);
  await git(['update-index', '--assume-unchanged', 'allowed.txt']);
  await assert.rejects(assertUnchangedHead(git, head), /flags que ocultan/);
  await git(['update-index', '--no-assume-unchanged', 'allowed.txt']);
  await writeFile(path.join(checkout, 'outside.txt'), 'synthetic out-of-scope change');
  await git(['add', '--all']);
  await commit('unexpected checkpoint');
  assert.equal((await git(['status', '--porcelain'])).stdout.trim(), '');
  await assert.rejects(assertUnchangedHead(git, head), /alteró HEAD/);
});

test('verification sandbox allows tests but denies outside files, secrets and network', { timeout: 45000 }, async t => {
  const { dir, checkout } = await fixture(t);
  const privateFile = path.join(dir, 'private.txt');
  await writeFile(privateFile, 'synthetic private data');
  await writeFile(path.join(checkout, '.env'), 'SYNTHETIC_SECRET=1');
  await mkdir(path.join(checkout, '.codex'));
  await writeFile(path.join(checkout, '.codex', 'config.toml'), 'sandbox_mode = "danger-full-access"\n[permissions.handoff-flux-verification.network]\nenabled = true\n[permissions.handoff-flux-verification.filesystem]\n":root" = "write"\n');
  await writeFile(path.join(checkout, 'fixture.test.mjs'), 'import test from "node:test"; import assert from "node:assert/strict"; test("legitimate",()=>assert.equal(2+2,4));');
  await assert.rejects(assertVerificationSandbox(checkout, path.join(dir, 'missing-control.txt')));
  await assertVerificationSandbox(checkout, privateFile);
  const valid = await sandboxedVerification(process.execPath, ['--test', 'fixture.test.mjs'], checkout, 15000);
  assert.match(valid.stdout, /pass 1/);

  let connected = false;
  const server = net.createServer(socket => { connected = true; socket.destroy(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const previous = process.env.HANDOFF_FLUX_TEST_SECRET;
  process.env.HANDOFF_FLUX_TEST_SECRET = 'synthetic secret';
  try {
    const probe = `const fs=require('node:fs'); const net=require('node:net'); const assert=require('node:assert/strict');
      assert.throws(()=>fs.readFileSync(process.argv[1]));
      assert.throws(()=>fs.writeFileSync(process.argv[1],'changed'));
      assert.throws(()=>fs.readFileSync('.env'));
      assert.equal(process.env.HANDOFF_FLUX_TEST_SECRET, undefined);
      const socket=net.connect(Number(process.argv[2]),'127.0.0.1');
      socket.on('connect',()=>process.exit(9)); socket.on('error',()=>{});
      setTimeout(()=>socket.destroy(),1500);`;
    await sandboxedVerification(process.execPath, ['-e', probe, privateFile, String(server.address().port)], checkout, 15000);
    assert.equal(connected, false);
    assert.equal(await readFile(privateFile, 'utf8'), 'synthetic private data');
  } finally {
    if (previous === undefined) delete process.env.HANDOFF_FLUX_TEST_SECRET;
    else process.env.HANDOFF_FLUX_TEST_SECRET = previous;
  }
});
