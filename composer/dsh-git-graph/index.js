/**
 * dsh-git-graph — Host half.
 *
 * Serves the Client half's `POST /dsh-git-graph` route (exact webServer route,
 * JSON, same-origin only). The Session names the project: the route resolves
 * the Session's working directory on the Host and runs read-only git commands
 * there (`rev-parse`, `status`, `for-each-ref`, `log`, `show`, `diff-tree`) —
 * never a fetch, never a write, always through `execFile` without a shell,
 * with a timeout and a bounded buffer.
 *
 *   { action: "graph",  sessionId, repo?, ref?, limit? }  → history page + lanes
 *   { action: "commit", sessionId, repo?, hash }          → one commit + numstat
 *   { action: "inspect" }                                  → build / version / config
 *
 * `repo` is a path relative to the Session directory (what the "not a
 * repository" chooser offers when the directory merely contains repositories);
 * anything outside it is refused.
 *
 * Never-break-the-Host rules match dsh-file-tree: apply never throws, the
 * handler always answers JSON, and every failure carries a stable code.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { FIELD, RECORD, assignLanes, parseLog, parseNumstat, parseRefs, parseStatus } from "./lib/graph.js";

/** Package version reported by `inspect`. */
export const VERSION = "1.0.0";
/** Build stamp shared with the Client half (diagnostics only). */
export const BUILD = "2026-12-18.01";
/** Exact route the Client half calls. */
export const ROUTE = "/dsh-git-graph";
/** Upper bound on one request body. */
const MAX_BODY_BYTES = 16 * 1024;
const ACTIONS = new Set(["graph", "commit", "inspect"]);
const HASH_RE = /^[0-9a-f]{7,40}$/;
const REF_RE = /^(?!-)[A-Za-z0-9._/^~*-]{1,120}$/;
/** Hard ceilings a config or request can never exceed. */
export const LIMITS = Object.freeze({ limit: 2000, maxLanes: 40, timeoutMs: 30000, discoverDirs: 400, discoverDepth: 3 });
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", ".cache", ".venv", "venv", "__pycache__", ".pnpm-store"]);
const LOG_FORMAT = ["%H", "%P", "%an", "%ae", "%at", "%ct", "%s", "%D"].join(FIELD) + RECORD;
const SHOW_FORMAT = ["%H", "%P", "%an", "%ae", "%at", "%ct", "%D", "%s", "%b"].join(FIELD) + RECORD;

/** A failure with a stable code the Client half can translate. */
export class GraphError extends Error {
	/**
	 * @param code - stable error code.
	 * @param message - human-readable detail.
	 * @param status - HTTP status (default 400).
	 * @param details - optional structured facts (e.g. discovered repositories).
	 */
	constructor(code, message, status = 400, details) {
		super(message);
		this.name = "GraphError";
		this.code = code;
		this.status = status;
		this.details = details;
	}
}

function intIn(value, fallback, min, max) {
	const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
	return Math.min(max, Math.max(min, n));
}

/** Clamp the plugin config into the values the service uses. */
export function normalizeConfig(config) {
	const raw = config !== null && typeof config === "object" && !Array.isArray(config) ? config : {};
	const prompt = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, 2000) : null);
	return {
		limit: intIn(raw.limit, 300, 10, LIMITS.limit),
		maxLanes: intIn(raw.maxLanes, 24, 2, LIMITS.maxLanes),
		timeoutMs: intIn(raw.timeoutMs, 8000, 500, LIMITS.timeoutMs),
		all: raw.all !== false,
		// Optional overrides of the two composer prompts the view offers; the
		// Client half carries the defaults, so null means "use the built-in text".
		initPrompt: prompt(raw.initPrompt),
		firstCommitPrompt: prompt(raw.firstCommitPrompt),
	};
}

/* ------------------------------------------------------------------ */
/* git runner                                                          */
/* ------------------------------------------------------------------ */

function promisifyExecFile(execFileImpl) {
	return (file, args, options) => new Promise((resolve, reject) => {
		execFileImpl(file, args, options, (error, stdout, stderr) => {
			if (error) {
				error.stdout = stdout;
				error.stderr = stderr;
				reject(error);
			} else resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
		});
	});
}

/** Classify a failed git invocation into a GraphError with a one-line message. */
export function describeGitFailure(error, cwd) {
	const stderr = typeof error?.stderr === "string" ? error.stderr.trim() : "";
	if (error?.killed === true || /timed out/i.test(error?.message ?? "")) return new GraphError("GIT_TIMEOUT", `git 超时（${cwd}）`, 504);
	if (/not a git repository/i.test(stderr) || /not a git repository/i.test(error?.message ?? "")) return new GraphError("NOT_A_REPO", "当前目录不是 Git 仓库", 409);
	if (/detected dubious ownership/i.test(stderr)) return new GraphError("GIT_DUBIOUS", "git 拒绝访问（目录所有者不一致）", 409);
		if (error?.code === "ENOENT") return new GraphError("GIT_MISSING", "未找到 git 可执行文件（Windows：安装 Git for Windows 后完全重启 Harness，宿主才会继承新的 PATH）", 503);
	const first = stderr.split("\n").find((line) => line.trim() !== "") ?? "";
	return new GraphError("GIT_FAILED", first || error?.message || "git 执行失败", 500);
}

/**
 * Bind git to an executor. Tests inject a fake; production uses child_process.
 * @param execFileImpl - `(file, args, options, callback)` like child_process.execFile.
 * @returns `run(args, cwd, timeoutMs)` → stdout; rejects with GraphError.
 */
export function createGitRunner(execFileImpl = execFile) {
	const exec = promisifyExecFile(execFileImpl);
	return async function run(args, cwd, timeoutMs) {
		try {
			const { stdout } = await exec("git", args, {
				cwd,
				timeout: timeoutMs,
				maxBuffer: 32 * 1024 * 1024,
				windowsHide: true,
				env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", LANG: "C" },
			});
			return stdout;
		} catch (error) {
			throw describeGitFailure(error, cwd);
		}
	};
}

/* ------------------------------------------------------------------ */
/* repository discovery                                                */
/* ------------------------------------------------------------------ */

/**
 * Repositories directly inside a directory that is not one itself: a bounded
 * breadth-first walk that stops at every `.git` and never enters dependency
 * folders, so a "插件工厂"-style folder can offer its repositories.
 * @param cwd - the Session directory.
 * @param io - filesystem face (`readdir`, `stat`); tests inject a fake.
 * @returns `{ rel, name }` entries, shallowest first, at most 50.
 */
export async function discoverRepos(cwd, io = fs.promises) {
	const found = [];
	const seen = new Set([cwd]);
	let frontier = [{ abs: cwd, rel: "", depth: 0 }];
	while (frontier.length > 0 && found.length < 50 && seen.size < LIMITS.discoverDirs) {
		const next = [];
		for (const dir of frontier) {
			let entries;
			try {
				entries = await io.readdir(dir.abs, { withFileTypes: true });
			} catch {
				continue;
			}
			for (const dirent of entries) {
				const name = dirent.name;
				if (name === ".git") {
					found.push({ rel: dir.rel, name: dir.rel === "" ? path.basename(cwd) : path.basename(dir.rel) });
					break;
				}
				if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
				if (dir.depth + 1 > LIMITS.discoverDepth) continue;
				let isDir = false;
				try {
					isDir = dirent.isDirectory();
				} catch {
					isDir = false;
				}
				if (!isDir) continue;
				const abs = path.join(dir.abs, name);
				if (seen.has(abs)) continue;
				seen.add(abs);
				next.push({ abs, rel: dir.rel === "" ? name : dir.rel + "/" + name, depth: dir.depth + 1 });
			}
			if (found.length >= 50 || seen.size >= LIMITS.discoverDirs) break;
		}
		frontier = next;
	}
	// A directory that is itself a repository is listed first as "" — drop
	// it when the caller is already inside one; keep the nested ones.
	return found.filter((entry) => entry.rel !== "").sort((a, b) => a.rel.split("/").length - b.rel.split("/").length || a.rel.localeCompare(b.rel));
}

/* ------------------------------------------------------------------ */
/* service                                                             */
/* ------------------------------------------------------------------ */

/**
 * Whether `target` is `base` itself or lives below it. `path.relative` also
 * normalises separators and, on win32, compares case-insensitively — a string
 * prefix check would reject a Session whose cwd arrives as `D:/proj`.
 */
function isInside(base, target) {
	const rel = path.relative(base, target);
	return rel === "" || (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep));
}

/** Resolve `repoRel` ("" or a relative path) under `cwd`, refusing escapes. */
export function resolveRepoDir(cwd, repoRel) {
	const base = path.resolve(cwd);
	if (typeof repoRel !== "string" || repoRel === "") return base;
	if (path.isAbsolute(repoRel) || /^[A-Za-z]:/.test(repoRel)) throw new GraphError("INVALID_REPO", "repo 必须是相对路径");
	const abs = path.resolve(base, repoRel);
	if (!isInside(base, abs)) throw new GraphError("INVALID_REPO", "repo 超出当前项目目录");
	return abs;
}

/**
 * The action layer, independent of HTTP.
 * @param cfg - normalized config.
 * @param resolveCwd - `(sessionId) => absolute directory | null`.
 * @param run - git runner (`(args, cwd, timeoutMs) => stdout`).
 * @param io - filesystem face for repository discovery.
 */
export function createGraphService(cfg, resolveCwd, run, io = fs.promises) {
	async function repo(cwd, repoRel) {
		const dir = resolveRepoDir(cwd, repoRel);
		// A missing directory would surface as a spawn ENOENT, which the runner
		// cannot tell from a missing git; name the real problem here.
		let exists = false;
		try {
			exists = (await io.stat(dir)).isDirectory();
		} catch {
			exists = false;
		}
		if (!exists) throw new GraphError("PROJECT_UNREADABLE", "项目目录不存在或不是文件夹", 409, { repos: [] });
		let toplevel;
		try {
			toplevel = (await run(["rev-parse", "--show-toplevel"], dir, cfg.timeoutMs)).trim();
		} catch (error) {
			if (error instanceof GraphError && error.code === "NOT_A_REPO") {
				const repos = repoRel === "" || repoRel === undefined ? await discoverRepos(cwd, io) : [];
				error.details = { repos, prompts: { init: cfg.initPrompt, firstCommit: cfg.firstCommitPrompt } };
			}
			throw error;
		}
		if (toplevel === "") throw new GraphError("NOT_A_REPO", "当前目录不是 Git 仓库", 409, { repos: [], prompts: { init: cfg.initPrompt, firstCommit: cfg.firstCommitPrompt } });
		// git reports the real path (macOS: /private/var…), so compare real paths.
		const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
		const realDir = real(dir);
		const realTop = real(toplevel);
		const inside = realDir === realTop ? "" : realDir.startsWith(realTop + path.sep) ? realDir.slice(realTop.length + 1) : "";
		return { dir, toplevel, name: path.basename(toplevel) || toplevel, inside };
	}

	async function graph(input) {
		const started = Date.now();
		const cwd = resolveCwd(input.sessionId);
		if (typeof cwd !== "string" || cwd === "") throw new GraphError("NO_PROJECT", "当前会话没有项目目录", 409);
		const r = await repo(cwd, input.repo);
		const refText = await run(["for-each-ref", "--format=%(refname)%1f%(objectname:short)%1f%(HEAD)%1f%(upstream:short)%1f%(upstream:track)", "refs/heads", "refs/remotes"], r.dir, cfg.timeoutMs);
		const refs = parseRefs(refText);
		const names = new Set(refs.map((ref) => ref.name));
		let ref = input.ref;
		if (ref !== undefined && ref !== "__all__") {
			if (!REF_RE.test(ref) || !names.has(ref)) throw new GraphError("INVALID_REF", "未知的分支或引用");
		} else ref = undefined;
		const limit = intIn(input.limit, cfg.limit, 10, LIMITS.limit);
		const args = ["log", "--date-order", "--max-count=" + String(limit + 1), "--format=" + LOG_FORMAT];
		if (ref === undefined && cfg.all) args.push("--all");
		if (ref !== undefined) args.push(ref);
		const commits = parseLog(await run(args, r.dir, cfg.timeoutMs));
		const more = commits.length > limit;
		if (more) commits.length = limit;
		const { rows, lanes } = assignLanes(commits, { maxLanes: cfg.maxLanes });
		const status = parseStatus(await run(["status", "--porcelain=v1", "-b", "--untracked-files=normal"], r.dir, cfg.timeoutMs));
		return {
			repo: { name: r.name, toplevel: r.toplevel, inside: r.inside, rel: input.repo ?? "" },
			ref: ref ?? (cfg.all ? "__all__" : "HEAD"),
			status,
			branches: refs,
			commits: commits.map((commit, index) => ({ ...commit, row: rows[index] })),
			lanes,
			limit,
			more,
			prompts: { init: cfg.initPrompt, firstCommit: cfg.firstCommitPrompt },
			elapsedMs: Date.now() - started,
		};
	}

	async function commit(input) {
		const started = Date.now();
		if (typeof input.hash !== "string" || !HASH_RE.test(input.hash)) throw new GraphError("INVALID_REQUEST", "hash 无效");
		const cwd = resolveCwd(input.sessionId);
		if (typeof cwd !== "string" || cwd === "") throw new GraphError("NO_PROJECT", "当前会话没有项目目录", 409);
		const r = await repo(cwd, input.repo);
		let text;
		try {
			text = await run(["show", "-s", "--format=" + SHOW_FORMAT, input.hash], r.dir, cfg.timeoutMs);
		} catch (error) {
			if (error instanceof GraphError && error.code === "GIT_FAILED") throw new GraphError("NOT_FOUND", "找不到这个提交", 404);
			throw error;
		}
		const record = (text.split(RECORD).find((part) => part.replace(/^\n+/, "").replace(/\n+$/, "") !== "") ?? "").replace(/^\n+/, "").replace(/\n+$/, "");
		const f = record.split(FIELD);
		if (f.length < 9 || !/^[0-9a-f]{40}$/.test(f[0])) throw new GraphError("NOT_FOUND", "找不到这个提交", 404);
		// `show --first-parent` gives a merge its diff against the first parent
		// (plain diff-tree prints nothing for merges; `-m` would list every parent).
		const numstat = parseNumstat(await run(["show", "--format=", "--numstat", "-M", "--first-parent", f[0]], r.dir, cfg.timeoutMs));
		return {
			repo: { name: r.name, toplevel: r.toplevel },
			commit: {
				hash: f[0],
				short: f[0].slice(0, 7),
				parents: f[1] === "" ? [] : f[1].split(" "),
				author: f[2] ?? "",
				email: f[3] ?? "",
				time: Number(f[4]) || 0,
				commitTime: Number(f[5]) || 0,
				refs: (f[6] ?? "").split(",").map((s) => s.trim()).filter(Boolean),
				subject: f[7] ?? "",
				body: f.slice(8).join(FIELD).replace(/\n+$/, ""),
			},
			files: numstat.files,
			added: numstat.added,
			deleted: numstat.deleted,
			elapsedMs: Date.now() - started,
		};
	}

	async function handleAction(input) {
		switch (input.action) {
			case "inspect":
				return { build: BUILD, version: VERSION, config: cfg };
			case "graph":
				return graph(input);
			case "commit":
				return commit(input);
			default:
				throw new GraphError("INVALID_REQUEST", "未知的 action");
		}
	}
	return { handleAction };
}

/** Validate one request body; throws GraphError on anything unexpected. */
export function decodeInput(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw new GraphError("INVALID_REQUEST", "请求体必须是对象");
	if (typeof value.action !== "string" || !ACTIONS.has(value.action)) throw new GraphError("INVALID_REQUEST", "未知的 action");
	if (value.action === "inspect") return { action: "inspect" };
	if (typeof value.sessionId !== "string" || value.sessionId === "") throw new GraphError("INVALID_REQUEST", "sessionId 不能为空");
	const repo = typeof value.repo === "string" && value.repo !== "" ? value.repo : undefined;
	if (value.action === "commit") return { action: "commit", sessionId: value.sessionId, repo, hash: typeof value.hash === "string" ? value.hash : "" };
	return { action: "graph", sessionId: value.sessionId, repo, ref: typeof value.ref === "string" ? value.ref : undefined, limit: typeof value.limit === "number" ? value.limit : undefined };
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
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
				fail(new GraphError("INVALID_REQUEST", "请求体过大", 413));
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
				reject(new GraphError("INVALID_REQUEST", "请求体不是合法 JSON"));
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
			const known = error instanceof GraphError;
			sendJson(response, known ? error.status : 500, {
				ok: false,
				error: {
					code: known ? error.code : "INTERNAL",
					message: error instanceof Error ? error.message : String(error),
					...(known && error.details !== undefined ? { details: error.details } : {}),
				},
			});
		}
	};
}

export const inject = ["sessions"];

/**
 * Host plugin body: resolve Session directories through `ctx.sessions` and
 * register the route. Never throws (see dsh-file-tree for the rationale).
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
	const service = createGraphService(cfg, resolveCwd, createGitRunner());
	const handler = createHandler(service);

	const registerRoute = (scope) => {
		scope.effect(() => scope.webServer.register({ kind: "exact", path: ROUTE, handler }), "git-graph: HTTP route");
	};
	try {
		if (typeof ctx.inject === "function") {
			ctx.inject(["webServer"], (scope) => {
				try {
					registerRoute(scope);
				} catch (error) {
					console.warn("[git-graph] route registration failed:", error instanceof Error ? error.message : error);
				}
			});
		} else {
			const webServer = ctx.get?.("webServer");
			if (webServer?.register !== undefined) registerRoute({ effect: ctx.effect, webServer });
			else console.warn("[git-graph] webServer unavailable; the Client half cannot reach the Host");
		}
	} catch (error) {
		console.warn("[git-graph] apply failed; Host continues without the route:", error instanceof Error ? error.message : error);
	}
}

export const ROUTE_PATH = ROUTE;
