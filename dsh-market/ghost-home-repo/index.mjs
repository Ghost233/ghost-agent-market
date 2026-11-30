import { execFile } from 'node:child_process';
import { existsSync, readFileSync, watch } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import Schema from '@deepseek-ai/schemastery';

export const name = 'ghost-home-repo';

// 字段结构对齐 DSH 的 Subagent 设置：默认模型 + 允许模型列表。
export const Config = Schema.object({
  tier2Provider: Schema.string().default('').volatile()
    .description('第二层（执行负责人）的 LLM provider，如 magpie'),
  tier2Model: Schema.string().default('').volatile()
    .description('第二层模型 id，如 codex/gpt-6.2-sol；留空则继承父会话'),
  tier3Provider: Schema.string().default('').volatile()
    .description('第三层（实际执行）的 LLM provider'),
  tier3Model: Schema.string().default('').volatile()
    .description('第三层模型 id，如 codex/gpt-6.1-terra；留空则继承父会话'),
  activation: Schema.union(['auto', 'always', 'never']).default('auto').volatile()
    .description('auto：只在含 .dsh-home-repo 标记的 Home Repo 内生效；always：所有会话；never：关闭'),
  lockModels: Schema.boolean().default(true).volatile()
    .description('锁定分层：开启后拒绝调用方指定 provider/model，子代理不能自选'),
  guardBlockDirectDelegation: Schema.boolean().default(true).volatile()
    .description('拦截顶层直接调用 subagent / subagent_fork，强制走 work_assign'),
});
export const inject = ['skills', 'tools'];

const execFileAsync = promisify(execFile);
// 宿主进程的 PATH 可能为空（例如 PTC 沙箱），用绝对 shell 路径并兜底 PATH。
// 这些脚本是 bash 脚本；不能跟着用户的 $SHELL 走（zsh 下数组下标从 1 开始，会报 parameter not set）。
const SHELL = '/bin/bash';
const SCRIPT_ENV = { ...process.env, PATH: process.env.PATH || '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin' };
const VERIFY_SCRIPT = fileURLToPath(new URL('./skills/home-repo-coordinate/scripts/verify-boundaries.sh', import.meta.url));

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

// ---------- work_verify：跨仓库改动边界核查 ----------
// 不依赖任何 DSH 包：直接构造 ToolDefinition（name/description/parameters/output/execute）。
function workVerifyTool() {
  return {
    name: 'work_verify',
    description: '核对跨仓库改动边界。跑 verify-boundaries.sh：默认对照最新基线，只报告新增改动，并把不在 --expect 范围内的判为越界。派单前用 mode=snapshot 记基线，派单后跑 check 验收。',
    parameters: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'home repo 绝对路径；省略时用当前会话工作目录' },
        mode: { type: 'string', enum: ['check', 'snapshot'], description: '默认 check；snapshot 记录新基线' },
        repo: { type: 'string', description: '仓库目录名，如 ghost-agent-market' },
        issue: { type: 'string', description: 'issue 号' },
        slug: { type: 'string', description: 'worktree 短名，如 home-repo-isolation' },
        worktree: { type: 'string', description: '期望被改动的 worktree 绝对路径；省略时由 repo/issue/slug 推导' },
        baseline: { type: 'string', description: '基线文件路径；省略时用最新一份' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          exitCode: { type: 'number' },
          report: { type: 'string' },
        },
        required: ['ok', 'report'],
      },
      render(_args, value) { return [{ type: 'text', text: value.report }]; },
    },
    async execute(args, exec) {
      const root = args.root ?? exec?.agent?.session?.header?.cwd ?? process.cwd();
      const mode = args.mode ?? 'check';
      const argv = [VERIFY_SCRIPT, mode, '--root', root];
      if (args.baseline) argv.push('--baseline', args.baseline);
      const worktree = args.worktree ?? (args.repo && args.issue
        ? `${root}/worktrees/${args.repo}/${args.issue}${args.slug ? `-${args.slug}` : ''}`
        : undefined);
      if (mode === 'check' && worktree) argv.push('--expect', worktree);
      try {
        const { stdout, stderr } = await execFileAsync(SHELL, argv, { cwd: root, env: SCRIPT_ENV, timeout: 180000, maxBuffer: 8 << 20 });
        return { ok: true, exitCode: 0, report: `${stdout}${stderr}`.trim() };
      } catch (error) {
        const code = typeof error?.code === 'number' ? error.code : -1;
        const detail = `${error?.stdout ?? ''}${error?.stderr ?? ''}`.trim();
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
const SKIP_TOP = new Set(['node_modules']);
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
async function scanRepoSkills(cwd, warn) {
  let top;
  try { top = await readdir(cwd, { withFileTypes: true }); } catch { return { candidates: [], watchDirs: [] }; }
  const candidates = [];
  const watchDirs = [];
  const seen = new Set();
  for (const entry of top) {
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
      watchDirs.push(metaRoot); // 监听 meta 目录（递归），覆盖 skills/ 的新建与变更
      for (const d of dirs) {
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

async function ghIssue(repo, issue, cwd) {
  const remote = await execFileAsync('git', ['-C', cwd, 'remote', 'get-url', 'origin'], { env: SCRIPT_ENV })
    .then((r) => r.stdout.trim())
    .catch(() => '');
  const slug = remote.replace(/^git@github\.com:/, '').replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '');
  if (!slug) throw new Error(`无法从 ${cwd} 的 origin 解析出 <owner>/<repo>`);
  const raw = await execFileAsync('gh', ['issue', 'view', String(issue), '--repo', slug, '--json', 'title,body'], {
    env: SCRIPT_ENV, timeout: 60000, maxBuffer: 8 << 20,
  });
  const parsed = JSON.parse(raw.stdout);
  return { slug, title: parsed.title ?? '', body: parsed.body ?? '' };
}

function buildBrief({ repo, issue, title, body, worktree, branch, mainCheckout }) {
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
    '边界：',
    '  只在这个 worktree 内写入。',
    '  需要主 checkout 或其他仓库的信息时只读；需要改动就报告 lead。',
    `  每次 bash 调用都带 workdir=${worktree}，文件用绝对路径（cd 不跨调用持久）。`,
    '',
    '完成后先写一行 workdir: <你实际的工作目录>，再写改动清单与验证结果。',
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
  return { provider, model };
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

function workAssignTool(ctx, config) {
  return {
    name: 'work_assign',
    description: '把仓库 issue 派给一个子代理，子代理从该 issue 的隔离 worktree 启动（cwd 注入），而不是从 home repo 启动。自动建 worktree、拉 issue 原文内联进 prompt、立即返回子代理名字。派单前请先用 work_verify mode=snapshot 记基线。',
    parameters: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: '仓库目录名，如 ghost-agent-market' },
        issue: { type: 'string', description: '仓库 issue 号' },
        slug: { type: 'string', description: 'worktree 短名，如 home-repo-isolation' },
        branch: { type: 'string', description: '分支名；省略时用 issue/<issue>-<slug>' },
        name: { type: 'string', description: '子代理名（小写字母数字连字符，≤32）；省略时自动生成' },
        root: { type: 'string', description: 'home repo 绝对路径；省略时用当前会话工作目录' },
        preset: { type: 'string', description: '子代理使用的 agent preset id；省略则继承父会话' },
        model: { type: 'string', description: '子代理模型 id；需要同时给 provider' },
        provider: { type: 'string', description: '子代理 LLM provider id' },
      },
      required: ['repo', 'issue'],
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
          error: { type: 'string' },
        },
        required: ['ok'],
      },
      render(_args, value) {
        return [{ type: 'text', text: value.ok
          ? `已派单给子代理 ${value.name}\nworktree: ${value.worktree}\nbranch: ${value.branch}`
          : `派单失败: ${value.error}` }];
      },
    },
    async execute(args, exec) {
      const subagents = typeof ctx.get === 'function' ? ctx.get('subagents') : undefined;
      if (!subagents?.startActivation) return { ok: false, error: '宿主没有 ctx.subagents 服务，无法派单' };
      const parent = exec?.agent;
      if (!parent) return { ok: false, error: '没有调用方 agent' };

      // 子代理的 cwd 是自己的 worktree，root 必须回到 Home Repo 根（靠标记文件往上找）。
      const cwd = parent?.session?.header?.cwd;
      const root = args.root ?? findHomeRoot(cwd) ?? cwd ?? process.cwd();
      const repo = args.repo;
      const issue = String(args.issue);
      const slug = args.slug ?? 'work';
      const branch = args.branch ?? `issue/${issue}-${slug}`;
      const worktree = `${root}/worktrees/${repo}/${issue}-${slug}`;
      const mainCheckout = `${root}/${repo}`;

      try {
        if (!existsSync(worktree)) {
          const newScript = fileURLToPath(new URL('./skills/home-repo-coordinate/scripts/new-worktree.sh', import.meta.url));
          await execFileAsync(SHELL, [newScript, repo, issue, slug, branch, '--root', root], {
            env: SCRIPT_ENV, timeout: 180000, maxBuffer: 8 << 20,
          });
        }
        const { title, body } = await ghIssue(repo, issue, worktree);
        const prompt = buildBrief({ repo, issue, title, body, worktree, branch, mainCheckout });

        const wanted = args.name ?? `impl-${issue}`;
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
          label: `${repo}#${issue}`,
          ...(name ? { name } : {}),
          delivery: 'parent',
          parent,
          signal: exec.signal,
          cwd: worktree,
          ...(args.preset ? { agentPreset: args.preset } : {}),
          ...(agentOptions ? { agentOptions } : {}),
          prompt: [{ type: 'text', text: prompt }],
        });
        return { ok: true, name: activation.name, worktree, branch };
      } catch (error) {
        return { ok: false, error: error?.message ?? String(error) };
      }
    },
  };
}

export function apply(ctx, config) {
  const warn = (msg) => { try { ctx.logger?.warn?.(msg); } catch { console.warn(msg); } };
  // 只装了 skills 的最小宿主（例如冒烟测试）也要能加载：工具、guard、settings 都是可选接缝。
  const onEffect = typeof ctx.effect === 'function' ? (fn) => ctx.effect(fn) : (fn) => { fn(); };
  const hasTools = ctx.tools !== undefined;
  if (hasTools) {
    onEffect(() => ctx.tools.register(workVerifyTool()));
    onEffect(() => ctx.tools.register(workAssignTool(ctx, config)));
  }
  // 顶层代理不许直接开子代理：必须走 work_assign（那里会注入 worktree cwd）。
  // 逃生阀：设 DSH_HOME_REPO_NO_GUARD=1 可在不卸载插件的情况下关掉这条拦截。
  const guardEnabled = (cfgValue(config?.guardBlockDirectDelegation) ?? true) !== false && process.env.DSH_HOME_REPO_NO_GUARD !== '1';
  // 本插件自带设置页，关掉 schema 自动生成表单。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['settings'], (child) => {
      child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
    });
  }
  const activation = activationMode(config);
  if (hasTools && typeof ctx.tools.guard === 'function') onEffect(() => ctx.tools.guard((execution) => {
    if (!guardEnabled || activation === 'never') return undefined;
    if (execution.name !== 'subagent' && execution.name !== 'subagent_fork') return undefined;
    const depth = execution.agent?.session?.header?.delegationDepth ?? execution.agent?.options?.subagentDepth ?? 0;
    if (depth > 0) return undefined;
    // auto：只在这套 Home Repo 框架内生效，普通会话不受限制。
    if (activation === 'auto' && !findHomeRoot(execution.agent?.session?.header?.cwd)) return undefined;
    return {
      reason: '顶层会话不直接开子代理。请改用 work_assign({ repo, issue, slug })，它会为这个 issue 建隔离 worktree 并把子代理的 cwd 指到那里；需要先记基线就调 work_verify({ mode: "snapshot" })。',
    };
  }));
  ctx.skills.registerProvider((control) => {
    const watchers = new Map(); // cwd -> FSWatcher[]
    const timers = new Map();   // cwd -> debounce timer

    const rearm = (cwd) => {
      for (const w of watchers.get(cwd) ?? []) { try { w.close(); } catch { /* noop */ } }
      watchers.delete(cwd);
      control.invalidate(); // registry 重新 list，届时会再次 armWatchers
    };
    const scheduleInvalidate = (cwd) => {
      clearTimeout(timers.get(cwd));
      const timer = setTimeout(() => rearm(cwd), 300);
      timer.unref?.(); // 防抖计时器同样不拖累进程退出
      timers.set(cwd, timer);
    };
    const armWatchers = (cwd, dirs) => {
      if (watchers.has(cwd)) return;
      const ws = [];
      // cwd 根目录非递归监听：捕捉新增/删除一层子目录（新仓库入库）
      try {
        const rootWatcher = watch(cwd, () => scheduleInvalidate(cwd));
        rootWatcher.on('error', () => { /* noop */ });
        rootWatcher.unref?.(); // 不拖累宿主进程退出
        ws.push(rootWatcher);
      } catch { /* noop */ }
      for (const dir of dirs) {
        try {
          const w = watch(dir, { recursive: true }, () => scheduleInvalidate(cwd));
          w.on('error', () => { /* 目录被删等错误忽略，靠 invalidate 重建 */ });
          w.unref?.(); // 不拖累宿主进程退出
          ws.push(w);
        } catch { /* noop */ }
      }
      watchers.set(cwd, ws);
    };
    control.signal.addEventListener('abort', () => {
      for (const ws of watchers.values()) for (const w of ws) { try { w.close(); } catch { /* noop */ } }
      for (const t of timers.values()) clearTimeout(t);
      watchers.clear();
      timers.clear();
    });

    return {
      name: 'ghost-home-repo',
      async list(options) {
        const cwd = options?.cwd;
        if (!cwd) return bundledCandidates;
        const { candidates, watchDirs } = await scanRepoSkills(cwd, warn);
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