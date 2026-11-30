---
name: home-repo-spec-delivery
description: 第二层执行负责人的交付模式：在自己的 worktree 里按 spec-delivery 的纪律组织交付（拆子任务、并行第三层、只读审查、修复复审、汇总回报）。由 work_assign 的 instructions 指定，替代根会话版的 spec-delivery。
---

# 第二层的 spec 交付

你是被 `work_assign` 派出来的第二层，已经在一个独立的 worktree 里，手上有一个 issue 的原文。
这个 skill 规定你**怎么把这个 issue 做完**——不是再派一个跨仓库批次。

> `spec-delivery` 那套要求根会话 + 团队任务板 + 共享 checkout，你在子会话里用不了。
> 这里保留它的纪律（拆单、并行、审查、修复、证据），换成 worktree 内的做法。

## 0. 先确认你的处境

```bash
pwd                                  # 必须在 .../worktrees/<repo>/<issue>-<slug>
git rev-parse --abbrev-ref HEAD      # 分支不对就停下，send_message 通知 lead
gh issue view <issue> -R <owner/repo> --json title,body
```

缺验收标准就向 lead 要，不要自己猜；需求含糊就停在原地问，别扩范围。

## 1. 拆子任务

把 issue 拆成**互不重叠的文件/模块**，每个子任务一个第三层：

```
work_assign({
  repo: '<repo>',
  task: '子任务正文：改哪些文件、验收命令、完成标准',
  shareWorktree: true,        // 与你共用这个 worktree
  name: 'l3-tests',           // 小写字母数字连字符，唯一
  instructions: [
    '只改 tests/ 下的文件，不要碰 src/。',
    '按 TDD：先写失败用例，再补实现所需的最小改动。',
    '完工回报：workdir、改动文件、验收命令与退出码。',
    '不要 git commit / 切分支。',
  ].join('\n'),
})
```

规则：

- **并行上限 3 个**：并发槽位 8 是整棵树共享的，你占太多会挡住其他人
- **文件归属必须写进 task/instructions**：共享 worktree 意味着没有工具级隔离，只有约定 + 你自己验收
- 每个子任务的验收命令要能独立跑（单测、lint、构建），不要依赖别的子任务先完成

## 2. 阶段推进

| 阶段 | 你要做的 |
|---|---|
| 实现 | 派 1–3 个第三层并行；你只做协调与集成，不替他们改 |
| 自测 | 收齐后自己跑一遍完整验收命令，记录真实退出码 |
| 审查 | 另派一个**只读**第三层：`task` 里写「只按 diff 审查，输出 P0/P1/P2，不要改代码」 |
| 修复 | 同类问题交给同一个实现者；两轮不过就向 lead 报阻塞 |

审查者不要是写这段代码的那个人。审查结论要具体到文件与行号，不接受「看起来没问题」。

## 3. git 由你做

第三层**不做任何 git 写操作**，因为它们共享你的 worktree。你负责：

```bash
git status --short          # 确认改动都在预期范围
git diff                    # 自己先看一遍
git add -A && git commit -m "<type>(<scope>): <说明>"
```

提交身份按仓库 AGENTS.md（如 Ghost233 / only.yesc@gmail.com）。不推送、不合并、不开 PR——那是 lead 的事。

## 3.5 收尾核界

完工前跑一次边界核验，预期目录写你自己的 worktree。路径用 `pwd -P` 取——子会话 session header 里的 cwd 是 Home Repo 根，不是 worktree：

```
work_verify({ mode: 'check', worktrees: ['/绝对路径/worktrees/<repo>/<issue>-<slug>'] })
```

同一波有多个 worktree 时一次全部传入，否则同批其他 worktree 的正常改动会被判 CROSS。
报告里出现 CROSS 就回上一节用 `git status --short` 定位；属于第三层越界的，让它自己回退。

## 4. 回报 lead

固定六项，缺一项都算没做完：

1. `workdir:` 一行，写你实际的工作目录
2. 分支名与 commit（或「未提交，等 lead 指示」）
3. 改动文件清单（按子任务分组）
4. 验收命令 + 真实退出码（原样贴，不要改写）
5. 审查结论与已修/未修项
6. 未决问题与建议的下一步

## 5. 停下来找 lead 的五种情况

- 验收标准缺失或自相矛盾
- 需要改本仓库主 checkout 或其他仓库
- 两个子任务的改动必然冲突且无法靠分工解决
- 同一问题两轮修复仍未通过
- 并发槽位不够（`ACTIVATION_LIMIT_REACHED`）

## 不要做

- 不要把 `spec-delivery` 再调一遍（它要根会话与团队任务板，你在子会话里）
- 不要新建兄弟 worktree 来「隔离」子任务（共享本 worktree 才是这个模式）
- 不要替第三层改代码；审不过就 send_message 让它自己回退
- 不要动主 checkout、不要推送、不要合并
