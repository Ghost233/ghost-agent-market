# 工作树登记示例

```json
{"repo":"Telegram-iOS","worktree":"/home/example/worktrees/Telegram-iOS-ton-wallet","branch":"issue/117-ton-wallet","baseSha":"<起始提交 SHA>","issue":"117","source":"work_assign","session":"<创建会话>"}
```

由统一创建入口写入 `worktrees/_ctx/`。内联任务用 `task` 替代 `issue`，手动创建可没有会话信息。续接使用实际路径，核对 Git 主仓与分支，禁止从文件名推断任务。
