/**
 * Client-half guard: materialize client.js exactly the way the Host's module
 * loader does — `factory(require)` with NO `module` / `exports` in scope — and
 * exercise what can run without a DOM: the registration surface, dictionary
 * parity with the locale files, the pure list helpers, the route request with
 * its startup retry, and the external store.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, "..", "client.js"), "utf8");

/** Stub React: the factory only reads these names at module scope; components are never rendered here. */
const reactStub = Object.freeze({
	useCallback: (fn) => fn,
	useEffect: () => {},
	useMemo: (fn) => fn(),
	useRef: (v) => ({ current: v }),
	useState: (v) => [v, () => {}],
	useSyncExternalStore: (_s, get) => get(),
	createElement: () => null,
	Fragment: Symbol("Fragment"),
});

/** A minimal document so apply can install (and later remove) its stylesheet. */
function fakeDocument() {
	const styles = [];
	return {
		styles,
		createElement: () => ({
			dataset: {},
			textContent: "",
			remove() {
				const index = styles.indexOf(this);
				if (index >= 0) styles.splice(index, 1);
			},
		}),
		querySelector: (selector) => styles.find((tag) => tag.dataset.pluginCss === "dsh-github-explorer") ?? null,
		head: { appendChild: (tag) => void styles.push(tag) },
	};
}

/** Run the bundle's top-level script the way the browser does and capture its registration. */
function materialize({ language = "zh-CN", document = fakeDocument(), fetchImpl = async () => { throw new Error("not used"); } } = {}) {
	// Each materialization is a fresh page: the apply guard is per page.
	globalThis.__DSH_GITHUB_EXPLORER_APPLIED__ = false;
	let registered = null;
	const window = { __ModuleLoader__: { load: (spec) => void (registered = spec) } };
	const navigator = { language };
	new Function("window", "navigator", "document", "fetch", "console", source)(window, navigator, document, fetchImpl, { info() {}, warn() {}, error() {} });
	assert.ok(registered, "bundle did not call window.__ModuleLoader__.load");
	assert.equal(registered.id, "dsh-github-explorer");
	const exports = registered.factory((name) => {
		if (name === "react") return reactStub;
		throw new Error("unexpected require: " + name);
	});
	return { exports, document, registered };
}

const zh = fs.readFileSync(path.join(here, "..", "locale", "zh.json"), "utf8");
const en = fs.readFileSync(path.join(here, "..", "locale", "en.json"), "utf8");

function applyCtx(mod) {
	const registrations = [];
	const localeRegistrations = [];
	const effects = [];
	const bound = [];
	const enDict = JSON.parse(en);
	const ctx = {
		effect: (fn, label) => {
			const dispose = fn();
			effects.push({ dispose, label });
			return dispose;
		},
		locale: {
			register: (ns, dicts) => void localeRegistrations.push({ ns, dicts }),
			// The real bind answers from the registered dictionaries for the active locale.
			bind: (ns) => {
				bound.push(ns);
				return (key, slots) => mod.fill(Object.hasOwn(enDict, key) ? enDict[key] : key, slots);
			},
		},
		slots: {
			// The real inject accepts a generator of registrations or a callback returning one effect.
			inject: (name, gen) => {
				const produced = gen();
				for (const r of typeof produced?.[Symbol.iterator] === "function" ? produced : [produced]) registrations.push({ slot: name, ...r });
			},
			register: (opts, Component) => ({ opts, Component }),
		},
	};
	mod.apply(ctx);
	return { registrations, localeRegistrations, effects, bound };
}

const repo = (fullName, extra = {}) => ({
	id: fullName,
	fullName,
	name: fullName.split("/")[1],
	owner: { login: fullName.split("/")[0], type: "User" },
	description: "",
	topics: [],
	stars: 0,
	forkCount: 0,
	pushedAt: null,
	visibility: "public",
	language: null,
	role: "read",
	permissions: { admin: false, maintain: false, push: false, triage: false, pull: true },
	fork: false,
	isTemplate: false,
	archived: false,
	...extra,
});

/* ------------------------------------------------------------------ */

test("client bundle materializes under the Host loader contract and exports its plugin surface", () => {
	const { exports: mod } = materialize();
	for (const key of ["apply", "translator", "errorText", "fmtCount", "relativeTime", "filterRepos", "sortRepos", "createRequest", "createStore", "PanelIcon"]) {
		assert.equal(typeof mod[key], "function", "exports." + key + " missing");
	}
	assert.equal(typeof mod.BUILD, "string");
	assert.equal(typeof mod.ROUTE, "string");
	assert.equal(typeof mod.PANEL_ID, "string");
	assert.deepEqual([...mod.inject], ["slots", "locale"]);
	assert.equal(mod.ROUTE, "/dsh-github-explorer");
	assert.equal(mod.PANEL_ID, "github");
	assert.match(mod.BUILD, /^\d{4}-\d{2}-\d{2}\.\d+$/);
	// Keep the Host and Client build stamps in lockstep (diagnostics compare them).
	const host = fs.readFileSync(path.join(here, "..", "index.js"), "utf8");
	assert.equal(host.match(/export const BUILD = "([^"]+)"/)[1], mod.BUILD, "index.js BUILD differs from client.js BUILD");
	assert.equal(mod.dictionariesMatch, true, "zh and en dictionaries must share keys");
});

test("embedded dictionaries match the locale files (minus meta) so the page and Plugin Manager never drift", () => {
	const { exports: mod } = materialize();
	for (const [language, text] of [["zh", zh], ["en", en]]) {
		const file = JSON.parse(text);
		const { meta, ...rest } = file;
		assert.equal(typeof meta.title, "string");
		assert.equal(typeof meta.description, "string");
		assert.deepEqual(Object.keys(rest).sort(), Object.keys(mod.dictionaries[language]).sort(), language + " keys differ");
		for (const key of Object.keys(rest)) assert.equal(mod.dictionaries[language][key], rest[key], language + "." + key + " text differs");
	}
});

test("apply registers the main panel under the shared id, the sidebar icon after the shipped rows, styles and dictionaries, once per page", () => {
	const { exports: mod, document } = materialize();
	const first = applyCtx(mod);
	assert.deepEqual(
		first.registrations.map((r) => r.slot + "#" + (r.opts.key ?? r.opts.id) + "@" + (r.opts.order ?? 0)),
		["main#github@0", "sidebar.panellist#github@20"],
	);
	const main = first.registrations[0];
	assert.equal(main.Component, mod.components.GitHubPage);
	assert.equal(main.opts.locale, "github-explorer");
	const face = main.opts.inject();
	for (const key of ["loadStatus", "loadOverview", "loadRepo", "saveToken", "removeToken", "loadPolicy", "savePolicy", "clearAudit", "ghSubscribe", "ghGetSnapshot"]) assert.equal(typeof face[key], "function", "inject face." + key);
	assert.equal(typeof face.hooks.gh.getSnapshot, "function");
	assert.equal(typeof face.hooks.gh.subscribe, "function");
	assert.equal(face.hooks.gh.getSnapshot().overview.value, null, "the store starts empty");
	assert.equal(face.hooks.gh.getSnapshot().policy.value, null, "the policy starts unloaded");
	const entry = first.registrations[1];
	assert.equal(entry.Component, mod.PanelIcon);
	assert.equal(entry.opts.label(), "GitHub", "the sidebar label thunk reads the bound dictionary");
	assert.equal(first.localeRegistrations.length, 1);
	assert.equal(first.localeRegistrations[0].ns, "github-explorer");
	assert.deepEqual(Object.keys(first.localeRegistrations[0].dicts).sort(), ["en", "zh"]);
	assert.deepEqual(first.bound, ["github-explorer"]);
	assert.equal(document.styles.length, 1, "the stylesheet is installed");
	assert.equal(document.styles[0].textContent.includes(".dgh-page"), true);

	// A second materialization for the same page is a no-op while the guard is held, and the effect cleanup releases it.
	const again = applyCtx(mod);
	assert.equal(again.registrations.length, 0, "a second apply must not re-register the same cells");
	const release = first.effects.find((effect) => effect.label === "github-explorer: release the apply guard");
	release.dispose();
	const third = applyCtx(mod);
	assert.equal(third.registrations.length, 2);
	const removeStyles = third.effects.find((effect) => effect.label === "github-explorer: styles");
	removeStyles.dispose();
	assert.equal(document.styles.length, 0, "the stylesheet leaves with the plugin");
});

test("styles avoid remote resources and use theme tokens only", () => {
	const { exports: mod, document } = materialize();
	applyCtx(mod);
	const css = document.styles[0].textContent;
	assert.equal(/url\(|@import|<img|https?:\/\//.test(css), false, "the CSP is default-src 'none': no remote assets");
	const colors = css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
	assert.deepEqual([...new Set(colors)], ["#fff"], "literal colours are limited to text on the primary button");
	assert.equal(/var\(--dsw-alias-/.test(css), true);
	assert.equal(/var\(--dsw-(radius|focus)/.test(css), true);
});

/* ------------------------------------------------------------------ */

test("filterRepos narrows by owner, visibility and free text over name, description, language and topics", () => {
	const { exports: mod } = materialize();
	const repos = [
		repo("octocat/dotfiles", { description: "my shell setup", topics: ["shell"], language: "Shell", pushedAt: "2026-12-01T00:00:00Z" }),
		repo("octocat/secret", { visibility: "private", description: "Private notes" }),
		repo("acme/platform", { owner: { login: "acme", type: "Organization" }, visibility: "internal", topics: ["platform", "core"], stars: 50 }),
		repo("acme/tool", { owner: { login: "acme", type: "Organization" }, fork: true, stars: 5 }),
	];
	const names = (list) => list.map((r) => r.fullName);
	assert.deepEqual(names(mod.filterRepos(repos, { userLogin: "octocat" })), ["octocat/dotfiles", "octocat/secret", "acme/platform", "acme/tool"]);
	assert.deepEqual(names(mod.filterRepos(repos, { owner: "personal", userLogin: "octocat" })), ["octocat/dotfiles", "octocat/secret"]);
	assert.deepEqual(names(mod.filterRepos(repos, { owner: "acme", userLogin: "octocat" })), ["acme/platform", "acme/tool"]);
	assert.deepEqual(names(mod.filterRepos(repos, { visibility: "private", userLogin: "octocat" })), ["octocat/secret"]);
	assert.deepEqual(names(mod.filterRepos(repos, { visibility: "internal", userLogin: "octocat" })), ["acme/platform"]);
	assert.deepEqual(names(mod.filterRepos(repos, { query: "CORE", userLogin: "octocat" })), ["acme/platform"]);
	assert.deepEqual(names(mod.filterRepos(repos, { query: "shell", userLogin: "octocat" })), ["octocat/dotfiles"]);
	assert.deepEqual(names(mod.filterRepos(repos, { query: "  ", userLogin: "octocat" })), ["octocat/dotfiles", "octocat/secret", "acme/platform", "acme/tool"]);
	assert.deepEqual(names(mod.filterRepos(repos, { owner: "acme", query: "nothing" })), []);
	assert.deepEqual(mod.filterRepos(undefined), []);
});

test("sortRepos orders by name, stars, or last push with never-pushed repositories last", () => {
	const { exports: mod } = materialize();
	const repos = [repo("b/late", { pushedAt: "2026-01-01T00:00:00Z", stars: 1 }), repo("a/never", { stars: 9 }), repo("c/soon", { pushedAt: "2026-12-01T00:00:00Z", stars: 9 })];
	assert.deepEqual(mod.sortRepos(repos, "name").map((r) => r.fullName), ["a/never", "b/late", "c/soon"]);
	assert.deepEqual(mod.sortRepos(repos, "stars").map((r) => r.fullName), ["a/never", "c/soon", "b/late"]);
	assert.deepEqual(mod.sortRepos(repos, "updated").map((r) => r.fullName), ["c/soon", "b/late", "a/never"]);
	assert.deepEqual(mod.sortRepos(repos, "unknown").map((r) => r.fullName), ["c/soon", "b/late", "a/never"]);
	assert.equal(repos[0].fullName, "b/late", "sorting never mutates the input");
	assert.deepEqual(mod.ownerSummaries(repos, "a"), [
		{ login: "b", type: "User", count: 1, personal: false },
		{ login: "a", type: "User", count: 1, personal: true },
		{ login: "c", type: "User", count: 1, personal: false },
	]);
});

test("formatting helpers: counts, sizes, dates, relative times, initials, collaborator order", () => {
	const { exports: mod } = materialize();
	assert.equal(mod.fmtCount(0), "0");
	assert.equal(mod.fmtCount(999), "999");
	assert.equal(mod.fmtCount(1000), "1k");
	assert.equal(mod.fmtCount(1250), "1.3k");
	assert.equal(mod.fmtCount(12_345), "12k");
	assert.equal(mod.fmtCount(2_500_000), "2.5M");
	assert.equal(mod.fmtCount(undefined), "0");
	assert.equal(mod.fmtSize(512), "512 KB");
	assert.equal(mod.fmtSize(1500), "1.5 MB");
	assert.equal(mod.fmtSize(25_000), "25 MB");
	assert.equal(mod.fmtSize(2_000_000), "2.0 GB");
	assert.equal(mod.fmtDate("not a date"), "");
	assert.ok(mod.fmtDate("2026-12-01T00:00:00Z").length > 0);
	const tr = mod.translator((key, slots) => mod.fill(mod.dictionaries.en[key] ?? key, slots));
	const now = Date.parse("2026-12-18T12:00:00Z");
	const ago = (ms) => new Date(now - ms).toISOString();
	assert.equal(mod.relativeTime(tr, ago(30_000), now), "just now");
	assert.equal(mod.relativeTime(tr, ago(5 * 60_000), now), "5 min ago");
	assert.equal(mod.relativeTime(tr, ago(3 * 3_600_000), now), "3 h ago");
	assert.equal(mod.relativeTime(tr, ago(2 * 86_400_000), now), "2 d ago");
	assert.equal(mod.relativeTime(tr, ago(20 * 86_400_000), now), "2 wk ago");
	assert.equal(mod.relativeTime(tr, ago(70 * 86_400_000), now), "2 mo ago");
	assert.equal(mod.relativeTime(tr, ago(800 * 86_400_000), now), "2 y ago");
	assert.equal(mod.relativeTime(tr, null, now), "");
	assert.equal(mod.initials("octocat"), "OC");
	assert.equal(mod.initials("acme-inc"), "AI");
	assert.equal(mod.initials("  "), "?");
	const collabs = [{ login: "z", role: "read", type: "User" }, { login: "core", role: "admin", type: "Team" }, { login: "b", role: "admin", type: "User" }, { login: "a", role: "write", type: "User" }];
	assert.deepEqual(mod.sortCollaborators(collabs).map((c) => c.login), ["b", "core", "a", "z"]);
});

test("translator prefers the slot's t, then the page language table, then English, then the key", () => {
	const zhMod = materialize({ language: "zh-CN" }).exports;
	const enMod = materialize({ language: "en-US" }).exports;
	const keyOnly = (key) => key;
	assert.equal(zhMod.translator(keyOnly)("toolbar.refresh"), "刷新");
	assert.equal(enMod.translator(keyOnly)("toolbar.refresh"), "Refresh");
	assert.equal(zhMod.translator(undefined)("owners.repositories", { count: "12" }), "12 个仓库");
	assert.equal(zhMod.translator(keyOnly)("nope"), "nope");
	assert.equal(zhMod.translator((key) => (key === "toolbar.refresh" ? "From slot" : key))("toolbar.refresh"), "From slot");
	const err = Object.assign(new Error("Bad credentials"), { code: "AUTH_FAILED" });
	assert.match(zhMod.translator(keyOnly) && zhMod.errorText(zhMod.translator(keyOnly), err), /令牌无效/);
	const limited = Object.assign(new Error("API rate limit exceeded"), { code: "RATE_LIMITED", extra: { resetAt: "2026-12-18T13:00:00Z" } });
	assert.ok(!zhMod.errorText(zhMod.translator(keyOnly), limited).includes("{resetAt}"), "the reset time is interpolated");
	assert.match(zhMod.errorText(zhMod.translator(keyOnly), new Error("boom")), /boom/);
});

/* ------------------------------------------------------------------ */

function envelope(value) {
	return { status: 200, ok: true, json: async () => ({ ok: true, value }) };
}

test("createRequest posts JSON to the route and returns the envelope value", async () => {
	const { exports: mod } = materialize();
	const calls = [];
	const fetchImpl = async (url, init) => {
		calls.push({ url, init });
		return envelope({ configured: true });
	};
	const request = mod.createRequest(fetchImpl, "/dsh-github-explorer");
	assert.deepEqual(await request({ action: "status" }), { configured: true });
	assert.equal(calls[0].url, "/dsh-github-explorer");
	assert.equal(calls[0].init.method, "POST");
	assert.equal(calls[0].init.credentials, "same-origin");
	assert.deepEqual(JSON.parse(calls[0].init.body), { action: "status" });
	assert.throws(() => mod.createRequest(null), TypeError);
});

test("createRequest retries startup-transient answers but treats our own error envelopes as final", async () => {
	const { exports: mod } = materialize();
	const quick = { delays: [1, 1, 1, 1, 1] };
	// The static fallback answers POST with 405 and an HTML body before the Host route exists.
	let calls = 0;
	const retrying = mod.createRequest(async () => {
		calls += 1;
		return calls === 1 ? { status: 405, json: async () => { throw new Error("html"); } } : envelope({ ok: true });
	}, undefined, quick);
	assert.deepEqual(await retrying({ action: "status" }), { ok: true });
	assert.equal(calls, 2);

	// A JSON envelope from our route carries a decision; never retry it.
	let final = 0;
	const notFound = mod.createRequest(async () => {
		final += 1;
		return { status: 404, json: async () => ({ ok: false, error: { code: "NOT_FOUND", message: "Not Found" } }) };
	});
	await assert.rejects(notFound({ action: "repo", fullName: "a/b" }), (error) => error.code === "NOT_FOUND" && error.message === "Not Found");
	assert.equal(final, 1);

	// Network failures are retried too, then surfaced.
	let network = 0;
	const failing = mod.createRequest(async () => {
		network += 1;
		throw new TypeError("fetch failed");
	}, undefined, quick);
	await assert.rejects(failing({ action: "status" }), /fetch failed/);
	assert.equal(network, 6, "one attempt plus the five retry delays");
});

test("createStore tracks status, overview and per-repository details, dedupes in-flight loads, and resets on token changes", async () => {
	const { exports: mod } = materialize();
	const log = [];
	const request = async (body) => {
		log.push(body);
		if (body.action === "status") return { configured: true, token: { masked: "••••abcd", source: "store" }, user: null };
		if (body.action === "overview") return { user: { login: "octocat" }, repos: [repo("octocat/a"), repo("octocat/b")], rate: { remaining: 10, limit: 60 }, fetchedAt: "2026-12-18T00:00:00.000Z" };
		if (body.action === "repo") return { repo: repo(body.fullName, { role: "admin" }), collaborators: [] };
		if (body.action === "setToken") return { status: { configured: true }, user: { login: "octocat" } };
		if (body.action === "unsetToken") return { status: { configured: false } };
		throw new Error("unexpected " + body.action);
	};
	const store = mod.createStore(request);
	const seen = [];
	const unsubscribe = store.source.subscribe(() => seen.push(store.source.getSnapshot().status.loading));
	assert.equal(store.source.getSnapshot().overview.value, null);

	await Promise.all([store.actions.loadStatus(), store.actions.loadStatus()]);
	assert.equal(log.filter((entry) => entry.action === "status").length, 1, "in-flight loads share one request");
	assert.equal(store.source.getSnapshot().status.value.configured, true);

	await Promise.all([store.actions.loadOverview(false), store.actions.loadOverview(true)]);
	assert.equal(log.filter((entry) => entry.action === "overview").length, 1);
	const overview = store.source.getSnapshot().overview;
	assert.equal(overview.value.repos.length, 2);
	assert.equal(overview.loading, false);
	assert.equal(store.source.getSnapshot().status.value.user.login, "octocat", "a successful overview updates the status user");
	assert.equal(store.source.getSnapshot().status.value.rate.remaining, 10);

	await store.actions.loadRepo("octocat/a", false);
	assert.equal(store.source.getSnapshot().details["octocat/a"].value.repo.role, "admin");
	assert.equal(store.source.getSnapshot().details["octocat/b"], undefined);

	await store.actions.saveToken("ghp_new");
	assert.equal(store.source.getSnapshot().overview.value, null, "saving a token drops the list so it reloads for the new identity");
	assert.deepEqual(store.source.getSnapshot().details, {});
	await store.actions.removeToken();
	assert.equal(store.source.getSnapshot().status.value.configured, false);
	assert.ok(seen.length > 0, "subscribers are notified");
	unsubscribe();
	assert.equal(store.source.getSnapshot(), store.source.getSnapshot(), "the snapshot is stable between changes");
});

test("createStore keeps the previous value when a refresh fails and records the error", async () => {
	const { exports: mod } = materialize();
	let fail = false;
	const request = async (body) => {
		if (body.action === "overview") {
			if (fail) throw Object.assign(new Error("API rate limit exceeded"), { code: "RATE_LIMITED" });
			return { repos: [repo("octocat/a")] };
		}
		return { configured: true };
	};
	const store = mod.createStore(request);
	await store.actions.loadOverview(false);
	fail = true;
	await assert.rejects(store.actions.loadOverview(true), (error) => error.code === "RATE_LIMITED");
	const overview = store.source.getSnapshot().overview;
	assert.equal(overview.value.repos.length, 1);
	assert.equal(overview.error.code, "RATE_LIMITED");
	assert.equal(overview.loading, false);
});

/* ------------------------------------------------------------------ */

const POLICY = {
	version: 1,
	enabled: true,
	default: { push: "ask", protectedPush: "deny", forcePush: "deny", pullRequest: "ask", merge: "deny", release: "deny", admin: "deny" },
	repos: { "acme/*": { merge: "ask" }, "acme/platform": { push: "allow" } },
};

test("policy helpers build the next document without mutating the current one and mirror the Host's layering", () => {
	const { exports: mod } = materialize();
	assert.deepEqual([...mod.ACTIONS], ["push", "protectedPush", "forcePush", "pullRequest", "merge", "release", "admin"]);
	assert.deepEqual([...mod.LEVELS], ["allow", "ask", "deny"]);
	assert.equal(mod.normalizeOverrideKey(" Acme/Platform.GIT "), "acme/platform");
	assert.equal(mod.normalizeOverrideKey("acme/*"), "acme/*");
	for (const bad of ["acme", "acme/platform/extra", "", "a b/c", "https://github.com/acme/platform", null]) assert.equal(mod.normalizeOverrideKey(bad), null, String(bad));

	assert.deepEqual(mod.effectiveLevels(POLICY, "acme/platform"), { ...POLICY.default, merge: "ask", push: "allow" }, "own override over owner/* over default");
	assert.deepEqual(mod.effectiveLevels(POLICY, "acme/other"), { ...POLICY.default, merge: "ask" });
	assert.deepEqual(mod.effectiveLevels(POLICY, "omega/tool"), POLICY.default);
	assert.deepEqual(mod.effectiveLevels(POLICY, null), POLICY.default);

	const withPush = mod.withOverride(POLICY, "omega/tool", { push: "deny" });
	assert.deepEqual(withPush.repos["omega/tool"], { push: "deny" });
	assert.equal(POLICY.repos["omega/tool"], undefined, "the input policy is never mutated");
	assert.deepEqual(mod.withOverride(withPush, "omega/tool", { merge: "allow" }).repos["omega/tool"], { push: "deny", merge: "allow" }, "a later level joins the existing override");
	assert.deepEqual(mod.withoutOverride(POLICY, "acme/platform").repos, { "acme/*": { merge: "ask" } });
	assert.equal(mod.withoutOverride(POLICY, "omega/tool"), POLICY, "removing an absent override returns the same document");
	assert.deepEqual(mod.setDefaultLevel(POLICY, "merge", "allow").default, { ...POLICY.default, merge: "allow" });
	assert.equal(POLICY.default.merge, "deny");
});

test("describeOps names each recorded operation and describeOps of an empty log counts zero", () => {
	const { exports: mod } = materialize({ language: "zh-CN" });
	const tr = mod.translator((key, slots) => mod.fill(mod.dictionaries.zh[key] ?? key, slots));
	assert.equal(
		mod.describeOps(tr, [
			{ action: "push", repo: "acme/platform", branch: "feat", decision: "ask" },
			{ action: "merge", repo: null, decision: "deny" },
		]),
		"推送分支 → acme/platform@feat 询问 · 合并 PR → — 拒绝",
	);
	assert.equal(mod.describeOps(tr, []), "0 个操作");
	assert.equal(mod.describeOps(tr, undefined), "0 个操作");
});

test("createStore loads, saves, and clears the policy through the route and keeps the previous document on failure", async () => {
	const { exports: mod } = materialize();
	const log = [];
	let fail = false;
	const request = async (body) => {
		log.push(body);
		if (body.action === "policy") return { policy: POLICY, audit: [{ at: 1, decision: "deny" }], gate: { gate: true } };
		if (body.action === "setPolicy") {
			if (fail) throw Object.assign(new Error("bad"), { code: "INVALID_LEVEL" });
			return { policy: body.value, audit: [{ at: 1, decision: "deny" }], gate: { gate: true } };
		}
		if (body.action === "clearAudit") return { policy: POLICY, audit: [], gate: { gate: true } };
		throw new Error("unexpected " + body.action);
	};
	const store = mod.createStore(request);
	assert.equal(store.source.getSnapshot().policy.value, null);
	await Promise.all([store.actions.loadPolicy(), store.actions.loadPolicy()]);
	assert.equal(log.filter((entry) => entry.action === "policy").length, 1, "in-flight loads share one request");
	assert.equal(store.source.getSnapshot().policy.value.policy.repos["acme/platform"].push, "allow");
	const saved = await store.actions.savePolicy(mod.setDefaultLevel(POLICY, "merge", "allow"));
	assert.equal(saved.policy.default.merge, "allow");
	assert.equal(log.at(-1).value.default.merge, "allow", "the whole document travels to setPolicy");
	assert.equal(store.source.getSnapshot().policy.value.policy.default.merge, "allow");
	fail = true;
	await assert.rejects(store.actions.savePolicy({ ...POLICY, enabled: false }), /bad/);
	assert.equal(store.source.getSnapshot().policy.value.policy.default.merge, "allow", "a rejected save keeps the previous document");
	const cleared = await store.actions.clearAudit();
	assert.deepEqual(cleared.audit, []);
	assert.deepEqual(store.source.getSnapshot().policy.value.audit, []);
	assert.deepEqual(store.source.getSnapshot().overview.value, null, "policy traffic never touches the repository list");
});

test("gate helpers set a repository's gate, infer the default's gate, and never mutate the input", () => {
	const { exports: mod } = materialize();
	const PRESETS = [
		{ id: "open", zh: "放行", en: "Open", description: { zh: "不询问", en: "no prompts" }, levels: { push: "allow", protectedPush: "allow", forcePush: "allow", pullRequest: "allow", merge: "allow", release: "allow", admin: "allow" } },
		{ id: "guarded", zh: "需要允许", en: "Ask first", description: { zh: "先问", en: "asks" }, levels: { ...POLICY.default } },
		{ id: "locked", zh: "禁止", en: "Locked", description: { zh: "全拒", en: "denies" }, levels: { push: "deny", protectedPush: "deny", forcePush: "deny", pullRequest: "deny", merge: "deny", release: "deny", admin: "deny" } },
		{ id: "custom", zh: "自定义", en: "Custom", description: { zh: "逐项", en: "each" }, levels: null },
	];
	assert.equal(mod.repoGate(POLICY, "acme/platform"), "custom", "an override with only levels reads as custom");
	assert.equal(mod.repoGate({ repos: { "a/b": { gate: "open" } } }, "a/b"), "open");
	assert.equal(mod.repoGate(POLICY, "omega/tool"), null, "no override follows the default");
	assert.equal(mod.repoGate(POLICY, "a/*"), null);
	assert.equal(mod.matchingGate(POLICY.default, PRESETS), "guarded");
	assert.equal(mod.matchingGate(PRESETS[0].levels, PRESETS), "open");
	assert.equal(mod.matchingGate({ ...POLICY.default, merge: "allow" }, PRESETS), "custom");
	assert.equal(mod.matchingGate(POLICY.default, []), "custom", "without presets nothing matches");
	const opened = mod.withGate(POLICY, "omega/tool", "open");
	assert.deepEqual(opened.repos["omega/tool"], { gate: "open" }, "a preset replaces whatever the override held");
	assert.equal(POLICY.repos["omega/tool"], undefined);
	assert.deepEqual(mod.withGate(POLICY, "acme/platform", "locked").repos["acme/platform"], { gate: "locked" });
	assert.deepEqual(mod.withGate(opened, "omega/tool", "default").repos["omega/tool"], { gate: "default" }, "following the default keeps the row listed");
	assert.deepEqual(mod.withGate({ repos: { "a/b": { gate: "custom", push: "deny" } } }, "a/b", "default").repos["a/b"], { gate: "default" }, "dormant levels are dropped when the row follows the default");
	assert.deepEqual(mod.removeGate(opened, "omega/tool").repos["omega/tool"], undefined, "Remove deletes the row");
	assert.equal(mod.repoGate({ repos: { "omega/tool": { gate: "default" } } }, "omega/tool"), "default");
	assert.equal(mod.repoGate({ repos: {} }, "omega/tool"), null, "unlisted reads as null so the badge says default");
	const custom = mod.withGate(POLICY, "acme/platform", "custom");
	assert.deepEqual(custom.repos["acme/platform"], { gate: "custom", push: "allow" }, "going custom keeps the levels it already had");
	assert.deepEqual(mod.withGate(POLICY, "omega/tool", "custom").repos["omega/tool"], { gate: "custom" }, "a fresh custom starts empty");
	assert.deepEqual(mod.setDefaultGate(POLICY, PRESETS, "locked").default, PRESETS[2].levels);
	assert.equal(mod.setDefaultGate(POLICY, PRESETS, "custom"), POLICY, "custom leaves the default rule to the matrix");
	assert.equal(POLICY.default.merge, "deny");
});
