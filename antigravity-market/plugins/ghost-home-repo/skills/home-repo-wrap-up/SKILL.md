---
name: home-repo-wrap-up
description: 收尾本批 Home Repo 任务时，检查 Git 交付和会话归档闸门。涉及 GCM 时，按本批确认的管理目录核对测试证据和资源收尾。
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

# Home Repo 收尾检查

面向用户用中文回复。只核对当前根会话的交付记录。

## 只查本批任务

从当前会话的派单回执、确认的工单和实际交付记录生成清单。同仓库并行任务按各自的工作树、分支和提交逐项核对，保留同一工单的多条交付，区分执行工作树与集成 PR。不能按工单号、分支名相似、全仓 PR 或其他会话记录补齐。缺证据时列为待核对，保留对象，禁止用缩减清单取得清理许可。
其他会话的工作树和分支不纳入检查结论，也不作为本批是否干净的判断标准。主检出仅用于定位仓库，工作区状态不参与清理判定。

## 什么时候用

- 一批 issue 派完、子代理都回来了，准备汇报/合并/归档
- 用户问「做完了吗」「还差什么」「能归档了吗」
- 会话要结束、worktree 要清理之前

## 五道闸门

| # | 闸门 | 什么算通过 |
|---|---|---|
| 1 | 开发需求完成 | 核实交付提交，另按工单确认需求和测试证据 |
| 2 | PR 都合并 | 逐个核对指定 PR 和目标分支，无 PR 时验证提交已进入指定基线 |
| 3 | 本地无未提交 | 清单中的工作树干净 |
| 4 | issue 可关闭 | 仅查清单工单，OPEN 时核实验收条件 |
| 5 | 会话可归档 | 已推送 origin + 已合并 + 无未提交；三条同时成立才算可归档 |

任何一项 FAIL 都不能说「做完了」。

## 核对本批 GCM 目录

涉及 GCM 的任务，先从本批派单回执、GCM 登记和实际联测记录核对明确使用的规范绝对路径及目录身份。只处理有本批归属证据的管理目录，排除 Home Repo 根及本批之外的相邻工作树和联测目录。目录消失时报告历史归属，使用同路径重建的目录须独立核实。

对确认的目录逐个调用 `skill({ name: "gcm-wrap-up" })`，带入目录、任务是否明确结束及测试证据。PR 未合并或 Git 闸门未通过时仍可检查资源。任务明确结束且本批作业和使用者已停止后，按通用 Skill 保全证据并核验预授权或手动处置。仅检查、暂停工作、等待验收或暂时保留时使用只读预览。

分别报告「业务测试」和「资源收尾」。前者列轮次、结果、退出码和证据位置。后者按目录列出已核实结果、保留原因、待核对、失败或未检查项。能力缺失或断连记为未检查，部分失败只计已核实成功的项。保留原计划和读回结果供移除工作树前复核。

## 怎么跑

将本次清单保存为 JSON。`sessionId` 取当前根会话原生 Bash 的 `DSH_SESSION_ID`，禁止改写环境变量或复用其他会话的报告。示例中的值须替换为真实记录。

```json
{"sessionId":"session-示例","tasks":[{"repo":"Example","issue":12,"path":"/worktrees/task","branch":"fix/task","head":"0123456789abcdef0123456789abcdef01234567","base":"release","pr":34}]}
```

每条记录写明仓库、工单、来源分支、交付时完整 SHA 和实际目标分支。有 PR 必填编号。没有 PR 的工作树必须给绝对路径。只核对 PR 时省略 path，不据此删除工作树。执行分支没有独立 PR 时单独核实提交归属，不能套用集成 PR。

```bash
node <技能目录>/scripts/wrap-up.mjs --root <home> --plan <会话清单> --fetch --json > <报告路径>
node <清理技能目录>/scripts/check-gates.mjs <报告路径> <home> <会话清单>
```

旧版 `--issues` 和纯工单文本只查询列出的工单，缺少交付证据会产生 WARN，不能清理。收尾退出码 0 可能含 WARN，1 表示阻塞，2 表示参数或范围错误。命令失败或报告缺失时停止清理。只复用本次 15 分钟内的报告，检查器退出码 0 且本批作业已停止或移交后才进入清理。

## GitHub 账号

在 Station 原生 Bash 运行收尾脚本。Station 依据发起会话仓库的 `.ghswitch` 注入 `GH_CONFIG_DIR`，收尾脚本和工单工具都使用该账号。遇到明确的认证错误时，核对当前会话的 `.ghswitch` 与对应账号目录，再复跑失败的命令。

## 结果怎么用

逐项报告本会话的交付和阻塞。提交进入基线不证明需求已验收，尤其要核对回滚和未完成的测试。
遇到缺少证据、目标不一致、未合并或未提交时保留现场。收尾检查本身不授权提交、重置、推送、合并、关单或处置未确认的文件。

## 检查通过后的清理

确认报告与文档等产物已归档、总 issue 的 task list 已更新。五道闸门均为 OK 后，通过当前宿主支持的方式调用 `home-repo-cleanup-worktrees`，传入同一份新报告、本批清单以及本会话的 worktree 和分支归属证据。清理技能逐项复核后执行并汇报。用户明确要求仅检查时，保留结果，不触发清理。

## 不要做

- 不要只看 `work_verify` 就下结论——它只判「改动有没有越界」，判不出「该推的没推」
- 不要用子代理的「已完成」当证据，产物、提交、PR 状态都要自己核
- 不要在有 FAIL 时汇报「全部完成」
- 不要为了「查得全」去扫全库——本批任务之外的东西不归这次结论管

只按本次回执的真实绝对路径核实 Git 归属，禁止根据目录名称推断任务。执行占用未解除时保留现场。确认回收成功后，只归档本次路径与分支都匹配的登记到 `_ctx` 的归档子目录，保留交付证据。不得删除其他任务、嵌套依赖、Mirror 或共享缓存。
