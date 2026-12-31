#!/usr/bin/env node
// wrap-up.mjs — Home Repo 收尾检查（只查本批任务）
//
// 用法:
//   node wrap-up.mjs --root <home> --plan <file> [--json] [--fetch]
//   node wrap-up.mjs --root <home> --issues "Repo#12,Repo#13"
//
// 完整清单为 {sessionId,tasks:[{repo,issue?,branch,head,base,path?,pr?}]}。纯工单清单只查状态。
//
// 设计边界（重要）:
//   只检查**清单里点到的任务**：对应 issue、对应分支、对应 worktree。
//   不做全库体检——Home Repo 底下常年躺着几十个别的任务的 worktree 和分支，
//   把它们算进本次结论既慢又全是噪音。真漏了什么，之后单独手工处理。
//
// 五道闸门（任何一道 FAIL 都不能说「做完了」）:
//   1. 开发需求   核对交付提交，需求验收另查
//   2. PR 合并    分支已并入仓库基线分支，或对应 PR 已 MERGED
//   3. 未提交     清单明确列出的任务 worktree 干净
//   4. issue 关闭 只核对明确列出的工单状态
//   5. 会话归档   已推送 + 已合并 + 无未提交
//
// 退出码：0 = 无 FAIL，WARN 仍阻止清理与归档；1 = 有阻塞项；2 = 参数/环境错误。
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { run as execute, cliSignal } from '../../home-repo-coordinate/scripts/managed-process.mjs';
import { isAbsolute, join } from 'node:path';
const signal = cliSignal();

function die(code, message) {
  process.stderr.write(message + '\n');
  process.exit(code);
}

const args = { root: '', plan: '', issues: '', json: false, fetch: false };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const flag = argv[i];
  if (flag === '--root') args.root = argv[++i] ?? '';
  else if (flag === '--plan') args.plan = argv[++i] ?? '';
  else if (flag === '--issues') args.issues = argv[++i] ?? '';
  else if (flag === '--json') args.json = true;
  else if (flag === '--fetch') args.fetch = true;
  else if (flag === '-h' || flag === '--help') {
    process.stdout.write(
      readFileSync(new URL(import.meta.url), 'utf8')
        .split('\n')
        .slice(1, 24)
        .join('\n') + '\n',
    );
    process.exit(0);
  } else die(2, '未知参数: ' + flag);
}
if (!args.root) die(2, '需要 --root <home>');
if (!args.plan && !args.issues) {
  die(2, '需要 --plan <file> 或 --issues "Repo#12,Repo#13"：收尾检查只查本批任务，不做全库体检');
}

async function run(cmd, args, cwd, accepted = [0]) {
  const result = await execute(cmd, args, { cwd, signal, accepted, maxBuffer: 8 << 20 });
  return result.code === 0 ? result.stdout : '';
}

async function gitOk(args, cwd) {
  return (await execute('git', args, { cwd, signal, accepted: [0, 1] })).code === 0;
}

async function gitSlug(dir) {
  const remote = (await run('git', ['-C', dir, 'config', '--get', 'remote.origin.url'], dir, [0, 1])).trim();
  return remote
    .replace(/^git@github\.com:/, '')
    .replace(/^https:\/\/github\.com\//, '')
    .replace(/\.git$/, '');
}

async function ghJson(args) {
  return JSON.parse(await run('gh', args));
}

const root = realpathSync(args.root);
const sessionId = process.env.DSH_SESSION_ID;
if (args.plan && args.issues) die(2, "清单与工单号不能混用");
const input = args.plan ? readFileSync(args.plan, 'utf8').trim() : args.issues.split(',').join('\n');
const scoped = Boolean(args.plan) && input.startsWith('{');
const tasks = [];
if (scoped) {
  const plan = JSON.parse(input);
  if (!sessionId || plan.sessionId !== sessionId) die(2, "清单不属于当前会话");
  if (!Array.isArray(plan.tasks)) die(2, "缺少任务数组");
  tasks.push(...plan.tasks);
} else {
  for (const line of input.split(/\r?\n/).map(s => s.trim())) {
    if (!line || line.startsWith('#')) continue;
    const match = /^([^#\s]+)(?:#|\s+#?)(\d+)$/.exec(line);
    if (!match) die(2, '清单格式不对: ' + line);
    tasks.push({ repo: match[1], issue: Number(match[2]) });
  }
}
if (!tasks.length) die(2, '清单是空的');
const positive = n => Number.isSafeInteger(n) && n > 0;
for (const task of tasks) {
  if (typeof task?.repo !== 'string' || !task.repo || task.repo.includes('/') || ['.', '..'].includes(task.repo) || (task.issue != null && !positive(task.issue))) die(2, '无效的仓库或工单');
  if (!scoped) continue;
  const { path, branch, head, base, pr } = task;
  if ((!path && !pr) || (path !== undefined && !isAbsolute(path)) || typeof head !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) ||
      (pr !== undefined && !positive(pr)) || branch === base) die(2, "交付记录不完整或无效");
  for (const ref of [branch, base]) {
    if (typeof ref !== 'string' || ref.startsWith('-') || !await gitOk(['check-ref-format', 'refs/heads/' + ref], root)) die(2, '无效分支');
  }
}

const SEV = { OK: 0, WARN: 1, FAIL: 2 };
const gates = { 1: [], 2: [], 3: [], 4: [], 5: [] };
const issues = new Map();
const fetched = new Set();
for (const task of tasks) {
  const { repo, issue, path, branch, head, base, pr } = task;
  const key = issue == null ? repo : repo + '#' + issue;
  const add = (id, sev, text) => gates[id].push({ sev, text: key + ' ' + text });
  const dir = join(root, repo);
  if (!existsSync(join(dir, '.git'))) die(2, '找不到仓库 ' + repo);
  const slug = await gitSlug(dir);
  if (issue == null) {
    add(4, 'OK', branch + ' Issue：没有');
  } else {
    if (!issues.has(key)) {
      const view = slug ? await ghJson(['issue', 'view', String(issue), '--repo', slug, '--json', 'number,state']) : null;
      if (slug && (view?.number !== issue || !['OPEN', 'CLOSED'].includes(view.state))) die(2, '工单响应不匹配');
      issues.set(key, view?.state ?? 'UNKNOWN');
    }
    const state = issues.get(key);
    add(4, state === 'CLOSED' ? 'OK' : 'WARN', state + (state === 'OPEN' ? '，请核对验收条件' : ''));
  }
  if (!scoped) {
    for (const id of [1, 2, 3]) add(id, 'WARN', '仅核对工单，缺少本会话交付清单');
    continue;
  }
  if (path) {
    const git = (...args) => run('git', ['-C', path, ...args], path).then(s => s.trim());
    if (!existsSync(join(path, '.git')) || realpathSync(path) === realpathSync(dir) ||
        realpathSync(await git('rev-parse', '--show-toplevel')) !== realpathSync(path) ||
        realpathSync(await git('rev-parse', '--path-format=absolute', '--git-common-dir')) !== realpathSync(join(dir, '.git')) ||
        await git('symbolic-ref', 'HEAD') !== 'refs/heads/' + branch || await git('rev-parse', 'HEAD') !== head)
      die(2, '工作树与交付记录不符: ' + path);
    const dirty = await git('status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=none');
    add(3, dirty ? 'FAIL' : 'OK', branch + (dirty ? ' 有未提交改动' : ' 工作树干净'));
  } else {
    add(3, 'OK', branch + ' 仅核对 PR，无清单内工作树');
  }
  const target = 'refs/remotes/origin/' + base;
  const refKey = repo + '/' + base;
  if (args.fetch && !fetched.has(refKey)) {
    await run('git', ['-C', dir, 'fetch', '--no-tags', '--no-prune', '--no-recurse-submodules',
      'origin', '+refs/heads/' + base + ':' + target], dir);
    fetched.add(refKey);
  }
  const merged = await gitOk(['-C', dir, 'merge-base', '--is-ancestor', head, target], dir);
  add(1, 'OK', branch + ' 交付提交 ' + head);
  if (pr) {
    if (!slug) die(2, '缺少 PR 仓库');
    const view = await ghJson(['pr', 'view', String(pr), '--repo', slug, '--json', 'number,state,headRefName,headRefOid,baseRefName']);
    if (view?.number !== pr || view.headRefName !== branch || view.headRefOid !== head || view.baseRefName !== base)
      die(2, 'PR 与交付记录不符: ' + key + ' PR #' + pr);
    add(2, view.state === 'MERGED' ? 'OK' : 'FAIL', branch + ' PR #' + pr + ' → ' + base + ' ' + view.state);
  } else {
    add(2, merged ? 'OK' : 'FAIL', branch + (merged ? ' 已并入 origin/' : ' 未并入 origin/') + base);
  }
  if (!merged) add(5, 'FAIL', branch + ' 交付提交未进入 origin/' + base + '，保留待核对');
}

if (!gates[5].length && Object.values(gates).some((rows) => rows.some((row) => row.sev !== 'OK'))) {
  gates[5].push({ sev: 'WARN', text: '前置检查未通过，暂不可归档' });
}
if (gates[5].length === 0) gates[5].push({ sev: 'OK', text: '本批任务的分支都已推送并合并、无未提交，可以归档' });

// ---------- 输出 ----------

const TITLES = {
  1: '开发需求完成度',
  2: 'PR 合并状态',
  3: '本地未提交改动',
  4: 'issue 关闭',
  5: '会话归档',
};

function worst(rows) {
  return rows.reduce((acc, r) => Math.max(acc, SEV[r.sev] ?? 0), 0);
}

function render() {
  const lines = [];
  let blocked = false;
  for (const n of [1, 2, 3, 4, 5]) {
    const rows = gates[n];
    const w = worst(rows);
    if (w >= SEV.FAIL) blocked = true;
    lines.push('');
    lines.push('## ' + n + '. ' + TITLES[n] + '  [' + (w === 0 ? 'OK' : w === 1 ? 'WARN' : 'FAIL') + ']');
    if (!rows.length) lines.push('   （无内容）');
    for (const row of rows) lines.push('   [' + row.sev + '] ' + row.text);
  }
  lines.push('');
  lines.push(
    blocked
      ? '结论: 还有阻塞项，不能说「做完了」。'
      : Object.values(gates).some((rows) => worst(rows) > 0)
        ? '结论: 存在警告，暂不可归档。'
        : '结论: 五道闸门全绿，可以归档。',
  );
  return { text: lines.join('\n'), blocked };
}

if (args.json) {
  process.stdout.write(JSON.stringify({ root, sessionId, tasks, gates, checkedAt: Date.now() }, null, 2) + '\n');
  process.exitCode = [1, 2, 3, 4, 5].some((n) => worst(gates[n]) >= SEV.FAIL) ? 1 : 0;
} else {
  const { text, blocked } = render();
  process.stdout.write('Home Repo 收尾检查（本批 ' + tasks.length + ' 个任务）\n根: ' + root + '\n' + text + '\n');
  process.exitCode = blocked ? 1 : 0;
}
