# 子代理 Prompt 模板

**正常流程不要手写 prompt。** `work_assign` 会按下面的结构自动生成，其中的 issue 正文是 `gh issue view` 的原文。

只有插件不可用、必须手工派单时，才照这个结构填。

```markdown
实现 <repo> 的 issue #<n>：<issue 标题>。

你的工作目录: <worktree 绝对路径>
你的分支:     <分支名>
主 checkout（只读，禁止写入）: <主 checkout 绝对路径>

开工第一件事：
  git rev-parse --abbrev-ref HEAD
如果不是 <分支名>，停下，用 send_message 通知 lead，不要自己切分支。

issue 正文：

<gh issue view <n> --repo <owner>/<repo> --json body -q .body 的原文>

边界：
  只在这个 worktree 内写入，遵守分配的文件范围。生成物、测试库或端口与并行任务冲突时，先隔离或通知 lead。续接与跨仓联编使用负责人确认的实际路径，禁止按名称猜测配对。
  需要主 checkout 或其他仓库的信息时只读；需要改动就报告 lead。
  每次 bash 调用都带 workdir=<worktree>，文件用绝对路径（cd 不跨调用持久）。

完成后先写一行 workdir: <你实际的工作目录>，再写改动清单与验证结果。
```

## 四条不能省的规则

1. **issue 正文用原文**，不要总结。总结就是引入第三个版本。
2. **工作目录、分支、主 checkout 三个绝对路径**写死。子代理没法自己推断出主 checkout 在哪。
3. **开工先自证分支**。跑错分支的代价比多一条命令大得多。
4. **回执第一行写实际工作目录**。这是唯一能证明它真的在 worktree 里的证据。

## 不要做的

- 不要在 prompt 里复述仓库的 `AGENTS.md`——cwd 落到 worktree 后，仓库自己那份会被自动加载。
- 不要在 worktree 里写 `AGENTS.md`——那是仓库的受版本控制文件，写了就是改它。
- 不要写"请务必遵守"之类的话。能机械执行的都交给工具。
