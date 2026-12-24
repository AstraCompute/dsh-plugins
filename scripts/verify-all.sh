#!/usr/bin/env bash
# 结构校验 + 全量测试。
# 约定：presets/ composer/ teams/ 下每个带 package.json 的目录都是一个自包含的 DSH bundle，
# 必须有 package.json(含 dsh.bundle.patch) / cordis.patch.yml / README.md / LICENSE；
# 声明了 test 脚本的插件会在这里逐个运行 npm test。
# 用法：scripts/verify-all.sh            退出码 0 = 全部通过
set -euo pipefail
cd "$(dirname "$0")/.."

FAIL=0
for pkg in presets/* composer/* teams/* guards/*; do
  [ -f "$pkg/package.json" ] || continue
  name="$(node -p "require('./$pkg/package.json').name")"
  ok=1

  for f in package.json cordis.patch.yml README.md LICENSE; do
    if [ ! -f "$pkg/$f" ]; then echo "FAIL  $name: 缺少 $f"; ok=0; fi
  done

  patch="$(node -p "const p=require('./$pkg/package.json'); (p.dsh&&p.dsh.bundle&&p.dsh.bundle.patch)||''")"
  if [ -z "$patch" ]; then echo "FAIL  $name: package.json 缺少 dsh.bundle.patch"; ok=0
  elif [ ! -f "$pkg/$patch" ]; then echo "FAIL  $name: dsh.bundle.patch 指向的 $patch 不存在"; ok=0; fi

  if node -e "process.exit(require('./$pkg/package.json').scripts?.test ? 0 : 1)"; then
    log="$(mktemp -t dsh-plugins-test)"
    if (cd "$pkg" && npm test --silent) >"$log" 2>&1; then
      echo "PASS  $name: npm test"
    else
      echo "FAIL  $name: npm test"; tail -n 25 "$log"; ok=0
    fi
    rm -f "$log"
  else
    echo "WARN  $name: 没有 test 脚本"
  fi

  if [ "$ok" = 1 ]; then echo "OK    $name"; else FAIL=1; fi
done

if [ "$FAIL" = 0 ]; then echo "ALL OK"; else echo "SOME FAILED"; fi
exit "$FAIL"
