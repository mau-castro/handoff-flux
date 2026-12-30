import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { trustedExecutable } from './security.mjs';

const run = promisify(execFile);
const windows = process.platform === 'win32';

async function codexLimits() {
  const executable = await trustedExecutable(windows ? 'codex.exe' : 'codex');
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['app-server', '--stdio'], {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    });
    const lines = createInterface({ input: child.stdout });
    const timer = setTimeout(() => finish(new Error('timeout')), 15000);
    let done = false;
    function finish(error, result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.kill();
      if (error) reject(error);
      else resolve(result);
    }
    function send(message) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    }
    child.on('error', finish);
    child.stdin.on('error', finish);
    child.on('exit', () => finish(new Error('Codex app server cerrado')));
    lines.on('line', line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id === 0) {
        if (message.error) return finish(new Error('Error de inicialización'));
        send({ method: 'initialized', params: {} });
        send({ method: 'account/rateLimits/read', id: 1 });
      }
      if (message.id === 1) {
        if (message.error) return finish(new Error('Cuota no accesible'));
        finish(null, message.result);
      }
    });
    send({ method: 'initialize', id: 0, params: {
      clientInfo: { name: 'agent_budget_poc', title: 'Agent Budget PoC', version: '0.1.0' },
    } });
  });
}

async function codexStatus() {
  const result = await codexLimits();
  const bucket = result.rateLimitsByLimitId?.codex ?? result.rateLimits;
  const quota = [bucket?.primary, bucket?.secondary].filter(Boolean).map(limit => ({
    remainingPercent: typeof limit.usedPercent === 'number' ? 100 - limit.usedPercent : null,
    windowMinutes: limit.windowDurationMins ?? null,
    resetAt: limit.resetsAt ? new Date(limit.resetsAt * 1000).toISOString() : null,
  }));
  return { state: classify(quota), quota };
}

async function antigravityStatus() {
  const executable = await trustedExecutable(windows ? 'agy.exe' : 'agy');
  const { stdout } = await run(executable, ['-p', '/usage', '--output-format', 'json', '--print-timeout', '15s'], {
    timeout: 20000, maxBuffer: 1024 * 1024, windowsHide: true,
  });
  const result = JSON.parse(stdout);
  const group = result.command?.data?.groups?.find(group => group.name.includes('Gemini'));
  const quota = (group?.buckets ?? []).map(bucket => ({
    remainingPercent: typeof bucket.remaining_fraction === 'number' ? bucket.remaining_fraction * 100 : null,
    window: bucket.window ?? null,
    resetAt: bucket.reset_time ?? null,
  }));
  return { state: classify(quota), quota };
}

function classify(quota) {
  if (quota.some(window => window.remainingPercent !== null && window.remainingPercent <= 0)) return 'exhausted';
  if (quota.length && quota.every(window => window.remainingPercent !== null)) return 'available';
  return 'unknown';
}

function safeResult(result) {
  return result.status === 'fulfilled' ? result.value : { state: 'unknown', reason: result.reason.message };
}

const [codex, antigravity] = await Promise.allSettled([codexStatus(), antigravityStatus()]);
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), codex: safeResult(codex), antigravity: safeResult(antigravity) }, null, 2));
