---
name: home-repo-run
description: 日常入口：一句话跑一批 issue。自动做 issue 体检、按依赖分波、work_assign 派单、work_verify 核验收尾。用户只说「把这批做完」就能用。
---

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

用户没指定顺序时按这三条拍：

1. 同一仓库的任务**串行**（worktree 同名冲突、review 也串）
2. 跨仓库且互不依赖的可以并行
3. 一波最多 3 个：并发槽位 8 是整棵树共享的，第三层嵌套会再吃槽位

核对已审阅时间线中的并行关系、工单正文及工单系统中的「依赖 / blocked by / 前置」，结合共享工作区和环境限制分波。没有证据的依赖或并行安全标为待确认；整波核验是调度约束，不写成同波任务间的业务依赖。明确需要联测、审查等无独立工单的工作时，也将它们作为本轮时间线节点安排。
拿不准就把分波结果先给用户看一眼（一行一个波次），再动手。

## 执行纪律（用户提到 spec-delivery / 持续跑 / 带约束时）

`spec-delivery` 是 Matt 那套执行模式，它自己要求**根会话 + 团队任务板 + 共享 checkout**；
本框架顶层直调 `subagent` 会被 guard 拒绝，两者不能平铺叠加。但它的三件内核可以直接搬过来：

### 1. 并行

按上面的分波约束，每波最多 3 个；`work_assign` 每个任务一个 worktree，互不干扰。

### 2. 持续执行

用户说「跑到底 / 不用每波问我」时：使用当前宿主的 Timeline 跟踪本批任务；已有审阅过的树就更新原树。宿主没有 Timeline 时用其可用的待办工具。一波结束→核验→自动派下一波，直到清单清空。用户要求暂停或计划仍待审阅时按第 0 步处理；以下阻塞也需要停下来找人：

- 体检有 ERROR（MISPLACED / MISSING）
- `work_verify` 出 `CROSS`、ERROR，或扫描取消、超时、未确认回收
- 子代理报告需要跨仓库决策
- 同一任务两轮返工仍未通过

其余情况不打断用户，但每波结束要留一行进度（第几波/还差几个）。

### 3. 约束提示词（派单时附纪律）

`work_assign` 有 `instructions` 参数，会作为「执行纪律」整段插进派单 prompt。**只写纪律，
不要重复 issue 正文**（正文由工具从 issue 原文内联）。标准模板：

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

用户要「实现与审查分开」时，第一波完成后另派一个只读审查任务：同一 repo 新建 issue（或复用
已建的审查 issue），`instructions` 写「只读审查：按 code-review 的 Standards 与 Spec 两轴看 diff，
输出 P0/P1/P2，不要改代码」，`work_assign` 到独立 worktree。实现者不审自己。

## 第 3 步：每波执行

涉及 GCM 的任务，在派单纪律中明确本次管理目录。执行者使用 `skill({ name: "gcm-wrap-up" })` 先检查并复用环境，再按项目流程补建缺失资源。独立工作树的绝对路径以派单回执为准，另行核实 GCM 归属。

开发工单通过 `instructions` 带上对应的简化指引。普通工单若未给出基准，由执行者在改动前记录工作树的 `HEAD`。

沿用 Timeline 时，派单 `instructions` 写入 `Timeline: tree=<id>; tasks=<ids>`、本次范围和完成标准。派单前核对节点状态、前置条件、并行安全与并发限制；工单之间及无独立工单的联测、审查等工作均在同一棵树里追踪。每波核验后，把已验证的结果、证据及阻塞原因更新回对应节点，重新判断后续任务能否启动。
无独立工单的必要工作由负责人执行或按既有交付流程组织；根据各自前置条件安排并验收，不随关联工单完成自动标为完成。

```
const { ok, baseline } = await work_verify({ mode: "snapshot", root: "<home>", repos: [<本波所有目标子仓库目录名>] })
// 只有 ok 且取得本波 baseline 才派单，由根负责人保管该路径。
work_assign({ repo, issue, slug, instructions })   // 每个任务一次；name 用 impl-<repo>-<issue>；
                                                    // instructions 采用上一节对应的执行纪律
```

派完就等完成通知（`delivery: parent`），**不要轮询**。同波全部回报后，根负责人统一核验一次：

```
work_verify({ mode: "check", baseline, root: "<home>", worktrees: [<本波全部 worktree>] })
```

`check` 只核验本波列出的预期 worktree 及其所属仓库的主检出，其他会话的工作树和分支不在范围。数组仍须列全本波自己的全部 worktree，漏掉的不会被核验。

## 第 4 步：裁决

| 结果 | 动作 |
|---|---|
| 全 EXPECT，用户没要求你合并 | 汇报改动 + 验证结果，等用户决定是否合并 |
| 未核验或异常退出 | 暂停关联任务、合并和清理。先确认旧进程已回收，再用原基线复核，避免重复启动。 |
| 有 CROSS | **停**。列出越界路径与 diff，不合并、不回退，等用户 |
| 实现不对 | `send_message` 给同一个子代理，附审查意见；不要新开 |
| 需求不对 | 改 issue 正文，重新 `work_assign` |

## 第 5 步：收尾

- 调用 `skill({ name: "home-repo-wrap-up" })`，从当前会话派单回执和交付记录生成该技能规定的 JSON 清单，逐项列出工作树、分支、交付 SHA、实际目标和对应 PR，禁止用工单号推断归属。带入本会话清单、GCM 管理目录的归属证据和各任务的测试证据。下方五道闸门复用本次调用生成的同一份报告。下方命令由收尾 Skill 执行一次，批次入口直接读取报告。

- **先跑收尾检查**，别凭记忆说「做完了」：

  ```bash
  node <skill目录>/../home-repo-wrap-up/scripts/wrap-up.mjs --root <home> --plan <会话清单> --fetch --json > <报告路径>
  ```

  五道闸门（需求完成 / PR 合并 / 未提交 / issue 关闭 / 会话归档）有 FAIL 就先把 FAIL 处理掉，
  再汇报。WARN、缺证据、残留作业均阻止归档与清理。细节与修法见 [home-repo-wrap-up](../home-repo-wrap-up/SKILL.md)。
- 更新 Home Repo 总 issue 的 task list（勾掉完成的）
- 汇报固定四段：本波做了哪些 issue、每个的 worktree 与分支、核验结论、收尾检查结果
- 还有下一波就接着派；用户说过「派完等我确认」就停

## 不要做

- 不要替子代理改代码（子代理跑偏就 send_message 让它自己回退）
- 不要手写派单 prompt（work_assign 会生成，手写会丢 cwd/分支/issue 原文）
- 不要一次派满 8 个（第三层没槽位会报 ACTIVATION_LIMIT_REACHED）
- 不要在体检有 ERROR 时硬派
