/**
 * dsh-team-model — Host-half tests.
 *
 * Covers the pure routing core (type and rule validation, keyword matching,
 * classification, the routing decision), the request decoder, and the JSON
 * document store; then drives `apply` against a stub Cordis context to prove a
 * fresh typed teammate is routed before its first step while forks, explicit
 * lead choices, resumed children and untyped delegations are left alone.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const mod = await import(pathToFileURL(path.join(import.meta.dirname, "..", "index.js")).href);

const LEAD = { provider: "deepseek-account", model: "deepseek-v4-pro" };
const FLASH = { provider: "deepseek-account", model: "deepseek-v4-flash" };
const GLM = { provider: "zai-coding-cn", model: "glm-5.4" };

const TYPES = [
	{ id: "explore", label: "探索", keywords: ["search", "find", "调研"], preset: "ptc" },
	{ id: "build", label: "构建", keywords: ["implement", "refactor", "实现"], preset: "developer" },
	{ id: "review", label: "审查", keywords: ["review"], preset: "" },
];
const RULES = [
	{ lead: LEAD, type: "explore", model: FLASH },
	{ lead: LEAD, type: "review", model: GLM },
];

test("routeKey is opaque and never collides across providers; sameRoute treats undefined as its own value", () => {
	assert.notEqual(mod.routeKey(LEAD), mod.routeKey(GLM));
	assert.equal(mod.sameRoute(LEAD, { ...LEAD }), true);
	assert.equal(mod.sameRoute(undefined, undefined), true);
	assert.equal(mod.sameRoute(undefined, LEAD), false);
	assert.equal(mod.sameRoute(LEAD, FLASH), false);
});

test("normalizeTypes lower-cases ids, trims labels, drops non-string keywords and rejects bad ids and duplicates", () => {
	const types = mod.normalizeTypes([
		{ id: " Explore ", label: " 探索 ", keywords: [" search ", "find", 42, "", "find"], presets: ["a", "a"] },
	]);
	assert.deepEqual(types, [{ id: "explore", label: "探索", keywords: ["search", "find"], preset: "" }], "keywords are kept and the preset defaults to inherit");
	assert.deepEqual(mod.normalizeTypes([{ id: "explore", preset: " PTC " }]), [{ id: "explore", label: "", keywords: [], preset: "ptc" }], "preset ids are lower-cased");
	assert.throws(() => mod.normalizeTypes([{ id: "explore", preset: "Bad Preset" }]), /preset/);
	assert.throws(() => mod.normalizeTypes([{ id: "explore", preset: 42 }]), /preset/, "a non-string preset is rejected");
	for (const bad of ["1x", "-x", "a_b", "x".repeat(33), "", 42]) {
		assert.throws(() => mod.normalizeTypes([{ id: bad }]), /types\[0\]\.id/, "rejects id " + JSON.stringify(bad));
	}
	assert.deepEqual(mod.normalizeTypes([{ id: "Explore" }]), [{ id: "explore", label: "", keywords: [], preset: "" }], "ids are lower-cased");
	assert.throws(() => mod.normalizeTypes([{ id: "a" }, { id: "a" }]), /重复/);
	assert.throws(() => mod.normalizeTypes("nope"), /数组/);
	assert.throws(() => mod.normalizeTypes([42]), /对象/);
});

test("normalizeRules validates routes and types and keeps the last rule per (lead, type) pair", () => {
	const rules = mod.normalizeRules([
		{ lead: LEAD, type: "EXPLORE", model: FLASH },
		{ lead: LEAD, type: "explore", model: GLM },
		{ lead: GLM, type: "build", model: { provider: "p", model: "m" } },
	]);
	assert.deepEqual(rules, [
		{ lead: LEAD, type: "explore", model: GLM },
		{ lead: GLM, type: "build", model: { provider: "p", model: "m" } },
	]);
	assert.throws(() => mod.normalizeRules([{ lead: LEAD, type: "explore", model: { provider: "", model: "m" } }]), /非空字符串/);
	assert.throws(() => mod.normalizeRules([{ lead: {}, type: "explore", model: FLASH }]), /lead/);
	assert.throws(() => mod.normalizeRules([{ lead: LEAD, type: "Bad Type", model: FLASH }]), /type/);
	assert.throws(() => mod.normalizeRules([null]), /对象/);
});

test("matchesKeyword uses word boundaries for Latin words and substrings for CJK", () => {
	assert.equal(mod.matchesKeyword("explore: auth flow", "explore"), true);
	assert.equal(mod.matchesKeyword("Explore the auth flow", "explore"), true);
	assert.equal(mod.matchesKeyword("building the docs", "build"), false);
	assert.equal(mod.matchesKeyword("build the docs", "build"), true);
	assert.equal(mod.matchesKeyword("rebuild the docs", "build"), false);
	assert.equal(mod.matchesKeyword("explore-auth scan", "explore-auth"), true);
	assert.equal(mod.matchesKeyword("梳理登录流程", "梳理"), true);
	assert.equal(mod.matchesKeyword("梳理登录流程", "登录"), true);
	assert.equal(mod.matchesKeyword("anything", ""), false);
});

test("classifyType matches keywords in type order, treats the id as a keyword, and no longer reads agent presets", () => {
	assert.equal(mod.classifyType(TYPES, "anything", "reviewer"), undefined, "presets are assigned, not matched");
	assert.equal(mod.classifyType(TYPES, "Explore: auth flow"), "explore");
	assert.equal(mod.classifyType(TYPES, "调研一下登录"), "explore");
	assert.equal(mod.classifyType(TYPES, "实现登录页"), "build");
	assert.equal(mod.classifyType(TYPES, "review this"), "review", "review now matches through its keyword");
	assert.equal(mod.classifyType(TYPES, "building the docs"), undefined, "Latin keywords need boundaries");
	assert.equal(mod.classifyType(TYPES, "write the docs"), undefined);
	assert.equal(mod.classifyType(TYPES, undefined, undefined), undefined);
	const reordered = [TYPES[1], TYPES[0]];
	assert.equal(mod.classifyType(reordered, "explore and implement"), "build", "first type in order wins on ties");
});

test("resolveRule returns the configured model for the exact lead route only", () => {
	assert.deepEqual(mod.resolveRule(RULES, LEAD, "explore"), FLASH);
	assert.deepEqual(mod.resolveRule(RULES, LEAD, "review"), GLM);
	assert.equal(mod.resolveRule(RULES, LEAD, "build"), undefined);
	assert.equal(mod.resolveRule(RULES, GLM, "explore"), undefined);
});

test("decideRoute: explicit › type rule › lead pair › team default › nothing; forks and resumes never route", () => {
	const base = { types: TYPES, rules: RULES, pairs: [], lead: LEAD, declared: undefined, teamDefault: undefined, label: "Explore: auth", presetId: undefined, inheritsContext: false, fresh: true };
	assert.deepEqual(mod.decideRoute(base), { reason: "routed", typeId: "explore", route: FLASH, via: "type" });
	assert.deepEqual(mod.decideRoute({ ...base, label: "review this", presetId: "reviewer" }), { reason: "routed", typeId: "review", route: GLM, via: "type" });
	// Without a pair, an untyped or rule-less delegation is left alone.
	assert.deepEqual(mod.decideRoute({ ...base, label: "write the docs" }), { reason: "untyped" });
	assert.deepEqual(mod.decideRoute({ ...base, label: "实现登录" }), { reason: "no-rule", typeId: "build" });
	// A lead pair applies to every teammate this lead starts, typed or not, and loses to a type rule.
	const pairs = [{ lead: LEAD, model: FLASH }, { lead: GLM, model: GLM }];
	assert.deepEqual(mod.decideRoute({ ...base, pairs, label: "write the docs" }), { reason: "routed", typeId: undefined, route: FLASH, via: "pair" });
	assert.deepEqual(mod.decideRoute({ ...base, pairs, label: "实现登录" }), { reason: "routed", typeId: "build", route: FLASH, via: "pair" }, "a type without its own rule falls through to the pair");
	assert.deepEqual(mod.decideRoute({ ...base, pairs, label: "review this", presetId: "reviewer" }), { reason: "routed", typeId: "review", route: GLM, via: "type" }, "the type rule wins over the pair");
	assert.deepEqual(mod.decideRoute({ ...base, pairs, lead: GLM, label: "write the docs" }), { reason: "already", typeId: undefined, route: GLM, via: "pair" }, "a pair equal to the lead's own model needs no selection");
	assert.deepEqual(mod.decideRoute({ ...base, pairs, inheritsContext: true }), { reason: "fork" });
	assert.deepEqual(mod.decideRoute({ ...base, pairs, fresh: false }), { reason: "not-fresh" });
	// The team default (declared by the tool from the Host setting) does not block routing...
	assert.deepEqual(mod.decideRoute({ ...base, declared: GLM, teamDefault: GLM }), { reason: "routed", typeId: "explore", route: FLASH, via: "type" });
	// ...but a route the lead chose itself does.
	assert.deepEqual(mod.decideRoute({ ...base, declared: GLM }), { reason: "explicit", declared: GLM });
	assert.deepEqual(mod.decideRoute({ ...base, pairs, declared: GLM }), { reason: "explicit", declared: GLM }, "explicit beats the pair too");
	// A rule that equals what the child already runs needs no selection.
	assert.deepEqual(mod.decideRoute({ ...base, rules: [{ lead: LEAD, type: "explore", model: LEAD }] }), { reason: "already", typeId: "explore", route: LEAD, via: "type" });
	assert.deepEqual(mod.decideRoute({ ...base, declared: FLASH, teamDefault: FLASH, rules: [{ lead: LEAD, type: "explore", model: FLASH }] }), { reason: "already", typeId: "explore", route: FLASH, via: "type" });
	// The team default is applied by this plugin itself (step 3): below the type rule and the pair, above nothing.
	assert.deepEqual(mod.decideRoute({ ...base, teamDefault: FLASH, label: "write the docs" }), { reason: "routed", typeId: undefined, route: FLASH, via: "team-default" }, "an untyped teammate takes the team default");
	assert.deepEqual(mod.decideRoute({ ...base, teamDefault: FLASH, label: "实现登录" }), { reason: "routed", typeId: "build", route: FLASH, via: "team-default" }, "a typed teammate without a rule falls through to the team default");
	assert.deepEqual(mod.decideRoute({ ...base, teamDefault: FLASH, declared: FLASH, label: "write the docs" }), { reason: "already", typeId: undefined, route: FLASH, via: "team-default" }, "a child the shipped tool already started on the team default needs no selection");
	assert.deepEqual(mod.decideRoute({ ...base, teamDefault: LEAD, label: "write the docs" }), { reason: "already", typeId: undefined, route: LEAD, via: "team-default" }, "a team default equal to the lead's own model needs no selection");
	assert.deepEqual(mod.decideRoute({ ...base, pairs, teamDefault: GLM, label: "write the docs" }), { reason: "routed", typeId: undefined, route: FLASH, via: "pair" }, "the pair still beats the team default");
	assert.deepEqual(mod.decideRoute({ ...base, pairs: [{ lead: LEAD, model: GLM }], teamDefault: GLM, declared: GLM, label: "write the docs" }), { reason: "already", typeId: undefined, route: GLM, via: "pair" }, "a pair equal to the declared team default is recognised as already applied");
});

test("officialRoutingOf reads the subagent tool rows, top-level and inside presets, and says whether the shipped routing still acts", () => {
	const row = (modelSelection, extra = {}) => ({ id: "tool-subagent", name: "@deepseek-ai/dsh-tool-subagent", config: { provider: "spawn", toolName: "subagent", ...(modelSelection === undefined ? {} : { modelSelection }), ...extra } });
	const fork = { id: "tool-subagent-fork", name: "@deepseek-ai/dsh-tool-subagent", config: { provider: "fork", toolName: "subagent_fork" } };
	const group = (tool) => [{ id: "delegation", name: "cordis:group", group: true, config: [tool, fork] }];
	const preset = (id, plugins) => ({ options: { id, name: "@deepseek-ai/dsh-agent-preset", config: { id, order: 1, plugins } } });
	assert.deepEqual(mod.officialRoutingOf(undefined), { state: "unknown", rows: 0, active: 0 }, "no config editor, no verdict");
	assert.deepEqual(mod.officialRoutingOf([]), { state: "none", rows: 0, active: 0 }, "a composition without the subagent tool");
	assert.deepEqual(mod.officialRoutingOf([{ options: { id: "tool-subagent", name: "@deepseek-ai/dsh-tool-subagent", config: { modelSelection: true } } }]), { state: "active", rows: 1, active: 1 }, "a top-level row counts too");
	assert.deepEqual(mod.officialRoutingOf([preset("standard", group(row(true, { modelDiscovery: true }))), preset("ptc", group(row(true)))]), { state: "active", rows: 4, active: 2 }, "every subagent tool row counts; only modelSelection marks one active");
	assert.deepEqual(mod.officialRoutingOf([preset("standard", group(row(false, { modelDiscovery: false }))), preset("ptc", group(row(false)))]), { state: "bypassed", rows: 4, active: 0 });
	assert.deepEqual(mod.officialRoutingOf([{ options: { id: "compaction-basic", name: "@deepseek-ai/dsh-compaction-basic", config: { thresholdRatio: 0.8 } } }]), { state: "none", rows: 0, active: 0 }, "other rows are ignored");
});

test("normalizePairs validates lead→teammate pairs and keeps the last pair per lead; resolvePair reads one back", () => {
	const pairs = mod.normalizePairs([
		{ lead: LEAD, model: FLASH },
		{ lead: LEAD, model: GLM },
		{ lead: GLM, model: { provider: "p", model: "m" } },
	]);
	assert.deepEqual(pairs, [{ lead: LEAD, model: GLM }, { lead: GLM, model: { provider: "p", model: "m" } }]);
	assert.deepEqual(mod.resolvePair(pairs, LEAD), GLM);
	assert.equal(mod.resolvePair(pairs, FLASH), undefined);
	assert.equal(mod.resolvePair([], LEAD), undefined);
	assert.throws(() => mod.normalizePairs([{ lead: LEAD }]), /model/);
	assert.throws(() => mod.normalizePairs([{ lead: { provider: "", model: "x" }, model: FLASH }]), /非空字符串/);
	assert.throws(() => mod.normalizePairs("nope"), /数组/);
	assert.throws(() => mod.normalizePairs([42]), /对象/);
});

test("decodeAction accepts read/write/reset and validates the write payload", () => {
	assert.deepEqual(mod.decodeAction({ action: "read" }), { action: "read" });
	assert.deepEqual(mod.decodeAction({ action: "reset" }), { action: "reset" });
	const write = mod.decodeAction({ action: "write", expectedRevision: 3, types: [{ id: "explore", label: "x" }], rules: [{ lead: LEAD, type: "explore", model: FLASH }], pairs: [{ lead: LEAD, model: GLM }] });
	assert.equal(write.expectedRevision, 3);
	assert.deepEqual(write.types, [{ id: "explore", label: "x", keywords: [], preset: "" }]);
	assert.deepEqual(write.rules, [{ lead: LEAD, type: "explore", model: FLASH }]);
	assert.deepEqual(write.pairs, [{ lead: LEAD, model: GLM }]);
	assert.deepEqual(mod.decodeAction({ action: "write", expectedRevision: 0 }).pairs, [], "pairs default to none");
	assert.deepEqual(mod.decodeAction({ action: "write", expectedRevision: 0 }).limits, [], "limits default to none");
	assert.deepEqual(mod.decodeAction({ action: "write", expectedRevision: 0 }).leads, [], "leads default to none");
	assert.deepEqual(mod.decodeAction({ action: "write", expectedRevision: 0, leads: [LEAD, GLM, LEAD] }).leads, [LEAD, GLM], "the lead-card list is validated and de-duplicated in order");
	assert.equal(mod.decodeAction({ action: "write", expectedRevision: 0 }).teamModeGate, undefined, "a write without the gate keeps the document's value");
	assert.equal(mod.decodeAction({ action: "write", expectedRevision: 0, teamModeGate: false }).teamModeGate, false);
	assert.throws(() => mod.decodeAction({ action: "write", expectedRevision: 0, teamModeGate: "no" }), /teamModeGate/);
	assert.throws(() => mod.decodeAction({ action: "write", expectedRevision: 0, leads: [{}] }), /leads\[0\]/);
	assert.throws(() => mod.normalizeLeads("nope"), /数组/);
	assert.deepEqual(mod.normalizeLeads([]), []);
	assert.deepEqual(mod.decodeAction({ action: "write", expectedRevision: 0 }).compaction, undefined, "no compaction patch by default");
	assert.deepEqual(mod.decodeAction({ action: "write", expectedRevision: 0, compaction: { thresholdRatio: 0.7, policies: [{ provider: "p", model: "m", thresholdRatio: 0.6 }, { provider: "p", model: "x", thresholdRatio: null }] } }).compaction, { thresholdRatio: 0.7, policies: [{ provider: "p", model: "m", thresholdRatio: 0.6 }, { provider: "p", model: "x", thresholdRatio: null }] }, "null removes a policy");
	assert.throws(() => mod.decodeAction({ action: "write", expectedRevision: 0, compaction: { thresholdRatio: 1.5 } }), /thresholdRatio/);
	assert.throws(() => mod.decodeAction({ action: "write", expectedRevision: 0, compaction: { policies: "x" } }), /policies/);
	assert.deepEqual(mod.decodeAction({ action: "write", expectedRevision: 0, limits: [{ lead: LEAD, limit: "3" }] }).limits, [{ lead: LEAD, limit: 3 }], "string limits coerce to integers");
	assert.throws(() => mod.decodeAction({ action: "write", expectedRevision: 0, limits: [{ lead: LEAD, limit: 0 }] }), /limits\[0\]\.limit/);
	assert.throws(() => mod.decodeAction({ action: "write", expectedRevision: 0, limits: [{ lead: LEAD }] }), /limits\[0\]\.limit/);
	assert.throws(() => mod.decodeAction({ action: "write", expectedRevision: 0, pairs: [{ lead: LEAD }] }), /pairs\[0\]\.model/);
	assert.throws(() => mod.decodeAction({ action: "write", expectedRevision: -1 }), /expectedRevision/);
	assert.throws(() => mod.decodeAction({ action: "write", expectedRevision: "1" }), /expectedRevision/);
	assert.throws(() => mod.decodeAction({ action: "nope" }), /未知的 action/);
	assert.throws(() => mod.decodeAction(null), /对象/);
	assert.throws(() => mod.decodeAction({ action: "write", expectedRevision: 0, rules: [{ lead: LEAD, type: "explore" }] }), /model/);
});

test("DocumentStore round-trips atomically, bumps revisions, survives reload, ignores junk, and clears", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "team-model-"));
	try {
		const file = path.join(dir, "nested", "state.json");
		const store = new mod.DocumentStore(file);
		store.load();
		assert.equal(store.get(), null, "missing file means no document");
		assert.equal(store.set(TYPES, RULES, [{ lead: LEAD, model: FLASH }], [], 8, [GLM]), 1);
		assert.equal(store.get().revision, 1);
		assert.equal(store.get().teamModeGate, true, "the gate is on unless the user switches it off");
		assert.deepEqual(store.get().pairs, [{ lead: LEAD, model: FLASH }]);
		assert.deepEqual(store.get().leads, [GLM], "the lead-card list round-trips");
		assert.equal(store.set(TYPES, RULES, [], [], null, [GLM], false), 2);
		assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).teamModeGate, false, "the gate choice is persisted");
		const reloaded = new mod.DocumentStore(file);
		reloaded.load();
		assert.equal(reloaded.get().teamModeGate, false, "and survives a reload");
		// A document written before pairs existed loads with none.
		fs.writeFileSync(file, JSON.stringify({ version: 1, revision: 5, types: [], rules: [] }), "utf8");
		const legacy = new mod.DocumentStore(file);
		legacy.load();
		assert.deepEqual(legacy.get().pairs, []);
		assert.equal(legacy.get().teamModeGate, true, "a document written before the gate existed refuses delegations while Team is off");
		assert.equal(store.set(TYPES, RULES), 3);
		assert.equal(fs.readFileSync(file, "utf8").includes('"explore"'), true);
		const again = new mod.DocumentStore(file);
		again.load();
		assert.deepEqual(again.get().types, TYPES);
		assert.equal(again.set([], []), 4);
	assert.deepEqual(fs.readdirSync(path.dirname(file)), ["state.json", "state.json.bak"], "temp file is renamed away; the replaced revision stays as the backup");

		fs.writeFileSync(file, "{ not json", "utf8");
		const corrupt = new mod.DocumentStore(file);
		corrupt.load();
		assert.equal(corrupt.get(), null, "unreadable document reads as absent");

		fs.writeFileSync(file, JSON.stringify({ version: 99, revision: 1, types: [], rules: [] }), "utf8");
		const future = new mod.DocumentStore(file);
		future.load();
		assert.equal(future.get(), null, "a newer format reads as absent");

		future.set(TYPES, []);
		future.clear();
		assert.equal(future.get(), null);
		assert.equal(fs.existsSync(file), false);
		future.clear();
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("every save and reset keeps the configuration they replace as state.json.bak, so nothing saved is ever lost", () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "team-model-home-"));
	try {
		const file = path.join(home, "team-model", "state.json");
		const store = new mod.DocumentStore(file);
		assert.equal(fs.existsSync(file + ".bak"), false, "no backup before there is anything to lose");

		const first = store.set(TYPES, RULES);
		assert.equal(fs.existsSync(file + ".bak"), false, "the first save replaces nothing");
		const second = store.set(TYPES.slice(0, 1), []);
		const backup = JSON.parse(fs.readFileSync(file + ".bak", "utf8"));
		assert.equal(backup.revision, first, "the second save keeps the revision it replaced");
		assert.deepEqual(backup.rules, RULES, "with its rules intact");
		assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).revision, second);

		store.clear();
		assert.equal(fs.existsSync(file), false, "reset removes the document");
		const kept = JSON.parse(fs.readFileSync(file + ".bak", "utf8"));
		assert.equal(kept.revision, second, "and keeps what it removed");
		assert.deepEqual(kept.types.map((type) => type.id), ["explore"]);

		// The copy is a courtesy: a file that cannot be backed up must not block the save.
		const plain = path.join(home, "plain.json");
		fs.writeFileSync(plain, JSON.stringify({ version: mod.STATE_VERSION, revision: 7, types: [] }));
		fs.mkdirSync(plain + ".bak");
		const warn = console.warn;
		const warnings = [];
		console.warn = (message) => { warnings.push(String(message)); };
		try {
			const strict = new mod.DocumentStore(plain);
			strict.load();
			assert.equal(strict.set([], []), 8, "the save goes through");
		} finally {
			console.warn = warn;
			fs.chmodSync(home, 0o755);
		}
		assert.equal(warnings.filter((message) => message.includes("backup")).length, 1, "and says the backup was skipped");
	} finally {
		fs.rmSync(home, { recursive: true, force: true });
	}
});

test("promptHintText lists the types for the lead and is empty without types", () => {
	assert.equal(mod.promptHintText([], LEAD), "");
	const text = mod.promptHintText(TYPES);
	assert.match(text, /subagent/);
	assert.match(text, /- explore \(探索, preset ptc\): explore, search, find, 调研/);
	assert.match(text, /- explore \(探索, preset ptc\): explore, search, find, 调研/);
	assert.match(text, /- review \(审查\): review/, "an inherited preset is not mentioned");
	assert.equal(mod.promptHintText([{ id: "explore", label: "探索", preset: "ptc", keywords: ["explore", "search", "explore"] }]).split("\n").at(-1), "- explore (探索, preset ptc): explore, search", "the id is listed once even when the keywords repeat it");
});

function stubContext({ home, config = {}, teamDefault = undefined, catalog = null, provider = { name: "spawn", inheritsParentContext: false }, presets: presetOptions = undefined, teamMode = undefined } = {}) {
	const handlers = new Map();
	const effects = [];
	const logs = [];
	const sections = [];
	const registered = [];
	const presetSelects = [];
	const httpHandlers = [];
	const guards = [];
	const tree = { running: 0 };
	const settingsUpdates = [];
	const shippedCap = { value: 8 };
	// Agent preset declarations as the config editor sees them (plugins with !!js markers kept as plain objects).
	const presetEdits = [];
	const presets = (presetOptions ?? [{ id: "standard", config: { id: "standard", order: 1, plugins: [{ id: "tool-bash", name: "@deepseek-ai/dsh-tool-bash", disabled: { __jsExpr: "process.platform === 'win32'" } }, { id: "compaction", name: "cordis:group", group: true, isolate: { compaction: true }, config: [{ id: "compaction-basic", name: "@deepseek-ai/dsh-compaction-basic" }] }, { id: "delegation", name: "cordis:group", group: true, config: [{ id: "tool-subagent", name: "@deepseek-ai/dsh-tool-subagent", config: { provider: "spawn", toolName: "subagent", modelSelection: true, modelDiscovery: true } }, { id: "tool-subagent-fork", name: "@deepseek-ai/dsh-tool-subagent", config: { provider: "fork", toolName: "subagent_fork" } }] }] } }]).map((preset) => ({ ...preset, config: JSON.parse(JSON.stringify(preset.config)) }));
	const ctx = {
		logger: { info: (m) => logs.push(["info", m]), warn: (m) => logs.push(["warn", m]) },
		effect: (fn, label) => { const dispose = fn(); effects.push({ dispose, label }); return dispose; },
		on: (name, listener) => { handlers.set(name, listener); return () => handlers.delete(name); },
		get: (name) => {
			switch (name) {
				case "subagentModelSelection": return teamDefault === undefined ? { defaultRoute: () => undefined } : { defaultRoute: () => teamDefault };
				case "subagents": return { get maxActiveSubagents() { return shippedCap.value; }, getProvider: (n) => (n === provider.name ? provider : n === "fork" ? { name: "fork", inheritsParentContext: true } : undefined), rootOf: () => ({ model: { current: () => LEAD } }), capacityOf: () => ({ running: tree.running, limit: shippedCap.value }) };
				case "settings": return { update: async (ns, patch) => { settingsUpdates.push({ ns, patch }); if (ns === "subagent" && Number.isSafeInteger(patch.maxActiveSubagents)) shippedCap.value = patch.maxActiveSubagents; } };
				case "tools": return { guard: (fn) => { guards.push(fn); return () => {}; } };
				case "configEditor": return { entries: () => presets.map((preset) => ({ options: { id: preset.id, name: "@deepseek-ai/dsh-agent-preset", config: preset.config } })), edit: async (entry, change) => { const next = change(); const preset = presets.find((item) => item.id === entry.options.id); presetEdits.push({ id: preset.id, next: JSON.parse(JSON.stringify(next)) }); preset.config = next; } };
				case "agents": return { get: (id) => (id === "parent-1" ? { model: { current: () => LEAD } } : undefined) };
				case "llm": return catalog === null ? undefined : { isModelInCatalog: async (p, m) => catalog.some((r) => r.provider === p && r.model === m) };
				case "systemPrompt": return { getSectionOrder: () => 2800, section: (def) => { sections.push(def); return () => {}; } };
				case "agentPresets": return { composedPreset: () => "standard", select: async (agent, id) => { presetSelects.push({ id: agent.id, preset: id }); return id; } };
				case "webServer": return { register: ({ handler }) => { httpHandlers.push(handler); return () => {}; } };
				// `teamMode`: a boolean, or a function of the agent (undefined = the composition has no Team service).
				case "agentTeams": return teamMode === undefined ? undefined : { isEnabled: (agent) => (typeof teamMode === "function" ? teamMode(agent) : teamMode) };
				default: return undefined;
			}
		},
	};
	return { ctx, handlers, effects, logs, sections, home, presetSelects, httpHandlers, guards, tree, settingsUpdates, shippedCap, presets, presetEdits };
}

/** A fresh child as `agent/created` sees it: header, log with the descriptor, and a recording model. */
function child({ label, provider = "spawn", agentPreset = undefined, declared = undefined, presetHeader = undefined, id = "child-1" } = {}) {
	const selections = [];
	const events = [{ type: "subagent/descriptor", data: { version: 3, mode: "continuable", provider, label, ...(declared === undefined ? {} : { agentProvider: declared.provider, agentModel: declared.model }) } }];
	return {
		id,
		session: { header: { id, origin: "subagent", parentSession: "parent-1", isSeeded: false, ...(presetHeader === undefined ? {} : { agentPreset: presetHeader }) }, readEvents: async () => events },
		model: { select: (selection) => { selections.push(selection); } },
		selections,
	};
}

test("apply routes a fresh typed teammate before its first step and leaves every other child alone", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "team-model-home-"));
	const previousHome = process.env.DSH_HOME;
	process.env.DSH_HOME = home;
	try {
		const stub = stubContext({ home, config: { types: TYPES, rules: RULES }, catalog: [LEAD, FLASH, GLM] });
		mod.apply(stub.ctx, { types: TYPES, rules: RULES });
		assert.ok(stub.handlers.has("agent/created"));
		assert.equal(stub.sections.length, 1, "one prompt hint while types exist");
		const created = stub.handlers.get("agent/created");

		const typed = child({ label: "Explore: find auth entry points" });
		await created({ agent: typed, source: "startup" });
		assert.deepEqual(typed.selections, [FLASH], "typed teammate gets the explore model");
		assert.deepEqual(stub.presetSelects, [{ id: "child-1", preset: "ptc" }], "the type's preset is applied before the model");

		// A matched type with a preset composes the teammate with it before its first step.
		assert.deepEqual(stub.presetSelects, [{ id: "child-1", preset: "ptc" }], "the explore teammate is switched to the ptc preset");
		const byKeyword = child({ label: "review this" });
		await created({ agent: byKeyword, source: "startup" });
		assert.deepEqual(byKeyword.selections, [GLM], "a keyword-matched review teammate gets the review model");
		assert.ok(!stub.presetSelects.some((entry) => entry.id === "child-1" && entry.preset === ""), "a type without a preset inherits the lead's composition");
		const untypedBefore = child({ label: "write the docs" });
		await created({ agent: untypedBefore, source: "startup" });
		assert.equal(stub.presetSelects.length, 1, "untyped delegations keep the lead's preset");

		const untyped = child({ label: "write the docs" });
		await created({ agent: untyped, source: "startup" });
		assert.deepEqual(untyped.selections, [], "untyped delegation keeps the inherited route");

		const resumed = child({ label: "Explore: again" });
		await created({ agent: resumed, source: "resume" });
		assert.deepEqual(resumed.selections, [], "a resumed child keeps its recorded model");

		const fork = child({ label: "Explore: forked", provider: "fork" });
		await created({ agent: fork, source: "startup" });
		assert.deepEqual(fork.selections, [], "a fork shares the lead's conversation and follows the lead");

		const explicit = child({ label: "Explore: explicit", declared: GLM });
		await created({ agent: explicit, source: "startup" });
		assert.deepEqual(explicit.selections, [], "an explicit lead choice wins over the type rule");

		const teamDefault = child({ label: "Explore: with team default", declared: GLM });
		const stub2 = stubContext({ home, config: { types: TYPES, rules: RULES }, teamDefault: GLM, catalog: [LEAD, FLASH, GLM] });
		mod.apply(stub2.ctx, { types: TYPES, rules: RULES });
		await stub2.handlers.get("agent/created")({ agent: teamDefault, source: "startup" });
		assert.deepEqual(teamDefault.selections, [FLASH], "the team default does not block the type rule");

		// With the shipped tool-level routing off, a child inherits the lead's model and this plugin applies the team default itself.
		const stub2b = stubContext({ home, config: { types: TYPES, rules: RULES }, teamDefault: FLASH, catalog: [LEAD, FLASH, GLM] });
		mod.apply(stub2b.ctx, { types: TYPES, rules: RULES });
		const byTeamDefault = child({ label: "write the docs" });
		await stub2b.handlers.get("agent/created")({ agent: byTeamDefault, source: "startup" });
		assert.deepEqual(byTeamDefault.selections, [FLASH], "an untyped teammate without a pair takes the team default");
		assert.ok(stub2b.logs.some(([, message]) => /under the team default for/.test(message)), "the log names the team default as the source");
		const declaredDefault = child({ label: "write the docs", declared: FLASH });
		await stub2b.handlers.get("agent/created")({ agent: declaredDefault, source: "startup" });
		assert.deepEqual(declaredDefault.selections, [], "a child the shipped tool already started on the team default is left as it is");
		const sameAsLead = child({ label: "write the docs" });
		const stub2c = stubContext({ home, config: { types: TYPES, rules: RULES }, teamDefault: LEAD, catalog: [LEAD, FLASH, GLM] });
		mod.apply(stub2c.ctx, { types: TYPES, rules: RULES });
		await stub2c.handlers.get("agent/created")({ agent: sameAsLead, source: "startup" });
		assert.deepEqual(sameAsLead.selections, [], "a team default equal to the lead's model needs no selection");

		const unknownModel = child({ label: "Explore: unknown model" });
		const stub3 = stubContext({ home, config: { types: TYPES, rules: [{ lead: LEAD, type: "explore", model: { provider: "nope", model: "gone" } }] }, catalog: [LEAD] });
		mod.apply(stub3.ctx, { types: TYPES, rules: [{ lead: LEAD, type: "explore", model: { provider: "nope", model: "gone" } }] });
		await stub3.handlers.get("agent/created")({ agent: unknownModel, source: "startup" });
		assert.deepEqual(unknownModel.selections, [], "a route outside the catalog is skipped");
		assert.ok(stub3.logs.some(([level, message]) => level === "warn" && /not in the catalog/.test(message)));

		// A lead pair routes an untyped teammate; the type rule still wins for a typed one.
		const paired = stubContext({ home, config: { types: TYPES, rules: RULES, pairs: [{ lead: LEAD, model: FLASH }] }, catalog: [LEAD, FLASH, GLM] });
		mod.apply(paired.ctx, { types: TYPES, rules: RULES, pairs: [{ lead: LEAD, model: FLASH }] });
		const untypedPair = child({ label: "write the docs" });
		await paired.handlers.get("agent/created")({ agent: untypedPair, source: "startup" });
		assert.deepEqual(untypedPair.selections, [FLASH], "untyped teammate takes the lead pair");
		const typedPair = child({ label: "review this", presetHeader: "reviewer" });
		await paired.handlers.get("agent/created")({ agent: typedPair, source: "startup" });
		assert.deepEqual(typedPair.selections, [GLM], "type rule beats the pair");

		// A preset the registry refuses (unknown id, locked session…) is logged and routing continues.
		const failing = stubContext({ home, config: { types: TYPES, rules: RULES }, catalog: [LEAD, FLASH, GLM] });
		const originalGet = failing.ctx.get;
		failing.ctx.get = (name) => (name === "agentPresets" ? { composedPreset: () => "standard", select: async () => { throw new Error("agent-preset/locked"); } } : originalGet(name));
		mod.apply(failing.ctx, { types: TYPES, rules: RULES });
		const lockedChild = child({ label: "Explore: locked" });
		await failing.handlers.get("agent/created")({ agent: lockedChild, source: "startup" });
		assert.deepEqual(lockedChild.selections, [FLASH], "routing still happens when the preset switch fails");
		assert.ok(failing.logs.some(([level, message]) => level === "warn" && /was not applied/.test(message)));

		const root = { id: "root-1", session: { header: { id: "root-1" }, events: [] }, model: { select: () => { throw new Error("must not select"); } } };
		await created({ agent: root, source: "startup" });
	} finally {
		if (previousHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previousHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

/* ------------------------------------------------------------------ */
/* cold start                                                          */
/* ------------------------------------------------------------------ */

/**
 * A Cordis-shaped context at cold start. Rows are started in tree order
 * without waiting for async inits, so while `apply` runs no service's
 * providing fiber is active yet: `get(name)` answers `undefined` until the
 * test activates the service. `inject(deps, callback)` mirrors the Loader:
 * the callback runs on a later microtask once every dep is active, gets a
 * scope that resolves those deps and owns the effects it makes, and runs
 * again after a dep goes away and comes back.
 */
function coldContext() {
	const services = new Map();
	const fibers = [];
	const listeners = new Map();
	const effects = [];
	const logs = [];
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const enter = (fiber) => {
		const disposers = [];
		const scope = {
			effect: (fn) => {
				const dispose = fn();
				disposers.push(dispose);
				return dispose;
			},
		};
		for (const name of fiber.deps) Object.defineProperty(scope, name, { get: () => services.get(name).value });
		fiber.leave = () => {
			for (const dispose of disposers.splice(0).reverse()) dispose();
			fiber.leave = undefined;
		};
		fiber.callback(scope);
	};
	const refresh = (fiber) => {
		const ready = fiber.deps.every((name) => services.get(name)?.active === true);
		if (ready === fiber.active) return;
		fiber.active = ready;
		if (ready) queueMicrotask(() => { if (fiber.active) enter(fiber); });
		else fiber.leave?.();
	};
	const ctx = {
		logger: { info: (m) => logs.push(["info", m]), warn: (m) => logs.push(["warn", m]) },
		effect: (fn) => {
			const dispose = fn();
			effects.push(dispose);
			return dispose;
		},
		on: (name, listener) => { listeners.set(name, listener); return () => listeners.delete(name); },
		get: (name, strict = true) => {
			const impl = services.get(name);
			return impl !== undefined && (impl.active || !strict) ? impl.value : undefined;
		},
		inject: (deps, callback) => {
			const fiber = { deps: [...deps], callback, active: false, leave: undefined };
			fibers.push(fiber);
			refresh(fiber);
		},
	};
	return {
		ctx, logs, listeners, effects,
		activate: (name, value) => { services.set(name, { value, active: true }); for (const fiber of fibers) refresh(fiber); return settle(); },
		deactivate: (name) => { services.get(name).active = false; for (const fiber of fibers) refresh(fiber); return settle(); },
		settle,
	};
}

/** Recording fakes of the Host services the Host half registers against or reads. */
function coldServices({ teamDefault = undefined, catalog = [LEAD, FLASH, GLM] } = {}) {
	const routes = [];
	const guards = [];
	const sections = [];
	const settingsUpdates = [];
	const shippedCap = { value: 8 };
	const tree = { running: 0 };
	const presetConfig = { id: "standard", order: 1, plugins: [{ id: "compaction", name: "cordis:group", config: [{ id: "compaction-basic", name: "@deepseek-ai/dsh-compaction-basic" }] }] };
	return {
		routes, guards, sections, settingsUpdates, shippedCap,
		values: {
			webServer: { register: (route) => { routes.push(route); return () => routes.splice(routes.indexOf(route), 1); } },
			tools: { guard: (fn) => { guards.push(fn); return () => guards.splice(guards.indexOf(fn), 1); } },
			systemPrompt: { getSectionOrder: () => 2800, section: (def) => { sections.push(def); return () => sections.splice(sections.indexOf(def), 1); } },
			settings: { update: async (ns, patch) => { settingsUpdates.push({ ns, patch }); if (ns === "subagent") shippedCap.value = patch.maxActiveSubagents; } },
			configEditor: { entries: () => [{ options: { id: "standard", name: "@deepseek-ai/dsh-agent-preset", config: presetConfig } }], edit: async () => {} },
			subagentModelSelection: { defaultRoute: () => teamDefault },
			subagents: { get maxActiveSubagents() { return shippedCap.value; }, getProvider: (n) => (n === "spawn" ? { name: "spawn", inheritsParentContext: false } : undefined), rootOf: () => ({ model: { current: () => LEAD } }), capacityOf: () => ({ running: tree.running, limit: shippedCap.value }) },
			agents: { get: (id) => (id === "parent-1" ? { model: { current: () => LEAD } } : undefined) },
			llm: { isModelInCatalog: async (p, m) => catalog.some((r) => r.provider === p && r.model === m) },
			agentPresets: { composedPreset: () => "standard", select: async (agent, id) => id },
		},
		tree,
	};
}

/** The settings page's own request: a same-origin JSON POST through the registered route. */
async function post(route, body) {
	const { EventEmitter } = await import("node:events");
	const request = new EventEmitter();
	request.method = "POST";
	request.headers = { "content-type": "application/json", origin: "http://127.0.0.1:3080", host: "127.0.0.1:3080" };
	const response = { status: 0, body: "", writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
	const settled = new Promise((resolve) => setTimeout(resolve, 0));
	route.handler(request, response);
	request.emit("data", JSON.stringify(body));
	request.emit("end");
	await settled;
	return { status: response.status, body: response.body === "" ? null : JSON.parse(response.body) };
}

async function withHome(run) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "team-model-home-"));
	const previousHome = process.env.DSH_HOME;
	process.env.DSH_HOME = home;
	try {
		return await run(home);
	} finally {
		if (previousHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previousHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
}

test("cold start: apply() sees no active service, and each Host-facing piece registers when its service becomes active", async () => withHome(async () => {
	const stub = coldContext();
	const services = coldServices();
	mod.apply(stub.ctx, { types: TYPES, rules: RULES });
	await stub.settle();
	assert.ok(stub.listeners.has("agent/created"), "the routing listener needs no service and is registered at once");
	assert.equal(services.routes.length, 0, "no route while the web server is not active");
	assert.equal(services.guards.length, 0, "no cap guard while the tool registry is not active");
	assert.equal(services.sections.length, 0, "no prompt hint while the prompt registry is not active");

	// Rows become active in any order, each one on its own.
	await stub.activate("systemPrompt", services.values.systemPrompt);
	assert.equal(services.sections.length, 1, "the prompt hint follows the prompt registry");
	await stub.activate("webServer", services.values.webServer);
	assert.equal(services.routes.length, 1, "the HTTP route follows the web server");
	assert.equal(services.routes[0].kind, "exact");
	assert.equal(services.routes[0].path, mod.ROUTE);
	await stub.activate("tools", services.values.tools);
	assert.equal(services.guards.length, 1, "the cap guard follows the tool registry");

	const read = await post(services.routes[0], { action: "read" });
	assert.equal(read.status, 200, read.body?.error?.message);
	assert.deepEqual(read.body.value.types, TYPES, "the route answers the settings page's first read");

	// A service that restarts takes its registration with it and gets a fresh one.
	await stub.deactivate("webServer");
	assert.equal(services.routes.length, 0, "the route leaves with the web server it was registered on");
	await stub.activate("webServer", services.values.webServer);
	assert.equal(services.routes.length, 1, "and returns with the next web server");
}));

test("cold start: routing reads the team default, the lead, the catalog and the runtime cap when the event fires", async () => withHome(async () => {
	const stub = coldContext();
	// The team default is set, so a teammate declared with it must still take the type rule.
	const services = coldServices({ teamDefault: GLM });
	mod.apply(stub.ctx, { types: TYPES, rules: RULES, limits: [{ lead: LEAD, limit: 12 }] });
	await stub.settle();
	await stub.activate("subagentModelSelection", services.values.subagentModelSelection);
	await stub.activate("subagents", services.values.subagents);
	await stub.activate("agents", services.values.agents);
	await stub.activate("llm", services.values.llm);
	await stub.activate("agentPresets", services.values.agentPresets);

	const withTeamDefault = child({ label: "Explore: with team default", declared: GLM });
	await stub.listeners.get("agent/created")({ agent: withTeamDefault, source: "startup" });
	assert.deepEqual(withTeamDefault.selections, [FLASH], "a teammate declared with the team default is routed by the type rule");

	const explicit = child({ label: "Explore: explicit", declared: GLM, id: "child-2" });
	const other = { ...services.values.subagentModelSelection, defaultRoute: () => FLASH };
	await stub.activate("subagentModelSelection", other);
	await stub.listeners.get("agent/created")({ agent: explicit, source: "startup" });
	assert.deepEqual(explicit.selections, [], "a choice that is neither the team default nor the lead's own stays explicit");

	// The runtime ceiling follows a per-lead cap above the shipped one, pushed once settings is active.
	assert.deepEqual(services.settingsUpdates, [], "nothing is pushed before the settings service is active");
	await stub.activate("settings", services.values.settings);
	assert.deepEqual(services.settingsUpdates, [{ ns: "subagent", patch: { maxActiveSubagents: 12 } }], "the ceiling is raised when settings arrives");
	assert.equal(services.shippedCap.value, 12);
}));

test("cold start: a profile without the web server still routes teammates, and the cap guard refuses at the lead's cap", async () => withHome(async () => {
	const stub = coldContext();
	const services = coldServices();
	mod.apply(stub.ctx, { types: TYPES, rules: RULES, limits: [{ lead: LEAD, limit: 2 }] });
	await stub.settle();
	// webServer is never activated: the settings page is unreachable there, routing is not.
	await stub.activate("subagentModelSelection", services.values.subagentModelSelection);
	await stub.activate("subagents", services.values.subagents);
	await stub.activate("agents", services.values.agents);
	await stub.activate("llm", services.values.llm);
	await stub.activate("agentPresets", services.values.agentPresets);
	await stub.activate("tools", services.values.tools);
	const typed = child({ label: "Explore: no web server" });
	await stub.listeners.get("agent/created")({ agent: typed, source: "startup" });
	assert.deepEqual(typed.selections, [FLASH], "teammates are routed without the web server");

	services.tree.running = 2;
	const denial = services.guards[0]({ name: "subagent", agent: { id: "any" } });
	assert.equal(denial?.info?.code, "TEAM_SIZE_CAP", "the guard refuses at the per-lead cap");
	services.tree.running = 1;
	assert.equal(services.guards[0]({ name: "subagent", agent: { id: "any" } }), undefined, "and lets the next teammate through");
	assert.equal(services.guards[0]({ name: "bash", agent: { id: "any" } }), undefined, "other tools are not guarded");
}));

test("cold start: the read view serves compaction and the runtime cap once their services are active; the prompt hint retires with the last type", async () => withHome(async () => {
	const stub = coldContext();
	const services = coldServices();
	mod.apply(stub.ctx, { types: TYPES, rules: RULES });
	await stub.settle();
	await stub.activate("webServer", services.values.webServer);
	const early = await post(services.routes[0], { action: "read" });
	assert.equal(early.status, 200);
	assert.equal(early.body.value.globalLimit, null, "the shipped cap is unknown while the subagent runtime is not active");
	assert.equal(early.body.value.compaction.served, false, "compaction is unserved while the config editor is not active");

	await stub.activate("subagents", services.values.subagents);
	await stub.activate("configEditor", services.values.configEditor);
	await stub.activate("systemPrompt", services.values.systemPrompt);
	const late = await post(services.routes[0], { action: "read" });
	assert.equal(late.body.value.globalLimit, 8, "the shipped cap reads back once the runtime is active");
	assert.deepEqual(late.body.value.compaction, { served: true, presets: ["standard"], thresholdRatio: mod.COMPACTION_DEFAULT_RATIO, modelPolicies: [] });
	assert.equal(services.sections.length, 1, "the hint is up while a type exists");

	// Removing the last type retires the hint; the section text always reflects the saved types.
	const cleared = await post(services.routes[0], { action: "write", expectedRevision: late.body.value.revision, types: [] });
	assert.equal(cleared.status, 200, cleared.body?.error?.message);
	assert.equal(services.sections.length, 0, "the hint is retired with the last type");
	const restored = await post(services.routes[0], { action: "write", expectedRevision: cleared.body.value.revision, types: TYPES, rules: RULES });
	assert.equal(restored.status, 200, restored.body?.error?.message);
	assert.equal(services.sections.length, 1, "and returns with the next type");
	await stub.activate("subagentModelSelection", services.values.subagentModelSelection);
	await stub.activate("subagents", services.values.subagents);
	await stub.activate("agents", services.values.agents);
	await stub.activate("llm", services.values.llm);
	await stub.activate("agentPresets", services.values.agentPresets);
	const typed = child({ label: "Explore: after a write" });
	await stub.listeners.get("agent/created")({ agent: typed, source: "startup" });
	assert.deepEqual(typed.selections, [FLASH], "the listener reads the saved rules");
}));

test("contexts without ctx.inject register through ctx.get as before", async () => withHome(async () => {
	const stub = stubContext({ home: process.env.DSH_HOME, catalog: [LEAD, FLASH, GLM] });
	mod.apply(stub.ctx, { types: TYPES, rules: RULES });
	assert.equal(stub.httpHandlers.length, 1);
	assert.equal(stub.guards.length, 1);
	assert.equal(stub.sections.length, 1);
}));

test("Team mode off: the type hint is withheld and subagent delegations are refused; Team on or no Team service keeps the routing", async () => withHome(async () => {
	const teamOff = { id: "team-off", session: { header: { id: "team-off", origin: "root" } } };
	const teamOn = { id: "team-on", session: { header: { id: "team-on", origin: "root" } } };
	const child_ = { id: "child", session: { header: { id: "child", origin: "subagent" } } };
	const off = stubContext({ home: process.env.DSH_HOME, catalog: [LEAD, FLASH, GLM], teamMode: (agent) => agent?.id !== "team-off" });
	mod.apply(off.ctx, { types: TYPES, rules: RULES });
	assert.equal(off.sections.length, 1, "the hint section is registered while a type exists");
	const text = (agent) => off.sections[0].text({ agent });
	assert.equal(text(teamOff), "", "no teammate-type hint for a root whose Team mode is off");
	assert.match(text(teamOn), /Teammate types route/, "Team on: the lead is taught to label its delegations");
	assert.equal(text(child_), "", "teammates never see the hint");
	assert.match(text(undefined), /Teammate types route/, "an unknown agent is not gated");
	const deny = off.guards[0]({ name: "subagent", agent: teamOff });
	assert.equal(deny?.info?.code, "TEAM_MODE_OFF", "a delegation in a Team-off session is refused");
	assert.match(deny.reason, /Agent Teams is turned off/);
	assert.equal(off.guards[0]({ name: "subagent_fork", agent: teamOff })?.info?.code, "TEAM_MODE_OFF", "forks are refused too");
	assert.equal(off.guards[0]({ name: "subagent", agent: teamOn }), undefined, "Team on: the delegation goes through (below the cap)");
	assert.equal(off.guards[0]({ name: "bash", agent: teamOff }), undefined, "other tools are never refused by the gate");
	assert.equal(off.guards[0]({ name: "subagent", agent: undefined }), undefined, "a call without an agent is not gated");

	// The switch in the settings page turns the refusal off; the hint stays hidden with Team off.
	const open = stubContext({ home: process.env.DSH_HOME, catalog: [LEAD, FLASH, GLM], teamMode: false, config: { teamModeGate: false } });
	mod.apply(open.ctx, { types: TYPES, rules: RULES, teamModeGate: false });
	assert.equal(open.guards[0]({ name: "subagent", agent: teamOn }), undefined, "gate off: delegations are allowed even with Team mode off");
	assert.equal(open.sections[0].text({ agent: teamOn }), "", "the hint is still withheld while Team mode is off");

	// A composition without the Team service (or one that cannot answer) is never gated.
	const none = stubContext({ home: process.env.DSH_HOME, catalog: [LEAD, FLASH, GLM] });
	mod.apply(none.ctx, { types: TYPES, rules: RULES });
	assert.equal(none.guards[0]({ name: "subagent", agent: teamOff }), undefined, "no Team service: nothing is refused");
	assert.match(none.sections[0].text({ agent: teamOff }), /Teammate types route/, "no Team service: the hint stays");
	const broken = stubContext({ home: process.env.DSH_HOME, catalog: [LEAD, FLASH, GLM], teamMode: () => { throw new Error("no live root"); } });
	mod.apply(broken.ctx, { types: TYPES, rules: RULES });
	assert.equal(broken.guards[0]({ name: "subagent", agent: teamOff }), undefined, "a Team service that throws is not treated as Team off");
	assert.equal(mod.teamModeDenial(false, false), undefined);
	assert.equal(mod.teamModeDenial(null, true), undefined);
	assert.equal(mod.teamModeDenial(true, true), undefined);
	assert.equal(mod.teamModeDenial(false, true)?.info?.code, "TEAM_MODE_OFF");
}));

test("the Team-mode gate rides on the routing document: read, write and reset through the settings route", async () => withHome(async () => {
	const stub = coldContext();
	const services = coldServices();
	mod.apply(stub.ctx, { types: TYPES, rules: RULES });
	await stub.settle();
	await stub.activate("webServer", services.values.webServer);
	const first = await post(services.routes[0], { action: "read" });
	assert.equal(first.body.value.teamModeGate, true, "the row's default gates while no document exists");
	const saved = await post(services.routes[0], { action: "write", expectedRevision: first.body.value.revision, types: TYPES, rules: RULES, teamModeGate: false });
	assert.equal(saved.status, 200, saved.body?.error?.message);
	assert.equal(saved.body.value.teamModeGate, false);
	const reread = await post(services.routes[0], { action: "read" });
	assert.equal(reread.body.value.teamModeGate, false, "the choice is read back from the document");
	const kept = await post(services.routes[0], { action: "write", expectedRevision: reread.body.value.revision, types: TYPES.slice(0, 1), rules: RULES });
	assert.equal(kept.body.value.teamModeGate, false, "a write that omits the gate keeps the saved choice");
	const bad = await post(services.routes[0], { action: "write", expectedRevision: reread.body.value.revision, types: TYPES, teamModeGate: "yes" });
	assert.equal(bad.status, 400);
	assert.match(bad.body.error.message, /teamModeGate/);
	const reset = await post(services.routes[0], { action: "reset" });
	assert.equal(reset.body.value.teamModeGate, true, "reset returns to the row's default");
}));

test("normalizeConfig fills defaults and validates the row's config", () => {
	const cfg = mod.normalizeConfig({ types: [{ id: "explore", label: "探索" }] });
	assert.equal(cfg.stateFile, "team-model/state.json");
	assert.equal(cfg.promptHint, true);
	assert.equal(cfg.teamModeGate, true);
	assert.equal(mod.normalizeConfig({ teamModeGate: false }).teamModeGate, false);
	assert.throws(() => mod.normalizeConfig({ teamModeGate: 1 }), /teamModeGate/);
	assert.deepEqual(cfg.types, [{ id: "explore", label: "探索", keywords: [], preset: "" }]);
	assert.deepEqual(cfg.rules, []);
	assert.deepEqual(cfg.pairs, []);
	assert.equal(mod.normalizeConfig({ promptHint: false }).promptHint, false);
	assert.deepEqual(mod.normalizeConfig({ pairs: [{ lead: LEAD, model: FLASH }] }).pairs, [{ lead: LEAD, model: FLASH }]);
	assert.deepEqual(cfg.limits, []);
	assert.deepEqual(cfg.leads, []);
	assert.deepEqual(mod.normalizeConfig({ leads: [{ provider: "p", model: "m" }] }).leads, [{ provider: "p", model: "m" }]);
	assert.deepEqual(mod.normalizeConfig({ limits: [{ lead: LEAD, limit: 4 }] }).limits, [{ lead: LEAD, limit: 4 }]);
	assert.throws(() => mod.normalizeConfig({ limits: "nope" }), /数组/);
	assert.throws(() => mod.normalizeConfig({ pairs: "nope" }), /数组/);
	assert.throws(() => mod.normalizeConfig({ rules: "nope" }), /数组/);
});

test("readDescriptor reads the child's log asynchronously and returns the latest descriptor", async () => {
	assert.equal(await mod.readDescriptor(undefined), undefined);
	assert.equal(await mod.readDescriptor({}), undefined, "a session without readEvents yields nothing");
	assert.equal(await mod.readDescriptor({ readEvents: async () => "nope" }), undefined);
	const events = [
		{ type: "session/created", data: {} },
		{ type: "subagent/descriptor", data: { version: 3, mode: "continuable", provider: "spawn", label: "first" } },
		{ type: "model/selection", data: { provider: "p", model: "m" } },
	];
	assert.deepEqual(await mod.readDescriptor({ readEvents: async () => events }), events[1].data);
	events.push({ type: "subagent/descriptor", data: { version: 3, mode: "continuable", provider: "fork", label: "second" } });
	assert.equal((await mod.readDescriptor({ readEvents: async () => events })).label, "second", "the last descriptor wins");
});

test("DocumentStore.reload sees another process's write and a vanished file before a fence check", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "team-model-"));
	try {
		const file = path.join(dir, "state.json");
		const a = new mod.DocumentStore(file);
		a.load();
		assert.equal(a.set(TYPES, RULES), 1);
		// Another process replaces the document with a newer revision.
		const b = new mod.DocumentStore(file);
		b.load();
		assert.equal(b.set([], []), 2);
		assert.equal(a.get().revision, 1, "the first process still caches its own view");
		a.reload();
		assert.equal(a.get().revision, 2, "reload adopts the on-disk revision");
		fs.unlinkSync(file);
		a.reload();
		assert.equal(a.get(), null, "a vanished file clears the cached document");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("documents saved before per-type presets are upgraded once from the built-in templates", () => {
	const types = mod.normalizeTypes([{ id: "explore", label: "探索" }, { id: "build", preset: "" }, { id: "custom" }, { id: "review", preset: "my-preset" }]);
	const upgraded = mod.upgradeTypePresets(types, false);
	assert.equal(upgraded.changed, true);
	assert.deepEqual(upgraded.types.map((type) => [type.id, type.preset]), [["explore", "ptc"], ["build", "developer"], ["custom", ""], ["review", "my-preset"]], "template ids get the default preset; custom ids and explicit presets are untouched");
	assert.equal(mod.upgradeTypePresets(upgraded.types, true).changed, false, "an already-assigned document is left alone");
	assert.equal(mod.upgradeTypePresets([{ id: "explore", preset: "" }], true).types[0].preset, "", "clearing a preset stays cleared once the document is marked assigned");

	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "team-model-"));
	try {
		const file = path.join(dir, "state.json");
		fs.writeFileSync(file, JSON.stringify({ version: 1, revision: 3, types: [{ id: "edit", label: "编辑", keywords: [] }], rules: [] }), "utf8");
		const store = new mod.DocumentStore(file);
		store.load();
		assert.equal(store.get().types[0].preset, "file-edit", "the legacy document reads with the template preset");
		assert.equal(store.get().presetsAssigned, true);
		store.set(store.get().types, [], []);
		const saved = JSON.parse(fs.readFileSync(file, "utf8"));
		assert.equal(saved.presetsAssigned, true, "the next write persists the marker");
		assert.equal(saved.types[0].preset, "file-edit");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
	// The browser half's templates and the Host's upgrade table agree.
	assert.deepEqual(Object.keys(mod.TYPE_PRESET_DEFAULTS).sort(), ["build", "edit", "explore", "review"]);
});

test("the read route returns the recent routing decisions with their reasons", async () => {
	const { EventEmitter } = await import("node:events");
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "team-model-home-"));
	const previousHome = process.env.DSH_HOME;
	process.env.DSH_HOME = home;
	try {
		const stub = stubContext({ home, config: { types: TYPES, rules: RULES }, catalog: [LEAD, FLASH, GLM] });
		mod.apply(stub.ctx, { types: TYPES, rules: RULES });
		const created = stub.handlers.get("agent/created");
		await created({ agent: child({ label: "Explore: find auth entry points" }), source: "startup" });
		await created({ agent: child({ label: "write the docs" }), source: "startup" });
		await created({ agent: child({ label: "Explore: forked", provider: "fork" }), source: "startup" });
		await created({ agent: child({ label: "实现登录" }), source: "startup" });
		const read = async (target = stub) => {
			const request = new EventEmitter();
			request.method = "POST";
			request.headers = { "content-type": "application/json" };
			const response = { status: 0, body: "", writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
			const settled = new Promise((resolve) => setTimeout(resolve, 0));
			target.httpHandlers[0](request, response);
			request.emit("data", JSON.stringify({ action: "read" }));
			request.emit("end");
			await settled;
			assert.equal(response.status, 200);
			return JSON.parse(response.body).value;
		};
		const value = await read();
		assert.deepEqual(value.recent.map((entry) => [entry.reason, entry.typeId ?? null, entry.via ?? null]), [
			["routed", "explore", "type"],
			["untyped", null, null],
			["fork", "explore", null],
			["no-rule", "build", null],
		], "every start is recorded with why it got or kept its model");
		assert.deepEqual(value.recent[0].route, FLASH);
		assert.equal(value.recent[0].preset, "ptc", "the applied preset is recorded");
		assert.equal(value.recent[0].lead.provider, LEAD.provider);
		assert.match(value.recent[0].at, /^\d{4}-\d{2}-\d{2}T/);
		assert.equal(value.revision, 0, "reading does not touch the document");
		assert.deepEqual(value.limits, [], "the read view carries the per-lead limits");
		assert.equal(value.globalLimit, 8, "without a user value the global cap is the shipped one");
		assert.deepEqual(value.leads, [], "no configured cards yet");
		assert.deepEqual(value.officialRouting, { state: "active", rows: 2, active: 1 }, "the default fixture mirrors a profile whose subagent tool still selects models");
		const delegation = (modelSelection) => [{ id: "delegation", name: "cordis:group", group: true, config: [{ id: "tool-subagent", name: "@deepseek-ai/dsh-tool-subagent", config: { provider: "spawn", toolName: "subagent", modelSelection, modelDiscovery: modelSelection } }, { id: "tool-subagent-fork", name: "@deepseek-ai/dsh-tool-subagent", config: { provider: "fork", toolName: "subagent_fork" } }] }];
		const bypassed = stubContext({ home, config: { types: TYPES, rules: RULES }, catalog: [LEAD, FLASH, GLM], presets: [{ id: "standard", config: { id: "standard", order: 1, plugins: delegation(false) } }] });
		mod.apply(bypassed.ctx, { types: TYPES, rules: RULES });
		assert.deepEqual((await read(bypassed)).officialRouting, { state: "bypassed", rows: 2, active: 0 }, "a profile that switched modelSelection off reads as bypassed");
	} finally {
		if (previousHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previousHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

test("per-lead caps: normalizeLimits, resolveLimit and capDenial only refuse at or above the configured cap", () => {
	const limits = mod.normalizeLimits([{ lead: LEAD, limit: 2 }, { lead: LEAD, limit: 3 }, { lead: GLM, limit: 1 }]);
	assert.deepEqual(limits, [{ lead: LEAD, limit: 3 }, { lead: GLM, limit: 1 }], "last entry per lead wins");
	assert.equal(mod.resolveLimit(limits, LEAD), 3);
	assert.equal(mod.resolveLimit(limits, FLASH), undefined);
	assert.throws(() => mod.normalizeLimits([{ lead: LEAD, limit: 1.5 }]), /limit/);
	assert.throws(() => mod.normalizeLimits([{ lead: LEAD, limit: -1 }]), /limit/);
	assert.throws(() => mod.normalizeLimits("nope"), /数组/);
	assert.throws(() => mod.normalizeLimits([null]), /对象/);
	const base = { limits, leadRoute: LEAD, names: { settingsTitle: "Team model" } };
	assert.equal(mod.capDenial({ ...base, running: 2 }), undefined, "below the cap → allowed");
	assert.match(mod.capDenial({ ...base, running: 3 }), /Team size cap reached for lead deepseek-account\/deepseek-v4-pro: 3 of 3/, "at the cap → refused with the count");
	assert.equal(mod.capDenial({ ...base, leadRoute: FLASH, running: 99 }), undefined, "no cap for this lead → the global cap decides");
	assert.equal(mod.capDenial({ limits: [], leadRoute: LEAD, running: 99 }), undefined);
});

test("apply installs a synchronous tool guard that refuses subagent delegations at the lead's cap and leaves other calls alone", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "team-model-home-"));
	const previousHome = process.env.DSH_HOME;
	process.env.DSH_HOME = home;
	try {
		const limits = [{ lead: LEAD, limit: 2 }];
		const stub = stubContext({ home, config: { types: TYPES, rules: RULES, limits }, catalog: [LEAD, FLASH, GLM] });
		mod.apply(stub.ctx, { types: TYPES, rules: RULES, limits });
		assert.equal(stub.guards.length, 1, "one guard registered");
		const guard = stub.guards[0];
		const call = (name, running) => guard({ name, agent: { id: "lead-1" }, rootOf: undefined, ...stub.tree.running === running ? {} : {} }) ?? undefined;
		// The stub's capacityOf reads stub.tree.running.
		const run = (name) => guard({ name, agent: { id: "lead-1" } });
		stub.tree.running = 1;
		assert.equal(run("subagent"), undefined, "1 of 2 → allowed");
		assert.equal(run("subagent_fork"), undefined);
		stub.tree.running = 2;
		const denial = run("subagent");
		assert.equal(typeof denial, "object");
		assert.match(denial.reason, /2 of 2 teammates are alive/);
		assert.equal(denial.info.code, "TEAM_SIZE_CAP");
		assert.match(run("subagent_fork").reason, /Team size cap reached/, "forks count against the same cap");
		assert.equal(run("bash"), undefined, "other tools are never touched");
		assert.equal(run("read"), undefined);
		// Raising the cap through the document lifts the refusal without recomposition.
		const handler = stub.httpHandlers[0];
		const { EventEmitter } = await import("node:events");
		const request = new EventEmitter();
		request.method = "POST";
		request.headers = { "content-type": "application/json" };
		const response = { status: 0, body: "", writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
		handler(request, response);
		request.emit("data", JSON.stringify({ action: "write", expectedRevision: 0, types: TYPES, rules: RULES, limits: [{ lead: LEAD, limit: 5 }] }));
		request.emit("end");
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(response.status, 200);
		assert.equal(run("subagent"), undefined, "after raising the cap to 5, 2 alive is allowed again");
	} finally {
		if (previousHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previousHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

test("a per-lead cap above the global one is honoured: the runtime ceiling follows max(global, caps) and the guard enforces the configured values", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "team-model-home-"));
	const previousHome = process.env.DSH_HOME;
	process.env.DSH_HOME = home;
	try {
		// Document already pins global 8 with a per-lead cap of 12.
		fs.mkdirSync(path.join(home, "team-model"), { recursive: true });
		fs.writeFileSync(path.join(home, "team-model/state.json"), JSON.stringify({ version: 1, revision: 1, presetsAssigned: true, types: [], rules: [], limits: [{ lead: LEAD, limit: 12 }], globalLimit: 8 }));
		const stub = stubContext({ home, config: {} });
		mod.apply(stub.ctx, {});
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.deepEqual(stub.settingsUpdates, [{ ns: "subagent", patch: { maxActiveSubagents: 12 } }], "apply raises the shipped runtime cap to the ceiling");
		const guard = stub.guards[0];
		const run = (name) => guard({ name, agent: { id: "lead-1" } });
		stub.tree.running = 11;
		assert.equal(run("subagent"), undefined, "11 of 12 under the lead → allowed even though the global cap is 8");
		stub.tree.running = 12;
		assert.match(run("subagent").reason, /12 of 12 teammates are alive/);
		// A lead without a per-lead cap is refused at the global cap (8), not at the runtime ceiling.
		const otherLead = FLASH;
		assert.match(mod.capDenial({ limits: [{ lead: LEAD, limit: 12 }], globalLimit: 8, leadRoute: otherLead, running: 8, names: { settingsTitle: "Team model" } }), /8 of 8 teammates are alive/);
		assert.equal(mod.runtimeCeiling({ globalLimit: 8, limits: [{ lead: LEAD, limit: 12 }], shipped: 8 }), 12);
		assert.equal(mod.runtimeCeiling({ globalLimit: null, limits: [], shipped: 8 }), 8);
		assert.equal(mod.runtimeCeiling({ globalLimit: 16, limits: [], shipped: 8 }), 16);
		assert.equal(mod.normalizeGlobalLimit(null), null);
		assert.equal(mod.normalizeGlobalLimit("9"), 9);
		assert.throws(() => mod.normalizeGlobalLimit(0), /globalLimit/);
		// Reset drops the document: the ceiling falls back to the shipped-inherited value and is restored.
		const handler = stub.httpHandlers[0];
		const { EventEmitter } = await import("node:events");
		const request = new EventEmitter();
		request.method = "POST";
		request.headers = { "content-type": "application/json" };
		const response = { status: 0, body: "", writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
		handler(request, response);
		request.emit("data", JSON.stringify({ action: "reset" }));
		request.emit("end");
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(response.status, 200);
		assert.equal(JSON.parse(response.body).value.globalLimit, 12, "after reset the global cap inherits whatever the runtime currently holds");
		assert.equal(stub.settingsUpdates.length, 1, "no further ceiling write when the ceiling equals the live value");
	} finally {
		if (previousHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previousHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

test("compaction settings are read from and written into every Agent preset declaration that carries compaction-basic", async () => {
	const { EventEmitter } = await import("node:events");
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "team-model-home-"));
	const previousHome = process.env.DSH_HOME;
	process.env.DSH_HOME = home;
	try {
		const stub = stubContext({ home, config: {} });
		mod.apply(stub.ctx, {});
		const call = async (body) => {
			const request = new EventEmitter();
			request.method = "POST";
			request.headers = { "content-type": "application/json" };
			const response = { status: 0, body: "", writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
			const settled = new Promise((resolve) => setTimeout(resolve, 0));
			stub.httpHandlers[0](request, response);
			request.emit("data", JSON.stringify(body));
			request.emit("end");
			await settled;
			return { status: response.status, value: JSON.parse(response.body).value ?? null, error: JSON.parse(response.body).error ?? null };
		};
		const read = await call({ action: "read" });
		assert.deepEqual(read.value.compaction, { served: true, presets: ["standard"], thresholdRatio: 0.9, modelPolicies: [] }, "the read view summarizes the preset row (defaults when unconfigured: DSH 0.4.0-alpha.2+ ships 0.9)");
		// Global threshold + one per-model policy; a model the patch does not mention is kept.
		const write = await call({ action: "write", expectedRevision: read.value.revision, compaction: { thresholdRatio: 0.7, policies: [{ provider: "zai-coding-cn", model: "glm-5.4", thresholdRatio: 0.6 }] } });
		assert.equal(write.status, 200, write.error?.message);
		assert.equal(stub.presetEdits.length, 1, "one config-editor write for the one preset");
		const edited = stub.presetEdits[0].next;
		const group = edited.plugins.find((row) => row.id === "compaction");
		assert.deepEqual(group.config[0].config, { thresholdRatio: 0.7, modelPolicies: [{ provider: "zai-coding-cn", model: "glm-5.4", thresholdRatio: 0.6 }] });
		assert.deepEqual(edited.plugins[0].disabled, { __jsExpr: "process.platform === 'win32'" }, "!!js markers elsewhere in the declaration are untouched");
		assert.deepEqual(write.value.compaction, { served: true, presets: ["standard"], thresholdRatio: 0.7, modelPolicies: [{ provider: "zai-coding-cn", model: "glm-5.4", thresholdRatio: 0.6 }] });
		// Clearing the policy with null removes it and keeps the threshold.
		const write2 = await call({ action: "write", expectedRevision: write.value.revision, compaction: { policies: [{ provider: "zai-coding-cn", model: "glm-5.4", thresholdRatio: null }] } });
		assert.equal(write2.status, 200);
		assert.deepEqual(stub.presets[0].config.plugins.find((row) => row.id === "compaction").config[0].config, { thresholdRatio: 0.7, modelPolicies: [] });
		assert.equal(stub.presetEdits.length, 2);
		// A no-op patch edits nothing.
		const write3 = await call({ action: "write", expectedRevision: write2.value.revision, compaction: { thresholdRatio: 0.7 } });
		assert.equal(write3.status, 200);
		assert.equal(stub.presetEdits.length, 2, "unchanged values skip the editor");
		// Pure helpers: withPresetCompaction returns the same object when nothing changes and keeps unmentioned policies.
		const config = { plugins: [{ id: "compaction", name: "cordis:group", config: [{ id: "compaction-basic", name: "@deepseek-ai/dsh-compaction-basic", config: { thresholdRatio: 0.9, modelPolicies: [{ provider: "a", model: "b", thresholdRatio: 0.5 }, { provider: "c", model: "d", thresholdRatio: 0.55 }] } }] }] };
		assert.equal(mod.withPresetCompaction(config, { thresholdRatio: 0.9 }), config);
		const next = mod.withPresetCompaction(config, { policies: [{ provider: "a", model: "b", thresholdRatio: null }, { provider: "e", model: "f", thresholdRatio: 0.4 }] });
		assert.deepEqual(next.plugins[0].config[0].config, { thresholdRatio: 0.9, modelPolicies: [{ provider: "c", model: "d", thresholdRatio: 0.55 }, { provider: "e", model: "f", thresholdRatio: 0.4 }] });
		assert.deepEqual(config.plugins[0].config[0].config.modelPolicies.length, 2, "the input is not mutated");
		assert.equal(mod.readPresetCompaction({ plugins: [] }), undefined);
		// Without any preset carrying the row, the write is refused with a clear code.
		const bareHome = fs.mkdtempSync(path.join(os.tmpdir(), "team-model-home-"));
		const bare = stubContext({ home: bareHome, config: {}, presets: [{ id: "minimal", config: { id: "minimal", plugins: [] } }] });
		// apply() locates the document through DSH_HOME; point it at the fresh directory.
		process.env.DSH_HOME = bareHome;
		mod.apply(bare.ctx, {});
		const refused = await (async () => {
			const request = new EventEmitter();
			request.method = "POST";
			request.headers = { "content-type": "application/json" };
			const response = { status: 0, body: "", writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
			const settled = new Promise((resolve) => setTimeout(resolve, 0));
			bare.httpHandlers[0](request, response);
			request.emit("data", JSON.stringify({ action: "write", expectedRevision: 0, compaction: { thresholdRatio: 0.7 } }));
			request.emit("end");
			await settled;
			return { status: response.status, body: JSON.parse(response.body) };
		})();
		assert.equal(refused.status, 409);
		assert.equal(refused.body.error.code, "COMPACTION_UNAVAILABLE");
		fs.rmSync(bareHome, { recursive: true, force: true });
	} finally {
		if (previousHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previousHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});
