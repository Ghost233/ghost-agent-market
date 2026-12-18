---
name: home-repo-coordinate
description: 协调跨仓库 feature：为每个仓库 issue 建隔离 worktree、把派单交给 work_assign（cwd 注入）、完工后用 work_verify 核验边界。
---

> **Antigravity 平台适配：** 本技能随 DSH 版同源维护。DSH 宿主工具在 Antigravity 中按下表替代，其余流程不变。
>
> | DSH 工具 / 概念 | Antigravity 做法 |
> | --- | --- |
> | `work_verify` | 运行 `node <home-repo-coordinate 技能目录>/scripts/verify-boundaries.mjs snapshot\|check ...`（参数见该脚本） |
> | `work_assign` | 先运行 `node <home-repo-coordinate 技能目录>/scripts/new-worktree.mjs <repo> <issue\|-> <slug> [branch] [--task 文本] [--root <home>]` 创建或复用 worktree 并抓取 issue 原文；再用 `invoke_subagent` 派发，prompt 写明 worktree 绝对路径、分支、主 checkout 只读、issue 原文和执行纪律；后续沟通用 `send_message` |
> | `work_status` | 使用 `manage_subagents({ Action: "list" })` 或查看目标 worktree 的 `git status --short` |
> | `work_issue` | 用 `gh issue create -R <owner>/<repo>` 在子仓库建 issue，正文末尾追加「关联 Home Repo 总 issue #N」 |
> | `skill({ name })` | 直接读取并遵循已安装的同名技能；`gcm-wrap-up`、`spec-delivery` 由 `ghost-agent-skills` 插件提供，也可使用本插件 `home-repo-spec-delivery/references/` 的随包副本 |
> | `DSH_SESSION_ID` | 当前 Antigravity 会话的 conversationId |
> | 分层模型 / 模式提示设置页 | 不适用；工作区规则由根目录 `AGENTS.md` 提供，子代理模型通过 `invoke_subagent` 的 `Model` 参数选择 |

# Home Repo 跨仓库协调

Home Repo 是一个协调仓库：里面放着多个独立仓库（不是 submodule），各自有完整的 git 历史。跨仓库 feature 由一个 lead agent 统筹，每个实现任务交给一个子代理。

**这个 skill 的可靠性来自工具，不是来自措辞。** 能机械执行的都不写在这里。

> 日常入口：只想说一句「把这批做完」时用 `home-repo-run`；issue 归属/规范有问题时用 `home-repo-issue-audit`；
> 要让第二层在自己的 worktree 里带小队做完整交付，用 `home-repo-spec-delivery`。
> 本 skill 讲的是底层协议，其余三个是在它之上的操作层。

## 为什么不能直接开子代理

DSH 的子代理**继承父会话的工作目录和权限范围**。lead 在 home repo 里跑，子代理也在 home repo 里跑，沙箱根是整个 home repo —— 它能写任何一个仓库。

所以本插件做了两件事：

1. `work_assign` 通过 `ctx.subagents` 的 `startActivation({ cwd })` 把子代理**真正启动到 worktree 里**；
2. 一条 guard：**Home Repo 框架内（含第二层/第三层执行者）直接调 `subagent` / `subagent_fork` 会被拒绝**，必须走 `work_assign`。

注意 cwd 只改「起点」，不改「边界」。写不到别处这件事，靠下面的核验兜底。

### 模式提示：谁都不用记自己在哪一层

会话落在带 `.dsh-home-repo` 的目录里时，插件会往**每个 agent 的 system prompt** 里写一块
runtime context：

- 顶层看到「Home Repo 模式：协调者」——issue 归属规则、派单纪律、并发槽位、当前绑定的第二层/第三层模型；
- 子代理看到「Home Repo 模式：第 N 层执行者」——自己的 worktree、主 checkout 只读、跨仓库需求找 lead。

这块提示**默认关闭**，要在「插件 → Home Repo 分层模型」里勾选「模式提示」才注入；
不勾选时模型不会知道自己在框架里，拦截与分层绑定照常生效。

文本按 agent 的 cwd 与持久化的 `delegationDepth` 实时生成，普通会话不会被污染。也就是说
下面这些规则不只写给人看，模型每轮都带着它们开工。

## 并行条件

同仓库和跨仓库的独立任务默认并行。根负责人按以下条件分波。

- 先核对实际前置、接口、写入范围和独占资源。不同文件也可能共用生成目录、测试库或端口。能隔离就分别分配，无法隔离时只让冲突步骤等待，写明解除条件。
- 每个独立实现任务使用独立 worktree 和分支。同仓库用不同 `slug`，同一工单拆分时还要显式指定不同 `branch`。续接用原回执，不能换名绕过占用。
- 整棵树共享 8 个槽位，根负责人每波最多派 3 个，预留第三层容量。同波连续派单；先完成的任务可先单独核验并推进，不必等整波最慢项。独立只读审查可并行，审查对象须固定。
- 每波只做一次 `snapshot`，`repos` 按仓库去重。`baseline` 只读可复用（24 小时内）：先完成的任务可先传单个 worktree 做 `check`，波末总核对时再按回执列全本波所有不同工作树（不能按仓库去重）。合并到同一目标分支时逐个集成并复验。

## 标准流程

### 1. 记基线（派单前）

```
work_verify({ mode: "snapshot", root: "<home repo 绝对路径>", repos: ["<本波子仓库目录名>"] })
```

在 Home Repo 根会话发起，`repos` 列出本波所有目标子仓库目录名。同一仓库的多项任务只列一次。根仓库已配置 `.ghswitch` 时，工具先验证 Station 账号并补齐目标仓库的本地 Git 身份，遇到冲突先处理再派单。根负责人在每波派单前只运行一次，确认 `ok` 并保存返回的 `baseline`。每份基线有效 24 小时，过期时保留原始证据并人工复核该波，不能用事后快照证明先前的改动。

`snapshot` 只为 `repos` 中列出的仓库主检出记录基线，不扫描任何关联 worktree，也不扫描其他仓库的 worktree 或分支；省略 `repos` 时只记录所有仓库主检出，同样不扫描关联 worktree。同一根目录的扫描锁按会话隔离，不同会话可以并行核验，同一会话同时只运行一次。

### 2. 派单

issue 必须属于**目标子仓库**——`work_assign` 拿 issue 号去子仓库的 origin 取正文，
Home Repo 的总 issue 号在这里无效。把拆出来的任务落成子仓库 issue 用 `work_issue`：

```
work_issue({ repo: "GhostCodexSentinel", title: "夜间只读摘要", body: "验收：…", homeIssue: 12 })
```

它会校验 `homeIssue` 确实是 Home Repo 的 issue，在正文末尾追加「关联 Home Repo 总 issue #12」，
返回子仓库的 issue 号。拿到号再派单：

```
work_assign({ repo: "ghost-agent-market", issue: 4, slug: "home-repo-isolation" })
```

可选 `instructions`：把执行纪律（TDD、证据要求、回报格式、禁止的 git 操作）整段附进派单 prompt。
只写纪律，不要重复 issue 正文——正文由工具从 issue 原文内联。

它一次做完：

- 核实任务及占用后复用或新建（`worktrees/<repo>-<slug>`，分支默认 `issue/<issue>-<slug>`）
- 用 `gh issue view` 抓 issue **正文原文**，内联进 prompt
- 写死三件事实：工作目录、分支、主 checkout 路径
- `startActivation({ cwd: worktree, delivery: 'parent' })`，立即返回子代理名字

**prompt 是生成的，不要手写。** 手写会把需求转述一遍，转述就是有损。

### 3. 等与观测

子代理结束时你会收到一条完成通知（`delivery: 'parent'`）；遇到阻塞、越界需求或前提缺失时，它会主动发 `send_message` 上报。中途想看进展、耗时、最近动作、停滞信号或 worktree 改动，优先调用被动只读的 `work_status()`（或 `work_status({ agent: "<名字>" })`），不会打扰或唤醒对方；仅在需要纠偏或答复阻塞时使用 `send_message({ agent: "<名字>" })`。

### 4. 核验（先完成先核验，波末总核对）

```
work_verify({ mode: "check", baseline, root: "<home>", worktree: "<该 issue 的 worktree>" })
```

**一波并行多个子代理时**，一次把本波全部预期 worktree 传进去：

```
work_verify({ mode: "check", baseline, root: "<home>", worktrees: ["<wt1>", "<wt2>", "<wt3>"] })
```

核验范围只包含本次显式传入的预期 worktree 及其所属仓库的主检出：只看这些工作树当前检出的分支/HEAD、工作区状态和变动文件内容。其他会话的工作树、其他分支和其他仓库的主检出都不在本批范围，不会被判成 `CROSS`。因此只传一个时不会误判同批其他工作树，且同一 `baseline` 在 24 小时内只读可复用；先完成的任务可先单独核验并推进审查，波末总核对时再一次性列全本波自己的全部预期 worktree（漏传的不会被核验）。

对照本波基线核验 HEAD、Git 状态和变动文件内容。退出码 0 表示覆盖范围内通过，1 表示 CROSS，其他错误、超时、取消、缺少基线或残留进程表示未核验。遇到未核验先停止相关派单、合并与清理，查明具体目录和原因，确认旧任务已回收后再用原基线复核。

- 出现 `CROSS` → 本批相关仓库的主检出（本应只读）出现了基线外变化。**先停下**，看 diff 决定保留还是回退，不要直接收尾。
- 全是 `EXPECT` → 边界干净。

### 5. 裁决

- 实现不对 → `send_message` 给同一个子代理，附上审查意见；**不要新开一个**。
- 需求不对 → 改 issue 正文，重新 `work_assign`（向旧子代理发 `send_message` 让它停手；若宿主已启用 `interrupt_agent`，可直接打断）。
- 超出范围 → 拆成新 issue，另派。

## 生效范围（重要）

这套机制**只在这套 Home Repo 框架里生效**，普通会话不受任何限制。

判定方式：从会话工作目录往上找 `.dsh-home-repo` 标记文件，找到才算进入框架。

| `activation` | 行为 |
|---|---|
| `auto`（默认） | 只有含标记的目录（及其子目录，包括 worktrees）生效 |
| `always` | 所有会话都生效 |
| `never` | 关闭分层与拦截 |

标记文件由 `home-repo-init` 自动创建；已有仓库手动建一个即可：

```bash
printf '{"kind":"home-repo","version":1}\n' > .dsh-home-repo
```

不在框架内时：`work_assign` 仍可用，但不做分层绑定、不做模型锁定；直接调 `subagent` 也不会被拦。

## 配置（Plugins → Home Repo 分层模型）

本插件自带设置页：**Plugins → Home Repo 分层模型**。

| 字段 | 含义 |
|---|---|
| 第二层 provider / 模型 | 你派出去的第一个子代理（执行负责人）用哪个模型 |
| 第三层 provider / 模型 | 第二层再往下派时，实际执行者用哪个模型 |
| 锁定分层 | 开启后拒绝调用方指定 `provider`/`model`，子代理不能自选 |
| 拦截直调 | 框架内（含执行层）直接调 `subagent` 时拒绝，强制走 `work_assign` |

第一层（你自己聊天的会话）用你在会话里选的模型，插件不干预。

留空的层继承父会话模型。填了就按层绑定，**保存即生效**，不用重启。

## 手工兜底

工具不可用时（比如插件没装），脚本仍然可以单独用：

```bash
# 建 worktree + 打印可粘贴 prompt
bash scripts/verify-boundaries.sh snapshot --root <home>
bash scripts/new-worktree.sh <repo> <issue> <slug> --root <home>
# 任务结束后用第一次输出的路径
bash scripts/verify-boundaries.sh check --root <home> --baseline <baseline> --expect <worktree>
```

## 边界纪律

- 只写自己的 worktree；主 checkout 和其他仓库**只读**。
- 每次 bash 调用带 `workdir`，文件用绝对路径——`cd` 不跨调用持久。
- 需要别的仓库的信息，找 lead 要，不要自己去翻。

## 故障处理

**子代理跑偏**：先跑 `work_verify` 确认范围，再 `send_message` 指出具体文件，要求它自己回退。不要替它改。

**子代理要跨仓库信息**：lead 提供，或更新 issue 正文后重新派。

**work_assign 报 `ACTIVATION_LIMIT_REACHED`**：并发槽位满了（默认 8，整棵树共享）。等一个结束；若宿主已启用 `interrupt_agent`，可先打断不再需要的子代理。

**work_assign 报没有 `ctx.subagents`**：当前 profile 没装子代理能力，只能用「手工兜底」。

**work_assign 报「没有 issue」或被 404**：多半是把 Home Repo 的总 issue 号当成子仓库的了。
报错里会指出这个号属于 Home Repo 并给出 `work_issue` 的调用形状，按提示先建仓库 issue。

**work_verify 没有核验本批某个 worktree**：`check` 只核验显式传入的预期 worktree；把本波全部 worktree 放进 `worktrees` 数组。其他会话的工作树不需要也不应传入。

**work_verify 报「基线未包含相关仓库主检出」**：`snapshot` 的 `repos` 漏了该仓库。未派单时重新做快照；已派单后保留证据并人工复核，不能用事后快照证明先前改动。

## 工作树管理（0.5.2）

新建使用 `work_assign({repo, issue, slug})` 或 `work_assign({repo, task, slug})`。路径为 `worktrees/<repo>-<slug>/`。仓库名保留大小写，短名由 Agent 选取，匹配 `^[a-z0-9]+(-[a-z0-9]+)*$`，工单号可选。名称冲突由 Agent 换名。同一工单拆分独立任务时指定不同 branch。

续接时传 `worktree` 绝对路径及原仓库和工单或原内联任务。跨会话、多候选时核对回执后显式指定。`shareWorktree: true` 只共享派单者所在的关联工作树，不能与 `worktree` 同传。执行占用或状态不明时先核实执行者，禁止直接删锁。核验、联编和清理使用回执中的绝对路径。跨会话重新 snapshot，原始起点不变。

可选 Hook 由 Home Repo 维护者在 `scripts/worktree-hooks.json` 按仓库指定，配置与上下文见插件 README。新建登记后执行 `post-create`，失败保留登记和工作树，先修复再按绝对路径续接。续接和共享不重复运行。回收走 `home-repo-cleanup-worktrees`，按配置执行 `pre-remove` 和 `post-remove`。后者失败时仅按操作 ID 重试。
