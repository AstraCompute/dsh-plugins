/**
 * dsh-git-graph — Client half.
 *
 * One entry in the `conversation.view` list slot (the header tab row where
 * Chat and Trajectory live), `order: 30`, so the tab sits after 轨迹 (and
 * after 文件树 when that plugin is installed).
 *
 * Data: the Host route `POST /dsh-git-graph` (`graph`, `commit`, `inspect`)
 * runs read-only git in the Session's project. `graph` returns one page of
 * commits newest first, each with the lane geometry the Host assigned (see
 * lib/graph.js), the working-tree status and the branch list. The view draws
 * one small SVG per row (lanes, merge curves, the node) beside the subject,
 * a status strip and branch chips above, and a bottom drawer with the
 * selected commit's file stats.
 *
 * Never-break-the-app rules: apply catches everything and skips registration
 * when the slot service has a different shape; the view root is an error
 * boundary; every style is scoped under `.dgg-root`.
 */
window.__ModuleLoader__.load({
	id: "dsh-git-graph",
	factory: (require) => {
		// The Host's module loader calls `factory(require)` with no `module` /
		// `exports` in scope (same contract as every shipped bundle).
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");
		const { Component, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React;
		const h = React.createElement;

		const BUILD = "2026-12-24.01";
		const NS = "git-graph";
		const ROUTE = "/dsh-git-graph";
		const ROW_H = 48;
		// Lane geometry: 22px between lanes with 11px nodes and bends that scale
		// with the spacing, so three lanes read as three lanes instead of a braid.
		const LANE_W = 22;
		const PAD_X = 14;
		const NODE_R = 5.5;
		const RING_R = 9;
		const bendOf = (dx) => Math.min(LANE_W * 0.75, Math.abs(dx) / 2);
		const OVERSCAN = 3;
		const LIMIT_STEP = 300;
		const LIMIT_MAX = 2000;
		const ALL = "__all__";

		/* ---------------------------------------------------------------- */
		/* styles (all under .dgg-root)                                      */
		/* ---------------------------------------------------------------- */

		const CSS = `
		.dgg-root{isolation:isolate;container-type:inline-size;display:flex;flex-direction:column;overflow:hidden;height:100%;min-height:0;width:100%;box-sizing:border-box;color:var(--dsw-alias-label-primary,#ececec);background:var(--dsw-alias-bg-layer-1,transparent);font-size:13px;line-height:18px;--dgg-clearance:calc(var(--dsh-composer-height,152px) + 16px);--dgg-muted:var(--dsw-alias-label-tertiary,#9a9a9a);--dgg-line:var(--dsw-alias-border-l2,rgba(128,128,128,.28));--dgg-hover:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));--dgg-accent:var(--dsw-alias-state-business-primary,#4d8dff);--dgg-ok:var(--dsw-alias-state-success-primary,#57ab5a);--dgg-warn:var(--dsw-alias-state-warn-primary,#f59e0b);--dgg-bad:var(--dsw-alias-state-error-primary,#e5534b)}
		.dgg-root *{box-sizing:border-box}
		.dgg-toolbar{position:sticky;top:0;z-index:4;flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;padding:4px 8px;border-bottom:.5px solid var(--dgg-line);background:var(--dsw-alias-bg-layer-1,transparent)}
		.dgg-repo{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:.5px solid var(--dgg-line);border-radius:var(--dsw-radius-sm,6px);color:var(--dsw-alias-label-primary,#ececec);font-size:12px;font-weight:500;white-space:nowrap;max-width:40%}
		.dgg-repo svg{width:14px;height:14px;flex:none}
		.dgg-repoName{overflow:hidden;text-overflow:ellipsis}
		.dgg-repoInside{color:var(--dgg-muted);font-weight:400;overflow:hidden;text-overflow:ellipsis}
		.dgg-status{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 4px;color:var(--dsw-alias-label-secondary,#c9c9c9);font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap;min-width:0;overflow:hidden}
		.dgg-dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--dgg-ok)}
		.dgg-dot[data-tone=dirty]{background:var(--dgg-warn)}
		.dgg-dot[data-tone=conflict]{background:var(--dgg-bad)}
		.dgg-status b{font-weight:500;color:var(--dsw-alias-label-primary,#ececec)}
		.dgg-status .up{color:var(--dgg-ok)}
		.dgg-status .down{color:var(--dgg-bad)}
		.dgg-spacer{flex:1 1 auto}
		.dgg-btn{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:.5px solid transparent;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,#c9c9c9);font:inherit;font-size:12px;line-height:22px;white-space:nowrap;cursor:pointer}
		.dgg-btn:hover:not(:disabled){background:var(--dgg-hover);color:var(--dsw-alias-label-primary,#ececec)}
		.dgg-btn[aria-pressed=true]{background:var(--dsw-alias-bg-base,#1e1e1f);color:var(--dsw-alias-label-primary,#ececec);box-shadow:inset 0 0 0 .5px var(--dgg-line)}
		.dgg-btn:disabled{opacity:.45;cursor:default}
		.dgg-btn svg{width:14px;height:14px;flex:none}
		.dgg-btn:focus-visible,.dgg-search:focus-visible,.dgg-row:focus-visible,.dgg-chip:focus-visible,.dgg-pick:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dgg-accent));outline-offset:-1px}
		.dgg-search{display:inline-flex;align-items:center;gap:4px;height:24px;min-width:120px;flex:1 1 150px;max-width:300px;padding:0 8px;border:.5px solid var(--dgg-line);border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-base,transparent);color:var(--dgg-muted)}
		.dgg-search svg{width:14px;height:14px;flex:none}
		.dgg-search input{flex:1;min-width:0;padding:0;border:none;background:transparent;color:inherit;font:inherit;font-size:12px;outline:none}
		.dgg-chips{flex:none;display:flex;align-items:center;gap:4px;padding:4px 8px;border-bottom:.5px solid var(--dgg-line);overflow-x:auto;overflow-y:hidden;white-space:nowrap;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2,#555);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2,#666)}
		.dgg-chip{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border:.5px solid var(--dgg-line);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#c9c9c9);font:inherit;font-size:11px;line-height:20px;white-space:nowrap;cursor:pointer;flex:none}
		.dgg-chip:hover:not(:disabled){background:var(--dgg-hover);color:var(--dsw-alias-label-primary,#ececec)}
		.dgg-chip[aria-pressed=true]{border-color:var(--dgg-accent);color:var(--dsw-alias-label-primary,#ececec);background:color-mix(in srgb,var(--dgg-accent) 18%,transparent)}
		.dgg-chip[data-remote=true]{color:var(--dgg-muted)}
		.dgg-chipHead{width:6px;height:6px;border-radius:50%;background:var(--dgg-ok);flex:none}
		.dgg-chipTrack{color:var(--dgg-muted);font-size:10px}
		/* List and drawer share one column that stops above the floating composer. */
		.dgg-main{flex:1;min-height:0;display:flex;flex-direction:column;padding-bottom:var(--dgg-clearance)}
		.dgg-body{flex:1;min-height:0;display:flex;flex-direction:column}
		.dgg-scroll{flex:1;min-height:0;overflow:auto;position:relative;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2,#555);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2,#666)}
		.dgg-row{display:flex;align-items:center;height:48px;padding:0 8px 0 0;gap:12px;white-space:nowrap;cursor:default;color:inherit;font:inherit}
		.dgg-row:hover{background:var(--dgg-hover)}
		.dgg-row[data-selected=true]{background:color-mix(in srgb,var(--dgg-accent) 16%,transparent)}
		.dgg-row[data-dim=true]{opacity:.4}
		.dgg-row[data-match=true] .dgg-subject{color:var(--dsw-alias-label-primary,#ececec)}
		.dgg-row[data-match=true] .dgg-subject mark,.dgg-row[data-match=true] .dgg-meta mark{background:color-mix(in srgb,var(--dgg-accent) 35%,transparent);color:inherit;border-radius:2px}
		.dgg-graph{flex:none;display:block}
		.dgg-content{display:flex;flex-direction:column;justify-content:center;gap:2px;min-width:0;flex:1;height:100%}
		.dgg-line1{display:flex;align-items:center;gap:6px;min-width:0}
		.dgg-subject{min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-secondary,#c9c9c9);font-weight:500}
		.dgg-row[data-selected=true] .dgg-subject{color:var(--dsw-alias-label-primary,#ececec)}
		.dgg-refs{display:inline-flex;gap:4px;flex:none;max-width:50%;overflow:hidden}
		.dgg-ref{display:inline-block;height:16px;padding:0 6px;border-radius:999px;font-size:10px;line-height:16px;white-space:nowrap;border:.5px solid transparent}
		.dgg-ref[data-kind=branch]{border-color:color-mix(in srgb,var(--dgg-accent) 60%,transparent);color:var(--dgg-accent)}
		.dgg-ref[data-kind=head]{background:color-mix(in srgb,var(--dgg-accent) 22%,transparent);border-color:transparent;color:var(--dsw-alias-label-primary,#ececec);font-weight:600}
		.dgg-ref[data-kind=remote]{border-color:var(--dgg-line);color:var(--dgg-muted)}
		.dgg-ref[data-kind=tag]{border-color:color-mix(in srgb,var(--dgg-warn) 60%,transparent);color:var(--dgg-warn)}
		.dgg-meta{color:var(--dgg-muted);font-size:11px;line-height:15px;font-variant-numeric:tabular-nums;display:flex;gap:6px;min-width:0;overflow:hidden}
		.dgg-hash{color:var(--dsw-alias-label-secondary,#c9c9c9)}
		.dgg-meta span{overflow:hidden;text-overflow:ellipsis}
		.dgg-more{display:flex;justify-content:center;padding:8px 0 12px}
		.dgg-more .dgg-btn{border-color:var(--dgg-line)}
		.dgg-drawer{flex:none;display:flex;flex-direction:column;max-height:45%;min-height:0;border-top:.5px solid var(--dgg-line);background:var(--dsw-alias-bg-layer-1,transparent);z-index:3}
		.dgg-drawerHead{display:flex;align-items:flex-start;gap:8px;padding:8px 8px 4px;min-width:0}
		.dgg-drawerTitle{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
		.dgg-drawerSubject{color:var(--dsw-alias-label-primary,#ececec);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
		.dgg-drawerGrid{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:2px 12px;padding:2px 8px 6px;font-size:11px;line-height:16px;color:var(--dgg-muted);font-variant-numeric:tabular-nums}
		.dgg-drawerGrid dd{margin:0;color:var(--dsw-alias-label-secondary,#c9c9c9);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
		.dgg-drawerGrid dt{white-space:nowrap}
		.dgg-parentLink{border:none;background:none;padding:0;color:var(--dgg-accent);font:inherit;cursor:pointer;margin-right:6px}
		.dgg-files{flex:1;min-height:0;overflow:auto;border-top:.5px solid var(--dgg-line);padding:4px 8px;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2,#555);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2,#666)}
		.dgg-file{display:grid;grid-template-columns:minmax(0,1fr) 48px 48px 90px;align-items:center;gap:8px;height:22px;font-size:11px;line-height:16px;font-variant-numeric:tabular-nums}
		.dgg-filePath{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary,#c9c9c9)}
		.dgg-add{color:var(--dgg-ok);text-align:right}
		.dgg-del{color:var(--dgg-bad);text-align:right}
		.dgg-fileBar{position:relative;height:5px;border-radius:3px;background:var(--dgg-hover);overflow:hidden}
		.dgg-fileBar i{position:absolute;top:0;bottom:0;border-radius:inherit}
		.dgg-fileBar i[data-side=add]{left:0;background:var(--dgg-ok)}
		.dgg-fileBar i[data-side=del]{right:0;background:var(--dgg-bad)}
		.dgg-filesHead{display:flex;align-items:center;gap:8px;padding:2px 0 4px;font-size:11px;color:var(--dgg-muted);font-variant-numeric:tabular-nums}
		.dgg-filesHead b{font-weight:500;color:var(--dsw-alias-label-secondary,#c9c9c9)}
		.dgg-state{margin:auto;padding:40px 16px;text-align:center;color:var(--dgg-muted);font-size:12px;line-height:18px;width:100%;box-sizing:border-box}
		.dgg-stateTitle{color:var(--dsw-alias-label-secondary,#c9c9c9);font-size:13px;margin-bottom:4px}
		.dgg-stateHint{max-width:520px;margin:0 auto 4px;color:var(--dgg-muted);font-size:12px;line-height:18px}
		.dgg-ctaWrap{display:flex;flex-direction:column;align-items:center;margin-top:12px}
		.dgg-state .dgg-btn{border-color:var(--dgg-line)}
		.dgg-state .dgg-actions .dgg-btn{margin-top:0}
		/* Every icon except the lane graph (which carries its own size) is 14px. */
		.dgg-root svg:not(.dgg-graph){width:14px;height:14px;flex:none}
		.dgg-picks{display:flex;flex-direction:column;align-items:stretch;gap:4px;width:min(520px,100%);max-height:280px;overflow:auto;margin:12px auto 0;text-align:left;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2,#555);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2,#666)}
		.dgg-pick{display:flex;align-items:center;gap:8px;min-width:0;height:32px;padding:0 10px;border:.5px solid var(--dgg-line);border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,#c9c9c9);font:inherit;font-size:12px;white-space:nowrap;cursor:pointer;flex:none}
		.dgg-pick:hover{background:var(--dgg-hover);color:var(--dsw-alias-label-primary,#ececec)}
		.dgg-pickName{flex:none;font-weight:500;color:var(--dsw-alias-label-primary,#ececec)}
		.dgg-pickPath{min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--dgg-muted);margin-left:auto;padding-left:8px}
		/* 78% accent + black keeps white text at 4.9:1 (the raw accent is 3.2:1). */
		.dgg-cta{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border:.5px solid transparent;border-radius:var(--dsw-radius-sm,6px);background:color-mix(in srgb,var(--dgg-accent) 78%,#000);color:#fff;font:inherit;font-size:12px;font-weight:500;white-space:nowrap;cursor:pointer}
		.dgg-cta:hover:not(:disabled){filter:brightness(1.1)}
		.dgg-cta:disabled{opacity:.5;cursor:default}
		.dgg-cta:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dgg-accent));outline-offset:2px}
		.dgg-ctaHint{display:block;margin-top:8px;color:var(--dgg-muted);font-size:11px;line-height:16px}
		.dgg-ctaRow{display:flex;flex-wrap:wrap;justify-content:center;gap:8px}
		.dgg-ctaSecondary{background:transparent;border-color:var(--dgg-line);color:var(--dsw-alias-label-primary,#ececec);font-weight:400}
		.dgg-ctaSecondary:hover:not(:disabled){background:var(--dgg-hover);filter:none}
		.dgg-note{display:inline-flex;align-items:center;gap:8px;margin-top:12px;padding:4px 10px;border-radius:var(--dsw-radius-sm,6px);background:color-mix(in srgb,var(--dgg-ok) 18%,transparent);color:var(--dsw-alias-label-secondary,#c9c9c9);font-size:12px}
		.dgg-note[data-tone=warn]{background:color-mix(in srgb,var(--dgg-warn) 20%,transparent)}
		.dgg-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:12px}
		@container (max-width:560px){.dgg-repoInside{display:none}.dgg-refs{max-width:35%}.dgg-file{grid-template-columns:minmax(0,1fr) 40px 40px}.dgg-fileBar{display:none}}
		`.replaceAll(/^\t\t/gm, "");

		const STYLE_ID = "dsh-git-graph";
		function ensureStyle() {
			if (typeof document === "undefined") return;
			if (document.querySelector('style[data-plugin-css="' + STYLE_ID + '"]') !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = NS;
			tag.dataset.pluginCss = STYLE_ID;
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		function removeStyle() {
			if (typeof document === "undefined") return;
			document.querySelector('style[data-plugin-css="' + STYLE_ID + '"]')?.remove();
		}

		/* ---------------------------------------------------------------- */
		/* locale                                                            */
		/* ---------------------------------------------------------------- */

		const zh = {
			"view.label": "Git 树",
			"toolbar.search": "搜索提交信息、作者或哈希",
			"toolbar.refresh": "刷新",
			"toolbar.all": "全部",
			"toolbar.clearRepo": "改用当前目录",
			"status.clean": "工作区干净",
			"status.changes": "{total} 个改动",
			"status.detail": "{modified} 修改 · {added} 新增 · {deleted} 删除 · {renamed} 重命名 · {untracked} 未跟踪",
			"status.conflicted": "{n} 个冲突",
			"status.detached": "HEAD 游离",
			"status.at": "@ {hash}",
			"status.inside": "当前目录",
			"row.more": "加载更早的 {n} 条",
			"row.loadingMore": "加载中…",
			"row.loaded": "已显示 {n} 条提交",
			"drawer.copy": "复制哈希",
			"drawer.copied": "已复制",
			"drawer.copyFailed": "复制失败",
			"drawer.close": "关闭",
			"drawer.author": "作者",
			"drawer.authored": "作者时间",
			"drawer.committed": "提交时间",
			"drawer.refs": "引用",
			"drawer.parents": "父提交",
			"drawer.root": "（根提交）",
			"drawer.files": "改动 {files} 个文件 · +{added} −{deleted}",
			"drawer.noFiles": "这次提交没有文件改动（或与第一个父提交相同）",
			"drawer.binary": "二进制",
			"drawer.message": "提交说明",
			"state.loading": "正在读取提交历史…",
			"state.emptyRepo": "仓库还没有提交",
			"state.noMatch": "没有匹配「{query}」的提交",
			"state.notRepo": "当前目录不是 Git 仓库",
			"state.notRepoHint": "选择下面的一个仓库查看，或者让 Agent 在当前目录建立一个。",
			"state.discovering": "正在查找子目录中的仓库…",
			"state.noneFound": "没有在子目录里找到仓库；可以让 Agent 在当前目录建立一个。",
			"state.found": "发现的仓库",
			"cta.init": "建立 Git 仓库",
			"cta.firstCommit": "完成首次提交",
			"cta.here": "填入本会话",
			"cta.new": "新建会话并填入",
			"cta.hint": "两种方式都只把提示词放进输入框（不会自动发送）：发送后让 Agent 执行，完成后回到这里会自动刷新。",
			"cta.filledHere": "提示词已填入本会话的输入框，发送即可。",
			"cta.filledNew": "已新建会话并填入提示词，发送即可。",
			"cta.clipboard": "没能放进输入框，提示词已复制到剪贴板，粘贴到输入框即可。",
			"prompt.init": "请把当前项目目录初始化为 Git 仓库：执行 git init（默认分支 main），创建合适的 .gitignore（至少包含 node_modules/、.DS_Store、*.log），把现有文件加入版本控制并完成一次初始提交，提交信息为「chore: initial commit」。完成后用 git status 和 git log --oneline 确认结果并告诉我。",
			"prompt.firstCommit": "当前仓库已经初始化但还没有任何提交：请用 git status 查看状态，创建合适的 .gitignore（至少包含 node_modules/、.DS_Store、*.log），把现有文件加入版本控制并完成首次提交，提交信息为「chore: initial commit」。完成后用 git log --oneline 确认并告诉我。",
			"state.retry": "重试",
			"state.crash": "Git 树视图出错了：{message}",
			"error.NO_PROJECT": "当前会话没有项目目录。",
			"error.INVALID_REPO": "所选仓库路径无效。",
			"error.INVALID_REF": "所选分支不存在。",
			"error.NOT_FOUND": "找不到这个提交。",
			"error.GIT_MISSING": "未找到 git 可执行文件，请先安装 git。",
			"error.GIT_TIMEOUT": "git 执行超时，仓库可能过大；可在插件配置调高 timeoutMs。",
			"error.GIT_DUBIOUS": "git 拒绝访问该目录（所有者不一致）；可在终端执行 git config --global --add safe.directory <路径>。",
			"error.INVALID_REQUEST": "请求无效。",
			"error.FORBIDDEN": "请求被拒绝（非同源）。",
			"error.generic": "读取失败：{message}",
		};
		const en = {
			"view.label": "Git Tree",
			"toolbar.search": "Search messages, authors or hashes",
			"toolbar.refresh": "Refresh",
			"toolbar.all": "All",
			"toolbar.clearRepo": "Use current folder",
			"status.clean": "working tree clean",
			"status.changes": "{total} changed",
			"status.detail": "{modified} modified · {added} added · {deleted} deleted · {renamed} renamed · {untracked} untracked",
			"status.conflicted": "{n} conflicts",
			"status.detached": "detached HEAD",
			"status.at": "@ {hash}",
			"status.inside": "this folder",
			"row.more": "Load {n} older commits",
			"row.loadingMore": "Loading…",
			"row.loaded": "{n} commits shown",
			"drawer.copy": "Copy hash",
			"drawer.copied": "Copied",
			"drawer.copyFailed": "Copy failed",
			"drawer.close": "Close",
			"drawer.author": "Author",
			"drawer.authored": "Authored",
			"drawer.committed": "Committed",
			"drawer.refs": "Refs",
			"drawer.parents": "Parents",
			"drawer.root": "(root commit)",
			"drawer.files": "{files} files · +{added} −{deleted}",
			"drawer.noFiles": "No file changes in this commit (or identical to its first parent)",
			"drawer.binary": "binary",
			"drawer.message": "Message",
			"state.loading": "Reading the commit history…",
			"state.emptyRepo": "No commits yet",
			"state.noMatch": "No commits match “{query}”",
			"state.notRepo": "This folder is not a Git repository",
			"state.notRepoHint": "Pick one of the repositories below, or have the Agent create one in this folder.",
			"state.discovering": "Looking for repositories in subfolders…",
			"state.noneFound": "No repositories found in subfolders; the Agent can create one here.",
			"state.found": "Repositories found",
			"cta.init": "Create a Git repository",
			"cta.firstCommit": "Make the first commit",
			"cta.here": "Fill this session",
			"cta.new": "New session",
			"cta.hint": "Both only stage the prompt in the composer (nothing is sent); send it to have the Agent run it, then come back — this view refreshes itself.",
			"cta.filledHere": "Prompt filled into this session's composer — send it when ready.",
			"cta.filledNew": "New session opened with the prompt — send it when ready.",
			"cta.clipboard": "The composer could not be reached; the prompt was copied to the clipboard instead.",
			"prompt.init": "Please turn the current project directory into a Git repository: run git init (default branch main), create a sensible .gitignore (at least node_modules/, .DS_Store and *.log), add the existing files and make an initial commit titled \"chore: initial commit\". Confirm with git status and git log --oneline and tell me the result.",
			"prompt.firstCommit": "This repository is initialized but has no commits yet: check git status, create a sensible .gitignore (at least node_modules/, .DS_Store and *.log), add the existing files and make the first commit titled \"chore: initial commit\". Confirm with git log --oneline and tell me.",
			"state.retry": "Retry",
			"state.crash": "The Git tree view crashed: {message}",
			"error.NO_PROJECT": "This session has no project directory.",
			"error.INVALID_REPO": "The chosen repository path is invalid.",
			"error.INVALID_REF": "That branch does not exist.",
			"error.NOT_FOUND": "Commit not found.",
			"error.GIT_MISSING": "git was not found; install it first.",
			"error.GIT_TIMEOUT": "git timed out; the repository may be huge — raise timeoutMs in the plugin config.",
			"error.GIT_DUBIOUS": "git refuses this directory (dubious ownership); run git config --global --add safe.directory <path>.",
			"error.INVALID_REQUEST": "Invalid request.",
			"error.FORBIDDEN": "Request refused (not same-origin).",
			"error.generic": "Failed to read: {message}",
		};

		function fill(text, slots) {
			if (!slots) return text;
			let out = text;
			for (const [name, value] of Object.entries(slots)) out = out.split("{" + name + "}").join(String(value));
			return out;
		}
		function activeTable() {
			try {
				return typeof navigator !== "undefined" && String(navigator.language ?? "").toLowerCase().startsWith("zh") ? zh : en;
			} catch {
				return zh;
			}
		}
		/** Slot translator when the dock provides one; unknown keys fall back to the embedded tables. */
		function translator(allT) {
			if (typeof allT === "function") {
				return (key, slots) => {
					try {
						const text = allT(key, slots);
						if (typeof text === "string" && text !== key) return text;
					} catch {
						// fall through to the embedded table
					}
					const table = activeTable();
					if (Object.hasOwn(table, key)) return fill(table[key], slots);
					return key;
				};
			}
			const table = activeTable();
			return (key, slots) => fill(Object.hasOwn(table, key) ? table[key] : Object.hasOwn(en, key) ? en[key] : key, slots);
		}
		const tr = translator(null);
		function errorText(error) {
			if (!error) return "";
			const code = typeof error?.code === "string" ? error.code : undefined;
			if (code !== undefined) {
				const key = "error." + code;
				const specific = tr(key, { message: error.message ?? "" });
				if (specific !== key) return specific;
			}
			return tr("error.generic", { message: error?.message ?? String(error) });
		}

		/* ---------------------------------------------------------------- */
		/* formatting and graph geometry (exported for tests)                */
		/* ---------------------------------------------------------------- */

		function fmtInt(value) {
			return Number.isFinite(value) ? Math.round(value).toLocaleString("en-US") : "—";
		}
		/** "3 分钟前" style; the absolute time stays in the tooltip. */
		function fmtRelative(seconds, now) {
			if (!Number.isFinite(seconds) || seconds <= 0) return "—";
			const delta = Math.max(0, Math.floor((now ?? Date.now()) / 1000) - seconds);
			const t = (key, n) => {
				const raw = tr(key);
				return raw.replace("{n}", String(n));
			};
			if (delta < 60) return t("rel.now", 0);
			if (delta < 3600) return t("rel.minute", Math.floor(delta / 60));
			if (delta < 86400) return t("rel.hour", Math.floor(delta / 3600));
			if (delta < 86400 * 30) return t("rel.day", Math.floor(delta / 86400));
			if (delta < 86400 * 365) return t("rel.month", Math.floor(delta / (86400 * 30)));
			return t("rel.year", Math.floor(delta / (86400 * 365)));
		}
		function fmtDateTime(seconds) {
			if (!Number.isFinite(seconds) || seconds <= 0) return "—";
			try {
				return new Intl.DateTimeFormat(undefined, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(seconds * 1000));
			} catch {
				return new Date(seconds * 1000).toISOString().slice(0, 16);
			}
		}
		Object.assign(zh, { "rel.now": "刚刚", "rel.minute": "{n} 分钟前", "rel.hour": "{n} 小时前", "rel.day": "{n} 天前", "rel.month": "{n} 个月前", "rel.year": "{n} 年前" });
		Object.assign(en, { "rel.now": "just now", "rel.minute": "{n} min ago", "rel.hour": "{n} h ago", "rel.day": "{n} d ago", "rel.month": "{n} mo ago", "rel.year": "{n} y ago" });

		const LANE_COLORS = ["#4d8dff", "#34d399", "#f59e0b", "#a78bfa", "#f472b6", "#22d3ee", "#fb7185", "#a3e635", "#fb923c", "#818cf8", "#2dd4bf", "#e879f9"];
		/** Stable colour per lane index. */
		function laneColor(lane) {
			return LANE_COLORS[((lane % LANE_COLORS.length) + LANE_COLORS.length) % LANE_COLORS.length];
		}
		const xOf = (lane) => PAD_X + lane * LANE_W + LANE_W / 2;
		/** Width of the graph column for a history with `lanes` lanes. */
		function graphWidth(lanes) {
			return PAD_X * 2 + Math.max(1, lanes) * LANE_W;
		}
		/** Round a number to 1 decimal for compact SVG paths. */
		const r1 = (n) => Math.round(n * 10) / 10;

		/**
		 * SVG path data for one row of the graph (height ROW_H, node at mid).
		 * @param row - the Host's `{ lane, pass, inEdges, outEdges }`.
		 * @returns `{ pass: [{lane, d}], inEdges: [{lane, d}], outEdges: [{color, d}] }`.
		 */
		function graphPaths(row) {
			const mid = ROW_H / 2;
			const nodeX = xOf(row.lane);
			const pass = [];
			const inEdges = [];
			const folding = new Set(row.inEdges.map((edge) => edge.from));
			for (const lane of row.pass) {
				const x = xOf(lane);
				if (folding.has(lane)) {
					const dir = Math.sign(nodeX - x) || 1;
					const bend = bendOf(nodeX - x);
					inEdges.push({ lane, d: `M${r1(x)} 0V${r1(mid - bend)}Q${r1(x)} ${r1(mid)} ${r1(x + dir * bend)} ${r1(mid)}H${r1(nodeX)}` });
				} else {
					pass.push({ lane, d: `M${r1(x)} 0V${ROW_H}` });
				}
			}
			const outEdges = [];
			for (const edge of row.outEdges) {
				if (edge.from === edge.to) {
					outEdges.push({ lane: edge.to, d: `M${r1(nodeX)} ${r1(mid)}V${ROW_H}` });
					continue;
				}
				const tx = xOf(edge.to);
				const bend = bendOf(tx - nodeX);
				outEdges.push({ lane: edge.to, d: `M${r1(nodeX)} ${r1(mid)}C${r1(nodeX)} ${r1(mid + bend)} ${r1(tx)} ${r1(ROW_H - bend)} ${r1(tx)} ${ROW_H}` });
			}
			return { pass, inEdges, outEdges };
		}

		/** Classify one `%D` decoration ("HEAD -> main", "origin/main", "tag: v1"). */
		function refKind(ref) {
			if (ref.startsWith("HEAD")) return "head";
			if (ref.startsWith("tag:")) return "tag";
			if (ref.includes("/")) return "remote";
			return "branch";
		}
		function refLabel(ref) {
			return ref.replace(/^HEAD -> /, "").replace(/^tag: /, "");
		}

		/**
		 * Commits whose subject, author or hash contains `query` (case-insensitive).
		 * @returns a Set of hashes, or null when the query is empty.
		 */
		function matchCommits(commits, query) {
			if (query === "") return null;
			const hits = new Set();
			for (const commit of commits) {
				if (commit.subject.toLowerCase().includes(query) || commit.author.toLowerCase().includes(query) || commit.hash.startsWith(query)) hits.add(commit.hash);
			}
			return hits;
		}

		/** Scale of the per-file bars: the largest change in the commit. */
		function fileScale(files) {
			let max = 0;
			for (const file of files) max = Math.max(max, (file.added ?? 0) + (file.deleted ?? 0));
			return max > 0 ? max : 1;
		}

		/* ---------------------------------------------------------------- */
		/* store                                                             */
		/* ---------------------------------------------------------------- */

		// Startup-transient statuses only (the route not registered yet, a
		// gateway hiccup); a 504 from our own timeout is final and shows at once.
		const RETRY_STATUS = new Set([404, 405, 502, 503]);
		const RETRY_DELAYS = [250, 500, 1000, 2000, 3000];
		const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
		async function request(body) {
			for (let attempt = 0; ; attempt += 1) {
				let response;
				try {
					response = await fetch(ROUTE, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
				} catch (failure) {
					if (attempt < RETRY_DELAYS.length) {
						await wait(RETRY_DELAYS[attempt]);
						continue;
					}
					throw failure;
				}
				if (RETRY_STATUS.has(response.status) && attempt < RETRY_DELAYS.length) {
					await wait(RETRY_DELAYS[attempt]);
					continue;
				}
				let envelope = null;
				try {
					envelope = await response.json();
				} catch {
					envelope = null;
				}
				if (envelope && envelope.ok === true) return envelope.value;
				const error = new Error(envelope?.error?.message ?? "HTTP " + String(response.status));
				error.code = envelope?.error?.code;
				error.details = envelope?.error?.details;
				throw error;
			}
		}

		const graphStore = { data: new Map(), inflight: new Map(), listeners: new Map(), latest: new Map() };
		const commitStore = new Map();
		const commitListeners = new Map();
		const EMPTY = Object.freeze({ value: null, error: null, loading: false });
		function emit(listeners, key) {
			for (const listener of listeners.get(key) ?? []) listener();
		}
		function graphKey(sessionId, repo, ref, limit) {
			return sessionId + "\u0000" + repo + "\u0000" + ref + "\u0000" + limit;
		}
		function loadGraph(key, body, prefix) {
			const running = graphStore.inflight.get(key);
			if (running !== undefined) return running;
			// A bigger page for the same history keeps the previous one on
			// screen while it loads, so "load more" never blanks the list.
			const carried = graphStore.data.get(key)?.value ?? (prefix !== undefined ? graphStore.latest.get(prefix) : undefined) ?? null;
			graphStore.data.set(key, { value: carried, error: null, loading: true });
			emit(graphStore.listeners, key);
			const run = request(body).then((value) => {
				graphStore.data.set(key, { value, error: null, loading: false });
				if (prefix !== undefined) graphStore.latest.set(prefix, value);
			}).catch((error) => {
				graphStore.data.set(key, { value: null, error, loading: false });
			}).finally(() => {
				graphStore.inflight.delete(key);
				emit(graphStore.listeners, key);
			});
			graphStore.inflight.set(key, run);
			return run;
		}
		/** One history page; a remount or a changed `repo`/`ref`/`limit` loads its own key. */
		function useGraph(sessionId, repo, ref, limit, nonce) {
			const key = typeof sessionId === "string" ? graphKey(sessionId, repo, ref, limit) : "";
			const read = useCallback(() => graphStore.data.get(key) ?? EMPTY, [key]);
			const prefix = sessionId + "\u0000" + repo + "\u0000" + ref;
			const sub = useCallback((listener) => {
				let set = graphStore.listeners.get(key);
				if (!set) {
					set = new Set();
					graphStore.listeners.set(key, set);
				}
				set.add(listener);
				return () => {
					set.delete(listener);
					if (set.size === 0) graphStore.listeners.delete(key);
				};
			}, [key]);
			const snapshot = useSyncExternalStore(sub, read, read);
			useEffect(() => {
				if (key === "") return;
				void loadGraph(key, { action: "graph", sessionId, repo: repo === "" ? undefined : repo, ref, limit }, prefix);
			}, [key, nonce, sessionId, repo, ref, limit, prefix]);
			return snapshot;
		}
		/** One commit's detail, cached by repo + hash; a remount re-reads from the cache. */
		function useCommit(sessionId, repo, hash) {
			const key = repo + "\u0000" + hash;
			const read = useCallback(() => commitStore.get(key) ?? EMPTY, [key]);
			const sub = useCallback((listener) => {
				let set = commitListeners.get(key);
				if (!set) {
					set = new Set();
					commitListeners.set(key, set);
				}
				set.add(listener);
				return () => {
					set.delete(listener);
					if (set.size === 0) commitListeners.delete(key);
				};
			}, [key]);
			const snapshot = useSyncExternalStore(sub, read, read);
			useEffect(() => {
				if (hash === null || commitStore.has(key)) return;
				commitStore.set(key, { value: null, error: null, loading: true });
				emit(commitListeners, key);
				void request({ action: "commit", sessionId, repo: repo === "" ? undefined : repo, hash }).then((value) => {
					commitStore.set(key, { value, error: null, loading: false });
				}).catch((error) => {
					commitStore.set(key, { value: null, error, loading: false });
				}).finally(() => emit(commitListeners, key));
			}, [key, hash, sessionId, repo]);
			return snapshot;
		}

		/* ---------------------------------------------------------------- */
		/* icons                                                             */
		/* ---------------------------------------------------------------- */

		function svg(paths, viewBox) {
			return h("svg", { viewBox: viewBox ?? "0 0 16 16", "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" }, ...paths);
		}
		const IconSearch = () => svg([h("circle", { cx: "7", cy: "7", r: "4", key: "c" }), h("path", { d: "M10 10l3.5 3.5", key: "p" })]);
		const IconRefresh = () => svg([h("path", { d: "M13 8a5 5 0 1 1-1.5-3.5", key: "a" }), h("path", { d: "M13 3v3h-3", key: "b" })]);
		const IconBranch = () => svg([h("circle", { cx: "4.5", cy: "4", r: "2", key: "a" }), h("circle", { cx: "4.5", cy: "12", r: "2", key: "b" }), h("circle", { cx: "11.5", cy: "6", r: "2", key: "c" }), h("path", { d: "M4.5 6v4M11.5 8c0 2.5-3 2-5.5 3.5", key: "d" })]);
		const IconClose = () => svg([h("path", { d: "M4 4l8 8M12 4l-8 8", key: "a" })]);
		const IconCopy = () => svg([h("rect", { x: "5", y: "5", width: "8", height: "8", rx: "1.5", key: "a" }), h("path", { d: "M11 5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5.5A1.5 1.5 0 0 0 4 11h1", key: "b" })]);

		/* ---------------------------------------------------------------- */
		/* components                                                        */
		/* ---------------------------------------------------------------- */

		function StateCard({ title, hint, children, action }) {
			return h("div", { className: "dgg-state", role: "status", "data-dgg-state": "" }, h("div", { className: "dgg-stateTitle" }, title), hint ? h("div", { className: "dgg-stateHint" }, hint) : null, children, action ?? null);
		}

		function StatusStrip({ status, headShort }) {
			if (status === undefined || status === null) return null;
			const tone = status.conflicted > 0 ? "conflict" : status.total > 0 ? "dirty" : "clean";
			const branch = status.detached ? tr("status.detached") : status.branch ?? "—";
			const parts = [
				h("span", { key: "b" }, h("b", null, branch), status.detached && headShort ? " " + tr("status.at", { hash: headShort }) : ""),
				status.upstream ? h("span", { key: "t" }, status.ahead > 0 ? h("span", { className: "up", key: "a" }, "↑" + status.ahead) : null, status.behind > 0 ? h("span", { className: "down", key: "d" }, "↓" + status.behind) : null, status.ahead === 0 && status.behind === 0 ? "=" : null) : null,
				h("span", { key: "s" }, status.total > 0 ? tr("status.changes", { total: fmtInt(status.total) }) : tr("status.clean")),
			];
			const detail = status.total > 0 ? tr("status.detail", status) + (status.conflicted > 0 ? " · " + tr("status.conflicted", { n: status.conflicted }) : "") : "";
			return h("span", { className: "dgg-status", "data-dgg-status": tone, title: detail }, h("span", { className: "dgg-dot", "data-tone": tone }), ...parts);
		}

		function Toolbar({ repo, status, query, onQuery, busy, onRefresh, onClearRepo }) {
			return h("div", { className: "dgg-toolbar", role: "toolbar", "data-dgg-toolbar": "" },
				h("span", { className: "dgg-repo", title: repo.toplevel }, h(IconBranch), h("span", { className: "dgg-repoName" }, repo.name),
					repo.inside !== "" ? h("span", { className: "dgg-repoInside", title: repo.inside }, "· " + tr("status.inside") + " " + repo.inside) : null),
				h(StatusStrip, { status, headShort: repo.headShort }),
				h("span", { className: "dgg-spacer" }),
				h("label", { className: "dgg-search" }, h(IconSearch), h("input", { type: "search", value: query, placeholder: tr("toolbar.search"), onChange: (e) => onQuery(e.target.value), "aria-label": tr("toolbar.search") })),
				repo.rel !== "" ? h("button", { type: "button", className: "dgg-btn", onClick: onClearRepo, title: tr("toolbar.clearRepo") }, tr("toolbar.clearRepo")) : null,
				h("button", { type: "button", className: "dgg-btn", onClick: onRefresh, disabled: busy, title: tr("toolbar.refresh") }, h(IconRefresh), tr("toolbar.refresh")));
		}

		function BranchChips({ branches, ref, onRef }) {
			if (branches === undefined) return null;
			const heads = branches.filter((b) => !b.name.includes("/"));
			const remotes = branches.filter((b) => b.name.includes("/"));
			const chip = (b) => h("button", {
				key: b.name, type: "button", className: "dgg-chip", "aria-pressed": ref === b.name, "data-remote": b.name.includes("/"), "data-dgg-chip": b.name,
				title: b.upstream ? b.name + " → " + b.upstream + (b.track ? " " + b.track : "") : b.name, onClick: () => onRef(b.name),
			}, b.head ? h("span", { className: "dgg-chipHead", key: "h" }) : null, b.name, b.track && b.track !== "[gone]" ? h("span", { className: "dgg-chipTrack", key: "t" }, b.track.replace(/[\[\]]/g, "")) : null);
			return h("div", { className: "dgg-chips", role: "tablist", "data-dgg-chips": "" },
				h("button", { type: "button", className: "dgg-chip", "aria-pressed": ref === ALL, onClick: () => onRef(ALL), "data-dgg-chip": ALL }, tr("toolbar.all")),
				...heads.map(chip), remotes.length > 0 ? h("span", { key: "sep", className: "dgg-chipTrack" }, "·") : null, ...remotes.map(chip));
		}

		/** Highlight the matched part of a text. */
		function mark(text, query) {
			if (query === "") return text;
			const lower = text.toLowerCase();
			const at = lower.indexOf(query);
			if (at < 0) return text;
			return [text.slice(0, at), h("mark", { key: "m" }, text.slice(at, at + query.length)), text.slice(at + query.length)];
		}

		function GraphCell({ row, selected }) {
			const width = graphWidth(row.pass.length ? Math.max(row.lane, ...row.pass, ...row.outEdges.map((e) => e.to)) + 1 : row.lane + 1);
			const paths = graphPaths(row);
			const line = (color, d, key) => h("path", { key, d, stroke: color, "stroke-width": 2, fill: "none", "stroke-linecap": "round" });
			return h("svg", { className: "dgg-graph", width, height: ROW_H, "aria-hidden": "true", "data-dgg-graph": "" },
				...paths.pass.map((p) => line(laneColor(p.lane), p.d, "p" + p.lane)),
				...paths.inEdges.map((p) => line(laneColor(p.lane), p.d, "i" + p.lane)),
				...paths.outEdges.map((p) => line(laneColor(p.lane), p.d, "o" + p.lane)),
				selected ? h("circle", { key: "ring", cx: xOf(row.lane), cy: ROW_H / 2, r: RING_R, fill: "none", stroke: laneColor(row.lane), "stroke-width": 1.5, opacity: 0.7 }) : null,
				h("circle", { key: "n", cx: xOf(row.lane), cy: ROW_H / 2, r: NODE_R, fill: laneColor(row.lane), stroke: "var(--dsw-alias-bg-layer-1,#1b1b1d)", "stroke-width": 2 }));
		}

		function CommitRow({ commit, lanes, selected, query, dim, onSelect }) {
			const width = graphWidth(lanes);
			const refs = commit.refs.slice(0, 4);
			return h("div", {
				className: "dgg-row", role: "row", tabIndex: 0, "data-selected": selected, "data-dim": dim, "data-match": dim === false && query !== "", "data-dgg-hash": commit.hash,
				title: commit.hash + "\n" + fmtDateTime(commit.time),
				onClick: () => onSelect(commit.hash),
				onKeyDown: (e) => {
					if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(commit.hash); }
					else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
						e.preventDefault();
						const rows = Array.from(e.currentTarget.parentElement?.querySelectorAll(".dgg-row") ?? []);
						const at = rows.indexOf(e.currentTarget) + (e.key === "ArrowDown" ? 1 : -1);
						rows[at]?.focus();
					} else if (e.key === "Escape") onSelect(null);
				},
				style: { paddingLeft: 0 },
			},
				h("span", { className: "dgg-graphWrap", style: { width: width + "px", flex: "none", display: "inline-flex" } }, h(GraphCell, { row: commit.row, selected })),
				h("span", { className: "dgg-content" },
					h("span", { className: "dgg-line1" },
						h("span", { className: "dgg-refs" }, ...refs.map((r) => h("span", { key: r, className: "dgg-ref", "data-kind": refKind(r), title: r }, refLabel(r)))),
						h("span", { className: "dgg-subject" }, mark(commit.subject, query))),
					h("span", { className: "dgg-meta" },
						h("span", { className: "dgg-hash" }, commit.hash.slice(0, 7)),
						h("span", null, mark(commit.author, query)),
						h("span", null, fmtRelative(commit.time)))));
		}

		/** Windowed list; `onEnd` fires once the last rows scroll into view. */
		function CommitList({ commits, lanes, selected, query, hits, firstHit, onSelect, more, onLoadMore, loadingMore }) {
			const bodyRef = useRef(null);
			const [scrollTop, setScrollTop] = useState(0);
			const [height, setHeight] = useState(600);
			// Bring the first hit to the middle of the viewport when the query changes.
			useEffect(() => {
				const el = bodyRef.current;
				if (el === null || firstHit < 0) return;
				el.scrollTop = Math.max(0, firstHit * ROW_H - height / 2);
			}, [firstHit, height]);
			useEffect(() => {
				const el = bodyRef.current;
				if (el === null || typeof ResizeObserver === "undefined") return;
				const observer = new ResizeObserver((entries) => {
					for (const entry of entries) setHeight(entry.contentRect.height);
				});
				observer.observe(el);
				return () => observer.disconnect();
			}, []);
			const onScroll = (e) => {
				setScrollTop(e.currentTarget.scrollTop);
				const el = e.currentTarget;
				if (more && !loadingMore && el.scrollTop + el.clientHeight >= el.scrollHeight - 240) onLoadMore();
			};
			const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
			const last = Math.min(commits.length, Math.ceil((scrollTop + height) / ROW_H) + OVERSCAN);
			const visible = commits.slice(first, last);
			const showMore = more && !loadingMore;
			return h("div", { className: "dgg-scroll", ref: bodyRef, role: "table", "aria-label": tr("view.label"), "data-dgg-list": "", onScroll },
				h("div", { style: { height: first * ROW_H + "px" } }),
				visible.map((commit) => h(CommitRow, { key: commit.hash, commit, lanes, selected, query, dim: hits !== null && !hits.has(commit.hash), onSelect })),
				h("div", { style: { height: Math.max(0, commits.length - last) * ROW_H + "px" } }),
				showMore ? h("div", { className: "dgg-more" }, h("button", { type: "button", className: "dgg-btn", onClick: onLoadMore, "data-dgg-more": "" }, tr("row.more", { n: LIMIT_STEP }))) : null,
				loadingMore ? h("div", { className: "dgg-more" }, h("span", { className: "dgg-meta" }, tr("row.loadingMore"))) : null);
		}

		function CommitDrawer({ sessionId, repo, hash, loaded, onClose, onSelect }) {
			const [note, setNote] = useState("");
			const detail = useCommit(sessionId, repo.rel, hash);
			const base = loaded.find((c) => c.hash === hash);
			useEffect(() => {
				const onKey = (e) => { if (e.key === "Escape") onClose(); };
				window.addEventListener("keydown", onKey);
				return () => window.removeEventListener("keydown", onKey);
			}, [onClose]);
			const copy = async () => {
				try {
					await navigator.clipboard.writeText(hash);
					setNote(tr("drawer.copied"));
				} catch {
					setNote(tr("drawer.copyFailed"));
				}
				setTimeout(() => setNote(""), 1500);
			};
			const value = detail.value;
			const commit = value?.commit ?? base;
			const files = value?.files ?? [];
			const scale = fileScale(files);
			const parents = commit?.parents ?? [];
			return h("div", { className: "dgg-drawer", role: "region", "aria-label": tr("view.label"), "data-dgg-drawer": "" },
				h("div", { className: "dgg-drawerHead" },
					h("div", { className: "dgg-drawerTitle" },
						h("span", { className: "dgg-drawerSubject", title: commit?.subject }, commit?.subject ?? hash),
						h("span", { className: "dgg-hash", style: { fontSize: "11px" } }, hash.slice(0, 12)),
						parents.length > 0 ? h("span", { className: "dgg-meta", style: { display: "flex" } }, h("span", { className: "dgg-hash", style: { color: "var(--dgg-muted)" } }, tr("drawer.parents")), ...parents.map((p) => h("button", { key: p, type: "button", className: "dgg-parentLink", onClick: () => onSelect(p), title: p }, p.slice(0, 7)))) : h("span", { className: "dgg-meta" }, tr("drawer.root"))),
					h("button", { type: "button", className: "dgg-btn", onClick: copy, title: tr("drawer.copy") }, h(IconCopy), note || tr("drawer.copy")),
					h("button", { type: "button", className: "dgg-btn", onClick: onClose, title: tr("drawer.close"), "aria-label": tr("drawer.close") }, h(IconClose))),
				value ? h("dl", { className: "dgg-drawerGrid" },
					h("dt", null, tr("drawer.author")), h("dd", { title: commit.email }, commit.author, " <", h("span", { className: "dgg-hash" }, commit.email), ">"),
					h("dt", null, tr("drawer.authored")), h("dd", null, fmtDateTime(commit.time)),
					h("dt", null, tr("drawer.committed")), h("dd", null, fmtDateTime(commit.commitTime)),
					commit.refs.length > 0 ? h("dt", { key: "rk" }, tr("drawer.refs")) : null, commit.refs.length > 0 ? h("dd", { key: "rv" }, commit.refs.join(",  ")) : null)
					: null,
				value ? h("div", { className: "dgg-files", "data-dgg-files": files.length },
					h("div", { className: "dgg-filesHead" }, h("b", null, tr("drawer.files", { files: fmtInt(files.length), added: fmtInt(value.added), deleted: fmtInt(value.deleted) })),
						commit.body ? h("span", { className: "dgg-filePath", title: commit.body, style: { flex: "1 1 auto", minWidth: 0 } }, commit.body.split("\n")[0]) : null),
					files.length === 0 ? h("div", { className: "dgg-filePath" }, tr("drawer.noFiles")) : null,
					...files.map((file) => h("div", { key: file.path, className: "dgg-file", "data-dgg-file": file.path, title: file.path },
						h("span", { className: "dgg-filePath" }, file.path),
						h("span", { className: "dgg-add" }, file.binary ? tr("drawer.binary") : "+" + fmtInt(file.added)),
						h("span", { className: "dgg-del" }, file.binary ? "" : "−" + fmtInt(file.deleted)),
						h("span", { className: "dgg-fileBar" },
							h("i", { "data-side": "add", style: { width: ((file.added ?? 0) / scale) * 50 + "%" } }),
							h("i", { "data-side": "del", style: { width: ((file.deleted ?? 0) / scale) * 50 + "%" } })))))
				: h("div", { className: "dgg-files" }, h("div", { className: "dgg-filePath" }, detail.error ? errorText(detail.error) : tr("state.loading"))));
		}

		/** Left-aligned, non-wrapping list of the repositories found below the Session directory. */
		function RepoChooser({ repos, onPick }) {
			return h("div", { className: "dgg-picks", role: "list", "aria-label": tr("state.found"), "data-dgg-picks": repos.length },
				...repos.map((r) => h("button", { key: r.rel, type: "button", className: "dgg-pick", role: "listitem", onClick: () => onPick(r.rel), "data-dgg-pick": r.rel, title: r.rel },
					h(IconBranch),
					h("span", { className: "dgg-pickName" }, r.name),
					r.rel !== r.name ? h("span", { className: "dgg-pickPath" }, r.rel) : null)));
		}

		/**
		 * Put a prompt into the Session's composer without sending it. Goes
		 * through the conversation input face (`setDraft` + `focus`); when that
		 * face is unavailable the prompt is copied to the clipboard instead.
		 * @returns `{ ok }` or `{ ok: false, clipboard }` for the note under the button.
		 */
		function fillDraft(ctx, sessionId, text) {
			try {
				const actx = ctx.sessions?.scope?.(sessionId);
				const conversation = actx?.get?.("conversation") ?? ctx.uiConversation;
				const input = conversation?.input?.for?.(actx ?? ctx);
				if (input === undefined || input === null || typeof input.setDraft !== "function") return { ok: false, clipboard: false };
				input.setDraft(text);
				try {
					input.focus?.();
				} catch {
					// Focusing is a nicety; the draft is already in place.
				}
				return { ok: true };
			} catch (error) {
				console.warn("[git-graph] composer draft failed:", error instanceof Error ? error.message : error);
				return { ok: false, clipboard: false };
			}
		}

		/**
		 * Open the Workspace's blank Session (creating one when none is reusable)
		 * with the prompt as its unsent draft — the shipped "New Session" path.
		 * @returns `{ ok }` or `{ ok: false }` when the workspace service is absent.
		 */
		function startSessionWithDraft(ctx, text) {
			try {
				const workspace = ctx.uiWorkspace;
				if (workspace === undefined || workspace === null || typeof workspace.startSession !== "function") return { ok: false };
				workspace.startSession(undefined, { prompt: text, whenDraftExists: "append" });
				return { ok: true };
			} catch (error) {
				console.warn("[git-graph] new session failed:", error instanceof Error ? error.message : error);
				return { ok: false };
			}
		}

		/**
		 * The "let the Agent do it" buttons. Both only stage the prompt: one
		 * fills the current Session's composer, the other opens a new Session
		 * with the prompt as its draft. When neither works the prompt is copied.
		 */
		function PromptCta({ prompt, fillDraft, startSession, onDone }) {
			const [note, setNote] = useState(null);
			const stage = async (kind) => {
				const face = kind === "here" ? fillDraft : startSession;
				const ok = typeof face === "function" ? (face(prompt) ?? { ok: false }).ok === true : false;
				if (!ok) {
					try {
						await navigator.clipboard.writeText(prompt);
					} catch {
						// fall through: the note names the outcome
					}
				}
				const value = ok ? (kind === "here" ? "filledHere" : "filledNew") : "clipboard";
				setNote(value);
				onDone?.(value, prompt);
			};
			return h("div", { className: "dgg-ctaWrap", "data-dgg-cta": "" },
				h("div", { className: "dgg-ctaRow" },
					h("button", { type: "button", className: "dgg-cta", onClick: () => stage("here"), title: prompt, "data-dgg-cta-button": "here" }, h(IconBranch), tr("cta.here")),
					h("button", { type: "button", className: "dgg-cta dgg-ctaSecondary", onClick: () => stage("new"), title: prompt, "data-dgg-cta-button": "new" }, h(IconBranch), tr("cta.new"))),
				h("span", { className: "dgg-ctaHint" }, tr("cta.hint")),
				note !== null ? h("span", { className: "dgg-note", "data-tone": note === "clipboard" ? "warn" : "ok", "data-dgg-note": note, role: "status" }, tr("cta." + note)) : null);
		}

		/* ---------------------------------------------------------------- */
		/* view state that survives tab switches                             */
		/* ---------------------------------------------------------------- */

		const uiStore = new Map();
		function useUiState(key) {
			const [ui, setUi] = useState(() => uiStore.get(key) ?? { repo: "", ref: ALL, limit: LIMIT_STEP, query: "", selected: null });
			const update = useCallback((patch) => {
				setUi((prev) => {
					const next = { ...prev, ...(typeof patch === "function" ? patch(prev) : patch) };
					uiStore.set(key, next);
					return next;
				});
			}, [key]);
			return [ui, update];
		}

		/** The view body. */
		function GitGraphInner(props) {
			const { sessionId } = props;
			const key = typeof sessionId === "string" ? sessionId : "";
			const [ui, update] = useUiState(key);
			const [nonce, setNonce] = useState(0);
			const { repo, ref, limit, query, selected } = ui;
			const { value, error, loading } = useGraph(sessionId, repo, ref, limit, nonce);
			const refresh = useCallback(() => setNonce((n) => n + 1), []);
			const q = query.trim().toLowerCase();
			const commits = useMemo(() => value?.commits ?? [], [value]);
			const hits = useMemo(() => matchCommits(commits, q), [commits, q]);
			// A search never removes rows: the lane lines must stay connected, so
			// misses are dimmed in place and the first hit is scrolled into view.
			const visible = commits;
			const firstHit = useMemo(() => (hits === null ? -1 : commits.findIndex((c) => hits.has(c.hash))), [commits, hits]);
			const headShort = value?.branches?.find((b) => b.head)?.short;
			const loadMore = useCallback(() => {
				if (limit >= LIMIT_MAX) return;
				update({ limit: Math.min(LIMIT_MAX, limit + LIMIT_STEP) });
			}, [limit, update]);
			const select = useCallback((hash) => update({ selected: hash }), [update]);

			const root = (children) => h("div", { className: "dgg-root", "data-conversation-composer-overlay": "", "data-dgg-view": "git-graph" }, children);
			if (value === null) {
				if (loading) return root([h(StateCard, { key: "s", title: tr("state.loading") })]);
				const repos = error?.details?.repos;
				const prompts = error?.details?.prompts ?? {};
				const actions = [
					h("button", { key: "r", type: "button", className: "dgg-btn", onClick: refresh }, tr("state.retry")),
					repo !== "" ? h("button", { key: "c", type: "button", className: "dgg-btn", onClick: () => update({ repo: "" }) }, tr("toolbar.clearRepo")) : null,
				];
				if (error?.code === "NOT_A_REPO") {
					// Not a repository: offer the repositories found below (if
					// any) and, always, the prompt that has the Agent create one.
					return root([h(StateCard, { key: "s", title: tr("state.notRepo"), hint: tr("state.notRepoHint") },
						repos === undefined ? tr("state.discovering") : h(RepoChooser, { repos, onPick: (rel) => update({ repo: rel }) }),
						repos !== undefined && repos.length === 0 ? h("div", { className: "dgg-ctaHint", style: { marginTop: 8 } }, tr("state.noneFound")) : null,
						h(PromptCta, { prompt: prompts.init ?? tr("prompt.init"), fillDraft: props.fillDraft, startSession: props.startSession }),
						h("div", { className: "dgg-actions" }, ...actions))]);
				}
				return root([h(StateCard, { key: "s", title: errorText(error), action: h("div", { className: "dgg-actions" }, ...actions) })]);
			}
			// The chosen repository is what THIS view asked for; the Host echoes it,
			// but the request is the source of truth (the drawer reuses it too).
			const repoInfo = { ...value.repo, rel: repo !== "" ? repo : value.repo.rel, headShort };
			return root([
				h(Toolbar, { key: "t", repo: repoInfo, status: value.status, query, onQuery: (v) => update({ query: v }), busy: loading, onRefresh: refresh, onClearRepo: () => update({ repo: "", selected: null }) }),
				h(BranchChips, { key: "c", branches: value.branches, ref, onRef: (r) => update({ ref: r }) }),
				h("div", { key: "m", className: "dgg-main" },
					h("div", { key: "b", className: "dgg-body" },
						commits.length === 0 ? h(StateCard, { title: tr("state.emptyRepo") },
							h(PromptCta, { prompt: value.prompts?.firstCommit ?? tr("prompt.firstCommit"), fillDraft: props.fillDraft, startSession: props.startSession }),
							h("div", { className: "dgg-actions" }, h("button", { type: "button", className: "dgg-btn", onClick: refresh }, tr("toolbar.refresh"))))
							: hits !== null && hits.size === 0 ? h(StateCard, { title: tr("state.noMatch", { query: q }) })
								: h(CommitList, { commits: visible, lanes: value.lanes, selected, query: q, hits, firstHit, onSelect: select, more: value.more && q === "", onLoadMore: loadMore, loadingMore: loading && commits.length > 0 })),
					selected !== null ? h(CommitDrawer, { key: "d", sessionId, repo: repoInfo, hash: selected, loaded: commits, onClose: () => select(null), onSelect: select }) : null),
			]);
		}

		function CrashCard({ error, onRetry }) {
			return h("div", { className: "dgg-root", "data-conversation-composer-overlay": "", "data-dgg-view": "git-graph", "data-dgg-crashed": "" },
				h(StateCard, { title: tr("state.crash", { message: error instanceof Error ? error.message : String(error) }), action: h("button", { type: "button", className: "dgg-btn", onClick: onRetry }, tr("state.retry")) }));
		}

		class ErrorBoundary extends Component {
			constructor(props) {
				super(props);
				this.state = { error: null };
			}
			static getDerivedStateFromError(error) {
				return { error };
			}
			componentDidCatch(error) {
				console.warn("[git-graph] view crashed:", error);
			}
			render() {
				if (this.state.error !== null) return h(CrashCard, { error: this.state.error, onRetry: () => this.setState({ error: null }) });
				return this.props.children;
			}
		}

		function GitGraphView(props) {
			return h(ErrorBoundary, null, h(GitGraphInner, props));
		}

		/* ---------------------------------------------------------------- */
		/* plugin                                                            */
		/* ---------------------------------------------------------------- */

		const inject = ["slots", "sessions", "uiConversation", "uiWorkspace"];

		function safeLabel() {
			try {
				return tr("view.label");
			} catch {
				return "Git Tree";
			}
		}

		function apply(ctx) {
			try {
				ensureStyle();
				ctx.effect(() => () => removeStyle(), "git-graph: styles");
			} catch (error) {
				console.warn("[git-graph] styles unavailable:", error instanceof Error ? error.message : error);
			}
			if (globalThis.__DSH_GIT_GRAPH_APPLIED__ === true) return;
			const slots = ctx?.slots;
			if (slots === undefined || slots === null || typeof slots.inject !== "function" || typeof slots.register !== "function") {
				console.warn("[git-graph] slot service unavailable; the view tab is not registered");
				return;
			}
			try {
				slots.inject("conversation.view", function* () {
					yield slots.register({
						name: "conversation.view", id: "git-graph", order: 30, label: safeLabel,
						// The composer face is bound per Session (queue-plus precedent);
						// the component only uses it for the "let the Agent do it" button.
						inject: (sessionId) => ({
							fillDraft: (text) => fillDraft(ctx, sessionId, text),
							startSession: (text) => startSessionWithDraft(ctx, text),
						}),
					}, GitGraphView);
				});
				globalThis.__DSH_GIT_GRAPH_APPLIED__ = true;
				ctx.effect(() => () => {
					globalThis.__DSH_GIT_GRAPH_APPLIED__ = false;
				}, "git-graph: release the apply guard");
			} catch (error) {
				console.warn("[git-graph] view registration failed; the app continues without the tab:", error instanceof Error ? error.message : error);
			}
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.BUILD = BUILD;
		exports.ROUTE = ROUTE;
		exports.GitGraphView = GitGraphView;
		exports.fmtRelative = fmtRelative;
		exports.fmtDateTime = fmtDateTime;
		exports.laneColor = laneColor;
		exports.graphWidth = graphWidth;
		exports.graphPaths = graphPaths;
		exports.refKind = refKind;
		exports.refLabel = refLabel;
		exports.matchCommits = matchCommits;
		exports.fillDraft = fillDraft;
		exports.startSessionWithDraft = startSessionWithDraft;
		exports.fileScale = fileScale;
		exports.translator = translator;
		exports.errorText = errorText;
		exports.LOCALES = { zh, en };
		exports.CONSTS = { ROW_H, LANE_W, LIMIT_STEP, LIMIT_MAX, ALL };
		return module.exports;
	},
});
