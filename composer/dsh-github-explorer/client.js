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
 *
 * Push policy (1.1): a third view, `policy`, manages the Host gate — a master
 * switch, the default rule per operation, per-repository and `owner/*`
 * overrides (also editable from a repository's detail card), and the recent
 * decisions. Every change is sent whole through `setPolicy`; the page never
 * edits the Host's copy in place.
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

		const BUILD = "2026-12-24.01";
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
.dgh-seg{display:inline-flex;gap:4px;flex:none}
.dgh-seg .dgh-chip{height:24px;padding:0 8px;font-size:11px}
.dgh-seg .dgh-chip[aria-pressed=true][data-level=allow]{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,transparent);background:var(--dsw-alias-bg-layer-1)}
.dgh-seg .dgh-chip[aria-pressed=true][data-level=ask]{color:var(--dsw-alias-state-warn-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 45%,transparent);background:var(--dsw-alias-bg-layer-1)}
.dgh-seg .dgh-chip[aria-pressed=true][data-level=deny]{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);background:var(--dsw-alias-bg-layer-1)}
.dgh-segGates{flex-wrap:wrap}
.dgh-seg .dgh-chip[aria-pressed=true][data-gate=open]{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,transparent);background:var(--dsw-alias-bg-layer-1)}
.dgh-seg .dgh-chip[aria-pressed=true][data-gate=guarded]{color:var(--dsw-alias-state-warn-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 45%,transparent);background:var(--dsw-alias-bg-layer-1)}
.dgh-seg .dgh-chip[aria-pressed=true][data-gate=locked]{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);background:var(--dsw-alias-bg-layer-1)}
.dgh-seg .dgh-chip[aria-pressed=true][data-gate=custom]{color:var(--dsw-alias-state-business-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,transparent);background:var(--dsw-alias-bg-layer-1)}
.dgh-seg .dgh-chip[aria-pressed=true][data-gate=default]{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-active);border-color:var(--dsw-alias-border-l3)}
.dgh-badge[data-kind=gate]{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-interactive-bg-hover);border-color:transparent}
.dgh-gateDesc{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dgh-savedFlash{color:var(--dsw-alias-state-success-primary);font-size:12px;line-height:18px;animation:dgh-saved 1.6s ease forwards}
@keyframes dgh-saved{0%,70%{opacity:1}100%{opacity:0}}
.dgh-matrix{display:flex;flex-direction:column;margin:0;min-width:0}
.dgh-matrixRow{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 16px;box-sizing:border-box;min-height:44px;padding:8px 2px;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.dgh-matrixRow:last-child{border-bottom:0}
.dgh-matrixLabel{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 220px}
.dgh-matrixTitle{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.dgh-matrixDesc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dgh-inherit{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dgh-switch{display:inline-flex;align-items:center;gap:10px;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer}
.dgh-switchTrack{position:relative;flex:none;width:32px;height:18px;box-sizing:border-box;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);border:.5px solid var(--dsw-alias-border-l2);transition:background .15s,border-color .15s}
.dgh-switchTrack::after{content:"";position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:var(--dsw-alias-label-secondary);transition:transform .15s,background .15s}
.dgh-switch[aria-checked=true] .dgh-switchTrack{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 55%,transparent);border-color:transparent}
.dgh-switch[aria-checked=true] .dgh-switchTrack::after{transform:translateX(14px);background:#fff}
.dgh-switch:disabled{opacity:.5;cursor:default}
.dgh-switchText{display:flex;flex-direction:column;gap:1px;min-width:0}
.dgh-audit{display:flex;flex-direction:column;margin:0;min-width:0}
.dgh-auditRow{display:flex;align-items:flex-start;gap:10px;box-sizing:border-box;padding:8px 2px;border-bottom:.5px solid var(--dsw-alias-border-l2);min-width:0}
.dgh-auditRow:last-child{border-bottom:0}
.dgh-auditRow>.dgh-badge{margin-top:2px;flex:none;min-width:34px;justify-content:center}
.dgh-auditMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.dgh-auditText{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dgh-auditCode{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dgh-auditTime{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;padding-top:3px}
.dgh-badge[data-kind=allow]{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 40%,transparent)}
.dgh-badge[data-kind=ask]{color:var(--dsw-alias-state-warn-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 40%,transparent)}
.dgh-badge[data-kind=deny]{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 40%,transparent)}
.dgh-badge[data-kind=org]{color:var(--dsw-alias-state-business-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 40%,transparent)}
.dgh-levels{display:flex;flex-wrap:wrap;gap:4px;min-width:0}
.dgh-levels .dgh-badge{height:16px;padding:0 6px;font-size:10px;font-weight:500}
.dgh-overrideRow{display:flex;flex-direction:column;gap:8px;padding:12px 2px;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.dgh-overrideRow:last-child{border-bottom:0}
.dgh-overrideHead{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;min-width:0}
.dgh-overrideName{font-size:13px;line-height:20px;font-weight:500;overflow-wrap:anywhere;min-width:0}
.dgh-statusLine{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dgh-statusLine .dgh-metaItem[data-on=true] .dgh-dot{background:var(--dsw-alias-state-success-primary)}
@media (prefers-reduced-motion:reduce){.dgh-switchTrack,.dgh-switchTrack::after{transition:none}.dgh-savedFlash{animation:none;opacity:0}}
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
			"toolbar.policy": "推送权限",
		"policy.title": "推送权限",
		"policy.intro": "决定 DSH 在执行 git push、gh pr 等 GitHub 写操作前是放行、询问还是拒绝",
		"policy.enabled": "启用推送门禁",
		"policy.enabledHint": "关闭后所有 GitHub 写操作直接放行，不再拦截或询问。",
		"policy.runtime": "门禁 {gate} · 查询工具 {tool} · github 技能 {skill}",
		"policy.on": "已挂载",
		"policy.gateLabel": "门禁",
		"policy.toolLabel": "查询工具",
		"policy.skillLabel": "github 技能",
		"policy.edit": "编辑",
		"policy.off": "未挂载",
		"policy.defaults": "默认规则",
		"policy.defaultsHint": "适用于没有单独覆盖的仓库与组织。",
		"policy.overrides": "仓库门禁",
		"policy.repoGatesHint": "以仓库为主体：为某个仓库（owner/repo）或整个组织（owner/*）选一种门禁——放行、需要允许、禁止；只有「自定义」才需要逐项设置。「跟随默认规则」保留条目但不生效，点「移除」才删除。",
		"policy.overridesHint": "为某个仓库（owner/repo）或整个组织（owner/*）选一种门禁；只有「自定义」需要逐项设置。",
		"policy.overridesEmpty": "还没有仓库设置自己的门禁。所有仓库都按默认门禁处理。",
		"policy.addOverride": "添加仓库",
		"policy.defaultGate": "默认门禁",
		"policy.defaultGateHint": "未单独设置门禁的仓库都按它处理；选「自定义」后逐项调整下方矩阵。",
		"policy.gateOf": "{repo} 的门禁",
		"policy.removeGate": "移除",
		"policy.followHint": "跟随默认规则：这个仓库按默认门禁（及其 owner/* 门禁）处理，条目保留在列表里；点「移除」才会删除。",
		"policy.customHint": "自定义：逐项设置 7 类操作；未设置的操作继承默认规则。",
		"repo.gate": "门禁 {gate}",
		"repo.gateDefault": "默认",

		"policy.overridePlaceholder": "owner/repo 或 owner/*",
		"policy.overrideInput": "仓库或组织",
		"policy.invalidOverride": "请输入 owner/repo 或 owner/*",
		"policy.duplicateOverride": "这个仓库或组织已有覆盖",
		"policy.orgWildcard": "整个组织",
		"policy.removeOverride": "移除覆盖",
		"policy.followsDefault": "跟随默认规则",
		"policy.overrideFor": "为此仓库单独设置",
		"policy.overrideHint": "关闭后该仓库恢复按默认规则（及 owner/* 覆盖）处理。",
		"policy.inherit": "继承默认",
		"policy.audit": "决策记录",
		"policy.auditHint": "最近 100 次 GitHub 写操作的裁决，最新的在前。",
		"policy.auditEmpty": "还没有决策记录。DSH 执行 git push、gh pr 等写操作时会记录在这里。",
		"policy.clearAudit": "清空记录",
		"policy.clearAuditConfirm": "确认清空全部记录？",
		"policy.loadWarning": "策略文件未能完整加载，已回退到默认策略：{message}",
		"policy.saved": "推送权限已保存",
		"policy.file": "策略文件 {file}",
		"policy.hosts": "GitHub 主机 {hosts}",
		"policy.detailTitle": "DSH 推送权限",
		"action.push": "推送分支",
		"action.protectedPush": "推送到受保护分支",
		"action.forcePush": "强推 / 删远端分支",
		"action.pullRequest": "PR 写操作",
		"action.merge": "合并 PR",
		"action.release": "发版 / 推标签",
		"action.admin": "仓库管理 / API 写",
		"actionDesc.push": "git push 到普通分支",
		"actionDesc.protectedPush": "git push 到 main、master 或默认分支；--all / --mirror",
		"actionDesc.forcePush": "--force、-f、--force-with-lease、+ref、--delete",
		"actionDesc.pullRequest": "gh pr create / edit / comment / review / close",
		"actionDesc.merge": "gh pr merge（含 --squash / --rebase）",
		"actionDesc.release": "gh release create / upload / delete；git push --tags",
		"actionDesc.admin": "gh repo / secret / workflow / gist、gh api 写、未识别的 gh 子命令",
		"level.allow": "允许",
		"level.ask": "询问",
		"level.deny": "拒绝",
		"audit.session": "会话 {id}",
		"audit.ops": "{count} 个操作",
		"error.POLICY_UNAVAILABLE": "Host 的策略存储不可用，无法读取或保存推送权限。",
		"error.INVALID_LEVEL": "策略里有无效的级别：{message}",
		"error.INVALID_POLICY": "策略格式不正确：{message}",
		"meta.description": "在左侧栏「插件」「自动化任务」旁新增 GitHub 面板：图形化浏览你能访问的个人仓库与组织仓库——可见性（公开/私有/内部）、你拥有的权限角色（Admin/Maintain/Write/Triage/Read）、Stars/Forks/Issues、主要语言与最近推送；按所有者筛选、搜索、排序，点开任一仓库可看权限明细、仓库信息与协作者及其角色。获取令牌（classic）：打开 github.com/settings/tokens/new（GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic)），勾选 repo（读取私有仓库）与 read:org（可选，查看组织仓库的协作者），拉到底点 Generate token，复制以 ghp_ 开头的令牌——只显示这一次。在面板里粘贴一次即可，存入 DSH 凭据存储（引用名 GITHUB_TOKEN，也可直接读取同名环境变量）。数据只在本机 Host 与 GitHub API 之间传输，列表缓存 60 秒。关闭插件会移除面板，不会删除已保存的令牌。1.1 起兼任 DSH 的 GitHub 推送权限管理器：面板里的「推送权限」以仓库为主体：每个仓库或整个组织（owner/*）选一种门禁——放行 / 需要允许 / 禁止 / 自定义（自定义时 7 类操作各选允许 / 询问 / 拒绝：推送分支、推送到受保护分支、强推、PR 写操作、合并 PR、发版、仓库管理），另有总开关与默认门禁；Host 在 Agent 执行 git push、gh pr 等命令前按策略放行、弹卡询问或拒绝（拒绝带 GITHUB_PUSH_POLICY），并记录每次裁决。bundle 同时挂载 github 技能（改写自 MIT 开源的 github-operations）与 github_permission 查询工具；策略文件在 ~/.dsh/github-explorer/policy.json。",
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
			"toolbar.policy": "Push policy",
		"policy.title": "Push policy",
		"policy.intro": "Decide whether DSH may, must ask, or may not run GitHub writes such as git push and gh pr",
		"policy.enabled": "Enable the push gate",
		"policy.enabledHint": "When off, every GitHub write runs without interception or prompts.",
		"policy.runtime": "Gate {gate} · Query tool {tool} · github skill {skill}",
		"policy.on": "mounted",
		"policy.gateLabel": "Gate",
		"policy.toolLabel": "Query tool",
		"policy.skillLabel": "github skill",
		"policy.edit": "Edit",
		"policy.off": "not mounted",
		"policy.defaults": "Default rule",
		"policy.defaultsHint": "Applies to every repository and organization without an override.",
		"policy.overrides": "Repository gates",
		"policy.repoGatesHint": "Repository first: pick a gate for one repository (owner/repo) or a whole organization (owner/*) — Open, Ask first, or Locked; only Custom needs per-operation levels. Follow the default keeps the row but applies nothing; Remove deletes it.",
		"policy.overridesHint": "Pick a gate for one repository (owner/repo) or a whole organization (owner/*); only Custom needs per-operation levels.",
		"policy.overridesEmpty": "No repository has its own gate yet. Every repository follows the default gate.",
		"policy.addOverride": "Add repository",
		"policy.defaultGate": "Default gate",
		"policy.defaultGateHint": "Repositories without their own gate follow it; choose Custom and adjust the matrix below operation by operation.",
		"policy.gateOf": "Gate for {repo}",
		"policy.removeGate": "Remove",
		"policy.followHint": "Follows the default rule: this repository goes by the default gate (and its owner/* gate) while its row stays listed; press Remove to delete it.",
		"policy.customHint": "Custom: set each of the seven operations; unset operations inherit the default rule.",
		"repo.gate": "Gate {gate}",
		"repo.gateDefault": "default",

		"policy.overridePlaceholder": "owner/repo or owner/*",
		"policy.overrideInput": "Repository or organization",
		"policy.invalidOverride": "Enter owner/repo or owner/*",
		"policy.duplicateOverride": "This repository or organization already has an override",
		"policy.orgWildcard": "Whole organization",
		"policy.removeOverride": "Remove override",
		"policy.followsDefault": "Follow the default rule",
		"policy.overrideFor": "Set this repository on its own",
		"policy.overrideHint": "When off, the repository falls back to the default rule (and its owner/* override).",
		"policy.inherit": "inherits",
		"policy.audit": "Decision log",
		"policy.auditHint": "The last 100 GitHub write decisions, newest first.",
		"policy.auditEmpty": "No decisions yet. GitHub writes DSH runs — git push, gh pr — are recorded here.",
		"policy.clearAudit": "Clear log",
		"policy.clearAuditConfirm": "Clear the whole log?",
		"policy.loadWarning": "The policy file did not load cleanly; the default policy applies: {message}",
		"policy.saved": "Push policy saved",
		"policy.file": "Policy file {file}",
		"policy.hosts": "GitHub hosts {hosts}",
		"policy.detailTitle": "DSH push policy",
		"action.push": "Push a branch",
		"action.protectedPush": "Push to a protected branch",
		"action.forcePush": "Force-push / delete a remote branch",
		"action.pullRequest": "Pull request writes",
		"action.merge": "Merge a PR",
		"action.release": "Release / push tags",
		"action.admin": "Repository admin / API writes",
		"actionDesc.push": "git push to an ordinary branch",
		"actionDesc.protectedPush": "git push to main, master, or the default branch; --all / --mirror",
		"actionDesc.forcePush": "--force, -f, --force-with-lease, +ref, --delete",
		"actionDesc.pullRequest": "gh pr create / edit / comment / review / close",
		"actionDesc.merge": "gh pr merge (including --squash / --rebase)",
		"actionDesc.release": "gh release create / upload / delete; git push --tags",
		"actionDesc.admin": "gh repo / secret / workflow / gist, gh api writes, unrecognized gh subcommands",
		"level.allow": "Allow",
		"level.ask": "Ask",
		"level.deny": "Deny",
		"audit.session": "Session {id}",
		"audit.ops": "{count} operations",
		"error.POLICY_UNAVAILABLE": "The Host policy store is unavailable; the push policy cannot be read or saved.",
		"error.INVALID_LEVEL": "The policy holds an invalid level: {message}",
		"error.INVALID_POLICY": "The policy is malformed: {message}",
		"meta.description": "Adds a GitHub panel beside Plugins and Automation tasks in the left sidebar: browse the personal and organization repositories you can reach with visibility (public/private/internal), your permission role (Admin/Maintain/Write/Triage/Read), stars, forks, issues, primary language and last push; filter by owner, search and sort; open any repository for its permission breakdown, repository facts, and collaborators with their roles. Get a token (classic): open github.com/settings/tokens/new (GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic)), tick repo (reads private repositories) and read:org (optional, lists collaborators on organization repositories), click Generate token, and copy the ghp_… token — GitHub shows it once. Paste it once in the panel; it is stored in the DSH credential store (reference GITHUB_TOKEN, or the same-named environment variable is read directly). Data moves only between the local Host and the GitHub API; lists are cached for 60 seconds. Turning the plugin off removes the panel and keeps the saved token. Since 1.1 the plugin is also DSH's GitHub push-policy manager: the panel's Push policy view is repository-first: each repository or organization (owner/*) picks a gate — Open, Ask first, Locked, or Custom (Custom sets each of the seven operations to Allow, Ask, or Deny: push a branch, push to a protected branch, force-push, pull request writes, merge a PR, release, repository admin) — beside a master switch and the default gate. Before the Agent runs git push, gh pr, and similar commands, the Host allows them, raises an approval card, or denies them (denials carry GITHUB_PUSH_POLICY) and logs every decision. The bundle also mounts the github skill (adapted from the MIT-licensed github-operations skill) and the github_permission query tool; the policy file lives at ~/.dsh/github-explorer/policy.json.",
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
		/* policy helpers (pure)                                             */
		/* ---------------------------------------------------------------- */

		const ACTIONS = Object.freeze(["push", "protectedPush", "forcePush", "pullRequest", "merge", "release", "admin"]);
		const LEVELS = Object.freeze(["allow", "ask", "deny"]);
		const OVERRIDE_KEY = /^([a-z0-9_.-]+)\/([a-z0-9_.-]+|\*)$/;

		/** `Owner/Repo.GIT` → `owner/repo`; `owner/*` stays; anything else is null. Mirrors the Host's accepted keys. */
		function normalizeOverrideKey(value) {
			const text = String(value ?? "").trim().toLowerCase().replace(/\.git$/, "");
			return OVERRIDE_KEY.test(text) ? text : null;
		}

		/** The levels a repository resolves to: default, then `owner/*`, then its own override (the Host's layering). */
		function effectiveLevels(policy, key) {
			const repos = policy?.repos ?? {};
			const owner = typeof key === "string" && key.includes("/") ? key.split("/")[0] + "/*" : null;
			return { ...(policy?.default ?? {}), ...(owner !== null && repos[owner] ? repos[owner] : {}), ...(key !== null && repos[key] ? repos[key] : {}) };
		}

		/** A new policy with `patch` merged into one repository's override; never mutates the input. */
		function withOverride(policy, key, patch) {
			const current = policy?.repos ?? {};
			const next = { ...(current[key] ?? {}), ...patch };
			for (const action of ACTIONS) if (next[action] === undefined) delete next[action];
			return { ...(policy ?? {}), repos: { ...current, [key]: next } };
		}

		/** A new policy without one override; the same object when the key is absent. */
		function withoutOverride(policy, key) {
			const current = policy?.repos ?? {};
			if (current[key] === undefined) return policy;
			const repos = { ...current };
			delete repos[key];
			return { ...policy, repos };
		}

		/** A new policy with one default level replaced. */
		function setDefaultLevel(policy, action, level) {
			return { ...(policy ?? {}), default: { ...(policy?.default ?? {}), [action]: level } };
		}

		/** The gate a repository is set to: its override's `gate`, `custom` when it only carries levels, or null when it follows the default. */
		function repoGate(policy, key) {
			const own = policy?.repos?.[key];
			if (own === undefined) return null;
			return own.gate ?? "custom";
		}

		/** The gate whose preset equals a complete rule exactly; `custom` when none does. */
		function matchingGate(levels, presets) {
			const hit = (presets ?? []).find((preset) => preset.levels && ACTIONS.every((action) => preset.levels[action] === levels?.[action]));
			return hit ? hit.id : "custom";
		}

		/** A new policy with one repository set to a gate; `default` keeps the row listed as following the default, `custom` keeps levels it already had. */
		function withGate(policy, key, gate) {
			const current = policy?.repos?.[key];
			if (gate === "default") return { ...(policy ?? {}), repos: { ...(policy?.repos ?? {}), [key]: { gate: "default" } } };
			// An override without a gate is custom by inference (it carries levels), so its levels survive.
			const base = current && (current.gate === undefined || current.gate === "custom") ? current : {};
			const override = gate === "custom" ? { ...base, gate: "custom" } : { gate };
			return { ...(policy ?? {}), repos: { ...(policy?.repos ?? {}), [key]: override } };
		}

		/** A new policy without one repository's entry; the same document when the key is absent. */
		function removeGate(policy, key) {
			return withoutOverride(policy, key);
		}

		/** A new policy whose default rule equals a named gate's preset; `custom` returns the same document. */
		function setDefaultGate(policy, presets, gate) {
			const preset = (presets ?? []).find((entry) => entry.id === gate);
			if (preset?.levels === undefined || preset.levels === null) return policy;
			return { ...policy, default: { ...preset.levels } };
		}

		/** A preset's label or description in the page language, falling back to Chinese, then English. */
		function presetText(preset, field) {
			if (preset === undefined || preset === null) return null;
			const text = preset[field];
			if (typeof text === "string") return text;
			if (text && typeof text === "object") return text[navigatorLanguage()] ?? text.zh ?? text.en ?? null;
			return null;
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
		const EMPTY_STATE = Object.freeze({ status: EMPTY_ENTRY, overview: EMPTY_ENTRY, policy: EMPTY_ENTRY, details: Object.freeze({}) });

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

			function loadPolicy() {
				return run("policy", async () => {
					set({ policy: { ...state.policy, loading: true } });
					try {
						const value = await request({ action: "policy" });
						set({ policy: { value, error: null, loading: false } });
						return value;
					} catch (error) {
						set({ policy: { value: state.policy.value, error, loading: false } });
						throw error;
					}
				});
			}

			/** Send a whole policy; the Host validates it and answers the stored document plus the log. */
			async function savePolicy(value) {
				const result = await request({ action: "setPolicy", value });
				set({ policy: { value: result, error: null, loading: false } });
				return result;
			}

			async function clearAudit() {
				const result = await request({ action: "clearAudit" });
				set({ policy: { value: result, error: null, loading: false } });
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
			return Object.freeze({ source, actions: Object.freeze({ loadStatus, loadOverview, loadRepo, saveToken, removeToken, loadPolicy, savePolicy, clearAudit }) });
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
			shield: "M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z",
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

		function Badge({ kind, children, title, gate }) {
			return h("span", { className: "dgh-badge", "data-kind": kind, "data-gate": gate, title }, children);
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

		function RepoRow({ tr, repo, userLogin, onOpen, now, policyValue }) {
			const presets = policyValue?.meta?.presets ?? [];
			const gate = policyValue ? (repoGate(policyValue.policy, normalizeOverrideKey(repo.fullName)) ?? "default") : null;
			const gateLabel = gate === null ? null : gate === "default" ? tr("repo.gateDefault") : presetText(presets.find((entry) => entry.id === gate), navigatorLanguage()) ?? gate;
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
						gateLabel !== null ? h(Badge, { kind: "gate", gate, title: tr("policy.detailTitle") }, tr("repo.gate", { gate: gateLabel })) : null,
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

		function RepoList({ tr, repos, userLogin, onOpen, now, policyValue }) {
			return h(
				"div",
				{ className: "dgh-section" },
				h(
					"div",
					{ className: "dgh-list", role: "list", "aria-label": tr("list.label") },
					...repos.map((repo) => h("div", { role: "listitem", className: "dgh-item", key: repo.id || repo.fullName }, h(RepoRow, { tr, repo, userLogin, onOpen, now, policyValue }))),
				),
			);
		}

		/* ---------------------------------------------------------------- */
		/* repository detail                                                 */
		/* ---------------------------------------------------------------- */

		function Fact({ label, children }) {
			return h("div", null, h("dt", null, label), h("dd", null, children));
		}

		function RepoDetail({ tr, detail, fallback, webBase, onBack, now, policy, actions }) {
			// While the detail loads, the overview's copy of the repository already fills the head.
			const repo = detail?.value?.repo ?? fallback;
			if (!repo) return h(Notice, { message: tr("error.NOT_FOUND") });
			const value = detail?.value ?? null;
			// The same role names the list badges use, so one vocabulary runs through the page.
			const caps = [
				["admin", "role.admin"],
				["maintain", "role.maintain"],
				["push", "role.write"],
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
								// The accessible name carries the verdict; a hidden text node here would overlap the mark geometrically.
								{ className: "dgh-cap", "data-on": repo.permissions[key] ? "true" : "false", role: "listitem", key: key, "aria-label": tr(label) + "：" + (repo.permissions[key] ? tr("cap.yes") : tr("cap.no")) },
								h("span", { className: "dgh-capMark", "aria-hidden": true }, repo.permissions[key] ? "✓" : "—"),
								tr(label),
							),
						),
					),
				),
				/*
				 * DSH push policy for this repository: follow the default or override it.
				 */
				policy !== undefined && actions ? h(RepoPolicyCard, { tr, repo, policy, actions }) : null,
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
		/* push policy                                                       */
		/* ---------------------------------------------------------------- */

		const LEVEL_KIND = { allow: "allow", ask: "ask", deny: "deny" };

		/** A `role="switch"` toggle with the host's switch vocabulary. */
		function Switch({ checked, onChange, label, hint, disabled }) {
			return h(
				"button",
				{ type: "button", className: "dgh-switch", role: "switch", "aria-checked": checked ? "true" : "false", "aria-label": label, disabled: disabled === true, onClick: () => onChange(!checked) },
				h("span", { className: "dgh-switchTrack", "aria-hidden": true }),
				h("span", { className: "dgh-switchText" }, h("span", null, label), hint ? h("span", { className: "dgh-hint" }, hint) : null),
			);
		}

		/** A short-lived "saved" confirmation inside the card that changed; `stamp` restarts it. */
		function SavedFlash({ tr, stamp }) {
			if (!stamp) return null;
			return h("span", { className: "dgh-savedFlash", role: "status", key: stamp }, tr("policy.saved"));
		}

		function LevelBadge({ tr, level }) {
			return h(Badge, { kind: LEVEL_KIND[level] ?? "muted" }, tr("level." + level));
		}

		/** Three pressed-state chips: allow / ask / deny. */
		function LevelSegment({ tr, value, onChange, disabled, name }) {
			return h(
				"span",
				{ className: "dgh-seg", role: "group", "aria-label": name },
				...LEVELS.map((level) =>
					h("button", { type: "button", className: "dgh-chip", "data-level": level, "aria-pressed": value === level ? "true" : "false", disabled: disabled === true, onClick: () => onChange(level), key: level }, tr("level." + level)),
				),
			);
		}

		/**
		 * One row per operation. `levels` are the effective levels; `explicit`
		 * (an override's own keys) marks the rows that inherit from the default.
		 */
		function RuleMatrix({ tr, levels, onChange, disabled, explicit, marker }) {
			return h(
				"div",
				{ className: "dgh-matrix", role: "list", "data-github-explorer": marker ?? "matrix" },
				...ACTIONS.map((action) =>
					h(
						"div",
						{ className: "dgh-matrixRow", role: "listitem", "data-action": action, key: action },
						h(
							"div",
							{ className: "dgh-matrixLabel" },
							h("span", { className: "dgh-matrixTitle" }, tr("action." + action), explicit && !Object.hasOwn(explicit, action) ? h("span", { className: "dgh-inherit" }, " · " + tr("policy.inherit")) : null),
							h("span", { className: "dgh-matrixDesc" }, tr("actionDesc." + action)),
						),
						h(LevelSegment, { tr, value: levels[action], onChange: (level) => onChange(action, level), disabled, name: tr("action." + action) }),
					),
				),
			);
		}

		/** The levels one repository resolves to, as badges: its own settings in colour, the rest as one inherited count. */
		function LevelSummary({ tr, policy, repoKey }) {
			const levels = effectiveLevels(policy, repoKey);
			const explicit = policy?.repos?.[repoKey] ?? {};
			const set = ACTIONS.filter((action) => Object.hasOwn(explicit, action));
			const inherited = ACTIONS.length - set.length;
			return h(
				"div",
				{ className: "dgh-levels", role: "img", "aria-label": ACTIONS.map((action) => tr("action." + action) + " " + tr("level." + levels[action])).join(", ") },
				...set.map((action) => h(Badge, { kind: LEVEL_KIND[levels[action]] ?? "muted", key: action }, tr("action." + action) + " · " + tr("level." + levels[action]))),
				inherited > 0 ? h(Badge, { kind: "muted", key: "inherited" }, tr("policy.inherit") + " ×" + inherited) : null,
			);
		}

		/** "推送分支 → acme/platform@feat 允许 · 合并 PR → acme/platform 拒绝" from the recorded operations. */
		function describeOps(tr, ops) {
			const list = Array.isArray(ops) ? ops : [];
			if (list.length === 0) return tr("audit.ops", { count: 0 });
			return list.map((op) => tr("action." + (op.action ?? "admin")) + " → " + (op.repo ? op.repo + (op.branch ? "@" + op.branch : "") : "—") + " " + tr("level." + (op.decision ?? "deny"))).join(" · ");
		}

		/** Gate, query tool, and skill: mounted or not, one dot each. */
		function RuntimeStatus({ tr, gate }) {
			const g = gate ?? {};
			const part = (labelKey, on) =>
				h("span", { className: "dgh-metaItem", "data-on": on === true ? "true" : "false" }, h("span", { className: "dgh-dot", "aria-hidden": true }), tr(labelKey) + " " + (on === true ? tr("policy.on") : tr("policy.off")));
			return h("div", { className: "dgh-statusLine", role: "status", "data-github-explorer": "runtime" }, part("policy.gateLabel", g.gate), part("policy.toolLabel", g.tool), part("policy.skillLabel", g.skill));
		}

		function AuditList({ tr, audit, now, onClear, busy }) {
			const [confirming, setConfirming] = useState(false);
			const list = Array.isArray(audit) ? audit : [];
			const clear = async () => {
				if (!confirming) {
					setConfirming(true);
					return;
				}
				setConfirming(false);
				await onClear();
			};
			return h(
				"section",
				{ className: "dgh-card", "aria-labelledby": "dgh-audit", "data-github-explorer": "audit" },
				h("div", { className: "dgh-sectionHead" }, h("h2", { className: "dgh-cardTitle", id: "dgh-audit" }, tr("policy.audit")), h("span", { className: "dgh-sectionMeta" }, fmtCount(list.length))),
				h("p", { className: "dgh-cardBody" }, tr("policy.auditHint")),
				list.length === 0
					? h("div", { className: "dgh-empty" }, tr("policy.auditEmpty"))
					: h(
							"div",
							{ className: "dgh-audit", role: "list" },
							...list.map((entry, index) =>
								h(
									"div",
									{ className: "dgh-auditRow", role: "listitem", key: String(entry.at) + ":" + index, "data-decision": entry.decision },
									h(LevelBadge, { tr, level: entry.decision }),
									h("div", { className: "dgh-auditMain" }, h("div", { className: "dgh-auditText" }, describeOps(tr, entry.ops)), entry.excerpt ? h("div", { className: "dgh-auditCode", title: entry.excerpt }, entry.excerpt) : null),
									h("span", { className: "dgh-auditTime" }, relativeTime(tr, new Date(entry.at).toISOString(), now)),
								),
							),
						),
				list.length > 0
					? h(
							"div",
							{ className: "dgh-field" },
							h("button", { type: "button", className: "dgh-btn", "data-variant": confirming ? "danger" : undefined, disabled: busy, onClick: clear }, confirming ? tr("policy.clearAuditConfirm") : tr("policy.clearAudit")),
							confirming ? h("button", { type: "button", className: "dgh-btn", onClick: () => setConfirming(false) }, tr("token.cancel")) : null,
						)
					: null,
			);
		}

		/** The repo-first control: follow the default, or one of the named gates. */
		function GateSegment({ tr, presets, value, onChange, disabled, name, includeFollow }) {
			const chips = [
				...(includeFollow ? [{ id: "default", label: tr("policy.followsDefault") }] : []),
				...(presets ?? []).map((preset) => ({ id: preset.id, label: presetText(preset, navigatorLanguage()) ?? preset.en ?? preset.zh ?? preset.id })),
			];
			return h(
				"span",
				{ className: "dgh-seg dgh-segGates", role: "group", "aria-label": name },
				...chips.map((chip) => h("button", { type: "button", className: "dgh-chip", "data-gate": chip.id, "aria-pressed": value === chip.id ? "true" : "false", disabled: disabled === true, onClick: () => onChange(chip.id), key: chip.id }, chip.label)),
			);
		}

		/** A repository's own card in its detail page: which gate it is set to. */
		function RepoPolicyCard({ tr, repo, policy, actions }) {
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			const [saved, setSaved] = useState(0);
			const key = normalizeOverrideKey(repo.fullName);
			const value = policy.value;
			const current = value?.policy;
			const presets = value?.meta?.presets ?? [];
			const listed = current !== undefined && current.repos[key] !== undefined;
			const gate = current ? (repoGate(current, key) ?? "default") : "default";
			const preset = presets.find((entry) => entry.id === gate);
			const save = async (next) => {
				setBusy(true);
				setError(null);
				try {
					await actions.savePolicy(next);
					setSaved(Date.now());
				} catch (failure) {
					setError(failure);
				} finally {
					setBusy(false);
				}
			};
			const levels = effectiveLevels(current, key);
			return h(
				"section",
				{ className: "dgh-card", "aria-labelledby": "dgh-repo-policy", "data-github-explorer": "repo-policy", "data-repo": key, "data-gate": gate },
				h("div", { className: "dgh-sectionHead" }, h("h3", { className: "dgh-cardTitle", id: "dgh-repo-policy" }, tr("policy.detailTitle")), h("span", { className: "dgh-sectionMeta" }, h(SavedFlash, { tr, stamp: saved }), key)),
				h("p", { className: "dgh-cardBody" }, tr("policy.repoGatesHint")),
				error ? h(Notice, { message: errorText(tr, error) }) : null,
				!error && policy.error ? h(Notice, { message: errorText(tr, policy.error), action: retryButton(tr, () => void actions.loadPolicy().catch(() => {})) }) : null,
				current === undefined
					? null
					: h(
							React.Fragment,
							null,
							h(GateSegment, { tr, presets, value: gate, onChange: (next) => void save(withGate(current, key, next)), disabled: busy, name: tr("policy.gateOf", { repo: key }), includeFollow: true }),
							h("p", { className: "dgh-gateDesc" }, gate === "custom" ? tr("policy.customHint") : gate === "default" ? tr(listed ? "policy.followHint" : "policy.defaultsHint") : presetText(preset, "description") ?? ""),
							gate === "custom"
								? h(RuleMatrix, { tr, levels, explicit: current.repos[key] ?? {}, onChange: (action, level) => void save(withOverride(current, key, { [action]: level })), disabled: busy, marker: "repo-policy-matrix" })
								: h(LevelSummary, { tr, policy: preset?.levels ? { ...current, repos: { ...current.repos, [key]: preset.levels } } : current, repoKey: key }),
							listed && gate === "default"
								? h("div", { className: "dgh-field" }, h("button", { type: "button", className: "dgh-btn", "data-variant": "danger", disabled: busy, onClick: () => void save(removeGate(current, key)), "data-github-explorer": "remove-gate" }, tr("policy.removeGate")))
								: null,
						),
			);
		}

		/** The push-policy page: master switch, default rule, overrides, decisions. */
		function PolicyView({ tr, policy, overview, actions, onBack, now }) {
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			const [saved, setSaved] = useState(0);
			const [draft, setDraft] = useState("");
			const [draftKey, setDraftKey] = useState(null);
			const [draftError, setDraftError] = useState(null);
			const [editing, setEditing] = useState(null);
			const value = policy.value;
			const current = value?.policy;
			const save = async (next) => {
				setBusy(true);
				setError(null);
				try {
					await actions.savePolicy(next);
					setSaved(Date.now());
					return true;
				} catch (failure) {
					setError(failure);
					return false;
				} finally {
					setBusy(false);
				}
			};
			const presets = value?.meta?.presets ?? [];
			const overrides = Object.keys(current?.repos ?? {}).sort();
			const rows = [...overrides, ...(draftKey !== null && !overrides.includes(draftKey) ? [draftKey] : [])];
			const setLevel = async (key, action, level) => {
				if (await save(withOverride(current, key, { [action]: level }))) setDraftKey(null);
			};
			// Picking a gate is the whole edit for a repository; following the default keeps
			// the row (only Remove deletes it) and `custom` keeps the row open for its matrix.
			const chooseGate = async (key, next) => {
				if (!(await save(withGate(current, key, next)))) return;
				setDraftKey(null);
				setEditing(next === "custom" ? key : null);
			};
			const addOverride = () => {
				const key = normalizeOverrideKey(draft);
				if (key === null) {
					setDraftError(tr("policy.invalidOverride"));
					return;
				}
				if (overrides.includes(key)) {
					setDraftError(tr("policy.duplicateOverride"));
					return;
				}
				setDraftError(null);
				setDraft("");
				setEditing(key);
				setDraftKey(key);
			};
			const repos = (overview?.repos ?? []).map((repo) => repo.fullName).filter(Boolean);
			return h(
				"div",
				{ className: "dgh-section", "data-github-explorer": "policy" },
				h(
					"div",
					{ className: "dgh-detailHead" },
					h(
						"div",
						{ className: "dgh-section", style: { gap: "8px" } },
						h("button", { type: "button", className: "dgh-btn", onClick: onBack }, h(Icon, { d: ICONS.back }), tr("detail.back")),
						h("h2", { className: "dgh-detailTitle" }, tr("policy.title")),
						h("p", { className: "dgh-detailDesc" }, tr("policy.intro")),
					),
				),
				value?.loadWarning ? h(Notice, { kind: "warn", message: tr("policy.loadWarning", { message: value.loadWarning }) }) : null,
				error ? h(Notice, { message: errorText(tr, error) }) : null,
				value === null && policy.error === null ? h(Skeleton, null) : null,
				value !== null && policy.error !== null ? h(Notice, { message: errorText(tr, policy.error), action: retryButton(tr, () => void actions.loadPolicy().catch(() => {})) }) : null,
				current === undefined
					? null
					: h(
							React.Fragment,
							null,
							h(
								"section",
								{ className: "dgh-card", "aria-labelledby": "dgh-policy-master", "data-github-explorer": "master" },
								h("div", { className: "dgh-sectionHead" }, h("h3", { className: "dgh-cardTitle", id: "dgh-policy-master" }, tr("policy.enabled"))),
								h(Switch, { checked: current.enabled, onChange: (on) => void save({ ...current, enabled: on }), label: tr("policy.enabled"), hint: tr("policy.enabledHint"), disabled: busy }),
								h(RuntimeStatus, { tr, gate: value.gate }),
								h("p", { className: "dgh-hint" }, tr("policy.file", { file: value.meta?.policyFile ?? "" }) + " · " + tr("policy.hosts", { hosts: (value.meta?.hosts ?? []).join(", ") })),
							),
							h(
								"section",
								{ className: "dgh-card", "aria-labelledby": "dgh-policy-defaults", "data-github-explorer": "defaults" },
								h("div", { className: "dgh-sectionHead" }, h("h3", { className: "dgh-cardTitle", id: "dgh-policy-defaults" }, tr("policy.defaultGate")), h("span", { className: "dgh-sectionMeta" }, tr("policy.defaultGateHint"))),
								h(GateSegment, { tr, presets, value: matchingGate(current.default, presets), onChange: (next) => void save(setDefaultGate(current, presets, next)), disabled: busy, name: tr("policy.defaultGate"), includeFollow: false }),
								h(RuleMatrix, { tr, levels: current.default, onChange: (action, level) => void save(setDefaultLevel(current, action, level)), disabled: busy, marker: "default-matrix" }),
							),
							h(
								"section",
								{ className: "dgh-card", "aria-labelledby": "dgh-policy-overrides", "data-github-explorer": "overrides" },
								h("div", { className: "dgh-sectionHead" }, h("h3", { className: "dgh-cardTitle", id: "dgh-policy-overrides" }, tr("policy.overrides")), h("span", { className: "dgh-sectionMeta" }, h(SavedFlash, { tr, stamp: saved }), fmtCount(overrides.length))),
								h("p", { className: "dgh-cardBody" }, tr("policy.repoGatesHint")),
								h(
									"form",
									{ className: "dgh-field", onSubmit: (event) => { event.preventDefault(); if (!busy) addOverride(); }, noValidate: true, "data-github-explorer": "add-override" },
									h("input", { className: "dgh-input", type: "text", list: "dgh-repo-list", value: draft, placeholder: tr("policy.overridePlaceholder"), "aria-label": tr("policy.overrideInput"), "aria-invalid": draftError ? "true" : undefined, disabled: busy, onChange: (event) => { setDraft(event.target.value); setDraftError(null); } }),
									h("datalist", { id: "dgh-repo-list" }, ...repos.map((name) => h("option", { value: name, key: name }))),
									h("button", { type: "submit", className: "dgh-btn", "data-variant": "primary", disabled: busy || draft.trim() === "" }, tr("policy.addOverride")),
								),
								draftError ? h(Notice, { message: draftError }) : null,
								rows.length === 0 ? h("div", { className: "dgh-empty" }, tr("policy.overridesEmpty")) : null,
								...rows.map((key) => {
									const own = current.repos[key] ?? {};
									const gate = repoGate(current, key) ?? "default";
									const preset = presets.find((entry) => entry.id === gate);
									return h(
										"div",
										{ className: "dgh-overrideRow", key, "data-repo": key, "data-github-explorer": "override", "data-gate": gate },
										h(
											"div",
											{ className: "dgh-overrideHead" },
											h("span", { className: "dgh-overrideName" }, key),
											key.endsWith("/*") ? h(Badge, { kind: "org" }, tr("policy.orgWildcard")) : null,
											h(
												"span",
												{ className: "dgh-field", style: { marginLeft: "auto" } },
												h(GateSegment, { tr, presets, value: gate, onChange: (next) => void chooseGate(key, next), disabled: busy, name: tr("policy.gateOf", { repo: key }), includeFollow: true }),
												draftKey === key && Object.keys(own).length === 0
													? h("button", { type: "button", className: "dgh-btn", onClick: () => { setDraftKey(null); setEditing(null); } }, tr("token.cancel"))
													: h("button", { type: "button", className: "dgh-btn", "data-variant": "danger", disabled: busy, onClick: () => void save(removeGate(current, key)), "data-github-explorer": "remove-gate" }, tr("policy.removeGate")),
											),
										),
										gate === "custom"
											? h(
													React.Fragment,
													null,
													h("p", { className: "dgh-gateDesc" }, tr("policy.customHint")),
													h(RuleMatrix, { tr, levels: effectiveLevels(current, key), explicit: own, onChange: (action, level) => void setLevel(key, action, level), disabled: busy, marker: "override-matrix" }),
												)
											: h("p", { className: "dgh-gateDesc" }, gate === "default" ? tr("policy.followHint") : (presetText(preset, "description") ?? "") + " " + tr("policy.defaultsHint")),
									);
								}),
						),
							h(AuditList, { tr, audit: value.audit, now, busy, onClear: () => actions.clearAudit().catch((failure) => setError(failure)) }),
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
			const { loadStatus, loadOverview, loadRepo, saveToken, removeToken, loadPolicy, savePolicy, clearAudit } = props;
			const [view, setView] = useState({ kind: "list" });
			const policy = state.policy.value;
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
			// The policy view needs no token and stays.
			useEffect(() => {
				if (!configured) setTokenOpen(false);
				if ((!configured || overview === null) && view.kind === "detail") setView({ kind: "list" });
			}, [configured, overview, view]);

			// The policy loads once for every view: the list shows each repository's gate,
			// the detail card and the policy page edit it. A recorded error holds off until the user retries.
			const policyLoading = state.policy.loading;
			const policyError = state.policy.error;
			useEffect(() => {
				if (policy !== null || policyLoading || policyError) return;
				void loadPolicy().catch(() => {});
			}, [policy, policyLoading, policyError, loadPolicy]);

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

			// The token panel renders at the top of the scroll area: bring it into
			// view when it opens. Notices no longer scroll — a saved confirmation
			// must not yank the user away from the control they just changed.
			useEffect(() => {
				if (tokenOpen) bodyRef.current?.scrollTo({ top: 0, behavior: "smooth" });
			}, [tokenOpen]);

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
			} else if (view.kind === "policy") {
				body = h(PolicyView, { tr, policy: state.policy, overview, actions: { loadPolicy, savePolicy, clearAudit }, onBack: () => setView({ kind: "list" }), now });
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
					policy: state.policy,
					actions: { loadPolicy, savePolicy, clearAudit },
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
									? h(RepoList, { tr, repos: visible, userLogin, onOpen: openRepo, now, policyValue: policy })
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
						h(
							"button",
							{ type: "button", className: "dgh-btn", "aria-pressed": view.kind === "policy" ? "true" : "false", onClick: () => setView(view.kind === "policy" ? { kind: "list" } : { kind: "policy" }), title: tr("policy.intro"), "data-github-explorer": "policy-button" },
							h(Icon, { d: ICONS.shield }),
							tr("toolbar.policy"),
						),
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
							loadPolicy: store.actions.loadPolicy,
							savePolicy: store.actions.savePolicy,
							clearAudit: store.actions.clearAudit,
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
		exports.ACTIONS = ACTIONS;
		exports.LEVELS = LEVELS;
		exports.normalizeOverrideKey = normalizeOverrideKey;
		exports.effectiveLevels = effectiveLevels;
		exports.withOverride = withOverride;
		exports.withoutOverride = withoutOverride;
		exports.setDefaultLevel = setDefaultLevel;
		exports.repoGate = repoGate;
		exports.matchingGate = matchingGate;
		exports.withGate = withGate;
		exports.removeGate = removeGate;
		exports.setDefaultGate = setDefaultGate;
		exports.describeOps = describeOps;
		exports.components = { GitHubPage, Setup, TokenPanel, Stats, Owners, RepoRow, RepoDetail, Notice, Loading, PolicyView, RepoPolicyCard, AuditList, RuleMatrix, Switch, RuntimeStatus, GateSegment, SavedFlash };
		return module.exports;
	},
});
