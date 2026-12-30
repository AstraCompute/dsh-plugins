/**
 * dsh-team-model — Host half.
 *
 * Two jobs, both in service of the browser half (`client.js`):
 *
 * 1. Own the Harness-wide team-model setting. The browser half reads and writes
 *    `defaultModel` of the shipped `subagent-model-selection-settings` entry
 *    through `ctx.configForms` (the normal settings-document path), so no Host
 *    code is needed for that; this file only logs whether the Host serves it.
 *
 * 2. Per-type composition and per-lead/per-type teammate routing. A matched
 *    type may compose the teammate with its own Agent preset (switched while
 *    the child has not started its first turn). The user pairs a lead model
 *    with the model every teammate should run on ("lead X → teammates Y"),
 *    classifies teammates into types (explore, build, review, …) and maps
 *    each (lead model, type) pair to a model. A fresh `subagent` child is
 *    classified from its delegation `description` (`label`) and agent preset
 *    inside the awaited `agent/created` event — before its first step — and
 *    `agent.model.select()` records the routed model on the child's own log,
 *    the same durable mechanism the shipped model selector uses.
 *
 *    The team default (`defaultModel` of the shipped
 *    `subagent-model-selection-settings` entry) is applied here as well, as
 *    the step below the pair, so this plugin stays the only router while the
 *    shipped `subagent` tool's own model routing is switched off
 *    (`modelSelection: false` on its rows in every Agent preset).
 *
 * Configuration lives in one JSON document under DSH_HOME
 * (`team-model/state.json`), edited from the plugin page through the
 * same-origin route `POST /dsh-team-model` (usage-meter precedent). The
 * Loader row's `config.types` / `config.rules` seed the document the first
 * time and stay as the fallback while no document exists.
 *
 * Startup contract: the Loader starts rows in tree order without waiting for
 * async inits, so while `apply` runs no Host service is active yet. Every
 * service is therefore read at the moment it is used, and each registration
 * that needs one (`webServer` route, `tools` guard, `systemPrompt` hint,
 * `settings` ceiling) sits in a `ctx.inject` scope that runs when the service
 * becomes active and again after it restarts. A value captured at apply time
 * would stay missing until a recompose: that was the "HTTP 405" settings page
 * after every cold start.
 *
 * Nothing here imports a Harness package: a profile plugin resolves bare
 * specifiers from its own directory, so this file touches only `node:` modules.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const name = 'team-model';

/** Build stamp shared with the browser half; diagnostics compare the two. */
export const BUILD = '2026-12-27.16';

/** Same-origin JSON route the browser half reads and writes the document through. */
export const ROUTE = '/dsh-team-model';

/** Document format; a future field change bumps it and old readers refuse. */
export const STATE_VERSION = 1;

/** Upper bound on one request body. */
const MAX_BODY_BYTES = 256 * 1024;

/** Decisions kept for the settings page's "recent routing" list. */
const RECENT_LIMIT = 30;

/** Package name of the shipped compaction plugin inside Agent presets. */
const COMPACTION_PLUGIN = '@deepseek-ai/dsh-compaction-basic';

/** Package name of the shipped delegation tools (`subagent`, `subagent_fork`) inside Agent presets. */
const TOOL_SUBAGENT = '@deepseek-ai/dsh-tool-subagent';

/**
 * Shipped compaction threshold (window fraction) when a preset row carries none.
 * DSH 0.4.0-alpha.2 raised `compaction-basic`'s default from 0.8 to 0.9 (upgrade guide
 * v0.4.0-alpha.1/compaction-pressure-trigger); keep this mirror in step with the host.
 */
export const COMPACTION_DEFAULT_RATIO = 0.9;

/** Stable type ids: lower-case letters, digits and hyphens, letter first. */
const TYPE_ID = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * Agent presets the built-in type templates start with (the browser half's
 * `TYPE_PRESETS` carries the same mapping). A document saved before per-type
 * presets existed is upgraded once: a type whose id matches a template and
 * whose preset is still empty adopts the template's preset.
 */
export const TYPE_PRESET_DEFAULTS = Object.freeze({ explore: 'ptc', build: 'developer', review: 'ptc', edit: 'file-edit' });

/**
 * Upgrade types from a document written before presets could be assigned.
 * @returns the types with template presets filled in, plus whether anything changed.
 */
export function upgradeTypePresets(types, assigned) {
	if (assigned === true) return { types, changed: false };
	let changed = false;
	const upgraded = types.map((type) => {
		const preset = TYPE_PRESET_DEFAULTS[type.id];
		if (type.preset === '' && preset !== undefined) {
			changed = true;
			return { ...type, preset };
		}
		return type;
	});
	return { types: upgraded, changed };
}

const DEFAULTS = {
	stateFile: 'team-model/state.json',
	/** Register a short system-prompt hint so the lead labels its delegations by type. */
	promptHint: true,
	/**
	 * While the root Session's Team mode is off (the model menu's "使用智能体团队"
	 * switch, off by default in DSH), refuse `subagent` / `subagent_fork` so the
	 * switch really turns the team off. Without it DSH still offers plain
	 * subagent delegation in Team-off sessions.
	 */
	teamModeGate: true,
};

export class TeamModelError extends Error {
	constructor(code, message, status = 400) {
		super(message);
		this.name = 'TeamModelError';
		this.code = code;
		this.status = status;
	}
}

/* ------------------------------------------------------------------ */
/* pure helpers (exported for tests)                                   */
/* ------------------------------------------------------------------ */

/** Stable identity for one exact provider/model route; never parsed back. */
export function routeKey(route) {
	return route.provider + '\u0000' + route.model;
}

export function sameRoute(left, right) {
	if (left === undefined || right === undefined) return left === right;
	return left.provider === right.provider && left.model === right.model;
}

/** Validate one route object; anything else is rejected. */
function coerceRoute(value, where) {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new TeamModelError('INVALID_DOCUMENT', `${where} 必须是 { provider, model }`);
	}
	const { provider, model } = value;
	if (typeof provider !== 'string' || provider.length === 0 || typeof model !== 'string' || model.length === 0) {
		throw new TeamModelError('INVALID_DOCUMENT', `${where} 的 provider 与 model 必须是非空字符串`);
	}
	return { provider, model };
}

/** Validate a string list; non-strings are dropped, blanks removed, duplicates collapse. */
function coerceStrings(value) {
	if (!Array.isArray(value)) return [];
	const out = [];
	for (const item of value) {
		if (typeof item !== 'string') continue;
		const text = item.trim();
		if (text.length > 0 && !out.includes(text)) out.push(text);
	}
	return out;
}

/** Agent preset ids a type may assign: lower-case letters, digits and hyphens. */
const PRESET_ID = /^[a-z][a-z0-9-]{0,63}$/;

/**
 * Validate the type list. Order matters: classification picks the first type
 * whose keyword matches, so users order types by priority. `preset` names the
 * Agent preset teammates of this type are composed with (empty: inherit the
 * lead's).
 * @returns detached, validated types.
 */
export function normalizeTypes(value) {
	if (!Array.isArray(value)) {
		throw new TeamModelError('INVALID_DOCUMENT', 'types 必须是数组');
	}
	const seen = new Set();
	return value.map((item, index) => {
		const where = `types[${index}]`;
		if (typeof item !== 'object' || item === null || Array.isArray(item)) {
			throw new TeamModelError('INVALID_DOCUMENT', `${where} 必须是对象`);
		}
		const id = typeof item.id === 'string' ? item.id.trim().toLowerCase() : '';
		if (!TYPE_ID.test(id)) throw new TeamModelError('INVALID_DOCUMENT', `${where}.id 只能是小写字母、数字和连字符，并以字母开头`);
		if (seen.has(id)) throw new TeamModelError('INVALID_DOCUMENT', `types 重复：${id}`);
		seen.add(id);
		if (item.preset !== undefined && typeof item.preset !== 'string') {
			throw new TeamModelError('INVALID_DOCUMENT', `${where}.preset 必须是字符串`);
		}
		const preset = typeof item.preset === 'string' ? item.preset.trim().toLowerCase() : '';
		if (preset.length > 0 && !PRESET_ID.test(preset)) {
			throw new TeamModelError('INVALID_DOCUMENT', `${where}.preset 只能是小写字母、数字和连字符，并以字母开头`);
		}
		return {
			id,
			label: typeof item.label === 'string' ? item.label.trim() : '',
			keywords: coerceStrings(item.keywords),
			preset,
		};
	});
}

/**
 * Validate the routing rules. A rule names the lead model it applies to, the
 * teammate type, and the model that type runs on. Later rules for the same
 * (lead, type) pair replace earlier ones.
 * @returns detached, validated, de-duplicated rules.
 */
export function normalizeRules(value) {
	if (!Array.isArray(value)) {
		throw new TeamModelError('INVALID_DOCUMENT', 'rules 必须是数组');
	}
	const byKey = new Map();
	const order = [];
	value.forEach((item, index) => {
		const where = `rules[${index}]`;
		if (typeof item !== 'object' || item === null || Array.isArray(item)) {
			throw new TeamModelError('INVALID_DOCUMENT', `${where} 必须是对象`);
		}
		const type = typeof item.type === 'string' ? item.type.trim().toLowerCase() : '';
		if (!TYPE_ID.test(type)) throw new TeamModelError('INVALID_DOCUMENT', `${where}.type 只能是小写字母、数字和连字符，并以字母开头`);
		const rule = { lead: coerceRoute(item.lead, `${where}.lead`), type, model: coerceRoute(item.model, `${where}.model`) };
		const key = routeKey(rule.lead) + '\u0000' + type;
		if (!byKey.has(key)) order.push(key);
		byKey.set(key, rule);
	});
	return order.map((key) => byKey.get(key));
}

/**
 * Validate the lead → teammate pairs: when the lead runs on `lead`, every
 * teammate that no type rule routes runs on `model`. Later pairs for the
 * same lead replace earlier ones.
 * @returns detached, validated, de-duplicated pairs.
 */
export function normalizePairs(value) {
	if (!Array.isArray(value)) {
		throw new TeamModelError('INVALID_DOCUMENT', 'pairs 必须是数组');
	}
	const byKey = new Map();
	const order = [];
	value.forEach((item, index) => {
		const where = `pairs[${index}]`;
		if (typeof item !== 'object' || item === null || Array.isArray(item)) {
			throw new TeamModelError('INVALID_DOCUMENT', `${where} 必须是对象`);
		}
		const pair = { lead: coerceRoute(item.lead, `${where}.lead`), model: coerceRoute(item.model, `${where}.model`) };
		const key = routeKey(pair.lead);
		if (!byKey.has(key)) order.push(key);
		byKey.set(key, pair);
	});
	return order.map((key) => byKey.get(key));
}

/** The teammate model paired with one lead route, or undefined when none is configured. */
export function resolvePair(pairs, lead) {
	let found;
	for (const pair of pairs) {
		if (sameRoute(pair.lead, lead)) found = pair;
	}
	return found === undefined ? undefined : found.model;
}

/**
 * Validate the per-lead teammate caps: while the lead runs on `lead`, at most
 * `limit` teammates may be alive in its tree (never above the Host-wide cap,
 * which the runtime enforces first). Later entries for the same lead replace
 * earlier ones.
 * @returns detached, validated, de-duplicated limits.
 */
export function normalizeLimits(value) {
	if (!Array.isArray(value)) {
		throw new TeamModelError('INVALID_DOCUMENT', 'limits 必须是数组');
	}
	const byKey = new Map();
	const order = [];
	value.forEach((item, index) => {
		const where = `limits[${index}]`;
		if (typeof item !== 'object' || item === null || Array.isArray(item)) {
			throw new TeamModelError('INVALID_DOCUMENT', `${where} 必须是对象`);
		}
		const limit = typeof item.limit === 'number' ? item.limit : Number(item.limit);
		if (!Number.isSafeInteger(limit) || limit < 1) throw new TeamModelError('INVALID_DOCUMENT', `${where}.limit 必须是不小于 1 的整数`);
		const entry = { lead: coerceRoute(item.lead, `${where}.lead`), limit };
		const key = routeKey(entry.lead);
		if (!byKey.has(key)) order.push(key);
		byKey.set(key, entry);
	});
	return order.map((key) => byKey.get(key));
}

/**
 * Validate the configured lead list: the lead models that own a configuration
 * card, in display order, whether or not they carry any value. Duplicates and
 * empty entries are dropped; later entries replace earlier ones in place.
 * @returns detached, validated lead routes.
 */
export function normalizeLeads(value) {
	if (!Array.isArray(value)) {
		throw new TeamModelError('INVALID_DOCUMENT', 'leads 必须是数组');
	}
	const out = [];
	value.forEach((item, index) => {
		const lead = coerceRoute(item, `leads[${index}]`);
		const at = out.findIndex((entry) => sameRoute(entry, lead));
		if (at === -1) out.push(lead);
		else out[at] = lead;
	});
	return out;
}

/**
 * Validate a compaction threshold (window fraction in (0, 1]).
 */
export function normalizeRatio(value, where) {
	const ratio = typeof value === 'number' ? value : Number(value);
	if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
		throw new TeamModelError('INVALID_DOCUMENT', `${where} 必须是 (0, 1] 之间的比例，例如 0.7`);
	}
	return Math.round(ratio * 1000) / 1000;
}

/**
 * Validate the compaction patch of one write: an optional global threshold and
 * the per-model policies to apply (the whole table for the models the editor owns).
 */
export function normalizeCompactionPatch(value) {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'object' || Array.isArray(value)) throw new TeamModelError('INVALID_DOCUMENT', 'compaction 必须是对象');
	const patch = {};
	if (value.thresholdRatio !== undefined) patch.thresholdRatio = normalizeRatio(value.thresholdRatio, 'compaction.thresholdRatio');
	if (value.policies !== undefined) {
		if (!Array.isArray(value.policies)) throw new TeamModelError('INVALID_DOCUMENT', 'compaction.policies 必须是数组');
		patch.policies = value.policies.map((item, index) => {
			const lead = coerceRoute(item, `compaction.policies[${index}]`);
			// `thresholdRatio: null` removes that model's policy.
			const thresholdRatio = item.thresholdRatio === null || item.thresholdRatio === undefined
				? null
				: normalizeRatio(item.thresholdRatio, `compaction.policies[${index}].thresholdRatio`);
			return { provider: lead.provider, model: lead.model, thresholdRatio };
		});
	}
	return patch;
}

/**
 * Walk a preset declaration's plugin rows (through groups) and return the
 * rows of one package, each with the path of keys leading to it. A row whose
 * `config` is an array is a group and is walked too; an object `config` is
 * the row's own configuration.
 * @param plugins - a preset declaration's `plugins` list.
 * @param packageName - the exact `name` to match.
 * @returns entries `{ row, path }`; the path indexes `plugins` then each group's `config`.
 */
export function findPluginRows(plugins, packageName) {
	const found = [];
	const walk = (rows, path) => {
		if (!Array.isArray(rows)) return;
		rows.forEach((row, index) => {
			if (!row || typeof row !== 'object') return;
			if (row.name === packageName) found.push({ row, path: [...path, index] });
			if (Array.isArray(row.config)) walk(row.config, [...path, index, 'config']);
		});
	};
	walk(plugins, []);
	return found;
}

/** The `compaction-basic` rows of a preset declaration; see `findPluginRows`. */
export function findCompactionRows(plugins) {
	return findPluginRows(plugins, COMPACTION_PLUGIN);
}

/**
 * Whether the shipped tool-level subagent model routing still acts. The
 * official `subagent` tool exposes `provider` / `model` arguments and applies
 * the Host `defaultModel` only while its rows carry `modelSelection: true`;
 * with that off, every child inherits its lead and this plugin is the only
 * router. Rows are looked up both as top-level entries and inside Agent
 * preset declarations (through groups), as the config editor lists them.
 * @param entries - the config editor's entries, or `undefined` without one.
 * @returns `state`: `active` when any `subagent` tool row still selects
 *   models, `bypassed` when the rows exist and none does, `none` when the
 *   composition has no such row, `unknown` without a config editor; plus the
 *   `rows` seen and how many are `active`.
 */
export function officialRoutingOf(entries) {
	if (!Array.isArray(entries)) return { state: 'unknown', rows: 0, active: 0 };
	let rows = 0;
	let active = 0;
	const count = (row) => {
		rows += 1;
		if (row?.config?.modelSelection === true) active += 1;
	};
	for (const entry of entries) {
		const options = entry?.options;
		if (options?.name === TOOL_SUBAGENT) count(options);
		if (options?.name === '@deepseek-ai/dsh-agent-preset') {
			for (const { row } of findPluginRows(options.config?.plugins, TOOL_SUBAGENT)) count(row);
		}
	}
	return { state: rows === 0 ? 'none' : active === 0 ? 'bypassed' : 'active', rows, active };
}

/** Read the compaction settings a preset declaration carries (first row wins). */
export function readPresetCompaction(config) {
	const rows = findCompactionRows(config?.plugins);
	if (rows.length === 0) return undefined;
	const rowConfig = rows[0].row.config ?? {};
	return {
		thresholdRatio: typeof rowConfig.thresholdRatio === 'number' ? rowConfig.thresholdRatio : COMPACTION_DEFAULT_RATIO,
		modelPolicies: Array.isArray(rowConfig.modelPolicies) ? rowConfig.modelPolicies.map((policy) => ({ ...policy })) : [],
	};
}

/**
 * Derive the preset declaration that carries the requested compaction settings.
 * Policies for models the caller does not mention are kept; mentioned models are
 * replaced (or removed when their `thresholdRatio` is undefined).
 * @returns a detached copy of `config`, or the same object when nothing changes.
 */
export function withPresetCompaction(config, patch) {
	const rows = findCompactionRows(config?.plugins);
	if (rows.length === 0 || patch === undefined) return config;
	const current = readPresetCompaction(config);
	const next = structuredClone(config);
	let changed = false;
	for (const { path } of findCompactionRows(next.plugins)) {
		// Paths are relative to the `plugins` array.
		let node = next.plugins;
		for (const step of path) node = node[step];
		node.config = { ...(node.config ?? {}) };
		if (patch.thresholdRatio !== undefined && patch.thresholdRatio !== current.thresholdRatio) {
			node.config.thresholdRatio = patch.thresholdRatio;
			changed = true;
		}
		if (patch.policies !== undefined) {
			const mentioned = new Set(patch.policies.map((policy) => routeKey(policy)));
			const kept = (Array.isArray(node.config.modelPolicies) ? node.config.modelPolicies : []).filter((policy) => policy && !mentioned.has(routeKey(policy)));
			const added = patch.policies.filter((policy) => policy.thresholdRatio !== null && policy.thresholdRatio !== undefined).map((policy) => ({ provider: policy.provider, model: policy.model, thresholdRatio: policy.thresholdRatio }));
			const merged = [...kept, ...added];
			if (JSON.stringify(merged) !== JSON.stringify(node.config.modelPolicies ?? [])) {
				node.config.modelPolicies = merged;
				changed = true;
			}
		}
	}
	return changed ? next : config;
}

/**
 * The user's global cap. `null`/omitted inherits the shipped
 * `subagent.maxActiveSubagents` as it was before this plugin raised it.
 */
export function normalizeGlobalLimit(value) {
	if (value === undefined || value === null) return null;
	const limit = typeof value === 'number' ? value : Number(value);
	if (!Number.isSafeInteger(limit) || limit < 1) throw new TeamModelError('INVALID_DOCUMENT', 'globalLimit 必须是不小于 1 的整数');
	return limit;
}

/**
 * The Team-mode gate is a plain flag: anything but a boolean is refused.
 * @param value - the raw document / request value.
 * @param fallback - what an omitted value means (the document: on; a write: keep it on).
 */
export function normalizeTeamModeGate(value, fallback = true) {
	if (value === undefined || value === null) return fallback;
	if (typeof value !== 'boolean') throw new TeamModelError('INVALID_DOCUMENT', 'teamModeGate 必须是布尔值');
	return value;
}

/**
 * Why a delegation is refused while the caller's root Session has Team mode
 * off. The lead reads it as the tool result, so it says what to do instead.
 */
export const TEAM_MODE_OFF_REASON = 'Agent Teams is turned off for this session (model menu › "使用智能体团队" / Use Agent Teams), '
	+ 'so the team-model plugin refuses subagent delegations. Carry out the work directly, '
	+ 'or ask the user to turn Team mode on first.';

/**
 * The denial for a delegation attempted while Team mode is off, or undefined
 * when the gate does not apply (switched off in the document, or the
 * composition has no Team service to ask).
 * @param teamMode - `isEnabled` of the caller's root Session, or null when unknown.
 */
export function teamModeDenial(teamMode, gate) {
	if (gate !== true || teamMode !== false) return undefined;
	return { reason: TEAM_MODE_OFF_REASON, info: { name: 'TeamModelError', code: 'TEAM_MODE_OFF', reason: TEAM_MODE_OFF_REASON } };
}

/**
 * The runtime ceiling the shipped `subagent.maxActiveSubagents` must hold so the
 * runtime never refuses below a configured cap: the global cap, or the highest
 * per-lead cap when one exceeds it. The guard enforces the per-lead/global
 * values themselves; the runtime only sees this ceiling.
 */
export function runtimeCeiling({ globalLimit, limits, shipped }) {
	let ceiling = globalLimit ?? shipped;
	for (const entry of limits) {
		if (entry.limit > ceiling) ceiling = entry.limit;
	}
	return ceiling;
}

/** The per-lead cap configured for one lead route, or undefined when it follows the global cap. */
export function resolveLimit(limits, lead) {
	let found;
	for (const entry of limits) {
		if (sameRoute(entry.lead, lead)) found = entry;
	}
	return found === undefined ? undefined : found.limit;
}

/**
 * Whether a delegation should be refused because the lead's tree already holds
 * its per-lead cap. The Host-wide cap is enforced by the runtime itself.
 * @returns the denial reason, or undefined when the delegation may proceed.
 */
export function capDenial({ limits, leadRoute, running, globalLimit, names }) {
	const limit = resolveLimit(limits, leadRoute) ?? globalLimit;
	if (limit === undefined || running < limit) return undefined;
	const name = leadRoute === undefined ? '' : ` for lead ${leadRoute.provider}/${leadRoute.model}`;
	return `Team size cap reached${name}: ${running} of ${limit} teammates are alive. Wait for a teammate to finish, or raise the cap in Settings › ${names.settingsTitle}.`;
}

/**
 * One keyword against one lower-cased text. Latin keywords match on word
 * boundaries so "build" does not fire on "building"; CJK keywords match as
 * substrings because they carry no boundaries.
 */
export function matchesKeyword(text, keyword) {
	const word = keyword.trim().toLowerCase();
	if (word.length === 0) return false;
	const haystack = (typeof text === 'string' ? text : '').toLowerCase();
	if (/^[a-z0-9-]+$/.test(word)) {
		const escaped = word.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
		return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(haystack);
	}
	return haystack.includes(word);
}

/**
 * Classify one delegation by its description. The type id itself counts as a
 * keyword so a description like "explore: auth flow" resolves without extra
 * configuration.
 * @returns the first matching type id, or undefined when nothing matches.
 */
export function classifyType(types, label) {
	const text = (typeof label === 'string' ? label : '').toLowerCase();
	for (const type of types) {
		if (matchesKeyword(text, type.id)) return type.id;
		for (const keyword of type.keywords) {
			if (matchesKeyword(text, keyword)) return type.id;
		}
	}
	return undefined;
}

/** The rule for one (lead route, type) pair, or undefined when none is configured. */
export function resolveRule(rules, lead, typeId) {
	let found;
	for (const rule of rules) {
		if (rule.type === typeId && sameRoute(rule.lead, lead)) found = rule;
	}
	return found === undefined ? undefined : found.model;
}

/**
 * Decide the model one fresh child should run on.
 * @param input - effective types and rules, the lead's current route, the
 *   route the delegation declared (team default or explicit), the Host team
 *   default, the delegation label, the child's preset, and whether its
 *   provider shares the lead's conversation (fork) and whether it is fresh.
 * @returns a reason plus the type id and route when routed. Order, high to
 *   low: a route the lead chose itself › type rule › lead pair › team default
 *   › nothing (the child keeps the lead's model).
 */
export function decideRoute(input) {
	const { types, rules, pairs, lead, declared, teamDefault, label, presetId, inheritsContext, fresh } = input;
	if (!fresh) return { reason: 'not-fresh' };
	if (inheritsContext) return { reason: 'fork' };
	// A route the lead chose explicitly (neither the team default nor its own) wins over every rule below.
	if (declared !== undefined && !sameRoute(declared, teamDefault) && !sameRoute(declared, lead)) {
		return { reason: 'explicit', declared };
	}
	// 1. A matched type with a rule for this lead route.
	const typeId = classifyType(types, label);
	const route = typeId === undefined ? undefined : resolveRule(rules, lead, typeId);
	if (route !== undefined) {
		if (sameRoute(route, declared ?? lead)) return { reason: 'already', typeId, route, via: 'type' };
		return { reason: 'routed', typeId, route, via: 'type' };
	}
	// 2. The lead → teammate pair applies to every teammate this lead starts.
	const pair = resolvePair(pairs ?? [], lead);
	if (pair !== undefined) {
		if (sameRoute(pair, declared ?? lead)) return { reason: 'already', typeId, route: pair, via: 'pair' };
		return { reason: 'routed', typeId, route: pair, via: 'pair' };
	}
	// 3. The team default (the shipped `defaultModel`) applies to every teammate
	//    this lead starts. This plugin applies it itself: the shipped tool only
	//    does so while its rows carry `modelSelection: true`, and when it does,
	//    `declared` already equals this route and the child is left as it is.
	if (teamDefault !== undefined) {
		if (sameRoute(teamDefault, declared ?? lead)) return { reason: 'already', typeId, route: teamDefault, via: 'team-default' };
		return { reason: 'routed', typeId, route: teamDefault, via: 'team-default' };
	}
	if (typeId === undefined) return { reason: 'untyped' };
	return { reason: 'no-rule', typeId };
}

/** Fill defaults and reject malformed values from the row's `config`. */
export function normalizeConfig(config) {
	const raw = config && typeof config === 'object' ? config : {};
	return {
		stateFile: typeof raw.stateFile === 'string' && raw.stateFile.trim().length > 0 ? raw.stateFile : DEFAULTS.stateFile,
		promptHint: raw.promptHint !== false,
		teamModeGate: normalizeTeamModeGate(raw.teamModeGate),
		types: normalizeTypes(raw.types ?? []),
		rules: normalizeRules(raw.rules ?? []),
		pairs: normalizePairs(raw.pairs ?? []),
		limits: normalizeLimits(raw.limits ?? []),
		globalLimit: normalizeGlobalLimit(raw.globalLimit),
		leads: normalizeLeads(raw.leads ?? []),
	};
}

/** Parse one request body into an action; malformed input is a 400. */
export function decodeAction(value) {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TeamModelError('INVALID_REQUEST', '请求体必须是对象');
	switch (value.action) {
		case 'read':
			return { action: 'read' };
		case 'write': {
			if (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0) {
				throw new TeamModelError('INVALID_REQUEST', 'expectedRevision 必须是非负整数');
			}
			return {
				action: 'write',
				expectedRevision: value.expectedRevision,
				types: normalizeTypes(value.types ?? []),
				rules: normalizeRules(value.rules ?? []),
				pairs: normalizePairs(value.pairs ?? []),
				limits: normalizeLimits(value.limits ?? []),
				globalLimit: value.globalLimit === undefined ? null : normalizeGlobalLimit(value.globalLimit),
				leads: normalizeLeads(value.leads ?? []),
				// Omitted = keep the document's value (a write from an older page must not reset it).
				teamModeGate: value.teamModeGate === undefined ? undefined : normalizeTeamModeGate(value.teamModeGate),
				compaction: normalizeCompactionPatch(value.compaction),
			};
		}
		case 'reset':
			return { action: 'reset' };
		default:
			throw new TeamModelError('INVALID_REQUEST', '未知的 action');
	}
}

/* ------------------------------------------------------------------ */
/* document store                                                      */
/* ------------------------------------------------------------------ */

/**
 * The JSON document under DSH_HOME. Reads are synchronous and cached; writes
 * are atomic (temp file + rename) and bump `revision` so a concurrent editor
 * is refused with a conflict instead of overwriting a newer document.
 */
export class DocumentStore {
	constructor(file) {
		this.file = file;
		this.state = null;
	}

	/** Load the document once; a missing file means "not created yet". */
	load() {
		try {
			const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
			if (parsed === null || typeof parsed !== 'object' || parsed.version !== STATE_VERSION) {
				throw new Error('unsupported document');
			}
			const upgraded = upgradeTypePresets(normalizeTypes(parsed.types ?? []), parsed.presetsAssigned === true);
			this.state = {
				version: STATE_VERSION,
				revision: Number.isSafeInteger(parsed.revision) && parsed.revision >= 0 ? parsed.revision : 0,
				types: upgraded.types,
				// Sticky once a document carries preset assignments, so clearing one stays cleared.
				presetsAssigned: parsed.presetsAssigned === true || upgraded.changed,
				rules: normalizeRules(parsed.rules ?? []),
				// Additive field: documents written before pairs existed load with none.
				pairs: normalizePairs(parsed.pairs ?? []),
				limits: normalizeLimits(parsed.limits ?? []),
				globalLimit: normalizeGlobalLimit(parsed.globalLimit),
				// Additive field: documents written before cards were listed load with none.
				leads: normalizeLeads(parsed.leads ?? []),
				// Additive field: documents written before the Team-mode gate existed keep delegations refused.
				teamModeGate: typeof parsed.teamModeGate === 'boolean' ? parsed.teamModeGate : true,
			};
		} catch (error) {
			if (error.code === 'ENOENT') return;
			console.warn(`[team-model] ignoring unreadable ${this.file}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Current document, or undefined while none exists. */
	get() {
		return this.state;
	}

	/**
	 * Re-read the file so another DSH process's write is seen before a fence
	 * check. A file that vanished since load clears the cached document.
	 */
	reload() {
		this.state = null;
		this.load();
	}

	/**
	 * Keep the document that is about to be replaced or removed as
	 * `<file>.bak`, so the configuration that was just saved over or reset
	 * stays recoverable by hand. The copy is a courtesy: when it cannot be
	 * written the save still goes on.
	 */
	backup() {
		try {
			fs.copyFileSync(this.file, this.file + '.bak');
		} catch (error) {
			if (error.code === 'ENOENT') return;
			console.warn(`[team-model] could not keep a backup of ${this.file}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Atomically replace the document; returns the new revision. */
	set(types, rules, pairs = [], limits = [], globalLimit = null, leads = [], teamModeGate = true) {
		const previous = this.state?.revision ?? 0;
		const next = {
			version: STATE_VERSION,
			revision: previous + 1,
			teamModeGate: normalizeTeamModeGate(teamModeGate),
			types: normalizeTypes(types),
			presetsAssigned: true,
			rules: normalizeRules(rules),
			pairs: normalizePairs(pairs),
			limits: normalizeLimits(limits),
			globalLimit: normalizeGlobalLimit(globalLimit),
			leads: normalizeLeads(leads),
		};
		this.backup();
		fs.mkdirSync(path.dirname(this.file), { recursive: true });
		const temp = this.file + '.' + process.pid + '.tmp';
		fs.writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', 'utf8');
		fs.renameSync(temp, this.file);
		this.state = next;
		return next.revision;
	}

	/** Remove the document so the row's `config` seeds apply again. */
	clear() {
		this.backup();
		this.state = null;
		try {
			fs.unlinkSync(this.file);
		} catch (error) {
			if (error.code !== 'ENOENT') throw error;
		}
	}
}

/**
 * Read the child's durable delegation descriptor from its own log. A fresh
 * child carries only a handful of events, so the whole log is read once
 * through the non-deprecated async accessor.
 */
export async function readDescriptor(session) {
	if (session === undefined || typeof session.readEvents !== 'function') return undefined;
	const events = await session.readEvents();
	if (!Array.isArray(events)) return undefined;
	for (let index = events.length - 1; index >= 0; index--) {
		const event = events[index];
		if (event?.type === 'subagent/descriptor' && typeof event.data === 'object' && event.data !== null) return event.data;
	}
	return undefined;
}

/** The system-prompt hint that teaches the lead to label delegations by type. */
export function promptHintText(types, lead) {
	if (types.length === 0) return '';
	const lines = types.map((type) => {
		const name = type.label.length > 0 ? type.label : type.id;
		// The id always counts as a keyword; list it once even when the user repeated it.
		const words = [...new Set([type.id, ...type.keywords])].slice(0, 6).join(', ');
		return `- ${type.id} (${name}${type.preset.length > 0 ? `, preset ${type.preset}` : ''}): ${words}`;
	});
	return 'Teammate types route to different models per the team-model plugin. When delegating with `subagent`, '
		+ 'start the `description` with the type keyword (for example "Explore: find every auth entry point") '
		+ 'so the teammate runs on the model configured for that type; untyped delegations use the team default. Types:\n'
		+ lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* plugin                                                              */
/* ------------------------------------------------------------------ */

function sendJson(response, status, value) {
	response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
	response.end(JSON.stringify(value));
}

function readJson(request) {
	return new Promise((resolve, reject) => {
		const decoder = new TextDecoder();
		let text = '';
		let bytes = 0;
		let settled = false;
		const fail = (error) => {
			if (settled) return;
			settled = true;
			reject(error);
		};
		request.on('data', (chunk) => {
			if (settled) return;
			bytes += typeof chunk === 'string' ? chunk.length : chunk.byteLength;
			if (bytes > MAX_BODY_BYTES) {
				fail(new TeamModelError('INVALID_REQUEST', '请求体过大'));
				request.destroy();
				return;
			}
			text += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
		});
		request.on('error', (error) => fail(error));
		request.on('end', () => {
			if (settled) return;
			settled = true;
			try {
				text += decoder.decode();
				resolve(JSON.parse(text));
			} catch {
				reject(new TeamModelError('INVALID_REQUEST', '请求体不是合法 JSON'));
			}
		});
	});
}

/** Same-origin fence: browsers send Origin on every POST; local bridges omit it. */
function sameOrigin(request) {
	const origin = request.headers?.origin;
	// Non-browser callers omit Origin; an opaque "null" origin (sandboxed iframe) is refused.
	if (typeof origin !== 'string' || origin === '') return true;
	if (origin === 'null') return false;
	const host = request.headers?.host;
	return typeof host === 'string' && (origin === 'http://' + host || origin === 'https://' + host);
}

/** Effective types and rules: the document when it exists, the row's config otherwise. */
/**
 * The effective document. The global cap resolves to the user's value, else to
 * the shipped `subagent.maxActiveSubagents` the runtime currently enforces.
 */
function effectiveView(store, cfg, shippedLimit) {
	const state = store.get();
	const globalLimit = state !== null && state.globalLimit !== null ? state.globalLimit : (cfg.globalLimit ?? shippedLimit ?? null);
	const base = state !== null
		? { types: state.types, rules: state.rules, pairs: state.pairs, limits: state.limits, leads: state.leads, teamModeGate: state.teamModeGate, revision: state.revision, source: 'state' }
		: { types: cfg.types, rules: cfg.rules, pairs: cfg.pairs, limits: cfg.limits, leads: cfg.leads, teamModeGate: cfg.teamModeGate, revision: 0, source: 'config' };
	return { ...base, globalLimit };
}

/**
 * Activate the row.
 * @param ctx - Loader context of this row.
 * @param config - The row's raw `config` (no schema; validated by {@link normalizeConfig}).
 */
export function apply(ctx, config) {
	const cfg = normalizeConfig(config);
	const log = ctx.logger ?? console;
	const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
	const store = new DocumentStore(path.join(dshHome, cfg.stateFile));
	store.load();

	/** One Host service as it is now: active, or `undefined` while it is not. */
	const service = (name) => (typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]);

	/**
	 * Run `setup` with the named services once every one is active, and again
	 * after one of them restarts. Whatever `setup` registers through
	 * `scope.effect` leaves with it, so nothing outlives the service it was
	 * made on. Services a composition does not have simply never run their
	 * `setup`; the rest of the plugin keeps working without them.
	 * @returns whether `setup` ran or is waiting on the Loader. Contexts
	 *   without `ctx.inject` (unit-test stubs) run it at once and return false
	 *   when a service is missing.
	 */
	const using = (deps, setup) => {
		if (typeof ctx.inject === 'function') {
			ctx.inject(deps, (scope) => { setup(scope); });
			return true;
		}
		const values = deps.map((name) => service(name));
		if (values.some((value) => value === undefined)) return false;
		const scope = { effect: (fn, label) => ctx.effect(fn, label) };
		deps.forEach((name, index) => Object.defineProperty(scope, name, { value: values[index] }));
		setup(scope);
		return true;
	};

	const shippedCap = () => {
		const value = service('subagents')?.maxActiveSubagents;
		return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
	};
	const view = () => effectiveView(store, cfg, shippedCap());
	/**
	 * Whether the caller's root Session runs in Team mode (the model menu's
	 * switch, logged as `team/mode`). `null` when the composition has no Team
	 * service or it cannot answer: nothing is gated on an unknown mode.
	 */
	const teamModeOf = (agent) => {
		const teams = service('agentTeams');
		if (teams === undefined || typeof teams.isEnabled !== 'function') return null;
		try {
			return teams.isEnabled(agent) === true;
		} catch {
			return null;
		}
	};
	/**
	 * Keep the shipped `subagent.maxActiveSubagents` at the runtime ceiling so a
	 * per-lead cap above the global one is honoured by the runtime. Writes only
	 * when the live value differs; the shipped field is volatile, so no restart.
	 */
	const syncCeiling = async () => {
		const settingsService = service('settings');
		if (settingsService === undefined || typeof settingsService.update !== 'function') return;
		const ceiling = runtimeCeiling({ globalLimit: view().globalLimit, limits: view().limits, shipped: shippedCap() });
		if (ceiling === undefined || ceiling === shippedCap()) return;
		try {
			await settingsService.update('subagent', { maxActiveSubagents: ceiling });
			log.info(`team-model: runtime teammate ceiling set to ${ceiling}`);
		} catch (error) {
			log.warn(`team-model: could not raise the runtime teammate ceiling to ${ceiling}: ${error instanceof Error ? error.message : String(error)}`);
		}
	};
	// The ceiling is pushed as soon as both services the sum needs are active.
	using(['settings', 'subagents'], () => { void syncCeiling(); });
	log.info(`team-model: ready (${view().types.length} types, document ${view().source})`);

	/* per-type routing --------------------------------------------- */

	// Why each teammate got (or kept) its model, newest last; the settings page shows it.
	const recent = [];
	const record = (entry) => {
		recent.push({ at: new Date().toISOString(), ...entry });
		if (recent.length > RECENT_LIMIT) recent.splice(0, recent.length - RECENT_LIMIT);
	};

	ctx.on('agent/created', async ({ agent, source }) => {
		try {
			// Only a fresh spawn: a resumed child keeps the model its log records.
			if (source !== 'startup') return;
			const header = agent?.session?.header;
			if (header?.origin !== 'subagent' || header.parentSession === undefined) return;
			const descriptor = await readDescriptor(agent.session);
			if (descriptor === undefined || typeof descriptor.provider !== 'string') return;
			const label = typeof descriptor.label === 'string' ? descriptor.label : '';
			const describe = (reason, extra = {}) => record({ label, provider: descriptor.provider, reason, ...extra });
			const subagents = ctx.get('subagents');
			const backend = subagents?.getProvider(descriptor.provider);
			if (backend === undefined) return;
			const doc = view();
			const typeId = classifyType(doc.types, label);
			if (backend.inheritsParentContext === true) {
				// A fork shares the lead's conversation prefix and always follows the lead.
				describe('fork', { typeId });
				return;
			}
			const agents = ctx.get('agents');
			const parent = agents?.get(header.parentSession);
			if (parent === undefined) return;
			const lead = parent.model?.current();
			if (lead === undefined || lead === null) return;
			const leadRoute = { provider: lead.provider, model: lead.model };
			const declared = typeof descriptor.agentProvider === 'string' && typeof descriptor.agentModel === 'string'
				? { provider: descriptor.agentProvider, model: descriptor.agentModel }
				: undefined;
			// The matched type may compose the teammate with its own Agent preset.
			// `select` is allowed until the child's first turn starts — exactly this
			// window — and records the choice on the child's log for cold resume.
			const type = typeId === undefined ? undefined : doc.types.find((candidate) => candidate.id === typeId);
			let presetApplied;
			if (type !== undefined && type.preset.length > 0) {
				const presets = ctx.get('agentPresets');
				if (presets !== undefined && typeof presets.select === 'function') {
					const current = presets.composedPreset(agent.ctx);
					if (current !== type.preset) {
						try {
							const bound = await presets.select(agent, type.preset);
							presetApplied = bound;
							log.info(`team-model: teammate "${label || agent.id}" typed "${typeId}" composed with preset ${bound}`);
						} catch (error) {
							presetApplied = 'failed';
							log.warn(`team-model: preset "${type.preset}" for type "${typeId}" was not applied: ${error instanceof Error ? error.message : String(error)}`);
						}
					} else {
						presetApplied = current;
					}
				}
			}
			const decision = decideRoute({
				types: doc.types,
				rules: doc.rules,
				pairs: doc.pairs,
				lead: leadRoute,
				declared,
				teamDefault: service('subagentModelSelection')?.defaultRoute(),
				label,
				presetId: header.agentPreset,
				inheritsContext: backend.inheritsParentContext === true,
				fresh: true,
			});
			const base = { typeId, lead: leadRoute, preset: presetApplied };
			if (decision.reason !== 'routed' && decision.reason !== 'already') {
				describe(decision.reason, { ...base, ...(decision.declared === undefined ? {} : { declared: decision.declared }) });
				return;
			}
			const llm = ctx.get('llm');
			if (llm !== undefined && !(await llm.isModelInCatalog(decision.route.provider, decision.route.model))) {
				log.warn(`team-model: route "${decision.route.provider}/${decision.route.model}" for type "${decision.typeId}" is not in the catalog; teammate keeps ${lead.provider}/${lead.model}`);
				describe('not-in-catalog', { ...base, route: decision.route, via: decision.via });
				return;
			}
			if (decision.reason === 'routed') agent.model.select({ provider: decision.route.provider, model: decision.route.model });
			describe(decision.reason, { ...base, route: decision.route, via: decision.via });
			const how = decision.via === 'pair' ? 'under pair for' : decision.via === 'team-default' ? 'under the team default for' : `typed "${decision.typeId}" under`;
			log.info(`team-model: teammate "${label || agent.id}" ${how} lead ${lead.provider}/${lead.model} runs on ${decision.route.provider}/${decision.route.model}`);
		} catch (error) {
			log.warn(`team-model: teammate routing skipped: ${error instanceof Error ? error.message : String(error)}`);
		}
	});

	/**
	 * Whether the shipped tool-level subagent routing still acts; the settings
	 * page shows it next to the team default, which this plugin applies itself.
	 */
	const routingStatus = () => {
		const configEditor = service('configEditor');
		return officialRoutingOf(configEditor !== undefined && typeof configEditor.entries === 'function' ? configEditor.entries() : undefined);
	};
	using(['configEditor'], () => {
		const status = routingStatus();
		log.info(`team-model: official subagent model routing ${status.state} (${status.active}/${status.rows} subagent tool rows select models)`);
	});

	// Compaction thresholds live in Agent preset declarations (the shipped plugin is
	// mounted inside each preset's isolated compaction group and reads its config
	// once at mount), so they are edited through the config editor like any other
	// preset row: the change persists in the profile patch and recomposes the preset.
	const presetDeclarations = () => {
		const configEditor = service('configEditor');
		return configEditor !== undefined && typeof configEditor.entries === 'function'
			? configEditor.entries().filter((entry) => entry.options?.name === '@deepseek-ai/dsh-agent-preset' && findCompactionRows(entry.options.config?.plugins).length > 0)
			: [];
	};
	const compactionView = () => {
		const entries = presetDeclarations();
		const merged = { served: entries.length > 0, presets: entries.map((entry) => entry.options.id), thresholdRatio: COMPACTION_DEFAULT_RATIO, modelPolicies: [] };
		const seen = new Set();
		for (const entry of entries) {
			const settings = readPresetCompaction(entry.options.config);
			if (settings === undefined) continue;
			for (const policy of settings.modelPolicies) {
				const key = routeKey(policy);
				if (!seen.has(key)) { seen.add(key); merged.modelPolicies.push({ ...policy }); }
			}
		}
		if (entries.length > 0) merged.thresholdRatio = readPresetCompaction(entries[0].options.config)?.thresholdRatio ?? COMPACTION_DEFAULT_RATIO;
		return merged;
	};
	const applyCompaction = async (patch) => {
		if (patch === undefined) return;
		const entries = presetDeclarations();
		if (entries.length === 0) throw new TeamModelError('COMPACTION_UNAVAILABLE', '当前组合里没有带 compaction-basic 行的 Agent 预设，无法写入压缩阈值', 409);
		const configEditor = service('configEditor');
		for (const entry of entries) {
			const next = withPresetCompaction(structuredClone(entry.options.config ?? {}), patch);
			if (JSON.stringify(next) === JSON.stringify(entry.options.config ?? {})) continue;
			try {
				await configEditor.edit(entry, () => next);
				log.info(`team-model: preset ${entry.options.id} compaction updated (threshold ${patch.thresholdRatio ?? 'kept'}, policies ${patch.policies?.length ?? 0})`);
			} catch (error) {
				throw new TeamModelError('COMPACTION_WRITE_FAILED', `无法写入预设 ${entry.options.id} 的压缩设置：${error instanceof Error ? error.message : String(error)}`, 500);
			}
		}
	};

	// Per-lead teammate cap: a synchronous guard refuses a delegation once the
	// lead's tree holds its configured cap. The Host-wide cap is enforced by the
	// runtime itself; this one only tightens it for one lead model.
	using(['tools'], (scope) => {
		scope.effect(() => scope.tools.guard((execution) => {
			try {
				if (execution.name !== 'subagent' && execution.name !== 'subagent_fork') return undefined;
				const caller = execution.agent;
				if (caller === undefined) return undefined;
				// The session's Team switch comes first: with Team off there is no
				// team to size, so the delegation is refused outright.
				const off = teamModeDenial(teamModeOf(caller), view().teamModeGate);
				if (off !== undefined) return off;
				const subagents = ctx.get('subagents');
				if (subagents === undefined) return undefined;
				const root = subagents.rootOf(caller);
				const lead = root.model?.current();
				if (lead === undefined || lead === null) return undefined;
				const doc = view();
				const denial = capDenial({
					limits: doc.limits,
					globalLimit: doc.globalLimit,
					leadRoute: { provider: lead.provider, model: lead.model },
					running: subagents.capacityOf(caller).running,
					names: { settingsTitle: 'Team model' },
				});
				if (denial === undefined) return undefined;
				return { reason: denial, info: { name: 'TeamModelError', code: 'TEAM_SIZE_CAP', reason: denial } };
			} catch (error) {
				log.warn(`team-model: cap guard skipped: ${error instanceof Error ? error.message : String(error)}`);
				return undefined;
			}
		}), 'team-model: per-lead cap guard');
	});

	// The hint tells the lead how to label delegations. It lives only while a
	// type exists, so its retirement note reaches the lead when the last type
	// goes away; until the prompt registry is active, refreshing is a no-op.
	let hintDispose;
	let refreshHint = () => {};
	using(['systemPrompt'], (scope) => {
		const systemPrompt = scope.systemPrompt;
		refreshHint = () => {
			hintDispose?.();
			hintDispose = undefined;
			const types = view().types;
			if (!cfg.promptHint || types.length === 0) return;
			hintDispose = systemPrompt.section({
				name: 'team-model:types',
				order: systemPrompt.getSectionOrder('TOOL_SUBAGENT') + 5,
				// Team mode off (DSH's own switch) hides the hint too: the lead
				// must not be taught to label delegations it is refused anyway.
				text: (context) => (context.agent?.session?.header?.origin === 'subagent' || teamModeOf(context.agent) === false ? '' : promptHintText(types)),
				retirement: 'The teammate-type routing hints no longer apply.',
			});
		};
		refreshHint();
		scope.effect(() => () => {
			refreshHint = () => {};
			hintDispose?.();
			hintDispose = undefined;
		}, 'team-model: prompt hint');
	});

	/* HTTP route ---------------------------------------------------- */

	async function handleAction(input) {
		switch (input.action) {
			case 'read':
				return { ...view(), compaction: compactionView(), officialRouting: routingStatus(), recent: recent.slice() };
			case 'write': {
				// Fence against what is on disk now, not what this process cached.
				store.reload();
				const current = view();
				if (input.expectedRevision !== current.revision) {
					throw new TeamModelError('REVISION_CONFLICT', '设置已在别处更新，请重新加载后再保存', 409);
				}
				// The first write pins the inherited global cap, so a later ceiling raise never reads back as the user's value.
				const globalLimit = input.globalLimit ?? current.globalLimit ?? undefined;
				const revision = store.set(input.types, input.rules, input.pairs, input.limits, globalLimit, input.leads, input.teamModeGate ?? current.teamModeGate);
				refreshHint();
				await syncCeiling();
				await applyCompaction(input.compaction);
				return { ...view(), compaction: compactionView(), officialRouting: routingStatus(), revision };
			}
			case 'reset': {
				store.clear();
				refreshHint();
				await syncCeiling();
				return { ...view(), compaction: compactionView(), officialRouting: routingStatus() };
			}
			default:
				throw new TeamModelError('INVALID_REQUEST', '未知的 action');
		}
	}

	async function handleRequest(request, response) {
		if (request.method !== 'POST') {
			response.writeHead(405, { allow: 'POST' });
			response.end();
			return;
		}
		const contentType = request.headers?.['content-type'];
		if (typeof contentType !== 'string' || !contentType.toLowerCase().startsWith('application/json')) {
			sendJson(response, 415, { ok: false, error: { code: 'INVALID_REQUEST', message: '需要 application/json' } });
			return;
		}
		if (!sameOrigin(request)) {
			sendJson(response, 403, { ok: false, error: { code: 'FORBIDDEN', message: '仅允许同源请求' } });
			return;
		}
		try {
			const input = decodeAction(await readJson(request));
			sendJson(response, 200, { ok: true, value: await handleAction(input) });
		} catch (error) {
			const known = error instanceof TeamModelError;
			sendJson(response, known ? error.status : 500, {
				ok: false,
				error: { code: known ? error.code : 'INTERNAL', message: error instanceof Error ? error.message : String(error) },
			});
		}
	}

	// Registered through a webServer dependency injection, like the shipped
	// Host rows: the route appears when the listener is up and returns after a
	// restart, instead of being skipped for good when apply() ran first.
	const registered = using(['webServer'], (scope) => {
		scope.effect(() => scope.webServer.register({ kind: 'exact', path: ROUTE, handler: handleRequest }), 'team-model: HTTP route');
		log.info(`team-model: settings route POST ${ROUTE} registered`);
	});
	if (!registered) log.warn('webServer unavailable; the settings page cannot reach the Host half');
}

export { DEFAULTS };
