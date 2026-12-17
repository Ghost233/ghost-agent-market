# Ghost Home Repo（Antigravity）

由 `dsh-market/ghost-home-repo` 的技能源确定性生成，请勿手改；修改源后运行 `node tooling/build-antigravity-home-repo.mjs`，用 `--check` 校验。

## 安装

```sh
agy plugin install ./antigravity-market/plugins/ghost-home-repo
```

## 包含的技能

- `check-pr-review-cf`
- `development-timeline`
- `home-repo-cleanup-worktrees`
- `home-repo-coordinate`
- `home-repo-init`
- `home-repo-issue-audit`
- `home-repo-run`
- `home-repo-spec-delivery`
- `home-repo-wrap-up`
- `pr-review-diagrams`
- `review-development-timeline`

`gcm-wrap-up` 与 `spec-delivery` 由 `ghost-agent-skills` 插件提供，请一并安装。

## 与 DSH 版的差异

不含 DSH 宿主工具（`work_assign`、`work_verify`、`work_issue`）、分层模型设置页和模式提示。涉及这些工具的技能已在正文开头加入 Antigravity 适配对照表，由随包脚本与 `invoke_subagent` 替代。
