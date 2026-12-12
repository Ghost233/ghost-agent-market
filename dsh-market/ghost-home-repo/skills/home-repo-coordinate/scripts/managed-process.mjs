import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Only CLI entry points install signal handlers. Never attach these to the DSH Host.
export function cliSignal(timeout = 180000) {
  const controller = new AbortController();
  const parent = process.ppid;
  const stop = (reason) => controller.abort(new Error(reason));
  for (const event of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(event, () => stop(event));
  setTimeout(() => stop('batch timeout'), timeout).unref();
  setInterval(() => {
    if (process.ppid !== parent) stop('parent exited');
  }, 500).unref();
  return controller.signal;
}

export async function run(
  file,
  args,
  {
    cwd,
    env,
    signal,
    timeout = 30000,
    maxBuffer = 1024 * 1024,
    consume,
    inherit = false,
    accepted = [0],
    grace = 500,
  } = {},
) {
  signal?.throwIfAborted();
  const grouped = process.platform !== 'win32';
  const child = spawn(file, args, {
    cwd,
    env,
    detached: grouped,
    shell: false,
    stdio: inherit ? ['ignore', 'inherit', 'inherit'] : ['ignore', 'pipe', 'pipe'],
  });
  const target = grouped ? -child.pid : child.pid;
  let reason,
    exited = false,
    killTimer,
    deadline;
  const output = [],
    errors = [];
  let bytes = 0;
  function send(sig) {
    if (!child.pid || (!grouped && exited)) return false;
    try {
      process.kill(target, sig);
      return true;
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      // A group may briefly be unreaped after KILL. Keep checking until ESRCH.
      if (sig !== 0) reason ??= error;
      return true;
    }
  }
  function cancel(error) {
    if (reason) return;
    reason = error;
    send('SIGTERM');
    killTimer = setTimeout(() => {
      send('SIGKILL');
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, grace);
  }
  const onAbort = () => cancel(signal.reason);
  const result = new Promise((resolve) => {
    child.once('error', (err) => {
      reason = err;
    });
    child.once('exit', () => {
      exited = true;
    });
    child.once('close', (code, sig) => {
      resolve({ code, sig });
    });
  });
  signal?.addEventListener('abort', onAbort, { once: true });
  deadline = setTimeout(() => cancel(new Error(`${file} timeout (${timeout}ms)`)), timeout);
  function buffer(dest, chunk) {
    if (reason) return;
    bytes += chunk.length;
    if (bytes > maxBuffer) cancel(new Error(`${file} output exceeds ${maxBuffer} bytes`));
    else dest.push(chunk);
  }
  child.stderr?.on('data', (chunk) => buffer(errors, chunk));
  const reader = consume ? consume(child.stdout).catch(cancel) : Promise.resolve();
  if (!consume) child.stdout?.on('data', (chunk) => buffer(output, chunk));
  try {
    const { code, sig } = await result;
    await reader;
    // A leader may exit while grandchildren keep running with closed stdio.
    if (grouped && child.pid && send(0)) {
      cancel(new Error(`${file} left descendants`));
      const until = Date.now() + grace + 1500;
      while (send(0) && Date.now() < until) await delay(25);
      if (send(0)) throw new Error(`process group ${child.pid} still active`);
    }
    if (reason) throw reason;
    const stdout = Buffer.concat(output).toString('utf8');
    const stderr = Buffer.concat(errors).toString('utf8');
    if (!accepted.includes(code))
      throw Object.assign(new Error(`${file} ${sig ?? code}: ${stderr.slice(-2048)}`), { code, stdout, stderr });
    return { stdout, stderr, code };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    clearTimeout(deadline);
    clearTimeout(killTimer);
  }
}
