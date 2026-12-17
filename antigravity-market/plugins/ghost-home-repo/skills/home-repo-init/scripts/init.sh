#!/bin/bash
set -eu
case "${1:-}" in
  --upgrade) [[ -f .dsh-home-repo ]] || { echo "请在已有 Home Repo 根目录升级" >&2; exit 2; } ;;
  "") ;;
  *) echo "用法: init.sh [--upgrade]" >&2; exit 2 ;;
esac
source_dir="$(cd "$(dirname "$0")/../../home-repo-coordinate" && pwd)"
for path in scripts templates AGENTS.md .gitignore .dsh-home-repo; do
  [[ ! -L "$path" ]] || { echo "保留符号链接，停止安装: $path" >&2; exit 2; }
done
node --input-type=module - "$(dirname "$0")/managed-scripts.mjs" "${1:-}" <<'NODE'
import { pathToFileURL } from 'node:url';
const { installScripts } = await import(pathToFileURL(process.argv[2]));
try { installScripts(process.cwd(), process.argv[3] === '--upgrade'); }
catch (error) { console.error(error.message); process.exitCode = 2; }
NODE
if [[ "${1:-}" == --upgrade ]]; then exit 0; fi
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
mkdir -p templates docs/standards
if [[ ! -e AGENTS.md ]]; then
  cp "$source_dir/templates/agents-md.md" AGENTS.md
elif ! grep -Fq 'worktrees/<repo>-<slug>' AGENTS.md; then
  echo "保留现有 AGENTS.md，请对照 $source_dir/templates/agents-md.md 合并工作树说明"
fi
if [[ ! -e templates/subagent-prompt.md && ! -L templates/subagent-prompt.md ]]; then
  cp "$source_dir/templates/subagent-prompt.md" templates/
elif ! cmp -s "$source_dir/templates/subagent-prompt.md" templates/subagent-prompt.md; then
  echo "保留自定义派单模板，请对照 $source_dir/templates/subagent-prompt.md 合并"
fi
if [[ -e scripts/create-worktree.sh ]]; then echo "保留旧入口 scripts/create-worktree.sh，新任务请用 scripts/new-worktree.sh"; fi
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

if ! grep -Fxq /worktrees/ .gitignore; then printf "\n/worktrees/\n" >> .gitignore; fi
echo "Home Repo 工作树脚本已同步。已有工作树原地保留。"
