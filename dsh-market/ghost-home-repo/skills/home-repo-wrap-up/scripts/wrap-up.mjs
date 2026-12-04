#!/usr/bin/env node
// wrap-up.mjs — Home Repo 收尾检查（需求完成 / PR 合并 / 未提交 / issue 关闭 / 会话归档）
//
// 用法:
//   node wrap-up.mjs --root <home> [--plan <file>] [--json] [--fetch]
//   node wrap-up.mjs --snapshot <file> [--plan <file>] [--json]     # 离线：用已采集的快照判定
//
// 清单格式同 audit-issues：每行 `repo 12` 或 `repo#12`；# 开头是注释。
// 不给 --plan 时按「各仓库所有非基线的 worktree 分支」自动收集。
//
// 五道闸门（任何一道 FAIL 都不能说「做完了」）:
//   1. 开发需求   worktree 有产物、验收命令有记录
//   2. PR 合并    分支提交已并入仓库基线分支
//   3. 未提交     所有 worktree 与主 checkout 都干净
//   4. issue 关闭 已合并且干净的 issue 仍 OPEN 就是漏关
//   5. 会话归档   分支已推送 + 无未提交 + 无未合并分支
//
// 退出码：0 = 全绿可归档；1 = 有阻塞项；2 = 参数/环境错误。
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

function die(code, message) {
  process.stderr.write(message + '\n');
  process.exit(code);
}

const args = { root: '', plan: '', snapshot: '', json: false, fetch: false };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const flag = argv[i];
  if (flag === '--root') args.root = argv[++i] ?? '';
  else if (flag === '--plan') args.plan = argv[++i] ?? '';
  else if (flag === '--snapshot') args.snapshot = argv[++i] ?? '';
  else if (flag === '--json') args.json = true;
  else if (flag === '--fetch') args.fetch = true;
  else if (flag === '-h' || flag === '--help') {
    process.stdout.write(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 24).join('\n') + '\n');
    process.exit(0);
  } else die(2, '未知参数: ' + flag);
}
if (!args.root && !args.snapshot) die(2, '需要 --root <home> 或 --snapshot <file>');

// ---------- 采集 ----------

const BASE_CANDIDATES = ['test', 'main', 'master'];

function run(cmd, cmdArgs, cwd) {
  try {
    // timeout 兜底：外部盘上的仓库、等凭据的 git 调用都可能卡住整个检查。
    return execFileSync(cmd, cmdArgs, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 }).trim();
  } catch {
    return '';
  }
}

function trace(...parts) {
  if (process.env.WRAPUP_DEBUG) process.stderr.write('[wrap-up] ' + parts.join(' ') + '\n');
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

/** 读 .ghswitch 声明的账号；读不到返回空串（沿用宿主 gh 默认身份）。 */
function accountOf(root, repoDir) {
  for (const dir of [repoDir, root]) {
    const file = join(dir, '.ghswitch');
    if (!existsSync(file)) continue;
    const name = readFileSync(file, 'utf8').split(/\r?\n/).map((s) => s.trim()).find((s) => s && !s.startsWith('#'));
    if (name) return name;
  }
  return '';
}

function tokenEnv(account) {
  if (!account) return process.env;
  const token = run('gh', ['auth', 'token', '--user', account]);
  return token ? { ...process.env, GH_TOKEN: token } : process.env;
}

function ghJson(ghArgs, env) {
  try {
    const out = execFileSync('gh', ghArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env });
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

function isAncestor(sha, ref, cwd) {
  try {
    execFileSync('git', ['-C', cwd, 'merge-base', '--is-ancestor', sha, ref], { stdio: 'ignore' });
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

function collect(root) {
  const snapshot = { root: realPath(root), homeSlug: gitSlug(root), repos: {}, issues: {}, prs: {}, accounts: {} };
  const repoDirs = [];
  const listing = run('ls', ['-1', root], root).split('\n').filter(Boolean);
  for (const name of listing) {
    if (name.startsWith('.') || name.endsWith('.worktrees') || name === 'node_modules' || name === 'worktrees') continue;
    const dir = join(root, name);
    if (!existsSync(join(dir, '.git'))) continue;
    repoDirs.push({ name, dir });
  }
  for (const { name, dir } of repoDirs) {
    trace('repo', name);
    const repoReal = realPath(dir);
    const slug = gitSlug(dir);
    const base = baseBranchOf(dir);
    const account = accountOf(root, dir);
    const env = tokenEnv(account);
    if (args.fetch) run('git', ['-C', dir, 'fetch', 'origin', '--prune'], dir);
    const worktrees = [];
    for (const wt of worktreesOf(dir)) {
      trace('  worktree', wt.path);
      const dirty = run('git', ['-C', wt.path, 'status', '--porcelain'], wt.path).split('\n').filter(Boolean).length;
      let ahead = 0;
      let merged = false;
      let pushed = false;
      if (base) {
        ahead = Number(run('git', ['-C', wt.path, 'rev-list', '--count', 'origin/' + base + '..HEAD'], wt.path) || 0);
        merged = isAncestor('HEAD', 'origin/' + base, wt.path);
      }
      if (wt.branch && slug) {
        // 用本地 remote-tracking ref 判断是否已推送：每个 worktree 跑一次 ls-remote 是网络调用，
        // 几十个 worktree 会把脚本拖到几分钟。--fetch 时已经更新过这些 ref。
        pushed = run('git', ['-C', dir, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/' + wt.branch], dir) !== '';
      }
      // 主检出按「真实路径等于仓库目录」判定，不能按「分支名等于基线分支」：
      // 有的仓库主检出停在 main，基线却是 test，那样会把 main 当成未合并的 feature 分支。
      // 也不能直接比较字符串：macOS 上 git 报 /private/var，调用方传的是 /var。
      const isMain = realPath(wt.path) === repoReal;
      worktrees.push({ path: wt.path, branch: wt.branch, detached: wt.detached, isMain, dirty, ahead, merged, pushed });
    }
    snapshot.repos[name] = { dir, slug, base, account, worktrees };
  }
  return snapshot;
}

function enrich(snapshot, plan) {
  // 每个仓库只查一次 PR 列表，按 headRefName 建索引——逐个 worktree 调 gh 会把
  // 十几分钟的检查拖成几十分钟。已合并进基线的分支不必查。
  const repoNames = [...new Set(plan.map((e) => e.repo))];
  for (const name of repoNames) {
    const repo = snapshot.repos[name];
    if (!repo) continue;
    const env = tokenEnv(repo.account);
    trace('enrich', name, repo.slug);
    const needsPr = repo.worktrees.filter((wt) => wt.branch && !wt.detached && !wt.merged && wt.branch !== repo.base);
    if (needsPr.length) {
      const prs = ghJson(['pr', 'list', '--repo', repo.slug, '--state', 'all', '--limit', '200',
        '--json', 'number,state,headRefName'], env);
      const byHead = new Map();
      for (const pr of Array.isArray(prs) ? prs : []) {
        if (!byHead.has(pr.headRefName)) byHead.set(pr.headRefName, pr);
      }
      for (const wt of needsPr) {
        const pr = byHead.get(wt.branch);
        snapshot.prs[name + '@' + wt.branch] = pr ? { number: pr.number, state: pr.state } : null;
      }
    }
    for (const entry of plan) {
      if (entry.repo !== name) continue;
      const key = name + '#' + entry.issue;
      if (key in snapshot.issues) continue;
      const issue = ghJson(['issue', 'view', String(entry.issue), '--repo', repo.slug, '--json', 'number,state,title'], env);
      snapshot.issues[key] = issue ? { state: issue.state, title: issue.title } : { state: 'NOT_FOUND', title: '' };
    }
  }
  return snapshot;
}

// ---------- 判定 ----------

const SEV = { OK: 0, WARN: 1, FAIL: 2 };

function judge(snapshot, plan) {
  const gates = { 1: [], 2: [], 3: [], 4: [], 5: [] };
  const repoNames = plan.length ? [...new Set(plan.map((e) => e.repo))] : Object.keys(snapshot.repos);

  for (const name of repoNames) {
    const repo = snapshot.repos[name];
    if (!repo) {
      for (const g of Object.values(gates)) g.push({ sev: 'FAIL', text: name + '：找不到仓库目录（或缺 origin）' });
      continue;
    }
    const baseLabel = repo.base ? 'origin/' + repo.base : '（未找到基线分支）';
    for (const wt of repo.worktrees) {
      const short = wt.path.replace(snapshot.root + '/', '');
      const label = wt.branch ? name + ' ' + wt.branch : short;
      // 主检出只查未提交；它不是「一个任务分支」，不该进 PR/归档闸门。
      if (wt.isMain || wt.detached) {
        if (wt.dirty > 0) {
          gates[3].push({ sev: 'FAIL', text: short + '：主检出有 ' + wt.dirty + ' 项未提交' });
          gates[5].push({ sev: 'FAIL', text: short + '：主检出有 ' + wt.dirty + ' 项未提交' });
        }
        continue;
      }
      // 2. PR 合并
      const pr = snapshot.prs[name + '@' + wt.branch];
      if (wt.merged) {
        gates[2].push({ sev: 'OK', text: label + '：已并入 ' + baseLabel });
      } else if (pr && pr.state === 'MERGED') {
        gates[2].push({ sev: 'OK', text: label + '：PR #' + pr.number + ' 已合并' });
      } else if (pr) {
        gates[2].push({ sev: 'FAIL', text: label + '：PR #' + pr.number + ' 仍是 ' + pr.state + '，未合并' });
      } else {
        gates[2].push({ sev: 'FAIL', text: label + '：无 PR，且 ' + wt.ahead + ' 个提交不在 ' + baseLabel });
      }
      // 1. 需求完成（有产物 = 提交或改动；都没产出说明空跑）
      if (wt.merged && wt.dirty === 0) {
        // 已合并的分支 ahead 天然是 0，不能当成「空跑」。
        gates[1].push({ sev: 'OK', text: label + '：已合并且无遗留改动' });
      } else if (wt.ahead === 0 && wt.dirty === 0) {
        gates[1].push({ sev: 'WARN', text: label + '：没有任何提交或改动，确认这个任务是否真的做了' });
      } else {
        gates[1].push({ sev: 'OK', text: label + '：' + wt.ahead + ' 个提交 + ' + wt.dirty + ' 项未提交改动' });
      }
      // 3. 未提交
      if (wt.dirty > 0) gates[3].push({ sev: 'FAIL', text: short + '：' + wt.dirty + ' 项未提交' });
      // 5. 归档
      if (!wt.pushed && !wt.merged) gates[5].push({ sev: 'FAIL', text: label + '：分支未推送到 origin' });
      if (wt.dirty > 0) gates[5].push({ sev: 'FAIL', text: label + '：' + wt.dirty + ' 项未提交' });
      if (!wt.merged) gates[5].push({ sev: 'FAIL', text: label + '：分支未并入 ' + baseLabel });
    }
  }

  // 4. issue 关闭
  for (const entry of plan) {
    const key = entry.repo + '#' + entry.issue;
    const issue = snapshot.issues[key];
    const repo = snapshot.repos[entry.repo];
    if (!issue) {
      gates[4].push({ sev: 'WARN', text: key + '：没有 issue 状态（未查询）' });
      continue;
    }
    if (issue.state === 'CLOSED') {
      gates[4].push({ sev: 'OK', text: key + '：已关闭' });
      continue;
    }
    if (issue.state === 'NOT_FOUND') {
      gates[4].push({ sev: 'WARN', text: key + '：该仓库没有这个号（分支名推出来的号可能不是 issue，或账号无权访问）' });
      continue;
    }
    // 该 issue 的所有分支是否都已合并、无未提交
    const related = repo ? repo.worktrees.filter((wt) => wt.branch && !wt.detached && wt.branch.includes(String(entry.issue))) : [];
    const allMerged = related.length > 0 && related.every((wt) => wt.merged);
    const anyDirty = related.some((wt) => wt.dirty > 0);
    if (allMerged && !anyDirty) {
      gates[4].push({ sev: 'WARN', text: key + '：代码已合并、无未提交，issue 仍 OPEN，该关了（' + issue.title + '）' });
    } else if (related.length === 0) {
      gates[4].push({ sev: 'WARN', text: key + '：仍 OPEN，且没找到对应分支，确认是否已完成（' + issue.title + '）' });
    } else {
      gates[4].push({ sev: 'FAIL', text: key + '：仍 OPEN，分支未全部合并（' + issue.title + '）' });
    }
  }

  // 5. 归档总判定
  if (gates[5].length === 0) gates[5].push({ sev: 'OK', text: '所有分支已推送并合并、无未提交，可以归档' });
  return gates;
}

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

function render(gates) {
  const lines = [];
  let blocked = false;
  for (const n of [1, 2, 3, 4, 5]) {
    const rows = gates[n];
    const w = worst(rows);
    if (n === 5 && w >= SEV.FAIL) blocked = true;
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

// ---------- 入口 ----------

let plan = [];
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
  if (!plan.length) die(2, '清单是空的');
}

const snapshot = args.snapshot
  ? JSON.parse(readFileSync(args.snapshot, 'utf8'))
  : enrich(collect(args.root), plan);

if (!plan.length) {
  // 没有清单：用各仓库的非基线 worktree 分支反推 issue 号
  for (const [name, repo] of Object.entries(snapshot.repos)) {
    for (const wt of repo.worktrees) {
      if (!wt.branch || wt.detached || wt.isMain) continue;
      const m = /(?:^|[\/-])(\d+)(?:-|$)/.exec(wt.branch);
      if (m) plan.push({ repo: name, issue: Number(m[1]) });
    }
  }
  // 多个分支会推出同一个号（123-ton-a、123-ton-b），去重后再查，否则 issue 状态会重复列。
  const seen = new Set();
  plan = plan.filter((e) => {
    const k = e.repo + '#' + e.issue;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (plan.length && !args.snapshot) enrich(snapshot, plan);
}

const gates = judge(snapshot, plan);
if (args.json) {
  process.stdout.write(JSON.stringify({ root: snapshot.root, plan, gates }, null, 2) + '\n');
  process.exit(worst([5].flatMap((n) => gates[n])) >= SEV.FAIL || [1, 2, 3, 4].some((n) => worst(gates[n]) >= SEV.FAIL) ? 1 : 0);
}
const { text, blocked } = render(gates);
process.stdout.write('Home Repo 收尾检查\n根: ' + (snapshot.root || '(snapshot)') + '\n' + text + '\n');
process.exit(blocked ? 1 : 0);
