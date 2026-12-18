/**
 * dsh-github-explorer — GitHub API client and view-model normalization.
 *
 * Pure and fetch-injectable so the Host route and the unit tests share one
 * code path: `createGitHub` talks to the REST API, the `normalize*` and
 * `summarize` helpers turn GitHub's payloads into the plain JSON the page
 * renders, and nothing here reads config, credentials, or the clock.
 */
export const DEFAULT_API_BASE = "https://api.github.com";
export const DEFAULT_WEB_BASE = "https://github.com";
/** GitHub's documented API version header; a date string, not a SemVer. */
export const API_VERSION = "2022-11-28";
const USER_AGENT = "dsh-github-explorer";

/** A failure the page shows by stable `code`; `status` is the route's HTTP status. */
export class GitHubError extends Error {
	constructor(code, message, status = 502, extra = undefined) {
		super(message);
		this.name = "GitHubError";
		this.code = code;
		this.status = status;
		this.extra = extra;
	}
}

/* ------------------------------------------------------------------ */
/* validation                                                          */
/* ------------------------------------------------------------------ */

const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** Accept only `owner/repo` so a name never reaches the URL as a path. */
export function assertRepoName(fullName) {
	if (typeof fullName !== "string" || fullName.length > 200 || !REPO_NAME.test(fullName)) {
		throw new GitHubError("INVALID_REPO", "仓库标识必须是 owner/repo", 400);
	}
	return fullName;
}

/** Characters an HTTP header carries verbatim (same invariant as the credential transport). */
const LEGAL_TOKEN = /^[\x21-\x7E]+$/;

export function assertToken(value) {
	const token = typeof value === "string" ? value.trim() : "";
	if (!LEGAL_TOKEN.test(token)) throw new GitHubError("INVALID_TOKEN", "令牌格式不正确：只能包含可见 ASCII 字符", 400);
	return token;
}

/** Keep the tail for recognition, never the body: `••••abcd`. */
export function maskToken(value) {
	const token = typeof value === "string" ? value : "";
	return "••••" + (token.length > 4 ? token.slice(-4) : "");
}

/* ------------------------------------------------------------------ */
/* permissions                                                         */
/* ------------------------------------------------------------------ */

const ROLE_KEYS = ["admin", "maintain", "push", "triage", "pull"];
const ROLE_LABEL = { admin: "admin", maintain: "maintain", push: "write", triage: "triage", pull: "read" };

/** GitHub's five capabilities, as booleans only. */
export function normalizePermissions(permissions) {
	const p = permissions && typeof permissions === "object" ? permissions : {};
	return { admin: p.admin === true, maintain: p.maintain === true, push: p.push === true, triage: p.triage === true, pull: p.pull === true };
}

/** The strongest capability as a role label; `none` when GitHub granted nothing. */
export function roleOf(permissions) {
	const p = normalizePermissions(permissions);
	for (const key of ROLE_KEYS) if (p[key]) return ROLE_LABEL[key];
	return "none";
}

/* ------------------------------------------------------------------ */
/* normalization                                                       */
/* ------------------------------------------------------------------ */

const str = (value) => (typeof value === "string" ? value : null);
const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const bool = (value) => value === true;

export function normalizeOwner(owner) {
	const o = owner && typeof owner === "object" ? owner : {};
	return {
		login: str(o.login) ?? "",
		type: o.type === "Organization" ? "Organization" : "User",
		avatarUrl: str(o.avatar_url),
		htmlUrl: str(o.html_url),
	};
}

/** GitHub reports `internal` repositories with `private: true` as well, so the explicit visibility wins. */
export function visibilityOf(raw) {
	if (raw.visibility === "internal") return "internal";
	if (raw.visibility === "public" || raw.visibility === "private") return raw.visibility;
	return raw.private === true ? "private" : "public";
}

export function normalizeRepo(raw) {
	const r = raw && typeof raw === "object" ? raw : {};
	return {
		id: num(r.id),
		name: str(r.name) ?? "",
		fullName: str(r.full_name) ?? "",
		description: str(r.description),
		htmlUrl: str(r.html_url),
		cloneUrl: str(r.clone_url),
		sshUrl: str(r.ssh_url),
		visibility: visibilityOf(r),
		archived: bool(r.archived),
		fork: bool(r.fork),
		isTemplate: bool(r.is_template),
		forkCount: num(r.forks_count),
		stars: num(r.stargazers_count),
		watchers: num(r.watchers_count),
		openIssues: num(r.open_issues_count),
		language: str(r.language),
		license: r.license && typeof r.license === "object" ? { key: str(r.license.key) ?? "", name: str(r.license.name) ?? "" } : null,
		topics: Array.isArray(r.topics) ? r.topics.filter((topic) => typeof topic === "string").slice(0, 50) : [],
		defaultBranch: str(r.default_branch),
		sizeKb: num(r.size),
		createdAt: str(r.created_at),
		updatedAt: str(r.updated_at),
		pushedAt: str(r.pushed_at),
		owner: normalizeOwner(r.owner),
		permissions: normalizePermissions(r.permissions),
		role: roleOf(r.permissions),
	};
}

export function normalizeUser(raw) {
	const u = raw && typeof raw === "object" ? raw : {};
	return {
		login: str(u.login) ?? "",
		name: str(u.name),
		avatarUrl: str(u.avatar_url),
		htmlUrl: str(u.html_url),
		type: u.type === "Organization" ? "Organization" : "User",
		publicRepos: num(u.public_repos),
		totalPrivateRepos: num(u.total_private_repos),
	};
}

export function normalizeOrg(raw) {
	const o = raw && typeof raw === "object" ? raw : {};
	return {
		login: str(o.login) ?? "",
		avatarUrl: str(o.avatar_url),
		description: str(o.description),
		htmlUrl: str(o.html_url),
	};
}

/** A collaborator row: a user, or a team for organization-owned repositories. */
export function normalizeCollaborator(raw) {
	const c = raw && typeof raw === "object" ? raw : {};
	return {
		login: str(c.login) ?? "",
		type: c.type === "Team" ? "Team" : "User",
		avatarUrl: str(c.avatar_url),
		htmlUrl: str(c.html_url),
		roleName: str(c.role_name),
		permissions: normalizePermissions(c.permissions),
		role: roleOf(c.permissions),
	};
}

/** Counts the stat tiles show; `user.login` separates personal from organization ownership. */
export function summarize(repos, userLogin) {
	const out = { total: 0, public: 0, private: 0, internal: 0, forks: 0, archived: 0, stars: 0, forksSum: 0, openIssues: 0, personal: 0, organizations: 0 };
	const orgs = new Set();
	for (const repo of repos) {
		out.total += 1;
		out[repo.visibility] += 1;
		if (repo.fork) out.forks += 1;
		if (repo.archived) out.archived += 1;
		out.stars += repo.stars;
		out.forksSum += repo.forkCount;
		out.openIssues += repo.openIssues;
		if (repo.owner.type === "Organization") orgs.add(repo.owner.login);
		else if (repo.owner.login === userLogin) out.personal += 1;
	}
	out.organizations = orgs.size;
	return out;
}

/** Repository counts per owner for the owner filter, in first-seen order. */
export function ownerCounts(repos) {
	const map = new Map();
	for (const repo of repos) {
		if (!repo.owner.login) continue;
		const entry = map.get(repo.owner.login);
		if (entry) entry.count += 1;
		else map.set(repo.owner.login, { login: repo.owner.login, type: repo.owner.type, avatarUrl: repo.owner.avatarUrl, count: 1 });
	}
	return [...map.values()];
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

/** The `rel="next"` URL of a GitHub Link header, or null on the last page. */
export function nextPageUrl(link) {
	if (typeof link !== "string") return null;
	for (const part of link.split(",")) {
		const match = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(part);
		if (match) return match[1];
	}
	return null;
}

/** `x-ratelimit-*` headers, from a Headers instance or a plain record; a missing header is null, never 0. */
export function parseRate(headers) {
	const read = (name) => (typeof headers?.get === "function" ? headers.get(name) : headers?.[name]);
	const number = (name) => {
		const raw = read(name);
		if (raw === null || raw === undefined || raw === "") return null;
		const value = Number(raw);
		return Number.isFinite(value) ? value : null;
	};
	const remaining = number("x-ratelimit-remaining");
	if (remaining === null) return null;
	const reset = number("x-ratelimit-reset");
	return {
		remaining,
		limit: number("x-ratelimit-limit"),
		resetAt: reset === null ? null : new Date(reset * 1000).toISOString(),
	};
}

/** The one-line message GitHub sends with a failure body, when it sends one. */
function githubMessage(body) {
	if (body && typeof body === "object" && typeof body.message === "string") return body.message;
	return null;
}

/**
 * A GitHub REST client bound to one token.
 * @param options.token - the bearer token.
 * @param options.apiBase - API origin without a trailing slash.
 * @param options.fetchImpl - `fetch` or a test double.
 * @param options.timeoutMs - per-request abort timeout.
 * @param options.onRate - receives every rate-limit header set for the page footer.
 */
export function createGitHub({ token, apiBase = DEFAULT_API_BASE, fetchImpl, timeoutMs = 15000, onRate = null }) {
	if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl is required");
	const base = String(apiBase).replace(/\/+$/, "");
	const origin = base.startsWith("http") ? base : "https://" + base;

	async function request(url) {
		const target = /^https?:\/\//i.test(url) ? url : origin + url;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		let response;
		try {
			response = await fetchImpl(target, {
				headers: {
					authorization: "Bearer " + token,
					accept: "application/vnd.github+json",
					"user-agent": USER_AGENT,
					"x-github-api-version": API_VERSION,
				},
				signal: controller.signal,
			});
		} catch (error) {
			const reason = error?.name === "AbortError" ? "timeout after " + timeoutMs + "ms" : String(error?.message ?? error);
			throw new GitHubError("NETWORK", reason, 502);
		} finally {
			clearTimeout(timer);
		}
		onRate?.(parseRate(response.headers));
		if (response.status === 401) {
			throw new GitHubError("AUTH_FAILED", githubMessage(await response.json().catch(() => null)) ?? "Bad credentials", 401);
		}
		if (response.status === 403) {
			const rate = parseRate(response.headers);
			const body = await response.json().catch(() => null);
			if (rate && rate.remaining === 0) throw new GitHubError("RATE_LIMITED", "API rate limit exceeded", 429, { resetAt: rate.resetAt });
			throw new GitHubError("FORBIDDEN", githubMessage(body) ?? "Forbidden", 403);
		}
		if (response.status === 404) {
			throw new GitHubError("NOT_FOUND", "Not Found", 404);
		}
		if (!response.ok) {
			const body = await response.json().catch(() => null);
			throw new GitHubError("HTTP_" + response.status, githubMessage(body) ?? "HTTP " + response.status, 502);
		}
		return response;
	}

	async function getJson(path) {
		return (await request(path)).json();
	}

	/** Walks Link pages up to `maxPages`; `truncated` is true when a next page remained. */
	async function getAll(path, maxPages = 10) {
		const items = [];
		let url = path;
		let pages = 0;
		let truncated = false;
		while (url && pages < maxPages) {
			const response = await request(url);
			const body = await response.json();
			if (Array.isArray(body)) items.push(...body);
			pages += 1;
			const next = nextPageUrl(response.headers?.get?.("link") ?? response.headers?.link);
			if (next && pages >= maxPages) {
				truncated = true;
				break;
			}
			url = next;
		}
		return { items, pages, truncated };
	}

	const repoPath = (fullName) => "/repos/" + assertRepoName(fullName);

	return {
		request,
		getJson,
		getAll,
		user: () => getJson("/user"),
		orgs: () => getJson("/user/orgs?per_page=100"),
		repos: (maxPages) => getAll("/user/repos?per_page=100&sort=full_name&affiliation=owner,collaborator,organization_member", maxPages),
		// async so an invalid name rejects instead of throwing synchronally.
		repo: async (fullName) => getJson(repoPath(fullName)),
		/** Collaborators need the viewer's write access; organization repositories also answer teams. */
		collaborators: async (fullName, maxPages = 5) => getAll(repoPath(fullName) + "/collaborators?per_page=100", maxPages),
	};
}
