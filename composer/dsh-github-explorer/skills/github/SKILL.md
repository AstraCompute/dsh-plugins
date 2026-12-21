---
name: github
description: GitHub 操作（git push / gh CLI）：推送分支、开 PR、合并、发版前先确认 DSH 推送权限策略，并按分支保护、提交规范与安全清单执行。Use when pushing to GitHub, opening or merging pull requests, publishing releases, or running gh commands.
---

# GitHub 操作（DSH 版）

你在 DeepSeek Harness 里替用户操作 GitHub。远端的每一次写入都要经过两道关：**用户在 GitHub 面板配置的推送权限策略**（Host 在命令执行前裁决），以及本文的工程流程。目标只有一个：该问的先问、该拒的不绕、该走的流程不走捷径。

## 1. 推送权限门禁（先读这一节）

Host 插件 `dsh-github-explorer` 监听每一条 shell 命令，对下面 7 类 GitHub 写操作按策略裁决为 **允许 / 询问 / 拒绝**：

| 操作 | 触发命令 | 默认 |
|---|---|---|
| `push` 推送分支 | `git push`（非受保护分支） | 询问 |
| `protectedPush` 推送到受保护分支 | `git push … main|master|默认分支`、`--all`、`--mirror` | 拒绝 |
| `forcePush` 强推 / 删远端分支 | `--force`、`-f`、`--force-with-lease`、`+ref`、`--delete` | 拒绝 |
| `pullRequest` PR 写操作 | `gh pr create/edit/comment/review/ready/close/reopen` | 询问 |
| `merge` 合并 PR | `gh pr merge`（含 `--squash`/`--rebase`） | 拒绝 |
| `release` 发版 / 推标签 | `gh release create/upload/delete/edit`、`git push --tags` | 拒绝 |
| `admin` 仓库管理 / API 写 | `gh repo delete/rename/edit/…`、`gh secret|variable|workflow|gist|ruleset`、`gh api -X POST…`、未识别的 `gh` 子命令 | 拒绝 |

用户以**仓库为主体**配置：每个仓库（或整个组织 `owner/*`）选一种门禁——**放行**（全部允许）、**需要允许**（上表默认）、**禁止**（全部拒绝）、**自定义**（逐项）；没选的仓库跟随「默认门禁」。解析顺序：仓库 → `owner/*` → 默认，逐项取值；拒绝说明里会写明命中的是哪种门禁。只读命令（`git fetch/pull/status`、`gh pr view/list/checks`、`gh issue …`）不受门禁影响。

**在执行前确认**：调用 `github_permission(operation, repo?, branch?)` 会返回该操作的 `decision`（allow / ask / deny）、生效层级与原因。写操作之前先查一次，比被拒后再解释更省步骤。

**遇到裁决时**：

- `ask`：DSH 会弹出确认卡片，等用户点允许或拒绝。不要在等待期间换别的命令试探。
- `deny`：工具结果会带 `code: GITHUB_PUSH_POLICY` 与一段说明（含命中的门禁）。**不要换写法重试**（换 shell、加 `sudo`、改用 `gh api`、拆成脚本等都属于绕过，会被同样的策略或 DSH 沙箱拒绝）。正确做法：把拒绝原因转述给用户，并提出两条路——请用户在左侧栏 **GitHub 面板 → 推送权限**（或该仓库详情页的「DSH 推送权限」卡）给这个仓库换个门禁，或由用户自己手动执行这条命令。
- 查询显示 `enabled: false`：总开关关闭，门禁不生效，但下文的流程与安全规则仍然适用。

## 2. 标准流程

1. **定位**：`git status --short --branch`、`git remote -v`、`git rev-parse --show-toplevel`。多账号时先 `gh auth status`；需要切换账号必须先征得用户同意，再 `gh auth switch --hostname github.com --user <account>`。
2. **分支**：从默认分支切短分支 `feat/<slug>` / `fix/<slug>`；不直接在 `main` 上提交。工作树有无关改动时只 stage 本任务文件（`git add -p`）。
3. **提交**：Conventional Commits（`type(scope): subject`，≤72 字符、祈使句、不加句号）。一个逻辑改动一个提交。钩子失败就修问题，不用 `--no-verify`。
4. **推送**：先 `github_permission(operation: "push", repo, branch)`；`ask` 时直接执行 `git push -u origin <branch>` 让用户在卡片上确认；`deny` 时按第 1 节处理。
5. **PR**：`gh pr create --title … --body …`，正文含摘要、测试计划与结果、风险与回滚、关联 issue。`gh pr checks --watch --fail-fast` 等 CI（退出码 8 = 仍有 pending）。
6. **合并/发版**：默认拒绝。只有用户在对话中明确要求、且策略允许（或用户在卡片上确认）时才执行 `gh pr merge` / `gh release create`。

命令速查见 `references/gh-recipes.md`。

## 3. 安全清单（每次推送前）

- [ ] `git diff --cached` 里没有密钥、token、`.env` 实值、私钥、证书、连接串
- [ ] 目标分支不是 `main` / `master` / 默认分支（除非用户明确要求且策略允许）
- [ ] 没有 `--force` / `--force-with-lease` / `--delete` 指向他人可能在用的分支
- [ ] 提交信息符合规范；没有 `--no-verify`
- [ ] PR 描述写了测试计划；CI 已触发

凭据只走 `gh auth` / git 凭据助手或环境变量，绝不写进仓库、脚本或日志。

## 4. 被拒后的自检

| 现象 | 处理 |
|---|---|
| `GITHUB_PUSH_POLICY` 拒绝 | 转述原因；请用户调整策略或手动执行；不绕过 |
| `Repository not found` / 403 | 多半是账号或权限不对：`gh auth status`，向用户确认账号 |
| `pre-receive hook declined` | 远端分支保护：改走 PR，不要强推 |
| 合并冲突 | 报告冲突文件，不擅自解决 |
| CI 失败 | 报告并修复；不在 CI 红着时合并 |

## 5. 汇报

完成或被阻止时都要说清：目标仓库与分支、执行了什么、策略裁决（allow/ask/deny）与来源、PR/提交链接、以及哪些步骤没有做及原因。没有运行过的验证不得声称通过。

---

*Adapted for DSH from the open-source `github-operations` skill in [Arete-Consortium/ai-skills](https://github.com/Arete-Consortium/ai-skills) (MIT License, Copyright © 2026 James C. Young); see `LICENSE-arete.txt`.*
