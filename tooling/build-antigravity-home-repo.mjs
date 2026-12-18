// Deterministic Antigravity adaptation of the DSH ghost-home-repo skills.
// Source: dsh-market/ghost-home-repo/skills (unchanged). Output: antigravity-market/plugins/ghost-home-repo.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, statSync, rmSync } from 'node:fs';
import { resolve, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'dsh-market/ghost-home-repo');
const out = join(root, 'antigravity-market/plugins/ghost-home-repo');
// gcm-wrap-up ships with ghost-agent-skills; issue-timeline is an empty directory.
const SKILLS = [
  'check-pr-review-cf', 'development-timeline', 'home-repo-cleanup-worktrees', 'home-repo-coordinate',
  'home-repo-init', 'home-repo-issue-audit', 'home-repo-run', 'home-repo-spec-delivery',
  'home-repo-wrap-up', 'pr-review-diagrams', 'review-development-timeline',
];
const ADAPTED = new Set([
  'home-repo-coordinate', 'home-repo-run', 'home-repo-spec-delivery', 'home-repo-wrap-up', 'home-repo-cleanup-worktrees',
]);
const note = [
  '> **Antigravity 平台适配：** 本技能随 DSH 版同源维护。DSH 宿主工具在 Antigravity 中按下表替代，其余流程不变。',
  '>',
  '> | DSH 工具 / 概念 | Antigravity 做法 |',
  '> | --- | --- |',
  '> | `work_verify` | 运行 `node <home-repo-coordinate 技能目录>/scripts/verify-boundaries.mjs snapshot\\|check ...`（参数见该脚本） |',
  '> | `work_assign` | 先运行 `node <home-repo-coordinate 技能目录>/scripts/new-worktree.mjs <repo> <issue\\|-> <slug> [branch] [--task 文本] [--root <home>]` 创建或复用 worktree 并抓取 issue 原文；再用 `invoke_subagent` 派发，prompt 写明 worktree 绝对路径、分支、主 checkout 只读、issue 原文和执行纪律；后续沟通用 `send_message` |',
  '> | `work_status` | 使用 `manage_subagents({ Action: "list" })` 或查看目标 worktree 的 `git status --short` |',
  '> | `work_issue` | 用 `gh issue create -R <owner>/<repo>` 在子仓库建 issue，正文末尾追加「关联 Home Repo 总 issue #N」 |',
  '> | `skill({ name })` | 直接读取并遵循已安装的同名技能；`gcm-wrap-up`、`spec-delivery` 由 `ghost-agent-skills` 插件提供，也可使用本插件 `home-repo-spec-delivery/references/` 的随包副本 |',
  '> | `DSH_SESSION_ID` | 当前 Antigravity 会话的 conversationId |',
  '> | 分层模型 / 模式提示设置页 | 不适用；工作区规则由根目录 `AGENTS.md` 提供，子代理模型通过 `invoke_subagent` 的 `Model` 参数选择 |',
  '',
].join('\n');

const check = process.argv.includes('--check');
const outputs = new Map();
function put(path, content, mode) { outputs.set(path, { content: Buffer.from(content), mode }); }

function copyTree(from, to, skill, top) {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const a = join(from, entry.name), b = join(to, entry.name);
    if (entry.isSymbolicLink()) throw Error(`Unexpected symlink: ${a}`);
    if (entry.isDirectory()) { copyTree(a, b, skill, false); continue; }
    if (!entry.isFile()) throw Error(`Unexpected resource: ${a}`);
    let data = readFileSync(a);
    if (top && entry.name === 'SKILL.md' && ADAPTED.has(skill)) {
      const text = data.toString('utf8');
      const m = /^---\n[\s\S]*?\n---\n/.exec(text);
      if (!m) throw Error(`Missing frontmatter: ${skill}`);
      data = Buffer.from(m[0] + '\n' + note + text.slice(m[0].length).replace(/^\n+/, '\n'));
    }
    put(b, data, statSync(a).mode);
  }
}

for (const skill of SKILLS) copyTree(join(source, 'skills', skill), join(out, 'skills', skill), skill, true);

const pkg = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
const manifest = {
  name: 'ghost-home-repo',
  displayName: 'Ghost Home Repo',
  version: pkg.version,
  description: 'Home Repo 跨仓库协作与交付技能包：worktree 隔离、边界核验、issue 体检、PR 审查图、收尾闸门与分支清理。',
  author: { name: 'Ghost233', url: 'https://github.com/Ghost233' },
  homepage: 'https://github.com/Ghost233/ghost-agent-market',
  repository: { type: 'git', url: 'https://github.com/Ghost233/ghost-agent-market' },
  suggestedPrompts: [
    '初始化当前目录为 Home Repo',
    '检查这批跨仓库 issue，并按波次派发',
    '为当前 PR 候选生成交互式审查图',
  ],
};
put(join(out, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n');
put(join(out, 'README.md'), [
  '# Ghost Home Repo（Antigravity）',
  '',
  '由 `dsh-market/ghost-home-repo` 的技能源确定性生成，请勿手改；修改源后运行 `node tooling/build-antigravity-home-repo.mjs`，用 `--check` 校验。',
  '',
  '## 安装',
  '',
  '```sh',
  'agy plugin install ./antigravity-market/plugins/ghost-home-repo',
  '```',
  '',
  '## 包含的技能',
  '',
  ...SKILLS.map(s => `- \`${s}\``),
  '',
  '`gcm-wrap-up` 与 `spec-delivery` 由 `ghost-agent-skills` 插件提供，请一并安装。',
  '',
  '## 与 DSH 版的差异',
  '',
  '不含 DSH 宿主工具（`work_assign`、`work_verify`、`work_issue`）、分层模型设置页和模式提示。涉及这些工具的技能已在正文开头加入 Antigravity 适配对照表，由随包脚本与 `invoke_subagent` 替代。',
  '',
].join('\n'));

if (check) {
  const expected = new Set(outputs.keys());
  for (const [path, { content }] of outputs)
    if (!existsSync(path) || !readFileSync(path).equals(content)) throw Error('Generated file outdated; run node tooling/build-antigravity-home-repo.mjs: ' + relative(root, path));
  const walk = dir => existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]) : [];
  for (const f of walk(out)) if (!expected.has(f) && !f.endsWith('.DS_Store')) throw Error('Unexpected file in output: ' + relative(root, f));
} else {
  rmSync(out, { recursive: true, force: true });
  for (const [path, { content, mode }] of outputs) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, mode ? { mode } : undefined);
  }
}
console.log(`${check ? 'Verified' : 'Built'} ${SKILLS.length} Antigravity skills in ${relative(root, out)}`);
