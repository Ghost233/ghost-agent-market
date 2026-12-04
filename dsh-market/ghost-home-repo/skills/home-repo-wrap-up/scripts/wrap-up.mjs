#!/usr/bin/env node
// wrap-up.mjs — Home Repo 收尾检查（只查本批任务）
//
// 用法:
//   node wrap-up.mjs --root <home> --plan <file> [--json] [--fetch]
//   node wrap-up.mjs --root <home> --issues "Repo#12,Repo#13"
//
// 清单格式同 audit-issues：每行 `repo 12` 或 `repo#12`；# 开头是注释。
//
// 设计边界（重要）:
//   只检查**清单里点到的任务**：对应 issue、对应分支、对应 worktree。
//   不做全库体检——Home Repo 底下常年躺着几十个别的任务的 worktree 和分支，
//   把它们算进本次结论既慢又全是噪音。真漏了什么，之后单独手工处理。
//
// 五道闸门（任何一道 FAIL 都不能说「做完了」）:
//   1. 开发需求   任务分支有提交或改动；空跑要点名
//   2. PR 合并    分支已并入仓库基线分支，或对应 PR 已 MERGED
//   3. 未提交     该任务的 worktree 与涉及仓库的主检出干净
//   4. issue 关闭 已合并且干净的 issue 仍 OPEN 就是漏关
//   5. 会话归档   已推送 + 已合并 + 无未提交
//
// 退出码：0 = 全绿可归档；1 = 有阻塞项；2 = 参数/环境错误。
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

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
    process.stdout.write(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 24).join('\n') + '\n');
    process.exit(0);
  } else die(2, '未知参数: ' + flag);
}
if (!args.root) die(2, '需要 --root <home>');
if (!args.plan && !args.issues) {
  die(2, '需要 --plan <file> 或 --issues "Repo#12,Repo#13"：收尾检查只查本批任务，不做全库体检');
}

function trace(...parts) {
  if (process.env.WRAPUP_DEBUG) process.stderr.write('[wrap-up] ' + parts.join(' ') + '\n');
}

const BASE_CANDIDATES = ['test', 'main', 'master'];

function run(cmd, cmdArgs, cwd) {
  try {
    // timeout 兜底：外部盘上的仓库、等凭据的 git 调用都可能卡住整个检查。
    return execFileSync(cmd, cmdArgs, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 }).trim();
  } catch {
    return '';
  }
}

function gitOk(cmdArgs, cwd) {
  try {
    execFileSync('git', cmdArgs, { cwd, stdio: 'ignore', timeout: 30000 });
    return true;
  } catch {
    return false;
  }
}

/** 解析真实路径：macOS 上 /var 与 /private/var 会让字符串比较失效。 */
function realPath(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

function gitSlug(dir) {
  const remote = run('git', ['-C', dir, 'remote', 'get-url', 'origin'], dir);
  return remote.replace(/^git@github\.com:/, '').replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '');
}

/** 仓库基线分支：origin/test > origin/main > origin/master > origin/HEAD。 */
function baseBranchOf(repoDir) {
  for (const name of BASE_CANDIDATES) {
    if (run('git', ['-C', repoDir, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/' + name], repoDir)) return name;
  }
  const head = run('git', ['-C', repoDir, 'symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], repoDir);
  return head ? head.replace('refs/remotes/origin/', '') : '';
}

/**
 * 读 .ghswitch 声明的账号：先看仓库目录，再看 Home Repo 根。
 * Conso 系的仓库属于 Charlotte-765，而宿主 gh 默认登录 Ghost233，
 * 不换 token 就查不到 issue/PR（"Could not resolve to a Repository"）。
 */
function accountOf(root, repoDir) {
  for (const dir of [repoDir, root]) {
    const file = join(dir, '.ghswitch');
    if (!existsSync(file)) continue;
    const name = readFileSync(file, 'utf8').split(/\r?\n/).map((s) => s.trim()).find((s) => s && !s.startsWith('#'));
    if (name) return name;
  }
  return '';
}

const tokenCache = new Map();
function tokenEnv(account) {
  if (!account) return process.env;
  if (!tokenCache.has(account)) tokenCache.set(account, run('gh', ['auth', 'token', '--user', account]));
  const token = tokenCache.get(account);
  return token ? { ...process.env, GH_TOKEN: token } : process.env;
}

function ghJson(ghArgs, env) {
  try {
    const out = execFileSync('gh', ghArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env, timeout: 30000 });
    return JSON.parse(out);
  } catch {
    return undefined;
  }
}

function worktreesOf(repoDir) {
  const out = run('git', ['-C', repoDir, 'worktree', 'list', '--porcelain'], repoDir);
  const list = [];
  let cur = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice('worktree '.length), branch: '', detached: false };
      list.push(cur);
    } else if (cur && line.startsWith('branch ')) {
      cur.branch = line.slice('branch '.length).replace('refs/heads/', '');
    } else if (cur && line === 'detached') {
      cur.detached = true;
    }
  }
  return list;
}

/** 分支名里是否带这个 issue 号：fix/123-x、issue/123、task/12、pr/123-foo 都算，1200 不算 120。 */
function branchMatchesIssue(branch, issue) {
  return new RegExp('(^|[/_-])' + issue + '([/_-]|$)').test(branch);
}

// ---------- 清单 ----------

const plan = [];
if (args.plan) {
  const text = readFileSync(args.plan, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const token = line.split(/\s+/)[0];
    const hash = token.indexOf('#');
    const repo = hash === -1 ? token : token.slice(0, hash);
    let issue = hash === -1 ? (line.split(/\s+/)[1] ?? '') : token.slice(hash + 1);
    issue = String(issue).replace(/^#/, '');
    if (!repo || !/^\d+$/.test(issue)) die(2, '清单格式不对: ' + rawLine);
    plan.push({ repo, issue: Number(issue) });
  }
} else {
  for (const part of args.issues.split(',')) {
    const token = part.trim();
    if (!token) continue;
    const hash = token.indexOf('#');
    if (hash <= 0) die(2, '--issues 格式不对: ' + token);
    const repo = token.slice(0, hash);
    const issue = token.slice(hash + 1);
    if (!/^\d+$/.test(issue)) die(2, '--issues 的号不是数字: ' + token);
    plan.push({ repo, issue: Number(issue) });
  }
}
if (!plan.length) die(2, '清单是空的');

// 同一个号可能出现在多行，去重。
const seen = new Set();
const tasks = plan.filter((e) => {
  const k = e.repo + '#' + e.issue;
  if (seen.has(k)) return false;
  seen.add(k);
  return true;
});

// ---------- 采集：只碰清单里的仓库 ----------

const root = realPath(args.root);
const repoNames = [...new Set(tasks.map((t) => t.repo))];
const repos = {};

for (const name of repoNames) {
  const dir = join(root, name);
  if (!existsSync(join(dir, '.git'))) {
    repos[name] = { missing: true, dir };
    continue;
  }
  trace('repo', name);
  const repoReal = realPath(dir);
  const slug = gitSlug(dir);
  const base = baseBranchOf(dir);
  const account = accountOf(root, dir);
  const env = tokenEnv(account);
  if (args.fetch && slug) run('git', ['-C', dir, 'fetch', 'origin', '--prune'], dir);

  const mainDirty = run('git', ['-C', dir, 'status', '--porcelain'], dir).split('\n').filter(Boolean).length;

  // 只看这个仓库里与本批 issue 相关的分支
  const issueNumbers = tasks.filter((t) => t.repo === name).map((t) => t.issue);
  const worktrees = [];
  for (const wt of worktreesOf(dir)) {
    const isMain = realPath(wt.path) === repoReal;
    if (isMain) {
      worktrees.push({ ...wt, isMain: true, dirty: mainDirty, ahead: 0, merged: true, pushed: true });
      continue;
    }
    if (!wt.branch || wt.detached) continue;
    const issues = issueNumbers.filter((n) => branchMatchesIssue(wt.branch, n));
    if (!issues.length) continue;
    trace('  task worktree', wt.path, wt.branch);
    const dirty = run('git', ['-C', wt.path, 'status', '--porcelain'], wt.path).split('\n').filter(Boolean).length;
    let ahead = 0;
    let merged = false;
    if (base) {
      ahead = Number(run('git', ['-C', wt.path, 'rev-list', '--count', 'origin/' + base + '..HEAD'], wt.path) || 0);
      merged = gitOk(['-C', wt.path, 'merge-base', '--is-ancestor', 'HEAD', 'origin/' + base], wt.path);
    }
    // 用本地 remote-tracking ref 判断是否已推送，--fetch 时已更新。
    const pushed = run('git', ['-C', dir, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/' + wt.branch], dir) !== '';
    worktrees.push({ path: wt.path, branch: wt.branch, detached: false, isMain: false, issues, dirty, ahead, merged, pushed });
  }

  // PR：每个仓库查一次，按 headRefName 建索引；只对本批未合并的分支用得上。
  const needPr = worktrees.filter((w) => !w.isMain && !w.merged);
  const prs = {};
  if (needPr.length && slug) {
    const list = ghJson(['pr', 'list', '--repo', slug, '--state', 'all', '--limit', '200', '--json', 'number,state,headRefName'], env);
    const byHead = new Map();
    for (const pr of Array.isArray(list) ? list : []) {
      if (!byHead.has(pr.headRefName)) byHead.set(pr.headRefName, pr);
    }
    for (const wt of needPr) {
      const pr = byHead.get(wt.branch);
      prs[wt.branch] = pr ? { number: pr.number, state: pr.state } : null;
    }
  }

  repos[name] = { missing: false, dir, slug, base, account, mainDirty, worktrees, prs };
}

// issue 状态：只查清单里的号
const issues = {};
for (const task of tasks) {
  const repo = repos[task.repo];
  if (!repo || repo.missing || !repo.slug) {
    issues[task.repo + '#' + task.issue] = { state: 'UNKNOWN' };
    continue;
  }
  const view = ghJson(['issue', 'view', String(task.issue), '--repo', repo.slug, '--json', 'number,state,title'], tokenEnv(repo.account));
  issues[task.repo + '#' + task.issue] = view ? { state: view.state, title: view.title } : { state: 'NOT_FOUND' };
}

// ---------- 判定 ----------

const SEV = { OK: 0, WARN: 1, FAIL: 2 };
const gates = { 1: [], 2: [], 3: [], 4: [], 5: [] };

for (const task of tasks) {
  const key = task.repo + '#' + task.issue;
  const repo = repos[task.repo];
  if (!repo || repo.missing) {
    for (const g of Object.values(gates)) g.push({ sev: 'FAIL', text: key + '：找不到仓库目录 ' + task.repo });
    continue;
  }
  const baseLabel = repo.base ? 'origin/' + repo.base : '（未找到基线分支）';
  const related = repo.worktrees.filter((w) => !w.isMain && (w.issues ?? []).includes(task.issue));

  // 3. 未提交：任务 worktree + 涉及仓库的主检出
  for (const wt of related) {
    if (wt.dirty > 0) gates[3].push({ sev: 'FAIL', text: wt.path.replace(root + '/', '') + '：' + wt.dirty + ' 项未提交' });
  }
  if (repo.mainDirty > 0) gates[3].push({ sev: 'FAIL', text: task.repo + '（主检出）：' + repo.mainDirty + ' 项未提交' });

  if (!related.length) {
    // 没有分支：可能任务已合并且 worktree 清理掉了，也可能根本没开工。
    const issue = issues[key];
    if (issue.state === 'CLOSED') {
      gates[1].push({ sev: 'OK', text: key + '：没有任务分支，issue 已关闭，视为已交付' });
      gates[2].push({ sev: 'OK', text: key + '：issue 已关闭' });
    } else {
      gates[1].push({ sev: 'FAIL', text: key + '：找不到对应分支，也没有已关闭的 issue —— 这个任务没落地' });
      gates[2].push({ sev: 'FAIL', text: key + '：没有分支可合并' });
      gates[5].push({ sev: 'FAIL', text: key + '：任务没有产物' });
    }
  }

  for (const wt of related) {
    const label = task.repo + ' ' + wt.branch;
    // 1. 需求完成
    if (wt.merged && wt.dirty === 0) {
      gates[1].push({ sev: 'OK', text: label + '：已合并且无遗留改动' });
    } else if (wt.ahead === 0 && wt.dirty === 0) {
      gates[1].push({ sev: 'WARN', text: label + '：没有任何提交或改动，确认这个任务是否真的做了' });
    } else {
      gates[1].push({ sev: 'OK', text: label + '：' + wt.ahead + ' 个提交 + ' + wt.dirty + ' 项未提交改动' });
    }
    // 2. PR 合并
    const pr = repo.prs[wt.branch];
    if (wt.merged) gates[2].push({ sev: 'OK', text: label + '：已并入 ' + baseLabel });
    else if (pr && pr.state === 'MERGED') gates[2].push({ sev: 'OK', text: label + '：PR #' + pr.number + ' 已合并' });
    else if (pr) gates[2].push({ sev: 'FAIL', text: label + '：PR #' + pr.number + ' 仍是 ' + pr.state + '，未合并' });
    else gates[2].push({ sev: 'FAIL', text: label + '：无 PR，且 ' + wt.ahead + ' 个提交不在 ' + baseLabel });
    // 5. 归档
    if (!wt.pushed && !wt.merged) gates[5].push({ sev: 'FAIL', text: label + '：分支未推送到 origin' });
    if (wt.dirty > 0) gates[5].push({ sev: 'FAIL', text: label + '：' + wt.dirty + ' 项未提交' });
    if (!wt.merged) gates[5].push({ sev: 'FAIL', text: label + '：分支未并入 ' + baseLabel });
  }

  // 4. issue 关闭
  const issue = issues[key];
  if (issue.state === 'CLOSED') {
    gates[4].push({ sev: 'OK', text: key + '：已关闭' });
  } else if (issue.state === 'NOT_FOUND') {
    gates[4].push({ sev: 'WARN', text: key + '：仓库里没有这个号（或账号无权访问）' });
  } else if (issue.state === 'UNKNOWN') {
    gates[4].push({ sev: 'WARN', text: key + '：查不到状态（缺 origin 或缺账号）' });
  } else {
    const allMerged = related.length > 0 && related.every((w) => w.merged);
    const anyDirty = related.some((w) => w.dirty > 0);
    if (allMerged && !anyDirty) {
      gates[4].push({ sev: 'WARN', text: key + '：代码已合并、无未提交，issue 仍 OPEN，该关了（' + (issue.title ?? '') + '）' });
    } else {
      gates[4].push({ sev: 'FAIL', text: key + '：仍 OPEN，分支未全部合并（' + (issue.title ?? '') + '）' });
    }
  }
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
  lines.push(blocked ? '结论: 还有阻塞项，不能说「做完了」。' : '结论: 五道闸门全绿，可以归档。');
  return { text: lines.join('\n'), blocked };
}

if (args.json) {
  process.stdout.write(JSON.stringify({ root, tasks, gates }, null, 2) + '\n');
  process.exit([1, 2, 3, 4, 5].some((n) => worst(gates[n]) >= SEV.FAIL) ? 1 : 0);
}
const { text, blocked } = render();
process.stdout.write('Home Repo 收尾检查（本批 ' + tasks.length + ' 个任务）\n根: ' + root + '\n' + text + '\n');
process.exit(blocked ? 1 : 0);
