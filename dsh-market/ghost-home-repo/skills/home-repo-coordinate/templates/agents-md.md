# Home Repo

跨仓库协调中心。

## 仓库地图

| 仓库 | 路径 | 说明 |
|------|------|------|
| GhostNexus | ../Ghost233Code/GhostNexus | Flutter VPN app |
| GhostSplash | ../Ghost233Code/GhostSplash | 启动画面 |
| GhostModelDeck | ../Ghost233Code/GhostModelDeck | 模型管理 |
| ... | ... | ... |

## 跨仓库 Feature 流程

1. 在本仓库讨论总设计，创建总 issue
2. 拆任务到各仓库，创建仓库 issue（引用总 issue）
3. 同仓库独立任务默认并行，使用不同工作树和分支。仅对实际前置、重叠写入或独占资源安排等待。根负责人派单前用 `work_verify({ mode: "snapshot", repos: [本波去重后的子仓库目录名] })`，保留本波 `baseline`。
4. 用 `work_assign` 建树派单，执行层只回报自己的工作树、变动和回收结果。
5. 单个任务回报后可先用原 `baseline` 只核验该 worktree 并推进审查；全部回报后，再用原 `baseline` 和本波全部预期 worktree 做一次总核对。核验只覆盖这些 worktree 及其所属仓库主检出，不扫描其他会话的工作树或分支。失败或未确认回收时暂停合并与清理。

## 子代理 Prompt 模板

见 templates/subagent-prompt.md。

## Agent Team 协作约定

### 目录结构

- 主 checkout：`<repo>/`，只用于参考，不给 agent 工作
- Worktree：`worktrees/<repo>-<slug>/`，agent 的工作区

### 子代理权限

每个子代理的 prompt 必须包含：

```
你的工作目录是 <worktree-path>。

权限：
- 读写：只允许在这个 worktree 里
- 只读：可以读其他仓库的主 checkout（使用派单提供的绝对路径），但不能改
- 禁止：不要读其他仓库的 worktree及其任务上下文

如果需要其他仓库的配合，在总 issue 里评论。
```

### 工作树续接

用派单回执的绝对路径续接。任务登记在 `worktrees/_ctx/`，由 Git 核实归属。禁止拆解目录名猜测任务或联编配对。

## 规范

跨仓库规范见 docs/standards/。

### 工作树生命周期

可选 Hook 由 Home Repo 维护者在 `scripts/worktree-hooks.json` 按仓库指定，配置与上下文见插件 README。新建登记后执行 `post-create`，失败保留登记和工作树，先修复再按绝对路径续接。续接和共享不重复运行。回收走 `home-repo-cleanup-worktrees`，按配置执行 `pre-remove`、`git worktree remove` 和 `post-remove`；`post-remove` 与 `pre-remove` 共用 `operationId`，在移除及解除登记后执行，失败时仅按 `operationId` 单独重试。
