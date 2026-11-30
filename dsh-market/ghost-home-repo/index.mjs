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
  delegation: Schema.object({
    enabled: Schema.boolean().default(true)
      .description('关闭后 work_assign 不注入模型，子代理继承父会话模型'),
    defaultModel: Schema.object({
      provider: Schema.string().description('LLM provider id'),
      model: Schema.string().description('模型 id'),
      reasoningEffort: Schema.string().description('推理强度（可选）'),
    }).description('执行层默认模型；留空则继承父会话'),
    allowedModels: Schema.array(Schema.object({
      provider: Schema.string().required(),
      model: Schema.string().required(),
    })).default([]).description('work_assign 允许的模型；留空表示不限制'),
    tiers: Schema.dict(Schema.object({
      provider: Schema.string().required(),
      model: Schema.string().required(),
      reasoningEffort: Schema.string(),
    })).default({}).description('按层绑定模型：键是子代理深度（1 = 第二层执行负责人，2 = 第三层实际执行）。配了这里就锁死，模型不能自选'),
    models: Schema.dict(Schema.object({
      provider: Schema.string().required(),
      model: Schema.string().required(),
      reasoningEffort: Schema.string(),
    })).default({}).description('按 preset 绑定模型，键为 preset id（如 implementer / lead）'),
  }).description('子代理模型'),
  guard: Schema.object({
    blockDirectDelegation: Schema.boolean().default(true)
      .description('拦截顶层直接调用 subagent / subagent_fork，强制走 work_assign'),
  }).description('边界守卫'),
});
export const inject = ['skills', 'tools'];

const execFileAsync = promisify(execFile);
// 宿主进程的 PATH 可能为空（例如 PTC 沙箱），用绝对 shell 路径并兜底 PATH。
const SHELL = process.env.SHELL && process.env.SHELL.startsWith('/') ? process.env.SHELL : '/bin/bash';
const SCRIPT_ENV = { ...process.env, PATH: process.env.PATH || '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin' };
const VERIFY_SCRIPT = fileURLToPath(new URL('./skills/home-repo-coordinate/scripts/verify-boundaries.sh', import.meta.url));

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
function readPageSelection(ctx) {
  const settings = typeof ctx.get === 'function' ? ctx.get('settings') : undefined;
  if (!settings?.describe) return undefined;
  try {
    // 命名空间可能是 subagent / subagent-model-selection / subagent-model-selection-settings
    // （取决于 profile 里的 entry id），按前缀合并，后出现的字段覆盖先出现的。
    let merged;
    for (const d of settings.describe()) {
      if (typeof d?.ns !== 'string' || !d.ns.startsWith('subagent')) continue;
      const v = d.value;
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      merged = { ...(merged ?? {}), ...v };
    }
    return merged;
  } catch {
    return undefined;
  }
}

function normalizeRoute(route) {
  if (!route || typeof route !== 'object') return undefined;
  const provider = route.provider ?? route.providerId;
  const model = route.model ?? route.modelId;
  if (typeof provider !== 'string' || typeof model !== 'string') return undefined;
  const reasoningEffort = route.reasoningEffort ?? route.reasoning_effort;
  return { provider, model, ...(typeof reasoningEffort === 'string' && reasoningEffort ? { reasoningEffort } : {}) };
}

function resolveAgentOptions(args, delegation, page, preset, childDepth) {
  const pageActive = page !== undefined && page?.enabled !== false;
  const tierRoute = delegation?.tiers ? normalizeRoute(delegation.tiers[String(childDepth)]) : undefined;
  const tiered = delegation?.tiers && Object.keys(delegation.tiers).length > 0;
  // 配了分层就锁死：不接受调用方指定的模型，避免模型自己挑贵的。
  if (tiered && (args.provider || args.model)) {
    const route = tierRoute ?? normalizeRoute(delegation?.defaultModel);
    throw new Error(`本仓库已按层绑定模型，不接受调用方指定 provider/model。第 ${childDepth} 层使用 ${route ? `${route.provider}/${route.model}` : '继承父会话'}`);
  }
  const layered = preset && delegation?.models ? normalizeRoute(delegation.models[preset]) : undefined;
  const pageDefaults = pageActive ? normalizeRoute(page?.defaultModel ?? page?.default) : undefined;
  const ownDefaults = delegation?.enabled === false ? undefined : normalizeRoute(delegation?.defaultModel);
  const pageAllowed = pageActive && Array.isArray(page?.allowedModels) ? page.allowedModels : [];
  const allowed = (pageAllowed.length > 0 ? pageAllowed : delegation?.allowedModels ?? [])
    .map(normalizeRoute).filter(Boolean);

  if (args.provider || args.model) {
    if (!args.provider || !args.model) throw new Error('provider 与 model 必须同时给出');
    if (allowed.length > 0
      && !allowed.some((m) => m.provider === args.provider && m.model === args.model)) {
      const list = allowed.map((m) => `${m.provider}/${m.model}`).join('、');
      throw new Error(`模型 ${args.provider}/${args.model} 不在允许列表内；可选：${list}`);
    }
    return { provider: args.provider, model: args.model };
  }
  // 优先级：按层绑定 > 按 preset 映射 > 页面默认 > Config 默认 > 继承父会话。
  return tierRoute ?? layered ?? pageDefaults ?? ownDefaults ?? undefined;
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

      const root = args.root ?? parent?.session?.header?.cwd ?? process.cwd();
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
        const callerDepth = parent?.options?.subagentDepth ?? 0;
        const childDepth = callerDepth + 1;
        const agentOptions = resolveAgentOptions(args, config?.delegation, readPageSelection(ctx), args.preset, childDepth);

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
  ctx.effect(() => ctx.tools.register(workVerifyTool()));
  ctx.effect(() => ctx.tools.register(workAssignTool(ctx, config)));
  // 顶层代理不许直接开子代理：必须走 work_assign（那里会注入 worktree cwd）。
  // 逃生阀：设 DSH_HOME_REPO_NO_GUARD=1 可在不卸载插件的情况下关掉这条拦截。
  const guardEnabled = (config?.guard?.blockDirectDelegation ?? true) && process.env.DSH_HOME_REPO_NO_GUARD !== '1';
  ctx.effect(() => ctx.tools.guard((execution) => {
    if (!guardEnabled) return undefined;
    if (execution.name !== 'subagent' && execution.name !== 'subagent_fork') return undefined;
    const depth = execution.agent?.options?.subagentDepth ?? 0;
    if (depth > 0) return undefined;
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
