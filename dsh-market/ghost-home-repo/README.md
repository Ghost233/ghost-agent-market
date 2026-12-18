# Ghost Home Repo for DSH

Home Repo 跨仓库协作 skill，用于管理多个仓库的 feature 开发，协调子代理并行工作。

## 什么是 Home Repo

Home Repo 是一个统一的 git 仓库，用于：
- 存放跨仓库的规范和文档
- 协调跨仓库 feature 的开发
- 作为 agent team 的启动点

## 包含的 Skills

- **home-repo-init**：初始化当前目录为 Home Repo
- **home-repo-coordinate**：协调协议本身（worktree 隔离、work_assign 派单、work_verify 核验）
- **home-repo-run**：日常入口。一句「把这批做完」，按依赖和资源分波。同仓库独立任务默认并行，各用独立工作树和分支。每波最多派 3 个，基线按仓库去重，核验列全本波工作树。
- **home-repo-issue-audit**：issue 规范与体检。归属/总 issue 引用/验收标准，带 `scripts/audit-issues.mjs`
- **home-repo-spec-delivery**。第二层交付入口，使用现有 worktree 和派单权限执行 `spec-delivery`。独立安装时可使用随包的同源交付与简化正文。
- **home-repo-wrap-up**：收尾检查。只查本批任务的五道闸门（开发需求、PR 合并、未提交、issue 关闭、会话归档），任何一项 FAIL 都不能说「做完了」
- **home-repo-cleanup-worktrees**：收尾检查全通过后，清理本任务已交付的 worktree 和分支。
- **development-timeline**：手动调用，为本轮全部开发任务生成一棵可审阅的时间线，标出并行、串行和需求待确认项。
- **review-development-timeline**：核对时间线与工单、适用交付流程及每一步的完成条件，可单独调用。

- **pr-review-diagrams** 生成自包含的 PR 审查图 HTML，支持内置 Archify 和可选的 Cloudflare Pages 预览。
- **check-pr-review-cf** 手动检查本机 Pages 部署凭据的配置状态。

- **gcm-wrap-up**。通过 GCM MCP 检查和收尾本机管理目录，分别报告业务测试和资源结果。

## 子仓库 Skill 发现

插件注册的动态 Provider 会在每次编目时扫描会话工作目录的**一层子目录**，
把各成员仓库里的专有 skill 自动带进 catalog：

- 扫描 `<子目录>/.dsh/skills/` 与 `<子目录>/.agents/skills/`（两者都收，.dsh 优先）
- 跳过隐藏目录、`worktrees`、`*.worktrees`、`node_modules`
- 注册名为 `<仓库前缀>-<skill名>`，前缀由仓库目录名归一化得到：
  转小写、仅保留小写字母与连字符、合并连续连字符（不分词、不拆驼峰）。
  例：`GhostCodexSentinel/.agents/skills/deploy-release` → `ghostcodexsentinel-deploy-release`
- 菜单描述带 `[仓库名]` 标签，同名 skill 一眼区分归属
- 模型可自动路由调用（各仓库同名的发布类 skill 通过前缀区分）
- 每个提供器最多保留 32 个工作目录的监听，每个目录递归监听前 32 个技能目录。超出监听范围时，在下次重新编目时读取最新内容。

设计决策记录见 [docs/adr/0001-subrepo-skill-discovery.md](docs/adr/0001-subrepo-skill-discovery.md)，
术语见 [docs/GLOSSARY.md](docs/GLOSSARY.md)。

## 安装

在 DSH profile 的 `package.json` 中加入依赖（指向 GitHub release 资产）：

```json
"dsh-ghost-home-repo": "https://github.com/Ghost233/ghost-agent-market/releases/download/dsh-ghost-home-repo-v0.4.4/dsh-ghost-home-repo-0.4.4.tgz"
```

并把 `"dsh-ghost-home-repo"` 加入 `dsh.profile.bundles`，然后 `pnpm install` 并重启 DSH。

## 发布新版本

发布由 GitHub Actions 完成（`.github/workflows/release-dsh-home-repo.yml`），不手动打包上传：

1. 更新 `dsh-market/ghost-home-repo/package.json` 的 `version`
2. 合入 main，打 tag `dsh-ghost-home-repo-v<version>` 并推送
3. CI 自动：冒烟测试 → 打包校验 → 创建 release（带 SHA256SUMS 与下载一致性校验）
4. 更新 profile 里的依赖 URL 版本号，`pnpm install` 后重启 DSH

## 使用

### 初始化 Home Repo

在你想要作为 Home Repo 的目录里：

```
使用 home-repo-init skill
```

### 协调跨仓库 Feature

在 Home Repo 里：

```
使用 home-repo-coordinate skill
```

## 核心概念

### 模式提示（system prompt）

会话工作目录落在带 `.dsh-home-repo` 标记的目录内时，插件往每个 agent 的
system prompt 里写一块 runtime context，明确告诉它「你在 Home Repo 模式里、你是第几层、
边界是什么」：

- 协调者（顶层，delegationDepth 0）：issue 归属规则、work_assign 纪律、并发槽位、
  当前绑定的第二层/第三层模型
- 执行者（子代理）：自己的 worktree、主 checkout 只读、跨仓库需求找 lead

在「插件 → Home Repo 分层模型」分别为第二层和第三层选择模型及推理强度，再点击保存。档位来自该模型的宿主目录。选“自动”时，同模型沿用父会话强度，换模型时使用模型默认值。切换模型会重置本层强度，选择“继承父会话”同时解除模型和强度绑定。配置对之后的新派单生效。

在「插件 → Home Repo 分层模型」里勾选「模式提示」即可显示上述角色说明，默认关闭。

文本按 agent 的 cwd 与持久化的 `delegationDepth` 实时生成，所以普通会话不会被污染，
子代理也不会把「自己在 home repo 里」误解成「可以写任何仓库」。

### PR 交付

从 `.dsh-home-repo` 所在目录、子仓库或 worktree 启动的根会话会收到 PR 交付提示。创建 PR 或推送新候选前，调用 `pr-review-diagrams` 本地出图，归档随 PR 正文交付。该提示独立于「模式提示」开关。

### 工具

| 工具 | 作用 |
|---|---|
| `work_issue` | 把拆出来的任务落成**子仓库** issue，可选校验并追加「关联 Home Repo 总 issue #N」 |
| `work_assign` | 建 worktree、抓 issue 原文、以 `cwd` 注入方式派单；可选 `instructions` 附执行纪律；issue 号不属于该子仓库时给出归属提示 |
| `work_verify` | 根负责人每波用 `snapshot` 传入 `repos`（本波目标子仓库目录名）只记录这些仓库的主检出，再用 `check` 传入本波 `baseline`（有效期 24 小时，只读可复用）。单个任务完成后可先单独核验，波末再传齐全部 `worktrees` 总核对 |
| `work_status` | 被动只读查看当前子代理树的运行状态、耗时、步数（仅供参考，不设上限）、最近工具调用、连续相同失败停滞信号（仅提醒不强杀）及 worktree 改动概览 |

从 Station 的 Home Repo 根会话发起，且根仓库有已忽略的 `.ghswitch` 时，`snapshot` 在记录基线前验证 Station 的 gh 登录，并将根仓库 Git 本地姓名、邮箱和 GitHub HTTPS 账号绑定应用到 `repos` 明确列出的直属主检出。需要 Python 3.9+。新建的 `.ghswitch` 使用 Git 本地忽略规则，linked worktree 继承主检出的配置。遇到已有配置冲突时，工具报错并暂停本波。`snapshot` 只记录仓库主检出，不扫描关联 worktree 或分支；省略 `repos` 时记录所有仓库主检出。`check` 必须显式传入本批预期 worktree，只核验这些 worktree 及其所属仓库的主检出，不扫描其他会话的工作树或分支。

### 资源限制与故障恢复

同一 Home 根的同一会话同时只运行一次边界扫描；扫描锁按会话隔离，无会话 ID 的手工调用共用 `verify.lock`。每次最多并行 3 个 Git 查询，扫描限时 180 秒，单次 Git 查询限时 30 秒。新建工作树不再隐式记录基线。检查错误或取消时保留工作树，停止合并和清理。遇到遗留的 `worktrees/_ctx/verify*.lock`，先核对所属 PID 和后代，确认任务已结束后再移除对应锁。旧 TSV 快照仅供人工复查。

### Lead Agent 协调模式

- Lead agent 在 Home Repo 里运行，负责协调
- 每个子代理只负责一个仓库的一个 issue
- 子代理之间不直接通信，所有跨仓库协调通过 lead agent
- 子代理的 prompt 里预先提供所有需要的上下文

### Worktree 隔离

- 每个 feature 在独立的 worktree 里开发
- `work_assign` 用 `startActivation({ cwd })` 让子代理**真的从 worktree 启动**
- `work_verify` 对照派单前记的基线，只核验本批预期 worktree 及其所属仓库主检出，把相关主检出的越界改动标成 `CROSS`；不扫描其他会话的工作树或分支，不判定子任务是否完成
- 第二层从 [home-repo-spec-delivery](skills/home-repo-spec-delivery/SKILL.md) 进入 `spec-delivery`，按共用流程验收产物和复跑结果。共享派单回执显示工作树实际分支。
- 边界靠核验兜底，不靠措辞

## 文档

- [Home Repo Pattern](https://www.aihero.dev/the-home-repo-pattern)
- [DSH Bundle 架构](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md)

## 许可

MIT

## 工作树管理（0.5.2）

新建使用 `work_assign({repo, issue, slug})` 或 `work_assign({repo, task, slug})`。路径为 `worktrees/<repo>-<slug>/`。仓库名保留大小写，短名由 Agent 选取，匹配 `^[a-z0-9]+(-[a-z0-9]+)*$`，工单号可选。名称冲突由 Agent 换名。同一工单拆分独立任务时指定不同 branch。

续接时传 `worktree` 绝对路径及原仓库和工单或原内联任务。跨会话、多候选时核对回执后显式指定。`shareWorktree: true` 只共享派单者所在的关联工作树，不能与 `worktree` 同传。执行占用或状态不明时先核实执行者，禁止直接删锁。核验、联编和清理使用回执中的绝对路径。跨会话重新 snapshot，原始起点不变。

插件派单、核验和回收直接使用随包脚本。独立命令保留项目内副本。进入 Home Repo 时，插件在根会话上下文提示缺失、版本差异或本地修改，不自动写入。确认升级时在已有 Home Repo 根目录运行 `bash <插件目录>/skills/home-repo-init/scripts/init.sh --upgrade`。只补齐缺失文件或替换 SHA-256 匹配的旧版通用脚本。发现未知内容或链接时整组停止。仓库地图、模板、Hook 配置和业务脚本均保留。手工创建使用 `bash scripts/new-worktree.sh Telegram-iOS 117 ton-wallet` 或 `bash scripts/new-worktree.sh Telegram-iOS - market --task '调整行情页'`。

旧工作树缺少登记时，核实占用后执行 `bash scripts/new-worktree.sh <repo> <issue> --worktree <绝对路径> --plan <交付清单> --local-only`。清单须含 sessionId 和 tasks，唯一匹配 repo、issue、path、branch、head 才补录。无法确认时保留现场。历史内联任务用 `-` 和 `--task`。

项目自行管理 Git Mirror、子模块、稀疏检出和编译缓存。插件不自动初始化全部依赖或执行构建。

### 可选的工作树 Hook

默认不运行脚本，不递归初始化子模块，不下载依赖或编译。需要时由项目维护者在带有 `.dsh-home-repo` 标记的 Home Repo 主检出创建 `scripts/worktree-hooks.json`，按业务仓库目录名精确匹配。三个事件可单独配置。

```json
{
  "app": {
    "post-create": "prepare.sh",
    "pre-remove": "release.sh",
    "post-remove": "finish.sh",
    "timeoutMs": 120000
  }
}
```

脚本放在同一 `scripts/` 下，使用普通可执行文件和解释器声明。文件名只用 ASCII 字母、数字、下划线、连字符和非首位的点。目录、配置和脚本不能用符号链接。脚本以 Home Repo 为当前目录，首个参数为事件名。仅选择已审阅的脚本，不从任务分支加载代码。脚本继承启动进程环境，应避免输出敏感信息。

从 `HOME_REPO_CONTEXT` 解析 JSON，`root`、`main`、`worktree` 是 Home Repo、主检出和当前工作树的绝对路径。`repo` 为仓库名，`branch` 为分支，`baseSha` 为创建起点，`issue` 为工单号字符串，内联任务提供 `task` 正文。历史登记缺起点时可在交付清单补充已核实的 `baseSha`，否则传 `null`。不要把上下文拼成命令。

- `post-create` 在新建并登记后、派单前执行。项目可设置稀疏检出、准备依赖。失败时保留路径和登记，不启动代理。先按错误修复现场，再以原任务和绝对路径续接。续接、历史补录和共享均跳过创建脚本。
- `pre-remove` 仅在清理技能完成交付、归属、资源与授权检查后由 `check-gates.mjs` 的 `--remove` 模式调用。项目核对子模块修改、独立提交、归属及引用保护，安全移出依赖副本并还原空目录。重复执行时识别已经移出的副本。插件复核分支、HEAD、合并状态和父仓干净状态后执行普通移除。
- 配置 `post-remove` 后，每次 `--remove` 会生成新的 `operationId`，同次 `pre-remove`、`post-remove` 和后续单独重试共用这个字段。项目用它登记移出的副本，重试清理必须幂等。若上次移除失败，请先核对保留的副本，再将其关联到新操作。
- 仅在 Git 移除成功、原路径消失且已解除登记后执行 `post-remove`。此时 `worktree` 仅表示原路径。项目只清理本次操作的临时副本，不扫描其他任务，不改共享缓存或 Mirror。
- 执行前写入 `worktrees/_ctx/post-remove-<operationId>.json`，成功后撤销。失败时保留待清理记录。在原会话执行 `node <插件目录>/skills/home-repo-cleanup-worktrees/scripts/check-gates.mjs --retry-post-remove <Home Repo 根目录> <operationId>`。仅重试原脚本，路径被复用或重新登记时停止。
- 退出码 0 表示成功。失败原因写入标准错误。默认每次 120000 毫秒，受入口总时限和取消信号约束。权限错误、超时、执行失败或复核失败时停止该树回收。保留已发生的变化，移除前失败时修复后重新检查再试。项目负责管理镜像、依赖和缓存。
