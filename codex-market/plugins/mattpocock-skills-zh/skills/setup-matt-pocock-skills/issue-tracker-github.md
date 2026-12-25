# Issue 跟踪器：GitHub

当前仓库的 issue 和规格保存在 GitHub Issues 中。所有操作使用 `gh` CLI。

## 约定

- **创建 issue**：`gh issue create --title "..." --body "..."`。多行正文使用 heredoc。
- **读取 issue**：`gh issue view <number> --json number,title,body,labels,comments`。
- **列出 issue**：`gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`，按需使用 `--label` 和 `--state` 过滤。
- **把 issue 设为父项的子 issue**：`gh issue create --parent <parent> ...`，或创建后运行 `gh issue edit <parent> --add-sub-issue <child>`（`gh` 2.94+）。较旧的 `gh` 使用 `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`；这里需要 database id，见下方“阻塞”。不支持 sub-issues 时，在子项正文顶部写 `Part of #<parent>`。
- **阻塞**：使用 GitHub **原生 issue 依赖**，这是规范且 UI 可见的表示。通过 `gh issue create --blocked-by <n>,<n> ...` 或 `gh issue edit <child> --add-blocked-by <blocker>` 添加依赖（`gh` 2.94+）。较旧版本使用 `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`；`<blocker-db-id>` 是阻塞项的数字 **database id**（`gh api repos/<owner>/<repo>/issues/<n> --jq .id`），不是 `#number` 或 `node_id`。依赖功能不可用时，在子 issue 正文顶部写 `Blocked by: #<n>, #<n>`。所有阻塞项关闭后工单解除阻塞。
- **统计开放阻塞项**：`gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by` 只计开放阻塞项，0 表示可以开始。`gh issue view <n> --json blockedBy` 也会列出已关闭的阻塞项，须用 `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'` 过滤。
- **评论 issue**：`gh issue comment <number> --body "..."`。
- **添加/移除标签**：`gh issue edit <number> --add-label "..."` / `--remove-label "..."`。
- **关闭**：先运行 `gh issue comment <number> --body "..."` 发布说明，再运行 `gh issue close <number>`。对于已关闭的 issue，`gh issue close --comment` 会丢弃评论，却仍以退出码 0 结束。

从 `git remote -v` 推断仓库；在 clone 内运行时 `gh` 会自动完成。

只在用户自己的仓库创建 issue，除非用户拥有 `mattpocock/skills`，否则不要提交到该上游仓库。fork 中 `gh` 可能默认指向上游父仓库，因此每个会话第一次执行 `gh issue create` 前，用 `gh repo view --json nameWithOwner` 检查目标；若不是用户的仓库，先与用户确认。

## 把 Pull Request 作为分类入口

**把 PR 作为请求入口：no。** _（如果当前仓库把外部 PR 视为功能请求，改为 `yes`；`$triage` 会读取此标志。）_

设为 `yes` 时，PR 使用与 issue 相同的标签和状态，并改用对应的 `gh pr` 命令：

- **读取 PR**：先运行 `gh pr view <number>`，再运行 `gh pr view <number> --comments`（不在 TTY 中时，`--comments` 只显示评论，不显示正文），最后用 `gh pr diff <number>` 获取 diff。
- **列出待分类外部 PR**：`gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`。
- **评论/标签/关闭**：`gh pr comment`、`gh pr edit --add-label`/`--remove-label`、`gh pr close`。

GitHub 的 issue 与 PR 共用编号空间，因此单独的 `#42` 可能是任一类型。先运行 `gh pr view 42`，失败后再运行 `gh issue view 42`。

## Skill 要求“发布到 issue 跟踪器”时

创建 GitHub issue。

## Skill 要求“获取相关工单”时

按上方“读取 issue”约定读取。

## 寻路操作

供 `$wayfinder` 使用。**地图**是一个 issue，**子 issue**作为工单。

- **地图**：带 `wayfinder:map` 标签的单个 issue，正文保存 Notes / Decisions-so-far / Fog。使用 `gh issue create --label wayfinder:map`。
- **子工单**：作为 GitHub sub-issue 连接到地图的 issue（见“把 issue 设为父项的子 issue”）。未启用 sub-issues 时，把子项加入地图正文的任务列表，并在子 issue 正文顶部写 `Part of #<map>`。标签使用 `wayfinder:<type>`（`research`/`prototype`/`grilling`/`task`）。认领后把工单分配给主导开发者。
- **阻塞**：参见“约定”中的“阻塞”。
- **前沿查询**。按地图顺序列出开放、无人负责且没有开放阻塞项的 sub-issue，取第一个。运行 `gh api --paginate repos/{owner}/{repo}/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`。如果没有 sub-issues，从地图任务列表读取子项，排除已有负责人或 `Blocked by` 中仍有开放 issue 的子项。
- **认领**：`gh issue edit <n> --add-assignee @me`，这是会话第一次写操作。
- **解决**：运行 `gh issue comment <n> --body "<answer>"`，再运行 `gh issue close <n>`，最后把上下文指针（摘要 + 链接）添加到地图的 `## Decisions so far` 标题下。
