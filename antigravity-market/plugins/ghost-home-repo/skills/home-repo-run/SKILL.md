---
name: home-repo-run
description: 日常入口：一句话跑一批 issue。先体检，同仓库独立任务默认并行，按依赖和资源分波，使用 work_assign 派单、work_verify 整波核验。用户只说「把这批做完」就能用。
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

# 跑一批 Home Repo 任务

用户不会写波次表，也不会手写派单 prompt。这个 skill 负责把「做这批」翻译成一套固定动作，
**不要要求用户补格式**——能从仓库和 issue 里读出来的，自己读。

## 什么时候用

- 「把这批 issue 做完」/「跑一下这几个」/「帮我把 A#12、B#7 做掉」
- 用户给了一串号，或只说「我拆好了十几个 issue」

先 `skill({ name: "home-repo-coordinate" })` 读一遍协议细节；本 skill 只规定顺序。

## 第 0 步：收集清单

用户给了号就用号的；没给就自己列：

```bash
for repo in <候选子仓库>; do gh issue list -R <owner>/<repo> --state open --limit 50 \
  --json number,title,body --jq '.[] | "\(.number)\t\(.title)"'; done
```

候选子仓库 = Home Repo 根下含 `.git` 的目录。只挑和这次需求相关的，别把整个 backlog 拉进来。

如果本轮开发已有 Timeline，核对树覆盖本批工单和其他必要工作后沿用：保留已有任务 ID、进度和人工调整。用户审阅后要求继续，或此前已授权直接执行时，可解除「待审阅」暂停；用户单独暂停的任务只在用户要求继续时恢复。阻塞任务先核对解除条件，再决定是否派单。

## 第 1 步：issue 体检（有错先停）

```bash
node <skill目录>/../home-repo-issue-audit/scripts/audit-issues.mjs --root <home> --plan <清单文件>
```

- 退出码 0 且全是 OK/WARN：继续
- `MISPLACED`（建在 Home Repo 里）：用 `work_issue` 搬到子仓库，再把旧号关掉，见 home-repo-issue-audit
- `MISSING`：号不存在，问用户；不要自己猜

**体检没过不要派单**，否则 work_assign 会在抓正文时失败。

## 第 2 步：分波

除用户指定顺序和已确认的前置条件外，独立任务默认并行，同仓库也可以同波。按 `home-repo-coordinate` 的并行条件核对工单、时间线、写入范围和共享资源。

1. 先选出前置已满足的任务。把必要的联测、只读审查也列入时间线，标明各自等待的产物。
2. 同波最多派 3 个第二层任务。整棵树共享 8 个槽位，按可用容量给第三层留余量。容量不足的任务留到下一波。
3. 对必须等待的任务写清冲突对象和解除条件。先查工单和现有代码，仍无法确认时只暂缓相关任务。

例如，A#12 改导出、A#13 改搜索，写入和测试资源独立，两者同波。B#7 需要 A#12 的新接口，等接口可用且本波核验通过后启动。A#13 与 B#7 之间没有业务依赖。

## 执行纪律（用户提到 spec-delivery / 持续跑 / 带约束时）

`spec-delivery` 是 Matt 那套执行模式，它自己要求**根会话 + 团队任务板 + 共享 checkout**；
本框架顶层直调 `subagent` 会被 guard 拒绝，两者不能平铺叠加。但它的三件内核可以直接搬过来：

### 1. 同波派单

取得基线后连续发出本波的 `work_assign`。记录每次返回的代理名、工作树绝对路径与分支，不等前一个任务完工再派下一个。回执异常时先核实代理是否已启动，避免重复派单。

### 2. 持续执行

用户说「跑到底 / 不用每波问我」时：使用当前宿主的 Timeline 跟踪本批任务；已有审阅过的树就更新原树。宿主没有 Timeline 时用其可用的待办工具。一波结束→核验→自动派下一波，直到清单清空。用户要求暂停或计划仍待审阅时按第 0 步处理；以下阻塞也需要停下来找人：

- 体检有 ERROR（MISPLACED / MISSING）
- `work_verify` 出 `CROSS`、ERROR，或扫描取消、超时、未确认回收
- 子代理报告需要跨仓库决策
- 同一任务两轮返工仍未通过

其余情况不打断用户，但每波结束要留一行进度（第几波/还差几个）。

### 3. 约束提示词（派单时附纪律）

`work_assign` 已内置基础「行为约定」（开工定范围、遇阻即停与异常驱动上报、现场卫生、不限步数）。`instructions` 参数作为「执行纪律」整段插进派单 prompt，**只写本单额外纪律（如 TDD、允许/禁止修改文件范围），不要重复 issue 正文**（正文由工具从 issue 原文内联）。标准模板：

```
work_assign({ repo, issue, slug, instructions: [
  '按 TDD：先写失败测试，再实现，最后重构。',
  '只写自己的 worktree；主 checkout 与其他仓库只读。',
  '不要自行 git add/commit/切分支/合并——由 lead 统一操作。',
  '回报前，用 simplify-design 对照派单基准、已确认的工单和本次 diff，完成简化和定向验证。',
  '完工回报四件事：workdir、改动文件清单、验收命令与真实退出码、未决问题。',
  '拿不准的需求先问 lead，不要扩大范围。',
].join('\n') })
```

普通开发工单使用上述简化指引。若执行者无法加载 `simplify-design`，从本技能的安装目录读取 [随包简化正文](../home-repo-spec-delivery/references/simplify-design.md)，随派单传给执行者。

仓库内部有完整 spec、要第二层再带一个小队做完时：把 spec 原文贴进 issue 正文（工具会原样内联），
派单时 `instructions` 写「按 home-repo-spec-delivery 执行」。第二层通过该入口运行
`spec-delivery` 的 Home Repo 派单分支，在自己的 worktree 中使用 `work_assign` 组织交付。

### 可选：审查波

用户要「实现与审查分开」时，给独立审查者提供明确基准、固定候选提交或只读差异文件、规格与验收证据。同仓库的独立候选可并行审查，按 Standards 和 Spec 两轴报告 P0/P1/P2。实现者不审自己。用已有审查工单或内联 `task` 派单，禁止把新建工作树的默认 HEAD 当作候选。

## 第 3 步：每波执行

涉及 GCM 的任务，在派单纪律中明确本次管理目录。执行者使用 `skill({ name: "gcm-wrap-up" })` 先检查并复用环境，再按项目流程补建缺失资源。独立工作树的绝对路径以派单回执为准，另行核实 GCM 归属。

开发工单通过 `instructions` 带上对应的简化指引。普通工单若未给出基准，由执行者在改动前记录工作树的 `HEAD`。

沿用 Timeline 时，派单 `instructions` 写入 `Timeline: tree=<id>; tasks=<ids>`、本次范围和完成标准。派单前核对节点状态、前置条件、并行安全与并发限制；工单之间及无独立工单的联测、审查等工作均在同一棵树里追踪。每波核验后，把已验证的结果、证据及阻塞原因更新回对应节点，重新判断后续任务能否启动。
无独立工单的必要工作由负责人执行或按既有交付流程组织；根据各自前置条件安排并验收，不随关联工单完成自动标为完成。

以上面的 A#12 和 A#13 为例。以下为工具调用示意，`exportRules`、`searchRules` 分别带入对应的任务节点、写入范围和验收条件。

```js
const { ok, baseline } = await work_verify({ mode: "snapshot", repos: ["A"] })
if (!ok || !baseline) throw new Error("缺少本波基线，停止派单")
const a = await work_assign({ repo: "A", issue: 12, slug: "export", name: "impl-export", instructions: exportRules })
const b = await work_assign({ repo: "A", issue: 13, slug: "search", name: "impl-search", instructions: searchRules })
```

`await work_assign` 只等派单回执。每次核对 `ok`、路径和分支，失败时保留已启动任务和已建树的记录，先核实现场。派完等完成通知（`delivery: parent`），不要高频轮询；运行中想看进度或是否停滞，优先调只读 `work_status`（不打扰子代理）。**哪个任务先回报，就先用原 `baseline` 只传该 worktree 调 `work_verify` 核验并推进审查/后续，不必等最慢项**；全部回报后再用原 `baseline` 传齐本波全部 worktree 做一次总核对。

```js
await work_verify({ mode: "check", baseline, worktrees: [a.worktree, b.worktree] })
```

`check` 只核验本波列出的预期 worktree 及其所属仓库的主检出，其他会话的工作树和分支不在范围。数组仍须列全本波自己的全部 worktree，漏掉的不会被核验。

## 第 4 步：裁决

本波核验通过后，按最新前置条件继续第 3 步，直到没有下一波。用户指定确认点时按要求等待。已获合并授权时，同一目标分支逐个合并，每次按更新后的基线复验后续候选。

| 结果 | 动作 |
|---|---|
| 全 EXPECT，用户没要求你合并 | 记录改动和验证结果，保留分支，继续不依赖合并的工作 |
| 未核验或异常退出 | 暂停关联任务、合并和清理。先确认旧进程已回收，再用原基线复核，避免重复启动。 |
| 有 CROSS | **停**。列出越界路径与 diff，不合并、不回退，等用户 |
| 实现不对 | `send_message` 给同一个子代理，附审查意见；不要新开 |
| 子代理报 `blocked` / `need-decision` 或 `work_status` 示 `stalled` | 先看 `work_status` 与 diff，再决定补充前提、`send_message` 纠偏、拆分或接管；若宿主启用了 `interrupt_agent`，确认卡死后再打断 |
| 需求不对 | 改 issue 正文，重新 `work_assign` |

## 第 5 步：全部波次完成后收尾

- 调用 `skill({ name: "home-repo-wrap-up" })`，从当前会话派单回执和交付记录生成该技能规定的 JSON 清单，逐项列出工作树、分支、交付 SHA、实际目标和对应 PR，禁止用工单号推断归属。带入本会话清单、GCM 管理目录的归属证据和各任务的测试证据。下方五道闸门复用本次调用生成的同一份报告。下方命令由收尾 Skill 执行一次，批次入口直接读取报告。

- **先跑收尾检查**，别凭记忆说「做完了」：

  ```bash
  node <skill目录>/../home-repo-wrap-up/scripts/wrap-up.mjs --root <home> --plan <会话清单> --fetch --json > <报告路径>
  ```

  五道闸门（需求完成 / PR 合并 / 未提交 / issue 关闭 / 会话归档）有 FAIL 就先把 FAIL 处理掉，
  再汇报。WARN、缺证据、残留作业均阻止归档与清理。细节与修法见 [home-repo-wrap-up](../home-repo-wrap-up/SKILL.md)。
- 更新 Home Repo 总 issue 的 task list（勾掉完成的）
- 汇报固定四段：本波做了哪些 issue、每个的 worktree 与分支、核验结论、收尾检查结果

## 不要做

- 不要替子代理改代码（子代理跑偏就 send_message 让它自己回退）
- 不要手写派单 prompt（work_assign 会生成，手写会丢 cwd/分支/issue 原文）
- 不要一次派满 8 个（第三层没槽位会报 ACTIVATION_LIMIT_REACHED）
- 不要在体检有 ERROR 时硬派
