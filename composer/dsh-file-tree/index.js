/**
 * dsh-file-tree — Host half.
 *
 * Serves the Client half's `POST /dsh-file-tree` route (exact webServer route,
 * JSON, same-origin only). The Session names the project: the route resolves
 * the Session's working directory on the Host and scans it with
 * `lib/walk.js`; the page never chooses a path, so the route cannot be used to
 * read arbitrary directories.
 *
 *   { action: "tree", sessionId, refresh? }  → walkTree(...) result
 *   { action: "inspect" }                     → build / version / config / cache
 *
 * Like usage-meter, the route is registered through `ctx.inject(["webServer"])`
 * so a late or restarted webServer still gets it, and every failure leaves the
 * Host running: apply never throws, the handler always answers JSON.
 */
import fs from "node:fs";
import { normalizeConfig, VERSION, walkTree } from "./lib/walk.js";

/** Build stamp shared with the Client half (diagnostics only). */
export const BUILD = "2026-12-18.01";
/** Exact route the Client half calls. */
export const ROUTE = "/dsh-file-tree";
/** Upper bound on one request body (no images ride this route). */
const MAX_BODY_BYTES = 16 * 1024;
const ACTIONS = new Set(["tree", "inspect"]);

/** A failure with a stable code the Client half can translate. */
export class TreeError extends Error {
	/**
	 * @param code - stable error code.
	 * @param message - human-readable detail.
	 * @param status - HTTP status (default 400).
	 */
	constructor(code, message, status = 400) {
		super(message);
		this.name = "TreeError";
		this.code = code;
		this.status = status;
	}
}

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
				fail(new TreeError("INVALID_REQUEST", "请求体过大", 413));
				return;
			}
			text += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
		});
		request.on("error", (error) => fail(error));
		request.on("end", () => {
			if (settled) return;
			settled = true;
			if (text === "") {
				resolve({});
				return;
			}
			try {
				resolve(JSON.parse(text));
			} catch {
				reject(new TreeError("INVALID_REQUEST", "请求体不是合法 JSON"));
			}
		});
	});
}

/** Same-origin check: a request with an Origin header must name its own Host. */
export function sameOrigin(request) {
	const origin = request.headers?.origin;
	if (typeof origin !== "string" || origin === "" || origin === "null") return true;
	const host = request.headers?.host;
	return typeof host === "string" && (origin === "http://" + host || origin === "https://" + host);
}

/** Validate one request body; throws TreeError on anything unexpected. */
export function decodeInput(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TreeError("INVALID_REQUEST", "请求体必须是对象");
	if (typeof value.action !== "string" || !ACTIONS.has(value.action)) throw new TreeError("INVALID_REQUEST", "未知的 action");
	if (value.action === "inspect") return { action: "inspect" };
	if (typeof value.sessionId !== "string" || value.sessionId === "") throw new TreeError("INVALID_REQUEST", "sessionId 不能为空");
	return { action: "tree", sessionId: value.sessionId, refresh: value.refresh === true };
}

/**
 * The action layer, independent of HTTP: resolves the Session's directory and
 * scans it (cached per root, in-flight scans shared).
 * @param cfg - normalized config.
 * @param resolveCwd - `(sessionId) => absolute directory | null`.
 * @param io - filesystem face forwarded to walkTree (tests inject a fake).
 */
export function createTreeService(cfg, resolveCwd, io = fs.promises) {
	const cache = new Map();
	const scan = async (root, refresh) => {
		const now = Date.now();
		const hit = cache.get(root);
		if (!refresh && hit !== undefined && hit.expires > now) return hit.promise;
		const entry = { expires: Number.POSITIVE_INFINITY, promise: null };
		entry.promise = walkTree(root, cfg, io).then((value) => {
			entry.expires = Date.now() + cfg.cacheSeconds * 1000;
			// Keep the cache small: one project per entry, at most 8 projects.
			if (cache.size > 8) cache.delete(cache.keys().next().value);
			return value;
		});
		cache.set(root, entry);
		// A failed scan must not poison the cache; the next request retries.
		entry.promise.catch(() => {
			if (cache.get(root) === entry) cache.delete(root);
		});
		return entry.promise;
	};

	async function handleAction(input) {
		switch (input.action) {
			case "inspect":
				return { build: BUILD, version: VERSION, config: cfg, cached: cache.size };
			case "tree": {
				const cwd = resolveCwd(input.sessionId);
				if (typeof cwd !== "string" || cwd === "") throw new TreeError("NO_PROJECT", "当前会话没有项目目录", 409);
				let stat;
				try {
					stat = await io.stat(cwd);
				} catch (error) {
					throw new TreeError("PROJECT_UNREADABLE", `项目目录无法读取（${error?.code ?? error?.message ?? "未知错误"}）`, 409);
				}
				if (!stat.isDirectory()) throw new TreeError("PROJECT_UNREADABLE", "项目目录不是文件夹", 409);
				const value = await scan(cwd, input.refresh);
				return { ...value, build: BUILD, showHidden: cfg.showHidden };
			}
			default:
				throw new TreeError("INVALID_REQUEST", "未知的 action");
		}
	}

	return { handleAction, cache };
}

/** Wrap the action layer into a Node HTTP handler. */
export function createHandler(service) {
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
			const input = decodeInput(await readJson(request));
			sendJson(response, 200, { ok: true, value: await service.handleAction(input) });
		} catch (error) {
			const known = error instanceof TreeError;
			sendJson(response, known ? error.status : 500, {
				ok: false,
				error: { code: known ? error.code : "INTERNAL", message: error instanceof Error ? error.message : String(error) },
			});
		}
	};
}

export const inject = ["sessions"];

/**
 * Host plugin body: resolve Session directories through `ctx.sessions` and
 * register the route. Never throws: a failure here logs and leaves the Host
 * running without the route (the view then shows its error state).
 * @param ctx - Host root context.
 * @param config - plugin row config (see cordis.patch.yml).
 */
export function apply(ctx, config) {
	let cfg;
	try {
		cfg = normalizeConfig(config);
	} catch {
		cfg = normalizeConfig(null);
	}
	const resolveCwd = (sessionId) => {
		try {
			const live = ctx.sessions?.get?.(sessionId);
			const cwd = live?.header?.cwd;
			if (typeof cwd === "string" && cwd !== "") return cwd;
		} catch {
			// Fall through to the list scan below.
		}
		try {
			for (const session of ctx.sessions?.list?.() ?? []) {
				if (session?.id === sessionId && typeof session.header?.cwd === "string" && session.header.cwd !== "") return session.header.cwd;
			}
		} catch {
			// No session service: the view reports NO_PROJECT.
		}
		return null;
	};
	const service = createTreeService(cfg, resolveCwd);
	const handler = createHandler(service);

	const registerRoute = (scope) => {
		scope.effect(() => scope.webServer.register({ kind: "exact", path: ROUTE, handler }), "file-tree: HTTP route");
	};
	try {
		if (typeof ctx.inject === "function") {
			ctx.inject(["webServer"], (scope) => {
				try {
					registerRoute(scope);
				} catch (error) {
					console.warn("[file-tree] route registration failed:", error instanceof Error ? error.message : error);
				}
			});
		} else {
			// Minimal contexts (unit tests) may expose only ctx.get.
			const webServer = ctx.get?.("webServer");
			if (webServer?.register !== undefined) registerRoute({ effect: ctx.effect, webServer });
			else console.warn("[file-tree] webServer unavailable; the Client half cannot reach the Host");
		}
	} catch (error) {
		console.warn("[file-tree] apply failed; Host continues without the route:", error instanceof Error ? error.message : error);
	}
}

export const ROUTE_PATH = ROUTE;
