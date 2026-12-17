---
name: home-repo-init
description: 初始化当前目录为 Home Repo，创建 AGENTS.md、scripts/ 和 templates/。
---

# Home Repo 初始化

这个 skill 把当前目录初始化为一个 Home Repo，用于跨仓库协作。

## 什么是 Home Repo

Home Repo 是一个统一的 git 仓库，用于：
- 存放跨仓库的规范和文档
- 协调跨仓库 feature 的开发
- 作为 agent team 的启动点

## 初始化流程

### 1. 检查当前目录

确认当前目录是你想要作为 Home Repo 的目录。

### 2. 初始化 git 仓库

如果当前目录还不是 git 仓库：

```bash
git init
```

### 3. 创建目录结构

```bash
mkdir -p scripts templates docs/standards
```

### 4. 创建 AGENTS.md

从模板创建 AGENTS.md，填写你的仓库地图。

### 5. 创建 .gitignore

创建 .gitignore，忽略子仓库和构建产物。

### 6. 创建辅助脚本

用随包 `scripts/init.sh` 安装整套协调脚本，保留两个 Shell 入口及其同目录 Node 实现和 `managed-process.mjs`。仓库已有初始化文件时先核对本地改动。

## 下一步

初始化完成后，用 `home-repo-run` 批量派单。按 `home-repo-coordinate` 的并行条件分波，同仓库独立任务可使用不同工作树和分支同时执行。

在已有 Home Repo 根目录运行 `bash <插件目录>/skills/home-repo-init/scripts/init.sh --upgrade`。进入已有 Home Repo 时检查脚本差异。升级按插件内置的原版 SHA-256 清单核对，仅自动覆盖确认未改的托管脚本；本地修改、未知版本或符号链接一律保留并停止。升级不写仓库地图、Hook 配置、模板或其他业务规则，原有工作树不搬迁。手工创建使用 `bash scripts/new-worktree.sh Telegram-iOS 117 ton-wallet` 或 `bash scripts/new-worktree.sh Telegram-iOS - market --task '调整行情页'`。

旧工作树缺少登记时，核实占用后执行 `bash scripts/new-worktree.sh <repo> <issue> --worktree <绝对路径> --plan <交付清单> --local-only`。清单须含 sessionId 和 tasks，唯一匹配 repo、issue、path、branch、head 才补录。无法确认时保留现场。历史内联任务用 `-` 和 `--task`。

项目自行管理 Git Mirror、子模块、稀疏检出和编译缓存。插件不自动初始化全部依赖或执行构建。

可选 Hook 由 Home Repo 维护者在 `scripts/worktree-hooks.json` 按仓库指定，配置与上下文见插件 README。新建登记后执行 `post-create`，失败保留登记和工作树，先修复再按绝对路径续接。续接和共享不重复运行。回收走 `home-repo-cleanup-worktrees`，按配置执行 `pre-remove`、`git worktree remove` 和 `post-remove`；`post-remove` 与 `pre-remove` 共用 `operationId`，在移除及解除登记后执行，失败时仅按 `operationId` 单独重试。
