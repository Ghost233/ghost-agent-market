#!/bin/bash
# init.sh - 初始化 Home Repo

set -e

echo "=== Home Repo 初始化 ==="
echo ""

# 1. 检查是否是 git 仓库
if [ ! -d .git ]; then
  echo "初始化 git 仓库..."
  git init
  echo "✓ git 仓库初始化完成"
else
  echo "✓ 当前目录已经是 git 仓库"
fi

echo ""

# 1.5 Home Repo 标记（插件据此启用分层模型与直调拦截）
if [ ! -f .dsh-home-repo ]; then
  printf '{"kind":"home-repo","version":1}\n' > .dsh-home-repo
  echo "✓ 已写入 Home Repo 标记 .dsh-home-repo"
else
  echo "✓ Home Repo 标记已存在"
fi

echo ""

# 2. 创建目录结构
echo "创建目录结构..."
mkdir -p scripts templates docs/standards
echo "✓ 目录结构创建完成"

echo ""

# 3. 创建 AGENTS.md
if [ -f AGENTS.md ]; then
  echo "⚠ AGENTS.md 已存在，跳过创建"
else
  echo "创建 AGENTS.md..."
  cat > AGENTS.md << 'AGENTSEOF'
# Home Repo

跨仓库协调中心。

## 仓库地图

| 仓库 | 路径 | 说明 |
|------|------|------|
| 示例仓库 | ../path/to/repo | 仓库说明 |

## 跨仓库 Feature 流程

1. 在本仓库讨论总设计，创建总 issue
2. 拆任务到各仓库，创建仓库 issue（引用总 issue）
3. 根负责人每波用 work_verify snapshot，传入 repos（本波目标子仓库目录名），获取并保存 baseline。
4. 用 work_assign 派单，执行层回报改动和作业回收结果。
5. 全部回报后用原 baseline 和本波全部 worktrees 执行一次 check（只核验这些 worktree 及其所属仓库主检出，不扫描其他会话的工作树或分支）；核验失败时暂停合并与清理。

## 子代理 Prompt 模板

见 templates/subagent-prompt.md。

## 规范

跨仓库规范见 docs/standards/。
AGENTSEOF
  echo "✓ AGENTS.md 创建完成"
fi

echo ""

# 4. 创建 .gitignore
if [ -f .gitignore ]; then
  echo "⚠ .gitignore 已存在，跳过创建"
else
  echo "创建 .gitignore..."
  cat > .gitignore << 'GITEOF'
# macOS
.DS_Store

# 构建产物
**/node_modules/
**/build/
**/dist/
**/target/
**/.dart_tool/
**/Pods/
**/.gradle/

# 临时文件
*.log
*.tmp
GITEOF
  echo "✓ .gitignore 创建完成"
fi

echo ""

# 5. 安装 worktree 脚本（从 home-repo-coordinate skill 复制）
SKILL_SCRIPTS="$(cd "$(dirname "$0")" && pwd)/../../home-repo-coordinate/scripts"
if [ -d "$SKILL_SCRIPTS" ]; then
  cp "$SKILL_SCRIPTS/new-worktree.sh" "$SKILL_SCRIPTS/verify-boundaries.sh" "$SKILL_SCRIPTS/verify-boundaries.mjs" "$SKILL_SCRIPTS/new-worktree.mjs" "$SKILL_SCRIPTS/managed-process.mjs" scripts/
  chmod +x scripts/new-worktree.sh scripts/verify-boundaries.sh
  echo "✓ worktree 脚本已安装（new-worktree.sh / verify-boundaries.sh）"
else
  echo "⚠ 未找到 $SKILL_SCRIPTS，跳过脚本安装"
fi

echo ""
echo "=== 初始化完成 ==="
echo ""
echo "下一步："
echo "1. 编辑 AGENTS.md，填写你的仓库地图"
echo "2. 提交到 git"
echo "3. 使用 home-repo-coordinate skill 协调跨仓库 feature"
