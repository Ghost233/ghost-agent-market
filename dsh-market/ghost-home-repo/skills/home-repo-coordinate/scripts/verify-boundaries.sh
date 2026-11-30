#!/bin/bash
# verify-boundaries.sh — 跨仓库改动边界核查
#
# 用法:
#   verify-boundaries.sh snapshot [--root <home>] [--out <file>]
#   verify-boundaries.sh check    [--root <home>] [--baseline <file>] [--expect <path>]... [--all]
#
# snapshot 记录当前所有工作区的 git status 作为基线；
# check 只报告「相对基线新增」的改动，默认把未被 --expect 覆盖的新增判为越界。
set -uo pipefail

MODE="${1:-check}"; [ $# -gt 0 ] && shift
ROOT=""; OUT=""; BASELINE=""; EXPECT=(); SHOW_ALL=0
while [ $# -gt 0 ]; do
  case "$1" in
    --root)     ROOT="${2%/}"; shift 2 ;;
    --out)      OUT="$2"; shift 2 ;;
    --baseline) BASELINE="$2"; shift 2 ;;
    --expect)   EXPECT+=("${2%/}"); shift 2 ;;
    --all)      SHOW_ALL=1; shift ;;
    -h|--help)  sed -n "2,9p" "$0"; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$ROOT" ]; then
  ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "不在 git 仓库内，请用 --root" >&2; exit 2; }
fi
[ -d "$ROOT" ] || { echo "home repo 不存在: $ROOT" >&2; exit 2; }
# 统一成真实路径：`git worktree list --porcelain` 报的是解析后的路径（macOS 上 /var → /private/var），
# 而 --expect 是调用方原样传进来的，不归一化就会「明明对得上却判成越界」。
ROOT="$(cd "$ROOT" && pwd -P)"
if [ ${#EXPECT[@]} -gt 0 ]; then
  for i in "${!EXPECT[@]}"; do
    EXPECT[$i]="$(cd "${EXPECT[$i]}" 2>/dev/null && pwd -P || printf '%s' "${EXPECT[$i]}")"
  done
fi
CTX="$ROOT/worktrees/_ctx"
mkdir -p "$CTX" 2>/dev/null
[ -n "$OUT" ] || OUT=""

SEP=$(printf "\037")

# 列出所有要检查的工作区：顶层含 .git 的目录 + 各仓库的 linked worktree
list_workspaces() {
  local d repo p
  for d in "$ROOT"/*/; do
    [ -e "${d}.git" ] || continue
    repo="${d%/}"
    printf "%s\n" "$repo"
    while IFS= read -r p; do
      [ -n "$p" ] && [ "$p" != "$repo" ] && [ -d "$p" ] && printf "%s\n" "$p"
    done < <(git -C "$repo" worktree list --porcelain 2>/dev/null | sed -n "s/^worktree //p")
  done
}

emit() {
  local p line
  while IFS= read -r p; do
    while IFS= read -r line; do
      [ -n "$line" ] && printf "%s%s%s\n" "$p" "$SEP" "$line"
    done < <(git -C "$p" status --porcelain 2>/dev/null)
  done < <(list_workspaces)
}

if [ "$MODE" = "snapshot" ]; then
  [ -n "$OUT" ] || OUT="$CTX/baseline-$(date +%Y%m%d-%H%M%S).tsv"
  emit | sort > "$OUT"
  printf "基线已记录: %s\n" "$OUT"
  printf "工作区数: %s   条目数: %s\n" "$(list_workspaces | wc -l | tr -d " ")" "$(wc -l < "$OUT" | tr -d " ")"
  exit 0
fi

[ -n "$BASELINE" ] || BASELINE="$(ls -t "$CTX"/baseline-*.tsv 2>/dev/null | head -1)"
if [ -z "$BASELINE" ] || [ ! -f "$BASELINE" ]; then
  echo "没有基线。先运行: $0 snapshot" >&2
  exit 2
fi

CUR="$(mktemp)"; trap "rm -f \"$CUR\"" EXIT
emit | sort > "$CUR"
NEW="$(comm -13 "$BASELINE" "$CUR")"

if [ -z "$NEW" ]; then
  printf "基线: %s\n" "$BASELINE"
  printf "结果: 相对基线无新增改动\n"
  exit 0
fi

is_expected() {
  local p="$1" e
  for e in ${EXPECT[@]+"${EXPECT[@]}"}; do
    [ -n "$e" ] || continue
    case "$p" in "$e"|"$e"/*) return 0 ;; esac
  done
  return 1
}

printf "基线: %s\n\n" "$BASELINE"
FAILED=0
while IFS= read -r p; do
  [ -n "$p" ] || continue
  n=$(printf "%s\n" "$NEW" | awk -F"$SEP" -v p="$p" '$1==p' | wc -l | tr -d " ")
  if is_expected "$p"; then tag="EXPECT"; else tag="CROSS "; FAILED=1; fi
  printf "[%s] %3s 个新增  %s\n" "$tag" "$n" "$p"
  printf "%s\n" "$NEW" | awk -F"$SEP" -v p="$p" '$1==p{print "         " $2}' | head -12
  [ "$n" -gt 12 ] && printf "         ... 另有 %s 条\n" "$((n-12))"
  printf "\n"
done < <(printf "%s\n" "$NEW" | awk -F"$SEP" '{print $1}' | sort -u)

if [ "$FAILED" -ne 0 ]; then
  printf "结果: 存在越界改动\n"
  exit 1
fi
printf "结果: 新增改动均在预期范围\n"
exit 0
