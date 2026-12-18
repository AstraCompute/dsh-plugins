/**
 * Browser smoke harness for the Client half.
 *
 * Builds a standalone file:// page that loads the REAL client.js with the
 * EXACT React build DSH ships (pulled from app.asar) and mocks only
 * `POST /dsh-git-graph`. The mock is not hand-written: by default the harness
 * creates a throwaway repository with real git (several branches and merges),
 * runs the REAL Host service over it (graph + commit details), and embeds the
 * answers, so the page shows exactly what the Host would send.
 *
 *   node test/browser/harness.mjs            # build → prints the file:// URL
 *   layout_audit   "<url>"                   # overflow / clipping at real sizes
 *   layout_assert  "<url>"                   # graph geometry, chips, drawer
 *
 * Query: ?w= / ?h= (box size, default 900×640)  ?composer=<px>  ?q=<text>
 *        ?branch=<ref>  ?norepo=1  ?empty=1 (repository without commits)
 *        ?nofill=clipboard|fail  the composer face refuses (clipboard fallback / neither)
 *        ?nostart=1  the new-session face refuses too
 *        ?race=<n>  ?err=<CODE>  ?lang=en|zh
 * Env:   DSH_GG_REPO=<path>  use a real repository instead of the fixture
 *        DSH_ASAR=<path>      override the app bundle
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import cp from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createGitRunner, createGraphService, normalizeConfig } from "../../index.js";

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
/** file: URL of a path on any platform (`file://` + a Windows path is not a URL). */
const fileUrl = (p) => pathToFileURL(p).href;
const REACT_PKG = "@deepseek-ai/dsh-client-ui-react";
const cacheDir = path.join(here, ".cache");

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

/* ------------------------------ fixture ------------------------------ */

/** A repository with two feature branches, a hotfix off an older commit, a tag and a merge. */
function makeFixtureRepo() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-git-graph-harness-"));
	const env = { ...process.env, GIT_AUTHOR_NAME: "Ada Lovelace", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada Lovelace", GIT_COMMITTER_EMAIL: "ada@example.com", LC_ALL: "C" };
	const g = (args, author) => cp.execFileSync("git", args, { cwd: dir, env: author ? { ...env, GIT_AUTHOR_NAME: author, GIT_COMMITTER_NAME: author } : env, stdio: ["ignore", "pipe", "pipe"] });
	const commit = (file, text, message, author) => {
		fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
		fs.writeFileSync(path.join(dir, file), text);
		g(["add", "-A"]);
		g(["commit", "-q", "-m", message], author);
	};
	const day = 86_400;
	const when = (n) => ({ GIT_AUTHOR_DATE: new Date(Date.UTC(2026, 10, 1 + n)).toISOString(), GIT_COMMITTER_DATE: new Date(Date.UTC(2026, 10, 1 + n)).toISOString() });
	const at = (n, args) => cp.execFileSync("git", args, { cwd: dir, env: { ...env, ...when(n) }, stdio: ["ignore", "pipe", "pipe"] });
	g(["init", "-q", "-b", "main"]);
	commit("README.md", "# harness\n", "chore: initial commit");
	for (let i = 1; i <= 3; i += 1) commit(`src/core${i}.js`, "export const core = " + i + ";\n".repeat(i * 3), "feat(core): step " + i);
	g(["checkout", "-q", "-b", "feature/graph"]);
	for (let i = 1; i <= 3; i += 1) commit(`src/graph${i}.js`, "// graph ".repeat(i * 4), "feat(graph): draw lanes " + i, "Bob");
	g(["checkout", "-q", "main"]);
	commit("src/core4.js", "export const four = 4;\n", "feat(core): step 4");
	g(["checkout", "-q", "-b", "hotfix/lanes", "HEAD~1"]);
	commit("src/core2.js", "export const core = 2; // fixed\n", "fix(lanes): fold merges into the node", "Cyril");
	g(["checkout", "-q", "main"]);
	commit("docs/guide.md", "# Guide\n".repeat(40), "docs: usage guide");
	at(1, ["merge", "-q", "--no-ff", "-m", "Merge branch 'hotfix/lanes'", "hotfix/lanes"]);
	at(2, ["merge", "-q", "--no-ff", "-m", "Merge branch 'feature/graph' into main", "feature/graph"]);
	commit("src/core5.js", "export const five = 5;\n", "feat(core): step 5 after merges");
	g(["tag", "-a", "v1.0.0", "-m", "first release"]);
	fs.writeFileSync(path.join(dir, "src/core1.js"), "export const core = 1; // dirty\n");
	fs.writeFileSync(path.join(dir, "notes.txt"), "untracked\n");
	return dir;
}

async function collect(repoDir) {
	const run = createGitRunner();
	const service = createGraphService(normalizeConfig({ limit: 300 }), () => repoDir, run);
	const all = await service.handleAction({ action: "graph", sessionId: "harness-session" });
	const details = {};
	for (const commit of all.commits) details[commit.hash] = await service.handleAction({ action: "commit", sessionId: "harness-session", hash: commit.hash });
	const byRef = {};
	for (const ref of all.branches.map((b) => b.name)) byRef[ref] = await service.handleAction({ action: "graph", sessionId: "harness-session", ref });
	return { all, details, byRef };
}

const repoDir = process.env.DSH_GG_REPO ?? makeFixtureRepo();
const mock = await collect(repoDir);
if (!process.env.DSH_GG_REPO) fs.rmSync(repoDir, { recursive: true, force: true });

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

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>dsh-git-graph client smoke</title>
<style>
:root{color-scheme:dark;--dsw-alias-label-primary:#ececec;--dsw-alias-label-secondary:#c9c9c9;--dsw-alias-label-tertiary:#9a9a9a;--dsw-alias-interactive-bg-hover:rgba(255,255,255,.08);--dsw-alias-bg-base:#1e1e1f;--dsw-alias-bg-layer-1:#1b1b1d;--dsw-alias-border-l2:#2e2e30;--dsw-radius-sm:6px;--dsw-alias-state-business-primary:#4d8dff;--dsw-alias-state-success-primary:#57ab5a;--dsw-alias-state-warn-primary:#f59e0b;--dsw-alias-state-error-primary:#e5534b;--dsw-alias-scrollbar-bg-l2:#555;--dsw-alias-scrollbar-hover-l2:#666;--dsw-focus-ring-width:2px;--dsw-focus-ring-color:#4d8dff;--dsh-composer-height:0px}
html,body{height:100%}body{background:#1b1b1d;color:#ececec;font:13px/20px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;margin:0;padding:12px;box-sizing:border-box}
#frame{position:relative;display:flex;flex-direction:column;width:var(--w,900px);height:var(--h,640px);margin:0 auto;border:1px solid #2e2e30;border-radius:8px;overflow:hidden;--dsh-composer-height:var(--composer,0px)}
#view{display:flex;flex-direction:column;flex:1;min-height:0}
#fakeComposer{display:none;position:absolute;right:8px;bottom:12px;left:8px;height:var(--composer,0px);box-sizing:border-box;border:1px solid #3a3a3c;border-radius:12px;background:rgba(30,30,31,.92);color:#9a9a9a;font-size:12px;padding:10px;z-index:50;pointer-events:none}
#log{margin:12px auto 0;width:var(--w,900px);font:11px/16px ui-monospace,monospace;color:#9a9a9a;white-space:pre-wrap}
</style></head>
<body>
<div id="frame"><div id="view"></div><div id="fakeComposer"></div></div>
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
  ${chunks.map((f) => `<script src="react/${f}"></script>`).join("\\n  ")}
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
    const gg = ML.materialize("dsh-git-graph");
    log("bundle BUILD=" + gg.BUILD + " inject=" + JSON.stringify(gg.inject));

    const MOCK = ${JSON.stringify(mock)};
    __harness.MOCK = MOCK;
    let raceLeft = Number(params.get("race") ?? 0);
    window.fetch = async (url, opts) => {
      __harness.fetches++;
      const body = JSON.parse(opts.body); __harness.bodies.push(body);
      if (raceLeft > 0) { raceLeft--; return new Response("", { status: 405 }); }
      if (params.get("err")) return { status: 504, json: async () => ({ ok: false, error: { code: params.get("err"), message: "git 超时（/x）" } }) };
      // ?norepo=1 answers NOT_A_REPO for the Session directory only; once a
      // repository below it is chosen (body.repo), the graph is served.
      if (params.get("norepo") && !body.repo) return { status: 409, json: async () => ({ ok: false, error: { code: "NOT_A_REPO", message: "当前目录不是 Git 仓库", details: { repos: [{ rel: "admech-theme/plugin", name: "plugin" }, { rel: "dsh-plugins", name: "dsh-plugins" }, { rel: "structure-lens-repo", name: "structure-lens-repo" }] } } }) };
      if (body.action === "commit") {
        const value = MOCK.details[body.hash];
        if (!value) return { status: 404, json: async () => ({ ok: false, error: { code: "NOT_FOUND", message: "找不到这个提交" } }) };
        return { status: 200, json: async () => ({ ok: true, value }) };
      }
      if (body.action === "graph") {
        // "load more" asks for a bigger page; the fixture has fewer commits, so the same page answers.
        let value = body.ref && body.ref !== "__all__" ? MOCK.byRef[body.ref] : MOCK.all;
        if (params.get("empty") && value) value = { ...value, commits: [], more: false, lanes: 1 };
        if (!value) return { status: 400, json: async () => ({ ok: false, error: { code: "INVALID_REF", message: "未知的分支或引用" } }) };
        return { status: 200, json: async () => ({ ok: true, value }) };
      }
      return { status: 400, json: async () => ({ ok: false, error: { code: "INVALID_REQUEST", message: "未知的 action" } }) };
    };

    const registrations = [];
    const ctx = {
      effect(fn){ const d = fn(); return typeof d === "function" ? d : () => {}; },
      slots: {
        inject(name, gen){ for (const r of gen()) registrations.push({ slot: name, ...r }); },
        register(opts, Component){ return { id: opts.id, order: opts.order, label: opts.label, Component }; },
      },
    };
    gg.apply(ctx);
    __harness.registrations = registrations.map((r) => r.slot + "#" + r.id + "@" + r.order);
    log("registered: " + __harness.registrations.join(", "));
    const view = registrations.find((r) => r.slot === "conversation.view");
    const h = React.createElement;
    // The inject face the Host binds per Session, stubbed: it records the prompt
    // instead of writing a composer, and can be told to refuse (?nofill=).
    const nofill = params.get("nofill");
    if (nofill) Object.defineProperty(navigator, "clipboard", { value: nofill === "clipboard" ? { writeText: async (t) => { (__harness.clipboard ??= []).push(t); } } : undefined, configurable: true });
    __harness.drafts = [];
    __harness.newSessions = [];
    const startRefuses = params.get("nostart") === "1";
    ReactDOMClient.createRoot(document.getElementById("view")).render(h(view.Component, {
      sessionId: "harness-session",
      fillDraft: (text) => { if (nofill) return { ok: false }; __harness.drafts.push(text); return { ok: true }; },
      startSession: (text) => { if (startRefuses) return { ok: false }; __harness.newSessions.push(text); return { ok: true }; },
    }));
    const clickWhen = async (sel, text) => {
      const t0 = performance.now();
      while (true) {
        const el = [...document.querySelectorAll(sel)].find((e) => !text || e.textContent.includes(text));
        if (el) { el.click(); return el; }
        if (performance.now() - t0 > 8000) throw new Error("not found: " + sel + " " + (text || ""));
        await new Promise((r) => requestAnimationFrame(r));
      }
    };
    // States without rows (chooser / empty repository) have nothing to click.
    if (!params.get("norepo") && !params.get("empty")) await clickWhen(".dgg-row");
    if (params.get("branch")) { await clickWhen(".dgg-chip", params.get("branch")); log("branch: " + params.get("branch")); }
    if (params.get("q")) {
      const input = document.querySelector(".dgg-search input");
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, params.get("q"));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      log("typed: " + params.get("q"));
    }
    if (params.get("open")) { await clickWhen(".dgg-row[data-dgg-hash^='" + params.get("open") + "']"); log("opened: " + params.get("open")); }
    log("rendered (" + MOCK.all.commits.length + " commits, " + MOCK.all.branches.length + " branches, lanes " + MOCK.all.lanes + ")");
  } catch (e) { __harness.errors.push("mount: " + (e && e.stack || e)); log("MOUNT FAILED: " + (e && e.message || e)); }
})();
</script>
</body></html>
`;
const out = path.join(cacheDir, "index.html");
fs.writeFileSync(out, html);
console.log("harness: " + out);
console.log("layout_audit  " + fileUrl(out) + "?w=900&h=640");
console.log("layout_assert " + fileUrl(out) + "?w=900&h=640   (also ?branch=feature/graph, ?q=lanes, ?norepo=1, ?w=520&h=480)");
