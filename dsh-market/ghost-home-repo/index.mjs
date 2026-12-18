import { scriptNotice } from './skills/home-repo-init/scripts/managed-scripts.mjs';
import { repository, prepare, locateIssue } from './skills/home-repo-coordinate/scripts/worktree.mjs';
import { run as execFileAsync } from './skills/home-repo-coordinate/scripts/managed-process.mjs';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, watch } from 'node:fs';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Schema from '@deepseek-ai/schemastery';

export const name = 'ghost-home-repo';

// 字段结构对齐 DSH 的 Subagent 设置：默认模型 + 允许模型列表。
export const Config = Schema.object({
  tier2Provider: Schema.string().default('').volatile()
    .description('第二层（执行负责人）的 LLM provider，如 magpie'),
  tier2Model: Schema.string().default('').volatile()
    .description('第二层模型 id，如 codex/gpt-6.2-sol；留空则继承父会话'),
  tier2ReasoningEffort: Schema.string().default('').volatile()
    .description('第二层推理强度，留空由宿主自动选择'),
  tier3Provider: Schema.string().default('').volatile()
    .description('第三层（实际执行）的 LLM provider'),
  tier3Model: Schema.string().default('').volatile()
    .description('第三层模型 id，如 codex/gpt-6.1-terra；留空则继承父会话'),
  tier3ReasoningEffort: Schema.string().default('').volatile()
    .description('第三层推理强度，留空由宿主自动选择'),
  activation: Schema.union(['auto', 'always', 'never']).default('auto').volatile()
    .description('auto：只在含 .dsh-home-repo 标记的 Home Repo 内生效；always：所有会话；never：关闭'),
  lockModels: Schema.boolean().default(true).volatile()
    .description('锁定分层：开启后拒绝调用方指定 provider/model，子代理不能自选'),
  guardBlockDirectDelegation: Schema.boolean().default(true).volatile()
    .description('拦截 Home Repo 框架内（含执行层）直接调用 subagent / subagent_fork，强制走 work_assign'),
  announceMode: Schema.boolean().default(false).volatile()
    .description('把「当前处于 Home Repo 模式」写进每个 agent 的 system prompt；默认关闭，需在设置页手动开启'),
});
export const inject = ['skills', 'tools'];

// 宿主进程的 PATH 可能为空（例如 PTC 沙箱），用绝对 shell 路径并兜底 PATH。
const SCRIPT_ENV = { ...process.env, PATH: process.env.PATH || '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin' };
const VERIFY_SCRIPT = fileURLToPath(new URL('./skills/home-repo-coordinate/scripts/verify-boundaries.mjs', import.meta.url));

// Home Repo 模式的标记文件。只有存在它的目录（或其子目录）才启用分层与拦截，
// 普通会话不受影响。
const HOME_MARKER = '.dsh-home-repo';

/** 从 cwd 往上找标记文件；找到返回那个目录，否则 undefined。 */
function findHomeRoot(start) {
  if (typeof start !== 'string' || !start) return undefined;
  let dir = start;
  for (let i = 0; i < 8; i++) {
    try {
      if (existsSync(join(dir, HOME_MARKER))) return dir;
    } catch { /* noop */ }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

function activationMode(config) {
  const mode = cfgValue(config?.activation);
  return mode === 'always' || mode === 'never' ? mode : 'auto';
}

// ---------- Home Repo 模式提示（system prompt runtime context） ----------
// 「明确告诉当前工作区你处在 Home Repo 模式」这件事不能靠人记：这里把规则写进每个
// agent 的 system prompt，按它自己的 cwd 与深度生成。协调者看到派单/issue 归属纪律，
// 执行者看到写入边界。装配在每次请求时做，cwd 变了、标记被删了都立刻跟着变。
function agentIdOf(agent) {
  const id = agent?.id ?? agent?.session?.id ?? agent?.session?.header?.id;
  return typeof id === 'string' && id ? id : undefined;
}

function agentCwd(agent) {
  return agent?.session?.header?.cwd;
}

function agentDepth(agent) {
  // 深度以持久化的 session header 为准；agent.options 不一定带 subagentDepth。
  return agent?.session?.header?.delegationDepth ?? agent?.options?.subagentDepth ?? 0;
}

function tierSummary(config) {
  const fmt = (depth) => {
    const route = tierRouteOf(config, depth);
    if (!route) return '继承父会话';
    return `${route.provider}/${route.model}` + (route.reasoningEffort ? `（推理强度 ${route.reasoningEffort}）` : '');
  };
  return [
    `第二层（执行负责人）: ${fmt(1)}`,
    `第三层（实际执行）: ${fmt(2)}`,
  ].join('\n');
}

/** 生成 Home Repo 模式的说明文本；不在框架内返回空串（不污染普通会话）。 */
function homeModeText(agent, config, resolveWorkdir) {
  // 默认不注入：只有用户在设置页明确开启「模式提示」时才写进 system prompt。
  if (!agent || cfgValue(config?.announceMode) !== true) return '';
  if (activationMode(config) === 'never') return '';
  const cwd = agentCwd(agent);
  const depth = agentDepth(agent);
  const assigned = depth > 0 && typeof resolveWorkdir === 'function' ? resolveWorkdir(agent) : undefined;
  const root = findHomeRoot(assigned) ?? findHomeRoot(cwd) ?? (activationMode(config) === 'always' ? (assigned ?? cwd) : undefined);
  if (!root) return '';
  if (depth > 0) {
    // dsh-subagent 会把父会话 header.cwd（Home Repo 根）抄给子代理；未命中运行期映射时不要误报根目录。
    const displayCwd = assigned ?? (cwd && cwd !== root ? cwd : '（见派单任务书中的 worktree 路径）');
    return [
      `## Home Repo 模式：第 ${depth + 1} 层执行者`,
      '',
      `Home Repo 根: ${root}`,
      `工作目录:     ${displayCwd}`,
      '',
      '规则：',
      '- 只在自己的 worktree 内写入；主 checkout（`' + root + '/<repo>`）与其他仓库只读。',
      '- 需要别的仓库的信息或改动，用 send_message 报告 lead，不要自己去翻、更不要自己去改。',
      '- 每次 bash 调用都带 workdir，文件用绝对路径（cd 不跨调用持久）。',
      '- 完工时先写一行 `workdir: <实际工作目录>`，再写状态（done/partial/blocked）、改动清单与验证结果。',
    ].join('\n');
  }
  return [
    '## Home Repo 模式：协调者',
    '',
    `当前工作区属于 Home Repo 协调仓库: ${root}（标记文件 ${HOME_MARKER}）`,
    '',
    'issue 归属（最容易错的一条）：',
    '- work_assign 的 issue 号属于**目标子仓库**，不是 Home Repo 的编号。',
    '- 子仓库 issue 必须建在子仓库里：用 work_issue({repo, title, body, homeIssue}) 或 gh issue create -R <owner>/<repo>，body 引用 Home Repo 总 issue #N。',
    '- Home Repo 仓库自己只放总 issue（跨仓库设计、任务清单）；建错地方 work_assign 会抓不到需求。',
    '',
    '派单：',
    '- 新建用 work_assign({repo, issue, slug})，目录为 worktrees/<repo>-<slug>，续接用 worktree 绝对路径，禁止按名称推断归属；框架内（含执行层）直接调 subagent / subagent_fork 会被拒绝。',
    '- 同仓库独立任务默认并行，每项使用不同工作树和分支。仅因实际依赖、写入冲突或独占资源等待。同波连续派单；单个任务回报后可立即用同一 baseline 单独核验并推进，无需等最慢项。',
    '- 并发槽位 8 且整棵树共享，一波最多派 3 个，给第三层留嵌套余量。',
    '- 派单前 work_verify({mode:"snapshot", repos:[...本波去重后的子仓库目录名]})；保存返回的 baseline。单任务回报后可先 work_verify({mode:"check", baseline, worktrees:[已完成 worktree]})，波末收口时再传本波全部 worktree 总核对一次。',
    '- 运行中查看子代理进度或是否停滞优先用只读 work_status，避免高频轮询或无故 send_message 打扰。',
    '- 核验只由根负责人执行。缺基线、取消、超时或 ERROR 时停止派单和清理，确认回收后再处理。',
    '',
    '收尾清理只查当前会话派单与交付记录中明确的工单、PR、工作树和分支。按 home-repo-wrap-up 的会话清单逐项核对，禁止按同号扩展范围。',
    '分层模型（本插件事先绑定，子代理不能自选）：',
    tierSummary(config),
  ].join('\n');
}

const PR_DELIVERY_PROMPT = [
  '## Home Repo PR 交付',
  '编写 PR 正文、创建 PR 或推送新候选前，调用 `skill({ name: "pr-review-diagrams" })` 并按技能交付审查图。',
].join('\n');

// ---------- work_verify：跨仓库改动边界核查 ----------
// 不依赖任何 DSH 包：直接构造 ToolDefinition（name/description/parameters/output/execute）。
function workVerifyTool(ctx = {}) {
  return {
    name: 'work_verify',
    description: '核对本批改动边界。每波由根负责人做一次 snapshot，check 必须传回同批 baseline，并只核验本批预期 worktree 及其所属仓库的主检出：只读工作区状态、当前检出 HEAD 和文件内容变化，不扫描其他会话或其他分支。按父仓 gitlink 检查子模块修改及指针，独立检出不单列为业务仓库。派单前用 mode=snapshot 记基线，派单后跑 check 验收；一波并行多个子代理时用 worktrees 数组一次传本批全部预期 worktree。',
    parameters: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'home repo 绝对路径；省略时用当前会话工作目录' },
        mode: { type: 'string', enum: ['check', 'snapshot'], description: '默认 check；snapshot 记录新基线' },
        repos: { type: 'array', items: { type: 'string' }, description: '仅 snapshot 使用。本波目标子仓库目录名：限定基线只记录这些仓库的主检出，并在从 Home Repo 根发起时初始化本地 Git 账号；省略时记录所有仓库主检出，仍不扫描关联工作树' },
        repo: { type: 'string', description: '仓库目录名，如 ghost-agent-market' },
        issue: { type: 'string', description: 'issue 号' },
        slug: { type: 'string', description: 'worktree 短名，如 home-repo-isolation' },
        worktree: { type: 'string', description: '期望被改动的单个 worktree 绝对路径；省略时由仓库和工单记录定位' },
        worktrees: { type: 'array', items: { type: 'string' }, description: '批量核验：一波并行多个子代理时，一次传入本波全部预期的 worktree 绝对路径' },
        baseline: { type: 'string', description: 'check 必填，使用同批 snapshot 返回的 baseline' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          exitCode: { type: 'number' },
          baseline: { type: 'string' },
          report: { type: 'string' },
        },
        required: ['ok', 'report'],
      },
      render(_args, value) { return [{ type: 'text', text: value.report }]; },
    },
    async execute(args, exec) {
      const header = exec?.agent?.session?.header;
      const cwd = header?.cwd;
      const root = args.root ?? findHomeRoot(cwd) ?? cwd ?? process.cwd();
      const mode = args.mode ?? 'check';
      if (mode === 'check' && !args.baseline) return { ok: false, exitCode: 2, report: 'ERROR: check 必须提供本波 snapshot 返回的 baseline' };
      const argv = [VERIFY_SCRIPT, mode, '--root', root];
      if (header?.id) argv.push('--session', header.id);
      if (args.baseline) argv.push('--baseline', args.baseline);
      // 预期目录：worktrees 数组 > worktree（字符串，或模型手滑传成数组）> 仓库和工单记录定位。
      const expected = [];
      const push = (value) => {
        if (Array.isArray(value)) for (const item of value) push(item);
        else if (typeof value === 'string' && value.trim()) expected.push(value.trim().replace(/\/+$/, ''));
      };
      push(args.worktrees);
      push(args.worktree);
      if (expected.length === 0 && args.repo && args.issue) {
        try { expected.push(await locateIssue(root, args.repo, args.issue, exec?.signal)); }
        catch (e) { return { ok: false, exitCode: 2, report: `ERROR: ${e.message}` }; }
      }
      if (mode === 'check' && expected.length === 0) {
        return { ok: false, exitCode: 2, report: 'ERROR: check 至少需要一个预期 worktree（worktrees/worktree 或 repo+issue），不扫描全部工作树' };
      }
      if (mode === 'check') for (const path of expected) argv.push('--expect', path);
      try {
        let env = SCRIPT_ENV;
        if (mode === 'snapshot' && args.repos?.length && cwd && !agentDepth(exec.agent)) {
          const stat = name => lstat(join(cwd, name)).catch(error => {
            if (error.code !== 'ENOENT') throw error;
          });
          const marker = await stat(HOME_MARKER);
          const declaration = marker && await stat('.ghswitch');
          if (declaration) {
            const [rootInfo, cwdInfo] = await Promise.all([lstat(root), lstat(cwd)]);
            if (!marker.isFile() || !declaration.isFile() || !rootInfo.isDirectory() || !cwdInfo.isDirectory()
                || await realpath(cwd) !== await realpath(root)) {
              return { ok: false, exitCode: 2, report: 'ERROR: 账号初始化要求从真实 Home Repo 根发起' };
            }
            const { GH_CONFIG_DIR: _ambientProfile, ...baseEnv } = SCRIPT_ENV;
            try {
              env = ghEnvFor(ctx, cwd, baseEnv);
            } catch {
              return { ok: false, exitCode: 2, report: 'ERROR: 无法解析 Home Repo 的 Station 账号环境' };
            }
            argv.push('--init-identity');
          }
        }
        if (mode === 'snapshot') for (const repo of args.repos ?? []) argv.push(`--repo=${repo}`);
        const { stdout, stderr, code } = await execFileAsync(process.execPath, argv, {
          cwd: root, env, timeout: 185000, grace: 3000, signal: exec?.signal, accepted: [0, 1, 2],
        });
        const report = `${stdout}${stderr}`.trim();
        const baseline = mode === 'snapshot' ? /^基线已记录: (.+)/.exec(stdout)?.[1] : undefined;
        if (code === 0 && mode === 'snapshot' && !baseline) return { ok:false, exitCode:2, report:'ERROR: 未取得基线' };
        return { ok: code === 0, exitCode: code, report, ...(baseline ? {baseline} : {}) };
      } catch (error) {
        const code = exec?.signal?.aborted ? 130 : /timeout/.test(error.message) ? 124 : 2;
        const detail = error?.stderr?.trim();
        const why = [error?.name, error?.message, error?.path].filter(Boolean).join(' | ');
        return { ok: false, exitCode: code, report: detail || `verify 失败 (exit ${code}) [root=${root}]${why ? `: ${why}` : ''}` };
      }
    },
  };
}

// ---------- 内置 skill（插件自带，静态注册） ----------
const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));
const bundledCandidates = catalog.skills.map(({ name, description, invocation }) => ({
  name, description, invocation,
  provider: 'ghost-home-repo', source: 'bundled', rank: 600,
  resourceBase: { kind: 'directory', path: fileURLToPath(new URL(`./skills/${name}/`, import.meta.url)) },
  locator: new URL(`./skills/${name}/SKILL.md`, import.meta.url),
}));

// ---------- 子仓库 skill 发现（动态 Provider，决策见 docs/adr/0001） ----------
const SKIP_TOP = new Set(['node_modules', 'worktrees']);
const RANK_REPO_DSH = 150;    // 子仓库 .dsh/skills（对应 DSH 原生 project-dsh=100 的相对次序）
const RANK_REPO_AGENTS = 250; // 子仓库 .agents/skills（对应原生 project-agents=200）
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// 名称归一化（ADR 0001 D2）：转小写 → 仅保留 [a-z] 与连字符 → 合并连续连字符 → 去首尾连字符。
// 不分词、不拆驼峰：GhostCodexSentinel → ghostcodexsentinel；Ghost-Codex-Sentinel → ghost-codex-sentinel。
function normalizePrefix(dirName) {
  return dirName.toLowerCase().replace(/[^a-z-]/g, '').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
}

// 读 SKILL.md frontmatter 的 name/description（仅取头部 4KB，单行 YAML 子集）
async function readFrontmatter(file) {
  let raw;
  try { raw = await readFile(file, 'utf8'); } catch { return undefined; }
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw.slice(0, 4096));
  if (!m) return undefined;
  const field = (key) => {
    const r = new RegExp(`^${key}:\\s*(.+)\\s*$`, 'm').exec(m[1]);
    return r ? r[1].replace(/^["']|["']$/g, '') : undefined;
  };
  return { name: field('name'), description: field('description') };
}

// 扫描 cwd 一层子目录中的 .dsh/skills 与 .agents/skills（ADR 0001 D5，黑名单制）
async function scanRepoSkills(cwd, warn, signal) {
  let top;
  try { top = await readdir(cwd, { withFileTypes: true }); } catch { return { candidates: [], watchDirs: [] }; }
  const candidates = [];
  const watchDirs = [];
  const seen = new Set();
  for (const entry of top) {
    if (signal.aborted) break;
    if (!entry.isDirectory()) continue;
    const repo = entry.name;
    if (repo.startsWith('.') || repo.endsWith('.worktrees') || SKIP_TOP.has(repo)) continue;
    const prefix = normalizePrefix(repo);
    if (!prefix) continue;
    for (const [metaDir, rank] of [['.dsh', RANK_REPO_DSH], ['.agents', RANK_REPO_AGENTS]]) {
      const metaRoot = join(cwd, repo, metaDir);
      const skillsRoot = join(metaRoot, 'skills');
      let dirs;
      try { dirs = await readdir(skillsRoot, { withFileTypes: true }); } catch { continue; }
      watchDirs.push(skillsRoot);
      for (const d of dirs) {
        if (signal.aborted) break;
        if (!d.isDirectory()) continue;
        const skillFile = join(skillsRoot, d.name, 'SKILL.md');
        const fm = await readFrontmatter(skillFile);
        if (!fm) continue;
        const skillName = fm.name && KEBAB.test(fm.name) ? fm.name : normalizePrefix(d.name);
        if (!skillName) continue;
        const fullName = `${prefix}-${skillName}`;
        if (seen.has(fullName)) { warn(`ghost-home-repo: 跳过重复的子仓库 skill ${fullName}（${skillFile}）`); continue; }
        seen.add(fullName);
        candidates.push({
          name: fullName,
          description: `[${repo}] ${fm.description ?? ''}`.trim(),
          invocation: { modelInvocable: true, userInvocable: true }, // ADR 0001 D4：允许模型路由
          provider: 'ghost-home-repo', source: 'custom', rank,
          resourceBase: { kind: 'directory', path: dirname(skillFile) },
          locator: skillFile,
        });
      }
    }
  }
  return { candidates, watchDirs };
}


// ---------- work_assign：把 issue 派给一个从 worktree 启动的子代理 ----------
// 用 ctx.get('subagents') 机会性消费（宿主没有该服务时只是不可用，不拖垮插件）。
const NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;

const ORIGIN_GIT = /^git@github\.com:/;
const ORIGIN_HTTPS = /^https:\/\/github\.com\//;

// 与 Station Bash 和侧栏终端共用发起会话的仓库账号。独立 DSH 沿用宿主环境。
function ghEnvFor(ctx, sessionCwd, baseEnv = SCRIPT_ENV) {
  return ctx.get?.('stationGitHubAccount')?.environment(sessionCwd, baseEnv) ?? baseEnv;
}

/** 解析某个目录 origin 指向的 <owner>/<repo>；解析不出来返回空串。 */
async function repoSlugOf(dir, signal) {
  const remote = await execFileAsync('git', ['-C', dir, 'remote', 'get-url', 'origin'], { env: SCRIPT_ENV, signal })
    .then((r) => r.stdout.trim())
    .catch(() => '');
  return remote.replace(ORIGIN_GIT, '').replace(ORIGIN_HTTPS, '').replace(/\.git$/, '');
}

async function ghIssue(issue, cwd, env, signal) {
  const slug = await repoSlugOf(cwd, signal);
  if (!slug) throw new Error(`无法从 ${cwd} 的 origin 解析出 <owner>/<repo>`);
  const raw = await execFileAsync('gh', ['issue', 'view', String(issue), '--repo', slug, '--json', 'title,body'], {
    env, signal, timeout: 60000, maxBuffer: 8 << 20,
  });
  const parsed = JSON.parse(raw.stdout);
  return { slug, title: parsed.title ?? '', body: parsed.body ?? '' };
}

// 抓不到 issue 时最常见的成因：这个号是 Home Repo 的总 issue，不是子仓库的 issue。
// 直接把事实摆出来，别让调用方在「404」里猜。
async function issueOwnershipHint(root, repo, issue, env, signal) {
  try {
    const homeSlug = await repoSlugOf(root, signal);
    if (!homeSlug) return '';
    const raw = await execFileAsync('gh', ['issue', 'view', String(issue), '--repo', homeSlug, '--json', 'title,number'], {
      env, signal, timeout: 60000, maxBuffer: 8 << 20,
    });
    const found = JSON.parse(raw.stdout);
    return [
      '',
      `issue #${issue} 属于 Home Repo（${homeSlug}）：${found.title ?? ''}`,
      `work_assign 的 issue 号必须属于目标子仓库 ${repo}。`,
      `先把任务落成子仓库 issue：work_issue({ repo: "${repo}", title, body, homeIssue: ${issue} })，再用返回的号派单。`,
    ].join('\n');
  } catch {
    return '';
  }
}

function behaviorContract(leader) {
  return [
    '行为约定（不限步数，要求动作明确）：',
    '  - 开工先定范围：动代码前先写明拟改文件、涉及的共享资源（如测试库/端口）和验证命令。',
    `  - 异常驱动上报：正常推进时不要每步刷屏；仅在以下情况用 send_message 联系 ${leader}：`,
    '    1) 同一错误/假设连续 2–3 次验证仍未缩小根因；',
    '    2) 需要改动范围外文件，或改动面明显超出任务描述；',
    '    3) 涉及共享资源且仓库无现成隔离或清理入口；',
    '    4) 需求歧义或需要跨仓库决策。',
    '  - 上报固定四项：状态（blocked/need-decision）+ 已改文件与事实进展 + 卡点与已排除方案 + 下一步最小选项。',
    '  - 现场卫生：不在仓库内残留临时探测目录或脚本；临时排查文件放 /tmp，或结束前清理并用 git status --short 自证。',
  ];
}

function buildBrief({ repo, issue, title, body, worktree, branch, mainCheckout, instructions }) {
  return [
    `实现 ${repo} 的 issue #${issue}${title ? `：${title}` : ''}。`,
    '',
    `你的工作目录: ${worktree}`,
    `你的分支:     ${branch}`,
    `主 checkout（只读，禁止写入）: ${mainCheckout}`,
    '',
    '开工第一件事：',
    '  git rev-parse --abbrev-ref HEAD',
    `如果不是 ${branch}，停下，用 send_message 通知 lead，不要自己切分支。`,
    '',
    'issue 正文：',
    '',
    body || '（未取到正文，请用 gh issue view 查看）',
    '',
    ...(typeof instructions === 'string' && instructions.trim()
      ? ['执行纪律（调用方指定，优先级高于你自己的默认习惯）：', '', instructions.trim(), '']
      : []),
    '边界：',
    '  只在这个 worktree 内写入。',
    '  需要主 checkout 或其他仓库的信息时只读；需要改动就报告 lead。',
    `  每次 bash 调用都带 workdir=${worktree}，文件用绝对路径（cd 不跨调用持久）。`,
    '',
    ...behaviorContract('lead'),
    '',
    '结束时先写一行 workdir: <你实际的工作目录>，再写状态（done/partial/blocked）、产物位置、改动清单、实际运行的验证命令及退出码、未决风险。',
    '没生成产物、验证没运行或失败就如实报 partial/blocked；不要把计划、工具调用文本或口头结论当成执行证据。',
  ].join('\n');
}

// 内联任务（task 模式）：没有 issue 正文，任务文本由调用方给。
// shared 为 true 时子代理与派单者共用同一个 worktree——这就是 L2 在 issue 内部再带一个小组的做法。
function buildTaskBrief({ repo, task, worktree, branch, mainCheckout, shared, instructions }) {
  return [
    `执行 ${repo} 的一个子任务（由上一层派单）。`,
    '',
    `你的工作目录: ${worktree}`,
    `你的分支:     ${branch}`,
    ...(shared ? ['（与派单者共享同一个 worktree，见下方边界）'] : []),
    `主 checkout（只读，禁止写入）: ${mainCheckout}`,
    '',
    ...(shared ? [] : [
      '开工第一件事：',
      '  git rev-parse --abbrev-ref HEAD',
      `如果不是 ${branch}，停下，用 send_message 通知派单者，不要自己切分支。`,
      '',
    ]),
    '任务：',
    '',
    task,
    '',
    ...(typeof instructions === 'string' && instructions.trim()
      ? ['执行纪律（调用方指定，优先级高于你自己的默认习惯）：', '', instructions.trim(), '']
      : []),
    '边界：',
    shared
      ? '  与派单者共享 worktree：只改分配给你的文件/目录；发现别人正在改同一个文件，先报告，不要覆盖。'
      : '  只在这个 worktree 内写入。',
    '  需要主 checkout 或其他仓库的信息时只读；需要改动就报告派单者。',
    `  每次 bash 调用都带 workdir=${worktree}，文件用绝对路径（cd 不跨调用持久）。`,
    '  不要自行 git add/commit/切分支/合并，git 操作由派单者统一做。',
    '',
    ...behaviorContract('派单者'),
    '',
    '结束时先写一行 workdir: <你实际的工作目录>，再写状态（done/partial/blocked）、产物位置、改动清单、实际运行的验证命令及退出码、未决风险。',
    '没生成产物、验证没运行或失败就如实报 partial/blocked；不要把计划、工具调用文本或口头结论当成执行证据。',
  ].join('\n');
}

// 读 DSH 自带 Subagent 设置页保存的 namespace：subagent-model-selection。
// 结构：{ enabled, defaultModel: { provider, model, reasoningEffort? }, allowedModels: [{ provider, model }] }
// 带 .volatile() 的字段在运行时是 live 引用，必须 .get() 取值。
function cfgValue(value) {
  if (value && typeof value === 'object' && typeof value.get === 'function') return value.get();
  return value;
}

function tierRouteOf(config, childDepth) {
  const provider = cfgValue(childDepth <= 1 ? config?.tier2Provider : config?.tier3Provider);
  const model = cfgValue(childDepth <= 1 ? config?.tier2Model : config?.tier3Model);
  if (typeof provider !== 'string' || typeof model !== 'string' || !provider || !model) return undefined;
  const reasoningEffort = cfgValue(childDepth <= 1 ? config?.tier2ReasoningEffort : config?.tier3ReasoningEffort);
  return typeof reasoningEffort === 'string' && reasoningEffort ? { provider, model, reasoningEffort } : { provider, model };
}

// 第 1 层（root）自己选模型；本插件只管它派出去的第二层和第三层。
function resolveAgentOptions(args, config, childDepth) {
  const route = tierRouteOf(config, childDepth);
  const lock = cfgValue(config?.lockModels) !== false;
  if (lock && (args.provider || args.model)) {
    const where = route ? route.provider + '/' + route.model : '继承父会话';
    throw new Error('本插件已按层绑定模型，不接受调用方指定 provider/model。第 ' + (childDepth + 1) + ' 层使用 ' + where);
  }
  if (args.provider && args.model && !lock) return { provider: args.provider, model: args.model };
  return route;
}

// 调用方的真实工作目录：dsh-subagent 建子会话时把 header.cwd 抄成父会话的 workspace，
// 而 startActivation({ cwd }) 只写进 workingDirectory 服务（childSessionMeta 不认它）。
// 所以子代理读 header.cwd 永远拿到 Home Repo 根，必须问 workingDirectory 才知道 worktree。
async function callerWorkdir(ctx, parent, signal) {
  const service = (typeof ctx?.get === 'function' ? ctx.get('workingDirectory') : undefined) ?? ctx?.workingDirectory;
  if (!service || typeof service.ensure !== 'function') return undefined;
  try {
    const cwd = await service.ensure(parent, signal);
    return typeof cwd === 'string' && cwd ? cwd : undefined;
  } catch {
    return undefined;
  }
}

function workAssignTool(ctx, config, tracker = null) {
  return {
    name: 'work_assign',
    description: '派单给子代理，让它从指定 cwd 启动（cwd 注入），而不是从 home repo 启动。两种用法：issue 模式（抓仓库 issue 正文、建隔离 worktree）与 task 模式（内联任务文本，供第二层把子任务派给第三层）；task 模式可 shareWorktree 与派单者共用同一个 worktree。由根负责人每波统一记录一次基线，执行层直接回报工作树与证据。新建登记后执行可选 post-create，失败保留工作树且不派单，续接和共享均跳过。',
    parameters: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: '仓库目录名，如 ghost-agent-market' },
        issue: { type: 'string', description: '仓库 issue 号' },
        task: { type: 'string', description: '内联任务文本（不走 issue）。第二层把子任务派给第三层时用；与 issue 二选一' },
        shareWorktree: { type: 'boolean', description: 'true 时子代理共享调用方的 worktree（同一 checkout，靠文件归属分工），不新建 worktree；只能从 worktree 内调用' },
        slug: { type: 'string', description: '新建必填，使用小写英文、数字及中间连字符' },
        worktree: { type: 'string', description: '续接已核实的工作树绝对路径，不会新建，与 shareWorktree 互斥' },
        branch: { type: 'string', description: '新建 worktree 使用的分支；共享时忽略这个参数，返回当前实际分支' },
        name: { type: 'string', description: '子代理名（小写字母数字连字符，≤32）；省略时自动生成' },
        root: { type: 'string', description: 'home repo 绝对路径；省略时用当前会话工作目录' },
        preset: { type: 'string', description: '子代理使用的 agent preset id；省略则继承父会话' },
        model: { type: 'string', description: '子代理模型 id；需要同时给 provider' },
        provider: { type: 'string', description: '子代理 LLM provider id' },
        instructions: { type: 'string', description: '附加到派单 prompt 的执行纪律：TDD、证据要求、回报格式、禁止的 git 操作等。只写纪律，不要重复 issue 正文' },
      },
      required: ['repo'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          name: { type: 'string' },
          worktree: { type: 'string' },
          branch: { type: 'string' },
          postCreate: { type: 'string' },
          sharedWorktree: { type: 'boolean' },
          error: { type: 'string' },
        },
        required: ['ok'],
      },
      render(_args, value) {
        return [{ type: 'text', text: value.ok
          ? `已派单给子代理 ${value.name}\nworktree: ${value.worktree}\nbranch: ${value.branch}${value.postCreate ? '\npost-create OK' : ''}${value.sharedWorktree ? '\n（共享调用方的 worktree，未新建分支）' : ''}`
          : `派单失败: ${value.error}` }];
      },
    },
    async execute(args, exec) {
      const subagents = typeof ctx.get === 'function' ? ctx.get('subagents') : undefined;
      if (!subagents?.startActivation) return { ok: false, error: '宿主没有 ctx.subagents 服务，无法派单' };
      const parent = exec?.agent;
      if (!parent) return { ok: false, error: '没有调用方 agent' };

      // 子代理的 cwd 是自己的 worktree，root 必须回到 Home Repo 根（靠标记文件往上找）。
      const headerCwd = parent?.session?.header?.cwd;
      const callerCwd = (await callerWorkdir(ctx, parent, exec?.signal)) ?? headerCwd;
      const root = args.root ?? findHomeRoot(callerCwd) ?? headerCwd ?? process.cwd();
      const repo = args.repo;
      const issueId = args.issue === undefined || args.issue === null ? '' : String(args.issue).trim();
      const task = typeof args.task === 'string' ? args.task.trim() : '';
      if (!issueId && !task) return { ok: false, error: '需要 issue（抓仓库 issue 正文）或 task（内联任务文本）' };
      const share = args.shareWorktree === true;
      if (share && (!callerCwd || args.worktree != null)) return { ok: false, error: 'shareWorktree 需当前工作目录且与 worktree 互斥' };
      if (args.worktree != null && !args.worktree) return { ok: false, error: 'worktree 不能为空' };
      const slug = args.slug;
      const label = issueId ? `${repo}#${issueId}` : `${repo}[${slug || 'task'}]`;
      let tree;
      try {
        const owner = await repository(root, repo, exec?.signal);
        const mainCheckout = owner.main;
        const env = issueId ? ghEnvFor(ctx, headerCwd) : SCRIPT_ENV;
        let fetched;
        if (issueId) {
          try {
            fetched = await ghIssue(issueId, mainCheckout, env, exec?.signal);
          } catch (error) {
            const hint = await issueOwnershipHint(root, repo, issueId, env, exec?.signal);
            return { ok: false, error: `${error?.message ?? error}${hint}` };
          }
        }
        tree = await prepare(owner, { issue: issueId, task, slug, branch: args.branch,
          session: parent.session?.header?.id, source: 'work_assign',
          share: share ? callerCwd : undefined, worktree: args.worktree });
        const { worktree, branch } = tree;
        let prompt;
        if (issueId) {
          prompt = buildBrief({ repo, issue: issueId, title: fetched.title, body: fetched.body, worktree, branch, mainCheckout, instructions: args.instructions });
        } else {
          prompt = buildTaskBrief({ repo, task, worktree, branch, mainCheckout, shared: share, instructions: args.instructions });
        }

        const wanted = args.name ?? (issueId ? `impl-${issueId}` : `task-${slug || 'resume'}`);
        const name = NAME_RE.test(wanted) ? wanted : undefined;
        // 深度以持久化的 session header 为准；agent.options 不一定带 subagentDepth。
        const callerDepth = parent?.session?.header?.delegationDepth ?? parent?.options?.subagentDepth ?? 0;
        const childDepth = callerDepth + 1;
        const mode = activationMode(config);
        const active = mode === 'always' || (mode === 'auto' && findHomeRoot(root) !== undefined);
        const agentOptions = active
          ? resolveAgentOptions(args, config, childDepth)
          : (args.provider && args.model ? { provider: args.provider, model: args.model } : undefined);

        const activation = await subagents.startActivation({
          provider: 'spawn',
          label,
          ...(name ? { name } : {}),
          delivery: 'parent',
          parent,
          signal: exec.signal,
          cwd: worktree,
          ...(args.preset ? { agentPreset: args.preset } : {}),
          ...(agentOptions ? { agentOptions } : {}),
          prompt: [{ type: 'text', text: prompt }],
        });
        if (tree.release && activation.result) {
          const release = tree.release;
          tree.release = undefined;
          void activation.result.then(release, release).catch(e => console.warn('工作树解锁失败', e.message));
        }
        if (tracker && typeof activation?.childId === 'string' && activation.childId) {
          let rootId = agentIdOf(parent);
          try { rootId = agentIdOf(subagents.rootOf?.(parent)) ?? rootId; } catch { /* noop */ }
          tracker.register({
            id: activation.childId,
            name: activation.name,
            parentId: agentIdOf(parent),
            rootId,
            repo,
            issue: issueId || undefined,
            worktree,
            branch,
          });
        }
        return { ok: true, name: activation.name, worktree, branch, sharedWorktree: share, ...(tree.postCreate && { postCreate: tree.postCreate }) };
      } catch (error) {
        return { ok: false, worktree: tree?.worktree ?? error?.worktree, error: [tree?.worktree, error?.message ?? String(error)].filter(Boolean).join(': ') };
      } finally {
        await tree?.release?.();
      }
    },
  };
}

// ---------- work_issue：把拆出来的任务落成「子仓库」issue ----------
// 前提 1 的机械化：issue 建在哪个仓库由工具决定，不由人记。
function workIssueTool(ctx) {
  return {
    name: 'work_issue',
    description: '把拆出来的任务落成目标子仓库的 issue，避免建到 Home Repo 里（work_assign 的 issue 号必须属于子仓库）。提供 homeIssue 时会校验该总 issue 存在，并在 body 末尾追加「关联 Home Repo 总 issue #N」。',
    parameters: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: '子仓库目录名，如 GhostCodexSentinel' },
        title: { type: 'string', description: 'issue 标题' },
        body: { type: 'string', description: 'issue 正文，写清验收标准' },
        homeIssue: { type: 'string', description: 'Home Repo 总 issue 号；提供则校验存在并追加关联行' },
        labels: { type: 'array', items: { type: 'string' }, description: '可选标签' },
        root: { type: 'string', description: 'home repo 绝对路径；省略时从会话 cwd 往上找标记文件' },
        dryRun: { type: 'boolean', description: 'true 时只报告会建到哪个仓库，不真的创建' },
      },
      required: ['repo', 'title'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          repo: { type: 'string' },
          number: { type: 'number' },
          url: { type: 'string' },
          error: { type: 'string' },
        },
        required: ['ok'],
      },
      render(_args, value) {
        return [{ type: 'text', text: value.ok
          ? `已建 issue ${value.repo}#${value.number ?? '?'}\n${value.url ?? ''}\n下一步: work_assign({ repo: "${value.repo}", issue: "${value.number ?? ''}", slug })`
          : `建 issue 失败: ${value.error}` }];
      },
    },
    async execute(args, exec) {
      const cwd = exec?.agent?.session?.header?.cwd;
      const root = args.root ?? findHomeRoot(cwd) ?? cwd ?? process.cwd();
      const repoName = typeof args.repo === 'string' ? args.repo.trim() : '';
      if (!repoName) return { ok: false, error: 'repo 不能为空' };
      const repoDir = join(root, repoName);
      if (resolve(repoDir) === resolve(root)) {
        return { ok: false, error: '子仓库 issue 不能建在 Home Repo 里：repo 要填子目录名' };
      }
      if (!existsSync(join(repoDir, '.git'))) {
        return { ok: false, error: `${root} 下没有子仓库 ${repoName}（缺 ${repoName}/.git）` };
      }
      const signal = exec?.signal;
      const slug = await repoSlugOf(repoDir, signal);
      if (!slug) return { ok: false, error: `无法从 ${repoDir} 的 origin 解析出 <owner>/<repo>` };

      let linked = '';
      const env = ghEnvFor(ctx, cwd);
      if (args.homeIssue !== undefined && args.homeIssue !== null && String(args.homeIssue).trim() !== '') {
        const homeSlug = await repoSlugOf(root, signal);
        if (!homeSlug) return { ok: false, error: '给了 homeIssue，但 Home Repo 的 origin 解析不出 <owner>/<repo>' };
        try {
          const raw = await execFileAsync('gh', ['issue', 'view', String(args.homeIssue), '--repo', homeSlug, '--json', 'number'], {
            env, signal, timeout: 60000, maxBuffer: 8 << 20,
          });
          const found = JSON.parse(raw.stdout);
          linked = `关联 Home Repo 总 issue #${found.number ?? args.homeIssue}`;
        } catch (error) {
          const detail = error?.stderr?.trim() || error?.message || String(error);
          return { ok: false, error: `无法读取 Home Repo（${homeSlug}）的 issue #${args.homeIssue}：${detail}` };
        }
      }

      const body = [typeof args.body === 'string' ? args.body.trim() : '', linked].filter(Boolean).join('\n\n');
      if (args.dryRun) return { ok: true, repo: slug, body };

      const argv = ['issue', 'create', '--repo', slug, '--title', args.title, '--body', body];
      for (const label of Array.isArray(args.labels) ? args.labels : []) {
        if (typeof label === 'string' && label.trim()) argv.push('--label', label.trim());
      }
      try {
        const { stdout } = await execFileAsync('gh', argv, { env, signal, timeout: 120000, maxBuffer: 8 << 20 });
        const url = stdout.trim().split('\n').filter(Boolean).pop() ?? '';
        const matched = /\/issues\/(\d+)\s*$/.exec(url);
        return { ok: true, repo: slug, number: matched ? Number(matched[1]) : undefined, url };
      } catch (error) {
        const detail = `${error?.stdout ?? ''}${error?.stderr ?? ''}`.trim();
        return { ok: false, error: detail || (error?.message ?? String(error)) };
      }
    },
  };
}

// ---------- 运行期被动观测与停滞提醒（不限步数，不强杀） ----------
const MAX_TRACKED_AGENTS = 256;
const MAX_RECENT_TOOLS = 6;
const STALL_THRESHOLDS = [3, 6, 10];
const STALL_THRESHOLD_SET = new Set(STALL_THRESHOLDS);
const WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch']);
const TRANSPARENT_TOOLS = new Set([
  'read', 'read_image', 'glob', 'grep', 'list_agents', 'work_status',
  'session_search', 'session_event_search', 'session_event_read', 'session_trace', 'session_event_trace',
  'timeline_read', 'wait_agent', 'skill',
]);

function shortReason(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 48);
}

function classifyToolOutcome(tool, result) {
  if (result?.isError) {
    const code = shortReason(result?.error?.code);
    const msg = shortReason(result?.error?.message);
    return { ok: false, detail: code || msg || 'error' };
  }
  if (tool === 'bash' && result?.value?.kind === 'foreground') {
    if (result.value.timedOut) return { ok: false, detail: 'timeout' };
    if (typeof result.value.exitCode === 'number' && result.value.exitCode !== 0) {
      return { ok: false, detail: `exit:${result.value.exitCode}` };
    }
    if (result.value.signal && result.value.exitCode === null) {
      return { ok: false, detail: `signal:${result.value.signal}` };
    }
  }
  return { ok: true, detail: '' };
}

function makeNoticeMessage(text, summary) {
  const clean = summary.replace(/[\r\n\t]+/g, ' ').trim();
  const clipped = clean.length > 120 ? `${clean.slice(0, 119)}…` : clean;
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'ghost-home-repo', form: 'notice', summary: clipped }),
  });
}

function clearFailureState(entry) {
  entry.failureKey = '';
  entry.failureStreak = 0;
  entry.lastRemindedStreak = 0;
  entry.stalled = false;
  entry.stallReason = null;
}

function createRuntimeTracker(now = () => Date.now()) {
  const records = new Map();

  function prune() {
    if (records.size <= MAX_TRACKED_AGENTS) return;
    const ended = [...records.values()]
      .filter((entry) => entry.endedAt !== undefined)
      .sort((a, b) => a.endedAt - b.endedAt);
    for (const entry of ended) {
      if (records.size <= MAX_TRACKED_AGENTS) return;
      records.delete(entry.id);
    }
    for (const key of records.keys()) {
      if (records.size <= MAX_TRACKED_AGENTS) return;
      records.delete(key);
    }
  }

  function ensure(id) {
    let entry = records.get(id);
    if (!entry) {
      const ts = now();
      entry = {
        id,
        name: undefined,
        parentId: undefined,
        rootId: undefined,
        repo: undefined,
        issue: undefined,
        worktree: undefined,
        branch: undefined,
        startedAt: ts,
        lastActivityAt: ts,
        lastProgressAt: ts,
        endedAt: undefined,
        stopReason: undefined,
        steps: 0,
        toolCalls: 0,
        recent: [],
        failureKey: '',
        failureStreak: 0,
        lastRemindedStreak: 0,
        stalled: false,
        stallReason: null,
      };
      records.set(id, entry);
      prune();
    }
    return entry;
  }

  return {
    register(meta) {
      if (!meta?.id) return;
      const entry = ensure(meta.id);
      if (meta.name) entry.name = meta.name;
      if (meta.parentId) entry.parentId = meta.parentId;
      if (meta.rootId) entry.rootId = meta.rootId;
      if (meta.repo) entry.repo = meta.repo;
      if (meta.issue !== undefined) entry.issue = meta.issue;
      if (meta.worktree) entry.worktree = meta.worktree;
      if (meta.branch) entry.branch = meta.branch;
      entry.endedAt = undefined;
      entry.stopReason = undefined;
    },
    onStart(info) {
      if (!info?.id) return;
      const ts = now();
      const entry = ensure(info.id);
      if (!entry.parentId && info.parentSessionId) entry.parentId = info.parentSessionId;
      if (entry.endedAt !== undefined) entry.startedAt = ts;
      entry.lastActivityAt = ts;
      entry.endedAt = undefined;
      entry.stopReason = undefined;
    },
    onEnd(info) {
      if (!info?.id) return;
      const ts = now();
      const entry = records.get(info.id);
      if (!entry) return;
      entry.endedAt = ts;
      entry.lastActivityAt = ts;
      entry.stopReason = info.stopReason;
      clearFailureState(entry);
    },
    observeStep(payload) {
      const agent = payload?.agent;
      const id = agentIdOf(agent);
      if (!id || agentDepth(agent) <= 0) return;
      const ts = now();
      const entry = ensure(id);
      entry.lastActivityAt = ts;
      entry.steps = Number.isInteger(payload?.step) && payload.step > 0 ? payload.step : entry.steps + 1;
      if (Array.isArray(payload?.messages) && payload.messages.some((m) => m?.source?.kind === 'user' || m?.source?.kind === 'subagent')) {
        clearFailureState(entry);
      }
    },
    observeTool(exec, result) {
      const agent = exec?.agent;
      const id = agentIdOf(agent);
      if (!id || agentDepth(agent) <= 0) return undefined;
      const tool = typeof exec?.name === 'string' ? exec.name : '';
      if (!tool) return undefined;
      // PTC 外层 run_code 正常结束时由内部真实工具调用计数，仅在其自身抛错时记录。
      if (tool === 'run_code' && !result?.isError) return undefined;
      const ts = now();
      const entry = ensure(id);
      const { ok, detail } = classifyToolOutcome(tool, result);
      entry.toolCalls += 1;
      entry.lastActivityAt = ts;
      entry.recent.push({ tool, ok, ...(detail ? { detail } : {}), at: ts });
      if (entry.recent.length > MAX_RECENT_TOOLS) entry.recent.shift();

      if (tool === 'send_message' && ok) {
        clearFailureState(entry);
        return undefined;
      }
      if (ok) {
        if (!TRANSPARENT_TOOLS.has(tool)) {
          entry.lastProgressAt = ts;
          if (!WRITE_TOOLS.has(tool) || WRITE_TOOLS.has(entry.failureKey.split(':')[0])) {
            clearFailureState(entry);
          }
        }
        return undefined;
      }

      const sig = `${tool}:${detail || 'error'}`;
      if (entry.failureKey === sig) {
        entry.failureStreak += 1;
      } else {
        entry.failureKey = sig;
        entry.failureStreak = 1;
        entry.lastRemindedStreak = 0;
        entry.stalled = false;
        entry.stallReason = null;
      }
      if (entry.failureStreak >= STALL_THRESHOLDS[0]) {
        entry.stalled = true;
        entry.stallReason = `连续 ${entry.failureStreak} 次相同失败 (${sig})`;
      }
      if (STALL_THRESHOLD_SET.has(entry.failureStreak) && entry.lastRemindedStreak !== entry.failureStreak) {
        entry.lastRemindedStreak = entry.failureStreak;
        const text = [
          `停滞提醒（仅提醒，不强制中断）：已连续 ${entry.failureStreak} 次出现相同失败（${sig}）。`,
          '请先确认上一轮改动是否缩小了根因；若卡住、需要改动范围外文件、或缺少共享资源隔离/清理前提，请停止盲试，用 send_message 按四项模板（状态 + 已改文件与事实进展 + 卡点与已排除方案 + 下一步最小选项）向派单者汇报。',
        ].join('\n');
        return makeNoticeMessage(text, `home-repo 停滞提醒：${sig} × ${entry.failureStreak}`);
      }
      return undefined;
    },
    get(id) {
      return id ? records.get(id) : undefined;
    },
    worktreeOf(agent) {
      const id = agentIdOf(agent);
      return id ? records.get(id)?.worktree : undefined;
    },
    listByRoot(rootId) {
      if (!rootId) return [];
      return [...records.values()].filter((entry) => entry.rootId === rootId || entry.parentId === rootId);
    },
  };
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0s';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

async function gitSummary(worktree, signal) {
  if (!worktree || !existsSync(worktree)) return null;
  try {
    const { stdout } = await execFileAsync('git', ['--no-optional-locks', '-C', worktree, 'status', '--porcelain=v1'], {
      env: { ...SCRIPT_ENV, GIT_TERMINAL_PROMPT: '0' },
      timeout: 5000,
      grace: 1000,
      signal,
    });
    const lines = stdout.split('\n').filter(Boolean);
    return {
      dirtyFiles: lines.length,
      changedSample: lines.slice(0, 8).map((line) => line.slice(3).trim()),
    };
  } catch (error) {
    return { gitError: shortReason(error?.message) || 'git status 失败' };
  }
}

function workStatusTool(ctx = {}, tracker = createRuntimeTracker(), now = () => Date.now()) {
  return {
    name: 'work_status',
    description: '被动只读查看当前子代理树的运行状态、耗时、步数（仅供参考，不设上限）、最近工具调用、停滞信号及 worktree 改动概览。不会向子代理发消息，也不会中断或唤醒对方。',
    isConcurrencySafe: () => true,
    parameters: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: '可选：单个子代理名（如 impl-401）；省略则列出当前树下全部可见子代理' },
        includeGit: { type: 'boolean', description: '默认 true；是否对已知 worktree 执行只读 git status 概览' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          running: { type: 'number' },
          limit: { type: 'number' },
          agents: { type: 'array', items: { type: 'object' } },
          error: { type: 'string' },
        },
        required: ['ok'],
      },
      render(_args, value) {
        if (!value.ok) return [{ type: 'text', text: `查询子代理状态失败: ${value.error}` }];
        const lines = [];
        if (typeof value.running === 'number' && typeof value.limit === 'number') {
          lines.push(`子代理容量: running=${value.running} / limit=${value.limit}`);
        }
        if (!value.agents?.length) {
          lines.push('当前没有可见的子代理记录。');
          return [{ type: 'text', text: lines.join('\n') }];
        }
        for (const item of value.agents) {
          const badge = item.stalled ? ` [STALLED: ${item.stallReason}]` : '';
          const head = `- ${item.name} [${item.status}]${badge}${item.description ? ` — ${item.description}` : ''}`;
          if (!item.observed) {
            lines.push(`${head} | （当前进程尚无运行期记录，可能为重启前历史子代理）`);
            continue;
          }
          const parts = [
            `耗时 ${formatDuration(item.elapsedSeconds)}`,
            `空闲 ${formatDuration(item.idleSeconds)}`,
            `距上次推进 ${formatDuration(item.lastProgressSeconds)}`,
            `步数 ${item.steps}`,
            `工具 ${item.toolCalls}`,
          ];
          if (item.stopReason) parts.push(`结束原因 ${item.stopReason}`);
          if (typeof item.dirtyFiles === 'number') {
            const sample = item.changedSample?.length ? ` (${item.changedSample.join(', ')})` : '';
            parts.push(`改动 ${item.dirtyFiles} 项${sample}`);
          } else if (item.gitError) {
            parts.push(`git: ${item.gitError}`);
          }
          if (item.recent?.length) {
            parts.push(`最近: ${item.recent.map((r) => `${r.tool}(${r.ok ? 'ok' : r.detail || 'err'})`).join(', ')}`);
          }
          lines.push(`${head} | ${parts.join(' | ')}`);
          if (item.worktree) lines.push(`  worktree: ${item.worktree}${item.branch ? ` (${item.branch})` : ''}`);
        }
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    async execute(args = {}, exec) {
      const caller = exec?.agent;
      if (!caller) return { ok: false, error: '没有调用方 agent' };
      const subagents = typeof ctx.get === 'function' ? ctx.get('subagents') : ctx.subagents;
      const liveAgents = typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents;
      const includeGit = args.includeGit !== false;
      const ts = now();

      let root = caller;
      try { root = subagents?.rootOf?.(caller) ?? caller; } catch { /* noop */ }
      const rootId = agentIdOf(root) ?? agentIdOf(caller);
      const targets = new Map();

      if (typeof args.agent === 'string' && args.agent.trim()) {
        const wanted = args.agent.trim();
        let targetId;
        if (subagents?.resolveName) {
          try {
            targetId = await subagents.resolveName(caller, wanted, exec?.signal);
          } catch (error) {
            return { ok: false, error: error?.message ?? String(error) };
          }
        } else {
          const hit = tracker.listByRoot(rootId).find((entry) => entry.name === wanted || entry.id === wanted);
          if (!hit) return { ok: false, error: `找不到子代理: ${wanted}` };
          targetId = hit.id;
        }
        targets.set(targetId, { id: targetId, name: wanted });
      } else {
        if (subagents?.listDescendants && rootId) {
          try {
            const entries = await subagents.listDescendants(rootId, exec?.signal);
            for (const entry of entries ?? []) {
              if (!entry || entry.kind === 'diagnostic' || !entry.id) continue;
              targets.set(entry.id, {
                id: entry.id,
                name: entry.path ?? entry.name ?? entry.id,
                description: entry.label,
              });
            }
          } catch (error) {
            return { ok: false, error: error?.message ?? String(error) };
          }
        }
        for (const entry of tracker.listByRoot(rootId)) {
          if (!targets.has(entry.id)) {
            targets.set(entry.id, {
              id: entry.id,
              name: entry.name ?? entry.id,
              description: entry.repo ? `${entry.repo}${entry.issue ? `#${entry.issue}` : ''}` : undefined,
            });
          }
        }
      }

      const rows = await Promise.all([...targets.values()].map(async (target) => {
        const rec = tracker.get(target.id);
        const live = liveAgents?.get?.(target.id);
        const status = live?.status === 'running' ? 'running' : 'inactive';
        const row = {
          name: target.name ?? rec?.name ?? target.id,
          status,
          observed: Boolean(rec),
          stalled: Boolean(rec?.stalled && status === 'running'),
          ...(target.description ? { description: target.description } : {}),
        };
        if (rec) {
          const refEnd = status === 'inactive' && rec.endedAt !== undefined ? rec.endedAt : ts;
          row.elapsedSeconds = Math.max(0, Math.floor((refEnd - rec.startedAt) / 1000));
          row.idleSeconds = Math.max(0, Math.floor((ts - rec.lastActivityAt) / 1000));
          row.lastProgressSeconds = Math.max(0, Math.floor((ts - rec.lastProgressAt) / 1000));
          row.steps = live && Number.isInteger(live.step) && live.step > rec.steps ? live.step : rec.steps;
          row.toolCalls = rec.toolCalls;
          row.recent = rec.recent.map(({ tool, ok, detail }) => ({ tool, ok, ...(detail ? { detail } : {}) }));
          if (rec.failureStreak > 0 && status === 'running') row.failureStreak = rec.failureStreak;
          if (row.stalled && rec.stallReason) row.stallReason = rec.stallReason;
          if (rec.stopReason) row.stopReason = rec.stopReason;
          if (rec.worktree) row.worktree = rec.worktree;
          if (rec.branch) row.branch = rec.branch;
          if (includeGit && rec.worktree) {
            const gitInfo = await gitSummary(rec.worktree, exec?.signal);
            if (gitInfo) Object.assign(row, gitInfo);
          }
        }
        return row;
      }));

      let capacity;
      try { capacity = subagents?.capacityOf?.(caller); } catch { /* noop */ }
      return {
        ok: true,
        ...(typeof capacity?.running === 'number' ? { running: capacity.running } : {}),
        ...(typeof capacity?.limit === 'number' ? { limit: capacity.limit } : {}),
        agents: rows,
      };
    },
  };
}

export function apply(ctx, config) {
  const warn = (msg) => { try { ctx.logger?.warn?.(msg); } catch { console.warn(msg); } };
  // 只装了 skills 的最小宿主（例如冒烟测试）也要能加载：工具、guard、settings 都是可选接缝。
  const onEffect = typeof ctx.effect === 'function' ? (fn) => ctx.effect(fn) : (fn) => { fn(); };
  const tracker = createRuntimeTracker();
  const hasTools = ctx.tools !== undefined;
  if (hasTools) {
    onEffect(() => ctx.tools.register(workVerifyTool(ctx)));
    onEffect(() => ctx.tools.register(workAssignTool(ctx, config, tracker)));
    onEffect(() => ctx.tools.register(workIssueTool(ctx)));
    onEffect(() => ctx.tools.register(workStatusTool(ctx, tracker)));
  }
  if (typeof ctx.on === 'function') {
    onEffect(() => ctx.on('subagent/start', (info) => { try { tracker.onStart(info); } catch { /* noop */ } }));
    onEffect(() => ctx.on('subagent/end', (info) => { try { tracker.onEnd(info); } catch { /* noop */ } }));
    onEffect(() => ctx.on('agent/pre-step', (payload, next) => {
      try { tracker.observeStep(payload); } catch { /* noop */ }
      return next();
    }));
    onEffect(() => ctx.on('tools/post-execute', async (exec, result, next) => {
      let notice;
      try { notice = tracker.observeTool(exec, result); } catch { /* noop */ }
      const downstream = (await next()) ?? { kind: 'accept' };
      if (!notice) return downstream;
      return { ...downstream, additionalContexts: [notice, ...(downstream.additionalContexts ?? [])] };
    }));
  }
  // 顶层代理不许直接开子代理：必须走 work_assign（那里会注入 worktree cwd）。
  // 逃生阀：设 DSH_HOME_REPO_NO_GUARD=1 可在不卸载插件的情况下关掉这条拦截。
  const guardEnabled = (cfgValue(config?.guardBlockDirectDelegation) ?? true) !== false && process.env.DSH_HOME_REPO_NO_GUARD !== '1';
  // 本插件自带设置页，关掉 schema 自动生成表单。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['settings'], (child) => {
      child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
    });
    // 模式说明按需显示。PR 交付提示随 Home Repo 根会话加载。
    ctx.inject(['systemPrompt'], (child) => {
      if (typeof child.systemPrompt?.context !== 'function') return;
      child.effect(() => child.systemPrompt.context({
        name: 'ghost-home-repo:mode',
        order: 118,
        interpolate: false,
        required: false,
        text: (context) => {
          const agent = context?.agent;
          const modeText = homeModeText(agent, config, (target) => tracker.worktreeOf(target));
          const root = findHomeRoot(agentCwd(agent));
          if (activationMode(config) === 'never' || agentDepth(agent) !== 0 || !root) {
            return modeText;
          }
          return [modeText, scriptNotice(root), PR_DELIVERY_PROMPT].filter(Boolean).join('\n\n');
        },
      }));
    });
  }
  const activation = activationMode(config);
  if (hasTools && typeof ctx.tools.guard === 'function') onEffect(() => ctx.tools.guard((execution) => {
    if (!guardEnabled || activation === 'never') return undefined;
    if (execution.name !== 'subagent' && execution.name !== 'subagent_fork') return undefined;
    const depth = agentDepth(execution.agent);
    // auto：只在这套 Home Repo 框架内生效，普通会话不受限制。
    const scopeCwd = tracker.worktreeOf(execution.agent) ?? agentCwd(execution.agent);
    if (activation === 'auto' && !findHomeRoot(scopeCwd)) return undefined;
    if (depth > 0) {
      return {
        reason: 'Home Repo 执行层不直接调 subagent / subagent_fork，否则会绕过工作树隔离与分层模型绑定。请改用 work_assign({ repo, task, shareWorktree: true })（或在独立 worktree 中提供 slug）。',
      };
    }
    return {
      reason: '顶层会话不直接开子代理。请改用 work_assign({ repo, issue, slug })，它会为这个 issue 建隔离 worktree 并把子代理的 cwd 指到那里；先调用 work_verify({ mode: "snapshot", repos: [本波目标子仓库目录名] }) 记基线。',
    };
  }));
  ctx.skills.registerProvider((control) => {
    const watchers = new Map(); // cwd -> FSWatcher[]
    const timers = new Map();   // cwd -> debounce timer

    const drop = (cwd) => {
      clearTimeout(timers.get(cwd));
      for (const w of watchers.get(cwd) ?? []) { try { w.close(); } catch { /* noop */ } }
      watchers.delete(cwd);
      timers.delete(cwd);
    };
    const rearm = (cwd) => {
      drop(cwd);
      if (!control.signal.aborted) control.invalidate();
    };
    const scheduleInvalidate = (cwd) => {
      if (control.signal.aborted || !watchers.has(cwd)) return;
      clearTimeout(timers.get(cwd));
      const timer = setTimeout(() => rearm(cwd), 300);
      timer.unref?.(); // 防抖计时器同样不拖累进程退出
      timers.set(cwd, timer);
    };
    const armWatchers = (cwd, dirs) => {
      if (control.signal.aborted || watchers.has(cwd)) return;
      if (watchers.size >= 32) {
        drop(watchers.keys().next().value);
      }
      const ws = [];
      // cwd 根目录非递归监听：捕捉新增/删除一层子目录（新仓库入库）
      try {
        const rootWatcher = watch(cwd, () => scheduleInvalidate(cwd));
        rootWatcher.on('error', () => drop(cwd));
        rootWatcher.unref?.(); // 不拖累宿主进程退出
        ws.push(rootWatcher);
      } catch { /* noop */ }
      for (const dir of dirs.slice(0, 32)) {
        try {
          const w = watch(dir, { recursive: true }, () => scheduleInvalidate(cwd));
          w.on('error', () => drop(cwd));
          w.unref?.(); // 不拖累宿主进程退出
          ws.push(w);
        } catch { /* noop */ }
      }
      watchers.set(cwd, ws);
    };
    control.signal.addEventListener('abort', () => {
      for (const cwd of watchers.keys()) drop(cwd);
    });

    return {
      name: 'ghost-home-repo',
      async list(options) {
        const cwd = options?.cwd;
        if (!cwd || control.signal.aborted) return bundledCandidates;
        const { candidates, watchDirs } = await scanRepoSkills(cwd, warn, control.signal);
        if (control.signal.aborted) return bundledCandidates;
        armWatchers(cwd, watchDirs);
        return [...bundledCandidates, ...candidates];
      },
      async get(candidate) {
        const path = typeof candidate.locator === 'string' ? candidate.locator : fileURLToPath(candidate.locator);
        const markdown = await readFile(path, 'utf8');
        const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(markdown);
        if (!match) throw new Error(`Invalid skill frontmatter: ${candidate.name}`);
        return { ...candidate, content: markdown.slice(match[0].length) };
      },
    };
  });
}

// 供冒烟测试直接断言内部规则；不参与运行时装配。
export const __internals = { findHomeRoot, homeModeText, workVerifyTool, workIssueTool, workAssignTool, workStatusTool, createRuntimeTracker, buildBrief, buildTaskBrief, activationMode };
