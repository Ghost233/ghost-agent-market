import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { run } from './managed-process.mjs';

const stat = path => lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
const digest = value => createHash('sha256').update(value).digest('hex');

async function directory(path, create = false) {
  if (create) await mkdir(path, { recursive: true });
  if (!(await stat(path))?.isDirectory()) throw new Error(`目录不存在或为链接: ${path}`);
  return realpath(path);
}

export async function repository(root, repo, signal) {
  if (!repo || /[/\\\0\r\n]/.test(repo) || repo === '.' || repo === '..' || repo === 'worktrees')
    throw new Error('invalid repo name');
  root = await realpath(root);
  const main = await directory(join(root, repo));
  const git = async (...args) => (await run('git', args, { cwd: main, signal, timeout: 120000 })).stdout.trimEnd();
  if (main !== join(root, repo) || !(await stat(join(main, '.git')))?.isDirectory() ||
      await realpath(await git('rev-parse', '--show-toplevel')) !== main) throw new Error(`不是业务主检出: ${repo}`);
  return { root, main, repo, git, signal };
}

async function registered({ git, main, signal }, path) {
  if (!isAbsolute(path)) throw new Error('worktree 必须为绝对路径');
  const dir = await directory(path);
  const list = await git('worktree', 'list', '--porcelain', '-z');
  if (dir === main || !list.split('\0').includes(`worktree ${dir}`)) throw new Error(`不是 ${main} 的关联工作树: ${dir}`);
  const query = async (...args) => (await run('git', ['rev-parse', ...args], { cwd: dir, signal })).stdout.trimEnd();
  if (await realpath(await query('--show-toplevel')) !== dir ||
      await realpath(await query('--path-format=absolute', '--git-common-dir')) !== join(main, '.git'))
    throw new Error(`工作树 Git 归属不匹配: ${dir}`);
  const branch = await query('--abbrev-ref', 'HEAD');
  return { worktree: dir, branch: branch === 'HEAD' ? 'HEAD (detached)' : branch };
}

// 仅解析插件写入的元数据。历史 Markdown 的正文可能包含工单引用。
async function records(ctx, main, repo) {
  const rows = [];
  for (const entry of await readdir(ctx, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const file = join(ctx, entry.name);
    const text = await readFile(file, 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e; return ''; });
    if (text.startsWith('```json\n{"repo":')) {
      const row = JSON.parse(text.split('\n')[1]);
      if (row.repo === repo && row.worktree && row.branch) rows.push(row);
      continue;
    }
    const [title, path, ref, checkout] = text.split('\n', 4);
    if (checkout !== `main checkout（只读）: ${main}` || !title.startsWith(`# ${repo} `) ||
        !path.startsWith('worktree: ') || !ref.startsWith('branch: ')) continue;
    rows.push({ worktree: path.slice(10), branch: ref.slice(8), issue: title.match(/ #(\d+)$/)?.[1] });
  }
  return rows;
}

function select(rows, { issue, task, branch, worktree, session, verify }) {
  const matches = rows.filter(row => worktree ? row.worktree === worktree :
    (issue ? row.issue === issue : row.task === task) && (!branch || row.branch === branch));
  if (!matches.length) return;
  if (matches.length > 1) throw new Error(`多个候选，请指定 worktree: ${matches.map(r => r.worktree).join(', ')}`);
  const row = matches[0];
  if (!verify && (issue ? row.issue !== issue : row.task !== task)) throw new Error(`任务归属不符或证据不足: ${row.worktree}`);
  if (!verify && !worktree && (!session || session !== row.session))
    throw new Error(`请确认原任务并显式指定 worktree: ${row.worktree}`);
  return row;
}

export async function locateIssue(root, repo, issue, signal) {
  const owner = await repository(root, repo, signal);
  const ctx = await directory(join(await directory(join(owner.root, 'worktrees')), '_ctx'));
  const row = select(await records(ctx, owner.main, repo), { issue: String(issue), verify: true });
  if (!row) throw new Error('没有唯一任务记录，请显式指定 worktree');
  const tree = await registered(owner, row.worktree);
  if (row.branch !== tree.branch) throw new Error(`工作树分支已变化: ${tree.worktree}`);
  return tree.worktree;
}

const pathKey = dir => dir.normalize('NFC').toLowerCase();
export function occupancyFile(root, dir) {
  return join(root, 'worktrees', '_ctx', `${digest(pathKey(dir))}.lock`);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function readStaleLock(file, expectedKey) {
  const info = await stat(file);
  if (!info) return { missing: true };
  if (!info.isFile()) return { stale: false };
  let raw;
  try { raw = await readFile(file, 'utf8'); } catch (error) {
    return error?.code === 'ENOENT' ? { missing: true } : { stale: false };
  }
  let data;
  try { data = JSON.parse(raw); } catch { return { stale: false }; }
  if (!data || typeof data !== 'object' || typeof data.key !== 'string' || !data.key) return { stale: false };
  if (expectedKey !== undefined && data.key !== expectedKey) return { stale: false };
  if (!Number.isInteger(data.pid) || data.pid <= 0) return { stale: false };
  return pidAlive(data.pid) ? { stale: false } : { stale: true, info, raw };
}

// 仅在锁文件为普通文件、key 与目标目录匹配且宿主机 PID 已确认退出时返回 false；其余情况均 fail-closed。
export async function isOccupancyActive(root, dir) {
  const probe = await readStaleLock(occupancyFile(root, dir), pathKey(dir));
  return !probe.missing && !probe.stale;
}

async function reclaimStaleLock(file, key) {
  const probe = await readStaleLock(file, key);
  if (probe.missing) return true;
  if (!probe.stale) return false;
  const guard = `${file}.reclaim`;
  try {
    await writeFile(guard, String(process.pid), { flag: 'wx', mode: 0o600 });
  } catch {
    return false;
  }
  try {
    const again = await stat(file);
    if (!again) return true;
    if (!again.isFile() || again.ino !== probe.info.ino || again.dev !== probe.info.dev) return false;
    const raw = await readFile(file, 'utf8').catch(() => null);
    if (raw !== probe.raw) return false;
    await unlink(file).catch(error => { if (error?.code !== 'ENOENT') throw error; });
    return true;
  } finally {
    await unlink(guard).catch(() => {});
  }
}

async function lock(ctx, key, session) {
  const file = join(ctx, `${digest(key)}.lock`);
  const token = randomUUID();
  const payload = JSON.stringify({ key, session, pid: process.pid, token });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(file, payload, { flag: 'wx', mode: 0o600 });
      return async () => {
        try {
          const current = JSON.parse(await readFile(file, 'utf8'));
          if (current?.token !== token) return;
          await unlink(file);
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error;
        }
      };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (attempt === 0 && await reclaimStaleLock(file, key)) continue;
      throw new Error(`工作树占用中或状态未知，请核实后再试: ${key} (${file})`);
    }
  }
}

async function register(file, record, signal) {
  // Publish a complete record without overwriting an existing task.
  const pending = `${file}.pending`;
  await writeFile(pending, ['```json', JSON.stringify(record), '```', ''].join('\n'), { flag: 'wx', mode: 0o600, signal });
  try { await link(pending, file); } finally { await unlink(pending); }
}

// Only the Home Repo owns the configuration and executable. Never search the task checkout.
async function resolveHook(owner, event) {
  const { root, repo } = owner;
  const scripts = join(root, 'scripts');
  const file = join(scripts, 'worktree-hooks.json');
  try {
    const entry = await stat(file);
    if (!entry) return;
    if (!entry.isFile() || !(await stat(join(root, '.git')))?.isDirectory() ||
        !(await stat(join(root, '.dsh-home-repo')))?.isFile() || await directory(scripts) !== scripts)
      throw new Error(`需要 Home Repo 主检出中的普通配置文件: ${file}`);
    const config = JSON.parse(await readFile(file, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`配置无效: ${file}`);
    const settings = Object.hasOwn(config, repo) ? config[repo] : {};
    if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
        Object.keys(settings).some(k => !['post-create', 'pre-remove', 'post-remove', 'timeoutMs'].includes(k)))
      throw new Error(`配置无效: ${file} (${repo})`);
    if (!Object.hasOwn(settings, event)) return;
    const name = settings[event], timeout = settings.timeoutMs ?? 120000;
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2147483647) throw new Error('timeoutMs 无效');
    if (typeof name !== 'string' || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(name)) throw new Error('需要 scripts 下的文件名');
    const executable = join(scripts, name);
    if (!(await stat(executable))?.isFile()) throw new Error(`脚本不存在或为链接: ${executable}`);
    return { executable, timeout };
  } catch (error) {
    throw new Error(`${event} 配置错误: ${error.message}`);
  }
}

async function hook(owner, event, record, resolved) {
  const spec = resolved ?? await resolveHook(owner, event);
  if (!spec) return;
  const { executable, timeout } = spec;
  const { root, repo, main, signal } = owner;
  const { worktree, branch, baseSha, issue, task, operationId } = record;
  const context = { root, repo, main, worktree, branch, baseSha, issue, task, operationId };
  try {
    await run(executable, [event], { cwd: root, signal, timeout,
      env: { ...process.env, HOME_REPO_CONTEXT: JSON.stringify(context) } });
    return 'ok';
  } catch (error) {
    throw Object.assign(new Error(`${event} 失败，保留现场 ${record.worktree}: ${error.message}`), { worktree: record.worktree });
  }
}

export async function prepare(owner, options) {
  const { root, main, repo, git, signal } = owner;
  const { issue, task, slug, branch, session, source, share, worktree } = options;
  if (share) return registered(owner, share);
  if (options.plan && !worktree) throw new Error('--plan 仅适用于明确指定的历史 worktree');
  if (!worktree && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug ?? '')) throw new Error('需要合法 slug');
  if (worktree !== undefined && !isAbsolute(worktree)) throw new Error('worktree 必须为绝对路径');
  if (issue && !/^[1-9]\d*$/.test(issue)) throw new Error('invalid issue');
  const base = await directory(join(root, 'worktrees'), true);
  const ctx = await directory(join(base, '_ctx'), true);
  const unlock = await lock(ctx, `task:${digest(JSON.stringify([repo, issue, issue ? null : task]))}`, session);
  let release;
  try {
    const path = worktree && await directory(worktree);
    const rows = await records(ctx, main, repo);
    // 旧版内联记录没有任务正文，需另用交付清单确认。
    const incomplete = rows.find(r => r.worktree === path && !r.issue && !r.task);
    const row = select(rows.filter(r => r !== incomplete), { ...options, worktree: path });
    const dir = path ?? row?.worktree ?? join(base, `${repo}-${slug}`);
    if (!isAbsolute(dir)) throw new Error('任务记录路径无效');
    release = await lock(ctx, pathKey(dir), session);
    if (path && !row) {
      if (!options.plan) throw new Error(`缺少任务登记，使用手工入口 --plan 核实交付清单: ${path}`);
      const tree = await registered(owner, path);
      const plan = JSON.parse(await readFile(options.plan, 'utf8'));
      const head = (await run('git', ['rev-parse', 'HEAD'], { cwd: path, signal })).stdout.trim();
      const evidence = plan.tasks.filter(t => t.repo === repo && t.path === path && t.branch === tree.branch &&
        t.head === head && (issue ? String(t.issue) === issue : t.task === task));
      if (!plan.sessionId || evidence.length !== 1 || (branch && branch !== tree.branch) ||
          (incomplete && (issue || incomplete.branch !== tree.branch)))
        throw new Error(`交付清单与历史工作树不符: ${path}`);
      const recovered = { repo, ...tree, issue, task, source: 'delivery', session: plan.sessionId };
      await register(join(ctx, `legacy-${digest(path)}.md`), recovered, signal);
      return { ...tree, release };
    }
    if (row) {
      const tree = await registered(owner, dir);
      if (tree.branch !== row.branch || (branch && branch !== tree.branch)) throw new Error(`工作树分支不符: ${dir}`);
      return { ...tree, release };
    }
    const file = join(ctx, `${repo}-${slug}.md`);
    if (await stat(dir) || await stat(file) || rows.some(r => r.worktree === dir)) throw new Error(`路径或上下文冲突，请更换 slug: ${dir}`);
    const ref = branch || (issue ? `issue/${issue}-${slug}` : `task/${slug}`);
    if (await git('check-ref-format', '--branch', ref) !== ref) throw new Error('无效分支名称');
    const baseSha = await git('rev-parse', '--verify', 'HEAD^{commit}');
    await git('-c', 'submodule.recurse=false', 'worktree', 'add', '-b', ref, '--', dir, baseSha);
    let record;
    try {
      const tree = await registered(owner, dir);
      if (tree.branch !== ref) throw new Error('实际分支与请求不符');
      record = { repo, ...tree, baseSha, issue: issue || undefined, task: issue ? undefined : task, source, session };
      await register(file, record, signal);
    } catch (e) { throw new Error(`已创建，登记未完成，保留现场 ${dir}: ${e.message}`); }
    const postCreate = await hook(owner, 'post-create', record);
    return { worktree: record.worktree, branch: record.branch, release, postCreate };
  } catch (e) { await release?.(); throw e; }
  finally { await unlock(); }
}

async function confirmRemoved(owner, path) {
  const list = await owner.git('worktree', 'list', '--porcelain', '-z');
  if (await stat(path) || list.split('\0').includes(`worktree ${path}`))
    throw new Error(`路径存在或仍在 Git 登记中: ${path}`);
}

async function finishRemoval(owner, file, { record, executable }) {
  try {
    await confirmRemoved(owner, record.worktree);
    const spec = await resolveHook(owner, 'post-remove');
    if (!spec || spec.executable !== executable) throw new Error('请恢复原 post-remove 配置');
    await hook(owner, 'post-remove', record, spec);
    await unlink(file);
    return { removed: record.worktree, postRemove: 'ok', operationId: record.operationId };
  } catch (error) {
    throw new Error(`Git 移除命令已成功，post-remove 待清理。单独重试 --retry-post-remove "${owner.root}" ${record.operationId}。${error.message}`);
  }
}

export async function retryPostRemove(root, id, session, signal) {
  if (!session || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('缺少会话或操作 ID 无效');
  root = await realpath(root);
  const ctx = await directory(join(await directory(join(root, 'worktrees')), '_ctx'));
  const file = join(ctx, `post-remove-${id}.json`);
  if (!(await stat(file))?.isFile()) throw new Error(`无待清理记录: ${id}`);
  const text = await readFile(file, 'utf8');
  const pending = JSON.parse(text);
  const { record, repo } = pending;
  if (pending.root !== root || pending.session !== session || record.operationId !== id || !isAbsolute(record.worktree))
    throw new Error('待清理记录与会话或操作不匹配');
  const owner = await repository(root, repo, signal);
  const release = await lock(ctx, pathKey(record.worktree), session);
  try {
    if (await readFile(file, 'utf8') !== text) throw new Error('待清理记录已变化');
    return await finishRemoval(owner, file, pending);
  } finally { await release(); }
}

// Called only after check-gates has matched the fresh report to this session's plan.
export async function removeWorktree(root, task, session, checkedAt, signal) {
  const { repo, path, head, branch, base } = task;
  const owner = await repository(root, repo, signal);
  const { git, main } = owner;
  if (await directory(path) !== path || branch === base || branch === 'HEAD (detached)')
    throw new Error(`不能清理此路径或分支: ${path}`);
  const ctx = await directory(join(await directory(join(owner.root, 'worktrees'), true), '_ctx'), true);
  const release = await lock(ctx, pathKey(path), session);
  try {
    async function check() {
      const tree = await registered(owner, path);
      if (tree.branch !== branch || await git('-C', path, 'rev-parse', 'HEAD') !== head ||
          await git('-C', path, 'symbolic-ref', 'HEAD') !== `refs/heads/${branch}`)
        throw new Error('分支或 HEAD 与交付记录不符');
      const admin = await git('-C', path, 'rev-parse', '--absolute-git-dir');
      if (await stat(join(admin, 'locked'))) throw new Error('Git 工作树锁定');
      const local = await git('rev-parse', '--verify', `refs/heads/${base}`);
      if (local !== await git('rev-parse', '--verify', `refs/remotes/origin/${base}`))
        throw new Error('本地基线与远端跟踪引用不一致');
      await git('merge-base', '--is-ancestor', head, local);
      if (await git('-C', path, 'status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=none'))
        throw new Error('工作树或子模块有未交付修改');
      if (Date.now() - checkedAt > 15 * 60 * 1000) throw new Error('报告过期');
    }
    await check();
    const rows = await records(ctx, main, repo);
    const row = select(rows.filter(r => r.issue || r.task), { worktree: path, verify: true });
    if (row && (row.branch !== branch || (row.issue && row.issue !== String(task.issue))))
      throw new Error('任务登记与清单不符');
    const post = await resolveHook(owner, 'post-remove');
    const record = { worktree: path, branch, issue: String(task.issue),
      task: row?.task, baseSha: row?.baseSha ?? task.baseSha ?? null };
    if (post) record.operationId = randomUUID();
    const preRemove = await hook(owner, 'pre-remove', record);
    if (preRemove) await check();
    await git('worktree', 'remove', '--', path);
    if (!post) {
      if (await stat(path)) throw new Error(`移除后路径仍存在: ${path}`);
      return { removed: path, preRemove: preRemove ?? 'skipped' };
    }
    const file = join(ctx, `post-remove-${record.operationId}.json`);
    const pending = { root: owner.root, session, repo, record, executable: post.executable };
    await writeFile(file, JSON.stringify(pending), { flag: 'wx', mode: 0o600 });
    return { ...await finishRemoval(owner, file, pending), preRemove: preRemove ?? 'skipped' };
  } finally { await release(); }
}
