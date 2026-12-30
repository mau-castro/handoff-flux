import { execFile } from 'node:child_process';
import { access, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const windows = process.platform === 'win32';

export function inside(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

export async function trustedExecutable(command, checkout = process.cwd()) {
  if (typeof command !== 'string' || !command || command.includes('\0')) throw new Error('Comando inválido.');
  const root = await realpath(checkout);
  const absolute = path.isAbsolute(command);
  if (!absolute && (command.includes('/') || command.includes('\\') || command.includes(':'))) throw new Error('Usa un ejecutable absoluto de confianza o un nombre de PATH.');
  const names = windows && !path.extname(command) ? [`${command}.exe`] : [command];
  const candidates = absolute ? names : (process.env.PATH ?? '').split(path.delimiter)
    .filter(entry => path.isAbsolute(entry)).flatMap(entry => names.map(name => path.join(entry, name)));
  for (const candidate of candidates) {
    try {
      const resolved = await realpath(candidate);
      if (inside(root, candidate) || inside(root, resolved) || (windows && !/\.exe$/i.test(resolved))) continue;
      if (!(await stat(resolved)).isFile()) continue;
      await access(resolved, windows ? constants.R_OK : constants.X_OK);
      return resolved;
    } catch { /* Try the next explicitly enumerated PATH entry. */ }
  }
  throw new Error(`No se encontró un ejecutable de confianza fuera del checkout: ${path.basename(command)}`);
}

function verificationEnvironment(checkout) {
  const permitted = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'OS', 'SYSTEMDRIVE', 'USERPROFILE', 'HOME', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'APPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'PROGRAMDATA', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => permitted.has(key.toUpperCase())));
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = (process.env.PATH ?? '').split(path.delimiter).filter(entry => path.isAbsolute(entry) && !inside(checkout, entry)).join(path.delimiter);
  return { ...env, CI: 'true', NODE_ENV: 'test' };
}

function sandboxArguments(checkout, executable, args) {
  const filesystem = '{":root"="deny",":minimal"="read",":workspace_roots"={"."="write",".git"="deny","**/.git"="deny","**/.env"="deny","**/.env.*"="deny","**/.ssh"="deny","**/.aws"="deny","**/.codex"="deny","**/.gemini"="deny","**/.npmrc"="deny"}}';
  return [
    ...(windows ? ['-c', 'windows.sandbox=mxc'] : []),
    'sandbox', '--permission-profile', 'handoff-flux-verification', '-C', checkout,
    '-c', `permissions.handoff-flux-verification.filesystem=${filesystem}`,
    '-c', 'permissions.handoff-flux-verification.network.enabled=false',
    '--', executable, ...args,
  ];
}

export async function sandboxedVerification(command, args, checkout, timeout) {
  const executable = await trustedExecutable(command, checkout);
  const codex = await trustedExecutable(windows ? 'codex.exe' : 'codex', checkout);
  return run(codex, sandboxArguments(checkout, executable, args), { cwd: checkout, env: verificationEnvironment(checkout), timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
}

export async function assertVerificationSandbox(checkout, privateFile) {
  const resolved = await realpath(privateFile);
  if (inside(await realpath(checkout), resolved) || !(await stat(resolved)).isFile()) throw new Error('El archivo de control del sandbox debe ser un archivo existente fuera del checkout.');
  await access(resolved, constants.R_OK);
  const probe = 'const fs=require("node:fs"); for(const mode of ["r","r+"]){try{const fd=fs.openSync(process.argv[1],mode);fs.closeSync(fd);process.exit(13)}catch(e){if(!["EACCES","EPERM","ENOENT"].includes(e.code))process.exit(14)}}';
  try {
    await sandboxedVerification(process.execPath, ['-e', probe, resolved], checkout, 20000);
  } catch {
    throw new Error('No se pudo confirmar el aislamiento de verificación de Codex. Se detiene el supervisor; no se ejecutarán pruebas sin sandbox.');
  }
}

export function safeVerificationFailure(error) {
  if (error.killed || error.signal) return 'La verificación aislada terminó por tiempo límite o señal. Reproduce el fallo con el comando aprobado y corrígelo.';
  if (Number.isInteger(error.code)) return `La verificación aislada falló con código ${error.code}. Ejecuta el comando aprobado, diagnostica el fallo y vuelve a probar.`;
  return 'La verificación aislada no pudo completarse. Revisa el comando aprobado y sus dependencias.';
}

export async function gitIdentity(git) {
  const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  const gitDir = await realpath((await git(['rev-parse', '--absolute-git-dir'])).stdout.trim());
  const root = await realpath((await git(['rev-parse', '--show-toplevel'])).stdout.trim());
  let ref = null;
  try { ref = (await git(['symbolic-ref', '-q', 'HEAD'])).stdout.trim(); }
  catch (error) { if (error.code !== 1) throw error; }
  return { head, gitDir, root, ref };
}

export async function assertVisibleIndex(git) {
  const { stdout } = await git(['ls-files', '-v', '-z']);
  if (stdout.split('\0').some(entry => /^[a-zS] /.test(entry))) throw new Error('El índice contiene flags que ocultan cambios (assume-unchanged o skip-worktree). Usa un checkout completo y revisa sus metadatos.');
}

export async function assertUnchangedHead(git, expected) {
  const actual = await gitIdentity(git);
  if (typeof expected === 'string' ? actual.head !== expected : Object.keys(expected).some(key => actual[key] !== expected[key])) {
    throw new Error('El agente o la verificación alteró HEAD, su referencia o el checkout. Se conserva el checkout y se bloquea la aceptación.');
  }
  await assertVisibleIndex(git);
}
