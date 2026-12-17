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
files=(new-worktree.sh new-worktree.mjs worktree.mjs verify-boundaries.sh verify-boundaries.mjs managed-process.mjs initialize-local-git.py configure_local_git.py)
# 仅升级已知的 0.4.8 至 0.5.0 原版脚本。自定义内容整组保留，避免混用两版。
for file in "${files[@]}"; do
  dst="scripts/$file"
  [[ ! -L "$dst" ]] || { echo "保留链接: $dst" >&2; exit 2; }
  [[ -e "$dst" ]] || continue
  cmp -s "$source_dir/scripts/$file" "$dst" && continue
  digest=$(node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1])).digest("hex"))' "$dst")
  case "${1:-}:$file:$digest" in
    --upgrade:worktree.mjs:7afe5241aec9d7d69f1ac3c7e87a2530d7c9a117082534fdc22a5089b6b59a56|\
    --upgrade:new-worktree.mjs:08a7ecdf226637cf5f91ba7bc31ed4e52654eabb9efadba504c94d1d2cfcf6db|\
    --upgrade:verify-boundaries.mjs:4382ad27f0715eba65b95540629946036861f890549330596c2808c342d5987b|\
    --upgrade:new-worktree.mjs:e768d8d75408540d94a25001b8404e0d577b24ba06a93edb544eabd0fbafd5a9|\
    --upgrade:verify-boundaries.mjs:1980d6bca322d7d61195eaf1108d8837c8c011163bd792eee5730a2f9ba8d4fc|\
    --upgrade:verify-boundaries.mjs:79947ec1b8daedc396ba2fcc0adcb8f7fc39c4455d5710ed7e16231adb541419) ;;
    *) echo "保留本地脚本，请对照 $source_dir/scripts/$file 合并: $dst" >&2; exit 2 ;;
  esac
done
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
mkdir -p scripts templates docs/standards
for file in "${files[@]}"; do
  cmp -s "$source_dir/scripts/$file" "scripts/$file" || cp "$source_dir/scripts/$file" scripts/
done
chmod +x scripts/new-worktree.sh scripts/verify-boundaries.sh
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
