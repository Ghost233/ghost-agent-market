---
name: home-repo-coordinate
description: 协调跨仓库 feature：为每个仓库 issue 建隔离 worktree、把派单交给 work_assign（cwd 注入）、完工后用 work_verify 核验边界。
---

# Home Repo 跨仓库协调

Home Repo 是一个协调仓库：里面放着多个独立仓库（不是 submodule），各自有完整的 git 历史。跨仓库 feature 由一个 lead agent 统筹，每个实现任务交给一个子代理。

**这个 skill 的可靠性来自两个工具，不是来自措辞。** 能机械执行的都不写在这里。

## 为什么不能直接开子代理

DSH 的子代理**继承父会话的工作目录和权限范围**。lead 在 home repo 里跑，子代理也在 home repo 里跑，沙箱根是整个 home repo —— 它能写任何一个仓库。

所以本插件做了两件事：

1. `work_assign` 通过 `ctx.subagents` 的 `startActivation({ cwd })` 把子代理**真正启动到 worktree 里**；
2. 一条 guard：**顶层会话直接调 `subagent` / `subagent_fork` 会被拒绝**，必须走 `work_assign`。

注意 cwd 只改「起点」，不改「边界」。写不到别处这件事，靠下面的核验兜底。

## 标准流程

### 1. 记基线（派单前）

```
work_verify({ mode: "snapshot", root: "<home repo 绝对路径>" })
```

记录此刻所有工作区的 git status。**不记基线，事后的核验就没有意义**——这些仓库平时就是脏的。

### 2. 派单

```
work_assign({ repo: "ghost-agent-market", issue: 4, slug: "home-repo-isolation" })
```

它一次做完：

- worktree 不存在就建（`worktrees/<repo>/<issue>-<slug>`，分支默认 `issue/<issue>-<slug>`）
- 用 `gh issue view` 抓 issue **正文原文**，内联进 prompt
- 写死三件事实：工作目录、分支、主 checkout 路径
- `startActivation({ cwd: worktree, delivery: 'parent' })`，立即返回子代理名字

**prompt 是生成的，不要手写。** 手写会把需求转述一遍，转述就是有损。

### 3. 等

子代理结束时你会收到一条完成通知（`delivery: 'parent'`）。中途要催或要问，用 `send_message({ agent: "<名字>" })`。

### 4. 核验（收到通知后立刻做）

```
work_verify({ mode: "check", root: "<home>", worktree: "<该 issue 的 worktree>" })
```

只报告**相对基线新增**的改动，并把不在预期范围内的标成 `CROSS`，退出码非零。

- 出现 `CROSS` → 子代理写到了别的仓库。**先停下**，看 diff 决定保留还是回退，不要直接收尾。
- 全是 `EXPECT` → 边界干净。

### 5. 裁决

- 实现不对 → `send_message` 给同一个子代理，附上审查意见；**不要新开一个**。
- 需求不对 → 改 issue 正文，重新 `work_assign`（旧子代理 `dispose` 或让它停）。
- 超出范围 → 拆成新 issue，另派。

## 配置（Plugins → Home Repo）

字段结构对齐 DSH 自带的 Subagent 设置页：默认模型 + 允许模型列表。

| 字段 | 作用 |
|---|---|
| **子代理模型 → 默认模型** | `work_assign` 没显式指定时用它。留空则继承父会话模型。 |
| **子代理模型 → 允许模型** | `work_assign` 显式传 `provider`/`model` 时的白名单。留空表示不限制。不在列表内会直接报错并列出可选值。 |
| **子代理模型 → 启用** | 关掉后完全不注入模型，子代理一律继承父会话。 |
| **边界守卫 → 拦截直调** | 默认开。关掉后顶层可以直接调 `subagent`（不推荐，会绕过 cwd 注入）。 |

解析顺序：**显式参数 > 默认模型 > 继承父会话**。

⚠️ 注意：这个页面的设置只作用于 `work_assign`。DSH 自带的「Plugins → Subagent」页管的是 `subagent` 工具，本插件走底层 `ctx.subagents`，**两边的设置互不影响**。

## 手工兜底

工具不可用时（比如插件没装），脚本仍然可以单独用：

```bash
# 建 worktree + 打印可粘贴 prompt
bash scripts/new-worktree.sh <repo> <issue> <slug>

# 核验
bash scripts/verify-boundaries.sh snapshot --root <home>
bash scripts/verify-boundaries.sh check --root <home> --expect <worktree>
```

## 边界纪律

- 只写自己的 worktree；主 checkout 和其他仓库**只读**。
- 每次 bash 调用带 `workdir`，文件用绝对路径——`cd` 不跨调用持久。
- 需要别的仓库的信息，找 lead 要，不要自己去翻。

## 故障处理

**子代理跑偏**：先跑 `work_verify` 确认范围，再 `send_message` 指出具体文件，要求它自己回退。不要替它改。

**子代理要跨仓库信息**：lead 提供，或更新 issue 正文后重新派。

**work_assign 报 `ACTIVATION_LIMIT_REACHED`**：并发槽位满了（默认 8，整棵树共享）。等一个结束，或先 `dispose` 掉不用的。

**work_assign 报没有 `ctx.subagents`**：当前 profile 没装子代理能力，只能用「手工兜底」。