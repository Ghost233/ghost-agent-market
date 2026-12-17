---
name: home-repo-issue-audit
description: 校验一批 issue 是否符合 Home Repo 规范：必须建在目标子仓库、body 引用总 issue、写明验收标准。带脚本做机械检查，并给出搬迁与补写的修法。
---

# Home Repo issue 体检

拆分出来的任务 issue 只有满足下面四条，`work_assign` 才能稳定派单。这个 skill 是规范的事实源，
也是体检入口。

## 规范

1. **归属**：任务 issue 建在**目标子仓库**里。Home Repo 仓库只放总 issue（跨仓库设计、任务清单）。
   `work_assign` 是从子仓库的 origin 抓 issue 正文的，号在 Home Repo 里等于没有需求。
2. **总 issue 引用**：body 里有一行 `关联 Home Repo 总 issue #N`，N 是真实存在的总 issue。
3. **验收标准**：body 里有 `## 验收` / `验收：` / `完成标准` 这类段落，写清「怎么算做完」。
   子代理只拿得到 issue 正文，没有验收标准它只能自己猜。
4. **标题不带仓库前缀**：仓库信息由归属表达，标题写 `[GhostNexus] 修 VPN` 是重复。

## 自动体检

```bash
node <本 skill 目录>/scripts/audit-issues.mjs --root <home repo 绝对路径> \
  --plan <清单文件>          # 每行一条：`repo 12` 或 `repo#12`；整行 # 开头是注释
```

也可以直接点名，不用文件：

```bash
node <本 skill 目录>/scripts/audit-issues.mjs --root <home> --issues "GhostNexus#12,GhostCodexSentinel#37"
```

想拿结构化结果给程序用，加 `--json`。离线或测试场景可以用 `--inventory <json>` 代替 `gh` 调用，
格式见脚本头部注释。

退出码：`0` 没有错误（WARN 不算失败）；`1` 有 ERROR。

## 结果怎么处理

| 结果 | 含义 | 修法 |
|---|---|---|
| `OK` | 四条都过 | 直接派单 |
| `MISPLACED` | 这个号在 Home Repo 里，子仓库没有 | 用 `work_issue` 在子仓库重建（标题正文照抄，`homeIssue` 填原号），然后关掉旧号 |
| `QUERY-FAILED` | 查询失败或超时 | 先核对诊断、网络和权限，保留原工单，不搬单或补建 |
| `MISSING` | 子仓库和 Home Repo 都没有 | 问用户要正文，不要自己编 |
| `NO-TOTAL` | 缺总 issue 引用 | `gh issue edit <n> -R <repo> --body` 补一行 |
| `NO-ACCEPT` | 缺验收标准 | 让用户补，或从对话里整理后确认再加 |
| `BAD-TOTAL` | 引用的总 issue 不存在 | 改正引用号或先建总 issue |

搬迁的标准动作：

```
work_issue({ repo: "GhostCodexSentinel", title: <原标题>, body: <原正文>, homeIssue: <原号> })
gh issue close <原号> --repo <home slug> --comment "已迁移到 GhostCodexSentinel#<新号>"
```

搬完重跑一遍体检，确认新号是 OK 再用它 `work_assign`。

## 注意

- 体检只读，不改任何 issue；所有写操作（搬迁、补行、关闭）都是模型在用户确认后显式执行
- `NO-ACCEPT` 只是 WARN：老 issue 常缺这一段，别因为它在派单前卡住整个批次，但要在汇报里点出来
- 按仓库和工单号区分任务。体检分批只影响报告阅读，同仓库的独立工单可同波执行。关联同一总工单不代表彼此依赖。
