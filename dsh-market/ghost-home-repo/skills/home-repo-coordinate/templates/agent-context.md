# <repo>#<issue> — <issue 标题>

- repo: <repo>
- issue: <issue>
- branch: <branch>
- worktree: <worktree 绝对路径>
- main checkout（禁止写入）: <主 checkout 绝对路径>
- created: <创建时间>

## issue 正文

<gh issue view 的原文>

---

这个文件由 `scripts/new-worktree.sh` 生成，写在 `worktrees/_ctx/` 下，**不在 worktree 里**。

用途：给人看的任务卡，以及在 prompt 压缩后重建上下文。
子代理不需要读它——同样的内容已经内联在派单 prompt 里了。
