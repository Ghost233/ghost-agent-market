---
name: home-repo-run
description: 日常入口：一句话跑一批 issue。自动做 issue 体检、按依赖分波、work_assign 派单、work_verify 核验收尾。用户只说「把这批做完」就能用。
---

# 跑一批 Home Repo 任务

用户不会写波次表，也不会手写派单 prompt。这个 skill 负责把「做这批」翻译成一套固定动作，
**不要要求用户补格式**——能从仓库和 issue 里读出来的，自己读。

## 什么时候用

- 「把这批 issue 做完」/「跑一下这几个」/「帮我把 A#12、B#7 做掉」
- 用户给了一串号，或只说「我拆好了十几个 issue」

先 `skill({ name: "home-repo-coordinate" })` 读一遍协议细节；本 skill 只规定顺序。

## 第 0 步：收集清单

用户给了号就用号的；没给就自己列：

```bash
for repo in <候选子仓库>; do gh issue list -R <owner>/<repo> --state open --limit 50 \
  --json number,title,body --jq '.[] | "\(.number)\t\(.title)"'; done
```

候选子仓库 = Home Repo 根下含 `.git` 的目录。只挑和这次需求相关的，别把整个 backlog 拉进来。

## 第 1 步：issue 体检（有错先停）

```bash
node <skill目录>/../home-repo-issue-audit/scripts/audit-issues.mjs --root <home> --plan <清单文件>
```

- 退出码 0 且全是 OK/WARN：继续
- `MISPLACED`（建在 Home Repo 里）：用 `work_issue` 搬到子仓库，再把旧号关掉，见 home-repo-issue-audit
- `MISSING`：号不存在，问用户；不要自己猜

**体检没过不要派单**，否则 work_assign 会在抓正文时失败。

## 第 2 步：分波

用户没指定顺序时按这三条拍：

1. 同一仓库的任务**串行**（worktree 同名冲突、review 也串）
2. 跨仓库且互不依赖的可以并行
3. 一波最多 3 个：并发槽位 8 是整棵树共享的，第三层嵌套会再吃槽位

依赖从哪来：issue body 里的「依赖 / blocked by / 前置」段落；没有就当无依赖。
拿不准就把分波结果先给用户看一眼（一行一个波次），再动手。

## 第 3 步：每波执行

```
work_verify({ mode: "snapshot", root: "<home>" })
work_assign({ repo, issue, slug })        // 每个任务一次，name 用 impl-<repo>-<issue>
```

派完就等完成通知（`delivery: parent`），**不要轮询**。收到后立刻核验：

```
work_verify({ mode: "check", root: "<home>", worktrees: [<本波全部 worktree>] })
```

## 第 4 步：裁决

| 结果 | 动作 |
|---|---|
| 全 EXPECT，用户没要求你合并 | 汇报改动 + 验证结果，等用户决定是否合并 |
| 有 CROSS | **停**。列出越界路径与 diff，不合并、不回退，等用户 |
| 实现不对 | `send_message` 给同一个子代理，附审查意见；不要新开 |
| 需求不对 | 改 issue 正文，重新 `work_assign` |

## 第 5 步：收尾

- 更新 Home Repo 总 issue 的 task list（勾掉完成的）
- 汇报固定三段：本波做了哪些 issue、每个的 worktree 与分支、核验结论
- 还有下一波就接着派；用户说过「派完等我确认」就停

## 不要做

- 不要替子代理改代码（子代理跑偏就 send_message 让它自己回退）
- 不要手写派单 prompt（work_assign 会生成，手写会丢 cwd/分支/issue 原文）
- 不要一次派满 8 个（第三层没槽位会报 ACTIVATION_LIMIT_REACHED）
- 不要在体检有 ERROR 时硬派