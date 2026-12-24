#!/usr/bin/env bash
# 从 main 生成/更新每个插件的「根目录即该插件」分支并推送。
# 每条分支由 `git subtree split --prefix=<分类>/<插件>` 生成：历史里只含该插件，根目录就是插件本身，
# 因此可以直接用 github:AstraCompute/dsh-plugins#<插件名> 安装。
# 这些分支是派生产物：不要直接在分支上提交，改动在 main 做完后运行本脚本同步。
# 用法：scripts/sync-plugin-branches.sh [REMOTE]   REMOTE 默认 origin；可先 git push origin main
set -euo pipefail
cd "$(dirname "$0")/.."
REMOTE="${1:-origin}"

for pkg in presets/* composer/* teams/* guards/*; do
  [ -f "$pkg/package.json" ] || continue
  name="$(node -p "require('./$pkg/package.json').name")"
  echo "==> $name  ($pkg)"
  git subtree split --prefix="$pkg" --branch="$name" HEAD >/dev/null
  if git ls-remote --heads --exit-code "$REMOTE" "$name" >/dev/null 2>&1; then
    # 分支已存在：split 结果是确定性的，正常情况下可快进；历史被重写时用带租约的强推，拒绝覆盖别人的提交
    git push --force-with-lease="$name" "$REMOTE" "refs/heads/$name:refs/heads/$name"
  else
    git push "$REMOTE" "refs/heads/$name:refs/heads/$name"
  fi
done
echo "插件分支已同步到 $REMOTE"
