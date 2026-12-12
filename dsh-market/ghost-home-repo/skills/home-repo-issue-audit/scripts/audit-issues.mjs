#!/usr/bin/env node
// audit-issues.mjs — Home Repo issue 体检（归属 / 总 issue 引用 / 验收标准）
//
// 用法:
//   node audit-issues.mjs --root <home> --plan <file> [--json]
//   node audit-issues.mjs --root <home> --issues "GhostNexus#12,GhostCodexSentinel#37" [--json]
//   node audit-issues.mjs --plan <file> --inventory <json> [--json]     # 离线/测试，不调用 gh
//
// 清单格式：每行 `repo 12` 或 `repo#12`；整行以 # 开头是注释；行内多余内容忽略。
//
// --inventory 结构（离线替身）:
//   { "homeSlug": "owner/home",
//     "repos":   { "GhostNexus": "owner/GhostNexus" },
//     "issues":  { "GhostNexus": { "12": { "title": "…", "body": "…" } } },
//     "homeIssues": { "9": { "title": "…" } } }
//
// 退出码：0 = 无 ERROR；1 = 有 ERROR；2 = 参数/环境错误。
import { readFileSync } from 'node:fs';
import { run as execute, cliSignal } from '../../home-repo-coordinate/scripts/managed-process.mjs';
import { join } from 'node:path';
const signal = cliSignal();

function die(code, message) {
  process.stderr.write(message + '\n');
  process.exit(code);
}

const args = { root: '', plan: '', issues: '', inventory: '', json: false };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const flag = argv[i];
  if (flag === '--root') args.root = argv[++i] ?? '';
  else if (flag === '--plan') args.plan = argv[++i] ?? '';
  else if (flag === '--issues') args.issues = argv[++i] ?? '';
  else if (flag === '--inventory') args.inventory = argv[++i] ?? '';
  else if (flag === '--json') args.json = true;
  else if (flag === '-h' || flag === '--help') {
    process.stdout.write(
      readFileSync(new URL(import.meta.url), 'utf8')
        .split('\n')
        .slice(1, 22)
        .join('\n') + '\n',
    );
    process.exit(0);
  } else die(2, '未知参数: ' + flag);
}

if (!args.plan && !args.issues) die(2, '需要 --plan <file> 或 --issues "repo#12,..."');
if (!args.inventory && !args.root) die(2, '需要 --root <home>（或用 --inventory 离线）');

/** 解析清单文本：`repo 12` / `repo#12`，每行一条。 */
function parsePlan(text) {
  const entries = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const token = line.split(/\s+/)[0];
    const hash = token.indexOf('#');
    const repo = hash === -1 ? token : token.slice(0, hash);
    let issue = hash === -1 ? (line.split(/\s+/)[1] ?? '') : token.slice(hash + 1);
    issue = String(issue).replace(/^#/, '');
    if (!repo || !/^\d+$/.test(issue)) die(2, `清单格式不对: ${rawLine}`);
    entries.push({ repo, issue: Number(issue), raw: `${repo}#${issue}` });
  }
  if (entries.length === 0) die(2, '清单是空的');
  return entries;
}

function parseInline(spec) {
  const entries = [];
  for (const part of spec.split(',')) {
    const token = part.trim();
    if (!token) continue;
    const hash = token.indexOf('#');
    if (hash <= 0) die(2, `--issues 格式不对: ${token}`);
    const repo = token.slice(0, hash);
    const issue = token.slice(hash + 1);
    if (!/^\d+$/.test(issue)) die(2, `--issues 的号不是数字: ${token}`);
    entries.push({ repo, issue: Number(issue), raw: `${repo}#${issue}` });
  }
  if (entries.length === 0) die(2, '--issues 是空的');
  return entries;
}

/** 从目录的 origin 解析 owner/repo。 */
async function gitSlug(dir) {
  const remote = (await execute('git', ['-C', dir, 'remote', 'get-url', 'origin'], { signal })).stdout.trim();
  return remote
    .replace(/^git@github\.com:/, '')
    .replace(/^https:\/\/github\.com\//, '')
    .replace(/\.git$/, '');
}

function loadInventory(path) {
  let data;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    die(2, `读不了 --inventory: ${error.message}`);
  }
  const repos = data.repos ?? {};
  const issues = data.issues ?? {};
  const homeIssues = data.homeIssues ?? {};
  return {
    homeSlug: data.homeSlug ?? '',
    repoSlug: (repo) => repos[repo] ?? '',
    issue: (repo, number) => issues?.[repo]?.[String(number)],
    homeIssue: (number) => homeIssues?.[String(number)],
  };
}

async function liveSource(root) {
  const homeSlug = await gitSlug(root);
  const homes = new Map(),
    slugs = new Map();
  async function view(slug, number, fields) {
    if (!slug) throw new Error('无法确定仓库');
    const out = await execute('gh', ['issue', 'view', String(number), '--repo', slug, '--json', fields], {
      signal,
    });
    const data = JSON.parse(out.stdout);
    if (data?.number !== Number(number)) throw new Error('工单响应不匹配');
    return data;
  }
  return {
    homeSlug,
    async repoSlug(repo) {
      if (!slugs.has(repo)) slugs.set(repo, await gitSlug(join(root, repo)));
      return slugs.get(repo);
    },
    async issue(repo, number) {
      return view(await this.repoSlug(repo), number, 'number,title,body');
    },
    async homeIssue(number) {
      if (!homes.has(number)) homes.set(number, await view(homeSlug, number, 'number,title'));
      return homes.get(number);
    },
  };
}

const TOTAL_REF = /关联\s*Home\s*Repo\s*总\s*issue\s*#(\d+)/i;
const ACCEPTANCE = /(^|\n)\s*#{1,6}\s*(验收|完成标准|acceptance)/i;

async function check(entry, source) {
  const slug = await source.repoSlug(entry.repo);
  if (!slug)
    return {
      ...entry,
      status: 'ERROR',
      code: 'UNKNOWN-REPO',
      detail: `找不到子仓库目录 ${entry.repo}（或缺 origin）`,
    };
  const issue = await source.issue(entry.repo, entry.issue);
  if (!issue) {
    const home = await source.homeIssue(entry.issue);
    if (home) {
      return {
        ...entry,
        status: 'ERROR',
        code: 'MISPLACED',
        detail: `#${entry.issue} 在 Home Repo（${source.homeSlug}）：${home.title ?? ''}`,
      };
    }
    return { ...entry, status: 'ERROR', code: 'MISSING', detail: `${slug} 与 Home Repo 都没有 #${entry.issue}` };
  }
  const body = String(issue.body ?? '');
  const warnings = [];
  const total = TOTAL_REF.exec(body);
  if (!total) {
    warnings.push({ code: 'NO-TOTAL', detail: '正文缺「关联 Home Repo 总 issue #N」' });
  } else if (source.homeSlug && !(await source.homeIssue(total[1]))) {
    warnings.push({ code: 'BAD-TOTAL', detail: `引用的总 issue #${total[1]} 在 Home Repo 里不存在` });
  }
  if (!ACCEPTANCE.test(body)) warnings.push({ code: 'NO-ACCEPT', detail: '正文没有验收标准段落' });
  return { ...entry, status: warnings.length ? 'WARN' : 'OK', title: issue.title ?? '', warnings };
}

const entries = args.plan ? parsePlan(readFileSync(args.plan, 'utf8')) : parseInline(args.issues);
const source = args.inventory ? loadInventory(args.inventory) : await liveSource(args.root);
const results = [];
for (const entry of entries) {
  try {
    results.push(await check(entry, source));
  } catch (error) {
    results.push({ ...entry, status: 'ERROR', code: 'QUERY-FAILED', detail: error.message });
    if (signal.aborted) break;
  }
}
const counts = { OK: 0, WARN: 0, ERROR: 0 };
for (const result of results) counts[result.status] += 1;

if (args.json) {
  process.stdout.write(JSON.stringify({ ok: counts.ERROR === 0, counts, results }, null, 2) + '\n');
  process.exitCode = counts.ERROR === 0 ? 0 : 1;
} else {
  const width = Math.max(...results.map((r) => r.raw.length));
  for (const result of results) {
    const head = result.raw.padEnd(width);
    if (result.status === 'OK') process.stdout.write(`${head}  OK\n`);
    else if (result.status === 'ERROR')
      process.stdout.write(`${head}  ERROR  ${result.code.padEnd(13)}${result.detail}\n`);
    else {
      process.stdout.write(`${head}  WARN   ${result.warnings.map((w) => w.code).join(',')}\n`);
      for (const warning of result.warnings)
        process.stdout.write(`${' '.repeat(width)}         ${warning.code}: ${warning.detail}\n`);
    }
  }
  process.stdout.write(
    `\n共 ${results.length} 条：OK ${counts.OK} / WARN ${counts.WARN} / ERROR ${counts.ERROR}\n`,
  );
  process.exitCode = counts.ERROR === 0 ? 0 : 1;
}
