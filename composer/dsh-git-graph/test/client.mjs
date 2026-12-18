/**
 * Client-half guard: materialize client.js the way the Host's module loader
 * does, exercise the graph geometry and helpers, the registration, and the
 * never-break-the-app rules of apply() without a DOM.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, "..", "client.js"), "utf8");

class StubComponent {}
const reactStub = Object.freeze({
	Component: StubComponent,
	useCallback: (fn) => fn,
	useEffect: () => {},
	useMemo: (fn) => fn(),
	useRef: (v) => ({ current: v }),
	useState: (v) => [v, () => {}],
	useSyncExternalStore: (_s, get) => get(),
	createElement: () => null,
});

function materialize(language = "zh-CN") {
	let registered = null;
	const window = { __ModuleLoader__: { load: (spec) => { registered = spec; } } };
	const navigator = { language };
	new Function("window", "navigator", source)(window, navigator);
	assert.ok(registered, "bundle did not call window.__ModuleLoader__.load");
	assert.equal(registered.id, "dsh-git-graph");
	return registered.factory((name) => {
		if (name === "react") return reactStub;
		throw new Error("unexpected require: " + name);
	});
}

const c = (hash, parents, extra = {}) => ({ hash, parents, author: "Ada", email: "ada@x", time: 1700000000, commitTime: 1700000000, subject: "s " + hash.slice(0, 3), refs: [], ...extra });

test("client bundle materializes under the Host loader contract and exports its plugin surface", () => {
	const mod = materialize();
	for (const key of ["apply", "fmtRelative", "fmtDateTime", "laneColor", "graphWidth", "graphPaths", "refKind", "refLabel", "matchCommits", "fileScale", "translator", "errorText"]) {
		assert.equal(typeof mod[key], "function", "exports." + key + " missing");
	}
	assert.equal(typeof mod.BUILD, "string");
	assert.equal(mod.ROUTE, "/dsh-git-graph");
	assert.deepEqual([...mod.inject], ["slots", "sessions", "uiConversation", "uiWorkspace"]);
	assert.match(mod.BUILD, /^\d{4}-\d{2}-\d{2}\.\d+$/);
	const host = fs.readFileSync(path.join(here, "..", "index.js"), "utf8");
	assert.equal(host.match(/export const BUILD = "([^"]+)"/)[1], mod.BUILD, "index.js BUILD differs from client.js BUILD");
	assert.deepEqual(mod.CONSTS, { ROW_H: 48, LANE_W: 22, LIMIT_STEP: 300, LIMIT_MAX: 2000, ALL: "__all__" });
});

test("zh and en dictionaries cover the same keys and the tab label follows the locale", () => {
	const zhMod = materialize("zh-CN");
	const enMod = materialize("en-US");
	assert.deepEqual(Object.keys(zhMod.LOCALES.zh).sort(), Object.keys(enMod.LOCALES.en).sort());
	assert.equal(zhMod.translator(null)("view.label"), "Git 树");
	assert.equal(enMod.translator(null)("view.label"), "Git Tree");
	assert.equal(zhMod.translator(null)("status.changes", { total: "3" }), "3 个改动");
	assert.equal(zhMod.errorText({ code: "GIT_TIMEOUT", message: "x" }), zhMod.LOCALES.zh["error.GIT_TIMEOUT"]);
	assert.equal(zhMod.errorText({ code: "WEIRD", message: "boom" }), "读取失败：boom");
});

test("fmtRelative and fmtDateTime", () => {
	const mod = materialize("en-US");
	const now = 1_700_000_000_000;
	assert.equal(mod.fmtRelative(1_699_999_990, now), "just now");
	assert.equal(mod.fmtRelative(1_699_999_000, now), "16 min ago");
	assert.equal(mod.fmtRelative(1_699_960_000, now), "11 h ago");
	assert.equal(mod.fmtRelative(1_699_900_000, now), "1 d ago");
	assert.equal(mod.fmtRelative(1_697_400_000, now), "1 mo ago", "30.1 days is one month");
	assert.equal(mod.fmtRelative(1_660_000_000, now), "1 y ago");
	assert.equal(mod.fmtRelative(Number.NaN, now), "—");
	assert.match(mod.fmtDateTime(1_700_000_000), /2023/);
	assert.equal(mod.fmtDateTime(0), "—");
});

test("graph geometry: straight, folding and fan-out edges stay inside the row and meet the node", () => {
	const mod = materialize();
	assert.equal(mod.graphWidth(1), 50);
	assert.equal(mod.graphWidth(3), 94);
	assert.equal(mod.laneColor(0), "#4d8dff");
	assert.equal(mod.laneColor(12), "#4d8dff", "the palette wraps");
	assert.equal(mod.laneColor(-1), "#e879f9", "negative lanes stay in the palette");
	const x = (lane) => 14 + lane * 22 + 11;
	// Merge row: lane 0 fans out to lane 1 below.
	const merge = mod.graphPaths({ lane: 0, pass: [], inEdges: [], outEdges: [{ from: 0, to: 0 }, { from: 0, to: 1 }] });
	assert.equal(merge.pass.length, 0);
	assert.equal(merge.outEdges[0].d, "M25 24V48");
	assert.equal(merge.outEdges[1].d, `M25 24C25 35 ${x(1)} 37 ${x(1)} 48`, "the fan-out bend is half the lane spacing (11px)");
	// Fold row: lane 1 ends at the node on lane 0, lane 2 passes through.
	const fold = mod.graphPaths({ lane: 0, pass: [1, 2], inEdges: [{ from: 1, to: 0 }], outEdges: [{ from: 0, to: 0 }] });
	assert.equal(fold.pass.length, 1);
	assert.equal(fold.pass[0].d, "M69 0V48");
	assert.equal(fold.inEdges[0].d, "M47 0V13Q47 24 36 24H25", "the fold bends by half the lane spacing (11px) into the node");
	assert.equal(fold.outEdges[0].lane, 0);
	// Every path's numbers lie within the row box for a wide row.
	const wide = mod.graphPaths({ lane: 5, pass: [0, 2, 7, 9], inEdges: [{ from: 2, to: 5 }], outEdges: [{ from: 5, to: 5 }, { from: 5, to: 8 }] });
	const width = mod.graphWidth(10);
	for (const p of [...wide.pass, ...wide.inEdges, ...wide.outEdges]) {
		for (const num of p.d.match(/-?\d+(\.\d+)?/g).map(Number)) assert.ok(num >= 0 && num <= Math.max(width, 48), p.d);
	}
});

test("refKind, refLabel, matchCommits and fileScale", () => {
	const mod = materialize();
	assert.equal(mod.refKind("HEAD -> main"), "head");
	assert.equal(mod.refKind("tag: v1.0"), "tag");
	assert.equal(mod.refKind("origin/main"), "remote");
	assert.equal(mod.refKind("feature/x"), "remote", "a slash marks a remote for chip colouring");
	assert.equal(mod.refKind("dev"), "branch");
	assert.equal(mod.refLabel("HEAD -> main"), "main");
	assert.equal(mod.refLabel("tag: v1.0"), "v1.0");
	const commits = [c("a1b2c3d".padEnd(40, "0"), [], { subject: "Add tree view", author: "Ada" }), c("f00d".padEnd(40, "0"), [], { subject: "fix: lanes", author: "Bob" })];
	assert.equal(mod.matchCommits(commits, ""), null);
	assert.deepEqual([...mod.matchCommits(commits, "tree")], [commits[0].hash]);
	assert.deepEqual([...mod.matchCommits(commits, "bob")], [commits[1].hash]);
	assert.deepEqual([...mod.matchCommits(commits, "a1b2c3d")], [commits[0].hash], "a hash prefix matches");
	assert.equal(mod.matchCommits(commits, "zzz").size, 0);
	assert.equal(mod.fileScale([{ added: 10, deleted: 5 }, { added: 0, deleted: 0 }]), 15);
	assert.equal(mod.fileScale([]), 1, "an empty commit still divides by something");
	assert.equal(mod.fileScale([{ added: null, deleted: null }]), 1, "binary files never set the scale");
});

test("fillDraft writes the prompt through the Session input face, and degrades when it is missing", () => {
	const mod = materialize();
	const calls = [];
	const actx = { get: (name) => (name === "conversation" ? { input: { for: (scope) => { calls.push(["for", scope]); return { setDraft: (text) => calls.push(["setDraft", text]), focus: () => calls.push(["focus"]) }; } } } : undefined) };
	const ctx = { sessions: { scope: (id) => { calls.push(["scope", id]); return actx; } } };
	assert.deepEqual(mod.fillDraft(ctx, "s1", "hello"), { ok: true });
	assert.deepEqual(calls, [["scope", "s1"], ["for", actx], ["setDraft", "hello"], ["focus"]]);
	// No session scope service: fall back to the root conversation service.
	const viaRoot = [];
	assert.deepEqual(mod.fillDraft({ uiConversation: { input: { for: () => ({ setDraft: (t) => viaRoot.push(t) }) } } }, "s1", "x"), { ok: true });
	assert.deepEqual(viaRoot, ["x"]);
	// Nothing to write to → the caller copies to the clipboard instead.
	assert.deepEqual(mod.fillDraft({}, "s1", "x"), { ok: false, clipboard: false });
	assert.deepEqual(mod.fillDraft({ sessions: { scope() { throw new Error("no scope"); } } }, "s1", "x"), { ok: false, clipboard: false });
	// The new-session path goes through the Workspace navigation service, the
	// same call the shipped New Session button makes, with the prompt appended.
	const started = [];
	assert.deepEqual(mod.startSessionWithDraft({ uiWorkspace: { startSession: (...args) => started.push(args) } }, "do it"), { ok: true });
	assert.deepEqual(started, [[undefined, { prompt: "do it", whenDraftExists: "append" }]]);
	assert.deepEqual(mod.startSessionWithDraft({}, "do it"), { ok: false }, "no workspace service → the caller copies to the clipboard");
	assert.deepEqual(mod.startSessionWithDraft({ uiWorkspace: { startSession() { throw new Error("refused"); } } }, "do it"), { ok: false });
	for (const key of ["prompt.init", "prompt.firstCommit", "cta.init", "cta.here", "cta.new", "cta.hint", "cta.filledHere", "cta.filledNew", "cta.clipboard"]) {
		assert.equal(typeof mod.LOCALES.zh[key], "string", key);
		assert.equal(typeof mod.LOCALES.en[key], "string", key);
	}
});

test("apply registers one conversation.view tab at order 30 and never throws", () => {
	const mod = materialize();
	const warnings = [];
	const originalWarn = console.warn;
	console.warn = (...args) => warnings.push(args.join(" "));
	globalThis.__DSH_GIT_GRAPH_APPLIED__ = false;
	try {
		mod.apply({});
		mod.apply({ slots: null });
		mod.apply({ slots: { inject() {} } });
		assert.equal(globalThis.__DSH_GIT_GRAPH_APPLIED__, false);
		assert.ok(warnings.some((w) => w.includes("slot service unavailable")));
		mod.apply({ effect: (fn) => fn(), slots: { inject() { throw new Error("slot changed"); }, register() { throw new Error("no"); } } });
		assert.ok(warnings.some((w) => w.includes("view registration failed")));
		assert.equal(globalThis.__DSH_GIT_GRAPH_APPLIED__, false);
		const registrations = [];
		const disposers = [];
		const ctx = {
			effect: (fn) => { const d = fn(); if (typeof d === "function") disposers.push(d); return d; },
			slots: {
				inject: (name, gen) => { assert.equal(name, "conversation.view"); for (const r of gen()) registrations.push(r); },
				register: (opts, Component) => ({ opts, Component }),
			},
		};
		mod.apply(ctx);
		assert.equal(registrations.length, 1);
		assert.equal(registrations[0].opts.id, "git-graph");
		assert.equal(registrations[0].opts.order, 30);
		assert.equal(typeof registrations[0].opts.inject, "function", "the entry binds the composer face per Session");
		assert.equal(typeof registrations[0].opts.inject("s9").fillDraft, "function");
		assert.equal(typeof registrations[0].opts.inject("s9").startSession, "function");
		assert.equal(registrations[0].opts.label(), "Git 树");
		assert.equal(registrations[0].Component, mod.GitGraphView);
		mod.apply(ctx);
		assert.equal(registrations.length, 1, "double apply registers nothing twice");
		for (const dispose of disposers) dispose();
		assert.equal(globalThis.__DSH_GIT_GRAPH_APPLIED__, false);
	} finally {
		console.warn = originalWarn;
		globalThis.__DSH_GIT_GRAPH_APPLIED__ = false;
	}
});
