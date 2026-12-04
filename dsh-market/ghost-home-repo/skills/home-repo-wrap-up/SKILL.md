---
name: home-repo-wrap-up
description: 收尾检查：按五道闸门核对一批任务是否真的做完——开发需求是否完成、PR 是否都合并、本地是否还有未提交、issue 是否该关、当前会话是否可以归档。带脚本做机械检查并给出每一项的修法。
---

# Home Repo 收尾检查

一个任务「写完了」和「交付完了」是两件事。这个 skill 负责在你说「做完了」之前，
把五件事逐条查一遍，**不要靠记忆或子代理的口头结论**。

## 什么时候用

- 一批 issue 派完、子代理都回来了，准备汇报/合并/归档
- 用户问「做完了吗」「还差什么」「能归档了吗」
- 会话要结束、worktree 要清理之前

## 五道闸门

| # | 闸门 | 什么算通过 |
|---|---|---|
| 1 | 开发需求完成 | 每个任务都有实际提交或改动；空跑（0 提交 0 改动）要点名 |
| 2 | PR 都合并 | 分支的提交已并入仓库基线分支（origin/test > main > master），或对应 PR 已 MERGED |
| 3 | 本地无未提交 | 所有 worktree 与主 checkout 的 `git status --porcelain` 为空 |
| 4 | issue 可关闭 | 代码已合并且无未提交的 issue 仍 OPEN，就是漏关 |
| 5 | 会话可归档 | 分支已推送 origin + 已合并 + 无未提交；三条同时成立才算可归档 |

任何一项 FAIL 都不能说「做完了」。

## 怎么跑

```bash
# 有清单（每行 repo#12）
node <skill目录>/scripts/wrap-up.mjs --root <home> --plan <清单文件> --fetch

# 没清单：按各仓库的 worktree 分支反推 issue 号
node <skill目录>/scripts/wrap-up.mjs --root <home> --fetch

# 机器可读
node <skill目录>/scripts/wrap-up.mjs --root <home> --plan <清单> --json
```

退出码：0 = 五道闸门全绿可归档；1 = 有阻塞项；2 = 参数/环境错误。

脚本会自己处理 GitHub 账号：仓库根或 Home Repo 根的 `.ghswitch` 写了账号名，就用那个账号的 token 查
issue/PR。**这是 Conso 系仓库的必需项**——宿主 gh 默认登录 Ghost233，看不到 Conso-xFinite 的仓库。

## 结果怎么用

拿到报告后按严重度处理，**先修 FAIL 再汇报**：

| 报告里出现 | 怎么修 |
|---|---|
| 主检出/worktree 有未提交 | `git status` 看清楚，该提交的提交；确认是垃圾的删掉 |
| 分支未推送 | `git push -u origin <branch>`（账号不对就先 `gh auth switch`） |
| 无 PR 且提交不在基线 | `gh pr create --base test`，正文写清验收证据 |
| PR 仍 OPEN/DRAFT | 审查通过后合并；Draft 先转正 |
| issue 仍 OPEN 但代码已合并 | 关掉它，并在评论里写合并提交或 PR 号 |
| 空跑（0 提交 0 改动） | 这个任务没做，重新派或退回 |
| 分支未合并但已推送 | 开 PR 走合并，不要直接说「做完了」 |

## 归档前最后三件事

1. `worktrees/` 下该删的 worktree 删掉（`git worktree remove`），分支确认已合并再 `-d`
2. 报告/文档类产物确认已入库，别只留在被 gitignore 的目录里
3. 总 issue 的 task list 勾完

## 不要做

- 不要只看 `work_verify` 就下结论——它只判「改动有没有越界」，判不出「该推的没推」
- 不要用子代理的「已完成」当证据，产物、提交、PR 状态都要自己核
- 不要在有 FAIL 时汇报「全部完成」
