---
name: gcm-wrap-up
description: 本机 GCM 管理目录的开工检查、任务结束收尾或 worktree 移除前检查。逐目录通过 MCP 核对复用、授权、候选与执行结果，并分别报告业务测试和资源收尾。
---

# GCM 工作区收尾

面向用户的说明和回复使用中文。以任务明确使用的本机 GCM 管理目录为范围，DSH、Codex、Claude Code 都使用同一 GCM MCP 契约。

## 1. 核实目录与能力

- 从本次的登记、工作树和联测记录取得实际管理目录。确认规范绝对路径、目录身份和归属，逐目录串行处理。父目录、同仓相邻工作树及联测依赖的目录各有自己的归属，不从当前目录、仓库名或路径前缀推断授权。
- 用 `gcm_help({"tool":"…"})` 检查实际 schema，再由 `gcm_call({"tool":"…","arguments":{…}})` 调用。预览要求 `project_cleanup_plan` 支持 `path` 和 `mode: "workspace"`。准备操作前核对对应的计划、执行及读回能力。释放必须有 `project_cleanup_records`。预授权要求计划和执行都声明 `preauthorized`。旧服务端或能力缺失、断连、身份无法核实均标明「未检查」及原因。禁止用 Docker CLI、`project_reclaim`、省略 `mode` 或旧执行入口回退。
- 开工先预览和检查已登记环境、依赖及最近一次测试，通过 GCM 复用可用环境，仅在已有项目工作流允许时补建、登记缺失资源。继续工作、排查失败、暂停工作、等待人工验收、仅检查或暂时保留时，仅作只读预览，不准备审批或提交通用清理。既有 A 级历史回收和最新测试轮次保护沿用原规则。

## 2. 检查并保留业务证据

对每个目录调用 `project_cleanup_plan`，传 `{"path":"/absolute/worktree","mode":"workspace"}`，省略 `prepareApproval`。确认回传同一规范 `path`、`mode` 和 `directoryStatus: "available"`，预览须不可执行。沿用 GCM 返回的 `candidates`、`retained`、`confirmationRequired`、`unassociated`、`unavailable`。逐项保留原生身份、动作、保护或未知原因、引用和影响，不自行重分组或扩大清单。身份异常的目录保留，部分证据缺失照实列出。

在改变环境或移除工作树前，核对实际测试轮次、退出结果和必要日志或产物。证据若只在待释放环境或待移除工作树中，先按项目流程收集至已确认的持久位置并验证可读。无法保全时保留相关环境及工作树。阶段回复、目标 Fork 或用户暂时保留不触发实际收尾。

## 3. 预授权释放与手动处置

### 预授权释放

只有独立任务明确结束且本次独占的已登记管理目录可进入自动释放。用 `project_cleanup_plan` 传 `{"path":"/absolute/worktree","mode":"workspace","prepareApproval":true,"preauthorized":true}`。只在回传同一规范路径及 workspace 模式、`workspaceReleasePreauthorized: true`、`preauthorized: true`、`executable: true`、`requiresApproval: false` 且有有效 `planId` 时使用该计划。否则报告 GCM 原因；禁止自动切换普通审批、旧范围或深度清理。

独占、可重建、任务及所有使用者已结束、停止接收和零在途由 GCM 按登记和原生身份复核。服务的排空探针由 GCM 读取，不发送排空命令或用任务声明代替运行时证据。共享、仍在用、长期保留、暂停保护、联测绑定、卷或证据不足均按计划保留。

提交 `project_cleanup_execute`，传 `{"path":"/absolute/worktree","planId":"<planId>","approved":["<candidate-id>"],"preauthorized":true}`。只用该计划选中的候选 ID，非空、无重复。全选限定同计划返回的合格候选，取消项从数组移除，全取消省略执行调用。沿用宿主审批限制，禁止携带 `confirmedVolume`。

### 人工释放、暂停或暂时保留

用户主动要求手动处置，或任务明确结束但未获预授权时，展示当前目录、逐项候选、引用、动作影响和保留原因，由用户选择释放、暂停或暂时保留。

- 普通释放计划传 `{"path":"/absolute/worktree","mode":"workspace","prepareApproval":true}`。暂停时先确认 schema 支持 `workspaceAction`，在同样的计划输入中加入 `"workspaceAction":"pause"`。仅在用户明确要求恢复时使用 `"resume"`。这三种计划均省略 `preauthorized`。
- 确认计划回传匹配的 `path`、`mode` 及所请求的 `workspaceAction`（暂停或恢复），且 `requiresApproval: true`、`executable: true`，并签发 `planId`。展示该计划的项目、动作和影响，按目录取得一次明确的子集确认。执行只传原 `path`、一次性 `planId` 和无重复的非空 `approved` 候选 ID。过期、身份或依赖变化先复查差异再确认受影响的子集。逐卷深度清理沿用独立流程。

暂时保留时继续使用只读预览，本次不再追问。GCM MCP 不登记、不写入运行时资源、不准备审批或提交执行。已处理的可靠结果可按第 5 节登记本地回执。

## 4. 执行后按原计划读回

- 释放后用 `project_cleanup_records` 传原 `path` 与 `planId`，按 `hasMore` 和 `nextOffset` 读完分页。预授权尝试核对 `source: "preauthorized"`。提交失败或响应丢失也先按原计划读回，不重放。
- `deleted`、`alreadyAbsent` 需要核实原生对象不存在才计为已释放。`skipped` 记录保护、漂移或依赖理由。`submitted`、`pending` 及执行 `pending` 等仍待回读。`observation: "absent"` 且需要结清时，若能力可用，用 `project_cleanup_recheck` 传原 `path` 和 `planId`，查 `reconciliation: "settled"`。有失败项只复查原失败子集，成功项和新出现项不重放。
- 暂停或恢复看执行响应的 `workspaceAction`、`changed`、`skipped`、`failed`。Docker 用 `container_inspect` 传原生完整 ID，核对 `container.configuration.docker.Id` 和 `container.status`，只报告必要状态，不展示配置或环境变量。Kubernetes 用 `kubernetes_resource_list` 传原 `targetId`、`namespace`、`namespaceUid` 并分页，按 target、namespace 及原生身份核对工作负载和关联 Pod。副本原值、期望值、实际数及 Ready 分别据 `changed` 的 `originalReplicas`、`desiredReplicas`、`replicas`、`readyReplicas` 报告，缺失时记未知。暂停快照只在本次 GCM 进程保留，空回收记录或执行响应丢失不能证明暂停成功。
- 读回失败、未知或未检查的部分列出原因和待核对对象。在确认业务证据已保存且工作树可安全移除前保留工作树。出现资源保留或未能核查时，把是否可移除工作树交回原工作树清理入口按实际依赖判断。

## 5. 交付与本地回执

分别给出「业务测试」和「资源收尾」。业务测试列轮次、成功或失败或未运行、退出结果和可复查产物。资源收尾逐目录列 `planId`（若有）、确认已释放或暂停、合理保留及原因、待核对、失败和未检查项。两个结果各自依据实际证据。

在提供 `gcm_wrap_up_receipt` 的 DSH 中，可靠处置后可用当前会话的规范 `path` 查询当前可核实状态。用户明确暂时保留时，须核对返回清单与用户已查看的清单一致。释放或暂停完成时，先读回全部选中项并核对新状态无意外变化。只有状态为 `checked` 且证据完整时，将工具返回的同一 `fingerprint` 连同 `path` 交回登记；工具会重查以防状态漂移。仅 `acknowledged` 表明本地已登记，可压制同一状态的重复提醒。没有该工具、证据不完整或校验失败时，直接交付结论，无需 Goal 或自行生成回执。
