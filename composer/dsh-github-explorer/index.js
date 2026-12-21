/**
 * dsh-github-explorer — Host half.
 *
 * Serves the GitHub panel's data over one exact webServer route,
 * `POST /dsh-github-explorer` (JSON, same-origin), which the Client half
 * calls. The GitHub token never reaches the page: it is resolved per
 * operation from the Harness credential service (`tokenRef`, the store
 * first, then the launching environment), held only inside one request,
 * and sent to the GitHub API alone.
 *
 * Actions: `status` (is a token configured, who is it), `setToken`
 * (probe, then store), `unsetToken`, `overview` (profile and every
 * repository the user can reach), `repo` (one repository with the
 * collaborators and their roles, which needs the viewer's write access),
 * `policy` / `setPolicy` / `clearAudit` (the push policy and its decision
 * log). Overviews and details are cached for `cacheTtlSeconds`; `force`
 * bypasses the cache.
 *
 * Push policy gate: since 1.1 the plugin also listens on
 * `tools/pre-execute`. Every `bash` / `pwsh` command is scanned for GitHub
 * writes (`git push`, `gh pr|release|repo|secret|…`), each operation is
 * resolved to a repository and branch through git, and the policy decides
 * `allow`, `ask` (the Harness approval card) or `deny` before the command
 * runs. The same policy answers the `github_permission` tool, and the
 * bundle ships the `github` skill that teaches the workflow around it.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	createGitHub,
	GitHubError,
	assertRepoName,
	assertToken,
	maskToken,
	normalizeCollaborator,
	normalizeRepo,
	normalizeUser,
	summarize,
} from "./lib/github.js";
import { ACTIONS, GATES, LEVELS, PolicyError, combineDecisions, decide, normalizePolicy, parseRepoRef, scanCode, scanCommand } from "./lib/policy.js";
import { PolicyStore } from "./lib/store.js";
import { createRemoteResolver, githubHosts } from "./lib/git-remote.js";

/** Route the Client posts to. */
export const ROUTE = "/dsh-github-explorer";
/** Package version reported by `inspect`. */
export const VERSION = "1.2.0";
/** Build stamp shared with the Client half (diagnostics only). */
export const BUILD = "2026-12-21.02";
/** The skill this bundle registers and the tool it contributes. */
export const SKILL_NAME = "github";
export const PERMISSION_TOOL = "github_permission";
/** Stable identity of a policy denial, for the skill and the audit. */
export const GATE_INFO = Object.freeze({ name: "GitHubPushPolicyDenied", code: "GITHUB_PUSH_POLICY" });
/** Tools whose `command` is scanned as a shell line, and the program text scanned literally. */
export const GATE_TOOLS = Object.freeze(["bash", "pwsh"]);
export const SCAN_TOOLS = Object.freeze(["cua_run_code"]);
/** Upper bound on one request body (a policy with many repository overrides rides this route). */
const MAX_BODY_BYTES = 256 * 1024;
/** Credential reference names are POSIX shell identifiers. */
const CREDENTIAL_REF = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ACTIONS_SET = new Set(["status", "setToken", "unsetToken", "overview", "repo", "policy", "setPolicy", "clearAudit", "inspect"]);
const DEFAULT_PROTECTED = ["main", "master"];

const DEFAULTS = {
	tokenRef: "GITHUB_TOKEN",
	apiBase: "https://api.github.com",
	webBase: "https://github.com",
	cacheTtlSeconds: 60,
	maxPages: 10,
	timeoutMs: 15000,
	policyFile: "github-explorer/policy.json",
	protectedBranches: DEFAULT_PROTECTED,
};

export class ExplorerError extends Error {
	constructor(code, message, status = 400, extra = undefined) {
		super(message);
		this.name = "ExplorerError";
		this.code = code;
		this.status = status;
		this.extra = extra;
	}
}

const positive = (value, fallback) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback);

/** An http(s) origin without a trailing slash; the default when the value is not one. */
function httpOrigin(value, fallback) {
	const text = typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
	return /^https?:\/\/[^\s/]+/i.test(text) ? text : fallback;
}

/** A relative state-file path under DSH_HOME: segments only, no `..`, no absolute path. */
function relativeFile(value, fallback) {
	const text = typeof value === "string" ? value.trim().replace(/\\+/g, "/").replace(/^\/+/, "") : "";
	if (text === "" || text.split("/").some((segment) => segment === "" || segment === ".." || segment === ".") || /^[A-Za-z]:/.test(text)) return fallback;
	return text;
}

/** Branch names to protect regardless of what git reports: strings only, deduplicated, bounded. */
function branchList(value, fallback) {
	if (!Array.isArray(value)) return [...fallback];
	const out = [];
	for (const item of value) {
		const name = typeof item === "string" ? item.trim().replace(/^refs\/heads\//, "") : "";
		if (name !== "" && !out.includes(name)) out.push(name);
		if (out.length >= 32) break;
	}
	return out;
}

/** Fill defaults and reject malformed values from the row's `config`. */
export function normalizeConfig(config) {
	const raw = config && typeof config === "object" ? config : {};
	const tokenRef = typeof raw.tokenRef === "string" ? raw.tokenRef.trim() : DEFAULTS.tokenRef;
	if (!CREDENTIAL_REF.test(tokenRef)) throw new Error("github-explorer: tokenRef must be a POSIX identifier, got " + JSON.stringify(raw.tokenRef));
	return {
		tokenRef,
		apiBase: httpOrigin(raw.apiBase, DEFAULTS.apiBase),
		webBase: httpOrigin(raw.webBase, DEFAULTS.webBase),
		cacheTtlSeconds: positive(raw.cacheTtlSeconds, DEFAULTS.cacheTtlSeconds),
		maxPages: Math.min(positive(raw.maxPages, DEFAULTS.maxPages), 50),
		timeoutMs: positive(raw.timeoutMs, DEFAULTS.timeoutMs),
		policyFile: relativeFile(raw.policyFile, DEFAULTS.policyFile),
		protectedBranches: branchList(raw.protectedBranches, DEFAULTS.protectedBranches),
	};
}

/** Validate the route body; unknown fields are dropped. */
export function decodeInput(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ExplorerError("INVALID_REQUEST", "请求体必须是对象");
	if (typeof value.action !== "string" || !ACTIONS_SET.has(value.action)) throw new ExplorerError("INVALID_REQUEST", "未知的 action");
	const out = { action: value.action, force: value.force === true };
	if (value.action === "setToken") out.value = value.value;
	if (value.action === "setPolicy") out.value = value.value;
	if (value.action === "repo") out.fullName = typeof value.fullName === "string" ? value.fullName : "";
	return out;
}

/** Where the policy document lives when the row does not say: `$DSH_HOME`, else `~/.dsh`. */
export function policyFilePath(config, env = process.env, home = os.homedir()) {
	const root = typeof env.DSH_HOME === "string" && env.DSH_HOME.trim() !== "" ? env.DSH_HOME.trim() : path.join(home, ".dsh");
	return path.join(root, config.policyFile);
}

/** Split a SKILL.md document into its frontmatter fields and body; a missing or broken frontmatter yields empty fields. */
export function splitFrontmatter(text) {
	const source = String(text ?? "");
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source);
	if (!match) return { fields: {}, body: source };
	const fields = {};
	for (const line of match[1].split(/\r?\n/)) {
		const colon = line.indexOf(":");
		if (colon === -1 || /^\s/.test(line)) continue;
		const key = line.slice(0, colon).trim();
		let value = line.slice(colon + 1).trim();
		if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
		fields[key] = value;
	}
	return { fields, body: match[2] };
}

/** The `github` skill as the skills registry receives it; `dir` is the absolute skill directory for relative references. */
export function skillRegistration(dir) {
	const file = path.join(dir, "SKILL.md");
	const { fields, body } = splitFrontmatter(fs.readFileSync(file, "utf8"));
	return {
		name: fields.name && fields.name !== "" ? fields.name : SKILL_NAME,
		description: fields.description ?? "",
		whenToUse: fields.when_to_use,
		source: "bundled",
		path: file,
		resourceBase: { kind: "directory", path: dir },
		content: body,
	};
}

/**
 * The plugin's whole state and behaviour, independent of Cordis so the unit
 * tests drive it directly.
 * @param options.config - a `normalizeConfig` result.
 * @param options.credentials - the Harness credential service, or a function returning it (read per operation, since it may activate later).
 * @param options.fetchImpl - `fetch` or a test double.
 * @param options.now - the clock, in milliseconds.
 * @param options.env - the environment read as the ambient fallback.
 * @param options.store - the `PolicyStore` behind the policy actions; without one they answer `POLICY_UNAVAILABLE`.
 * @param options.hosts - the hosts treated as GitHub (`githubHosts`); default github.com plus the configured bases.
 * @param options.sessionId - the session label recorded with a decision; defaults to `exec.agent.id`.
 */
export function createExplorer({ config, credentials = undefined, fetchImpl = globalThis.fetch, now = () => Date.now(), env = process.env, store = undefined, hosts = githubHosts(config) }) {
	if (typeof fetchImpl !== "function") throw new Error("github-explorer: this Host has no fetch implementation");
	let overviewCache = null;
	const repoCache = new Map();
	let lastRate = null;
	let profile = null;
	let lastToken = null;
	const runtime = { gate: false, tool: false, skill: false };
	const onRate = (rate) => {
		if (rate) lastRate = rate;
	};
	const creds = () => (typeof credentials === "function" ? credentials() : credentials);

	/** The token behind `tokenRef`: the credential store first, then the environment. */
	async function resolveToken() {
		const ref = config.tokenRef;
		const service = creds();
		if (service?.resolve !== undefined) {
			try {
				const hit = await service.resolve(ref);
				if (typeof hit?.value === "string" && hit.value.trim() !== "") {
					lastToken = { ref, source: typeof hit.source === "string" && hit.source !== "" ? hit.source : "credential", masked: maskToken(hit.value) };
					return hit.value.trim();
				}
			} catch {
				// fall through to the launching environment
			}
		}
		const fromEnv = env?.[ref];
		if (typeof fromEnv === "string" && fromEnv.trim() !== "") {
			lastToken = { ref, source: "env", masked: maskToken(fromEnv) };
			return fromEnv.trim();
		}
		lastToken = null;
		return null;
	}

	function clearCache() {
		overviewCache = null;
		repoCache.clear();
	}

	const fresh = (entry) => entry != null && now() - entry.at < config.cacheTtlSeconds * 1000;

	async function status() {
		const token = await resolveToken();
		return {
			configured: token !== null,
			token: token === null ? null : lastToken,
			user: profile?.user ?? null,
			rate: lastRate,
			apiBase: config.apiBase,
			webBase: config.webBase,
			fetchedAt: overviewCache?.value.fetchedAt ?? null,
			cached: { overview: overviewCache !== null, repos: repoCache.size },
			gate: { ...runtime },
		};
	}

	/** Probe the token before it is stored, so a bad value never replaces a working one. */
	async function setToken(value) {
		const token = assertToken(value);
		const service = creds();
		if (service?.set === undefined) throw new ExplorerError("CREDENTIALS_UNAVAILABLE", "Host 的 credentials 服务不可用，无法保存令牌", 503);
		const api = createGitHub({ token, apiBase: config.apiBase, fetchImpl, timeoutMs: config.timeoutMs, onRate });
		const user = normalizeUser(await api.user());
		if (!user.login) throw new GitHubError("AUTH_FAILED", "GitHub returned no account for this token", 401);
		await service.set(config.tokenRef, token);
		clearCache();
		profile = { user };
		return { status: await status(), user };
	}

	async function unsetToken() {
		const service = creds();
		if (service?.unset === undefined) throw new ExplorerError("CREDENTIALS_UNAVAILABLE", "Host 的 credentials 服务不可用，无法移除令牌", 503);
		await service.unset(config.tokenRef);
		clearCache();
		profile = null;
		return { status: await status() };
	}

	/** Profile and every repository the token can see. */
	async function overview(force) {
		if (!force && fresh(overviewCache)) return overviewCache.value;
		const token = await resolveToken();
		if (token === null) throw new ExplorerError("NOT_CONFIGURED", "尚未配置 GitHub 令牌", 400);
		const api = createGitHub({ token, apiBase: config.apiBase, fetchImpl, timeoutMs: config.timeoutMs, onRate });
		const [rawUser, reposResult] = await Promise.all([api.user(), api.repos(config.maxPages)]);
		const user = normalizeUser(rawUser);
		const warnings = [];
		if (reposResult.truncated) warnings.push("truncated");
		const repos = reposResult.items.map(normalizeRepo).filter((repo) => repo.fullName !== "");
		const value = {
			user,
			repos,
			stats: summarize(repos, user.login),
			fetchedAt: new Date(now()).toISOString(),
			warnings,
			truncated: reposResult.truncated ? { count: repos.length, pages: reposResult.pages } : null,
			rate: lastRate,
		};
		profile = { user };
		overviewCache = { value, at: now() };
		return value;
	}

	/**
	 * One repository with the collaborators and roles GitHub reports for it.
	 * Listing collaborators needs the viewer's write access (and read:org on
	 * organization repositories), so a read-only viewer never triggers the call.
	 */
	async function repo(fullName, force) {
		const name = assertRepoName(fullName);
		const cached = repoCache.get(name);
		if (!force && fresh(cached)) return cached.value;
		const token = await resolveToken();
		if (token === null) throw new ExplorerError("NOT_CONFIGURED", "尚未配置 GitHub 令牌", 400);
		const api = createGitHub({ token, apiBase: config.apiBase, fetchImpl, timeoutMs: config.timeoutMs, onRate });
		const repo = normalizeRepo(await api.repo(name));
		const warnings = [];
		let collaborators = null;
		if (repo.permissions.push) {
			try {
				const result = await api.collaborators(name, Math.min(config.maxPages, 5));
				if (Array.isArray(result.items)) {
					collaborators = result.items.map(normalizeCollaborator).filter((collaborator) => collaborator.login !== "");
					if (result.truncated) warnings.push("collaboratorsTruncated");
				}
			} catch (error) {
				// GitHub refuses without the scope (read:org on organization repositories); the detail stays useful without it.
				if (error instanceof GitHubError && (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")) warnings.push("collaboratorsFailed");
				else throw error;
			}
		} else {
			warnings.push("collaboratorsNeedsWrite");
		}
		const value = { repo, collaborators, warnings, fetchedAt: new Date(now()).toISOString(), rate: lastRate };
		repoCache.set(name, { value, at: now() });
		return value;
	}

	/* ------------------------------------------------------------------ */
	/* push policy                                                         */
	/* ------------------------------------------------------------------ */

	const requireStore = () => {
		if (store === undefined) throw new ExplorerError("POLICY_UNAVAILABLE", "本 Host 未配置策略存储", 503);
		return store;
	};

	/** The default branch of a repository the overview already listed; null when unknown. */
	function defaultBranchOf(repo) {
		if (typeof repo !== "string" || repo === "" || overviewCache === null) return null;
		const key = repo.toLowerCase();
		const hit = overviewCache.value.repos.find((item) => item.fullName.toLowerCase() === key);
		return hit?.defaultBranch ?? null;
	}

	function policyView() {
		const state = requireStore().get();
		return {
			policy: state.policy,
			audit: state.audit,
			loadWarning: requireStore().loadWarning,
			meta: {
				actions: ACTIONS,
				levels: LEVELS,
				// The page's repo-first vocabulary: the same presets the Host expands.
				presets: GATES.map(({ id, zh, en, description, levels: preset }) => ({ id, zh, en, description, levels: preset })),
				protectedBranches: config.protectedBranches,
				hosts: [...hosts],
				policyFile: config.policyFile,
			},
			gate: { ...runtime },
		};
	}

	async function policy() {
		return policyView();
	}

	async function setPolicy(value) {
		let stored;
		try {
			stored = requireStore().setPolicy(value);
		} catch (error) {
			if (error instanceof PolicyError) throw new ExplorerError(error.code, error.message);
			throw error;
		}
		return policyView();
	}

	async function clearAudit() {
		requireStore().clearAudit();
		return policyView();
	}

	/**
	 * Answer `github_permission`: the decision a pending operation would get,
	 * from the policy alone (no git). `operation` is one of `ACTIONS`.
	 */
	async function check({ operation, repo = undefined, branch = undefined } = {}) {
		if (!ACTIONS.includes(operation)) throw new ExplorerError("INVALID_REQUEST", "operation 必须是 " + ACTIONS.join(" / ") + " 之一");
		const state = requireStore().get();
		const policy = state.policy;
		const name = typeof repo === "string" && repo.trim() !== "" ? parseRepoRef(repo) : null;
		const cleanBranch = typeof branch === "string" && branch.trim() !== "" ? branch.trim().replace(/^refs\/heads\//, "") : null;
		// A `push` query goes through git semantics so a protected branch reports as protectedPush; other operations pass through.
		const result = decide(policy, { tool: operation === "push" ? "git" : "gh", action: operation, excerpt: "", branch: cleanBranch, unknown: false }, { repo: name, github: true, currentBranch: cleanBranch, defaultBranch: defaultBranchOf(name), protectedBranches: config.protectedBranches });
		return {
			ok: true,
			enabled: policy.enabled,
			operation,
			repo: name,
			branch: cleanBranch,
			decision: policy.enabled ? result.decision : "allow",
			level: result.level,
			source: result.source,
			gate: result.gate ?? null,
			reason: result.reason,
			...(policy.enabled ? {} : { hint: "策略总开关已关闭：门禁放行所有 GitHub 写操作。" }),
		};
	}

	/** Runtime flags the page shows next to the policy: whether the gate, tool, and skill are live. */
	function setRuntimeStatus(patch) {
		Object.assign(runtime, patch);
	}

	function inspect() {
		return {
			build: BUILD,
			version: VERSION,
			config,
			cached: { overview: overviewCache !== null, repos: repoCache.size },
			rate: lastRate,
			gate: { ...runtime },
		};
	}

	return { status, setToken, unsetToken, overview, repo, policy, setPolicy, clearAudit, check, setRuntimeStatus, defaultBranchOf, inspect, hosts };
}

/* ------------------------------------------------------------------ */
/* push policy gate                                                    */
/* ------------------------------------------------------------------ */

/** The operations a tool call would run, or null when the tool is not scanned. */
export function extractOps(exec) {
	const name = typeof exec?.name === "string" ? exec.name : "";
	const args = typeof exec?.arguments === "object" && exec?.arguments !== null ? exec.arguments : {};
	if (GATE_TOOLS.includes(name)) {
		return {
			ops: scanCommand(typeof args.command === "string" ? args.command : ""),
			workdir: typeof args.workdir === "string" && args.workdir.trim() !== "" ? args.workdir : null,
		};
	}
	if (SCAN_TOOLS.includes(name)) return { ops: scanCode(typeof args.code === "string" ? args.code : ""), workdir: null };
	return null;
}

/** `~` and relative directories against a base; an absolute directory wins. */
export function resolveDirectory(base, dir, home = os.homedir()) {
	if (typeof dir !== "string" || dir === "") return base;
	if (dir === "~") return home;
	if (dir.startsWith("~/")) return path.join(home, dir.slice(2));
	if (path.isAbsolute(dir)) return path.normalize(dir);
	return base === null ? path.normalize(dir) : path.resolve(base, dir);
}

const safeCall = (fn, fallback = null) => {
	try {
		return fn();
	} catch {
		return fallback;
	}
};

/**
 * The `tools/pre-execute` listener. Denials return at once; an `ask`
 * delegates first so a stricter downstream decision wins, then asks unless
 * the session's approval policy is `never` (no card can appear, so the
 * call is denied with an explanation). A disabled policy, an unscanned
 * tool, or a read-only scan simply delegates.
 *
 * @param options.bundle - `{ policyStore, hosts, protectedBranches, defaultBranchOf }`.
 * @param options.resolver - `createRemoteResolver()`; answers which repository a directory pushes to.
 * @param options.workingDirectory - `(session) => cwd` or null.
 * @param options.approval - `() => approvalService | undefined`.
 * @param options.record - receives every scanned call's decisions for the audit (defaults to the store).
 */
export function createGate({ bundle, resolver, workingDirectory = null, approval = null, record = null, processCwd = () => process.cwd() }) {
	const store = () => bundle.policyStore;
	const protectedBranches = bundle.protectedBranches;
	const hosts = bundle.hosts;

	async function decideAll(exec, { ops, workdir }) {
		const session = exec.agent?.session ?? null;
		const signal = exec.signal;
		const sessionCwd = session !== null && typeof workingDirectory === "function" ? safeCall(() => workingDirectory(session)) : null;
		const base = workdir !== null ? resolveDirectory(sessionCwd ?? processCwd(), workdir) : sessionCwd ?? processCwd();
		const decisions = [];
		for (const op of ops) {
			const context = { repo: null, github: undefined, currentBranch: null, defaultBranch: null, protectedBranches };
			if (op.repo !== null) {
				context.repo = op.repo;
				context.github = true;
				context.defaultBranch = bundle.defaultBranchOf(op.repo);
			} else if (base !== null && op.tool === "git") {
				const info = await resolver.context({ cwd: resolveDirectory(base, op.dir), remote: op.remote ?? "origin", signal });
				context.repo = info.repo;
				context.currentBranch = info.currentBranch;
				context.defaultBranch = info.defaultBranch ?? bundle.defaultBranchOf(info.repo);
				context.github = info.repo === null ? undefined : hosts.has(info.host);
			} else if (base !== null) {
				// `gh` without --repo: the repository comes from the working directory's remote.
				const info = await resolver.context({ cwd: resolveDirectory(base, op.dir), remote: "origin", signal });
				context.repo = info.repo;
				context.defaultBranch = info.defaultBranch ?? bundle.defaultBranchOf(info.repo);
				context.github = info.repo === null ? undefined : hosts.has(info.host);
			}
			decisions.push(decide(store().get().policy, op, context));
		}
		return { decisions, session };
	}

	const denial = (worst, extra) => ({
		kind: "deny",
		reason: [worst.reason.zh, worst.reason.en, extra].filter(Boolean).join("\n"),
		info: { ...GATE_INFO, reason: `${worst.action}=${worst.level}@${worst.repo ?? "unknown"}${worst.branch ? "/" + worst.branch : ""}` },
	});
	const ask = (worst) => ({
		kind: "ask",
		reason: worst.reason.en,
		displayReason: { en: worst.reason.en, zh: worst.reason.zh },
	});

	return async function gate(exec, next) {
		const extracted = extractOps(exec);
		if (extracted === null || extracted.ops.length === 0) return next();
		const policy = store().get().policy;
		if (!policy.enabled) return next();
		const { decisions, session } = await decideAll(exec, extracted);
		// Read-only scans (dry-runs, `gh pr view`) are not decisions; they leave no trace.
		const writes = decisions.filter((decision) => decision.source !== "read");
		if (writes.length === 0) return next();
		const worst = combineDecisions(writes);
		const write = record ?? ((entry) => store().record(entry));
		write({
			sessionId: typeof exec.agent?.id === "string" ? exec.agent.id : null,
			tool: exec.name,
			excerpt: extracted.ops[0].excerpt,
			ops: writes.map((decision) => ({ action: decision.action, repo: decision.repo, branch: decision.branch, decision: decision.decision, source: decision.source })),
			decision: worst.decision,
		});
		if (worst.decision === "deny") return denial(worst);
		if (worst.decision === "ask") {
			const service = typeof approval === "function" ? approval() : null;
			if (session !== null && service?.overrideOf !== undefined && service.overrideOf(session) === "never") {
				return denial(worst, "本会话的审批策略为 never，无法弹出确认卡片，因此按拒绝处理；如需放行，请在 GitHub 面板 →「推送权限」把该仓库/操作改为允许。");
			}
			const downstream = await next();
			return downstream.kind === "allow" ? ask(worst) : downstream;
		}
		return next();
	};
}

/* ------------------------------------------------------------------ */
/* route                                                               */
/* ------------------------------------------------------------------ */

function sendJson(response, status, value) {
	response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
	response.end(JSON.stringify(value));
}

function readJson(request) {
	return new Promise((resolve, reject) => {
		const decoder = new TextDecoder();
		let text = "";
		let bytes = 0;
		let settled = false;
		const fail = (error) => {
			if (settled) return;
			settled = true;
			reject(error);
		};
		request.on("data", (chunk) => {
			if (settled) return;
			bytes += typeof chunk === "string" ? chunk.length : chunk.byteLength;
			if (bytes > MAX_BODY_BYTES) {
				fail(new ExplorerError("INVALID_REQUEST", "请求体过大"));
				return;
			}
			text += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
		});
		request.on("error", (error) => fail(error));
		request.on("end", () => {
			if (settled) return;
			settled = true;
			try {
				text += decoder.decode();
				resolve(JSON.parse(text));
			} catch {
				reject(new ExplorerError("INVALID_REQUEST", "请求体不是合法 JSON"));
			}
		});
	});
}

/** Same-origin fence: browsers send Origin on every POST; local bridges omit it. */
function sameOrigin(request) {
	const origin = request.headers?.origin;
	if (typeof origin !== "string" || origin === "" || origin === "null") return true;
	const host = request.headers?.host;
	return typeof host === "string" && (origin === "http://" + host || origin === "https://" + host);
}

/** A route handler over one explorer, exported so the unit tests exercise the real wire format. */
export function createHandler(explorer) {
	const known = (error) => error instanceof ExplorerError || error instanceof GitHubError;
	const run = async (input) => {
		switch (input.action) {
			case "status":
				return explorer.status();
			case "setToken":
				return explorer.setToken(input.value);
			case "unsetToken":
				return explorer.unsetToken();
			case "overview":
				return explorer.overview(input.force);
			case "repo":
				return explorer.repo(input.fullName, input.force);
			case "policy":
				return explorer.policy();
			case "setPolicy":
				return explorer.setPolicy(input.value);
			case "clearAudit":
				return explorer.clearAudit();
			case "inspect":
				return explorer.inspect();
			default:
				throw new ExplorerError("INVALID_REQUEST", "未知的 action");
		}
	};
	return async function handleRequest(request, response) {
		if (request.method !== "POST") {
			response.writeHead(405, { allow: "POST" });
			response.end();
			return;
		}
		const contentType = request.headers?.["content-type"];
		if (typeof contentType !== "string" || !contentType.toLowerCase().startsWith("application/json")) {
			sendJson(response, 415, { ok: false, error: { code: "INVALID_REQUEST", message: "需要 application/json" } });
			return;
		}
		if (!sameOrigin(request)) {
			sendJson(response, 403, { ok: false, error: { code: "FORBIDDEN", message: "仅允许同源请求" } });
			return;
		}
		try {
			sendJson(response, 200, { ok: true, value: await run(decodeInput(await readJson(request))) });
		} catch (error) {
			sendJson(response, known(error) ? error.status : 500, {
				ok: false,
				error: { code: known(error) ? error.code : "INTERNAL", message: error instanceof Error ? error.message : String(error), extra: known(error) ? error.extra : undefined },
			});
		}
	};
}

/* ------------------------------------------------------------------ */
/* agent tool                                                          */
/* ------------------------------------------------------------------ */

const OBJECT_OUTPUT = {
	type: "object",
	additionalProperties: true,
	properties: {
		ok: { type: "boolean", description: "本次调用是否产出了可用结果。" },
	},
	required: ["ok"],
};

export const PERMISSION_TOOL_DESCRIPTION = [
	"查询 DSH 的 GitHub 推送权限策略：在执行 git push、gh pr、gh release 等写操作之前，",
	"确认该仓库该操作会被允许（allow）、询问用户（ask）还是拒绝（deny），以及生效的规则层级与原因。",
	"operation 取 push / protectedPush / forcePush / pullRequest / merge / release / admin；",
	"repo 省略时按默认规则判断。被拒绝时不要换写法重试，请用户在 GitHub 面板调整策略或手动执行。",
].join("");

export function permissionToolDefinition(explorer) {
	return {
		name: PERMISSION_TOOL,
		description: PERMISSION_TOOL_DESCRIPTION,
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				operation: { type: "string", enum: [...ACTIONS], description: "要执行的操作类别：push=推送分支，protectedPush=推送到 main/master/默认分支，forcePush=强推或删远端分支，pullRequest=PR 写操作，merge=合并 PR，release=发版或推标签，admin=仓库管理或 API 写操作。" },
				repo: { type: "string", description: "目标仓库 owner/repo；省略时按默认规则判断。" },
				branch: { type: "string", description: "目标分支名（可选），用于判断是否受保护。" },
			},
			required: ["operation"],
		},
		output: {
			schema: OBJECT_OUTPUT,
			render: (_args, value) => [{ type: "text", text: renderPermission(value) }],
		},
		async execute(args) {
			return explorer.check(args ?? {});
		},
	};
}

/** One line the model reads: the verdict, the operation, the target, and the reason. */
export function renderPermission(value) {
	if (!value || value.ok !== true) return "查询失败。";
	const target = value.repo ? value.repo + (value.branch ? "@" + value.branch : "") : value.branch ? "@" + value.branch : "默认规则";
	const head = `GitHub 推送权限：${value.operation} → ${value.decision.toUpperCase()}（${target}，${value.source}${value.level && value.level !== value.decision ? "，配置为 " + value.level : ""}）`;
	const reason = value.reason?.zh ?? "";
	return [head, reason, value.hint ?? ""].filter(Boolean).join("\n");
}

/* ------------------------------------------------------------------ */
/* plugin                                                              */
/* ------------------------------------------------------------------ */

export function apply(ctx, config, options = {}) {
	const cfg = normalizeConfig(config);
	const logger = ctx.logger ?? console;
	const store = new PolicyStore(policyFilePath(cfg, options.env, options.home));
	store.load();
	if (store.loadWarning !== null) logger.warn?.("[github-explorer] " + store.loadWarning);
	const hosts = githubHosts(cfg);
	const explorer = createExplorer({ config: cfg, credentials: () => ctx.get?.("credentials"), store, hosts });
	/** The gate reads the store, hosts, and protected branches through the explorer's bundle. */
	const bundle = { policyStore: store, hosts, protectedBranches: cfg.protectedBranches, defaultBranchOf: explorer.defaultBranchOf };
	const resolver = createRemoteResolver();
	const workingDirectory = (session) => ctx.get?.("workingDirectory")?.get(session) ?? null;
	const approval = () => ctx.get?.("approval");
	const handleRequest = createHandler(explorer);

	// The gate: a waterfall listener on the Host context sees every agent's calls.
	if (typeof ctx.on === "function") {
		const gate = createGate({ bundle, resolver, workingDirectory, approval });
		ctx.effect(() => ctx.on("tools/pre-execute", gate, { prepend: true }), "github-explorer: push policy gate");
		explorer.setRuntimeStatus({ gate: true });
	} else {
		logger.warn?.("[github-explorer] this Host has no event bus; the push policy gate is off");
	}
	ctx.effect(() => () => store.dispose(), "github-explorer: policy flush");

	// The agent-facing query tool, when a tools registry is present.
	const registerTool = (scope) => {
		scope.effect(() => scope.tools.register(permissionToolDefinition(explorer)), "github-explorer: github_permission tool");
		explorer.setRuntimeStatus({ tool: true });
	};
	if (typeof ctx.inject === "function") ctx.inject(["tools"], registerTool);
	else if (ctx.tools?.register !== undefined) registerTool(ctx);

	// The bundled `github` skill, when a skills registry is present.
	const skillDir = fileURLToPath(new URL("./skills/github/", import.meta.url));
	const registerSkill = (scope) => {
		scope.effect(() => scope.skills.register(skillRegistration(skillDir)), "github-explorer: github skill");
		explorer.setRuntimeStatus({ skill: true });
	};
	if (typeof ctx.inject === "function") ctx.inject(["skills"], registerSkill);

	// Register the HTTP route through webServer dependency injection, like the
	// shipped Host plugins do: ctx.inject runs the callback when webServer is
	// available and re-runs it if the service restarts, so a plugin that
	// applies before the webServer fiber still registers its route.
	const registerRoute = (scope) => {
		scope.effect(() => scope.webServer.register({ kind: "exact", path: ROUTE, handler: handleRequest }), "github-explorer: HTTP route");
	};
	if (typeof ctx.inject === "function") {
		ctx.inject(["webServer"], (scope) => registerRoute(scope));
	} else {
		// Minimal contexts (unit tests) may expose only ctx.get.
		const webServer = ctx.get?.("webServer");
		if (webServer?.register !== undefined) registerRoute({ effect: ctx.effect, webServer });
		else console.warn("[github-explorer] webServer unavailable; the Client half cannot reach the Host");
	}
}
