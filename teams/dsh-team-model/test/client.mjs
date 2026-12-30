/**
 * dsh-team-model — Client-half tests.
 *
 * 1. Materialize client.js exactly the way the Host's module loader does —
 *    `factory(require)` with NO `module` / `exports` in scope — and check the
 *    plugin surface it exports.
 * 2. Exercise the pure helpers (route keys, stored-route decoding, catalog
 *    joining, root-menu summary) that decide what the user sees.
 * 3. Drive `apply` against a stub Cordis context: the two slot registrations
 *    exist only while the Host serves the settings namespace, and a selection
 *    writes exactly one `defaultModel` operation through `configForms`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, "..", "client.js"), "utf8");

/** Stub React: the factory only reads createElement at module scope; components are not rendered here. */
const reactStub = Object.freeze({
	createElement: () => null,
	useCallback: (fn) => fn,
	useId: () => "id",
	useSyncExternalStore: (_subscribe, get) => get(),
});

function materialize(react = reactStub) {
	let registered = null;
	const window = { __ModuleLoader__: { load: (spec) => { registered = spec; } } };
	// `new Function` gives the factory a scope without `module`/`exports`,
	// matching `registered.factory(makeRequire(...))` in dsh-client-modules.
	new Function("window", source)(window);
	assert.ok(registered, "bundle did not call window.__ModuleLoader__.load");
	const exports = registered.factory((name) => {
		if (name === "react") return react;
		throw new Error("unexpected require: " + name);
	});
	return { registered, exports };
}

const GROUPS = [
	{ id: "deepseek-account", name: "DeepSeek 账号", models: [{ id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro" }, { id: "deepseek-v4-flash", name: "DeepSeek-V4-Flash" }] },
	{ id: "zai-coding-cn", name: "Z.ai Coding", models: [{ id: "glm-5.4", name: "GLM-5.4" }] },
	{ id: "empty-provider", name: "Empty", models: [] },
];

test("client bundle materializes under the Host loader contract and exports its plugin surface", () => {
	const { registered, exports: mod } = materialize();
	assert.equal(registered.id, "dsh-team-model");
	assert.equal(typeof mod.apply, "function");
	// Associated service keys are written with `:` (DSH 0.4.0-alpha.1 guide cordis-associate-colon).
	assert.deepEqual([...mod.inject], ["slots", "locale", "remote", "remote:models", "configForms"]);
	assert.equal(typeof mod.TeamModelSettingsPage, "function");
	for (const key of ["routeKey", "decodeDefaultModel", "catalogCandidates", "summaryOf", "createStore", "createRuntime"]) {
		assert.equal(typeof mod[key], "function", "exports." + key + " missing");
	}
	assert.equal(mod.NS, "team-model");
	assert.equal(mod.SETTINGS_NS, "subagent-model-selection-settings");
	assert.equal(mod.FIELD, "defaultModel");
	assert.match(mod.BUILD, /^\d{4}-\d{2}-\d{2}\.\d+$/);
	// Keep the Host and Client build stamps in lockstep (diagnostics compare them).
	const host = fs.readFileSync(path.join(here, "..", "index.js"), "utf8");
	assert.equal(host.match(/export const BUILD = '([^']+)'/)[1], mod.BUILD, "index.js BUILD differs from client.js BUILD");
	// The browser half must not pull any Harness Client package in as a module.
	assert.equal(/require\("(?!react"\))/.test(source), false, "client.js requires something other than react");
});

test("decodeDefaultModel accepts exactly two non-empty strings and reads everything else as follow-the-lead", () => {
	const { exports: mod } = materialize();
	assert.deepEqual(mod.decodeDefaultModel({ provider: "p", model: "m" }), { provider: "p", model: "m" });
	for (const bad of [undefined, null, "x", [], {}, { provider: "p" }, { model: "m" }, { provider: "", model: "m" }, { provider: "p", model: 3 }]) {
		assert.equal(mod.decodeDefaultModel(bad), undefined, "should reject " + JSON.stringify(bad));
	}
});

test("routeKey is an opaque identity and never collides across providers", () => {
	const { exports: mod } = materialize();
	const a = mod.routeKey({ provider: "p1", model: "m" });
	const b = mod.routeKey({ provider: "p2", model: "m" });
	assert.notEqual(a, b);
	assert.equal(a, mod.routeKey({ provider: "p1", model: "m" }));
	assert.notEqual(a, mod.FOLLOW_KEY);
});

test("catalogCandidates keeps provider groups in order, drops empty groups, and retains a stored-but-unadvertised route only once the catalog is ready", () => {
	const { exports: mod } = materialize();
	const none = mod.catalogCandidates(GROUPS, undefined, true);
	assert.deepEqual(none.groups.map((g) => g.id), ["deepseek-account", "zai-coding-cn"], "empty provider group is dropped");
	assert.equal(none.unavailable.length, 0);
	const first = none.groups[0].models[0];
	assert.deepEqual(
		{ key: first.key, provider: first.provider, providerName: first.providerName, id: first.id, name: first.name, available: first.available },
		{ key: mod.routeKey({ provider: "deepseek-account", model: "deepseek-v4-pro" }), provider: "deepseek-account", providerName: "DeepSeek 账号", id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", available: true },
	);

	const stored = mod.catalogCandidates(GROUPS, { provider: "gone", model: "old-model" }, true);
	assert.equal(stored.groups.length, 2);
	assert.equal(stored.unavailable.length, 1);
	assert.equal(stored.unavailable[0].key, mod.routeKey({ provider: "gone", model: "old-model" }));
	assert.equal(stored.unavailable[0].available, false);
	assert.equal(stored.unavailable[0].name, "old-model");

	// Before the catalog has loaded, a stored route is not flagged as unavailable (no flash of "unavailable").
	const notReady = mod.catalogCandidates([], { provider: "gone", model: "old-model" }, false);
	assert.deepEqual(notReady.unavailable, []);

	// A stored route the catalog still advertises is NOT duplicated as unavailable.
	const live = mod.catalogCandidates(GROUPS, { provider: "zai-coding-cn", model: "glm-5.4" }, true);
	assert.equal(live.unavailable.length, 0);

	// Garbage on the wire never throws.
	assert.deepEqual(mod.catalogCandidates(null, undefined, true).groups, []);
	assert.deepEqual(mod.catalogCandidates([{ id: "x", name: "X" }], undefined, true).groups, []);
});

test("summaryOf names the catalog model, falls back to provider/model (flagged only once ready), and null for follow-the-lead", () => {
	const { exports: mod } = materialize();
	assert.deepEqual(mod.summaryOf(undefined, GROUPS, true), { key: mod.FOLLOW_KEY, label: null, available: true, providerName: undefined });
	assert.deepEqual(mod.summaryOf({ provider: "deepseek-account", model: "deepseek-v4-pro" }, GROUPS, true), { key: mod.routeKey({ provider: "deepseek-account", model: "deepseek-v4-pro" }), label: "DeepSeek-V4-Pro", available: true, providerName: "DeepSeek 账号" });
	const gone = { provider: "gone", model: "old" };
	assert.deepEqual(mod.summaryOf(gone, GROUPS, true), { key: mod.routeKey(gone), label: "gone/old", available: false, providerName: undefined });
	assert.deepEqual(mod.summaryOf(gone, GROUPS, false), { key: mod.routeKey(gone), label: "gone/old", available: true, providerName: undefined }, "not flagged while the catalog is not ready");
	assert.equal(mod.routeLabel({ provider: "zai-coding-cn", model: "glm-5.4" }, GROUPS), "GLM-5.4");
	assert.equal(mod.routeLabel(gone, GROUPS), "gone/old");
});

test("presetTypes returns the four built-in types with localized labels, keywords and the preset each starts with", async () => {
	const { exports: mod } = materialize();
	const presets = mod.presetTypes((key) => key.toUpperCase());
	assert.deepEqual(presets.map((preset) => preset.id), ["explore", "build", "review", "edit"]);
	assert.deepEqual(presets.map((preset) => preset.label), ["PRESET.EXPLORE", "PRESET.BUILD", "PRESET.REVIEW", "PRESET.EDIT"]);
	assert.deepEqual(presets.map((preset) => preset.preset), ["ptc", "developer", "ptc", "file-edit"]);
	assert.ok(presets.every((preset) => preset.keywords.length >= 10), "each preset carries keywords");
	assert.ok(presets[0].keywords.includes("调研") && presets[0].keywords.includes("explore"));
	assert.ok(presets[3].keywords.includes("编辑") && presets[3].keywords.includes("edit"));
	// build and edit share no keyword, so the match order never decides between them.
	const build = new Set(presets[1].keywords);
	assert.deepEqual(presets[3].keywords.filter((keyword) => build.has(keyword)), []);
	assert.deepEqual(mod.TYPE_PRESETS.map((preset) => preset.id), ["explore", "build", "review", "edit"]);
	// The Host upgrades legacy documents from the same table; keep both in lockstep.
	const host = await import(pathToFileURL(path.join(import.meta.dirname, "..", "index.js")).href);
	assert.deepEqual(Object.fromEntries(mod.TYPE_PRESETS.map((preset) => [preset.id, preset.preset])), { ...host.TYPE_PRESET_DEFAULTS });
});

test("resolveRule, configuredLeads, parseList mirror the Host's rule semantics for the editor", () => {
	const { exports: mod } = materialize();
	const rules = [
		{ lead: { provider: "p", model: "a" }, type: "explore", model: { provider: "p", model: "x" } },
		{ lead: { provider: "p", model: "a" }, type: "explore", model: { provider: "p", model: "y" } },
		{ lead: { provider: "p", model: "b" }, type: "build", model: { provider: "p", model: "z" } },
	];
	assert.deepEqual(mod.resolveRule(rules, { provider: "p", model: "a" }, "explore"), { provider: "p", model: "y" }, "last rule wins");
	const pairs = [{ lead: { provider: "p", model: "a" }, model: { provider: "p", model: "d1" } }, { lead: { provider: "p", model: "a" }, model: { provider: "p", model: "d2" } }];
	assert.deepEqual(mod.resolvePair(pairs, { provider: "p", model: "a" }), { provider: "p", model: "d2" }, "last pair wins");
	assert.equal(mod.resolvePair(pairs, { provider: "p", model: "zzz" }), undefined);
	assert.deepEqual(mod.configuredLeads(rules, pairs), [{ provider: "p", model: "a" }, { provider: "p", model: "b" }], "pairs contribute leads without rules");
	assert.equal(mod.resolveRule(rules, { provider: "p", model: "b" }, "explore"), undefined);
	assert.deepEqual(mod.configuredLeads(rules), [{ provider: "p", model: "a" }, { provider: "p", model: "b" }]);
	assert.deepEqual(mod.parseList("a, b，c、a\nd"), ["a", "b", "c", "d"]);
	assert.deepEqual(mod.parseList(undefined), []);
});

/** Stub Cordis context covering everything apply touches. */
function stubContext({ writable = true, value = {} } = {}) {
	const effects = [];
	const localeRegistrations = [];
	const remoteHandlers = new Map();
	const localHandlers = new Map();
	const injects = [];
	const registrations = [];
	const writes = [];
	let served = true;
	let registerHook = null;
	const listeners = new Set();
	let formSnapshot = { status: "ready", value: value, base: undefined, user: undefined, revision: 3, writable: writable };
	const limitListeners = new Set();
	const limitWrites = [];
	let limitSnapshot = { status: "ready", value: { maxDepth: 1, maxActiveSubagents: 5 }, base: undefined, user: undefined, revision: 7, writable: true };
	const compactionListeners = new Set();
	const compactionWrites = [];
	let compactionSnapshot = { status: "ready", value: { thresholdRatio: 0.8, modelPolicies: [] }, base: undefined, user: undefined, revision: 2, writable: true };
	const compactionForm = {
		getSnapshot: () => compactionSnapshot,
		subscribe: (listener) => { compactionListeners.add(listener); return () => compactionListeners.delete(listener); },
		mutate: async (ops, expectedRevision) => {
			compactionWrites.push({ ops: JSON.parse(JSON.stringify(ops)), expectedRevision });
			let value = { ...compactionSnapshot.value };
			for (const op of ops) if (op.op === "set" && op.path.length === 1) value = { ...value, [op.path[0]]: op.value };
			compactionSnapshot = { ...compactionSnapshot, value, revision: compactionSnapshot.revision + 1 };
			for (const l of compactionListeners) l();
			return true;
		},
	};
	const limitsForm = {
		getSnapshot: () => limitSnapshot,
		subscribe: (listener) => { limitListeners.add(listener); return () => limitListeners.delete(listener); },
		set: async (field, v) => { limitWrites.push({ field, value: v }); limitSnapshot = { ...limitSnapshot, value: { ...limitSnapshot.value, [field]: v }, revision: limitSnapshot.revision + 1 }; for (const l of limitListeners) l(); return true; },
	};
	const form = {
		getSnapshot: () => formSnapshot,
		subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
		set: async (field, v) => { writes.push({ op: "set", field, value: v }); formSnapshot = { ...formSnapshot, value: { ...formSnapshot.value, [field]: v }, revision: formSnapshot.revision + 1 }; for (const l of listeners) l(); return true; },
		unset: async (field) => { writes.push({ op: "unset", field }); const next = { ...formSnapshot.value }; delete next[field]; formSnapshot = { ...formSnapshot, value: next, revision: formSnapshot.revision + 1 }; for (const l of listeners) l(); return true; },
	};
	const ctx = {
		effect: (fn) => { const dispose = fn(); effects.push(dispose); return dispose; },
		inject: (names, callback) => {
			injects.push([...names]);
			// The preset roster namespace: served in this stub, like the real Desktop composition.
			const scope = {
				effect: (fn) => { const dispose = fn(); effects.push(dispose); return dispose; },
				remote: { $on: (name, listener) => { remoteHandlers.set("scope:" + name, listener); return () => remoteHandlers.delete("scope:" + name); }, agentPresets: { list: async () => ({ ok: true, value: { presets: [{ id: "ptc", name: "PTC", isDefault: false }, { id: "developer", name: "开发者模式", isDefault: false }] } }) } },
			};
			callback(scope);
			return () => {};
		},
		on: (name, listener) => { localHandlers.set(name, listener); return () => localHandlers.delete(name); },
		locale: { register: (ns, dicts) => { localeRegistrations.push({ ns, dicts }); return () => {}; }, bind: () => (key) => key },
		remote: {
			$on: (name, listener) => { remoteHandlers.set(name, listener); return () => remoteHandlers.delete(name); },
			models: { catalog: async () => ({ ok: true, value: { default: { provider: "deepseek-account", model: "deepseek-v4-pro" }, routableProviders: ["deepseek-account", "zai-coding-cn"], groups: GROUPS, failures: [] } }) },
		},
		configForms: {
			get: (ns) => {
				if (ns === "subagent") return limitsForm;
				if (ns === "compaction-basic") return compactionForm;
				assert.equal(ns, "subagent-model-selection-settings");
				return form;
			},
			whileServed: (namespaces, register) => {
				assert.deepEqual([...namespaces], ["subagent-model-selection-settings"]);
				registerHook = register;
				if (served) registerHook(new Set(["subagent-model-selection-settings"]));
				return () => { served = false; registerHook = null; };
			},
		},
		slots: {
			// `inject` runs the registration callback and owns whatever it registered.
			inject: (name, factory) => factory(),
			register: (options, Component) => {
				const entry = { slot: options.name, options, Component };
				registrations.push(entry);
				return () => { const index = registrations.indexOf(entry); if (index >= 0) registrations.splice(index, 1); };
			},
		},
	};
	return { ctx, effects, localeRegistrations, remoteHandlers, localHandlers, injects, registrations, writes, form, limitsForm, limitWrites, compactionForm, compactionWrites, setServed: (v) => { served = v; } };
}

test("apply registers dictionaries, invalidations and only the Settings section — nothing is added to the composer model menu", async () => {
	const { exports: mod } = materialize();
	const stub = stubContext();
	const previous = globalThis.__DSH_TEAM_MODEL_APPLIED__;
	const fetches = [];
	const previousFetch = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		fetches.push({ url, body: JSON.parse(init.body) });
		return { status: 200, json: async () => ({ ok: true, value: { types: [{ id: "explore", label: "探索", keywords: [], preset: "" }], rules: [], revision: 4, source: "state", recent: [], limits: [] } }) };
	};
	try {
		mod.apply(stub.ctx);
		assert.equal(globalThis.__DSH_TEAM_MODEL_APPLIED__, true, "apply guard set");
		assert.deepEqual(stub.localeRegistrations.map((r) => r.ns), ["team-model"]);
		assert.deepEqual(Object.keys(stub.localeRegistrations[0].dicts).sort(), ["en", "zh"]);
		assert.deepEqual([...stub.remoteHandlers.keys()].sort(), ["llm/adapters-updated", "llm/models-updated", "scope:plugin-manager/changed", "settings/document-updated"], "the preset roster reloads when the profile's plugins change");
		assert.deepEqual(stub.injects, [["remote:agentPresets"]], "the optional preset roster is requested through its associated service key, spelled with a colon");
		assert.ok(stub.localHandlers.has("connection/reset"));
		const bySlot = Object.fromEntries(stub.registrations.map((r) => [r.slot, r]));
		assert.deepEqual(Object.keys(bySlot), ["settings.section"], "the team follows Settings; no model-menu row or pane is registered");
		const section = bySlot["settings.section"];
		assert.equal(section.options.id, "team-model");
		assert.equal(section.options.order, 30, "after account/general/models/agent presets");
		assert.equal(typeof section.options.label, "function");
		assert.equal(section.options.locale, "team-model");
		assert.equal(section.Component, mod.TeamModelSettingsPage);

		// A second apply on the same page is a no-op (same cell id would throw).
		mod.apply(stub.ctx);
		assert.equal(stub.registrations.length, 1, "no duplicate registration");

		// The section's injected face carries the store hook and the page's actions.
		const face = section.options.inject();
		assert.equal(typeof face.hooks.teamModel.getSnapshot, "function");
		assert.equal(typeof face.hooks.teamModel.subscribe, "function");
		for (const name of ["select", "saveConfig", "setGlobalLimit", "setCompactionGlobal", "setCompactionForLead"]) {
			assert.equal(typeof face[name], "function", name + " missing from the settings face");
		}
		assert.equal(typeof face.loadConfig, "function");
		assert.equal(typeof face.loadPresets, "function");

		// Catalog and routing document load at apply time and land in the store.
		await new Promise((resolve) => setTimeout(resolve, 0));
		const state = face.hooks.teamModel.getSnapshot();
		assert.equal(state.catalog.status, "ready");
		assert.equal(state.catalog.groups.length, 3, "catalog groups are stored verbatim (empty group filtered at render time)");
		assert.equal(state.form.status, "ready");
		assert.deepEqual(state.limits, { status: "ready", value: { maxDepth: 1, maxActiveSubagents: 5 }, writable: true, pending: false }, "the shipped subagent cap is mirrored in the store");
		assert.deepEqual(state.presets, { status: "ready", list: [{ id: "ptc", name: "PTC" }, { id: "developer", name: "开发者模式" }] }, "the Agent preset roster feeds the type editor's preset selects");
		assert.equal(state.config.status, "ready");
		assert.equal(state.config.revision, 4);
		assert.deepEqual(state.config.types.map((type) => type.id), ["explore"]);
		assert.deepEqual(fetches.map((call) => [call.url, call.body.action]), [["/dsh-team-model", "read"]]);
	} finally {
		globalThis.fetch = previousFetch;
		for (const dispose of stub.effects.reverse()) dispose();
		globalThis.__DSH_TEAM_MODEL_APPLIED__ = previous;
	}
});

test("a route no Host row owns yet (404/405 without an envelope) is asked again before the page gives up; a bare status becomes an actionable message", async () => {
	const { exports: mod } = materialize();
	const previous = globalThis.__DSH_TEAM_MODEL_APPLIED__;
	const previousFetch = globalThis.fetch;
	const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
	/** Apply onto a fresh stub and wait until the routing document settles. */
	const settleConfig = async () => {
		const stub = stubContext();
		mod.apply(stub.ctx);
		const face = stub.registrations[0].options.inject();
		// The full wait chain is 250 + 500 + 1000 + 2000 ms.
		const deadline = Date.now() + 6000;
		while (face.hooks.teamModel.getSnapshot().config.status !== "ready" && face.hooks.teamModel.getSnapshot().config.status !== "error" && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		return { stub, state: face.hooks.teamModel.getSnapshot() };
	};
	try {
		// Cold start before the fix: the static fallback answered 405 with an empty
		// body while no route owned the path. The page now waits for the route.
		let calls = 0;
		globalThis.fetch = async () => {
			calls += 1;
			return calls <= 2
				? { status: 405, json: async () => { throw new SyntaxError("Unexpected end of JSON input"); } }
				: { status: 200, json: async () => ({ ok: true, value: { types: [], rules: [], revision: 1, source: "state", recent: [] } }) };
		};
		const recovered = await settleConfig();
		assert.equal(calls, 3, "two unclaimed answers, then the document");
		assert.equal(recovered.state.config.status, "ready", recovered.state.config.error);
		assert.equal(recovered.state.config.revision, 1);
		for (const dispose of recovered.stub.effects.reverse()) dispose();

		// A session the Host no longer admits is named, not shown as "HTTP 401".
		globalThis.fetch = async () => ({ status: 401, json: async () => { throw new SyntaxError("Unexpected end of JSON input"); } });
		globalThis.__DSH_TEAM_MODEL_APPLIED__ = false;
		const signedOut = await settleConfig();
		assert.equal(signedOut.state.config.status, "error");
		assert.equal(signedOut.state.config.error, "page.errorUnauthorized (HTTP 401)");
		for (const dispose of signedOut.stub.effects.reverse()) dispose();

		// A route that never appears still ends on an error with the status in it.
		globalThis.fetch = async () => ({ status: 404, json: async () => { throw new SyntaxError("Unexpected end of JSON input"); } });
		globalThis.__DSH_TEAM_MODEL_APPLIED__ = false;
		const missing = await settleConfig();
		assert.equal(missing.state.config.status, "error");
		assert.equal(missing.state.config.error, "page.errorUnreachable (HTTP 404)");
		for (const dispose of missing.stub.effects.reverse()) dispose();

		// The Host's own messages are passed through untouched.
		globalThis.fetch = async () => ({ status: 500, json: async () => ({ ok: false, error: { code: "INTERNAL", message: "disk is read-only" } }) });
		globalThis.__DSH_TEAM_MODEL_APPLIED__ = false;
		const failing = await settleConfig();
		assert.equal(failing.state.config.error, "disk is read-only");
		for (const dispose of failing.stub.effects.reverse()) dispose();
		await tick();
	} finally {
		globalThis.fetch = previousFetch;
		globalThis.__DSH_TEAM_MODEL_APPLIED__ = previous;
	}
});

test("the routing document projects the Host's verdict on the official subagent routing: a named state, otherwise unknown", async () => {
	const { exports: mod } = materialize();
	const previous = globalThis.__DSH_TEAM_MODEL_APPLIED__;
	const previousFetch = globalThis.fetch;
	const settle = async () => {
		const stub = stubContext();
		mod.apply(stub.ctx);
		const face = stub.registrations[0].options.inject();
		const deadline = Date.now() + 6000;
		while (face.hooks.teamModel.getSnapshot().config.status !== "ready" && face.hooks.teamModel.getSnapshot().config.status !== "error" && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		return { stub, config: face.hooks.teamModel.getSnapshot().config };
	};
	try {
		globalThis.fetch = async () => ({ status: 200, json: async () => ({ ok: true, value: { types: [], rules: [], revision: 1, source: "state", recent: [], officialRouting: { state: "bypassed", rows: 2, active: 0 } } }) });
		let settled = await settle();
		assert.equal(settled.config.status, "ready", settled.config.error);
		assert.equal(settled.config.officialRouting, "bypassed", "the Host's verdict reaches the page");
		for (const dispose of settled.stub.effects.reverse()) dispose();
		globalThis.fetch = async () => ({ status: 200, json: async () => ({ ok: true, value: { types: [], rules: [], revision: 1, source: "state", recent: [], officialRouting: { state: "nonsense" } } }) });
		globalThis.__DSH_TEAM_MODEL_APPLIED__ = false;
		settled = await settle();
		assert.equal(settled.config.officialRouting, "unknown", "an unheard-of verdict is not shown as a claim");
		for (const dispose of settled.stub.effects.reverse()) dispose();
	} finally {
		globalThis.fetch = previousFetch;
		globalThis.__DSH_TEAM_MODEL_APPLIED__ = previous;
	}
});

test("a selection writes exactly one defaultModel operation, clears to follow-the-lead on unset, and no-ops on the current value", async () => {
	const { exports: mod } = materialize();
	const stub = stubContext();
	const previous = globalThis.__DSH_TEAM_MODEL_APPLIED__;
	mod.apply(stub.ctx);
	try {
		const section = stub.registrations.find((r) => r.slot === "settings.section");
		const face = section.options.inject();
		const store = face.hooks.teamModel;
		const state = () => store.getSnapshot();

		assert.deepEqual(await face.select({ provider: "zai-coding-cn", model: "glm-5.4" }), null);
		assert.deepEqual(stub.writes, [{ op: "set", field: "defaultModel", value: { provider: "zai-coding-cn", model: "glm-5.4" } }]);
		assert.equal(state().pendingKey, null, "pending cleared after the write settles");
		assert.equal(state().form.value.defaultModel.model, "glm-5.4", "form snapshot published into the store");

		// Selecting the value that is already saved must not touch the Host.
		assert.deepEqual(await face.select({ provider: "zai-coding-cn", model: "glm-5.4" }), null);
		assert.equal(stub.writes.length, 1);

		// Follow-the-lead clears the field.
		assert.deepEqual(await face.select(undefined), null);
		assert.deepEqual(stub.writes[1], { op: "unset", field: "defaultModel" });
		assert.equal(state().form.value.defaultModel, undefined);
		assert.equal(state().pendingKey, null);
	} finally {
		for (const dispose of stub.effects.reverse()) dispose();
		globalThis.__DSH_TEAM_MODEL_APPLIED__ = previous;
	}
});

test("a refused or unavailable write reports a failure code and never leaves the row pending", async () => {
	const { exports: mod } = materialize();
	const previous = globalThis.__DSH_TEAM_MODEL_APPLIED__;

	// A read-only settings document is never written.
	const readOnly = stubContext({ writable: false });
	mod.apply(readOnly.ctx);
	try {
		const face = readOnly.registrations.find((r) => r.slot === "settings.section").options.inject();
		assert.equal(await face.select({ provider: "zai-coding-cn", model: "glm-5.4" }), "unavailable");
		assert.equal(readOnly.writes.length, 0, "a read-only document is never written");
	} finally {
		for (const dispose of readOnly.effects.reverse()) dispose();
		globalThis.__DSH_TEAM_MODEL_APPLIED__ = previous;
	}

	// A Host refusal (set → false) surfaces as "refused" and clears pending state.
	const refused = stubContext();
	refused.form.set = async () => false;
	mod.apply(refused.ctx);
	try {
		const face = refused.registrations.find((r) => r.slot === "settings.section").options.inject();
		const store = face.hooks.teamModel;
		assert.equal(await face.select({ provider: "zai-coding-cn", model: "glm-5.4" }), "refused");
		assert.equal(store.getSnapshot().pendingKey, null);
	} finally {
		for (const dispose of refused.effects.reverse()) dispose();
		globalThis.__DSH_TEAM_MODEL_APPLIED__ = previous;
	}

	// A transport rejection (promise rejects) surfaces its message and clears pending state.
	const broken = stubContext();
	broken.form.set = async () => { throw new Error("wire down"); };
	mod.apply(broken.ctx);
	try {
		const face = broken.registrations.find((r) => r.slot === "settings.section").options.inject();
		assert.equal(await face.select({ provider: "zai-coding-cn", model: "glm-5.4" }), "wire down");
	} finally {
		for (const dispose of broken.effects.reverse()) dispose();
		globalThis.__DSH_TEAM_MODEL_APPLIED__ = previous;
	}
});

test("createRuntime keeps the last good catalog on a failed refresh and resets on reconnect", async () => {
	const { exports: mod } = materialize();
	let ok = true;
	const listeners = new Set();
	const formSnapshot = { status: "ready", value: {}, revision: 1, writable: true };
	const form = { getSnapshot: () => formSnapshot, subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); }, set: async () => true, unset: async () => true };
	const ctx = { remote: { models: { catalog: async () => (ok ? { ok: true, value: { groups: GROUPS, failures: [] } } : { ok: false, error: { message: "boom" } }) } } };
	const runtime = mod.createRuntime(ctx, form);
	assert.equal(runtime.store.getSnapshot().catalog.status, "idle");
	await runtime.loadCatalog();
	assert.equal(runtime.store.getSnapshot().catalog.status, "ready");
	assert.equal(runtime.store.getSnapshot().catalog.groups, GROUPS);
	ok = false;
	await runtime.refreshCatalog();
	const failed = runtime.store.getSnapshot().catalog;
	assert.equal(failed.status, "error");
	assert.equal(failed.groups, GROUPS, "a failed refresh keeps the last good list");
	const reloaded = runtime.resetConnection();
	assert.deepEqual(runtime.store.getSnapshot().catalog.groups, [], "reconnect drops Host-specific candidates first");
	await reloaded;
	assert.equal(runtime.store.getSnapshot().catalog.status, "error", "still failing after reconnect");
	assert.deepEqual(runtime.store.getSnapshot().catalog.groups, []);
	runtime.dispose();
});

test("createRuntime asks again on its own for a catalog that failed to load, instead of staying unavailable", async () => {
	const { exports: mod } = materialize();
	let calls = 0;
	const form = { getSnapshot: () => ({ status: "ready", value: {}, revision: 1, writable: true }), subscribe: () => () => {}, set: async () => true, unset: async () => true };
	const ctx = { remote: { models: { catalog: async () => {
		calls += 1;
		return calls < 3 ? { ok: false, error: { message: "boom" } } : { ok: true, value: { groups: GROUPS, failures: [] } };
	} } } };
	const runtime = mod.createRuntime(ctx, form);
	await runtime.loadCatalog();
	assert.equal(runtime.store.getSnapshot().catalog.status, "error", "the first failure shows at once");
	// The retry chain starts at 400 ms + 1200 ms.
	const deadline = Date.now() + 4000;
	while (runtime.store.getSnapshot().catalog.status !== "ready" && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	assert.equal(runtime.store.getSnapshot().catalog.status, "ready", "the page recovers without a reload or a click");
	assert.equal(calls, 3, "asked again until the catalog answered");
	runtime.dispose();
});




/**
 * A tiny hook runner: useState slots persist across renders, effects run after
 * each render and a state write triggers one more render, so a component that
 * adopts its data in an effect settles within a few passes.
 */
function makeRunner() {
	const slots = [];
	let cursor = 0;
	let dirty = false;
	const pending = [];
	const React = {
		createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
		useCallback: (fn) => fn,
		useMemo: (fn) => fn(),
		useId: () => "id",
		useEffect: (fn, deps) => {
			const slot = slots[cursor] ?? {};
			slots[cursor] = slot;
			cursor += 1;
			if (!slot.init || !deps || deps.length !== slot.deps?.length || deps.some((dep, at) => dep !== slot.deps[at])) {
				slot.init = true;
				slot.deps = deps;
				pending.push(fn);
			}
		},
		useState: (initial) => {
			const index = cursor++;
			if (!(index in slots)) slots[index] = { value: typeof initial === "function" ? initial() : initial };
			return [slots[index].value, (next) => {
				slots[index].value = typeof next === "function" ? next(slots[index].value) : next;
				dirty = true;
			}];
		},
		useSyncExternalStore: (_subscribe, get) => { cursor += 1; return get(); },
	};
	return {
		React,
		render(component, props, max = 6) {
			let tree;
			for (let pass = 0; pass < max; pass++) {
				cursor = 0;
				dirty = false;
				tree = component(props);
				for (const effect of pending.splice(0)) effect();
				if (!dirty) break;
			}
			return tree;
		},
	};
}

// React children may nest arrays; walk through them.
const flatten = (node) => (Array.isArray(node) ? node.flatMap(flatten) : node && typeof node === "object" ? [node, ...(node.children || []).flatMap(flatten)] : []);

test("settings page: loading/error states, then ONE card on screen whose lead select switches between the configured lead models", () => {
	const runner = makeRunner();
	const { exports: page } = materialize(runner.React);
	const noop = () => {};
	const t = (key, params) => (params ? key + ":" + Object.values(params).join(",") : key);
	const base = { close: noop, t, saveConfig: async () => null, loadConfig: noop, resetConfig: async () => null, addType: async () => null, setLimit: async () => null, setPair: async () => null, select: async () => null };
	const state = (config) => ({ form: { status: "ready", value: {}, revision: 1, writable: true }, catalog: { status: "ready", groups: GROUPS, failures: [] }, pendingKey: null, config, limits: { status: "ready", value: { maxActiveSubagents: 5 }, writable: true, pending: false }, presets: { status: "ready", list: [{ id: "ptc", name: "PTC" }, { id: "developer", name: "开发者模式" }] }, compaction: { status: "ready", value: { thresholdRatio: 0.8, modelPolicies: [] }, writable: true, pending: false } });
	const LEAD_A = { provider: "deepseek-account", model: "deepseek-v4-pro" };
	const LEAD_B = { provider: "zai-coding-cn", model: "glm-5.4" };
	const FLASH = { provider: "deepseek-account", model: "deepseek-v4-flash" };
	const ready = state({ status: "ready", types: [{ id: "explore", label: "探索", keywords: [], preset: "ptc" }], rules: [{ lead: LEAD_A, type: "explore", model: { provider: "deepseek-account", model: "deepseek-v4-flash" } }], pairs: [{ lead: LEAD_B, model: { provider: "deepseek-account", model: "deepseek-v4-flash" } }], recent: [{ at: "2026-12-16T00:30:00.000Z", label: "Explore: probe", provider: "spawn", reason: "routed", via: "type", typeId: "explore", preset: "ptc", lead: LEAD_A, route: { provider: "deepseek-account", model: "deepseek-v4-flash" } }, { at: "2026-12-16T00:29:00.000Z", label: "write the docs", provider: "spawn", reason: "untyped", typeId: undefined, lead: LEAD_A }], globalLimit: 8, revision: 2, source: "state", saving: null, error: null });
	const props = { ...base, useTeamModel: (selector) => selector(ready) };
	const isCard = (node) => node.type === "div" && node.props.className === "dtm-cardItem";
	const isModelSelect = (node) => typeof node.type === "function" && "placeholder" in node.props && !("roster" in node.props) && !/^lead\.pick$|^lead\.limitLabel|^compaction\.cardLabel/.test(node.props.ariaLabel ?? "");
	const headSelect = (nodes) => nodes.find((node) => typeof node.type === "function" && node.props.ariaLabel === "lead.pick");
	const byLabel = (nodes, prefix) => nodes.find((node) => typeof node.type === "function" && typeof node.props.ariaLabel === "string" && node.props.ariaLabel.startsWith(prefix));
	const saveButton = (nodes) => nodes.find((node) => node.type === "button" && node.children?.[0] === "page.save");
	const removeButton = (nodes) => nodes.find((node) => node.type === "button" && node.props.className === "dtm-iconBtn" && typeof node.props["aria-label"] === "string" && node.props["aria-label"].startsWith("lead.clear"));
	const texts = (nodes) => nodes.map((node) => node.children?.[0]).filter((text) => typeof text === "string");

	const loading = runner.render(page.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(state({ status: "loading", types: [], rules: [], pairs: [], revision: 0, source: "config", saving: null, error: null })) });
	assert.ok(flatten(loading).some((node) => node.children?.[0] === "status.formLoading"));
	const errored = runner.render(page.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(state({ status: "error", types: [], rules: [], pairs: [], revision: 0, source: "config", saving: null, error: "boom" })) });
	assert.ok(flatten(errored).some((node) => node.type === "button" && node.children?.[0] === "action.retry"), "error state offers Retry");

	// Two leads carry values (a legacy document without a lead list): exactly ONE card is on screen —
	// the first one — and the head select is the switcher that lists every configured lead.
	let nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	let cards = nodes.filter(isCard);
	assert.equal(cards.length, 1, "only one configuration card renders, however many are configured");
	assert.equal(cards[0].props["data-dtm-lead"], "DeepSeek-V4-Pro", "the first configuration is the one on screen");
	const head = headSelect(nodes);
	assert.equal(head.props.value, mod_key(LEAD_A), "the head select shows the lead on screen");
	assert.deepEqual(head.props.marked, [mod_key(LEAD_A), mod_key(LEAD_B)], "every configured lead is marked in the head select");
	assert.equal(head.props.markedLabel, "lead.configured");
	assert.equal(head.props.placeholder, "", "no placeholder option once a configuration is on screen");
	assert.deepEqual(head.props.extraRoutes, [LEAD_A, LEAD_B], "configured leads stay listed even if they left the catalog");
	assert.ok(texts(nodes).includes("lead.cardIndex:1,2"), "the position label says which configuration of how many is on screen");
	assert.equal(nodes.some((node) => node.type === "button" && /lead\.addCard/.test(String(node.children?.[0]))), false, "no separate add button: the head select creates configurations");
	// DeepSeek has no pair → its teammate default select shows the placeholder; its explore rule is selected.
	const cardA = flatten(cards[0]);
	const selectsA = cardA.filter(isModelSelect);
	assert.equal(selectsA[0].props.value, "", "no pair → placeholder");
	assert.equal(selectsA[1].props.value, mod_key(FLASH), "explore rule selected");
	const limitSelectA = byLabel(cardA, "lead.limitLabel");
	assert.equal(limitSelectA.props.value, undefined, "card A has no per-lead cap → follows the global cap");
	assert.match(limitSelectA.props.placeholder, /^limits\.leadFollow/, "placeholder offers the global cap");
	assert.ok(byLabel(cardA, "compaction.cardLabel"), "the card carries a compaction threshold select");
	assert.equal(saveButton(nodes).props.disabled, true, "a freshly adopted document is clean");
	// Switching to the other configured lead swaps the card on screen; nothing changed, so Save stays disabled.
	head.props.onChange(mod_key(LEAD_B));
	nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	cards = nodes.filter(isCard);
	assert.equal(cards.length, 1, "still one card after switching");
	assert.equal(cards[0].props["data-dtm-lead"], "GLM-5.4", "the GLM configuration is on screen");
	assert.equal(headSelect(nodes).props.value, mod_key(LEAD_B));
	assert.ok(texts(nodes).includes("lead.cardIndex:2,2"));
	const selectsB = flatten(cards[0]).filter(isModelSelect);
	assert.equal(selectsB[0].props.value, mod_key(FLASH), "GLM has a pair and it is selected");
	assert.equal(selectsB[1].props.value, "", "type follows the teammate default");
	assert.equal(saveButton(nodes).props.disabled, true, "switching is not a change");
	assert.equal(texts(nodes).includes("page.dirty"), false);
	// Picking a lead without a configuration creates one (all follow/inherit) and shows it: a change.
	headSelect(nodes).props.onChange(mod_key(FLASH));
	nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	cards = nodes.filter(isCard);
	assert.equal(cards.length, 1);
	assert.equal(cards[0].props["data-dtm-lead"], "DeepSeek-V4-Flash", "the new configuration is on screen");
	assert.ok(texts(nodes).includes("lead.cardIndex:3,3"), "it is the third of three");
	assert.deepEqual(headSelect(nodes).props.marked, [mod_key(LEAD_A), mod_key(LEAD_B), mod_key(FLASH)], "marked as configured from now on");
	const selectsNew = flatten(cards[0]).filter(isModelSelect);
	assert.deepEqual(selectsNew.map((node) => node.props.value), ["", ""], "teammate default and type model both follow");
	assert.equal(byLabel(flatten(cards[0]), "lead.limitLabel").props.value, undefined, "cap follows the global one");
	assert.equal(saveButton(nodes).props.disabled, false, "a new configuration is a change");
	assert.ok(texts(nodes).includes("page.dirty"), "and says so");
	// The placeholder option of the head select does nothing.
	headSelect(nodes).props.onChange("");
	nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	assert.equal(nodes.filter(isCard)[0].props["data-dtm-lead"], "DeepSeek-V4-Flash", "picking the placeholder keeps the card on screen");
	// ✕ removes the configuration on screen and shows its neighbour (the previous one, as it was last).
	removeButton(nodes).props.onClick();
	nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	cards = nodes.filter(isCard);
	assert.equal(cards.length, 1);
	assert.equal(cards[0].props["data-dtm-lead"], "GLM-5.4", "the neighbour is on screen");
	assert.deepEqual(headSelect(nodes).props.marked, [mod_key(LEAD_A), mod_key(LEAD_B)], "the removed lead is no longer marked");
	assert.equal(saveButton(nodes).props.disabled, true, "the never-saved configuration is gone again: clean");
	removeButton(nodes).props.onClick();
	nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	assert.equal(nodes.filter(isCard)[0].props["data-dtm-lead"], "DeepSeek-V4-Pro", "removing the last one shows the previous one");
	assert.equal(saveButton(nodes).props.disabled, false, "removing a saved configuration is a change");
	removeButton(nodes).props.onClick();
	nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	cards = nodes.filter(isCard);
	assert.equal(cards.length, 1, "the empty state is still one card");
	assert.equal(cards[0].props["data-dtm-lead"], "");
	assert.equal(removeButton(nodes), undefined, "nothing to remove in the empty state");
	assert.equal(headSelect(nodes).props.value, "");
	assert.equal(headSelect(nodes).props.placeholder, "lead.pickPlaceholder", "the empty state asks for a lead model");
	assert.ok(texts(nodes).includes("lead.noneYet"), "and explains how to start");
	// A lead with only a per-lead cap is a configuration too, reachable through the head select, with its cap selected.
	const withLimit = { ...ready, config: { ...ready.config, limits: [{ lead: { provider: "deepseek-account", model: "deepseek-v4-flash" }, limit: 3 }] } };
	nodes = flatten(runner.render(page.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(withLimit) }));
	assert.equal(nodes.filter(isCard).length, 1, "still one card");
	assert.equal(nodes.filter(isCard)[0].props["data-dtm-lead"], "DeepSeek-V4-Pro", "back on the first configuration");
	headSelect(nodes).props.onChange(mod_key(FLASH));
	nodes = flatten(runner.render(page.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(withLimit) }));
	assert.equal(nodes.filter(isCard)[0].props["data-dtm-lead"], "DeepSeek-V4-Flash", "a cap-only lead is a configuration the select can switch to");
	assert.equal(byLabel(nodes, "lead.limitLabel").props.value, 3);
	// A per-lead cap above the global one is offered as-is (the runtime ceiling follows).
	assert.equal(limitSelectA.props.value, undefined);
	const wide = { ...withLimit, config: { ...withLimit.config, limits: [{ lead: { provider: "deepseek-account", model: "deepseek-v4-flash" }, limit: 20 }] } };
	nodes = flatten(runner.render(page.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(wide) }));
	assert.equal(nodes.filter(isCard)[0].props["data-dtm-lead"], "DeepSeek-V4-Flash", "the configuration on screen survives a re-adopt of the same revision");
	assert.equal(byLabel(nodes, "lead.limitLabel").props.value, 20, "a cap of 20 renders even though the global cap is 8");
	// Preset selects read the roster: the explore row shows ptc.
	const presetSelect = nodes.find((node) => typeof node.type === "function" && "roster" in node.props && node.props.ariaLabel === "page.col.preset · explore");
	assert.ok(presetSelect, "type rows carry a preset select");
	assert.equal(presetSelect.props.value, "ptc");
	assert.equal(presetSelect.props.placeholder, "page.presetInherit", "the preset select offers inherit as its placeholder");
	// Recent routing: newest first, one row per recorded decision, with a readable outcome.
	const recentRows = nodes.filter((node) => node.type === "div" && node.props.className === "dtm-recentRow");
	assert.equal(recentRows.length, 2);
	const cells = (row) => flatten(row).map((node) => node.children?.[0]).filter((text) => typeof text === "string");
	assert.deepEqual(cells(recentRows[0]).slice(1), ["write the docs", "recent.untyped · —"], "newest decision first");
	assert.deepEqual(cells(recentRows[1]).slice(1), ["Explore: probe", "recent.routed.type:DeepSeek-V4-Flash · explore · ptc"]);
	assert.ok(nodes.some((node) => node.type === "button" && node.children?.[0] === "recent.refresh"), "Refresh button");
	assert.ok(nodes.some((node) => node.type === "ol"), "the how-it-works card is a numbered list");
});

function mod_key(route) {
	return route.provider + "\0" + route.model;
}

test("settings page: the team-default card says whether the official subagent routing is switched off, and recent entries name the team default as their source", () => {
	const runner = makeRunner();
	const { exports: page } = materialize(runner.React);
	const noop = () => {};
	const t = (key, params) => (params ? key + ":" + Object.values(params).join(",") : key);
	const base = { close: noop, t, saveConfig: async () => null, loadConfig: noop, resetConfig: async () => null, addType: async () => null, setLimit: async () => null, setPair: async () => null, select: async () => null };
	const LEAD = { provider: "deepseek-account", model: "deepseek-v4-pro" };
	const FLASH = { provider: "deepseek-account", model: "deepseek-v4-flash" };
	const ready = (officialRouting, recent = []) => ({ form: { status: "ready", value: {}, revision: 1, writable: true }, catalog: { status: "ready", groups: GROUPS, failures: [] }, pendingKey: null, config: { status: "ready", types: [], rules: [], pairs: [], limits: [], leads: [], officialRouting, recent, globalLimit: 8, revision: 1, source: "config", saving: null, error: null }, limits: { status: "ready", value: { maxActiveSubagents: 5 }, writable: true, pending: false }, presets: { status: "ready", list: [] }, compaction: { status: "ready", value: { thresholdRatio: 0.8, modelPolicies: [] }, writable: true, pending: false } });
	const render = (state) => flatten(runner.render(page.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(state) }));
	const statusNodes = (officialRouting) => render(ready(officialRouting)).filter((node) => node.type === "p" && node.props.className === "dtm-footStatus" && /^routing\./.test(String(node.children?.[0])));
	assert.deepEqual(statusNodes("active").map((node) => [node.children[0], node.props["data-tone"]]), [["routing.active", "error"]], "an active official routing is a warning");
	assert.deepEqual(statusNodes("bypassed").map((node) => [node.children[0], node.props["data-tone"]]), [["routing.bypassed", "ok"]], "a switched-off official routing is confirmed");
	assert.deepEqual(statusNodes("unknown"), [], "nothing is claimed before the Host answered");
	const recent = render(ready("bypassed", [{ at: "2026-12-25T00:30:00.000Z", label: "write the docs", provider: "spawn", reason: "routed", via: "team-default", typeId: undefined, lead: LEAD, route: FLASH }]));
	const result = recent.find((node) => node.type === "span" && node.props.className === "dtm-recentResult");
	assert.ok(String(result.children[0]).startsWith("recent.routed.team:DeepSeek-V4-Flash"), "a team-default route names its source: " + result.children[0]);
});

test("settings page: the Team-mode gate checkbox shows the saved flag and saves a change at once through saveConfig", () => {
	const runner = makeRunner();
	const { exports: page } = materialize(runner.React);
	const noop = () => {};
	const t = (key) => key;
	const saves = [];
	const base = { close: noop, t, saveConfig: async (patch, key) => { saves.push({ patch, key }); return null; }, loadConfig: noop, resetConfig: async () => null, addType: async () => null, setLimit: async () => null, setPair: async () => null, select: async () => null };
	const state = (teamModeGate, status = "ready") => ({
		form: { status: "ready", value: {}, revision: 1, writable: true },
		catalog: { status: "ready", groups: GROUPS, failures: [] },
		pendingKey: null,
		config: { status, types: [], rules: [], pairs: [], recent: [], globalLimit: 8, teamModeGate, revision: 2, source: "state", saving: null, error: null },
		limits: { status: "ready", value: { maxActiveSubagents: 5 }, writable: true, pending: false },
		presets: { status: "ready", list: [{ id: "ptc", name: "PTC" }] },
		compaction: { status: "ready", value: { thresholdRatio: 0.8, modelPolicies: [] }, writable: true, pending: false },
	});
	const gateOf = (tree) => flatten(tree).find((node) => node.type === "input" && node.props.type === "checkbox");
	const on = runner.render(page.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(state(true)) });
	assert.ok(flatten(on).some((node) => node.type === "span" && node.children?.[0] === "page.gateTitle"), "the switch is named");
	assert.ok(flatten(on).some((node) => node.type === "p" && node.children?.[0] === "page.gateHint"), "and explained");
	assert.equal(gateOf(on).props.checked, true, "on by default");
	gateOf(on).props.onChange({ currentTarget: { checked: true } });
	assert.deepEqual(saves, [], "re-selecting the saved value writes nothing");
	const off = runner.render(page.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(state(false)) });
	assert.equal(gateOf(off).props.checked, false, "the saved choice is shown");
	gateOf(on).props.onChange({ currentTarget: { checked: false } });
	assert.deepEqual(saves, [{ patch: { teamModeGate: false }, key: "team-mode-gate" }], "flipping the switch writes the document at once");
	const loading = runner.render(page.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(state(true, "loading")) });
	assert.equal(gateOf(loading).props.disabled, true, "no writes while the document is not loaded");
});

test("a saved model is called unavailable only once the catalog is ready and lacks it; a loading, failed or partly failed catalog says so itself", () => {
	const runner = makeRunner();
	const { exports: page } = materialize(runner.React);
	const noop = () => {};
	let refreshed = 0;
	const t = (key, params) => (params ? key + ":" + Object.values(params).join(",") : key);
	const base = { close: noop, t, saveConfig: async () => null, loadConfig: noop, resetConfig: async () => null, addType: async () => null, setLimit: async () => null, setPair: async () => null, select: async () => null, refreshCatalog: () => { refreshed += 1; } };
	const LEAD = { provider: "zai-coding-cn", model: "glm-5.4" };
	const SAVED = { provider: "zai-coding-cn", model: "glm-5.3-flash" };
	const state = (catalog) => ({
		form: { status: "ready", value: {}, revision: 1, writable: true },
		catalog,
		pendingKey: null,
		// The user's real document: the lead card saves a teammate default the catalog fixture does not list.
		config: { status: "ready", types: [], rules: [], pairs: [{ lead: LEAD, model: SAVED }], recent: [], globalLimit: 10, revision: 2, source: "state", saving: null, error: null },
		limits: { status: "ready", value: { maxActiveSubagents: 5 }, writable: true, pending: false },
		presets: { status: "ready", list: [{ id: "ptc", name: "PTC" }] },
		compaction: { status: "ready", value: { thresholdRatio: 0.8, modelPolicies: [] }, writable: true, pending: false },
	});
	const render = (catalog) => runner.render(page.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(state(catalog)) });
	const nodesOf = (tree) => flatten(tree);
	const textIn = (tree, text) => nodesOf(tree).some((node) => node.children?.[0] === text);
	// The lead's display name follows the catalog ("GLM-5.4" once loaded, the raw route before), so match the prefix.
	const teammateDefault = (tree) => nodesOf(tree).find((node) => typeof node.type === "function" && String(node.props.ariaLabel ?? "").startsWith("lead.defaultLabel · "));

	// Cold start: the page is up before the catalog answered. The saved default stays selected and is not slandered.
	const loading = render({ status: "loading", groups: [], failures: [] });
	const whileLoading = teammateDefault(loading);
	assert.equal(whileLoading.props.value, mod_key(SAVED), "the saved default stays selected while the catalog loads");
	assert.deepEqual(whileLoading.props.extraRoutes, [SAVED], "and stays offered");
	assert.equal(whileLoading.props.unavailableLabel ?? "", "", "it is not called unavailable before the catalog is ready");
	assert.ok(textIn(loading, "page.catalogLoading"), "the card says the catalog is still loading");
	assert.ok(!textIn(loading, "page.catalogFailed"), "and does not claim a failure");

	// Ready and the model is missing: now, and only now, the label is true.
	const absent = render({ status: "ready", groups: GROUPS, failures: [] });
	assert.equal(teammateDefault(absent).props.unavailableLabel, "pane.unavailableGroup", "flagged once the catalog is ready and lacks the model");
	assert.ok(!textIn(absent, "page.catalogLoading") && !textIn(absent, "page.catalogFailed"), "no status line while the catalog is ready");

	// Failed: not "unavailable", but a named failure with its own retry.
	const errored = render({ status: "error", groups: [], failures: [] });
	assert.equal(teammateDefault(errored).props.unavailableLabel ?? "", "", "a failed catalog is not proof that a saved model is gone");
	assert.ok(textIn(errored, "page.catalogFailed"), "the card says the catalog could not be read");
	const retry = nodesOf(errored).find((node) => node.type === "button" && node.children?.[0] === "page.catalogRetry");
	assert.ok(retry, "a failed catalog offers its own retry");
	retry.props.onClick();
	assert.equal(refreshed, 1, "the retry asks the runtime for the catalog again");

	// Ready with one provider failing: that provider's saved models are flagged, and the reason is shown.
	const partial = render({ status: "ready", groups: [], failures: [{ id: "zai-coding-cn", name: "Z.ai Coding", message: "401 unauthorized" }] });
	assert.equal(teammateDefault(partial).props.unavailableLabel, "pane.unavailableGroup");
	assert.ok(textIn(partial, "page.catalogFailure:Z.ai Coding,401 unauthorized"), "the provider's own failure message is shown");
});

test("the selects themselves wait for the roster before calling a saved value unavailable", () => {
	const runner = makeRunner();
	const { exports: mod } = materialize(runner.React);
	const optionTexts = (tree) => flatten(tree).filter((node) => node.type === "option").map((node) => node.children.join(""));
	const presetProps = { value: "ptc", placeholder: "inherit", ariaLabel: "preset", disabled: false, onChange: () => {}, unavailableLabel: "SAVED-BUT-UNAVAILABLE" };
	// The type table's Agent-preset column: the roster loads after the document, so "ptc" is not missing meanwhile.
	assert.deepEqual(optionTexts(runner.render(mod.PresetSelect, { ...presetProps, roster: { status: "loading", list: [] } })), ["inherit", "ptc"], "plain while the roster loads");
	assert.deepEqual(optionTexts(runner.render(mod.PresetSelect, { ...presetProps, roster: { status: "error", list: [] } })), ["inherit", "ptc"], "plain when the roster failed");
	assert.deepEqual(optionTexts(runner.render(mod.PresetSelect, { ...presetProps, roster: { status: "ready", list: [{ id: "developer", name: "开发者模式" }] } })), ["inherit", "开发者模式 · developer", "ptc (SAVED-BUT-UNAVAILABLE)"], "labelled only once the roster answered without it");
	assert.deepEqual(optionTexts(runner.render(mod.PresetSelect, { ...presetProps, roster: { status: "ready", list: [{ id: "ptc", name: "PTC" }] } })), ["inherit", "PTC · ptc"], "and never when the roster lists it");
	const modelProps = { value: "p\0m", groups: [], extraRoutes: [{ provider: "p", model: "m" }], placeholder: "pick", ariaLabel: "model", disabled: false, onChange: () => {} };
	assert.deepEqual(optionTexts(runner.render(mod.ModelSelect, { ...modelProps, unavailableLabel: "" })), ["pick", "p/m"], "the page passes no label until the catalog is ready");
	assert.deepEqual(optionTexts(runner.render(mod.ModelSelect, { ...modelProps, unavailableLabel: "SAVED-BUT-UNAVAILABLE" })), ["pick", "p/m (SAVED-BUT-UNAVAILABLE)"], "with one, the saved route is labelled");
	// A switching select marks the keys that already have a configuration and drops the placeholder when asked to.
	const switchProps = { value: "g\0n", groups: [{ id: "g", name: "G", models: [{ id: "n", name: "N" }, { id: "o", name: "O" }] }], extraRoutes: [{ provider: "p", model: "m" }], placeholder: "", ariaLabel: "lead", disabled: false, onChange: () => {}, unavailableLabel: "", marked: ["p\0m", "g\0n"], markedLabel: "CONFIGURED" };
	assert.deepEqual(optionTexts(runner.render(mod.ModelSelect, switchProps)), ["p/m · CONFIGURED", "N · CONFIGURED", "O"], "configured keys are marked, the empty placeholder is omitted");
	assert.deepEqual(optionTexts(runner.render(mod.ModelSelect, { ...switchProps, marked: undefined })), ["p/m", "N", "O"], "no marks without the prop");
});


test("ratio helpers and route-based compaction setters: the global threshold and per-model policies ride on the document write", async () => {
	const { exports: mod } = materialize();
	assert.equal(mod.parseRatio(0.8), 0.8);
	assert.equal(mod.parseRatio("80%"), 0.8);
	assert.equal(mod.parseRatio("0.65"), 0.65);
	assert.equal(mod.parseRatio(80), 0.8, "a number above 1 is read as a percent");
	assert.equal(mod.parseRatio(0), undefined);
	assert.equal(mod.parseRatio(1.2), 0.012, "any number above 1 is a percent");
	assert.equal(mod.parseRatio(100), 1);
	assert.equal(mod.parseRatio(101), undefined);
	assert.equal(mod.parseRatio("abc"), undefined);
	assert.equal(mod.ratioPercent(0.8), 80);
	assert.equal(mod.ratioPercent(undefined), 90, "ships with 0.9 since DSH 0.4.0-alpha.2");
	assert.deepEqual(mod.compactionPolicyFor([{ provider: "p", model: "m", thresholdRatio: 0.5 }], { provider: "p", model: "m" }), { provider: "p", model: "m", thresholdRatio: 0.5 });
	assert.equal(mod.compactionPolicyFor([{ provider: "p", model: "m" }], { provider: "p", model: "x" }), undefined);
	assert.deepEqual([...mod.RATIO_CHOICES], [50, 55, 60, 65, 70, 75, 80, 85, 90, 95]);

	const previousFetch = globalThis.fetch;
	const writes = [];
	let compaction = { served: true, presets: ["standard"], thresholdRatio: 0.8, modelPolicies: [{ provider: "other", model: "model", thresholdRatio: 0.6 }] };
	globalThis.fetch = async (url, init) => {
		const body = JSON.parse(init.body);
		writes.push(body);
		if (body.action === "read") return { status: 200, json: async () => ({ ok: true, value: { types: [], rules: [], pairs: [], limits: [], globalLimit: null, leads: [], revision: 1, source: "config", recent: [], compaction } }) };
		// The Host merges the patch into the preset declarations and reports the summary.
		if (body.compaction?.thresholdRatio !== undefined) compaction = { ...compaction, thresholdRatio: body.compaction.thresholdRatio };
		if (body.compaction?.policies !== undefined) {
			const mentioned = new Set(body.compaction.policies.map((policy) => policy.provider + "\0" + policy.model));
			compaction = { ...compaction, modelPolicies: [...compaction.modelPolicies.filter((policy) => !mentioned.has(policy.provider + "\0" + policy.model)), ...body.compaction.policies.filter((policy) => policy.thresholdRatio !== null)] };
		}
		return { status: 200, json: async () => ({ ok: true, value: { ...body, revision: 2, source: "state", recent: [], compaction } }) };
	};
	const form = { getSnapshot: () => ({ status: "ready", value: {}, revision: 1, writable: true }), subscribe: () => () => {}, set: async () => true, unset: async () => true };
	const ctx = { remote: { models: { catalog: async () => ({ ok: true, value: { groups: [], failures: [] } }) } } };
	try {
		const runtime = mod.createRuntime(ctx, form, undefined);
		await runtime.loadConfig();
		assert.deepEqual(runtime.store.getSnapshot().compaction, { status: "ready", value: { thresholdRatio: 0.8, modelPolicies: [{ provider: "other", model: "model", thresholdRatio: 0.6 }] }, writable: true, pending: false, presets: ["standard"] }, "the read view's compaction summary projects into the store");
		assert.equal(runtime.store.getSnapshot().config.globalLimit, null, "no user value yet → inherits the shipped cap");
		assert.equal(await runtime.setGlobalLimit(10), null);
		assert.equal(writes.at(-1).globalLimit, 10, "the global cap is persisted in the routing document");
		assert.equal(runtime.store.getSnapshot().config.globalLimit, 10);
		assert.equal(await runtime.setGlobalLimit(0), "invalid");
		assert.equal(writes.length, 2, "an invalid cap writes nothing");

		assert.equal(await runtime.setCompactionGlobal("75%"), null);
		assert.deepEqual(writes.at(-1).compaction, { thresholdRatio: 0.75 }, "the global threshold rides on the document write");
		assert.equal(runtime.store.getSnapshot().compaction.value.thresholdRatio, 0.75, "the store follows the Host's summary");
		assert.equal(runtime.store.getSnapshot().compaction.pending, false);
		const opsBefore = writes.length;
		assert.equal(await runtime.setCompactionGlobal(0), "invalid");
		assert.equal(await runtime.setCompactionGlobal(101), "invalid");
		assert.equal(writes.length, opsBefore, "invalid thresholds write nothing");

		const lead = { provider: "p", model: "lead-model" };
		assert.equal(await runtime.setCompactionForLead(lead, 0.6), null);
		assert.deepEqual(writes.at(-1).compaction, { policies: [{ provider: "p", model: "lead-model", thresholdRatio: 0.6 }] });
		assert.deepEqual(runtime.store.getSnapshot().compaction.value.modelPolicies, [{ provider: "other", model: "model", thresholdRatio: 0.6 }, { provider: "p", model: "lead-model", thresholdRatio: 0.6 }], "a per-model policy is added beside the others");
		assert.equal(await runtime.setCompactionForLead(lead, 0.9), null);
		assert.deepEqual(runtime.store.getSnapshot().compaction.value.modelPolicies.filter((policy) => policy.model === "lead-model"), [{ provider: "p", model: "lead-model", thresholdRatio: 0.9 }], "setCompactionForLead replaces that model's policy");
		assert.equal(await runtime.setCompactionForLead(lead, undefined), null);
		assert.deepEqual(writes.at(-1).compaction, { policies: [{ provider: "p", model: "lead-model", thresholdRatio: null }] }, "clearing sends null, which removes the policy on the Host");
		assert.deepEqual(runtime.store.getSnapshot().compaction.value.modelPolicies, [{ provider: "other", model: "model", thresholdRatio: 0.6 }], "the other policy is untouched");
		// Batch form used by the settings page Save: set one, clear another.
		assert.equal(await runtime.setCompactionForLead(undefined, undefined, [{ lead, ratio: 0.7 }, { lead: { provider: "other", model: "model" }, ratio: undefined }]), null);
		assert.deepEqual(runtime.store.getSnapshot().compaction.value.modelPolicies, [{ provider: "p", model: "lead-model", thresholdRatio: 0.7 }]);
		assert.equal(await runtime.setCompactionForLead(lead, "abc"), "invalid", "an unparsable ratio is refused client-side");
		// A Host refusal surfaces its code and clears pending state.
		const failing = { ok: false, status: 409, body: { ok: false, error: { code: "COMPACTION_UNAVAILABLE", message: "no preset row" } } };
		globalThis.fetch = async () => ({ status: 409, json: async () => failing.body });
		const runtime2 = mod.createRuntime(ctx, form, undefined);
		await runtime2.loadConfig();
		assert.equal(await runtime2.setCompactionGlobal(0.7), "no preset row", "the Host's message is returned for the caller to localize");
		assert.equal(runtime2.store.getSnapshot().compaction.pending, false);
	} finally {
		globalThis.fetch = previousFetch;
	}
});


test("where no preset carries compaction-basic the page says so without a dead control; a served summary shows where the value is written", () => {
	const runner = makeRunner();
	const { exports: page } = materialize(runner.React);
	const noop = () => {};
	const t = (key, params) => (params ? key + ":" + Object.values(params).join(",") : key);
	const base = { close: noop, t, saveConfig: async () => null, loadConfig: noop, resetConfig: async () => null, addType: async () => null, setLimit: async () => null, setLeadLimit: async () => null, setGlobalLimit: async () => null, setCompactionForLead: async () => null, setCompactionGlobal: async () => null, setPair: async () => null, select: async () => null };
	const state = (config, compaction) => ({ form: { status: "ready", value: {}, revision: 1, writable: true }, catalog: { status: "ready", groups: GROUPS, failures: [] }, pendingKey: null, config, limits: { status: "ready", value: { maxDepth: 1, maxActiveSubagents: 8 }, writable: true, pending: false }, presets: { status: "ready", list: [] }, compaction });
	const ready = state({ status: "ready", types: [], rules: [], pairs: [], limits: [], globalLimit: null, leads: [], recent: [], revision: 1, source: "config", saving: null, error: null }, { status: "unavailable", value: undefined, writable: false, pending: false, presets: [] });
	const nodes = flatten(runner.render(page.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(ready) }));
	assert.ok(nodes.some((node) => node.children?.[0] === "compaction.unavailable"), "explains why the threshold cannot be changed here");
	assert.ok(!nodes.some((node) => node.type === "select" && node.props["aria-label"] === "compaction.globalLabel"), "no dead threshold select");
	assert.ok(!nodes.some((node) => node.type === "pre"), "no YAML block");
	// With a served summary the select is back and the card names the presets it is written into.
	const served = { ...ready, compaction: { status: "ready", value: { thresholdRatio: 0.8, modelPolicies: [] }, writable: true, pending: false, presets: ["standard", "developer"] } };
	const nodes2 = flatten(runner.render(page.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(served) }));
	const select = nodes2.find((node) => node.type === "select" && node.props["aria-label"] === "compaction.globalLabel");
	assert.ok(select, "threshold select present");
	assert.deepEqual(flatten(select).filter((node) => node.type === "option").map((option) => option.props.value), ["50", "55", "60", "65", "70", "75", "80", "85", "90", "95"], "50–95% in 5% steps");
	assert.equal(select.props.value, "80", "current global threshold selected");
	assert.ok(nodes2.some((node) => node.children?.[0] === "compaction.where:standard, developer"), "names the presets the value is written into");
});

test("a lead picked from the head select creates an all-default configuration that Save persists with the lead list; the card on screen survives Save and falls back after Discard", async () => {
	const runner = makeRunner();
	const { exports: page } = materialize(runner.React);
	const noop = () => {};
	const t = (key, params) => (params ? key + ":" + Object.values(params).join(",") : key);
	const saved = [];
	const base = { close: noop, t, saveConfig: async (patch) => { saved.push(patch); return null; }, loadConfig: noop, resetConfig: async () => null, addType: async () => null, setLimit: async () => null, setLeadLimit: async () => null, setGlobalLimit: async () => null, setCompactionForLead: async () => null, setCompactionGlobal: async () => null, setPair: async () => null, select: async () => null };
	const state = (config) => ({ form: { status: "ready", value: {}, revision: 1, writable: true }, catalog: { status: "ready", groups: GROUPS, failures: [] }, pendingKey: null, config, limits: { status: "ready", value: { maxDepth: 1, maxActiveSubagents: 8 }, writable: true, pending: false }, presets: { status: "ready", list: [] }, compaction: { status: "ready", value: { thresholdRatio: 0.8, modelPolicies: [] }, writable: true, pending: false } });
	const empty = state({ status: "ready", types: [], rules: [], pairs: [], limits: [], globalLimit: null, leads: [], recent: [], revision: 3, source: "state", saving: null, error: null });
	// The page re-reads the Host's document after a write; `current` stands in for that read-back.
	let current = empty;
	const props = { ...base, useTeamModel: (selector) => selector(current) };
	const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
	const saveButton = () => nodes.find((node) => node.type === "button" && node.children?.[0] === "page.save");
	const isCard = (node) => node.type === "div" && node.props.className === "dtm-cardItem";
	const headSelect = () => nodes.find((node) => typeof node.type === "function" && node.props.ariaLabel === "lead.pick");
	const texts = () => nodes.map((node) => node.children?.[0]).filter((text) => typeof text === "string");
	const LEAD_KEY = mod_key({ provider: "deepseek-account", model: "deepseek-v4-pro" });
	const GLM_KEY = mod_key({ provider: "zai-coding-cn", model: "glm-5.4" });
	const FLASH_KEY = mod_key({ provider: "deepseek-account", model: "deepseek-v4-flash" });
	let nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	assert.equal(saveButton().props.disabled, true, "nothing to save yet");
	// The empty state: one card whose head select asks for a lead model, nothing to remove.
	let cards = nodes.filter(isCard);
	assert.equal(cards.length, 1, "the empty state is a card");
	assert.equal(cards[0].props["data-dtm-lead"], "");
	assert.equal(headSelect().props.value, "");
	assert.equal(headSelect().props.placeholder, "lead.pickPlaceholder");
	assert.deepEqual(headSelect().props.marked, [], "nothing is configured yet");
	assert.ok(texts().includes("lead.noneYet"), "the empty state explains how to start");
	assert.equal(nodes.some((node) => node.type === "button" && typeof node.props["aria-label"] === "string" && node.props["aria-label"].startsWith("lead.clear")), false, "no remove button in the empty state");
	// Picking a lead in the empty state creates its configuration (every field follow/inherit) — a change.
	headSelect().props.onChange(LEAD_KEY);
	nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	cards = nodes.filter(isCard);
	assert.equal(cards.length, 1);
	assert.equal(cards[0].props["data-dtm-lead"], "DeepSeek-V4-Pro");
	assert.equal(saveButton().props.disabled, false, "an all-default card (every field follow/inherit) still enables Save");
	assert.ok(texts().includes("page.dirty"), "reports unsaved changes");
	assert.ok(texts().includes("lead.cardIndex:1,1"), "one configuration of one");
	// Every field of the card is a placeholder: no pair, no rule, no cap, inherited compaction.
	const byLabel = (prefix) => flatten(cards[0]).find((node) => typeof node.type === "function" && typeof node.props.ariaLabel === "string" && node.props.ariaLabel.startsWith(prefix));
	assert.equal(byLabel("lead.defaultLabel").props.value, "", "teammate default follows");
	assert.equal(byLabel("lead.limitLabel").props.value, undefined, "cap follows");
	assert.equal(byLabel("compaction.cardLabel").props.value, undefined, "compaction inherits");
	await saveButton().props.onClick();
	await settle();
	assert.equal(saved.length, 1, "one document write");
	assert.deepEqual(saved[0].leads, [{ provider: "deepseek-account", model: "deepseek-v4-pro" }], "the lead list is what makes an all-default card persist");
	assert.deepEqual(saved[0].pairs, []);
	assert.deepEqual(saved[0].rules, []);
	assert.deepEqual(saved[0].limits, []);
	// Save re-adopts the document: the configuration on screen stays on screen and the page is clean.
	current = state({ ...empty.config, leads: [{ provider: "deepseek-account", model: "deepseek-v4-pro" }], revision: 4 });
	nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	cards = nodes.filter(isCard);
	assert.equal(cards.length, 1);
	assert.equal(cards[0].props["data-dtm-lead"], "DeepSeek-V4-Pro", "the saved configuration is still the one on screen");
	assert.equal(saveButton().props.disabled, true, "and the clean state is not dirty");
	// A second configuration, created by picking another lead, is second on screen and persists after Save.
	headSelect().props.onChange(GLM_KEY);
	nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	cards = nodes.filter(isCard);
	assert.equal(cards.length, 1, "still one card");
	assert.equal(cards[0].props["data-dtm-lead"], "GLM-5.4", "the new configuration is on screen");
	assert.ok(texts().includes("lead.cardIndex:2,2"));
	assert.deepEqual(headSelect().props.marked, [LEAD_KEY, GLM_KEY]);
	await saveButton().props.onClick();
	await settle();
	assert.deepEqual(saved[1].leads, [{ provider: "deepseek-account", model: "deepseek-v4-pro" }, { provider: "zai-coding-cn", model: "glm-5.4" }], "the lead list keeps both, in order");
	current = state({ ...empty.config, leads: [{ provider: "deepseek-account", model: "deepseek-v4-pro" }, { provider: "zai-coding-cn", model: "glm-5.4" }], revision: 5 });
	nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	assert.equal(nodes.filter(isCard)[0].props["data-dtm-lead"], "GLM-5.4", "Save keeps the second configuration on screen");
	assert.equal(saveButton().props.disabled, true);
	// Discard drops a configuration that was never saved and falls back to the first one.
	headSelect().props.onChange(FLASH_KEY);
	nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	assert.equal(nodes.filter(isCard)[0].props["data-dtm-lead"], "DeepSeek-V4-Flash");
	assert.equal(saveButton().props.disabled, false);
	nodes.find((node) => node.type === "button" && node.children?.[0] === "page.discard").props.onClick();
	nodes = flatten(runner.render(page.TeamModelSettingsPage, props));
	cards = nodes.filter(isCard);
	assert.equal(cards[0].props["data-dtm-lead"], "DeepSeek-V4-Pro", "after Discard the first configuration is on screen");
	assert.deepEqual(headSelect().props.marked, [LEAD_KEY, GLM_KEY], "the discarded lead is no longer configured");
	assert.equal(saveButton().props.disabled, true, "clean again");
	// A persisted lead list renders back as a card even with no values at all.
	// Each of these is a fresh page load of its own document (a kept draft from an older revision would be wrong here).
	const fresh = (config) => { const next = makeRunner(); return flatten(next.render(materialize(next.React).exports.TeamModelSettingsPage, { ...base, useTeamModel: (selector) => selector(state(config)) })); };
	const nodes2 = fresh({ ...empty.config, leads: [{ provider: "deepseek-account", model: "deepseek-v4-pro" }], revision: 4 });
	const cards2 = nodes2.filter(isCard);
	assert.equal(cards2.length, 1, "the all-default card comes back after reload");
	assert.equal(cards2[0].props["data-dtm-lead"], "DeepSeek-V4-Pro");
	const save2 = nodes2.find((node) => node.type === "button" && node.children?.[0] === "page.save");
	assert.equal(save2.props.disabled, true, "and the clean state is not dirty");
	// A saved lead that left the catalog stays on screen and switchable, named provider/model.
	const nodes4 = fresh({ ...empty.config, leads: [{ provider: "gone-provider", model: "old-model" }], revision: 5 });
	const cards4 = nodes4.filter(isCard);
	assert.equal(cards4.length, 1);
	assert.equal(cards4[0].props["data-dtm-lead"], "gone-provider/old-model", "a lead outside the catalog is still shown");
	const head4 = nodes4.find((node) => typeof node.type === "function" && node.props.ariaLabel === "lead.pick");
	assert.equal(head4.props.value, "gone-provider\0old-model");
	assert.deepEqual(head4.props.extraRoutes, [{ provider: "gone-provider", model: "old-model" }], "and listed in the head select");
	// Legacy documents without a lead list still show cards for leads that carry a value.
	const nodes3 = fresh({ ...empty.config, rules: [{ lead: { provider: "zai-coding-cn", model: "glm-5.4" }, type: "explore", model: { provider: "zai-coding-cn", model: "glm-5.3-flash" } }], types: [{ id: "explore", label: "探索", keywords: [], preset: "ptc" }] });
	assert.equal(nodes3.filter(isCard).length, 1, "a value-bearing lead renders as a card even without a lead list");
	assert.equal(nodes3.filter(isCard)[0].props["data-dtm-lead"], "GLM-5.4");
	assert.equal(nodes3.find((node) => node.type === "button" && node.children?.[0] === "page.save").props.disabled, true, "legacy state is clean, not spuriously dirty");
});
