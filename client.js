/**
 * dsh-github-explorer — Client half.
 *
 * One sidebar entry (`sidebar.panellist`, id `github`) and the main panel it
 * opens (`main`, key `github`), beside the shipped Plugins and Automation
 * tasks pages. The page lists every GitHub repository the signed-in token can
 * reach — personal and organization-owned — with visibility, the viewer's
 * permission role, stars, forks, issues and the last push; a repository opens
 * a detail with the permission breakdown, repository facts and collaborators.
 *
 * Data: `POST /dsh-github-explorer` (exact webServer route, JSON, same-origin)
 * served by the Host half, which alone holds the token and talks to GitHub.
 * The page's CSP is `default-src 'none'`, so nothing remote is loaded: avatars
 * are initial glyphs and icons are inline SVG in `currentColor`.
 *
 * Skin follows the Plugin Manager page (the reference for management lists):
 * a centred 960px column, a head row that owns the macOS window drag, cards on
 * the page ground, and rows one hairline apart. Styles use `--dsw-alias-*`
 * tokens only, under the `dgh-` prefix.
 */
window.__ModuleLoader__.load({
	id: "dsh-github-explorer",
	factory: (require) => {
		// The Host's module loader calls `factory(require)` with no `module` /
		// `exports` in scope (the contract of every shipped bundle).
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");
		const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React;
		const h = React.createElement;

		const BUILD = "2026-12-18.01";
		const NS = "github-explorer";
		const ROUTE = "/dsh-github-explorer";
		/** The id shared by the sidebar entry and the main panel it opens. */
		const PANEL_ID = "github";
		/** After Plugins (0) and Automation tasks (10). */
		const PANEL_ORDER = 20;
		/** Background refetch while the page is open; the Host cache still applies. */
		const AUTO_REFRESH_MS = 5 * 60_000;
		const NOTICE_MS = 4000;

		/* ---------------------------------------------------------------- */
		/* styles                                                            */
		/* ---------------------------------------------------------------- */

		const CSS = `
.dgh-page{--dgh-inset:clamp(24px,4vw,48px);--dgh-top-inset:28px;display:flex;flex-direction:column;align-items:center;box-sizing:border-box;height:100%;min-height:0;padding:0 var(--dgh-inset);color:var(--dsw-alias-label-primary);font-size:var(--dsh-content-font-size,14px)}
.dgh-page>*{flex:none;width:100%;max-width:960px}
.dgh-head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:12px 16px;box-sizing:border-box;padding-top:var(--dgh-top-inset)}
[data-platform=darwin] .dgh-head{padding-top:calc(var(--dgh-top-inset) + var(--dsh-frame-top-clearance,0px))}
.dgh-heading{min-width:0;max-width:100%}
.dgh-title{margin:0;font-size:20px;font-weight:500;line-height:28px}
.dgh-intro{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:4px 0 0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);min-width:0}
.dgh-intro>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dgh-dot{width:3px;height:3px;border-radius:50%;background:var(--dsw-alias-label-caption);flex:none}
.dgh-toolbar{display:flex;flex:0 1 auto;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px;min-width:0;white-space:nowrap}
.dgh-body{flex:1;min-height:0;width:calc(100% + 2*var(--dgh-inset));max-width:none;margin-inline:calc(-1*var(--dgh-inset));display:flex;flex-direction:column;align-items:center;gap:24px;box-sizing:border-box;padding:24px var(--dgh-inset) 48px;overflow-x:hidden;overflow-y:auto;position:relative}
.dgh-body>*{flex:none;width:100%;max-width:960px;min-width:0}
@media (max-width:767px){.dgh-page{--dgh-inset:20px}}
.dgh-section{display:flex;flex-direction:column;gap:12px;min-width:0}
.dgh-sectionHead{display:flex;align-items:baseline;justify-content:space-between;gap:10px}
.dgh-sectionTitle{margin:0;font-size:14px;line-height:20px;font-weight:500}
.dgh-sectionMeta{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;white-space:nowrap}
.dgh-row2{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dgh-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;box-sizing:border-box;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap;text-decoration:none}
.dgh-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dgh-btn:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
.dgh-btn:disabled{opacity:.5;cursor:default}
.dgh-btn[data-variant=primary]{background:var(--dsw-alias-state-business-primary);border-color:transparent;color:#fff}
.dgh-btn[data-variant=primary]:hover:not(:disabled){background:var(--dsw-alias-state-business-primary);color:#fff;opacity:.9}
.dgh-btn[data-variant=danger]{color:var(--dsw-alias-state-error-primary)}
.dgh-btn[data-variant=danger]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}
.dgh-btn:focus-visible,.dgh-input:focus-visible,.dgh-select:focus-visible,.dgh-chip:focus-visible,.dgh-row:focus-visible,.dgh-copy:focus-visible,.dgh-link:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dgh-btn svg,.dgh-copy svg{width:14px;height:14px;flex:none}
.dgh-btn[aria-busy=true] svg{animation:dgh-spin 1s linear infinite}
@keyframes dgh-spin{to{transform:rotate(360deg)}}
.dgh-link{color:var(--dsw-alias-state-business-primary);text-decoration:none}
.dgh-link:hover{text-decoration:underline}
.dgh-input{box-sizing:border-box;flex:1 1 240px;min-width:0;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;font-size:13px}
.dgh-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.dgh-input[readonly]{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px}
.dgh-select{box-sizing:border-box;height:32px;max-width:100%;padding:0 8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;font-size:12px;cursor:pointer}
.dgh-card{display:flex;flex-direction:column;gap:12px;min-width:0;padding:20px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-bg-layer-1)}
.dgh-cardTitle{margin:0;font-size:16px;font-weight:500;line-height:24px}
.dgh-cardBody{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dgh-field{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.dgh-hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dgh-steps{margin:0;padding-inline-start:20px;display:flex;flex-direction:column;gap:4px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dgh-steps li{padding-inline-start:2px}
.dgh-steps li::marker{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dgh-facts{margin:0;min-width:0}
.dgh-facts>div{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:40px;padding:8px 2px;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.dgh-facts>div:last-child{border-bottom:0}
.dgh-facts dt{flex:none;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dgh-facts dd{min-width:0;margin:0;font-size:13px;line-height:20px;text-align:end;overflow-wrap:anywhere;display:flex;align-items:center;justify-content:flex-end;gap:6px}
.dgh-code{padding:2px 6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px;overflow-wrap:anywhere}
.dgh-copy{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;flex:none}
.dgh-copy:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dgh-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(124px,1fr));gap:8px}
.dgh-tile{display:flex;flex-direction:column;gap:2px;min-width:0;padding:12px 14px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1)}
.dgh-tileValue{font-size:22px;line-height:28px;font-weight:500;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dgh-tileLabel{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dgh-owners{display:flex;flex-wrap:wrap;gap:6px}
.dgh-chip{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;height:28px;max-width:100%;padding:0 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap}
.dgh-chip:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dgh-chip[aria-pressed=true]{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l3)}
.dgh-chipText{min-width:0;overflow:hidden;text-overflow:ellipsis}
.dgh-chipCount{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;flex:none}
.dgh-chip[aria-pressed=true] .dgh-chipCount{color:var(--dsw-alias-label-secondary)}
.dgh-swatch{width:8px;height:8px;border-radius:50%;background:var(--dgh-color,var(--dsw-alias-label-tertiary));flex:none}
.dgh-bar{display:flex;gap:2px;width:100%;height:8px;border-radius:999px;overflow:hidden;background:var(--dsw-alias-interactive-bg-hover)}
.dgh-barSeg{height:100%;background:var(--dgh-color,var(--dsw-alias-label-tertiary));min-width:2px}
.dgh-avatar{display:inline-flex;align-items:center;justify-content:center;flex:none;width:20px;height:20px;border-radius:50%;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:10px;font-weight:600;line-height:1;text-transform:uppercase;overflow:hidden}
.dgh-avatar[data-size=lg]{width:40px;height:40px;font-size:16px}
.dgh-filters{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.dgh-list{display:flex;flex-direction:column;margin:0 -8px;min-width:0}
.dgh-item{display:contents}
.dgh-item+.dgh-item .dgh-row{position:relative}
.dgh-item+.dgh-item .dgh-row::before{content:"";position:absolute;left:8px;right:8px;top:0;border-top:.5px solid var(--dsw-alias-border-l2);pointer-events:none}
@media (hover:hover){.dgh-row:hover{background:var(--dsw-alias-interactive-bg-hover)}.dgh-item+.dgh-item .dgh-row:hover::before{opacity:0}}
.dgh-row:active{background:var(--dsw-alias-interactive-bg-active)}
.dgh-row{display:flex;align-items:flex-start;gap:12px;width:100%;box-sizing:border-box;padding:12px 8px;border:0;border-radius:var(--dsw-radius-lg);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dgh-rowMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.dgh-rowTitle{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;min-width:0}
.dgh-rowName{font-size:14px;line-height:20px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.dgh-rowName span{color:var(--dsw-alias-label-secondary);font-weight:400}
.dgh-rowDesc{font-size:13px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-height:18px}
.dgh-rowMeta{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dgh-metaItem{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.dgh-langDot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-tertiary);flex:none}
.dgh-rowEnd{flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:6px;padding-top:1px}
.dgh-rowArrow{color:var(--dsw-alias-label-tertiary);width:14px;height:14px}
.dgh-badge{display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 7px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;font-size:11px;line-height:1;font-weight:500;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dgh-badge[data-kind=public]{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 40%,transparent)}
.dgh-badge[data-kind=private]{color:var(--dsw-alias-state-warn-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 40%,transparent)}
.dgh-badge[data-kind=internal]{color:var(--dsw-alias-state-business-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 40%,transparent)}
.dgh-badge[data-kind=admin]{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover);border-color:transparent}
.dgh-badge[data-kind=muted]{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-interactive-bg-hover);border-color:transparent}
.dgh-caps{display:flex;flex-wrap:wrap;gap:8px}
.dgh-cap{display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dgh-cap[data-on=true]{color:var(--dsw-alias-label-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,transparent);background:var(--dsw-alias-bg-layer-1)}
.dgh-capMark{color:var(--dsw-alias-label-tertiary);font-weight:600;width:12px;text-align:center}
.dgh-cap[data-on=true] .dgh-capMark{color:var(--dsw-alias-state-success-primary)}
.dgh-collabs{display:flex;flex-wrap:wrap;gap:8px}
.dgh-collab{display:inline-flex;align-items:center;gap:6px;max-width:100%;height:28px;padding:0 10px 0 4px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;font-size:12px;line-height:1;color:var(--dsw-alias-label-secondary)}
.dgh-collab>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dgh-collab .dgh-badge{height:16px;padding:0 6px}
.dgh-topics{display:flex;flex-wrap:wrap;gap:6px}
.dgh-topics .dgh-badge{font-weight:400}
.dgh-detailHead{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
.dgh-detailTitle{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:0;font-size:20px;font-weight:500;line-height:28px;min-width:0}
.dgh-detailTitle span{color:var(--dsw-alias-label-secondary);font-weight:400}
.dgh-detailDesc{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dgh-notice{display:flex;align-items:flex-start;gap:8px;box-sizing:border-box;padding:12px 14px;border:.5px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 18%,transparent);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-interactive-bg-hover-danger);font-size:13px;line-height:20px}
.dgh-noticeBody{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}
.dgh-noticeText{margin:0;overflow-wrap:anywhere}
.dgh-notice[data-kind=warn]{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 30%,transparent);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}
.dgh-notice[data-kind=ok]{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 30%,transparent);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}
.dgh-status{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}
.dgh-srOnly{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.dgh-statusWrap{display:flex;align-items:center;gap:8px;min-height:160px;justify-content:center}
.dgh-skel{background:var(--dsw-alias-bg-skeleton);border-radius:6px;animation:dgh-pulse 1.6s ease-in-out infinite}
@keyframes dgh-pulse{0%,100%{opacity:1}50%{opacity:.45}}
.dgh-skelBar{height:14px;margin:12px 0}
.dgh-empty{padding:40px 16px;text-align:center;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary);border:.5px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xl)}
@media (prefers-reduced-motion:reduce){.dgh-skel,.dgh-btn[aria-busy=true] svg{animation:none}}
`.replaceAll(/^\t\t/gm, "");

		function ensureStyle() {
			if (typeof document === "undefined") return;
			if (document.querySelector('style[data-plugin-css="dsh-github-explorer"]') !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = NS;
			tag.dataset.pluginCss = "dsh-github-explorer";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}

		function removeStyle() {
			if (typeof document === "undefined") return;
			document.querySelector('style[data-plugin-css="dsh-github-explorer"]')?.remove();
		}

		/* ---------------------------------------------------------------- */
		/* locale                                                            */
		/* ---------------------------------------------------------------- */

		const zh = {
			"panel": "GitHub",
			"page.title": "GitHub 仓库",
			"page.intro": "个人与组织仓库、可见性与你的权限",
			"toolbar.token": "令牌",
			"toolbar.refresh": "刷新",
			"toolbar.openGithub": "GitHub 主页",
			"setup.title": "连接 GitHub",
			"setup.body": "生成一个 classic 个人访问令牌（GitHub 只显示一次，请立即复制）：",
			"setup.createToken": "打开生成页面",
			"setup.placeholder": "ghp_… 或 github_pat_…",
			"setup.save": "保存并连接",
			"setup.hint": "也可以直接设置环境变量 {ref}。",
			"status.configured": "已连接 · 来源：{source}",
			"status.notConfigured": "尚未配置令牌",
			"status.lastFetch": "{time}更新",
			"token.title": "GitHub 令牌",
			"token.connected": "当前令牌 {masked}，保存在凭据存储（来源：{source}）。",
			"token.new": "新令牌",
			"token.replace": "保存新令牌",
			"token.remove": "断开连接",
			"token.removeConfirm": "确认断开？将删除已保存的令牌",
			"token.cancel": "取消",
			"token.close": "关闭",
			"token.saved": "已连接到 GitHub",
			"token.removed": "已断开连接",
			"stats.total": "仓库",
			"stats.public": "公开",
			"stats.private": "私有",
			"stats.internal": "内部",
			"stats.orgs": "组织",
			"stats.stars": "Stars",
			"stats.forks": "Forks",
			"owners.all": "全部",
			"owners.personal": "个人",
			"owners.title": "所有者",
			"owners.repositories": "{count} 个仓库",
			"filter.search": "搜索名称、描述或主题",
			"filter.visibility.all": "全部可见性",
			"filter.visibility.public": "公开",
			"filter.visibility.private": "私有",
			"filter.visibility.internal": "内部",
			"filter.visibility.label": "按可见性筛选",
			"filter.sort.updated": "最近推送",
			"filter.sort.stars": "Stars 最多",
			"filter.sort.name": "名称",
			"filter.sort.label": "排序方式",
			"filter.count": "显示 {shown} 个，共 {total} 个仓库",
			"filter.empty": "没有匹配的仓库",
			"list.empty": "没有可显示的仓库",
			"list.label": "仓库列表",
			"visibility.public": "Public",
			"visibility.private": "Private",
			"visibility.internal": "Internal",
			"role.admin": "Admin",
			"role.maintain": "Maintain",
			"role.write": "Write",
			"role.triage": "Triage",
			"role.read": "Read",
			"role.pull": "Pull",
			"role.none": "无权限",
			"repo.fork": "Fork",
			"repo.archived": "已归档",
			"repo.template": "模板",
			"repo.stars": "{n} stars",
			"repo.forks": "{n} forks",
			"repo.issues": "{n} issues",
			"repo.issuesTitle": "Open issues（含 Pull Request）",
			"repo.pushed": "{time}推送",
			"repo.open": "在 GitHub 查看",
			"detail.back": "返回仓库列表",
			"detail.permissions": "你的权限",
			"detail.capabilities": "能力",
			"cap.yes": "有",
			"cap.no": "无",
			"detail.facts": "仓库信息",
			"fact.defaultBranch": "默认分支",
			"fact.license": "许可证",
			"fact.size": "大小",
			"fact.created": "创建时间",
			"fact.pushed": "最近推送",
			"fact.clone": "HTTPS 克隆",
			"fact.ssh": "SSH 克隆",
			"fact.topics": "主题",
			"fact.none": "无",
			"detail.collaborators": "协作者",
			"collaborator.team": "团队",
			"loading": "正在加载…",
			"error.AUTH_FAILED": "令牌无效或已过期，请重新设置。",
			"error.RATE_LIMITED": "已达到 GitHub API 速率限制，将在 {resetAt} 重置。",
			"error.NOT_CONFIGURED": "尚未配置 GitHub 令牌。",
			"error.CREDENTIALS_UNAVAILABLE": "Host 的凭据存储服务不可用，无法保存或移除令牌。",
			"error.INVALID_TOKEN": "令牌格式不正确：只能包含可见 ASCII 字符。",
			"error.NETWORK": "无法连接 GitHub API：{message}",
			"error.NOT_FOUND": "GitHub 找不到该资源。",
			"error.FORBIDDEN": "GitHub 拒绝了该请求：{message}",
			"error.generic": "请求失败：{message}",
			"warning.truncated": "仓库数量较多，仅显示前 {count} 个（{pages} 页）；可在插件配置中调高 maxPages。",
			"warning.collaboratorsNeedsWrite": "协作者列表只对拥有写入权限的仓库开放；你在此仓库只有读取或分诊权限。",
			"warning.collaboratorsFailed": "列出协作者需要该仓库的写入权限（组织仓库还需 read:org 范围），GitHub 拒绝了此请求。",
			"warning.collaboratorsTruncated": "协作者较多，仅显示前 {count} 个。",
			"rate": "API 配额 {remaining}/{limit}",
			"copy": "复制",
			"copied": "已复制",
			"copyFailed": "复制失败",
			"time.justNow": "刚刚",
			"time.minutesAgo": "{n} 分钟前",
			"time.hoursAgo": "{n} 小时前",
			"time.daysAgo": "{n} 天前",
			"time.weeksAgo": "{n} 周前",
			"time.monthsAgo": "{n} 个月前",
			"time.yearsAgo": "{n} 年前",
			"setup.step1": "打开 github.com/settings/tokens/new（右上角头像 → Settings → 左栏最底 Developer settings → Personal access tokens → Tokens (classic) → Generate new token (classic)）。",
			"setup.step2": "Note 随意填（如 dsh-github-explorer），Expiration 按需选择。",
			"setup.step3": "勾选 repo（读取私有仓库）；需要查看组织仓库的协作者时再勾选 read:org。",
			"setup.step4": "拉到底点 Generate token，复制以 ghp_ 开头的令牌，粘贴到下方。令牌存入 DSH 凭据存储，仅由本机 Host 用于调用 GitHub API。",
			"source.credential": "凭据存储",
			"source.store": "凭据存储",
			"source.env": "环境变量",
			"meta.description": "在左侧栏「插件」「自动化任务」旁新增 GitHub 面板：图形化浏览你能访问的个人仓库与组织仓库——可见性（公开/私有/内部）、你拥有的权限角色（Admin/Maintain/Write/Triage/Read）、Stars/Forks/Issues、主要语言与最近推送；按所有者筛选、搜索、排序，点开任一仓库可看权限明细、仓库信息与协作者及其角色。获取令牌（classic）：打开 github.com/settings/tokens/new（GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic)），勾选 repo（读取私有仓库）与 read:org（可选，查看组织仓库的协作者），拉到底点 Generate token，复制以 ghp_ 开头的令牌——只显示这一次。在面板里粘贴一次即可，存入 DSH 凭据存储（引用名 GITHUB_TOKEN，也可直接读取同名环境变量）。数据只在本机 Host 与 GitHub API 之间传输，列表缓存 60 秒。关闭插件会移除面板，不会删除已保存的令牌。",
		};

		const en = {
			"panel": "GitHub",
			"page.title": "GitHub repositories",
			"page.intro": "Personal and organization repositories, visibility, and your permissions",
			"toolbar.token": "Token",
			"toolbar.refresh": "Refresh",
			"toolbar.openGithub": "GitHub profile",
			"setup.title": "Connect to GitHub",
			"setup.body": "Create a classic personal access token (GitHub shows it once, so copy it right away):",
			"setup.createToken": "Open the token form",
			"setup.placeholder": "ghp_… or github_pat_…",
			"setup.save": "Save and connect",
			"setup.hint": "You can also set the {ref} environment variable.",
			"status.configured": "Connected · source: {source}",
			"status.notConfigured": "No token configured",
			"status.lastFetch": "Updated {time}",
			"token.title": "GitHub token",
			"token.connected": "Current token {masked}, kept in the credential store (source: {source}).",
			"token.new": "New token",
			"token.replace": "Save new token",
			"token.remove": "Disconnect",
			"token.removeConfirm": "Disconnect? The saved token is deleted",
			"token.cancel": "Cancel",
			"token.close": "Close",
			"token.saved": "Connected to GitHub",
			"token.removed": "Disconnected",
			"stats.total": "Repositories",
			"stats.public": "Public",
			"stats.private": "Private",
			"stats.internal": "Internal",
			"stats.orgs": "Organizations",
			"stats.stars": "Stars",
			"stats.forks": "Forks",
			"owners.all": "All",
			"owners.personal": "Personal",
			"owners.title": "Owners",
			"owners.repositories": "{count} repositories",
			"filter.search": "Search name, description, or topics",
			"filter.visibility.all": "Any visibility",
			"filter.visibility.public": "Public",
			"filter.visibility.private": "Private",
			"filter.visibility.internal": "Internal",
			"filter.visibility.label": "Filter by visibility",
			"filter.sort.updated": "Recently pushed",
			"filter.sort.stars": "Most stars",
			"filter.sort.name": "Name",
			"filter.sort.label": "Sort by",
			"filter.count": "Showing {shown} of {total} repositories",
			"filter.empty": "No repositories match",
			"list.empty": "No repositories to show",
			"list.label": "Repository list",
			"visibility.public": "Public",
			"visibility.private": "Private",
			"visibility.internal": "Internal",
			"role.admin": "Admin",
			"role.maintain": "Maintain",
			"role.write": "Write",
			"role.triage": "Triage",
			"role.read": "Read",
			"role.pull": "Pull",
			"role.none": "No access",
			"repo.fork": "Fork",
			"repo.archived": "Archived",
			"repo.template": "Template",
			"repo.stars": "{n} stars",
			"repo.forks": "{n} forks",
			"repo.issues": "{n} issues",
			"repo.issuesTitle": "Open issues (including pull requests)",
			"repo.pushed": "Pushed {time}",
			"repo.open": "View on GitHub",
			"detail.back": "Back to repositories",
			"detail.permissions": "Your permissions",
			"detail.capabilities": "Capabilities",
			"cap.yes": "Yes",
			"cap.no": "No",
			"detail.facts": "Repository facts",
			"fact.defaultBranch": "Default branch",
			"fact.license": "License",
			"fact.size": "Size",
			"fact.created": "Created",
			"fact.pushed": "Last push",
			"fact.clone": "HTTPS clone",
			"fact.ssh": "SSH clone",
			"fact.topics": "Topics",
			"fact.none": "None",
			"detail.collaborators": "Collaborators",
			"collaborator.team": "Team",
			"loading": "Loading…",
			"error.AUTH_FAILED": "The token is invalid or expired; set it again.",
			"error.RATE_LIMITED": "GitHub API rate limit reached; resets at {resetAt}.",
			"error.NOT_CONFIGURED": "No GitHub token is configured.",
			"error.CREDENTIALS_UNAVAILABLE": "The Host credential store is unavailable; the token cannot be saved or removed.",
			"error.INVALID_TOKEN": "The token is malformed: only visible ASCII characters are accepted.",
			"error.NETWORK": "Cannot reach the GitHub API: {message}",
			"error.NOT_FOUND": "GitHub could not find that resource.",
			"error.FORBIDDEN": "GitHub refused the request: {message}",
			"error.generic": "Request failed: {message}",
			"warning.truncated": "Many repositories: showing the first {count} ({pages} pages); raise maxPages in the plugin configuration to load more.",
			"warning.collaboratorsNeedsWrite": "Collaborators are listed only for repositories you can write to; you have read or triage access here.",
			"warning.collaboratorsFailed": "Listing collaborators needs write access to this repository (and the read:org scope for organization repositories); GitHub refused the request.",
			"warning.collaboratorsTruncated": "Many collaborators: showing the first {count}.",
			"rate": "API quota {remaining}/{limit}",
			"copy": "Copy",
			"copied": "Copied",
			"copyFailed": "Copy failed",
			"time.justNow": "just now",
			"time.minutesAgo": "{n} min ago",
			"time.hoursAgo": "{n} h ago",
			"time.daysAgo": "{n} d ago",
			"time.weeksAgo": "{n} wk ago",
			"time.monthsAgo": "{n} mo ago",
			"time.yearsAgo": "{n} y ago",
			"setup.step1": "Open github.com/settings/tokens/new (avatar → Settings → Developer settings at the bottom of the left column → Personal access tokens → Tokens (classic) → Generate new token (classic)).",
			"setup.step2": "Give it a note such as dsh-github-explorer and choose an expiration.",
			"setup.step3": "Tick repo (reads private repositories); add read:org only to list collaborators on organization repositories.",
			"setup.step4": "Click Generate token at the bottom, copy the ghp_… token, and paste it below. It is stored in the DSH credential store and used only by the local Host to call the GitHub API.",
			"source.credential": "credential store",
			"source.store": "credential store",
			"source.env": "environment",
			"meta.description": "Adds a GitHub panel beside Plugins and Automation tasks in the left sidebar: browse the personal and organization repositories you can reach with visibility (public/private/internal), your permission role (Admin/Maintain/Write/Triage/Read), stars, forks, issues, primary language and last push; filter by owner, search and sort; open any repository for its permission breakdown, repository facts, and collaborators with their roles. Get a token (classic): open github.com/settings/tokens/new (GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic)), tick repo (reads private repositories) and read:org (optional, lists collaborators on organization repositories), click Generate token, and copy the ghp_… token — GitHub shows it once. Paste it once in the panel; it is stored in the DSH credential store (reference GITHUB_TOKEN, or the same-named environment variable is read directly). Data moves only between the local Host and the GitHub API; lists are cached for 60 seconds. Turning the plugin off removes the panel and keeps the saved token.",
		};

		const DICTS = { zh, en };
		const dictionariesMatch = JSON.stringify(Object.keys(zh).sort()) === JSON.stringify(Object.keys(en).sort());

		function fill(template, slots) {
			if (typeof template !== "string") return String(template);
			if (!slots) return template;
			return template.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(slots, name) ? String(slots[name]) : whole));
		}

		function navigatorLanguage() {
			const value = typeof navigator === "undefined" ? "" : String(navigator.language ?? "");
			return value.toLowerCase().startsWith("zh") ? "zh" : "en";
		}

		/** Slot translator when the slot provides one; otherwise the embedded table for the page language, then the key. */
		function translator(allT) {
			if (typeof allT === "function") {
				return (key, slots) => {
					const text = allT(key, slots);
					if (typeof text === "string" && text !== key) return text;
					const table = DICTS[navigatorLanguage()];
					if (Object.hasOwn(table, key)) return fill(table[key], slots);
					if (Object.hasOwn(en, key)) return fill(en[key], slots);
					return key;
				};
			}
			const table = DICTS[navigatorLanguage()];
			return (key, slots) => fill(Object.hasOwn(table, key) ? table[key] : Object.hasOwn(en, key) ? en[key] : key, slots);
		}

		/** Host error → localized text by stable error code. */
		function errorText(tr, error) {
			if (!error) return "";
			const code = typeof error?.code === "string" ? error.code : undefined;
			if (code !== undefined) {
				const key = "error." + code;
				const specific = tr(key, { message: error.message, resetAt: typeof error.extra?.resetAt === "string" ? new Date(error.extra.resetAt).toLocaleString() : "" });
				if (specific !== key) return specific;
			}
			const generic = tr("error.generic", { message: error.message });
			if (generic !== "error.generic") return generic;
			return String(error?.message ?? error);
		}

		/* ---------------------------------------------------------------- */
		/* formatting                                                        */
		/* ---------------------------------------------------------------- */

		function fmtCount(n) {
			const value = Number.isFinite(n) ? n : 0;
			if (value >= 1_000_000) return (value / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
			if (value >= 10_000) return Math.round(value / 1000) + "k";
			if (value >= 1000) return (value / 1000).toFixed(1).replace(/\.0$/, "") + "k";
			return String(value);
		}

		function fmtSize(kb) {
			const value = Number.isFinite(kb) ? kb : 0;
			if (value >= 1_000_000) return (value / 1_000_000).toFixed(1) + " GB";
			if (value >= 1000) return (value / 1000).toFixed(value >= 10_000 ? 0 : 1) + " MB";
			return value + " KB";
		}

		function fmtDate(iso) {
			const time = Date.parse(iso ?? "");
			if (!Number.isFinite(time)) return "";
			return new Date(time).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
		}

		const timeOf = (iso) => {
			const time = Date.parse(iso ?? "");
			return Number.isFinite(time) ? time : 0;
		};

		function relativeTime(tr, iso, now = Date.now()) {
			const time = timeOf(iso);
			if (!time) return "";
			const minutes = Math.floor(Math.max(0, now - time) / 60_000);
			if (minutes < 1) return tr("time.justNow");
			if (minutes < 60) return tr("time.minutesAgo", { n: minutes });
			const hours = Math.floor(minutes / 60);
			if (hours < 24) return tr("time.hoursAgo", { n: hours });
			const days = Math.floor(hours / 24);
			if (days < 7) return tr("time.daysAgo", { n: days });
			if (days < 30) return tr("time.weeksAgo", { n: Math.floor(days / 7) });
			const months = Math.floor(days / 30);
			if (months < 12) return tr("time.monthsAgo", { n: months });
			return tr("time.yearsAgo", { n: Math.floor(days / 365) });
		}

		const initials = (name) => {
			const text = String(name ?? "").trim();
			if (text === "") return "?";
			const parts = text.split(/[\s_-]+/).filter(Boolean);
			return (parts.length > 1 ? parts[0][0] + parts[1][0] : text.slice(0, 2)).toUpperCase();
		};

		/* ---------------------------------------------------------------- */
		/* repository list helpers (pure)                                    */
		/* ---------------------------------------------------------------- */

		/** `owner` is "all", an owner login, or "personal" for the signed-in user's own repositories. */
		function filterRepos(repos, { owner = "all", query = "", visibility = "all", userLogin = "" } = {}) {
			const needle = String(query ?? "").trim().toLowerCase();
			return (repos ?? []).filter((repo) => {
				if (owner === "personal") {
					if (repo.owner.login !== userLogin) return false;
				} else if (owner !== "all" && repo.owner.login !== owner) return false;
				if (visibility !== "all" && repo.visibility !== visibility) return false;
				if (needle !== "") {
					const haystack = [repo.fullName, repo.description ?? "", repo.language ?? "", ...(repo.topics ?? [])].join("\n").toLowerCase();
					if (!haystack.includes(needle)) return false;
				}
				return true;
			});
		}

		function sortRepos(repos, sort = "updated") {
			const out = [...(repos ?? [])];
			if (sort === "name") out.sort((a, b) => a.fullName.localeCompare(b.fullName));
			else if (sort === "stars") out.sort((a, b) => b.stars - a.stars || a.fullName.localeCompare(b.fullName));
			else out.sort((a, b) => timeOf(b.pushedAt) - timeOf(a.pushedAt) || a.fullName.localeCompare(b.fullName));
			return out;
		}

		/** Owners in first-seen order with their repository counts and a stable palette slot. */
		function ownerSummaries(repos, userLogin) {
			const map = new Map();
			for (const repo of repos ?? []) {
				const login = repo.owner.login;
				if (!login) continue;
				const entry = map.get(login);
				if (entry) entry.count += 1;
				else map.set(login, { login, type: repo.owner.type, count: 1, personal: login === userLogin });
			}
			return [...map.values()];
		}

		const PALETTE = ["var(--dsw-alias-state-business-primary)", "var(--dsw-alias-state-success-primary)", "var(--dsw-alias-state-warn-primary)", "var(--dsw-alias-label-tertiary)", "var(--dsw-alias-state-error-primary)"];
		const colorFor = (index) => PALETTE[index % PALETTE.length];

		/** GitHub's linguist colours for the language dot (decorative; aria-hidden). */
		const LANG_COLORS = {
			JavaScript: "#f1e05a", TypeScript: "#3178c6", Python: "#3572a5", Java: "#b07219", Go: "#00add8", Rust: "#dea584", C: "#555555", "C++": "#f34b7d", "C#": "#178600", Ruby: "#701516", PHP: "#4f5d95", Swift: "#f05138", Kotlin: "#a97bff", Dart: "#00b4ab", Shell: "#89e051", HTML: "#e34c26", CSS: "#563d7c", SCSS: "#c6538c", Vue: "#41b883", Scala: "#c22d40", Lua: "#000080", "Objective-C": "#438eff", "Jupyter Notebook": "#da5b0b", TeX: "#3d6117", PowerShell: "#012456", R: "#198ce7", MATLAB: "#e16737", Clojure: "#db5855", Elixir: "#6e4a7e", Erlang: "#b83998", Haskell: "#5e5086", Perl: "#0298c3", "Emacs Lisp": "#c065db", "Vim Script": "#199f4b", Makefile: "#427819", Nix: "#7e7eff", Zig: "#ec915c", Dockerfile: "#384d54", GraphQL: "#e10098", Svelte: "#ff3e00", Jinja: "#a52a22", "Visual Basic .NET": "#945db7", Groovy: "#4298b8", OCaml: "#3be133", SAS: "#B34936", Abap: "#802000", Fortran: "#4d41b1",
		};

		const ROLE_RANK = ["admin", "maintain", "write", "triage", "read", "none"];

		function sortCollaborators(list) {
			return [...(list ?? [])].sort((a, b) => ROLE_RANK.indexOf(a.role) - ROLE_RANK.indexOf(b.role) || (a.type === "Team") - (b.type === "Team") || a.login.localeCompare(b.login));
		}

		/* ---------------------------------------------------------------- */
		/* transport + store                                                 */
		/* ---------------------------------------------------------------- */

		const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
		const RETRY_STATUS = new Set([404, 405, 502, 503, 504]);
		const RETRY_DELAYS = [250, 500, 1000, 2000, 3000];

		/**
		 * The Host route call. Right after the GUI opens the page can ask before
		 * the Host registered the route (the static fallback answers POST with
		 * 405 and an HTML body): those startup-transient answers — and network
		 * failures — are retried briefly before the error reaches the page.
		 * A JSON error envelope from our own route is final.
		 */
		function createRequest(fetchImpl, route = ROUTE, { delays = RETRY_DELAYS } = {}) {
			if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl is required");
			return async function request(body) {
				for (let attempt = 0; ; attempt += 1) {
					let response;
					try {
						response = await fetchImpl(route, {
							method: "POST",
							credentials: "same-origin",
							headers: { "content-type": "application/json" },
							body: JSON.stringify(body),
						});
					} catch (failure) {
						if (attempt < delays.length) {
							await wait(delays[attempt]);
							continue;
						}
						throw failure;
					}
					let envelope = null;
					try {
						envelope = await response.json();
					} catch {
						envelope = null;
					}
					const ours = envelope !== null && typeof envelope === "object" && typeof envelope.ok === "boolean";
					if (!ours && RETRY_STATUS.has(response.status) && attempt < delays.length) {
						await wait(delays[attempt]);
						continue;
					}
					if (envelope && envelope.ok === true) return envelope.value;
					const error = new Error(envelope?.error?.message ?? "HTTP " + String(response.status));
					error.code = envelope?.error?.code;
					error.extra = envelope?.error?.extra;
					throw error;
				}
			};
		}

		const EMPTY_ENTRY = Object.freeze({ value: null, error: null, loading: false });
		const EMPTY_STATE = Object.freeze({ status: EMPTY_ENTRY, overview: EMPTY_ENTRY, details: Object.freeze({}) });

		/**
		 * One external store for the page: `status` (token state), `overview`
		 * (the repository list) and per-repository `details`. Each loader keeps
		 * the previous value while reloading, so a refresh never blanks the page.
		 */
		function createStore(request) {
			let state = EMPTY_STATE;
			const listeners = new Set();
			const inflight = new Map();
			const emit = () => {
				for (const listener of listeners) listener();
			};
			const set = (patch) => {
				state = Object.freeze({ ...state, ...patch });
				emit();
			};
			const setDetail = (fullName, patch) => {
				const previous = state.details[fullName] ?? EMPTY_ENTRY;
				set({ details: Object.freeze({ ...state.details, [fullName]: Object.freeze({ ...previous, ...patch }) }) });
			};
			const run = (key, operation) => {
				if (inflight.has(key)) return inflight.get(key);
				const promise = (async () => {
					try {
						return await operation();
					} finally {
						inflight.delete(key);
					}
				})();
				inflight.set(key, promise);
				return promise;
			};

			function loadStatus() {
				return run("status", async () => {
					set({ status: { ...state.status, loading: true } });
					try {
						const value = await request({ action: "status" });
						set({ status: { value, error: null, loading: false } });
						return value;
					} catch (error) {
						set({ status: { value: state.status.value, error, loading: false } });
						throw error;
					}
				});
			}

			function loadOverview(force) {
				return run("overview", async () => {
					set({ overview: { ...state.overview, loading: true } });
					try {
						const value = await request({ action: "overview", force: force === true });
						const status = state.status.value ? { ...state.status.value, user: value.user, rate: value.rate, fetchedAt: value.fetchedAt } : state.status.value;
						set({ overview: { value, error: null, loading: false }, status: { ...state.status, value: status } });
						return value;
					} catch (error) {
						set({ overview: { value: state.overview.value, error, loading: false } });
						throw error;
					}
				});
			}

			function loadRepo(fullName, force) {
				return run("repo:" + fullName, async () => {
					setDetail(fullName, { loading: true });
					try {
						const value = await request({ action: "repo", fullName, force: force === true });
						setDetail(fullName, { value, error: null, loading: false });
						return value;
					} catch (error) {
						setDetail(fullName, { error, loading: false });
						throw error;
					}
				});
			}

			async function saveToken(value) {
				const result = await request({ action: "setToken", value });
				set({ status: { value: result.status, error: null, loading: false }, overview: EMPTY_ENTRY, details: Object.freeze({}) });
				return result;
			}

			async function removeToken() {
				const result = await request({ action: "unsetToken" });
				set({ status: { value: result.status, error: null, loading: false }, overview: EMPTY_ENTRY, details: Object.freeze({}) });
				return result;
			}

			const source = Object.freeze({
				getSnapshot: () => state,
				subscribe: (listener) => {
					listeners.add(listener);
					return () => {
						listeners.delete(listener);
					};
				},
			});
			return Object.freeze({ source, actions: Object.freeze({ loadStatus, loadOverview, loadRepo, saveToken, removeToken }) });
		}

		/* ---------------------------------------------------------------- */
		/* icons                                                             */
		/* ---------------------------------------------------------------- */

		function Icon({ d, size = 14, strokeWidth = 1.6, className }) {
			return h(
				"svg",
				{ viewBox: "0 0 24 24", width: size, height: size, fill: "none", "aria-hidden": true, className },
				h("path", { d, stroke: "currentColor", strokeWidth, strokeLinecap: "round", strokeLinejoin: "round" }),
			);
		}

		const ICONS = {
			refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6",
			key: "M15 7a2 2 0 1 1 4 0 2 2 0 0 1-4 0zM13.5 8.5 4 18v2h2l1-1v-2h2l1-1v-2h2l1.5-1.5",
			external: "M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5",
			arrow: "M9 6l6 6-6 6",
			back: "M15 6l-6 6 6 6",
			copy: "M9 9h10v11H9zM5 15V4h10",
			check: "M5 12l4 4L19 7",
			star: "M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1.1 5.8-5.3-2.8-5.3 2.8 1.1-5.8L3.5 9.7l5.9-.8z",
			fork: "M7 4v4a4 4 0 0 0 4 4h2a4 4 0 0 0 4-4V4M7 20v-1a3 3 0 0 1 3-3h4a3 3 0 0 1 3 3v1",
			issue: "M12 8v5M12 16h.01M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17z",
			lock: "M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z",
			book: "M7 3.5h10.5A1.5 1.5 0 0 1 19 5v14a1.5 1.5 0 0 1-1.5 1.5H7M7 3.5A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5M9 8h6M9 12h6M9 16h3.5",
		};

		/** The sidebar's GitHub entry icon; the sidebar owns the button, label, and selected state around it. */
		function PanelIcon({ size }) {
			const edge = Number.isFinite(size) ? size : 20;
			return h(Icon, { d: ICONS.book, size: edge, strokeWidth: 1.6 });
		}

		/* ---------------------------------------------------------------- */
		/* small pieces                                                      */
		/* ---------------------------------------------------------------- */

		function Avatar({ name, large }) {
			return h("span", { className: "dgh-avatar", "data-size": large ? "lg" : undefined, "aria-hidden": true }, initials(name));
		}

		function Badge({ kind, children, title }) {
			return h("span", { className: "dgh-badge", "data-kind": kind, title }, children);
		}

		function VisibilityBadge({ tr, visibility }) {
			const key = "visibility." + visibility;
			return h(Badge, { kind: visibility }, tr(key) === key ? visibility : tr(key));
		}

		function RoleBadge({ tr, role }) {
			if (!role || role === "none") return h(Badge, { kind: "muted" }, tr("role.none"));
			return h(Badge, { kind: role === "admin" ? "admin" : undefined }, tr("role." + role));
		}

		/** A badge list: visibility, role, fork, archived, template. */
		function RepoBadges({ tr, repo }) {
			return h(
				React.Fragment,
				null,
				h(VisibilityBadge, { tr, visibility: repo.visibility }),
				h(RoleBadge, { tr, role: repo.role }),
				repo.fork ? h(Badge, { kind: "muted" }, tr("repo.fork")) : null,
				repo.isTemplate ? h(Badge, { kind: "muted" }, tr("repo.template")) : null,
				repo.archived ? h(Badge, { kind: "muted" }, tr("repo.archived")) : null,
			);
		}

		function MetaItem({ icon, children, label, title }) {
			// Icon-led numbers carry their meaning as the accessible name; an extra title adds the caveat GitHub hides in a number.
			return h("span", { className: "dgh-metaItem", "aria-label": label, title: title ?? label }, icon ? h(Icon, { d: icon, size: 12, strokeWidth: 1.5 }) : null, children);
		}

		function CopyButton({ tr, value, label }) {
			const [state, setState] = useState(null);
			const timer = useRef(null);
			useEffect(() => () => clearTimeout(timer.current), []);
			const onClick = async () => {
				let next;
				try {
					await navigator.clipboard.writeText(value);
					next = "copied";
				} catch {
					next = "failed";
				}
				setState(next);
				clearTimeout(timer.current);
				timer.current = setTimeout(() => setState(null), 1500);
			};
			const text = state === "copied" ? tr("copied") : state === "failed" ? tr("copyFailed") : label ?? tr("copy");
			return h(
				"button",
				{ type: "button", className: "dgh-copy", title: text, onClick },
				h(Icon, { d: state === "copied" ? ICONS.check : ICONS.copy, size: 13, strokeWidth: 1.5 }),
				h("span", { className: "dgh-srOnly", role: "status", "aria-live": "polite" }, text),
			);
		}

		function Notice({ kind = "error", message, action }) {
			return h(
				"div",
				{ className: "dgh-notice", "data-kind": kind, role: kind === "error" ? "alert" : "status" },
				h("div", { className: "dgh-noticeBody" }, h("p", { className: "dgh-noticeText" }, message), action ?? null),
			);
		}

		function Loading({ tr }) {
			return h(
				"div",
				{ className: "dgh-statusWrap", role: "status" },
				h("p", { className: "dgh-status" }, tr("loading")),
			);
		}

		/** The retry control a failure notice carries: a spinning Refresh while the request runs. */
		function retryButton(tr, onClick) {
			return h(
				"button",
				{ type: "button", className: "dgh-btn", onClick },
				h(Icon, { d: ICONS.refresh }),
				tr("toolbar.refresh"),
			);
		}

		function Skeleton() {
			return h(
				"div",
				{ "aria-hidden": true },
				h("div", { className: "dgh-skel", style: { height: 72 } }),
				h("div", { className: "dgh-skel dgh-skelBar", style: { width: "40%" } }),
				h("div", { className: "dgh-skel dgh-skelBar" }),
				h("div", { className: "dgh-skel dgh-skelBar", style: { width: "85%" } }),
				h("div", { className: "dgh-skel dgh-skelBar", style: { width: "65%" } }),
			);
		}

		/* ---------------------------------------------------------------- */
		/* token setup / management                                          */
		/* ---------------------------------------------------------------- */

		/**
		 * The token field. `onSubmit(value)` performs the save and resolves to true
		 * on success; the field clears only then, so a rejected value stays editable.
		 * `busy` and `error` are owned by the caller so the same form serves
		 * first-time setup and replacement.
		 */
		function TokenForm({ tr, busy, onSubmit, error, compact }) {
			const [value, setValue] = useState("");
			const valid = /^[\x21-\x7e]+$/.test(value.trim());
			const submit = (event) => {
				event?.preventDefault?.();
				if (!valid || busy) return;
				void onSubmit(value.trim()).then((ok) => {
					if (ok === true) setValue("");
				});
			};
			return h(
				"form",
				{ className: "dgh-section", onSubmit: submit, noValidate: true },
				h(
					"label",
					{ className: "dgh-field" },
					h("span", { className: "dgh-hint", style: { flex: "1 0 100%" } }, tr("token.new")),
					h("input", {
						className: "dgh-input",
						type: "password",
						// The panel is opened on purpose; the first-run card leaves focus where the page put it.
						autoFocus: compact === true,
						autoComplete: "off",
						spellCheck: false,
						placeholder: tr("setup.placeholder"),
						"aria-label": tr("token.new"),
						value,
						onChange: (event) => setValue(event.target.value),
						"aria-invalid": error ? "true" : undefined,
					}),
					h("button", { type: "submit", className: "dgh-btn", "data-variant": "primary", disabled: !valid || busy, "aria-busy": busy ? "true" : undefined }, tr(compact ? "token.replace" : "setup.save")),
				),
				error ? h(Notice, { message: errorText(tr, error) }) : null,
			);
		}

		function Setup({ tr, status, actions, onNotice }) {
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			// Success goes to the page-level notice: this card unmounts as soon as the token is saved.
			const submit = async (value) => {
				setBusy(true);
				setError(null);
				try {
					await actions.saveToken(value);
					onNotice({ kind: "ok", text: tr("token.saved") });
					return true;
				} catch (failure) {
					setError(failure);
					return false;
				} finally {
					setBusy(false);
				}
			};
			return h(
				"div",
				{ className: "dgh-card", "data-github-explorer": "setup" },
				h("h2", { className: "dgh-cardTitle" }, tr("setup.title")),
				h("p", { className: "dgh-cardBody" }, tr("setup.body")),
				h(
					"ol",
					{ className: "dgh-steps" },
					...["setup.step1", "setup.step2", "setup.step3", "setup.step4"].map((key) => h("li", { key }, tr(key))),
				),
				h(TokenForm, { tr, status, busy, onSubmit: submit, error }),
				h(
					"div",
					{ className: "dgh-row2" },
					h("a", { className: "dgh-link", href: (status?.webBase ?? "https://github.com") + "/settings/tokens/new", target: "_blank", rel: "noopener noreferrer" }, tr("setup.createToken")),
					h("span", null, tr("setup.hint", { ref: status?.token?.ref ?? "GITHUB_TOKEN" })),
				),
			);
		}

		function TokenPanel({ tr, status, actions, onClose, onNotice }) {
			const [busy, setBusy] = useState(false);
			const [confirming, setConfirming] = useState(false);
			const [error, setError] = useState(null);
			const replace = async (value) => {
				setBusy(true);
				setError(null);
				try {
					await actions.saveToken(value);
					onNotice({ kind: "ok", text: tr("token.saved") });
					return true;
				} catch (failure) {
					setError(failure);
					return false;
				} finally {
					setBusy(false);
				}
			};
			const remove = async () => {
				if (!confirming) {
					setConfirming(true);
					return;
				}
				setBusy(true);
				setError(null);
				try {
					await actions.removeToken();
					setConfirming(false);
					onNotice({ kind: "ok", text: tr("token.removed") });
					onClose();
				} catch (failure) {
					setError(failure);
				} finally {
					setBusy(false);
				}
			};
			const token = status?.token;
			return h(
				"div",
				{
					className: "dgh-card",
					"data-github-explorer": "token",
					id: "dgh-token",
					tabIndex: -1,
					onKeyDown: (event) => {
						if (event.key !== "Escape") return;
						event.stopPropagation();
						if (confirming) setConfirming(false);
						else onClose();
					},
				},
				h(
					"div",
					{ className: "dgh-sectionHead" },
					h("h2", { className: "dgh-cardTitle" }, tr("token.title")),
					h("button", { type: "button", className: "dgh-btn", onClick: onClose, "aria-label": tr("token.close") }, tr("token.close")),
				),
				token ? h("p", { className: "dgh-cardBody" }, tr("token.connected", { masked: token.masked, source: sourceLabel(tr, token.source) })) : h("p", { className: "dgh-cardBody" }, tr("status.notConfigured")),
				h(TokenForm, { tr, status, busy, onSubmit: replace, error, compact: true }),
				h(
					"div",
					{ className: "dgh-field" },
					h(
						"button",
						{ type: "button", className: "dgh-btn", "data-variant": confirming ? "danger" : undefined, onClick: remove, disabled: busy, "aria-busy": busy ? "true" : undefined },
						busy ? h(Icon, { d: ICONS.refresh }) : null,
						confirming ? tr("token.removeConfirm") : tr("token.remove"),
					),
					confirming ? h("button", { type: "button", className: "dgh-btn", onClick: () => setConfirming(false) }, tr("token.cancel")) : null,
				),
				error ? h(Notice, { message: errorText(tr, error) }) : null,
			);
		}

		function sourceLabel(tr, source) {
			const key = "source." + String(source ?? "");
			const text = tr(key);
			return text === key ? String(source ?? "") : text;
		}

		/* ---------------------------------------------------------------- */
		/* stats + owners                                                    */
		/* ---------------------------------------------------------------- */

		function Stats({ tr, overview }) {
			const s = overview.stats;
			const tiles = [
				[tr("stats.total"), fmtCount(s.total)],
				[tr("stats.public"), fmtCount(s.public)],
				[tr("stats.private"), fmtCount(s.private)],
				...(s.internal > 0 ? [[tr("stats.internal"), fmtCount(s.internal)]] : []),
				[tr("stats.orgs"), fmtCount(s.organizations)],
				[tr("stats.stars"), fmtCount(s.stars)],
				[tr("stats.forks"), fmtCount(s.forksSum)],
			];
			return h(
				"div",
				{ className: "dgh-stats", "data-github-explorer": "stats" },
				...tiles.map(([label, value]) => h("div", { className: "dgh-tile", key: label }, h("div", { className: "dgh-tileValue" }, value), h("div", { className: "dgh-tileLabel" }, label))),
			);
		}

		function Owners({ tr, overview, owner, onChange, userLogin }) {
			const owners = ownerSummaries(overview.repos, userLogin);
			if (owners.length === 0) return null;
			const total = overview.repos.length;
			const nameOf = (entry) => (entry.personal ? tr("owners.personal") + " · " + entry.login : entry.login);
			return h(
				"div",
				{ className: "dgh-section", "data-github-explorer": "owners" },
				h(
					"div",
					{ className: "dgh-sectionHead" },
					h("h2", { className: "dgh-sectionTitle" }, tr("owners.title")),
					h("span", { className: "dgh-sectionMeta" }, tr("owners.repositories", { count: fmtCount(total) })),
				),
				h(
					"div",
					{ className: "dgh-owners", role: "group", "aria-label": tr("owners.title") },
					h(
						"button",
						{ type: "button", className: "dgh-chip", "aria-pressed": owner === "all" ? "true" : "false", onClick: () => onChange("all") },
						tr("owners.all"),
						h("span", { className: "dgh-chipCount" }, fmtCount(total)),
					),
					...owners.map((entry, index) =>
						h(
							"button",
							{ type: "button", className: "dgh-chip", "aria-pressed": owner === entry.login ? "true" : "false", onClick: () => onChange(entry.login), title: nameOf(entry), key: entry.login, style: { "--dgh-color": colorFor(index) } },
							h("span", { className: "dgh-swatch", "aria-hidden": true }),
							h("span", { className: "dgh-chipText" }, entry.login),
							h("span", { className: "dgh-chipCount" }, fmtCount(entry.count)),
						),
					),
				),
				h(
					"div",
					{ className: "dgh-bar", role: "img", "aria-label": owners.map((entry) => entry.login + " " + entry.count).join(", ") },
					...owners.map((entry, index) => h("span", { className: "dgh-barSeg", key: entry.login, style: { flexGrow: entry.count, "--dgh-color": colorFor(index) }, title: entry.login + " · " + entry.count })),
				),
			);
		}

		/* ---------------------------------------------------------------- */
		/* repository list                                                   */
		/* ---------------------------------------------------------------- */

		function RepoRow({ tr, repo, userLogin, onOpen, now }) {
			const own = repo.owner.login === userLogin;
			const color = LANG_COLORS[repo.language];
			return h(
				"button",
				{ type: "button", className: "dgh-row", onClick: () => onOpen(repo), "data-github-explorer": "repo", "data-repo": repo.fullName },
				h(
					"div",
					{ className: "dgh-rowMain" },
					h(
						"div",
						{ className: "dgh-rowTitle" },
						h(
							"span",
							{ className: "dgh-rowName" },
							own ? null : h("span", null, repo.owner.login + "/"),
							repo.name,
						),
						h(RepoBadges, { tr, repo }),
					),
					h("div", { className: "dgh-rowDesc" }, repo.description ?? ""),
					h(
						"div",
						{ className: "dgh-rowMeta" },
						repo.language
							? h(MetaItem, { icon: null }, h("span", { className: "dgh-langDot", style: color ? { background: color } : undefined, "aria-hidden": true }), repo.language)
							: null,
						h(MetaItem, { icon: ICONS.star, label: tr("repo.stars", { n: fmtCount(repo.stars) }) }, fmtCount(repo.stars)),
						repo.forkCount > 0 ? h(MetaItem, { icon: ICONS.fork, label: tr("repo.forks", { n: fmtCount(repo.forkCount) }) }, fmtCount(repo.forkCount)) : null,
						repo.openIssues > 0 ? h(MetaItem, { icon: ICONS.issue, label: tr("repo.issues", { n: fmtCount(repo.openIssues) }), title: tr("repo.issuesTitle") }, fmtCount(repo.openIssues)) : null,
						repo.pushedAt ? h(MetaItem, null, tr("repo.pushed", { time: relativeTime(tr, repo.pushedAt, now) })) : null,
					),
				),
				h("div", { className: "dgh-rowEnd" }, h(Icon, { d: ICONS.arrow, size: 14, className: "dgh-rowArrow" })),
			);
		}

		function RepoList({ tr, repos, userLogin, onOpen, now }) {
			return h(
				"div",
				{ className: "dgh-section" },
				h(
					"div",
					{ className: "dgh-list", role: "list", "aria-label": tr("list.label") },
					...repos.map((repo) => h("div", { role: "listitem", className: "dgh-item", key: repo.id || repo.fullName }, h(RepoRow, { tr, repo, userLogin, onOpen, now }))),
				),
			);
		}

		/* ---------------------------------------------------------------- */
		/* repository detail                                                 */
		/* ---------------------------------------------------------------- */

		function Fact({ label, children }) {
			return h("div", null, h("dt", null, label), h("dd", null, children));
		}

		function RepoDetail({ tr, detail, fallback, webBase, onBack, now }) {
			// While the detail loads, the overview's copy of the repository already fills the head.
			const repo = detail?.value?.repo ?? fallback;
			if (!repo) return h(Notice, { message: tr("error.NOT_FOUND") });
			const value = detail?.value ?? null;
			// The same role names the list badges use, so one vocabulary runs through the page.
			const caps = [
				["admin", "role.admin"],
				["maintain", "role.maintain"],
				["push", "role.push"],
				["triage", "role.triage"],
				["pull", "role.pull"],
			];
			const openUrl = repo.htmlUrl ?? webBase + "/" + repo.fullName;
			return h(
				"div",
				{ className: "dgh-detail dgh-section", "data-github-explorer": "detail", "data-repo": repo.fullName },
				h(
					"div",
					{ className: "dgh-detailHead" },
					h(
						"div",
						{ className: "dgh-section", style: { gap: "8px" } },
						h(
							"button",
							{ type: "button", className: "dgh-btn", onClick: onBack },
							h(Icon, { d: ICONS.back }),
							tr("detail.back"),
						),
						h(
							"h2",
							{ className: "dgh-detailTitle" },
							repo.owner.type === "Organization" ? h(Avatar, { name: repo.owner.login, large: true }) : null,
							h("span", null, repo.owner.login + "/"),
							repo.name,
						),
						h("div", { className: "dgh-caps" }, h(RepoBadges, { tr, repo })),
						repo.description ? h("p", { className: "dgh-detailDesc" }, repo.description) : null,
					),
					h(
						"a",
						{ className: "dgh-btn", href: openUrl, target: "_blank", rel: "noopener noreferrer" },
						tr("repo.open"),
						h(Icon, { d: ICONS.external }),
					),
				),
				detail?.loading ? h(Loading, { tr }) : null,
				/*
				 * Permissions: the signed-in viewer's capabilities on this repository.
				 */
				h(
					"section",
					{ className: "dgh-section", "aria-labelledby": "dgh-perms" },
					h(
						"div",
						{ className: "dgh-sectionHead" },
						h("h3", { className: "dgh-sectionTitle", id: "dgh-perms" }, tr("detail.permissions")),
						h("span", { className: "dgh-sectionMeta" }, tr("detail.capabilities")),
					),
					h(
						"div",
						{ className: "dgh-caps", role: "list" },
						...caps.map(([key, label]) =>
							h(
								"span",
								{ className: "dgh-cap", "data-on": repo.permissions[key] ? "true" : "false", role: "listitem", key: key },
								h("span", { className: "dgh-capMark", "aria-hidden": true }, repo.permissions[key] ? "✓" : "—"),
								tr(label),
								h("span", { className: "dgh-srOnly" }, repo.permissions[key] ? tr("cap.yes") : tr("cap.no")),
							),
						),
					),
				),
				...(value?.warnings ?? [])
					.filter((warning) => warning.startsWith("collaborators"))
					.map((warning) =>
						h(Notice, {
							kind: "warn",
							key: warning,
							message: warning === "collaboratorsTruncated" ? tr("warning.collaboratorsTruncated", { count: fmtCount(value.collaborators?.length ?? 0) }) : tr("warning." + warning),
						}),
					),
				value?.collaborators
					? h(
							"section",
							{ className: "dgh-section", "aria-labelledby": "dgh-collabs" },
							h(
								"div",
								{ className: "dgh-sectionHead" },
								h("h3", { className: "dgh-sectionTitle", id: "dgh-collabs" }, tr("detail.collaborators")),
								h("span", { className: "dgh-sectionMeta" }, fmtCount(value.collaborators.length)),
							),
							h(
								"div",
								{ className: "dgh-collabs" },
								...sortCollaborators(value.collaborators).map((collaborator) =>
									h(
										"span",
										{ className: "dgh-collab", key: collaborator.type + ":" + collaborator.login, title: collaborator.htmlUrl ?? collaborator.login },
										h(Avatar, { name: collaborator.login }),
										h("span", null, collaborator.login),
										collaborator.type === "Team" ? h(Badge, { kind: "muted" }, tr("collaborator.team")) : null,
										h(RoleBadge, { tr, role: collaborator.role }),
									),
								),
							),
						)
					: null,
				h(
					"section",
					{ className: "dgh-section", "aria-labelledby": "dgh-facts" },
					h("h3", { className: "dgh-sectionTitle", id: "dgh-facts" }, tr("detail.facts")),
					h(
						"dl",
						{ className: "dgh-facts" },
						h(Fact, { label: tr("fact.defaultBranch") }, repo.defaultBranch ? h("code", { className: "dgh-code" }, repo.defaultBranch) : tr("fact.none")),
						h(Fact, { label: tr("fact.license") }, repo.license?.name ?? tr("fact.none")),
						h(Fact, { label: tr("fact.size") }, fmtSize(repo.sizeKb)),
						h(Fact, { label: tr("fact.created") }, fmtDate(repo.createdAt) || tr("fact.none")),
						h(Fact, { label: tr("fact.pushed") }, fmtDate(repo.pushedAt) || tr("fact.none")),
						h(Fact, { label: tr("fact.clone") }, repo.cloneUrl ? h("code", { className: "dgh-code" }, repo.cloneUrl) : tr("fact.none"), repo.cloneUrl ? h(CopyButton, { tr, value: repo.cloneUrl, label: tr("fact.clone") }) : null),
						h(Fact, { label: tr("fact.ssh") }, repo.sshUrl ? h("code", { className: "dgh-code" }, repo.sshUrl) : tr("fact.none"), repo.sshUrl ? h(CopyButton, { tr, value: repo.sshUrl, label: tr("fact.ssh") }) : null),
						h(
							Fact,
							{ label: tr("fact.topics") },
							repo.topics.length > 0
								? h("div", { className: "dgh-topics" }, ...repo.topics.map((topic) => h(Badge, { key: topic, kind: undefined }, topic)))
								: tr("fact.none"),
						),
					),
				),
			);
		}

		/* ---------------------------------------------------------------- */
		/* page                                                              */
		/* ---------------------------------------------------------------- */

		/**
		 * The store snapshot for the page. Reads the renderer's `useGh` hook when
		 * the registration's `hooks` produced one, else subscribes directly to the
		 * bare callbacks from the inject face; both are stable for the entry's life.
		 */
		function useGhState(props) {
			const whole = useMemo(() => (snapshot) => snapshot, []);
			const viaHook = typeof props.useGh === "function" ? props.useGh(whole) : undefined;
			const direct = useSyncExternalStore(props.ghSubscribe, props.ghGetSnapshot);
			return viaHook ?? direct;
		}

		function GitHubPage(props) {
			const tr = translator(props.t);
			const state = useGhState(props);
			const { loadStatus, loadOverview, loadRepo, saveToken, removeToken } = props;
			const [view, setView] = useState({ kind: "list" });
			const [owner, setOwner] = useState("all");
			const [query, setQuery] = useState("");
			const [visibility, setVisibility] = useState("all");
			const [sort, setSort] = useState("updated");
			const [tokenOpen, setTokenOpen] = useState(false);
			const [notice, setNotice] = useState(null);
			const [now, setNow] = useState(() => Date.now());
			const status = state.status.value;
			const overview = state.overview.value;
			const configured = status?.configured === true;
			const detail = view.kind === "detail" ? state.details[view.fullName] ?? null : null;

			const bodyRef = useRef(null);
			const listScroll = useRef(0);
			const overviewError = state.overview.error;
			const overviewLoading = state.overview.loading;

			// Token state first; the list follows below as soon as a token is configured.
			useEffect(() => {
				void loadStatus().catch(() => {});
			}, [loadStatus]);

			// Load the list whenever a token is configured and none is held: on first
			// sign-in, after a token is replaced (which drops the list), and on a fresh
			// page. A recorded error holds this off until the user retries.
			useEffect(() => {
				if (!configured || overview !== null || overviewLoading || overviewError) return;
				void loadOverview(false).catch(() => {});
			}, [configured, overview, overviewLoading, overviewError, loadOverview]);

			// Token changes leave the detail view and the token panel: the list
			// rebuilds for the new identity, and a stale repository no longer applies.
			useEffect(() => {
				if (!configured) setTokenOpen(false);
				if (!configured || overview === null) setView({ kind: "list" });
			}, [configured, overview]);

			// Background refetch while the page stays open, and a clock for relative times.
			useEffect(() => {
				if (!configured) return undefined;
				const timer = setInterval(() => {
					loadOverview(false).catch(() => {});
				}, AUTO_REFRESH_MS);
				return () => clearInterval(timer);
			}, [configured, loadOverview]);
			useEffect(() => {
				const timer = setInterval(() => setNow(Date.now()), 60_000);
				return () => clearInterval(timer);
			}, []);

			// A notice fades after a few seconds.
			useEffect(() => {
				if (notice === null) return undefined;
				const timer = setTimeout(() => setNotice(null), NOTICE_MS);
				return () => clearTimeout(timer);
			}, [notice]);

			// The token panel and page notices render at the top of the scroll area:
			// bring them into view wherever the list was scrolled to.
			useEffect(() => {
				if (tokenOpen || notice !== null) bodyRef.current?.scrollTo({ top: 0, behavior: "smooth" });
			}, [tokenOpen, notice]);

			// Opening a repository remembers the list's scroll position; Back restores it.
			useEffect(() => {
				const scroller = bodyRef.current;
				if (!scroller) return;
				if (view.kind === "detail") {
					listScroll.current = scroller.scrollTop;
					return;
				}
				if (listScroll.current > 0) {
					const top = listScroll.current;
					requestAnimationFrame(() => bodyRef.current?.scrollTo({ top }));
				}
			}, [view]);

			const openRepo = useCallback(
				(repo) => {
					setView({ kind: "detail", fullName: repo.fullName });
					loadRepo(repo.fullName, false).catch(() => {});
				},
				[loadRepo],
			);

			const refresh = async () => {
				await loadOverview(true).catch(() => {});
				if (view.kind === "detail") await loadRepo(view.fullName, true).catch(() => {});
			};

			const userLogin = overview?.user?.login ?? status?.user?.login ?? "";
			const visible = useMemo(() => {
				if (!overview) return [];
				return sortRepos(filterRepos(overview.repos, { owner, query, visibility, userLogin }), sort);
			}, [overview, owner, query, visibility, sort, userLogin]);

			const intro = [];
			if (status?.user?.login) intro.push(status.user.login);
			if (overview?.fetchedAt) intro.push(tr("status.lastFetch", { time: relativeTime(tr, overview.fetchedAt, now) }));
			else if (!configured) intro.push(tr("status.notConfigured"));
			if (overview?.rate && overview.rate.limit !== null) intro.push(tr("rate", { remaining: fmtCount(overview.rate.remaining), limit: fmtCount(overview.rate.limit) }));
			if (intro.length === 0) intro.push(tr("page.intro"));

			let body;
			if (status === null && state.status.error === null) {
				body = h(Loading, { tr });
			} else if (status === null) {
				body = h(Notice, {
					message: errorText(tr, state.status.error),
					action: h("button", { type: "button", className: "dgh-btn", onClick: () => void loadStatus().catch(() => {}) }, h(Icon, { d: ICONS.refresh }), tr("toolbar.refresh")),
				});
			} else if (!configured) {
				body = h(Setup, { tr, status, actions: { saveToken }, onNotice: setNotice });
			} else if (view.kind === "detail") {
				const fallback = overview?.repos.find((repo) => repo.fullName === view.fullName) ?? null;
				body = h(RepoDetail, {
					tr,
					detail,
					fallback,
					webBase: status.webBase,
					onBack: () => setView({ kind: "list" }),
					now,
				});
				if (detail?.error) body = h(React.Fragment, null, h(Notice, { message: errorText(tr, detail.error), action: retryButton(tr, () => void loadRepo(view.fullName, true).catch(() => {})) }), body);
			} else if (overview === null && state.overview.error === null) {
				body = h(Skeleton, null);
			} else {
				const warnings = (overview?.warnings ?? []).map((warning) =>
					warning === "truncated" && overview.truncated
						? tr("warning.truncated", { count: fmtCount(overview.truncated.count), pages: overview.truncated.pages })
						: tr("warning." + warning),
				);
				body = h(
					React.Fragment,
					null,
					state.overview.error
						? h(Notice, {
								message: errorText(tr, state.overview.error),
								action: h(
									"span",
									{ className: "dgh-field" },
									retryButton(tr, () => void loadOverview(true).catch(() => {})),
									h("button", { type: "button", className: "dgh-btn", onClick: () => setTokenOpen(true) }, h(Icon, { d: ICONS.key }), tr("toolbar.token")),
								),
							})
						: null,
					...warnings.map((warning) => h(Notice, { kind: "warn", message: warning, key: warning })),
					overview
						? h(
								React.Fragment,
								null,
								h(Stats, { tr, overview }),
								h(Owners, { tr, overview, owner, onChange: setOwner, userLogin }),
								h(
									"div",
									{ className: "dgh-filters" },
									h("input", { className: "dgh-input", type: "search", value: query, placeholder: tr("filter.search"), "aria-label": tr("filter.search"), onChange: (event) => setQuery(event.target.value) }),
									h(
										"select",
										{ className: "dgh-select", value: visibility, "aria-label": tr("filter.visibility.label"), onChange: (event) => setVisibility(event.target.value) },
										...["all", "public", "private", "internal"].map((value) => h("option", { value, key: value }, tr("filter.visibility." + value))),
									),
									h(
										"select",
										{ className: "dgh-select", value: sort, "aria-label": tr("filter.sort.label"), onChange: (event) => setSort(event.target.value) },
										...["updated", "stars", "name"].map((value) => h("option", { value, key: value }, tr("filter.sort." + value))),
									),
									h("span", { className: "dgh-sectionMeta", "aria-label": tr("filter.count", { shown: fmtCount(visible.length), total: fmtCount(overview.repos.length) }) }, fmtCount(visible.length) + " / " + fmtCount(overview.repos.length)),
								),
								visible.length > 0
									? h(RepoList, { tr, repos: visible, userLogin, onOpen: openRepo, now })
									: h("div", { className: "dgh-empty" }, tr(overview.repos.length === 0 ? "list.empty" : "filter.empty")),
							)
						: null,
				);
			}

			return h(
				"div",
				{ className: "dgh-page", "data-github-explorer": "page" },
				h(
					"header",
					{ className: "dgh-head", "data-window-drag": true },
					h(
						"div",
						{ className: "dgh-heading" },
						h("h1", { className: "dgh-title" }, tr("page.title")),
						h("p", { className: "dgh-intro" }, ...intro.flatMap((text, index) => (index === 0 ? [text] : [h("span", { className: "dgh-dot", key: "dot" + index }), text]))),
					),
					h(
						"div",
						{ className: "dgh-toolbar" },
						configured && status.token
							? h(
									"button",
									{ type: "button", className: "dgh-btn", "aria-expanded": tokenOpen ? "true" : "false", "aria-controls": "dgh-token", onClick: () => setTokenOpen((open) => !open), title: tr("status.configured", { source: sourceLabel(tr, status.token.source) }) },
									h(Icon, { d: ICONS.key }),
									tr("toolbar.token"),
								)
							: null,
						h(
							"button",
							{ type: "button", className: "dgh-btn", disabled: !configured || state.overview.loading, "aria-busy": state.overview.loading ? "true" : undefined, onClick: () => void refresh() },
							h(Icon, { d: ICONS.refresh }),
							tr("toolbar.refresh"),
						),
						status
							? h("a", { className: "dgh-btn", href: status.user?.htmlUrl ?? status.webBase, target: "_blank", rel: "noopener noreferrer" }, tr("toolbar.openGithub"), h(Icon, { d: ICONS.external }))
							: null,
					),
				),
				h(
					"div",
					{ className: "dgh-body", ref: bodyRef },
					notice ? h(Notice, { kind: notice.kind, message: notice.text }) : null,
					configured && tokenOpen ? h(TokenPanel, { tr, status, actions: { saveToken, removeToken }, onClose: () => setTokenOpen(false), onNotice: setNotice }) : null,
					body,
				),
			);
		}

		/* ---------------------------------------------------------------- */
		/* plugin                                                            */
		/* ---------------------------------------------------------------- */

		const inject = ["slots", "locale"];

		function apply(ctx) {
			console.info("[github-explorer] client bundle " + BUILD);
			// A page can materialize the same plugin bundle for more than one Host
			// row; a second registration with the same cell id would throw.
			if (globalThis.__DSH_GITHUB_EXPLORER_APPLIED__ === true) return;
			globalThis.__DSH_GITHUB_EXPLORER_APPLIED__ = true;
			ctx.effect(() => () => {
				globalThis.__DSH_GITHUB_EXPLORER_APPLIED__ = false;
			}, "github-explorer: release the apply guard");
			ensureStyle();
			ctx.effect(() => () => removeStyle(), "github-explorer: styles");
			ctx.effect(() => ctx.locale.register(NS, DICTS), "github-explorer: dictionaries");
			const t = typeof ctx.locale?.bind === "function" ? ctx.locale.bind(NS) : (key, slots) => fill(Object.hasOwn(en, key) ? en[key] : key, slots);

			const request = createRequest(typeof fetch === "function" ? fetch : null);
			const store = createStore(request);

			// The page is a global panel beside Plugins and Automation tasks: it
			// belongs to the profile, not to a Session, and the sidebar entry
			// selects it through the shared id.
			ctx.slots.inject("main", function* () {
				yield ctx.slots.register(
					{
						name: "main",
						key: PANEL_ID,
						locale: NS,
						inject: () => ({
							loadStatus: store.actions.loadStatus,
							loadOverview: store.actions.loadOverview,
							loadRepo: store.actions.loadRepo,
							saveToken: store.actions.saveToken,
							removeToken: store.actions.removeToken,
							// Bare subscribe/getSnapshot callbacks for components that read the store directly.
							ghSubscribe: store.source.subscribe,
							ghGetSnapshot: store.source.getSnapshot,
							// The documented place for a bare observable: becomes `useGh(selector)` on the component.
							hooks: { gh: store.source },
						}),
					},
					GitHubPage,
				);
			});
			ctx.slots.inject("sidebar.panellist", () =>
				ctx.slots.register(
					{
						name: "sidebar.panellist",
						id: PANEL_ID,
						order: PANEL_ORDER,
						label: () => t("panel"),
						locale: NS,
					},
					PanelIcon,
				),
			);
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.BUILD = BUILD;
		exports.ROUTE = ROUTE;
		exports.PANEL_ID = PANEL_ID;
		exports.PANEL_ORDER = PANEL_ORDER;
		exports.NS = NS;
		exports.dictionaries = DICTS;
		exports.dictionariesMatch = dictionariesMatch;
		exports.translator = translator;
		exports.errorText = errorText;
		exports.fill = fill;
		exports.fmtCount = fmtCount;
		exports.fmtSize = fmtSize;
		exports.fmtDate = fmtDate;
		exports.relativeTime = relativeTime;
		exports.initials = initials;
		exports.filterRepos = filterRepos;
		exports.sortRepos = sortRepos;
		exports.ownerSummaries = ownerSummaries;
		exports.sortCollaborators = sortCollaborators;
		exports.createRequest = createRequest;
		exports.createStore = createStore;
		exports.PanelIcon = PanelIcon;
		exports.components = { GitHubPage, Setup, TokenPanel, Stats, Owners, RepoRow, RepoDetail, Notice, Loading };
		return module.exports;
	},
});
