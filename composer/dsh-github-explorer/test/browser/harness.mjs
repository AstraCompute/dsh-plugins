/**
 * Browser smoke harness for the Client half (list, repository detail, push policy).
 *
 * The Host route sits behind the desktop login, so layout_audit/layout_assert
 * cannot reach the real page. This builds a standalone file:// page that
 * loads the REAL client.js with the EXACT React build DSH ships (pulled from
 * app.asar), mocks only `POST /dsh-github-explorer` with a fixture shaped
 * like the Host's answers, and mounts the registered `main` page component
 * with the props its slot inject face provides.
 *
 *   node test/browser/harness.mjs              # build → prints the file:// URL
 *   layout_audit   "<url>"                     # list view
 *   layout_audit   "<url>?view=policy"         # push-policy view
 *   layout_audit   "<url>?view=detail"         # repository detail (first row)
 *
 * The page container fills the viewport (the real main panel does too);
 * `?width=<px>` / `?height=<px>` pin it instead, `?debug` shows the mount
 * log. `?view=overrides` is the policy view (the fixture holds a custom
 * gate whose matrix renders open). Needs the macOS app bundle; override
 * with DSH_ASAR=/path/to/app.asar.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
/** app.asar of a standard desktop install on this platform. */
function defaultAsar() {
	const candidates = ["/Applications/DeepSeek Harness.app/Contents/Resources/app.asar"];
	if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, "Programs", "DeepSeek Harness", "resources", "app.asar"));
	if (process.env.ProgramFiles) candidates.push(path.join(process.env.ProgramFiles, "DeepSeek Harness", "resources", "app.asar"));
	return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}
const ASAR = process.env.DSH_ASAR ?? defaultAsar();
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
const now = Date.now();
const ACTIONS = ["push", "protectedPush", "forcePush", "pullRequest", "merge", "release", "admin"];
const DEFAULT_RULE = { push: "ask", protectedPush: "deny", forcePush: "deny", pullRequest: "ask", merge: "deny", release: "deny", admin: "deny" };
const user = { login: "octocat", name: "The Octocat", avatarUrl: null, htmlUrl: "https://github.com/octocat", type: "User", publicRepos: 8, totalPrivateRepos: 3 };
const repo = (fullName, extra) => {
	const [owner, name] = fullName.split("/");
	return {
		id: fullName,
		name,
		fullName,
		description: "",
		htmlUrl: "https://github.com/" + fullName,
		cloneUrl: "https://github.com/" + fullName + ".git",
		sshUrl: "git@github.com:" + fullName + ".git",
		visibility: "public",
		archived: false,
		fork: false,
		isTemplate: false,
		forkCount: 0,
		stars: 0,
		watchers: 0,
		openIssues: 0,
		language: "TypeScript",
		license: { key: "mit", name: "MIT License" },
		topics: [],
		defaultBranch: "main",
		sizeKb: 1024,
		createdAt: "2025-01-01T00:00:00Z",
		updatedAt: "2026-12-01T00:00:00Z",
		pushedAt: new Date(now - 36e5).toISOString(),
		owner: { login: owner, type: owner === "acme" ? "Organization" : "User", avatarUrl: null, htmlUrl: "https://github.com/" + owner },
		permissions: { admin: owner === "octocat", maintain: false, push: owner === "octocat", triage: false, pull: true },
		role: owner === "octocat" ? "admin" : "read",
		...extra,
	};
};
const repos = [
	repo("acme/platform", { description: "Core platform services and shared libraries", visibility: "private", stars: 42, forkCount: 7, openIssues: 9, topics: ["platform", "core"] }),
	repo("acme/tool", { description: "Developer CLI for the platform", fork: true, forkCount: 3, stars: 5 }),
	repo("omega/widget", { description: "A very long description that has to wrap because the panel is only 960 pixels wide and the row uses ellipsis for one line", language: "Rust", pushedAt: new Date(now - 86e6).toISOString() }),
	repo("octocat/dotfiles", { description: "my shell setup", language: "Shell", stars: 3 }),
	repo("octocat/notes", { visibility: "private", description: null, language: null, archived: true, pushedAt: null }),
	repo("octocat/website", { description: "Personal site", isTemplate: true }),
];
const stats = { total: repos.length, public: repos.filter((r) => r.visibility === "public").length, private: repos.filter((r) => r.visibility === "private").length, internal: 0, forks: repos.filter((r) => r.fork).length, archived: repos.filter((r) => r.archived).length, stars: repos.reduce((s, r) => s + r.stars, 0), forksSum: repos.reduce((s, r) => s + r.forkCount, 0), openIssues: repos.reduce((s, r) => s + r.openIssues, 0), personal: 3, organizations: 2 };
const rate = { remaining: 4873, limit: 5000, resetAt: new Date(now + 3_000_000).toISOString() };
const gate = { gate: true, tool: true, skill: true };

const MOCK = {
	status: { configured: true, token: { ref: "GITHUB_TOKEN", source: "store", masked: "••••abcd" }, user, rate, apiBase: "https://api.github.com", webBase: "https://github.com", fetchedAt: null, cached: { overview: false, repos: 0 }, gate },
	overview: { user, repos, stats, fetchedAt: new Date(now - 60_000).toISOString(), warnings: [], truncated: null, rate },
	policy: {
		policy: { version: 1, enabled: true, default: DEFAULT_RULE, repos: { "acme/platform": { gate: "open" }, "omega/*": { gate: "locked" }, "octocat/website": { gate: "custom", push: "allow", merge: "ask" } } },
		audit: [
			{ at: now - 5 * 60_000, sessionId: "sess-0123456789abcdef0123456789abcdef", tool: "bash", excerpt: "git push origin main", ops: [{ action: "protectedPush", repo: "acme/platform", branch: "main", decision: "deny", source: "default" }], decision: "deny" },
			{ at: now - 64 * 60_000, sessionId: "sess-0123456789abcdef0123456789abcdef", tool: "bash", excerpt: "git push -u origin feat/push-policy && gh pr create --title 'feat: push policy' --body '...'", ops: [{ action: "push", repo: "octocat/dotfiles", branch: "feat/push-policy", decision: "allow", source: "default" }, { action: "pullRequest", repo: "octocat/dotfiles", branch: null, decision: "ask", source: "default" }], decision: "ask" },
			{ at: now - 3 * 36e5, sessionId: null, tool: "pwsh", excerpt: "gh pr merge 12 --squash --repo acme/platform", ops: [{ action: "merge", repo: "acme/platform", branch: null, decision: "deny", source: "default" }], decision: "deny" },
		],
		loadWarning: null,
		meta: {
			actions: ACTIONS,
			levels: ["allow", "ask", "deny"],
			presets: [
				{ id: "open", zh: "放行", en: "Open", description: { zh: "不询问：所有 GitHub 写操作直接允许", en: "No prompts: every GitHub write is allowed" }, levels: Object.fromEntries(ACTIONS.map((action) => [action, "allow"])) },
				{ id: "guarded", zh: "需要允许", en: "Ask first", description: { zh: "推送与 PR 先询问；推默认分支、强推、合并、发版、管理拒绝", en: "Pushes and pull requests ask; protected pushes, force pushes, merges, releases, and admin are denied" }, levels: DEFAULT_RULE },
				{ id: "locked", zh: "禁止", en: "Locked", description: { zh: "所有 GitHub 写操作拒绝", en: "Every GitHub write is denied" }, levels: Object.fromEntries(ACTIONS.map((action) => [action, "deny"])) },
				{ id: "custom", zh: "自定义", en: "Custom", description: { zh: "逐项设置 7 类操作", en: "Set each of the seven operations" }, levels: null },
			],
			protectedBranches: ["main", "master"],
			hosts: ["github.com"],
			policyFile: "github-explorer/policy.json",
		},
		gate,
	},
};
const view = () => ({ ...MOCK.policy, policy: JSON.parse(JSON.stringify(MOCK.policy.policy)), audit: [...MOCK.policy.audit] });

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
<html lang="zh-CN" data-platform="darwin"><head><meta charset="utf-8"><title>dsh-github-explorer client smoke</title>
<style>
:root{color-scheme:dark;--dsw-alias-label-primary:#ececec;--dsw-alias-label-secondary:#c9c9c9;--dsw-alias-label-tertiary:#9a9a9a;--dsw-alias-label-caption:#777;--dsw-alias-separator-primary:#5a5a5a;--dsw-alias-interactive-bg-hover:rgba(255,255,255,.08);--dsw-alias-interactive-bg-active:rgba(255,255,255,.14);--dsw-alias-interactive-bg-hover-danger:rgba(229,83,75,.12);--dsw-alias-bg-base:#1e1e1f;--dsw-alias-bg-layer-1:#262627;--dsw-alias-bg-layer-2:#2e2e30;--dsw-alias-bg-skeleton:#2a2a2c;--dsw-alias-border-l1:#3a3a3c;--dsw-alias-border-l2:#2e2e30;--dsw-alias-border-l3:#464648;--dsw-alias-state-business-primary:#4d8dff;--dsw-alias-state-warn-primary:#f59e0b;--dsw-alias-state-error-primary:#e5534b;--dsw-alias-state-success-primary:#57ab5a;--dsw-radius-sm:6px;--dsw-radius-lg:12px;--dsw-radius-xl:16px;--dsw-focus-ring-width:2px;--dsw-focus-ring-color:#4d8dff;--dsh-content-font-size:14px;--dsh-frame-top-clearance:0px}
html,body{height:100%}body{background:#1b1b1d;color:#ececec;font:14px/20px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;margin:0;padding:0;box-sizing:border-box}
#main{width:var(--w,100%);height:var(--h,100%);overflow:hidden;box-sizing:border-box}
#log{display:none;position:fixed;left:8px;bottom:4px;font:10px/14px ui-monospace,monospace;color:#c9c9c9;white-space:pre-wrap;max-width:60vw}
body.debug #log{display:block}
</style></head>
<body>
<div id="main"></div><div id="log"></div>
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
  window.__harness = { errors: [], bodies: [] };
  addEventListener("error", (e) => __harness.errors.push("error: " + (e.message || e)));
  addEventListener("unhandledrejection", (e) => __harness.errors.push("rejection: " + (e.reason && e.reason.message || e.reason)));
  Object.defineProperty(navigator, "language", { value: "zh-CN", configurable: true });
})();
</script>
  ${chunks.map((f) => `<script src="react/${f}"></script>`).join("\n  ")}
<script>window.__ModuleLoader__.materialize("${REACT_PKG}");</script>
<script src="${clientJs}"></script>
<script>
(async function(){
  const params = new URLSearchParams(location.search);
  if (params.get("debug")) document.body.classList.add("debug");
  if (params.get("width")) document.documentElement.style.setProperty("--w", params.get("width") + "px");
  if (params.get("height")) document.documentElement.style.setProperty("--h", params.get("height") + "px");
  const log = (m) => { document.getElementById("log").textContent += m + "\\n"; };
  try {
    const ML = window.__ModuleLoader__;
    const React = ML.provides("${REACT_PKG}", "react");
    const ReactDOMClient = ML.provides("${REACT_PKG}", "react-dom/client");
    const mod = ML.materialize("dsh-github-explorer");
    log("bundle BUILD=" + mod.BUILD);

    const MOCK = ${JSON.stringify(MOCK)};
    let raceLeft = Number(params.get("race") ?? 0);
    window.fetch = async (url, opts) => {
      if (raceLeft > 0) { raceLeft--; return new Response("", { status: 405 }); }
      const body = JSON.parse(opts.body);
      __harness.bodies.push(body);
      let value;
      switch (body.action) {
        case "status": value = MOCK.status; break;
        case "overview": value = MOCK.overview; break;
        case "repo": value = { repo: MOCK.overview.repos.find((r) => r.fullName === body.fullName), collaborators: [{ login: "octocat", type: "User", avatarUrl: null, htmlUrl: "https://github.com/octocat", roleName: "write", permissions: { admin: false, maintain: false, push: true, triage: false, pull: true }, role: "write" }, { login: "core", type: "Team", avatarUrl: null, htmlUrl: null, roleName: "admin", permissions: { admin: true, maintain: false, push: true, triage: false, pull: true }, role: "admin" }], warnings: [], fetchedAt: new Date().toISOString(), rate: MOCK.overview.rate }; break;
        case "policy": value = (() => { const v = { policy: MOCK.policy.policy, audit: MOCK.policy.audit, loadWarning: null, meta: MOCK.policy.meta, gate: MOCK.policy.gate }; return v; })(); break;
        case "setPolicy": MOCK.policy.policy = body.value; value = { policy: MOCK.policy.policy, audit: MOCK.policy.audit, loadWarning: null, meta: MOCK.policy.meta, gate: MOCK.policy.gate }; break;
        case "clearAudit": MOCK.policy.audit = []; value = { policy: MOCK.policy.policy, audit: [], loadWarning: null, meta: MOCK.policy.meta, gate: MOCK.policy.gate }; break;
        default: throw new Error("unmocked action " + body.action);
      }
      return { status: 200, json: async () => ({ ok: true, value }) };
    };

    const registrations = [];
    const ctx = {
      effect(fn){ return fn(); },
      locale: { register(ns, dict){ __harness.locale = { ns, keys: Object.keys(dict) }; } },
      slots: {
        inject(name, gen){ const produced = gen(); for (const r of typeof produced?.[Symbol.iterator] === "function" ? produced : [produced]) registrations.push({ slot: name, ...r }); },
        register(opts, Component){ return { id: opts.id, key: opts.key, order: opts.order, label: opts.label, opts, Component }; },
      },
    };
    mod.apply(ctx);
    __harness.registrations = registrations.map((r) => r.slot + "#" + (r.key ?? r.id) + "@" + (r.order ?? 0));
    const main = registrations.find((r) => r.slot === "main" && r.key === "github");
    if (!main) throw new Error("main#github not registered");
    const face = main.opts.inject();
    ReactDOMClient.createRoot(document.getElementById("main")).render(React.createElement(main.Component, { ...face, t: undefined }));
    log("registered: " + __harness.registrations.join(", "));

    // ?view=policy opens the push-policy view; ?view=detail opens the first repository.
    const target = params.get("view");
    // Click as soon as the target exists: the repository rows render only after the overview answers.
    const clickWhen = (selector, after) => {
      const attempt = () => {
        const el = document.querySelector(selector);
        if (el === null) return requestAnimationFrame(attempt);
        el.click();
        if (after) after();
      };
      requestAnimationFrame(attempt);
    };
    if (target === "policy") clickWhen('[data-github-explorer="policy-button"]');
    else if (target === "detail") clickWhen('[data-github-explorer="repo"][data-repo="acme/platform"]');
    else if (target === "overrides") clickWhen('[data-github-explorer="policy-button"]');
    log("view: " + (target ?? "list"));
  } catch (e) { __harness.errors.push("mount: " + (e && e.stack || e)); log("MOUNT FAILED: " + (e && e.message || e)); }
})();
</script>
</body></html>
`;
const out = path.join(cacheDir, "index.html");
fs.writeFileSync(out, html);
console.log("harness: " + out);
console.log("layout_audit  " + fileUrl(out));
console.log("              " + fileUrl(out) + "?view=policy");
console.log("              " + fileUrl(out) + "?view=detail");
