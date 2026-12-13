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
// 退出码：0 = 无 FAIL，WARN 仍阻止清理与归档；1 = 有阻塞项；2 = 参数/环境错误。
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { run as execute, cliSignal } from '../../home-repo-coordinate/scripts/managed-process.mjs';
import { join } from 'node:path';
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

function trace(...parts) {
  if (process.env.WRAPUP_DEBUG) process.stderr.write('[wrap-up] ' + parts.join(' ') + '\n');
}

const BASE_CANDIDATES = ['test', 'main', 'master'];

async function run(cmd, args, cwd, accepted = [0]) {
  const result = await execute(cmd, args, { cwd, signal, accepted, maxBuffer: 8 << 20 });
  return result.code === 0 ? result.stdout : '';
}

async function gitOk(args, cwd) {
  return (await execute('git', args, { cwd, signal, accepted: [0, 1] })).code === 0;
}

/** 解析真实路径：macOS 上 /var 与 /private/var 会让字符串比较失效。 */
function realPath(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

async function gitSlug(dir) {
  const remote = (await run('git', ['-C', dir, 'config', '--get', 'remote.origin.url'], dir, [0, 1])).trim();
  return remote
    .replace(/^git@github\.com:/, '')
    .replace(/^https:\/\/github\.com\//, '')
    .replace(/\.git$/, '');
}

async function baseBranchOf(dir) {
  for (const name of BASE_CANDIDATES) {
    if (
      await run('git', ['-C', dir, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/' + name], dir, [0, 1])
    )
      return name;
  }
  return (await run('git', ['-C', dir, 'symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], dir, [0, 1]))
    .trim()
    .replace(/^refs\/remotes\/origin\//, '');
}

async function ghJson(args) {
  return JSON.parse(await run('gh', args));
}

async function worktreesOf(dir) {
  const out = await run('git', ['-C', dir, 'worktree', 'list', '--porcelain', '-z'], dir);
  if (!out.startsWith('worktree ') || !out.endsWith('\0\0')) throw new Error(`工作树清单不完整: ${dir}`);
  return out
    .slice(0, -2)
    .split('\0\0')
    .map((record) => {
      const fields = record.split('\0');
      const branch = fields.find((line) => line.startsWith('branch refs/heads/'));
      return { path: fields[0].slice(9), branch: branch?.slice(18) ?? '', detached: fields.includes('detached') };
    });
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
const repos = Object.create(null);

for (const name of repoNames) {
  if (['.', '..'].includes(name) || name.includes('/')) die(2, '无效的仓库名称');
  const dir = join(root, name);
  if (!existsSync(join(dir, '.git'))) {
    repos[name] = { missing: true, dir };
    continue;
  }
  trace('repo', name);
  const repoReal = realPath(dir);
  const slug = await gitSlug(dir);
  if (args.fetch) await run('git', ['-C', dir, 'fetch', 'origin', '--prune'], dir);
  const base = await baseBranchOf(dir);
  if (!base) throw new Error(`缺少可验证的基线: ${name}`);

  const mainDirty = (await run('git', ['-C', dir, 'status', '--porcelain', '-z'], dir))
    .split('\0')
    .filter(Boolean).length;

  // 只看这个仓库里与本批 issue 相关的分支
  const issueNumbers = tasks.filter((t) => t.repo === name).map((t) => t.issue);
  const worktrees = [];
  for (const wt of await worktreesOf(dir)) {
    const isMain = realPath(wt.path) === repoReal;
    if (isMain) {
      worktrees.push({ ...wt, isMain: true, dirty: mainDirty, ahead: 0, merged: true, pushed: true });
      continue;
    }
    if (!wt.branch || wt.detached) continue;
    const issues = issueNumbers.filter((n) => branchMatchesIssue(wt.branch, n));
    if (!issues.length) continue;
    trace('  task worktree', wt.path, wt.branch);
    const dirty = (await run('git', ['-C', wt.path, 'status', '--porcelain', '-z'], wt.path))
      .split('\0')
      .filter(Boolean).length;
    let ahead = 0;
    let merged = false;
    if (base) {
      ahead = Number(
        await run('git', ['-C', wt.path, 'rev-list', '--count', 'origin/' + base + '..HEAD'], wt.path),
      );
      if (!Number.isSafeInteger(ahead)) throw new Error('无效的提交计数');
      merged = await gitOk(['-C', wt.path, 'merge-base', '--is-ancestor', 'HEAD', 'origin/' + base], wt.path);
    }
    // 用本地 remote-tracking ref 判断是否已推送，--fetch 时已更新。
    const pushed =
      (await run(
        'git',
        ['-C', dir, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/' + wt.branch],
        dir,
        [0, 1],
      )) !== '';
    worktrees.push({
      path: wt.path,
      branch: wt.branch,
      detached: false,
      isMain: false,
      issues,
      dirty,
      ahead,
      merged,
      pushed,
    });
  }

  // PR：每个仓库查一次，按 headRefName 建索引；只对本批未合并的分支用得上。
  const needPr = worktrees.filter((w) => !w.isMain && !w.merged);
  const prs = Object.create(null);
  if (needPr.length && slug) {
    const list = await ghJson([
      'pr',
      'list',
      '--repo',
      slug,
      '--state',
      'all',
      '--limit',
      '200',
      '--json',
      'number,state,headRefName',
    ]);
    if (!Array.isArray(list)) throw new Error('PR 清单格式无效');
    const byHead = new Map();
    for (const pr of list) {
      if (!byHead.has(pr.headRefName)) byHead.set(pr.headRefName, pr);
    }
    for (const wt of needPr) {
      const pr = byHead.get(wt.branch);
      prs[wt.branch] = pr ? { number: pr.number, state: pr.state } : null;
    }
  }

  repos[name] = { missing: false, dir, slug, base, mainDirty, worktrees, prs };
}

// issue 状态：只查清单里的号
const issues = {};
for (const task of tasks) {
  const repo = repos[task.repo];
  if (!repo || repo.missing || !repo.slug) {
    issues[task.repo + '#' + task.issue] = { state: 'UNKNOWN' };
    continue;
  }
  const view = await ghJson([
    'issue',
    'view',
    String(task.issue),
    '--repo',
    repo.slug,
    '--json',
    'number,state,title',
  ]);
  if (!['OPEN', 'CLOSED'].includes(view?.state)) throw new Error('工单状态无效');
  issues[task.repo + '#' + task.issue] = { state: view.state, title: view.title };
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
    if (wt.dirty > 0)
      gates[3].push({ sev: 'FAIL', text: wt.path.replace(root + '/', '') + '：' + wt.dirty + ' 项未提交' });
  }
  if (repo.mainDirty > 0)
    gates[3].push({ sev: 'FAIL', text: task.repo + '（主检出）：' + repo.mainDirty + ' 项未提交' });

  if (!related.length) {
    // 没有分支：可能任务已合并且 worktree 清理掉了，也可能根本没开工。
    const issue = issues[key];
    if (issue.state === 'CLOSED') {
      gates[1].push({ sev: 'WARN', text: key + '：工单已关，缺少任务分支交付证据' });
      gates[2].push({ sev: 'WARN', text: key + '：需核实合并记录' });
      gates[5].push({ sev: 'WARN', text: key + '：归档证据不足' });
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
    else if (pr && pr.state === 'MERGED')
      gates[2].push({ sev: 'OK', text: label + '：PR #' + pr.number + ' 已合并' });
    else if (pr)
      gates[2].push({ sev: 'FAIL', text: label + '：PR #' + pr.number + ' 仍是 ' + pr.state + '，未合并' });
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
  } else if (issue.state === 'UNKNOWN') {
    gates[4].push({ sev: 'WARN', text: key + '：查不到状态（缺 origin 或缺账号）' });
  } else {
    const allMerged = related.length > 0 && related.every((w) => w.merged);
    const anyDirty = related.some((w) => w.dirty > 0);
    if (allMerged && !anyDirty) {
      gates[4].push({
        sev: 'WARN',
        text: key + '：代码已合并、无未提交，issue 仍 OPEN，该关了（' + (issue.title ?? '') + '）',
      });
    } else {
      gates[4].push({ sev: 'FAIL', text: key + '：仍 OPEN，分支未全部合并（' + (issue.title ?? '') + '）' });
    }
  }
}

if (gates[3].length) gates[5].push({ sev: 'FAIL', text: '工作区不干净' });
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
  process.stdout.write(JSON.stringify({ root, tasks, gates, checkedAt: Date.now() }, null, 2) + '\n');
  process.exitCode = [1, 2, 3, 4, 5].some((n) => worst(gates[n]) >= SEV.FAIL) ? 1 : 0;
} else {
  const { text, blocked } = render();
  process.stdout.write('Home Repo 收尾检查（本批 ' + tasks.length + ' 个任务）\n根: ' + root + '\n' + text + '\n');
  process.exitCode = blocked ? 1 : 0;
}
