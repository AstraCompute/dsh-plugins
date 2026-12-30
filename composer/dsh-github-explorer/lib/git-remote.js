/**
 * dsh-github-explorer — repository and branch discovery for the push gate.
 *
 * `parseRemoteUrl` turns a git remote URL into `{ host, owner, repo }` and
 * never keeps credentials that ride in the URL. `createRemoteResolver` asks
 * git — through an injected `execFile` — which repository a directory
 * pushes to and which branch is checked out, caching per repository so a
 * compound command costs one lookup.
 */
import { execFile as nodeExecFile } from "node:child_process";

// An owner or repository name needs at least one letter or digit, so `..` and `.` never pass.
const OWNER = /^(?=.*[A-Za-z0-9])[A-Za-z0-9_.-]+$/;
const NAME = OWNER;

function splitRepoPath(pathname) {
	const segments = pathname.split("/").filter((segment) => segment !== "");
	if (segments.length < 2) return null;
	const repo = segments[segments.length - 1].replace(/\.git$/i, "");
	const owner = segments[segments.length - 2];
	if (!OWNER.test(owner) || !NAME.test(repo) || repo === "") return null;
	return { owner, repo };
}

function hostOf(authority) {
	const at = authority.lastIndexOf("@");
	const hostPort = at === -1 ? authority : authority.slice(at + 1);
	const colon = hostPort.lastIndexOf(":");
	return (colon === -1 ? hostPort : hostPort.slice(0, colon)).toLowerCase();
}

/**
 * A git remote URL → `{ host, owner, repo, fullName }`, or null for local
 * paths and anything that does not name an owner/repository. The returned
 * object carries no user, password, or token.
 */
export function parseRemoteUrl(url) {
	if (typeof url !== "string") return null;
	const text = url.trim();
	if (text === "") return null;
	const scheme = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(text);
	if (scheme) {
		if (!/^(https?|ssh|git)$/i.test(scheme[1])) return null;
		const rest = scheme[2];
		const slash = rest.indexOf("/");
		const authority = slash === -1 ? rest : rest.slice(0, slash);
		if (authority === "") return null;
		const pathname = slash === -1 ? "" : rest.slice(slash);
		const parts = splitRepoPath(pathname.replace(/\/+$/, ""));
		if (!parts) return null;
		return { host: hostOf(authority), ...parts, fullName: parts.owner + "/" + parts.repo };
	}
	// scp-like: [user@]host.xz:path/repo.git
	const scp = /^([^:/\\]+):(.+)$/.exec(text);
	if (scp && (scp[1].includes(".") || scp[1].includes("@"))) {
		const parts = splitRepoPath(scp[2].replace(/\/+$/, ""));
		if (!parts) return null;
		return { host: hostOf(scp[1]), ...parts, fullName: parts.owner + "/" + parts.repo };
	}
	// host/owner/repo without a scheme
	const bare = splitRepoPath(text);
	if (bare && text.includes(".") && !text.startsWith("/") && !text.startsWith("~") && !text.startsWith(".")) return { host: "github.com", ...bare, fullName: bare.owner + "/" + bare.repo };
	return null;
}

/** The hostname of an http(s) origin such as `apiBase` / `webBase`, lowercase, or null. */
export function hostnameOf(origin) {
	const match = /^https?:\/\/([^/:?#]+)/i.exec(String(origin ?? "").trim());
	return match ? match[1].toLowerCase() : null;
}

/** The hosts this deployment treats as GitHub: github.com plus the configured Enterprise bases. */
export function githubHosts(config) {
	const hosts = new Set(["github.com"]);
	for (const origin of [config?.webBase, config?.apiBase]) {
		const host = hostnameOf(origin);
		if (host !== null) hosts.add(host);
	}
	return hosts;
}

function runGit(execFile, cwd, args, { timeoutMs, maxBuffer, signal }) {
	return new Promise((resolve) => {
		if (signal?.aborted) {
			resolve(null);
			return;
		}
		let settled = false;
		const finish = (value) => {
			if (settled) return;
			settled = true;
			resolve(value);
		};
		const onAbort = () => finish(null);
		signal?.addEventListener("abort", onAbort, { once: true });
		execFile(
			"git",
			["-C", cwd, ...args],
			{ timeout: timeoutMs, maxBuffer, signal, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "echo" } },
			(error, stdout) => {
				signal?.removeEventListener("abort", onAbort);
				if (settled) return;
				finish(error ? null : String(stdout ?? "").trim());
			},
		);
	});
}

/**
 * @param options.execFile - `child_process.execFile` or a test double.
 * @param options.cacheTtlMs - how long one repository's answer stays fresh.
 * @param options.timeoutMs - per git call.
 * @param options.now - the clock, in milliseconds.
 */
export function createRemoteResolver({ execFile = nodeExecFile, cacheTtlMs = 30_000, timeoutMs = 4000, now = () => Date.now() } = {}) {
	const cache = new Map();
	const fresh = (entry) => entry !== undefined && now() - entry.at < cacheTtlMs;
	const remember = (key, value) => {
		if (cache.size > 200) cache.clear();
		cache.set(key, { at: now(), value });
		return value;
	};

	async function lookup(cwd, remote, signal) {
		const options = { timeoutMs, maxBuffer: 64 * 1024, signal };
		const root = await runGit(execFile, cwd, ["rev-parse", "--show-toplevel"], options);
		if (root === null) return { root: null, notRepo: true, repo: null, host: null, currentBranch: null, defaultBranch: null };
		let url = await runGit(execFile, root, ["remote", "get-url", "--push", remote], options);
		if (url === null) url = await runGit(execFile, root, ["config", "--get", "remote." + remote + ".url"], options);
		if (url === null && remote === "origin") {
			// A repository whose only remote is named differently still has one obvious target.
			const names = await runGit(execFile, root, ["remote"], options);
			const list = names === null ? [] : names.split(/\s+/).filter(Boolean);
			if (list.length === 1) {
				remote = list[0];
				url = await runGit(execFile, root, ["config", "--get", "remote." + remote + ".url"], options);
			}
		}
		const parsed = parseRemoteUrl(url);
		let currentBranch = await runGit(execFile, root, ["rev-parse", "--abbrev-ref", "HEAD"], options);
		if (currentBranch === "HEAD") currentBranch = null;
		const remoteHead = url === null ? null : await runGit(execFile, root, ["symbolic-ref", "--short", "refs/remotes/" + remote + "/HEAD"], options);
		const defaultBranch = remoteHead !== null && remoteHead !== undefined ? remoteHead.replace(/^refs\/remotes\/[^/]+\//, "").replace(/^origin\//, "") : null;
		return { root, remote, notRepo: false, repo: parsed?.fullName ?? null, host: parsed?.host ?? null, currentBranch: currentBranch ?? null, defaultBranch: defaultBranch && defaultBranch !== "" ? defaultBranch : null };
	}

	return {
		/** The repository facts for one directory and remote name; null-safe when git is absent or the directory is not a repository. */
		async context({ cwd, remote = "origin", signal } = {}) {
			if (typeof cwd !== "string" || cwd === "") return { root: null, notRepo: true, repo: null, host: null, currentBranch: null, defaultBranch: null };
			const key = cwd + "\u0000" + remote;
			const hit = cache.get(key);
			if (fresh(hit)) return hit.value;
			return remember(key, await lookup(cwd, remote, signal));
		},
		clear() {
			cache.clear();
		},
	};
}
