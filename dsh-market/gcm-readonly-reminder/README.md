# GCM 工作目录收尾检查

目标明确完成后，插件读取会话记录中的本地工作目录，通过 Ghost Container Manager 的 W4 只读契约查询策略与预览。目标暂停、阻塞、清除、Fork 或目录不明确时，不会开始读取。长期保留的目录不会出现释放提醒。

在 DSH 的「插件」中安装本目录，保留现有的 GCM MCP 连接。默认 MCP 名称是 `ghost-container-manager`。独立测试可以用同名连接切到自己的 MCP 端点。若配置使用其他连接名，通过该插件的 `serverName` 覆盖，并保留 `receiptsDirectory`。DSH 使用会话录入的目录，不会把会话编号、目标内容或其他 DSH 元数据发给 GCM。

目标完成后的会话输入区会显示折叠的检查结果。展开可查看去重资源、证据缺口、保护依据和 W4 原始响应。两个视图分别保存宽度并可恢复默认值。断连或部分失败时可重查失败的步骤。命令 `/gcm-finish-review` 可读取当前宿主中的原始结果。

GCM 的预览按工作区返回，因此计划无法读取或包含不可用项时，重查以该工作区的计划为读取单元，并刷新它依赖的保留策略。成功的能力查询不会重跑。历史环境的授权与实际回收仍归 GCM；这个插件只做只读检查。

## 与 #18 共享同状态依据

`dsh-gcm-readonly-reminder/workspace-review` 的 `checkWorkspace` 返回 GCM 的规范绝对路径 `path`，以及在证据完整时计算出的 `fingerprint`。摘要包含路径、保留与预授权、目录状态和 W4 各组资源证据。按稳定身份组织资源，数组顺序和相同条目的重复不影响摘要。目录身份不明、不可用项或资源身份与保护依据缺失时，不产生摘要，不能作为静默抑制的依据。

本次保留只记录本地处置。`dsh-gcm-readonly-reminder/receipts` 的 `createReceiptStore(directory)` 提供 `has(path, fingerprint)` 和 `put(path, fingerprint)`，默认共同位置为 DSH Home 下的 `storages/gcm-finish-review`。每个目录保存一个 `{ version: 1, path, fingerprint }` 回执，记录仅代表该状态已处理。`gcm-wrap-up` 可显式用 `gcm_wrap_up_receipt` 读取当前会话目录。第一步只传规范 `path`，第二步在可靠处置后传同一 `path` 与返回的 `fingerprint`。工具重查后只写本地回执，未知或变化的状态继续提醒。该显式入口可在无 Goal 的会话使用。

## 验收入口

从仓库根运行 Station 随包 Node。开启与禁用使用独立的 headless 测试宿主，`--web` 使用独立 Web 宿主并验证浏览器启动清单和鉴权接口。夹具通过真实 Agent 目标服务驱动状态，记录 MCP 调用，退出后清理临时目录并检查 MCP 子进程。

```sh
"/Applications/Ghost DSH Station.app/Contents/Resources/node" --test tests/gcm-readonly-reminder.test.mjs
"/Applications/Ghost DSH Station.app/Contents/Resources/node" tests/gcm-readonly-host/run.mjs
"/Applications/Ghost DSH Station.app/Contents/Resources/node" tests/gcm-readonly-host/run.mjs --web
```
