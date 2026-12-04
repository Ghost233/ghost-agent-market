---
name: check-pr-review-cf
description: 检查 PR 审查图所用的 Cloudflare Pages API Token 和 Account ID 是否已配置。
disable-model-invocation: true
---

# 检查 PR 审查图的 Cloudflare 凭据

从本技能目录的相邻技能定位 [Pages 检查脚本](../pr-review-diagrams/templates/pages-preview.mjs)。用脚本的实际路径在当前执行环境运行 `node <脚本路径> --check`。该检查只确认审查图所用的两个变量有值，范围限于本地配置。

- 返回 `ready` 时，告诉用户 API Token 和 Account ID 都已配置。
- 返回 `missing_credentials` 时，只列出缺少的变量名，提示在 `~/.config/pr-review-diagrams/cloudflare-pages.env` 补齐。
- 收到其他错误时，报告检查失败的原因。

只回报配置状态、变量名与读取错误。配置方式见 [Pages 预览](../pr-review-diagrams/templates/PAGES.md)。
