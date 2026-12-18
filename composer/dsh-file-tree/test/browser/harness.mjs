/**
 * Browser smoke harness for the Client half.
 *
 * The Host route sits behind the desktop login, so layout_audit/layout_assert
 * cannot reach the real page. This builds a standalone file:// page that loads
 * the REAL client.js with the EXACT React build DSH ships (pulled from
 * app.asar), mocks only `POST /dsh-file-tree` with a scan produced by the REAL
 * `lib/walk.js` over a real directory, mounts the registered view into a box
 * the size of the conversation view area, and copies the theme tokens.
 *
 *   node test/browser/harness.mjs            # build → prints the file:// URL
 *   layout_audit   "<url>"                   # overflow / clipping at real sizes
 *   layout_assert  "<url>"                   # rows, tiles, states, actions
 *
 * Query: ?view=tree|map (first mode)  ?w= / ?h= (box size, default 900×640)
 *        ?composer=<px> (fake floating composer at the bottom)
 *        ?q=<text> (search prefilled)  ?err=NO_PROJECT|PROJECT_UNREADABLE
 *        ?empty=1  ?trunc=<n> (entry cap)  ?race=<n> (first n calls answer 405)
 *        ?lang=en|zh   ?root=<dir> (scan target; default: the dsh-plugins repo)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normalizeConfig, walkTree } from "../../lib/walk.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
/** app.asar of a standard desktop install on this platform (macOS bundle, or the Windows per-user / system install). */
function defaultAsar() {
	const candidates = ["/Applications/DeepSeek Harness.app/Contents/Resources/app.asar"];
	if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, "Programs", "DeepSeek Harness", "resources", "app.asar"));
	if (process.env.ProgramFiles) candidates.push(path.join(process.env.ProgramFiles, "DeepSeek Harness", "resources", "app.asar"));
	return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}
const ASAR = process.env.DSH_ASAR ?? defaultAsar();
const REACT_PKG = "@deepseek-ai/dsh-client-ui-react";
const cacheDir = path.join(here, ".cache");
/** file: URL of a path on any platform (`file://` + a Windows path is not a URL). */
const fileUrl = (p) => pathToFileURL(p).href;

/* ------------------------- minimal asar reader ------------------------- */
function openAsar(file) {
	const fd = fs.openSync(file, "r");
	const head = Buffer.alloc(16);
	fs.readSync(fd, head, 0, 16, 0);
	const headerSize = head.readUInt32LE(4);
	const jsonLen = head.readUInt32LE(12);
	const json = Buffer.alloc(jsonLen);
	fs.readSync(fd, json, 0, jsonLen, 16);
	const header = JSON.parse(json.toString("utf8"));
	const files = new Map();
	(function walk(node, prefix) {
		for (const [name, entry] of Object.entries(node.files ?? {})) {
			const p = prefix + "/" + name;
			if (entry.files) walk(entry, p);
			else files.set(p, entry);
		}
	})(header, "");
	const base = 8 + headerSize;
	return (p) => {
		const entry = files.get(p);
		if (!entry || entry.unpacked) throw new Error("not in asar: " + p);
		const buf = Buffer.alloc(entry.size);
		fs.readSync(fd, buf, 0, entry.size, base + Number(entry.offset));
		return buf.toString("utf8");
	};
}

/* -------------------------------- build -------------------------------- */
fs.mkdirSync(cacheDir, { recursive: true });
const read = openAsar(ASAR);
const reactDir = path.join(cacheDir, "react");
fs.mkdirSync(reactDir, { recursive: true });
const chunks = [];
for (const file of ["client.js", "client.rolldown-runtime.js", "client.react.js", "client.react-jsx-runtime.js", "client.react-dom.js", "client.react-dom-client.js"]) {
	const text = read(`/dsh/node_modules/${REACT_PKG}/lib/${file}`);
	fs.writeFileSync(path.join(reactDir, file), text);
	chunks.push(file);
}
const clientJs = fileUrl(path.join(root, "client.js"));

// A real scan of a real directory, through the real walker.
const scanRoot = process.env.DSH_FT_ROOT ?? path.resolve(root, "..", "..");
const cfg = normalizeConfig(null);
const scan = await walkTree(scanRoot, cfg);
if (process.env.DSH_FT_TRUNCATE) {
	const capped = await walkTree(scanRoot, { ...cfg, maxEntries: Number(process.env.DSH_FT_TRUNCATE) });
	scan.tree = capped.tree; scan.summary = capped.summary; scan.truncated = capped.truncated; scan.truncatedAt = capped.truncatedAt;
}
const mock = { root: scan.root, name: scan.name, tree: scan.tree, summary: scan.summary, truncated: scan.truncated, truncatedAt: scan.truncatedAt, elapsedMs: scan.elapsedMs, build: "harness", showHidden: false };

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>dsh-file-tree client smoke</title>
<style>
:root{color-scheme:dark;--dsw-alias-label-primary:#ececec;--dsw-alias-label-secondary:#c9c9c9;--dsw-alias-label-tertiary:#9a9a9a;--dsw-alias-separator-primary:#5a5a5a;--dsw-alias-interactive-bg-hover:rgba(255,255,255,.08);--dsw-alias-bg-base:#1e1e1f;--dsw-alias-bg-layer-1:#1b1b1d;--dsw-alias-border-l1:#3a3a3c;--dsw-alias-border-l2:#2e2e30;--dsw-radius-sm:6px;--dsw-radius-lg:12px;--dsw-alias-state-business-primary:#4d8dff;--dsw-alias-state-warn-primary:#f59e0b;--dsw-alias-state-warn-secondary:#f7ad31;--dsw-alias-state-error-primary:#e5534b;--dsw-alias-scrollbar-bg-l2:#555;--dsw-alias-scrollbar-hover-l2:#666;--dsw-focus-ring-width:2px;--dsw-focus-ring-color:#4d8dff;--dsh-composer-height:0px}
html,body{height:100%}body{background:#1b1b1d;color:#ececec;font:13px/20px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;margin:0;padding:12px;box-sizing:border-box}
#frame{position:relative;display:flex;flex-direction:column;width:var(--w,900px);height:var(--h,640px);margin:0 auto;border:1px solid #2e2e30;border-radius:8px;overflow:hidden;--dsh-composer-height:var(--composer,0px)}
#fakeComposer{display:none;position:absolute;right:8px;bottom:12px;left:8px;height:var(--composer,0px);box-sizing:border-box;border:1px solid #3a3a3c;border-radius:12px;background:rgba(30,30,31,.92);color:#9a9a9a;font-size:12px;padding:10px;z-index:50;pointer-events:none}
#log{margin:12px auto 0;width:var(--w,900px);font:11px/16px ui-monospace,monospace;color:#9a9a9a;white-space:pre-wrap}
</style></head>
<body>
<div id="frame"><div id="view" style="display:flex;flex-direction:column;flex:1;min-height:0"></div><div id="fakeComposer"></div></div>
<div id="log"></div>
<script>
(function(){
  const registry = new Map(), cache = new Map();
  function makeRequire(pkgId){
    return function(name){
      if (name.startsWith("./")) return materialize(pkgId, name.slice(2));
      const own = registry.get(pkgId);
      const mapper = own && own.provides && own.provides[name];
      if (typeof mapper === "function") return mapper(makeRequire(pkgId));
      for (const [id, spec] of registry) { const m = spec.provides && spec.provides[name]; if (typeof m === "function") return m(makeRequire(id)); }
      throw new Error("ModuleLoader: cannot resolve '" + name + "' from " + pkgId);
    };
  }
  function materialize(pkgId, chunk){
    const key = chunk ? pkgId + "#" + chunk : pkgId;
    if (cache.has(key)) return cache.get(key);
    const spec = registry.get(key);
    if (!spec) throw new Error("ModuleLoader: not registered: " + key);
    const exports = spec.factory(makeRequire(pkgId));
    cache.set(key, exports);
    return exports;
  }
  window.__ModuleLoader__ = {
    load(spec){ registry.set(spec.chunk ? spec.id + "#" + spec.chunk : spec.id, spec); },
    materialize(pkgId){ return materialize(pkgId, ""); },
    provides(pkgId, name){ const s = registry.get(pkgId); const m = s && s.provides && s.provides[name]; return typeof m === "function" ? m(makeRequire(pkgId)) : undefined; },
  };
  window.__harness = { errors: [], fetches: 0, bodies: [] };
  addEventListener("error", (e) => __harness.errors.push("error: " + (e.message || e)));
  addEventListener("unhandledrejection", (e) => __harness.errors.push("rejection: " + (e.reason && e.reason.message || e.reason)));
})();
</script>
  ${chunks.map((f) => `<script src="react/${f}"></script>`).join("\n  ")}
<script>window.__ModuleLoader__.materialize("${REACT_PKG}");</script>
<script src="${clientJs}"></script>
<script>
(async function(){
  const params = new URLSearchParams(location.search);
  const lang = params.get("lang"); if (lang) Object.defineProperty(navigator, "language", { value: lang, configurable: true });
  for (const k of ["w", "h", "composer"]) if (params.get(k)) document.documentElement.style.setProperty("--" + k, params.get(k) + "px");
  if (params.get("composer")) { const fc = document.getElementById("fakeComposer"); fc.style.display = "block"; fc.textContent = "fake floating composer (" + params.get("composer") + "px)"; }
  const log = (m) => { document.getElementById("log").textContent += m + "\\n"; };
  try {
    const ML = window.__ModuleLoader__;
    const React = ML.provides("${REACT_PKG}", "react");
    const ReactDOMClient = ML.provides("${REACT_PKG}", "react-dom/client");
    const ft = ML.materialize("dsh-file-tree");
    log("bundle BUILD=" + ft.BUILD + " inject=" + JSON.stringify(ft.inject));

    const MOCK = ${JSON.stringify(mock)};
    if (params.get("empty")) { MOCK.tree = { name: MOCK.name, type: "root", size: 0, files: 0, dirs: 0, mtime: null, hidden: false, children: [] }; MOCK.summary = { entries: 0, files: 0, dirs: 0, bytes: 0, gitignores: 0, errors: 0 }; }
    if (params.get("trunc")) MOCK.truncated = true;
    __harness.MOCK = MOCK;
    let raceLeft = Number(params.get("race") ?? 0);
    window.fetch = async (url, opts) => {
      __harness.fetches++;
      __harness.bodies.push(JSON.parse(opts.body));
      if (raceLeft > 0) { raceLeft--; return new Response("", { status: 405 }); }
      if (params.get("err")) return { status: 409, json: async () => ({ ok: false, error: { code: params.get("err"), message: "项目目录无法读取（EACCES）" } }) };
      return { status: 200, json: async () => ({ ok: true, value: MOCK }) };
    };

    const registrations = [];
    const ctx = {
      effect(fn){ const d = fn(); return typeof d === "function" ? d : () => {}; },
      slots: {
        inject(name, gen){ for (const r of gen()) registrations.push({ slot: name, ...r }); },
        register(opts, Component){ return { id: opts.id, order: opts.order, label: opts.label, Component }; },
      },
    };
    ft.apply(ctx);
    __harness.registrations = registrations.map((r) => r.slot + "#" + r.id + "@" + r.order);
    log("registered: " + __harness.registrations.join(", "));
    const view = registrations.find((r) => r.slot === "conversation.view");
    const initial = params.get("view") === "map" ? "map" : "tree";
    const h = React.createElement;
    ReactDOMClient.createRoot(document.getElementById("view")).render(h(view.Component, { sessionId: "harness-session" }));
    if (initial === "map" || params.get("q")) {
      // Click the toolbar controls once they exist (the view owns its state).
      const clickWhen = (sel, text) => new Promise((resolve, reject) => {
        const t0 = performance.now();
        const tick = () => {
          const el = [...document.querySelectorAll(sel)].find((e) => !text || e.textContent.includes(text));
          if (el) { el.click(); resolve(el); return; }
          if (performance.now() - t0 > 8000) { reject(new Error("not found: " + sel + " " + (text || ""))); return; }
          requestAnimationFrame(tick);
        };
        tick();
      });
      if (initial === "map") { await clickWhen(".dft-toolbar .dft-btn", "矩形图"); log("clicked: 矩形图"); }
      if (params.get("q")) {
        const input = await clickWhen(".dft-search input");
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
        setter.call(input, params.get("q"));
        input.dispatchEvent(new Event("input", { bubbles: true }));
        log("typed: " + params.get("q"));
      }
      if (params.get("open")) { await clickWhen(".dft-tile", params.get("open")); log("opened tile: " + params.get("open")); }
    }
    log("rendered (" + MOCK.summary.entries + " entries, " + MOCK.summary.files + " files)");
  } catch (e) { __harness.errors.push("mount: " + (e && e.stack || e)); log("MOUNT FAILED: " + (e && e.message || e)); }
})();
</script>
</body></html>
`;
const out = path.join(cacheDir, "index.html");
fs.writeFileSync(out, html);
console.log("harness: " + out);
console.log("layout_audit  " + fileUrl(out) + "?w=900&h=640");
console.log("layout_assert " + fileUrl(out) + "?w=900&h=640   (also ?view=map, ?w=520&h=480, ?err=NO_PROJECT, ?q=walk)");
