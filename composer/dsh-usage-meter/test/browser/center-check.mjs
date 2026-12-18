/**
 * Minimal reproduction for the conversation-centering CSS rule the plugin
 * injects (see README · 「对话内容居中」).
 *
 * It recreates the shipped layout variables the rule overrides — the
 * `.kiGsTW_body` custom properties, the scroll body that pads by
 * `--dsh-chat-end-inset`, the auto-centered column, a docked Session panel and
 * the panel's own reserve — then injects the plugin's CSS.
 *
 *   node test/browser/center-check.mjs   # writes .cache/center-check.html
 *   layout_assert "file://…/.cache/center-check.html"   # see README test notes
 *
 * Expected with the panel docked: scroll padding = reserve (348px) and the
 * column centered between the frame edge and the panel. With the panel in
 * "overlay" / "hidden" the shipped inset (48px) is kept — the rule only fires
 * for a DOCKED panel, so no space is reserved for a panel that is not there.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const client = fs.readFileSync(path.join(root, "client.js"), "utf8");
const match = client.match(/const CSS = `([\s\S]*?)`\.replaceAll/);
if (!match) throw new Error("CSS template not found in client.js");
const css = match[1].replace(/^\t\t/gm, "");

const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
:root{--dsh-conversation-column-width:1528px;--dsh-conversation-viewport-width:1528px;--panel-clear:40px;--panel-edge:8px;--panel-min-width:300px}
body{margin:0;background:#1b1b1d;color:#ddd;font:12px sans-serif}
.frame{width:1528px;position:relative;container-type:inline-size;display:flex;flex-direction:column}
/* the shipped .kiGsTW_body rule the plugin's inset rule overrides */
.kiGsTW_body{--dsh-chat-content-width-resolved:var(--dsh-chat-user-width,clamp(680px, calc(var(--dsh-conversation-column-width) * .64), 880px));--dsh-chat-content-width:var(--dsh-chat-content-width-resolved);--dsh-composer-card-max-width:calc(var(--dsh-chat-content-width) + 32px);--dsh-composer-side-clearance:16px;--dsh-composer-dock-inset:8px;--dsh-chat-end-reserve-max:calc(var(--dsh-conversation-viewport-width) - var(--dsh-chat-content-width-resolved) - var(--dsh-composer-side-clearance) - 16px);--dsh-chat-end-inset-resolved:min(max(0px, calc((var(--dsh-chat-end-reserve-max) - var(--dsh-chat-end-reserve,0px)) * 10000000 + 1000px)), calc(2 * max(0px, var(--dsh-chat-end-reserve,0px) - (var(--dsh-conversation-viewport-width) - var(--dsh-chat-content-width-resolved)) / 2)));--dsh-chat-end-inset:var(--dsh-chat-end-inset-resolved);flex-direction:column;flex:1;min-height:0;display:flex;position:relative}
.kiGsTW_scrollBody{min-height:0;flex-direction:column;flex:1;padding-inline-end:var(--dsh-chat-end-inset);display:flex;overflow-y:auto}
.tnXGgG_column{max-width:var(--dsh-chat-content-width);width:100%;margin:0 auto;display:flex;flex-direction:column;position:relative}
.conv{height:40px}
.ilsnRa_panel{position:absolute;top:12px;right:var(--panel-edge);width:360px;height:200px;background:#2a2a2e}
/* the shipped spanel reserve the plugin's rule reads */
[data-conversation-content]:has(.ilsnRa_dockProbe[data-session-panel-reserve]){--dsh-chat-end-reserve:calc(var(--panel-clear) + var(--panel-edge) + var(--panel-min-width))}
/* the shipped panel max-height the plugin overrides when docked */
.frame{--dsh-conversation-viewport-height:1009px;--dsh-composer-height:152px}
.ilsnRa_panel{max-height:calc(var(--dsh-conversation-viewport-height,100dvh) - var(--dsh-composer-height,152px) - 24px)}
</style><style>${css}</style></head><body>
<div class="frame"><div class="kiGsTW_body" data-conversation-content data-conversation-variant="tabs" id="content"><div class="kiGsTW_scrollBody" data-conversation-scroll><div class="tnXGgG_column" id="col"><div class="conv">对话内容</div></div></div><span class="ilsnRa_dockProbe" data-session-panel-probe data-session-panel-reserve="" style="position:absolute;width:1px;height:1px"></span><aside class="ilsnRa_panel" data-session-panel="docked" id="panel"></aside></div></div>
<script>window.__setPanel=(v)=>{document.getElementById("panel").setAttribute("data-session-panel",v);};</script></body></html>
`;

const out = path.join(here, ".cache", "center-check.html");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log("center-check: " + out);
console.log("layout_assert " + pathToFileURL(out).href);
