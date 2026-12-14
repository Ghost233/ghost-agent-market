import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readdir, readFile, readlink, realpath, link, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { cliSignal, run } from './managed-process.mjs';

const signal = cliSignal();
const git = (cwd, args, consume) =>
  run('git', ['--no-optional-locks', ...args], {
    cwd,
    signal,
    consume,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    maxBuffer: 8 << 20,
  });
const ttl = 24 * 60 * 60 * 1000;
const missing = (error) => {
  if (error.code !== 'ENOENT') throw error;
  return null;
};

async function workspaces(root) {
  const dirs = new Set();
  const repos = [];
  if (await lstat(join(root, '.git')).catch(missing)) repos.push(root);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    signal.throwIfAborted();
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const dir = join(root, entry.name);
    if (!(await lstat(join(dir, '.git')).catch((e) => (e.code === 'ENOTDIR' ? null : missing(e))))) continue;
    repos.push(dir);
  }
  for (const dir of repos) {
    dirs.add(await realpath(dir));
    const { stdout } = await git(dir, ['worktree', 'list', '--porcelain', '-z']).catch((e) => {
      throw new Error(`${dir}: ${e.message}`);
    });
    if (!stdout.startsWith('worktree ') || !stdout.endsWith('\0\0'))
      throw new Error(`invalid worktree list: ${dir}`);
    for (const field of stdout.split('\0')) {
      if (!field.startsWith('worktree ')) continue;
      const path = await realpath(field.slice(9));
      await lstat(join(path, '.git'));
      dirs.add(path);
    }
  }
  return [...dirs].sort();
}

async function fingerprint(dir, root, managed) {
  const hash = createHash('sha256');
  const sample = [];
  let count = 0,
    renameSource = false,
    head = false;
  async function record(row) {
    signal.throwIfAborted();
    if (!row || row.includes('\uFFFD')) throw new Error('invalid Git status encoding');
    // Nested worktrees are checked independently, including newly created ones.
    if (!renameSource && row.startsWith('? ') && row.endsWith('/') && managed.has(resolve(dir, row.slice(2))))
      return;
    hash.update(row).update('\0');
    if (renameSource) {
      renameSource = false;
      return;
    }
    if (row.startsWith('# ')) {
      if (row.startsWith('# branch.oid ')) head = true;
      return;
    }
    const spaces = { 1: 8, 2: 9, u: 10, '?': 1 }[row[0]];
    if (!spaces) throw new Error('unknown Git status record');
    let start = 0;
    for (let i = 0; i < spaces; i++) {
      start = row.indexOf(' ', start) + 1;
      if (!start) throw new Error('truncated Git status');
    }
    renameSource = row[0] === '2';
    const name = row.slice(start);
    count++;
    if (sample.length < 12) sample.push(JSON.stringify(name).slice(0, 256));
    const file = join(dir, name);
    const meta = await lstat(file).catch(missing);
    if (!meta) {
      if (row[0] === '?' || !row.slice(2, 4).includes('D')) throw new Error(`file disappeared: ${name}`);
      return;
    }
    if (meta.isSymbolicLink()) hash.update(await readlink(file));
    if (meta.isFile()) {
      const content = createHash('sha256');
      for await (const chunk of createReadStream(file, { signal })) content.update(chunk);
      hash.update(content.digest());
    }
  }
  const args = ['status', '--porcelain=v2', '--branch', '--no-ahead-behind', '-z', '--untracked-files=all'];
  if (dir === root) args.push('--', '.', ':(exclude)worktrees/_ctx');
  await git(dir, args, async (stream) => {
    let tail = '';
    stream.setEncoding('utf8');
    for await (const chunk of stream) {
      const rows = (tail + chunk).split('\0');
      tail = rows.pop();
      if (tail.length > 65536) throw new Error('oversized Git record');
      for (const row of rows) await record(row);
    }
    if (tail || renameSource || !head) throw new Error('incomplete Git status');
  });
  return { digest: hash.digest('hex'), count, sample };
}

async function main() {
  const {
    values: opts,
    positionals: [mode],
  } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      session: { type: 'string', default: '' },
      out: { type: 'string' },
      baseline: { type: 'string' },
      expect: { type: 'string', multiple: true },
      repo: { type: 'string', multiple: true },
      all: { type: 'boolean' },
    },
  });
  if (!['snapshot', 'check'].includes(mode)) throw new Error('use snapshot or check');
  const root = await realpath(opts.root || process.cwd());
  const ctx = join(root, 'worktrees', '_ctx');
  const initialize = mode === 'snapshot' && opts.repo?.length;
  if (initialize) {
    for (const path of [join(root, 'worktrees'), ctx]) {
      const info = await lstat(path).catch(missing);
      if (info && !info.isDirectory()) throw new Error('快照目录必须位于 Home Repo 内的真实目录中');
    }
  }
  const expected = new Set(await Promise.all((opts.expect ?? []).map((p) => realpath(p))));
  if (mode === 'check' && !opts.baseline) throw new Error('check requires --baseline from snapshot');
  await mkdir(ctx, { recursive: true });
  const lock = join(ctx, 'verify.lock');
  await writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 }).catch((e) => {
    if (e.code === 'EEXIST') throw new Error(`busy: ${lock}, verify owner before removing stale lock`);
    throw e;
  });
  try {
    const now = Date.now();
    const file =
      mode === 'snapshot'
        ? resolve(opts.out || join(ctx, `baseline-${randomUUID()}.json`))
        : resolve(opts.baseline);
    let previous = new Map();
    if (mode === 'check') {
      const info = await lstat(file);
      if (!info.isFile() || info.size > 16 << 20) throw new Error('invalid baseline file');
      const data = JSON.parse(await readFile(file, 'utf8'));
      if (
        data.root !== root ||
        data.session !== opts.session ||
        !Number.isSafeInteger(data.time) ||
        data.time > now ||
        now - data.time > ttl ||
        !Array.isArray(data.rows)
      )
        throw new Error('wrong or expired baseline');
      previous = new Map(data.rows);
      if (
        !previous.size ||
        previous.size !== data.rows.length ||
        [...previous.values()].some((v) => !/^[a-f0-9]{64}$/.test(v))
      )
        throw new Error('invalid baseline');
    }
    if (initialize) {
      const declaration = await lstat(join(root, '.ghswitch')).catch(missing);
      if (declaration && !declaration.isFile()) throw new Error('Home Repo 的 .ghswitch 必须是普通文件');
      if (declaration) {
        const script = fileURLToPath(new URL('./initialize-local-git.py', import.meta.url));
        const result = await run('python3', ['-B', script, root, '--', ...opts.repo], {
          cwd: root, signal, accepted: [0, 2], timeout: 90000, grace: 3000,
        }).catch(() => { throw new Error('无法运行本地 Git 账号初始化，请检查 Python 3.9+ 和运行状态'); });
        if (result.code !== 0) throw new Error(result.stderr.trim() || '本地 Git 账号初始化失败');
      }
    }
    const dirs = await workspaces(root);
    if (!dirs.length) throw new Error('no workspaces');
    const managed = new Set(dirs);
    for (const dir of expected) if (!managed.has(dir)) throw new Error(`unmanaged workspace: ${dir}`);
    const rows = [],
      report = [];
    let next = 0,
      failure,
      cross = 0,
      total = 0,
      omitted = 0;
    async function worker() {
      while (!failure && next < dirs.length) {
        const dir = dirs[next++];
        try {
          const { digest, count, sample } = await fingerprint(dir, root, managed);
          rows.push([dir, digest]);
          total += count;
          if (mode === 'check' && previous.get(dir) !== digest) {
            const ok = expected.has(dir);
            if (!ok) cross++;
            if (report.length < 100 || (!ok && cross === 1))
              report.push(
                `[${ok ? 'EXPECT' : 'CROSS'}] ${JSON.stringify(dir)} 状态或 HEAD 变化，当前 ${count} 项 ${sample.join(' ')}`,
              );
            else omitted++;
          }
          previous.delete(dir);
        } catch (e) {
          failure ??= new Error(`${dir}: ${e.message}`);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, dirs.length) }, worker));
    if (failure) throw failure;
    signal.throwIfAborted();
    if (previous.size) throw new Error(`missing workspace: ${previous.keys().next().value}`);
    if (mode === 'snapshot') {
      for (const name of await readdir(ctx)) {
        if (!/^baseline-[a-f0-9-]{36}\.json$/.test(name)) continue;
        const old = join(ctx, name);
        const info = await lstat(old);
        if (info.isFile() && now - info.mtimeMs > ttl) await rm(old);
      }
      const body = JSON.stringify({ root, session: opts.session, time: now, rows });
      if (Buffer.byteLength(body) > 16 << 20) throw new Error('oversized baseline');
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, body, { mode: 0o600, flag: 'wx', signal });
        await link(temp, file);
      } finally {
        await rm(temp, { force: true });
      }
      console.log(`基线已记录: ${file}\n工作区数: ${rows.length} 条目数: ${total}`);
    } else {
      console.log(
        `基线: ${file}\n${report.join('\n')}\n越界 ${cross}，省略 ${omitted} 个工作区，已核验 ${dirs.length}`,
      );
      if (cross) process.exitCode = 1;
    }
  } finally {
    await rm(lock, { force: true });
  }
}
main().catch((error) => {
  console.error(`ERROR: ${error.message}`);
  process.exitCode = 2;
});
