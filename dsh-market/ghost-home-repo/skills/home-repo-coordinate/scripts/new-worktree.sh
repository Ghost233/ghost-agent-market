#!/bin/bash
# new-worktree.sh — 为某个仓库的某个 issue 建立隔离 worktree
#
# 用法: new-worktree.sh <repo> <issue|-> <slug> [branch] [--root <home-repo>]
#   repo    home repo 下的仓库目录名，如 ghost-agent-market
#   issue   仓库 issue 号；写 - 表示内联任务模式（无 issue，供第二层派第三层用）
#   slug    短描述，如 home-repo-isolation
#   branch  分支名，默认 issue/<issue>-<slug>；内联任务模式为 task/<slug>
#
# 产出:
#   worktree: worktrees/<repo>/<issue>-<slug>/
#   上下文:   worktrees/_ctx/<repo>-<issue>-<slug>.md
#   基线:     worktrees/_ctx/baseline-<时间戳>.tsv（派单前先记，便于事后比对）
#   并在 stdout 打印一段可直接粘贴给子代理的 prompt
set -euo pipefail

usage() { sed -n "2,17p" "$0"; exit 2; }

ROOT=""
ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT="${2%/}"; shift 2 ;;
    -h|--help) usage ;;
    *) ARGS+=("$1"); shift ;;
  esac
done
[ ${#ARGS[@]} -ge 3 ] || usage

REPO="${ARGS[0]}"
ISSUE="${ARGS[1]}"
SLUG="${ARGS[2]}"
if [ "$ISSUE" = "-" ]; then
  DEFAULT_BRANCH="task/${SLUG}"
else
  DEFAULT_BRANCH="issue/${ISSUE}-${SLUG}"
fi
BRANCH="${ARGS[3]:-$DEFAULT_BRANCH}"

[ -n "$ROOT" ] || ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "不在 git 仓库内，请用 --root" >&2; exit 2; }
SRC="$ROOT/$REPO"
CTX_DIR="$ROOT/worktrees/_ctx"
if [ "$ISSUE" = "-" ]; then
  WT="$ROOT/worktrees/$REPO/${SLUG}"
  CTX="$CTX_DIR/${REPO}-${SLUG}.md"
else
  WT="$ROOT/worktrees/$REPO/${ISSUE}-${SLUG}"
  CTX="$CTX_DIR/${REPO}-${ISSUE}-${SLUG}.md"
fi

[ -e "$SRC/.git" ] || { echo "不是 git 仓库: $SRC" >&2; exit 2; }
if [ -e "$WT" ]; then echo "worktree 已存在: $WT" >&2; exit 2; fi
if git -C "$SRC" show-ref --verify --quiet "refs/heads/$BRANCH"; then
  echo "分支已存在: ${BRANCH}（换一个 slug，或显式指定 branch）" >&2; exit 2
fi

mkdir -p "$(dirname "$WT")" "$CTX_DIR"
git -C "$SRC" worktree add "$WT" -b "$BRANCH" >/dev/null

# ---- issue 正文（原文，不做转述） ----
BODY=""
TITLE=""
if [ "$ISSUE" != "-" ] && command -v gh >/dev/null 2>&1; then
  SLUG_REMOTE="$(git -C "$SRC" remote get-url origin 2>/dev/null || true)"
  SLUG_REMOTE="${SLUG_REMOTE#git@github.com:}"
  SLUG_REMOTE="${SLUG_REMOTE#https://github.com/}"
  SLUG_REMOTE="${SLUG_REMOTE%.git}"
  if [ -n "${SLUG_REMOTE:-}" ]; then
    TITLE="$(gh issue view "$ISSUE" --repo "$SLUG_REMOTE" --json title -q .title 2>/dev/null || true)"
    BODY="$(gh issue view "$ISSUE" --repo "$SLUG_REMOTE" --json body -q .body 2>/dev/null || true)"
  fi
fi

if [ "$ISSUE" = "-" ]; then
  HDR="# ${REPO}（内联任务）"
else
  HDR="# $REPO #$ISSUE${TITLE:+ — $TITLE}"
fi
cat > "$CTX" <<CTXEOF
$HDR

- repo: $REPO
- issue: ${ISSUE}
- branch: $BRANCH
- worktree: $WT
- main checkout（禁止写入）: $SRC
- created: $(date "+%Y-%m-%d %H:%M:%S")

$(if [ "$ISSUE" = "-" ]; then echo "## 内联任务"; echo ""; echo "无 issue：任务文本由派单方在 prompt 的 task 字段给出。"; else echo "## issue 正文"; echo ""; echo "${BODY:-（未取到正文）}"; fi)
CTXEOF

# ---- 派单前记一次基线 ----
SNAP="$(dirname "$0")/verify-boundaries.sh"
if [ -x "$SNAP" ]; then bash "$SNAP" snapshot --root "$ROOT" >/dev/null 2>&1 || true; fi

# ---- 可直接粘贴的 prompt ----
echo "=== 复制以下内容作为子代理的 prompt ==="
echo ""
if [ "$ISSUE" = "-" ]; then echo "执行 $REPO 的一个内联任务（由上一层派单）。"; else echo "实现 $REPO 的 issue #$ISSUE${TITLE:+：$TITLE}。"; fi
echo ""
echo "你的工作目录: $WT"
echo "你的分支:     $BRANCH"
echo "主 checkout（只读，禁止写入）: $SRC"
echo ""
echo "开工第一件事："
echo "  git rev-parse --abbrev-ref HEAD"
echo "如果不是 ${BRANCH}，停下，用 send_message 通知 lead，不要自己切分支。"
echo ""
if [ "$ISSUE" = "-" ]; then echo "任务内容：见派单 prompt 的 task 字段（本脚本不抓 issue）。"; else echo "issue 正文："; echo ""; if [ -n "$BODY" ]; then printf "%s\n" "$BODY"; else echo "（见 ${CTX}）"; fi; fi
echo ""
echo "边界："
echo "  只在这个 worktree 内写入。"
echo "  需要主 checkout 或其他仓库的信息时，只读，不写；需要改动就报告 lead。"
echo "  每次 bash 调用都带 workdir=${WT}，文件用绝对路径（cd 不跨调用持久）。"
echo ""
echo "完成后先写一行 workdir: <你实际的工作目录>，再写改动清单与验证结果。"
echo ""
echo "=== 内容结束 ==="

echo "" >&2
echo "worktree: $WT" >&2
echo "branch:   $BRANCH" >&2
echo "context:  $CTX" >&2
