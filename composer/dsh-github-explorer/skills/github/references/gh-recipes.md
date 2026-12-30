# gh 与 git 命令速查（DSH 推送权限门禁下）

> 每条「写」命令都会经过 `dsh-github-explorer` 的 `tools/pre-execute` 门禁；括号内是它归入的操作类别。先用 `github_permission` 查询，再执行。

## 账号与定位

```bash
gh auth status                                  # 只读：当前账号、token 范围
git remote -v                                   # 只读：确认 origin 指向哪个仓库
git rev-parse --show-toplevel                   # 只读：仓库根
git status --short --branch                     # 只读
```

多账号切换必须先征得用户同意：`gh auth switch --hostname github.com --user <account>`。

## 分支与提交（本地，不受门禁）

```bash
git switch -c feat/<slug>                       # 从默认分支切出
git add -p                                      # 只 stage 本任务文件
git diff --cached --check                       # 空白/冲突标记检查
git diff --cached --stat
git commit -m "feat(scope): subject"            # Conventional Commits；钩子失败就修问题
```

## 推送（push / protectedPush / forcePush）

```bash
git push -u origin feat/<slug>                  # push → 默认 ask，用户在卡片上确认
git push origin HEAD:refs/heads/main            # protectedPush → 默认 deny
git push --force-with-lease origin feat/x       # forcePush → 默认 deny
git push origin --delete feat/x                 # forcePush（删远端分支）→ 默认 deny
git push origin v1.0.0 --tags                   # release → 默认 deny
```

## Pull Request（pullRequest / merge）

```bash
gh pr create --title "feat(scope): subject" --body "$(cat <<'EOF'
## 摘要
## 测试计划与结果
## 风险与回滚
## 关联 issue
EOF
)"                                              # pullRequest → 默认 ask
gh pr view --json number,url,state,checks       # 只读
gh pr checks --watch --fail-fast                # 只读；退出码 8 = 仍有 pending
gh pr diff                                      # 只读
gh pr comment 12 --body "…"                     # pullRequest → 默认 ask
gh pr review 12 --request-changes --body "…"    # pullRequest → 默认 ask
gh pr merge 12 --squash --delete-branch         # merge → 默认 deny
```

## Release（release）

```bash
gh release list                                 # 只读
gh release create v1.2.0 --title "v1.2.0" --notes-file NOTES.md   # release → 默认 deny
gh release upload v1.2.0 dist/app.zip           # release → 默认 deny
```

## 仓库管理 / API 写（admin，默认 deny）

```bash
gh repo view --json nameWithOwner,defaultBranchRef   # 只读
gh repo edit --description "…"                         # admin
gh secret set NAME --body "$VALUE"                     # admin
gh workflow run ci.yml --ref main                      # admin
gh api -X POST repos/OWNER/REPO/issues -f title=…      # admin
gh api graphql -f query='…'                            # admin（graphql 隐式 POST）
```

## Issue（只读门禁不拦截，但仍遵守用户意图）

```bash
gh issue list --assignee @me                     # 只读
gh issue create --title "…" --body "…"           # 门禁不拦截；创建前仍应说明目的
```

## 推送前检查一条龙

```bash
git diff --cached --check && git diff --cached --stat
git log --oneline origin/main..HEAD               # 本次要推的提交
git push --dry-run origin HEAD                    # dry-run 是只读（门禁按 read 放行）
```
