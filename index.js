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
 * repository the user can reach) and `repo` (one repository with the
 * collaborators and their roles, which needs the viewer's write access).
 * Overviews and details are cached for `cacheTtlSeconds`; `force` bypasses
 * the cache.
 */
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

/** Route the Client posts to. */
export const ROUTE = "/dsh-github-explorer";
/** Package version reported by `inspect`. */
export const VERSION = "1.0.0";
/** Build stamp shared with the Client half (diagnostics only). */
export const BUILD = "2026-12-18.01";
/** Upper bound on one request body (settings and names only ride this route). */
const MAX_BODY_BYTES = 16 * 1024;
/** Credential reference names are POSIX shell identifiers. */
const CREDENTIAL_REF = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ACTIONS = new Set(["status", "setToken", "unsetToken", "overview", "repo", "inspect"]);

const DEFAULTS = {
	tokenRef: "GITHUB_TOKEN",
	apiBase: "https://api.github.com",
	webBase: "https://github.com",
	cacheTtlSeconds: 60,
	maxPages: 10,
	timeoutMs: 15000,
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
	};
}

/** Validate the route body; unknown fields are dropped. */
export function decodeInput(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ExplorerError("INVALID_REQUEST", "请求体必须是对象");
	if (typeof value.action !== "string" || !ACTIONS.has(value.action)) throw new ExplorerError("INVALID_REQUEST", "未知的 action");
	const out = { action: value.action, force: value.force === true };
	if (value.action === "setToken") out.value = value.value;
	if (value.action === "repo") out.fullName = typeof value.fullName === "string" ? value.fullName : "";
	return out;
}

/**
 * The plugin's whole state and behaviour, independent of Cordis so the unit
 * tests drive it directly.
 * @param options.config - a `normalizeConfig` result.
 * @param options.credentials - the Harness credential service, or a function returning it (read per operation, since it may activate later).
 * @param options.fetchImpl - `fetch` or a test double.
 * @param options.now - the clock, in milliseconds.
 * @param options.env - the environment read as the ambient fallback.
 */
export function createExplorer({ config, credentials = undefined, fetchImpl = globalThis.fetch, now = () => Date.now(), env = process.env }) {
	if (typeof fetchImpl !== "function") throw new Error("github-explorer: this Host has no fetch implementation");
	let overviewCache = null;
	const repoCache = new Map();
	let lastRate = null;
	let profile = null;
	let lastToken = null;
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

	function inspect() {
		return {
			build: BUILD,
			version: VERSION,
			config,
			cached: { overview: overviewCache !== null, repos: repoCache.size },
			rate: lastRate,
		};
	}

	return { status, setToken, unsetToken, overview, repo, inspect };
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

export function apply(ctx, config) {
	const cfg = normalizeConfig(config);
	const explorer = createExplorer({ config: cfg, credentials: () => ctx.get?.("credentials") });
	const handleRequest = createHandler(explorer);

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
