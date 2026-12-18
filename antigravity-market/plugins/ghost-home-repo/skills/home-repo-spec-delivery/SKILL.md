---
name: home-repo-spec-delivery
description: Home Repo 第二层的规格交付入口。由 work_assign 派单，使用当前 worktree 和第三层执行权限运行 spec-delivery 的共享流程。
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

# Home Repo 第二层规格交付

1. 确认任务由 `work_assign` 派发，当前目录是工单的独立 worktree，分支和工单与派单一致。复用派单中内联的规格和工单，缺少必要决定时联系根 Lead。
2. 如果当前会话提供 `spec-delivery`，用 `skill({ name: "spec-delivery" })` 加载。使用包含「Home Repo 派单」分支且在自测环节调用 `simplify-design` 的版本。其他情况下，从本 skill 的安装目录读取 [随包 spec-delivery 正文](references/spec-delivery.md)，执行其中的 Home Repo 分支。以本入口的工具和权限完成下方分工。

## 派单与权限

- 用 `work_assign({ repo, task, shareWorktree: true, name, instructions })` 派第三层实现和只读审查。同一波最多三个，并受当前会话可用并发槽位限制。共享同一工作树时，仅并行派发写入范围互不重叠的实现任务。分配源文件、生成物、格式化范围和测试环境，冲突步骤交第二层排定顺序。给实现成员明确写入文件和验收条件；给审查成员阶段基准、候选与规格指针。核对派单回执的 worktree 和分支。
- 派实现任务时写明在回报前加载 `simplify-design`。若实现者无法调用该技能，从本入口安装目录读取 [随包简化正文](references/simplify-design.md)，将正文随实现任务传给它。
- 第二层在当前 worktree 验收、集成、暂存本任务文件和提交。第三层在授权范围内写代码，由第二层统一执行 Git 写操作。根 Lead 负责推送、PR 和合并。需要改主 checkout、其他仓库或协调冲突时通知根 Lead。
- 使用 `pwd -P` 获取实际 worktree 路径，第二、三层回报工作树、改动、验证和作业回收结果。仅根 Lead 负责每波一次快照和一次 `work_verify` 整批核验；核验只覆盖本波显式传入的预期 worktree 及其所属仓库主检出，不扫描其他会话的工作树或分支。仍有后台进程或无法确认回收时，回报任务标识和原因，暂停依赖它的工作。
- 向根 Lead 回报实际 worktree、分支和提交、逐项验收结果、命令和真实退出码、审查及修复结果、未决问题。
