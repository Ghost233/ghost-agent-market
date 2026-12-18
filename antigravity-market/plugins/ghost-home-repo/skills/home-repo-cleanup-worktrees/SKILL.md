---
name: home-repo-cleanup-worktrees
description: Home Repo 收尾检查通过后，清理当前任务所属且已安全交付的 worktree 和分支。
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

# 清理当前任务的 worktree 和分支

面向用户的回复使用中文。复用本次 `home-repo-wrap-up` 的任务清单和结果，只处理本会话确认归属的工作。检查通过后直接清理符合条件的对象；用户要求仅检查或已暂停的对象保持原状态。

## 1. 确定本次范围

以本会话的 `work_assign` 回执、任务记录、已确认的工单和交付记录为来源，逐项确定仓库、工单、worktree 绝对路径、分支和提交。只有工单号或分支命名相似时，继续核对归属；没有充分证据的对象列为待确认，不纳入删除。一个工单被多个会话使用时，只处理已确认属于本次且不再使用的对象。

只核对和清理本节确认归属的对象；其他会话的工作树和分支不进入检查结论，也不删除。

直接调用时，先按 `home-repo-wrap-up` 对这批任务完成收尾检查，本次让它只生成报告，再由本技能继续清理。使用同一次执行的 `--json` 报告和原来的 `--root`、JSON `--plan`。纯工单清单不能用于清理。报告必须由当前会话刚执行的检查生成，任务清单和仓库根与本次任务一致；报告超过 15 分钟需重跑。核对本批后台作业、子进程、终端均已回收或明确移交。任务仍在写入或归属不明时保留工作树。

先执行 `node <本技能目录>/scripts/check-gates.mjs <报告路径> <home> <会话清单>`。检查脚本退出码 0 才进入清理；1 表示有 WARN 或 FAIL，2 表示报告不完整或无法读取。检查结果有 WARN、FAIL、未知状态或报告过期时，先处理对应问题，再重新运行收尾检查。

完成标准：每个拟清理对象有明确任务归属，五道闸门均为 OK，且报告是本批任务的新结果。

同仓库并行任务分别核实占用和归属。一棵树通过检查不代表相邻树也可回收。保留仍被联测、审查或其他任务使用的目录。

## 2. 核实 worktree 与分支

只对清单中的绝对路径用 `git -C <路径> symbolic-ref HEAD` 和 `git -C <路径> rev-parse --git-common-dir` 核对分支和仓库。没有 path 的 PR 记录仅供核验交付，不能据此删除工作树或分支。删除前重新确认绝对路径及真实路径、分支名和 HEAD；排除主检出、基线或默认分支、锁定或其他会话仍在使用的对象。结合当前代理、子代理的交付记录和可见终端状态核实是否仍在使用；子代理 inactive 不等于工作已完成。归属或使用状态无法确认时保留并说明。

对每个工作树用 `git status --porcelain=v1 --untracked-files=all --ignore-submodules=none` 核对未提交内容，并检查被忽略的文件、嵌套仓库、子模块以及任务产物是否仍需保留。报告、日志或数据若只有该工作树一份，先移交到已确认的持久位置；存在未提交、未归档、用途不明的内容时保留该工作树。检查和删除之间再次核对 HEAD、状态和使用情况。

按仓库的 `.ghswitch` 和目标分支确认身份与仓库，读取远端当前基线和相关分支。删除前核对本地基线引用与远端实时 SHA 一致，并用 `git merge-base --is-ancestor <任务提交> <已确认基线>` 验证每个分支已进入目标基线且没有新提交；同步或远端状态无法核实则保留。对 PR 使用合并记录核对归属。`git branch -d` 仍拒绝的分支保留并报告，等待明确处理。

完成标准：每个待删除对象的路径、分支、提交、工作状态与交付证据均已复核，清单内未通过的对象列出保留原因。

## 3. 清理并复核

移除工作树前，核对第 2 节所涉本批 GCM 管理目录的收尾结果。复用同一规范路径、目录身份及原计划的可核实结果。尚未检查、结果已失效或只预览且仍需处置时，在工作树仍存在时调用 `skill({ name: "gcm-wrap-up" })`。失联或部分失败后按原计划复核待核对项，已执行的处置只读回。

确认测试证据已移交并可读。资源未检查、执行失败或合理保留时，按实际依赖逐个判断工作树是否可移除。资源仍依赖该目录、用途无法核实或用户要求保留该工作树时，保留工作树并报告原因。移除前再次核对第 1、2 节，Git 报告过期时重跑 Git 检查。已不存在的目录只报告历史状态。

- 仅在以上检查与授权均通过后，从 Home Repo 根目录逐棵执行 `node <本技能目录>/scripts/check-gates.mjs <报告路径> <home> <会话清单> --remove <工作树绝对路径>`。不带 `--remove` 只做检查。脚本核对同一会话清单和占用，按项目配置运行 `pre-remove`，复核后正常移除。核对返回的 `removed` 路径和 `preRemove` 结果。移除失败时保留现场和分支，核对移交内容后重跑检查。禁止强制移除、重置或递归删除。
- 若配置了 `post-remove`，确认返回 `postRemove: "ok"`。提示待清理时工作树已经移除，保留分支，在原会话修复项目脚本后执行 `node <本技能目录>/scripts/check-gates.mjs --retry-post-remove <home> <operationId>`。核对操作 ID 与结果，不重跑 `--remove`，不自行搜索或删除临时目录。
- 工作树移除后，对仍存在且已并入确认基线的本地任务分支执行 `git branch -d -- <分支>`。worktree 已不存在但分支仍存在时，按同样的归属和合并检查处理。复核分支不存在；有其他检出占用或删除失败时保留并报告。
- 对本次任务对应的远端分支，确认它不是默认或共享分支、通过该精确分支的 `gh pr list --state open --head <分支>` 与 `--base <分支>` 两次定向查询确认无占用（仅作删除保护，不展开其他 PR 或工单，不影响交付闸门），且远端当前提交与已交付提交一致。远端已不存在则记为已清理。需要删除时使用带精确预期 SHA 的 `git push --force-with-lease=refs/heads/<分支>:<预期SHA> origin :refs/heads/<分支>`，再用远端查询复核。状态改变、权限不足或保护规则阻止删除时保留并报告。

保留无法确认或无法安全删除的对象，继续处理其他符合条件的对象。最终按仓库列出已删除、已不存在和保留项及原因；有保留项时说明未完全清理。

完成标准：本次确认归属且符合条件的 worktree 和本地、远端分支均已复核清理，剩余项有具体原因。

只按本次回执的真实绝对路径核实 Git 归属，禁止根据目录名称推断任务。执行占用未解除时保留现场。确认回收成功后，只归档本次路径与分支都匹配的登记到 `_ctx` 的归档子目录，保留交付证据。不得删除其他任务、嵌套依赖、Mirror 或共享缓存。
