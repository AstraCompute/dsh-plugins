/**
 * dsh-file-tree — Client half.
 *
 * One entry in the `conversation.view` list slot (the header tab row where
 * Chat and Trajectory live), `order: 20`, so the tab sits after 轨迹.
 *
 * Data: one Host route `POST /dsh-file-tree` (`tree`, `inspect`) returns a
 * whole-project scan (see index.js / lib/walk.js). The view draws it two ways:
 * a windowed collapsible tree with a parent-relative size bar on every row, and
 * a squarified treemap with drill-down. Both share the search box, the hidden
 * toggle and the sort mode; a footer shows the selection or the scan summary.
 *
 * Never-break-the-app rules (the Host's loader and slot error boundaries are
 * the outer layers; these are ours):
 *   - `apply` catches everything and skips registration when the slot service
 *     is missing or has a different shape.
 *   - the view root is an error boundary, so a render crash shows an inline
 *     error card instead of unmounting the conversation.
 *   - every style is scoped under `.dft-root`; nothing global is touched.
 */
window.__ModuleLoader__.load({
	id: "dsh-file-tree",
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
		const NS = "file-tree";
		const ROUTE = "/dsh-file-tree";
		const ROW_H = 26;
		const OVERSCAN = 8;
		const EXPAND_DEPTH = 1;

		/* ---------------------------------------------------------------- */
		/* styles (all under .dft-root)                                      */
		/* ---------------------------------------------------------------- */

		const CSS = `
		/* An inline-size container, so the narrow rules below follow the view's own
   width (the conversation column), not the window's. */
		.dft-root{isolation:isolate;container-type:inline-size;display:flex;flex-direction:column;overflow:hidden;height:100%;min-height:0;width:100%;box-sizing:border-box;color:var(--dsw-alias-label-primary,#ececec);background:var(--dsw-alias-bg-layer-1,transparent);font-size:13px;line-height:18px;--dft-clearance:calc(var(--dsh-composer-height,152px) + 16px);--dft-muted:var(--dsw-alias-label-tertiary,#9a9a9a);--dft-line:var(--dsw-alias-border-l2,rgba(128,128,128,.28));--dft-hover:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));--dft-accent:var(--dsw-alias-state-business-primary,#4d8dff)}
		.dft-root *{box-sizing:border-box}
		.dft-toolbar{position:sticky;top:0;z-index:4;flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;padding:4px 8px;border-bottom:.5px solid var(--dft-line);background:var(--dsw-alias-bg-layer-1,transparent)}
		.dft-seg{display:inline-flex;border:.5px solid var(--dft-line);border-radius:var(--dsw-radius-sm,6px);overflow:hidden}
		.dft-btn{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:.5px solid transparent;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,#c9c9c9);font:inherit;font-size:12px;line-height:22px;white-space:nowrap;cursor:pointer}
		.dft-seg .dft-btn{border-radius:0;height:23px}
		.dft-btn:hover:not(:disabled){background:var(--dft-hover);color:var(--dsw-alias-label-primary,#ececec)}
		.dft-btn[aria-pressed=true]{background:var(--dsw-alias-bg-base,#1e1e1f);color:var(--dsw-alias-label-primary,#ececec);box-shadow:inset 0 0 0 .5px var(--dft-line)}
		.dft-btn:disabled{opacity:.45;cursor:default}
		.dft-btn:focus-visible,.dft-search:focus-visible,.dft-row:focus-visible,.dft-tile:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dft-accent));outline-offset:-1px}
		.dft-btn svg,.dft-row svg,.dft-search svg,.dft-crumb svg,.dft-foot svg{width:14px;height:14px;flex:none}
		.dft-search{display:inline-flex;align-items:center;gap:4px;height:24px;min-width:120px;flex:1 1 160px;max-width:320px;padding:0 8px;border:.5px solid var(--dft-line);border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-base,transparent);color:var(--dft-muted)}
		.dft-search input{flex:1;min-width:0;padding:0;border:none;background:transparent;color:inherit;font:inherit;font-size:12px;outline:none}
		.dft-spacer{flex:1 1 auto}
		.dft-summary{color:var(--dft-muted);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
		.dft-body{flex:1;min-height:0;display:flex;flex-direction:column;padding-bottom:var(--dft-clearance)}
		.dft-crumbs{flex:none;display:flex;align-items:center;gap:2px;min-width:0;padding:4px 8px;border-bottom:.5px solid var(--dft-line);overflow:hidden}
		.dft-crumb{display:inline-flex;align-items:center;gap:4px;max-width:220px;padding:2px 6px;border:none;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,#c9c9c9);font:inherit;font-size:12px;white-space:nowrap;cursor:pointer;overflow:hidden}
		.dft-crumb:hover:not(:disabled){background:var(--dft-hover);color:var(--dsw-alias-label-primary,#ececec)}
		.dft-crumb:disabled{cursor:default;color:var(--dsw-alias-label-primary,#ececec)}
		.dft-crumbName{overflow:hidden;text-overflow:ellipsis}
		.dft-crumbSep{color:var(--dft-muted);font-size:11px}
		.dft-scroll{flex:1;min-height:0;overflow:auto;position:relative;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2,#555);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2,#666)}
		.dft-row{display:grid;grid-template-columns:16px 16px minmax(80px,1fr) auto 84px;align-items:center;height:26px;padding:0 10px 0 0;gap:8px;white-space:nowrap;cursor:default;color:inherit;font:inherit}
		.dft-row:hover{background:var(--dft-hover)}
		.dft-row[data-selected=true]{background:color-mix(in srgb,var(--dft-accent) 16%,transparent)}
		.dft-row[data-dim=true]{opacity:.45}
		.dft-row[data-match=true] .dft-name{color:var(--dsw-alias-label-primary,#ececec)}
		.dft-row[data-match=true] .dft-name mark{background:color-mix(in srgb,var(--dft-accent) 35%,transparent);color:inherit;border-radius:2px}
		.dft-twist{width:16px;height:16px;display:inline-flex;align-items:center;justify-content:center;border:none;border-radius:3px;background:transparent;color:var(--dft-muted);cursor:pointer;padding:0}
		.dft-twist:hover{background:var(--dft-hover);color:var(--dsw-alias-label-primary,#ececec)}
		.dft-twist svg{transition:transform .12s ease}
		.dft-twist[aria-expanded=true] svg{transform:rotate(90deg)}
		.dft-name{min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-secondary,#c9c9c9)}
		.dft-row[data-selected=true] .dft-name{color:var(--dsw-alias-label-primary,#ececec)}
		.dft-name[data-dir=true]{color:var(--dsw-alias-label-primary,#ececec);font-weight:500}
		.dft-meta{color:var(--dft-muted);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;text-align:right;min-width:48px}
		.dft-bar{position:relative;height:6px;border-radius:3px;background:var(--dft-hover);overflow:hidden}
		.dft-bar i{position:absolute;top:0;bottom:0;left:0;min-width:2px;border-radius:inherit;background:var(--dft-accent)}
		.dft-bar[data-kind=dir] i{background:var(--dsw-alias-state-warn-primary,#f59e0b)}
		.dft-map{flex:1;min-height:0;position:relative;margin:8px 10px 0;overflow:hidden;border-radius:var(--dsw-radius-sm,6px)}
		/* A <button> never shrinks below its own padding in Chromium, so the tile
   carries none and an inner box holds the padding; tiny tiles then fit. */
.dft-tile{position:absolute;border:none;border-radius:4px;padding:0;overflow:hidden;color:#fff;text-align:left;font:inherit;font-size:12px;line-height:16px;cursor:pointer;text-shadow:0 1px 2px rgba(0,0,0,.55);box-shadow:inset 0 0 0 1px rgba(255,255,255,.14);min-width:0;min-height:0}
.dft-tileBody{display:block;box-sizing:border-box;height:100%;padding:4px 8px;overflow:hidden;pointer-events:none;background:inherit}
		.dft-tile:hover{filter:brightness(1.12)}
		.dft-tile[data-selected=true]{box-shadow:inset 0 0 0 2px #fff}
		.dft-tile[data-kind=file]{cursor:default}
		.dft-tileName{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
		.dft-tileSize{display:block;font-size:10px;line-height:13px;opacity:.85;font-variant-numeric:tabular-nums}
		.dft-foot{flex:none;display:flex;align-items:center;gap:8px;min-width:0;padding:4px 8px;border-top:.5px solid var(--dft-line);color:var(--dsw-alias-label-secondary,#c9c9c9);font-size:12px}
		.dft-footPath{min-width:0;flex:1 1 auto;display:flex;align-items:center;gap:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
		.dft-footPath svg{color:var(--dft-muted)}
		.dft-footMeta{flex:none;color:var(--dft-muted);font-variant-numeric:tabular-nums;white-space:nowrap}
		.dft-state{padding:40px 16px;text-align:center;color:var(--dft-muted);font-size:12px;line-height:18px}
		.dft-stateTitle{color:var(--dsw-alias-label-secondary,#c9c9c9);font-size:13px;margin-bottom:4px}
		.dft-state .dft-btn{margin-top:10px;border-color:var(--dft-line)}
		.dft-warn{display:inline-block;padding:0 6px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f59e0b) 22%,transparent);color:var(--dsw-alias-state-warn-secondary,#f7ad31);font-size:10px;line-height:16px}
		@container (max-width:560px){.dft-row{grid-template-columns:16px 16px minmax(60px,1fr) auto}.dft-bar{display:none}.dft-summary{display:none}}
		@container (max-width:420px){.dft-row{grid-template-columns:16px 16px minmax(60px,1fr)}.dft-meta{display:none}}
		`.replaceAll(/^\t\t/gm, "");

		const STYLE_ID = "dsh-file-tree";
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
			"view.label": "文件树",
			"toolbar.tree": "目录树",
			"toolbar.map": "矩形图",
			"toolbar.search": "搜索文件或文件夹",
			"toolbar.hidden": "隐藏文件",
			"toolbar.hiddenOn": "隐藏文件：显示",
			"toolbar.sortName": "按名称",
			"toolbar.sortSize": "按大小",
			"toolbar.refresh": "重新扫描",
			"crumbs.root": "根目录",
			"row.items": "{files} 个文件 · {dirs} 个文件夹",
			"row.files": "{files} 个文件",
			"row.cut.depth": "已达深度上限，未继续扫描",
			"row.cut.entries": "已达条目上限，未继续扫描",
			"row.error": "无法读取（{code}）",
			"row.link": "链接",
			"map.empty": "这个目录里没有可显示的内容",
			"map.hint": "点击色块进入文件夹；面包屑返回",
			"foot.summary": "{files} 个文件 · {dirs} 个文件夹 · 共 {size}",
			"foot.scanned": "扫描 {ms} · {gitignores} 个 .gitignore",
			"foot.truncated": "已达 {entries} 条上限，仅显示部分 · 可在插件配置调高 maxEntries",
			"foot.modified": "修改于 {date}",
			"foot.copy": "复制路径",
			"foot.copied": "已复制",
			"foot.copyFailed": "复制失败",
			"state.loading": "正在扫描项目目录…",
			"state.empty": "项目目录是空的",
			"state.noMatch": "没有匹配「{query}」的文件",
			"state.error": "文件树读取失败：{message}",
			"state.retry": "重试",
			"state.crash": "文件树视图出错了：{message}",
			"error.NO_PROJECT": "当前会话没有项目目录。",
			"error.PROJECT_UNREADABLE": "项目目录无法读取：{message}",
			"error.INVALID_REQUEST": "请求无效。",
			"error.FORBIDDEN": "请求被拒绝（非同源）。",
			"error.generic": "操作失败：{message}",
		};
		const en = {
			"view.label": "File Tree",
			"toolbar.tree": "Tree",
			"toolbar.map": "Treemap",
			"toolbar.search": "Search files or folders",
			"toolbar.hidden": "Hidden files",
			"toolbar.hiddenOn": "Hidden files: shown",
			"toolbar.sortName": "By name",
			"toolbar.sortSize": "By size",
			"toolbar.refresh": "Rescan",
			"crumbs.root": "Root",
			"row.items": "{files} files · {dirs} folders",
			"row.files": "{files} files",
			"row.cut.depth": "Depth cap reached, not scanned further",
			"row.cut.entries": "Entry cap reached, not scanned further",
			"row.error": "Unreadable ({code})",
			"row.link": "link",
			"map.empty": "Nothing to show in this folder",
			"map.hint": "Click a tile to open its folder; the breadcrumb goes back",
			"foot.summary": "{files} files · {dirs} folders · {size}",
			"foot.scanned": "scanned in {ms} · {gitignores} .gitignore(s)",
			"foot.truncated": "entry cap {entries} reached, showing part of the project · raise maxEntries in the plugin config",
			"foot.modified": "modified {date}",
			"foot.copy": "Copy path",
			"foot.copied": "Copied",
			"foot.copyFailed": "Copy failed",
			"state.loading": "Scanning the project directory…",
			"state.empty": "The project directory is empty",
			"state.noMatch": "Nothing matches “{query}”",
			"state.error": "File tree unavailable: {message}",
			"state.retry": "Retry",
			"state.crash": "The file tree view crashed: {message}",
			"error.NO_PROJECT": "This session has no project directory.",
			"error.PROJECT_UNREADABLE": "The project directory cannot be read: {message}",
			"error.INVALID_REQUEST": "Invalid request.",
			"error.FORBIDDEN": "Request refused (not same-origin).",
			"error.generic": "Operation failed: {message}",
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
		/* formatting                                                        */
		/* ---------------------------------------------------------------- */

		function fmtSize(value) {
			const n = Number.isFinite(value) ? Math.max(0, value) : 0;
			if (n < 1024) return n + " B";
			const units = ["KB", "MB", "GB", "TB"];
			let v = n / 1024;
			let i = 0;
			while (v >= 1024 && i < units.length - 1) {
				v /= 1024;
				i += 1;
			}
			return (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + " " + units[i];
		}
		function fmtInt(value) {
			return Number.isFinite(value) ? Math.round(value).toLocaleString("en-US") : "—";
		}
		function fmtMs(value) {
			if (!Number.isFinite(value)) return "—";
			return value < 1000 ? Math.round(value) + " ms" : (value / 1000).toFixed(1) + " s";
		}
		function fmtDate(ms) {
			if (!Number.isFinite(ms)) return "—";
			try {
				return new Intl.DateTimeFormat(undefined, { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
			} catch {
				return new Date(ms).toISOString().slice(0, 10);
			}
		}
		/** Middle-ellipsize a path so its tail stays readable. */
		function fmtPath(text, max) {
			const limit = max ?? 72;
			if (typeof text !== "string" || text.length <= limit) return text ?? "";
			const head = Math.ceil((limit - 1) * 0.4);
			return text.slice(0, head) + "…" + text.slice(text.length - (limit - 1 - head));
		}

		const KIND_RULES = [
			["code", /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|pyi|rb|rs|go|java|kt|kts|swift|m|m[mm]|c|cc|cpp|cxx|h|hpp|hxx|cs|php|lua|sh|bash|zsh|fish|ps1|psm1|scala|dart|r|pl|ex|exs|erl|hrl|clj|cljs|hs|ml|mli|fs|fsx|vb|groovy|gradle|cmake|makefile)$/i, "#60a5fa"],
			["markup", /\.(?:html?|xhtml|css|scss|sass|less|styl|pug|jade)$/i, "#fb923c"],
			["data", /\.(?:json|json5|jsonc|ya?ml|toml|xml|plist|proto|graphql|gql|ini|cfg|conf|env|lock|editorconfig|csv|tsv)$/i, "#34d399"],
			["doc", /\.(?:md|mdx|rst|txt|pdf|docx?|pptx?|xlsx?|odt|pages|tex|bib)$/i, "#38bdf8"],
			["image", /\.(?:png|apng|jpe?g|gif|webp|avif|ico|icns|bmp|tiff?|psd|ai|sketch|fig)$/i, "#a78bfa"],
			["media", /\.(?:mp[34]|m4[av]|wav|ogg|flac|aac|mov|avi|mkv|webm|wmv)$/i, "#f472b6"],
			["archive", /\.(?:zip|tar|tgz|gz|bz2|xz|7z|rar|zst|dmg|iso|jar|war)$/i, "#fb7185"],
			["binary", /\.(?:exe|dll|so|dylib|bin|wasm|class|o|obj|lib|app)$/i, "#94a3b8"],
		];
		/** File class of a name, for the row icon colour and the kind badge. */
		function fileKind(name) {
			const lower = name.toLowerCase();
			for (const [kind, re] of KIND_RULES) if (re.test(lower)) return kind;
			if (lower.startsWith("dockerfile") || lower === "makefile" || lower === "license" || lower.startsWith("readme")) return "doc";
			return "other";
		}
		const KIND_COLORS = Object.fromEntries(KIND_RULES.map(([kind, , color]) => [kind, color]));
		KIND_COLORS.other = "#9ca3af";

		/* ---------------------------------------------------------------- */
		/* icons                                                             */
		/* ---------------------------------------------------------------- */

		function svg(paths, viewBox) {
			return h("svg", { viewBox: viewBox ?? "0 0 16 16", "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" }, ...paths);
		}
		const IconChevron = () => svg([h("path", { d: "M6 4l4 4-4 4", key: "p" })]);
		const IconSearch = () => svg([h("circle", { cx: "7", cy: "7", r: "4", key: "c" }), h("path", { d: "M10 10l3.5 3.5", key: "p" })]);
		const IconRefresh = () => svg([h("path", { d: "M13 8a5 5 0 1 1-1.5-3.5", key: "a" }), h("path", { d: "M13 3v3h-3", key: "b" })]);
		const IconEye = () => svg([h("path", { d: "M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z", key: "a" }), h("circle", { cx: "8", cy: "8", r: "2", key: "b" })]);
		const IconEyeOff = () => svg([h("path", { d: "M2.5 2.5l11 11", key: "a" }), h("path", { d: "M6.2 6.3A2 2 0 0 0 9.7 9.8", key: "b" }), h("path", { d: "M3 5.3C1.9 6.6 1.5 8 1.5 8s2.5 4.5 6.5 4.5c1.1 0 2.1-.3 3-.8", key: "c" })]);
		const IconTree = () => svg([h("path", { d: "M3 3v10M3 5h4M3 8h4M3 11h4", key: "a" }), h("circle", { cx: "10", cy: "5", r: "1.5", key: "b" }), h("circle", { cx: "10", cy: "8", r: "1.5", key: "c" }), h("circle", { cx: "10", cy: "11", r: "1.5", key: "d" })]);
		const IconMap = () => svg([h("rect", { x: "2", y: "2", width: "12", height: "12", rx: "1.5", key: "a" }), h("path", { d: "M8 2v7M8 9h6M8 9v5", key: "b" })]);
		const IconSort = () => svg([h("path", { d: "M5 3v10M5 13l-2.5-2.5M5 13l2.5-2.5", key: "a" }), h("path", { d: "M11 13V3M11 3L8.5 5.5M11 3l2.5 2.5", key: "b" })]);
		const IconCopy = () => svg([h("rect", { x: "5", y: "5", width: "8", height: "8", rx: "1.5", key: "a" }), h("path", { d: "M11 5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5.5A1.5 1.5 0 0 0 4 11h1", key: "b" })]);
		const IconFolder = ({ open }) => h("svg", { viewBox: "0 0 16 16", "aria-hidden": "true", fill: "#f59e0b", stroke: "#b45309", "stroke-width": "0.8", "stroke-linejoin": "round" },
			h("path", { d: open ? "M1.5 4.5A1.5 1.5 0 0 1 3 3h3l1.5 1.5H12A1.5 1.5 0 0 1 13.5 6v1H4.2a1.5 1.5 0 0 0-1.4 1L1.5 12z" : "M1.5 4A1.5 1.5 0 0 1 3 2.5h3l1.5 1.5H13A1.5 1.5 0 0 1 14.5 5.5v6A1.5 1.5 0 0 1 13 13H3a1.5 1.5 0 0 1-1.5-1.5z", key: "b" }),
			open ? h("path", { d: "M4.2 7.5h10.1a1 1 0 0 1 .95 1.3l-1.6 3.7a1.5 1.5 0 0 1-1.4 1H2.3z", fill: "#fbbf24", key: "o" }) : null);
		const IconFile = ({ color }) => h("svg", { viewBox: "0 0 16 16", "aria-hidden": "true", fill: "none", stroke: color ?? "#9ca3af", "stroke-width": "1.3", "stroke-linejoin": "round" },
			h("path", { d: "M3.5 2.5A1 1 0 0 1 4.5 1.5h4.5l3.5 3.5v8a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1z", key: "b" }),
			h("path", { d: "M9 1.5V5h3.5", key: "c" }));
		const IconLink = () => svg([h("path", { d: "M6.5 9.5l3-3", key: "a" }), h("path", { d: "M7.5 5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M8.5 11l-1 1A2.5 2.5 0 0 1 4 8.5l1-1", key: "b" })], "0 0 16 16");

		/* ---------------------------------------------------------------- */
		/* pure helpers (exported for tests)                                 */
		/* ---------------------------------------------------------------- */

		/** Compare two children like a file browser: directories first, then the chosen key. */
		function sortChildren(children, mode) {
			const list = [...children];
			list.sort((a, b) => {
				const ad = a.type === "dir" ? 0 : 1;
				const bd = b.type === "dir" ? 0 : 1;
				if (ad !== bd) return ad - bd;
				if (mode === "size" && a.size !== b.size) return b.size - a.size;
				const x = a.name.toLowerCase();
				const y = b.name.toLowerCase();
				if (x === y) return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
				return x.localeCompare(y, "en", { numeric: true, sensitivity: "base" });
			});
			return list;
		}

		/** Paths of every directory worth opening by default: the root and its shallow folders. */
		function defaultExpanded(tree, maxDepth) {
			const out = new Set([""]);
			const walk = (node, rel, depth) => {
				if (node.type !== "dir" && node.type !== "root") return;
				if (depth >= maxDepth) return;
				for (const child of node.children ?? []) {
					if (child.type !== "dir") continue;
					const childRel = rel === "" ? child.name : rel + "/" + child.name;
					out.add(childRel);
					walk(child, childRel, depth + 1);
				}
			};
			walk(tree, "", 0);
			return out;
		}

		/**
		 * Mark every node whose name (or a descendant's) matches `query`; the
		 * returned Set holds the paths of matching rows and their ancestors.
		 * @param tree - scan root.
		 * @param query - lower-cased text; empty matches everything.
		 */
		function matchPaths(tree, query) {
			if (query === "") return null;
			const hits = new Set();
			const visit = (node, rel) => {
				let matched = node.type !== "root" && node.name.toLowerCase().includes(query);
				for (const child of node.children ?? []) {
					const childRel = rel === "" ? child.name : rel + "/" + child.name;
					if (visit(child, childRel)) matched = true;
				}
				if (matched) hits.add(rel);
				return matched;
			};
			visit(tree, "");
			return hits;
		}

		/**
		 * The tree as flat rows: only expanded directories contribute children
		 * (a search opens the folders on the way to a hit), hidden entries stay
		 * out unless asked, and search keeps matching rows highlighted with
		 * their ancestors dimmed so the structure stays readable.
		 * @param tree - scan root.
		 * @param expanded - Set of open directory paths.
		 * @param options - `{ sort, showHidden, hits }`.
		 * @returns rows: `{ path, name, depth, node, share, match, dim }`.
		 */
		function flattenTree(tree, expanded, options) {
			const { sort, showHidden, hits } = options;
			const rows = [];
			const visit = (node, rel, depth, parentSize) => {
				for (const child of sortChildren(node.children ?? [], sort)) {
					const childRel = rel === "" ? child.name : rel + "/" + child.name;
					if (child.hidden && !showHidden) continue;
					const inSearch = hits !== null;
					if (inSearch && !hits.has(childRel)) continue;
					const isDir = child.type === "dir";
					const byName = child.name.toLowerCase().includes(options.query);
					rows.push({
						path: childRel, name: child.name, depth, node: child,
						share: parentSize > 0 ? Math.min(1, child.size / parentSize) : 0,
						// In a search, rows hit by name are highlighted and the
						// folders leading to them stay readable but dimmed.
						match: inSearch && byName,
						dim: inSearch && !byName,
					});
					// In a search the folders on the way to a hit open themselves, so a
					// match is never hidden behind a collapsed directory.
					if (isDir && (expanded.has(childRel) || inSearch)) visit(child, childRel, depth + 1, child.size);
				}
			};
			visit(tree, "", 0, tree.size);
			return rows;
		}

		/**
		 * Squarified treemap (Bracke): fills `rect` with `items` by `weight`.
		 * @param items - `{ weight }` records, any order.
		 * @param rect - `{ x, y, w, h }`.
		 * @returns the same records plus `x, y, w, h` covering `rect` (sum of areas = w·h).
		 */
		function layoutTreemap(items, rect) {
			const out = [];
			const total = items.reduce((sum, item) => sum + Math.max(0, item.weight || 0), 0);
			if (items.length === 0 || total <= 0 || !(rect.w > 0) || !(rect.h > 0)) return out;
			const scale = (rect.w * rect.h) / total;
			let x = rect.x, y = rect.y, w = rect.w, hgt = rect.h;
			const area = (item) => Math.max(0, item.weight || 0) * scale;
			const worst = (row, side) => {
				const s = row.reduce((sum, item) => sum + area(item), 0);
				if (s <= 0) return Number.POSITIVE_INFINITY;
				let max = 0, min = Number.POSITIVE_INFINITY;
				for (const item of row) {
					const a = area(item);
					if (a > max) max = a;
					if (a < min) min = a;
				}
				return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
			};
			const place = (row) => {
				const s = row.reduce((sum, item) => sum + area(item), 0);
				if (s <= 0) return;
				if (w >= hgt) {
					const rw = Math.min(w, s / hgt);
					let cy = y;
					for (const item of row) {
						const rh = rw > 0 ? area(item) / rw : 0;
						out.push({ ...item, x, y: cy, w: rw, h: Math.min(rh, y + hgt - cy) });
						cy += rh;
					}
					x += rw; w -= rw;
				} else {
					const rh = Math.min(hgt, s / w);
					let cx = x;
					for (const item of row) {
						const rw = rh > 0 ? area(item) / rh : 0;
						out.push({ ...item, x: cx, y, w: Math.min(rw, x + w - cx), h: rh });
						cx += rw;
					}
					y += rh; hgt -= rh;
				}
			};
			let row = [];
			for (const item of items) {
				if (row.length === 0 || worst(row, Math.min(w, hgt)) >= worst([...row, item], Math.min(w, hgt))) {
					row.push(item);
				} else {
					place(row);
					row = [item];
				}
			}
			if (row.length > 0) place(row);
			return out;
		}

		/** Walk `tree` down `names`; the root for an empty path, null for a miss. */
		function nodeAt(tree, names) {
			let node = tree;
			for (const name of names) {
				node = (node.children ?? []).find((child) => child.name === name);
				if (node === undefined) return null;
			}
			return node ?? null;
		}

		/* ---------------------------------------------------------------- */
		/* store: one scan per Session                                       */
		/* ---------------------------------------------------------------- */

		const store = { data: new Map(), inflight: new Map(), listeners: new Map() };
		const EMPTY = Object.freeze({ value: null, error: null, loading: false, at: 0 });

		function emit(key) {
			for (const listener of store.listeners.get(key) ?? []) listener();
		}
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
				throw error;
			}
		}

		function load(key, refresh) {
			if (key === "") return Promise.resolve();
			const running = store.inflight.get(key);
			if (running !== undefined) return running;
			store.data.set(key, { value: store.data.get(key)?.value ?? null, error: null, loading: true, at: Date.now() });
			emit(key);
			const run = request({ action: "tree", sessionId: key, refresh: refresh === true }).then((value) => {
				store.data.set(key, { value, error: null, loading: false, at: Date.now() });
			}).catch((error) => {
				store.data.set(key, { value: null, error, loading: false, at: Date.now() });
			}).finally(() => {
				store.inflight.delete(key);
				emit(key);
			});
			store.inflight.set(key, run);
			return run;
		}
		function subscribe(key, listener) {
			let set = store.listeners.get(key);
			if (!set) {
				set = new Set();
				store.listeners.set(key, set);
			}
			set.add(listener);
			return () => {
				set.delete(listener);
				if (set.size === 0) store.listeners.delete(key);
			};
		}
		function snapshotOf(key) {
			return store.data.get(key) ?? EMPTY;
		}
		function useTree(sessionId) {
			const key = typeof sessionId === "string" ? sessionId : "";
			const read = useCallback(() => snapshotOf(key), [key]);
			const sub = useCallback((listener) => subscribe(key, listener), [key]);
			const snapshot = useSyncExternalStore(sub, read, read);
			const [nonce, setNonce] = useState(0);
			const refresh = useCallback(() => {
				void load(key, true);
				setNonce((n) => n + 1);
			}, [key]);
			useEffect(() => {
				void load(key, false);
			}, [key, nonce]);
			return { ...snapshot, refresh };
		}

		/* ---------------------------------------------------------------- */
		/* components                                                        */
		/* ---------------------------------------------------------------- */

		function StateCard({ title, children, action }) {
			return h("div", { className: "dft-state", role: "status", "data-dft-state": "" },
				h("div", { className: "dft-stateTitle" }, title),
				children,
				action ?? null);
		}

		function Toolbar({ view, onView, query, onQuery, showHidden, onHidden, sort, onSort, busy, onRefresh }) {
			return h("div", { className: "dft-toolbar", role: "toolbar", "data-dft-toolbar": "" },
				h("div", { className: "dft-seg", role: "group", "aria-label": tr("view.label") },
					h("button", { type: "button", className: "dft-btn", "aria-pressed": view === "tree", onClick: () => onView("tree"), title: tr("toolbar.tree") }, h(IconTree), tr("toolbar.tree")),
					h("button", { type: "button", className: "dft-btn", "aria-pressed": view === "map", onClick: () => onView("map"), title: tr("toolbar.map") }, h(IconMap), tr("toolbar.map"))),
				h("label", { className: "dft-search" },
					h(IconSearch),
					h("input", { type: "search", value: query, placeholder: tr("toolbar.search"), onChange: (e) => onQuery(e.target.value), "aria-label": tr("toolbar.search") })),
				h("button", { type: "button", className: "dft-btn", "aria-pressed": showHidden, onClick: onHidden, title: showHidden ? tr("toolbar.hiddenOn") : tr("toolbar.hidden") }, showHidden ? h(IconEye) : h(IconEyeOff)),
				h("button", { type: "button", className: "dft-btn", onClick: () => onSort(sort === "size" ? "name" : "size"), title: sort === "size" ? tr("toolbar.sortSize") : tr("toolbar.sortName") }, h(IconSort), sort === "size" ? tr("toolbar.sortSize") : tr("toolbar.sortName")),
				h("button", { type: "button", className: "dft-btn", onClick: onRefresh, disabled: busy, title: tr("toolbar.refresh") }, h(IconRefresh), tr("toolbar.refresh")),
				h("span", { className: "dft-spacer" }));
		}

		function SizeBar({ share, kind }) {
			return h("span", { className: "dft-bar", "data-kind": kind, "aria-hidden": "true" }, h("i", { style: { width: (share * 100).toFixed(2) + "%" } }));
		}

		function rowMeta(node, t) {
			if (node.type === "dir") {
				if (node.cut === "depth") return t("row.cut.depth");
				if (node.cut === "entries") return t("row.cut.entries");
				if (node.error) return fill(t("row.error"), { code: node.error });
				return node.dirs > 0 ? fill(t("row.items"), { files: fmtInt(node.files), dirs: fmtInt(node.dirs) }) : fill(t("row.files"), { files: fmtInt(node.files) });
			}
			if (node.type === "symlink") return t("row.link") + " · " + fmtSize(node.size);
			return fmtSize(node.size);
		}

		/** Highlight the matched part of a name. */
		function nameWithMatch(name, query) {
			if (query === "") return name;
			const lower = name.toLowerCase();
			const at = lower.indexOf(query);
			if (at < 0) return name;
			return [name.slice(0, at), h("mark", { key: "m" }, name.slice(at, at + query.length)), name.slice(at + query.length)];
		}

		function TreeRow({ row, index, expanded, selected, query, onToggle, onSelect }) {
			const { node } = row;
			const isDir = node.type === "dir";
			const open = isDir && expanded.has(row.path);
			const icon = isDir ? h(IconFolder, { open }) : node.type === "symlink" ? h(IconLink) : h(IconFile, { color: KIND_COLORS[fileKind(node.name)] });
			return h("div", {
				className: "dft-row", role: "treeitem", "aria-level": row.depth + 1, "aria-expanded": isDir ? open : undefined, "aria-selected": selected,
				tabIndex: 0, "data-selected": selected, "data-dim": row.dim, "data-match": row.match, "data-dft-row": row.path, title: row.path,
				style: { paddingLeft: (6 + row.depth * 14) + "px" },
				onClick: (e) => { onSelect(row); if (isDir && e.detail === 2) onToggle(row.path); },
				onKeyDown: (e) => {
					if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(row); if (isDir && e.key === "Enter") onToggle(row.path); }
					else if (e.key === "ArrowRight" && isDir && !open) { e.preventDefault(); onToggle(row.path); }
					else if (e.key === "ArrowLeft" && isDir && open) { e.preventDefault(); onToggle(row.path); }
					else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
						e.preventDefault();
						const rows = Array.from(e.currentTarget.parentElement?.querySelectorAll(".dft-row") ?? []);
						const at = rows.indexOf(e.currentTarget) + (e.key === "ArrowDown" ? 1 : -1);
						rows[at]?.focus();
					}
				},
			},
				isDir
					? h("button", { type: "button", className: "dft-twist", "aria-expanded": open, "aria-label": open ? "Collapse" : "Expand", tabIndex: -1, onClick: (e) => { e.stopPropagation(); onToggle(row.path); } }, h(IconChevron))
					: h("span", { className: "dft-twist", "aria-hidden": "true" }),
				icon,
				h("span", { className: "dft-name", "data-dir": isDir }, nameWithMatch(node.name, row.match ? query : "")),
				h("span", { className: "dft-meta" }, rowMeta(node, tr)),
				h(SizeBar, { share: row.share, kind: isDir ? "dir" : "file" }));
		}

		/** Windowed list: only the rows near the viewport are in the DOM. */
		function TreeList({ rows, expanded, selected, query, onToggle, onSelect }) {
			const bodyRef = useRef(null);
			const [scrollTop, setScrollTop] = useState(0);
			const [height, setHeight] = useState(600);
			useEffect(() => {
				const el = bodyRef.current;
				if (el === null || typeof ResizeObserver === "undefined") return;
				const observer = new ResizeObserver((entries) => {
					for (const entry of entries) setHeight(entry.contentRect.height);
				});
				observer.observe(el);
				return () => observer.disconnect();
			}, []);
			const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
			const last = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_H) + OVERSCAN);
			const visible = rows.slice(first, last);
			return h("div", { className: "dft-scroll", ref: bodyRef, role: "tree", "aria-label": tr("view.label"), "data-dft-tree": "", onScroll: (e) => setScrollTop(e.currentTarget.scrollTop) },
				h("div", { style: { height: first * ROW_H + "px" } }),
				visible.map((row, i) => h(TreeRow, { key: row.path, row: row, index: first + i, expanded, selected, query, onToggle, onSelect })),
				h("div", { style: { height: Math.max(0, rows.length - last) * ROW_H + "px" } }));
		}

		const TILE_HUES = [210, 160, 30, 280, 340, 120, 190, 60, 260, 0, 300, 90];
		/** Folders take a palette colour by position; files take their file-class colour. */
		function tileColor(index, node) {
			if (node.type !== "dir") return KIND_COLORS[fileKind(node.name)];
			// Lightness 30% keeps white labels at or above WCAG AA (4.5:1) for every hue.
			return "hsl(" + TILE_HUES[index % TILE_HUES.length] + " 52% 30%)";
		}

		/** Squarified treemap of one directory with drill-down; `names` is the zoom path. */
		function TreeMap({ tree, names, showHidden, query, hits, selected, onEnter, onSelect }) {
			const ref = useRef(null);
			const [size, setSize] = useState({ w: 0, h: 0 });
			useEffect(() => {
				const el = ref.current;
				if (el === null || typeof ResizeObserver === "undefined") return;
				const observer = new ResizeObserver((entries) => {
					for (const entry of entries) {
						const { width, height } = entry.contentRect;
						setSize({ w: width, h: height });
					}
				});
				observer.observe(el);
				return () => observer.disconnect();
			}, []);
			const node = nodeAt(tree, names);
			const items = useMemo(() => {
				if (node === null) return [];
				const children = (node.children ?? []).filter((child) => (showHidden || !child.hidden) && (hits === null || hits.has([...names, child.name].join("/"))));
				const anySize = children.some((child) => child.size > 0);
				return sortChildren(children, "size").map((child, index) => ({
					key: child.name, name: child.name, node: child, index,
					weight: anySize ? child.size : 1,
				}));
			}, [node, showHidden, hits, names]);
			const tiles = layoutTreemap(items, { x: 0, y: 0, w: size.w, h: size.h });
			if (node === null || items.length === 0) {
				return h("div", { className: "dft-map", ref, "data-dft-map": "" }, h(StateCard, { title: tr("map.empty") }));
			}
			const gap = 2;
			return h("div", { className: "dft-map", ref, "data-dft-map": "", "data-dft-tiles": tiles.length },
				tiles.map((tile) => {
					const w = Math.max(0, tile.w - gap), hgt = Math.max(0, tile.h - gap);
					const isDir = tile.node.type === "dir";
					const rel = [...names, tile.name].join("/");
					const showName = w > 54 && hgt >= 16;
					const showSize = w > 54 && hgt >= 32;
					return h("button", {
						key: tile.key, type: "button", className: "dft-tile", "data-kind": isDir ? "dir" : "file", "data-selected": selected === rel, "data-dft-tile": tile.name,
						style: { left: (tile.x + gap / 2) + "px", top: (tile.y + gap / 2) + "px", width: w + "px", height: hgt + "px", background: tileColor(tile.index, tile.node) },
						title: rel + " · " + fmtSize(tile.node.size) + (isDir ? " · " + tr("row.files", { files: fmtInt(tile.node.files) }) : ""),
						onClick: () => (isDir ? onEnter(tile.name) : onSelect(rel)),
					}, h("span", { className: "dft-tileBody" }, showName ? h("span", { className: "dft-tileName" }, tile.name) : null, showSize ? h("span", { className: "dft-tileSize" }, fmtSize(tile.node.size)) : null));
				}));
		}

		function Crumbs({ rootName, names, onGo }) {
			return h("nav", { className: "dft-crumbs", "aria-label": "breadcrumb" },
				h("button", { type: "button", className: "dft-crumb", onClick: () => onGo(0), disabled: names.length === 0, title: rootName }, h(IconFolder, { open: names.length === 0 }), h("span", { className: "dft-crumbName" }, rootName)),
				names.map((name, index) => [h("span", { key: "s" + index, className: "dft-crumbSep" }, "/"), h("button", { key: name + index, type: "button", className: "dft-crumb", onClick: () => onGo(index + 1), disabled: index === names.length - 1 }, h("span", { className: "dft-crumbName" }, name))]));
		}

		function Footer({ value, selected }) {
			const [note, setNote] = useState("");
			const node = selected === null ? null : nodeAt(value.tree, selected.split("/"));
			const copy = async () => {
				if (node === null) return;
				const abs = value.root.replace(/[/\\]+$/, "") + "/" + selected;
				try {
					await navigator.clipboard.writeText(abs);
					setNote(tr("foot.copied"));
				} catch {
					setNote(tr("foot.copyFailed"));
				}
				setTimeout(() => setNote(""), 1500);
			};
			if (node !== null) {
				const isDir = node.type === "dir";
				return h("div", { className: "dft-foot", "data-dft-foot": "selection" },
					h("span", { className: "dft-footPath", title: value.root + "/" + selected }, isDir ? h(IconFolder, { open: true }) : h(IconFile, { color: KIND_COLORS[fileKind(node.name)] }), fmtPath(selected, 80)),
					h("span", { className: "dft-footMeta" }, isDir ? tr("row.items", { files: fmtInt(node.files), dirs: fmtInt(node.dirs) }) + " · " : "", fmtSize(node.size), node.mtime !== null ? " · " + tr("foot.modified", { date: fmtDate(node.mtime) }) : ""),
					h("button", { type: "button", className: "dft-btn", onClick: copy, title: tr("foot.copy") }, h(IconCopy), note || tr("foot.copy")));
			}
			const s = value.summary;
			return h("div", { className: "dft-foot", "data-dft-foot": "summary" },
				h("span", { className: "dft-footPath" }, tr("foot.summary", { files: fmtInt(s.files), dirs: fmtInt(s.dirs), size: fmtSize(s.bytes) }),
					h("span", { className: "dft-footMeta" }, "· " + tr("foot.scanned", { ms: fmtMs(value.elapsedMs), gitignores: s.gitignores }))),
				value.truncated ? h("span", { className: "dft-warn", title: tr("foot.truncated", { entries: fmtInt(value.summary.entries) }) }, tr("foot.truncated", { entries: fmtInt(value.summary.entries) })) : null);
		}

		/* ---------------------------------------------------------------- */
		/* view state that survives tab switches (the slot renders one view) */
		/* ---------------------------------------------------------------- */

		const uiStore = new Map();
		function uiOf(key) {
			let ui = uiStore.get(key);
			if (ui === undefined) {
				ui = { view: "tree", query: "", showHidden: null, sort: "name", selected: null, names: [], expanded: null, version: 0 };
				uiStore.set(key, ui);
			}
			return ui;
		}
		/** One per-Session UI record shared by every mount of the view; `patch` may be a function of the record. */
		function useUiState(key) {
			const [ui, setUi] = useState(() => uiOf(key));
			const update = useCallback((patch) => {
				setUi((prev) => {
					const next = { ...prev, ...(typeof patch === "function" ? patch(prev) : patch) };
					uiStore.set(key, next);
					return next;
				});
			}, [key]);
			return [ui, update];
		}

		/** The view body once a scan has arrived. */
		function FileTreeInner(props) {
			const { sessionId } = props;
			const { value, error, loading, refresh } = useTree(sessionId);
			const [ui, update] = useUiState(typeof sessionId === "string" ? sessionId : "");
			const { view, query, sort, selected, names } = ui;
			const showHidden = ui.showHidden === null ? value?.showHidden === true : ui.showHidden;
			// Open the root and its shallow folders on the first scan; later scans keep what the user opened.
			useEffect(() => {
				if (value === null || ui.expanded !== null) return;
				update({ expanded: defaultExpanded(value.tree, EXPAND_DEPTH) });
			}, [value, ui.expanded, update]);
			const toggle = useCallback((path) => {
				update((prev) => {
					const set = new Set(prev.expanded ?? [""]);
					if (set.has(path)) set.delete(path); else set.add(path);
					return { expanded: set, version: prev.version + 1 };
				});
			}, [update]);
			const q = query.trim().toLowerCase();
			const hits = useMemo(() => (value === null ? null : matchPaths(value.tree, q)), [value, q]);
			const rows = useMemo(() => {
				if (value === null || ui.expanded === null) return [];
				return flattenTree(value.tree, ui.expanded, { sort, showHidden, hits, query: q });
			}, [value, ui.expanded, ui.version, sort, showHidden, hits, q]);
			const select = useCallback((what) => update({ selected: typeof what === "string" ? what : what.path }), [update]);

			const root = (children) => h("div", { className: "dft-root", "data-conversation-composer-overlay": "", "data-dft-view": "file-tree", "data-dft-mode": view }, children);
			if (value === null) {
				if (loading) return root([
					h(Toolbar, { key: "t", view, onView: (v) => update({ view: v }), query, onQuery: (v) => update({ query: v }), showHidden: showHidden === true, onHidden: () => update({ showHidden: !(showHidden === true) }), sort, onSort: (v) => update({ sort: v }), busy: true, onRefresh: refresh }),
					h(StateCard, { key: "s", title: tr("state.loading") }),
				]);
				return root([h(StateCard, { key: "s", title: errorText(error), action: h("button", { type: "button", className: "dft-btn", onClick: refresh }, tr("state.retry")) })]);
			}
			const empty = value.tree.children.length === 0;
			return root([
				h(Toolbar, { key: "t", view, onView: (v) => update({ view: v }), query, onQuery: (v) => update({ query: v }), showHidden: showHidden === true, onHidden: () => update({ showHidden: !(showHidden === true) }), sort, onSort: (v) => update({ sort: v }), busy: loading, onRefresh: refresh }),
				h("div", { key: "p", className: "dft-summary", style: { padding: "0 8px 4px" }, title: value.root, "data-dft-project": "" }, value.name, " · ", value.root),
				view === "map" ? h(Crumbs, { key: "c", rootName: value.name, names, onGo: (n) => update({ names: names.slice(0, n) }) }) : null,
				h("div", { key: "b", className: "dft-body" },
					empty ? h(StateCard, { title: tr("state.empty") })
						: q !== "" && rows.length === 0 && view === "tree" ? h(StateCard, { title: tr("state.noMatch", { query: q }) })
							: view === "tree"
								? h(TreeList, { rows, expanded: ui.expanded, selected, query: q, onToggle: toggle, onSelect: select })
								: h(TreeMap, { tree: value.tree, names, showHidden: showHidden === true, query: q, hits, selected, onEnter: (name) => update({ names: [...names, name] }), onSelect: select })),
				h(Footer, { key: "f", value, selected }),
			]);
		}

		/** Inline error card with a retry; what a render crash leaves behind instead of a blank tab. */
		function CrashCard({ error, onRetry }) {
			return h("div", { className: "dft-root", "data-conversation-composer-overlay": "", "data-dft-view": "file-tree", "data-dft-crashed": "" },
				h(StateCard, { title: tr("state.crash", { message: error instanceof Error ? error.message : String(error) }), action: h("button", { type: "button", className: "dft-btn", onClick: onRetry }, tr("state.retry")) }));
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
				console.warn("[file-tree] view crashed:", error);
			}
			render() {
				if (this.state.error !== null) return h(CrashCard, { error: this.state.error, onRetry: () => this.setState({ error: null }) });
				return this.props.children;
			}
		}

		function FileTreeView(props) {
			return h(ErrorBoundary, null, h(FileTreeInner, props));
		}

		/* ---------------------------------------------------------------- */
		/* plugin                                                            */
		/* ---------------------------------------------------------------- */

		const inject = ["slots"];

		function safeLabel() {
			try {
				return tr("view.label");
			} catch {
				return "File Tree";
			}
		}

		function apply(ctx) {
			try {
				ensureStyle();
				ctx.effect(() => () => removeStyle(), "file-tree: styles");
			} catch (error) {
				console.warn("[file-tree] styles unavailable:", error instanceof Error ? error.message : error);
			}
			// A page can materialize the same bundle for more than one Host row; a
			// second registration with the same cell id would throw. Release the
			// guard when this registration is disposed so disable/enable works.
			if (globalThis.__DSH_FILE_TREE_APPLIED__ === true) return;
			const slots = ctx?.slots;
			if (slots === undefined || slots === null || typeof slots.inject !== "function" || typeof slots.register !== "function") {
				console.warn("[file-tree] slot service unavailable; the view tab is not registered");
				return;
			}
			try {
				slots.inject("conversation.view", function* () {
					yield slots.register({ name: "conversation.view", id: "file-tree", order: 20, label: safeLabel }, FileTreeView);
				});
				globalThis.__DSH_FILE_TREE_APPLIED__ = true;
				ctx.effect(() => () => {
					globalThis.__DSH_FILE_TREE_APPLIED__ = false;
				}, "file-tree: release the apply guard");
			} catch (error) {
				console.warn("[file-tree] view registration failed; the app continues without the tab:", error instanceof Error ? error.message : error);
			}
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.BUILD = BUILD;
		exports.ROUTE = ROUTE;
		exports.FileTreeView = FileTreeView;
		exports.fmtSize = fmtSize;
		exports.sortChildren = sortChildren;
		exports.flattenTree = flattenTree;
		exports.matchPaths = matchPaths;
		exports.layoutTreemap = layoutTreemap;
		exports.nodeAt = nodeAt;
		exports.fileKind = fileKind;
		exports.defaultExpanded = defaultExpanded;
		exports.translator = translator;
		exports.errorText = errorText;
		exports.LOCALES = { zh, en };
		return module.exports;
	},
});
