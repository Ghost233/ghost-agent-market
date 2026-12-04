---
name: home-repo-wrap-up
description: 收尾检查：只核对本批任务是否真的做完——开发需求是否完成、PR 是否都合并、本地是否还有未提交、issue 是否该关、当前会话是否可以归档。带脚本做机械检查并给出每一项的修法。
---

# Home Repo 收尾检查

一个任务「写完了」和「交付完了」是两件事。这个 skill 负责在你说「做完了」之前，
把五件事逐条查一遍，**不要靠记忆或子代理的口头结论**。

## 只查本批任务

这一点是设计前提，不是省事：

- Home Repo 底下常年躺着几十个**别的**任务的 worktree 和分支。把它们算进本次结论，
  既慢又全是噪音，还会把「上次没清干净」记成「这次没做完」。
- 所以脚本**必须**拿到清单（`--plan` 或 `--issues`），只查清单里点到的 issue、
  对应的分支、对应的 worktree。
- 真的漏了什么，之后再单独手工处理。收尾检查不负责全库体检。

## 什么时候用

- 一批 issue 派完、子代理都回来了，准备汇报/合并/归档
- 用户问「做完了吗」「还差什么」「能归档了吗」
- 会话要结束、worktree 要清理之前

## 五道闸门

| # | 闸门 | 什么算通过 |
|---|---|---|
| 1 | 开发需求完成 | 每个任务有实际提交或改动；空跑（0 提交 0 改动）点名；有分支但没产物就是没做 |
| 2 | PR 都合并 | 分支已并入仓库基线分支（origin/test > main > master），或对应 PR 已 MERGED |
| 3 | 本地无未提交 | 本批任务的 worktree + 涉及仓库的主检出都干净 |
| 4 | issue 可关闭 | 代码已合并且无未提交的 issue 仍 OPEN，就是漏关 |
| 5 | 会话可归档 | 已推送 origin + 已合并 + 无未提交；三条同时成立才算可归档 |

任何一项 FAIL 都不能说「做完了」。

## 怎么跑

```bash
# 清单文件（每行 repo#12，# 开头是注释）
node <skill目录>/scripts/wrap-up.mjs --root <home> --plan <清单文件> --fetch

# 直接给号
node <skill目录>/scripts/wrap-up.mjs --root <home> --issues "Conso-Wallet-Trade#124,Conso-Wallet-Trade#125"

# 机器可读
node <skill目录>/scripts/wrap-up.mjs --root <home> --issues "..." --json
```

不给清单会直接报错退出——这是有意的，避免变成全库扫描。

退出码：0 = 无 FAIL（可能含 WARN）；1 = 有阻塞项；2 = 参数/环境错误。

进入清理前，用同一参数和 `--json` 保存本次报告，再运行 [闸门检查器](../home-repo-cleanup-worktrees/scripts/check-gates.mjs) 的 `node <脚本路径> <报告路径>`。该脚本要求五道闸门均为 OK；原检查退出码 0 也可能含 WARN。报告过期、WARN、FAIL 或未知时，先处理对应问题并重新检查。

## GitHub 账号

脚本读仓库根或 Home Repo 根的 `.ghswitch`，用那个账号的 token 查 issue/PR。

**这是 Conso 系仓库的必需项**：宿主 gh 默认登录 Ghost233，查 `Conso-xFinite/*` 会报
`Could not resolve to a Repository`。在 Home Repo 根写一行账号名就够了，脚本对所有子仓库生效。

注意这只覆盖**本 skill 的脚本**。`work_assign` 抓 issue 走的是插件自己的 `ghIssue()`，
它读宿主进程环境、不读 `.ghswitch`，所以派单前要么在 DSH 启动环境里导出 `GH_TOKEN`，
要么直接用 `task` 模式内联任务文本。

## 结果怎么用

拿到报告后按严重度处理，**先修 FAIL 再汇报**：

| 报告里出现 | 怎么修 |
|---|---|
| worktree/主检出不干净 | `git status` 看清楚，该提交的提交；确认是垃圾的删掉 |
| 分支未推送 | `git push -u origin <branch>`（账号不对就先 `gh auth switch`） |
| 无 PR 且提交不在基线 | `gh pr create --base test`，正文写清验收证据 |
| PR 仍 OPEN/DRAFT | 审查通过后合并；Draft 先转正 |
| issue 仍 OPEN 但代码已合并 | 关掉它，并在评论里写合并提交或 PR 号 |
| 空跑（0 提交 0 改动） | 这个任务没做，重新派或退回 |
| 找不到对应分支 | 要么任务没开工，要么 worktree 已清理但 issue 没关；查清楚再下结论 |

## 检查通过后的清理

确认报告与文档等产物已归档、总 issue 的 task list 已更新。五道闸门均为 OK 后，通过当前宿主支持的方式调用 `home-repo-cleanup-worktrees`，传入同一份新报告、本批清单以及本会话的 worktree 和分支归属证据。清理技能逐项复核后执行并汇报。用户明确要求仅检查时，保留结果，不触发清理。

## 不要做

- 不要只看 `work_verify` 就下结论——它只判「改动有没有越界」，判不出「该推的没推」
- 不要用子代理的「已完成」当证据，产物、提交、PR 状态都要自己核
- 不要在有 FAIL 时汇报「全部完成」
- 不要为了「查得全」去扫全库——本批任务之外的东西不归这次结论管
