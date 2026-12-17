import { createHash } from 'node:crypto';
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

async function lock(ctx, key, session) {
  const file = join(ctx, `${digest(key)}.lock`);
  try {
    await writeFile(file, JSON.stringify({ key, session, pid: process.pid }), { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    throw new Error(`工作树占用中或状态未知，请核实后再试: ${key} (${file})`);
  }
  return () => unlink(file);
}

async function register(file, record, signal) {
  // Publish a complete record without overwriting an existing task.
  const pending = `${file}.pending`;
  await writeFile(pending, ['```json', JSON.stringify(record), '```', ''].join('\n'), { flag: 'wx', mode: 0o600, signal });
  try { await link(pending, file); } finally { await unlink(pending); }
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
    await git('worktree', 'add', '-b', ref, '--', dir, baseSha);
    try {
      const tree = await registered(owner, dir);
      if (tree.branch !== ref) throw new Error('实际分支与请求不符');
      const record = { repo, ...tree, baseSha, issue: issue || undefined, task: issue ? undefined : task, source, session };
      await register(file, record, signal);
      return { ...tree, release };
    } catch (e) { throw new Error(`已创建，登记未完成，保留现场 ${dir}: ${e.message}`); }
  } catch (e) { await release?.(); throw e; }
  finally { await unlock(); }
}
