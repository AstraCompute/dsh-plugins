/**
 * Host-half tests: config, normalization, the GitHub client against a stub
 * fetch, the explorer's credential / cache behaviour, and the HTTP route's
 * wire format. No network: every GitHub answer is a canned Response.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import os from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
	GitHubError,
	createGitHub,
	maskToken,
	nextPageUrl,
	normalizeCollaborator,
	normalizePermissions,
	normalizeRepo,
	ownerCounts,
	parseRate,
	roleOf,
	summarize,
	visibilityOf,
} from "../lib/github.js";
import { BUILD, ROUTE, ExplorerError, apply, createExplorer, createHandler, decodeInput, normalizeConfig } from "../index.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const ORG_REPO = {
	id: 1,
	name: "platform",
	full_name: "acme/platform",
	private: true,
	visibility: "internal",
	description: "Core platform",
	html_url: "https://github.com/acme/platform",
	clone_url: "https://github.com/acme/platform.git",
	ssh_url: "git@github.com:acme/platform.git",
	archived: false,
	fork: false,
	is_template: true,
	forks_count: 7,
	stargazers_count: 42,
	watchers_count: 42,
	open_issues_count: 9,
	language: "TypeScript",
	license: { key: "mit", name: "MIT License" },
	topics: ["platform", "core"],
	default_branch: "main",
	size: 1024,
	created_at: "2024-01-01T00:00:00Z",
	updated_at: "2025-06-01T00:00:00Z",
	pushed_at: "2026-12-01T00:00:00Z",
	owner: { login: "acme", type: "Organization", avatar_url: "https://avatars.githubusercontent.com/u/1", html_url: "https://github.com/acme" },
	permissions: { admin: false, maintain: true, push: true, triage: true, pull: true },
};
const OWN_REPO = {
	id: 2,
	name: "dotfiles",
	full_name: "octocat/dotfiles",
	private: false,
	visibility: "public",
	html_url: "https://github.com/octocat/dotfiles",
	clone_url: "https://github.com/octocat/dotfiles.git",
	fork: true,
	forks_count: 0,
	stargazers_count: 3,
	open_issues_count: 0,
	pushed_at: "2026-12-10T00:00:00Z",
	owner: { login: "octocat", type: "User" },
	permissions: { admin: true, push: true, pull: true },
};

/** A Response-shaped stub: `ok`, `status`, `headers.get`, `json`, `text`. */
function jsonResponse(status, body, headers = {}) {
	const map = new Map(Object.entries(headers));
	return {
		status,
		ok: status >= 200 && status < 300,
		headers: { get: (name) => map.get(name.toLowerCase()) ?? null },
		json: async () => body,
		text: async () => JSON.stringify(body),
	};
}

/** A fetch double that answers by URL substring and records every call. */
function fakeFetch(routes) {
	const calls = [];
	const impl = async (url, init) => {
		calls.push({ url: String(url), init });
		for (const [fragment, answer] of routes) {
			if (String(url).includes(fragment)) return typeof answer === "function" ? answer(url, init) : answer;
		}
		throw new Error("unexpected fetch: " + url);
	};
	impl.calls = calls;
	return impl;
}

const me = jsonResponse(200, { login: "octocat", type: "User", avatar_url: "https://avatars.githubusercontent.com/u/2", html_url: "https://github.com/octocat", public_repos: 5, total_private_repos: 1 });

function memoryCredentials(initial = {}) {
	const store = new Map(Object.entries(initial));
	return {
		store,
		resolve: async (ref) => (store.has(ref) ? { value: store.get(ref), source: "store" } : undefined),
		set: async (ref, value) => void store.set(ref, value),
		unset: async (ref) => void store.delete(ref),
	};
}

function config(overrides = {}) {
	return normalizeConfig({ tokenRef: "GITHUB_TOKEN", ...overrides });
}

/* ------------------------------------------------------------------ */
/* config                                                              */
/* ------------------------------------------------------------------ */

test("normalizeConfig fills defaults, normalizes origins, and caps pages", () => {
	const cfg = normalizeConfig({});
	assert.equal(cfg.tokenRef, "GITHUB_TOKEN");
	assert.equal(cfg.apiBase, "https://api.github.com");
	assert.equal(cfg.webBase, "https://github.com");
	assert.equal(cfg.cacheTtlSeconds, 60);
	assert.equal(cfg.maxPages, 10);
	assert.equal(cfg.timeoutMs, 15000);
	const custom = normalizeConfig({ apiBase: "https://ghe.example.com/api/v3/", webBase: "https://ghe.example.com/", maxPages: 500, cacheTtlSeconds: 0 });
	assert.equal(custom.apiBase, "https://ghe.example.com/api/v3");
	assert.equal(custom.webBase, "https://ghe.example.com");
	assert.equal(custom.maxPages, 50);
	assert.equal(custom.cacheTtlSeconds, 60);
	assert.throws(() => normalizeConfig({ tokenRef: "not a ref" }), /tokenRef/);
});

test("decodeInput accepts known actions only and strips unknown fields", () => {
	assert.deepEqual(decodeInput({ action: "status", junk: 1 }), { action: "status", force: false });
	assert.deepEqual(decodeInput({ action: "overview", force: true }), { action: "overview", force: true });
	assert.deepEqual(decodeInput({ action: "repo", fullName: "a/b", force: "yes" }), { action: "repo", force: false, fullName: "a/b" });
	assert.throws(() => decodeInput({ action: "rm -rf" }), ExplorerError);
	assert.throws(() => decodeInput([]), ExplorerError);
	assert.throws(() => decodeInput(null), ExplorerError);
});

/* ------------------------------------------------------------------ */
/* normalization                                                       */
/* ------------------------------------------------------------------ */

test("visibilityOf lets an explicit internal beat private:true, and defaults to public", () => {
	assert.equal(visibilityOf({ private: true, visibility: "internal" }), "internal");
	assert.equal(visibilityOf({ private: true }), "private");
	assert.equal(visibilityOf({ visibility: "public", private: true }), "public");
	assert.equal(visibilityOf({}), "public");
});

test("roleOf reports the strongest capability and normalizePermissions keeps booleans only", () => {
	assert.equal(roleOf({ admin: true, push: true }), "admin");
	assert.equal(roleOf({ maintain: true, push: true }), "maintain");
	assert.equal(roleOf({ push: true }), "write");
	assert.equal(roleOf({ triage: true }), "triage");
	assert.equal(roleOf({ pull: true }), "read");
	assert.equal(roleOf(undefined), "none");
	assert.equal(roleOf({ admin: "yes" }), "none");
	assert.deepEqual(normalizePermissions({ admin: 1, push: true }), { admin: false, maintain: false, push: true, triage: false, pull: false });
});

test("normalizeRepo flattens one repository into the page's view model", () => {
	const repo = normalizeRepo(ORG_REPO);
	assert.equal(repo.fullName, "acme/platform");
	assert.equal(repo.visibility, "internal");
	assert.equal(repo.isTemplate, true);
	assert.equal(repo.stars, 42);
	assert.equal(repo.forkCount, 7);
	assert.equal(repo.openIssues, 9);
	assert.equal(repo.license.name, "MIT License");
	assert.deepEqual(repo.topics, ["platform", "core"]);
	assert.equal(repo.owner.type, "Organization");
	assert.equal(repo.role, "maintain");
	assert.deepEqual(repo.permissions, { admin: false, maintain: true, push: true, triage: true, pull: true });
	assert.equal(normalizeRepo({}).visibility, "public");
	assert.equal(normalizeRepo(null).fullName, "");
	assert.deepEqual(normalizeRepo({ topics: ["a", 1, "b"] }).topics, ["a", "b"]);
});

test("normalizeCollaborator marks teams and derives each role", () => {
	const team = normalizeCollaborator({ login: "core", type: "Team", permissions: { push: true, pull: true }, role_name: "write" });
	assert.equal(team.type, "Team");
	assert.equal(team.role, "write");
	const reader = normalizeCollaborator({ login: "guest", type: "User", permissions: { pull: true } });
	assert.equal(reader.type, "User");
	assert.equal(reader.role, "read");
	assert.equal(reader.roleName, null);
});

test("summarize and ownerCounts count what the stat tiles and owner filter show", () => {
	const repos = [normalizeRepo(ORG_REPO), normalizeRepo(OWN_REPO), normalizeRepo({ ...OWN_REPO, id: 3, full_name: "octocat/notes", name: "notes", fork: false, visibility: "private", archived: true }), normalizeRepo({ ...ORG_REPO, id: 4, full_name: "omega/tool", name: "tool", visibility: "public", owner: { login: "omega", type: "Organization" } })];
	const stats = summarize(repos, "octocat");
	assert.equal(stats.total, 4);
	assert.equal(stats.public, 2);
	assert.equal(stats.private, 1);
	assert.equal(stats.internal, 1);
	assert.equal(stats.forks, 1);
	assert.equal(stats.archived, 1);
	assert.equal(stats.stars, 42 + 3 + 3 + 42);
	assert.equal(stats.openIssues, 9 + 9);
	assert.equal(stats.personal, 2);
	assert.equal(stats.organizations, 2);
	const owners = ownerCounts(repos);
	assert.deepEqual(owners.map((o) => [o.login, o.type, o.count]), [["acme", "Organization", 1], ["octocat", "User", 2], ["omega", "Organization", 1]]);
});

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

test("nextPageUrl, parseRate and maskToken read GitHub's headers safely", () => {
	assert.equal(nextPageUrl('<https://api.github.com/user/repos?page=2>; rel="next", <https://api.github.com/user/repos?page=9>; rel="last"'), "https://api.github.com/user/repos?page=2");
	assert.equal(nextPageUrl('<https://api.github.com/user/repos?page=9>; rel="prev", <https://api.github.com/user/repos?page=1>; rel="first"'), null);
	assert.equal(nextPageUrl(undefined), null);
	const headers = { get: (name) => ({ "x-ratelimit-remaining": "59", "x-ratelimit-limit": "5000", "x-ratelimit-reset": "1700000000" })[name.toLowerCase()] ?? null };
	assert.deepEqual(parseRate(headers), { remaining: 59, limit: 5000, resetAt: new Date(1700000000 * 1000).toISOString() });
	assert.deepEqual(parseRate({ "x-ratelimit-remaining": "0" }), { remaining: 0, limit: null, resetAt: null });
	assert.equal(parseRate({}), null);
	assert.equal(maskToken("ghp_abcdefghijklmnop"), "••••mnop");
	assert.equal(maskToken("ab"), "••••");
});

/* ------------------------------------------------------------------ */
/* GitHub client                                                       */
/* ------------------------------------------------------------------ */

test("createGitHub sends the bearer token and API version and follows Link pages up to maxPages", async () => {
	const fetchImpl = fakeFetch([
		["page=2", jsonResponse(200, [{ id: 2, full_name: "o/two" }], { link: '<https://api.github.com/user/repos?page=3>; rel="next"' })],
		["page=3", jsonResponse(200, [{ id: 3, full_name: "o/three" }], { link: '<https://api.github.com/user/repos?page=4>; rel="next"' })],
		["/user/repos", jsonResponse(200, [{ id: 1, full_name: "o/one" }], { link: '<https://api.github.com/user/repos?page=2>; rel="next"' })],
	]);
	const api = createGitHub({ token: "ghp_x", apiBase: "https://api.github.com/", fetchImpl, timeoutMs: 1000 });
	const page = await api.getAll("/user/repos?per_page=100", 3);
	assert.deepEqual(page.items.map((r) => r.full_name), ["o/one", "o/two", "o/three"]);
	assert.equal(page.pages, 3);
	assert.equal(page.truncated, true);
	assert.equal(fetchImpl.calls[0].url, "https://api.github.com/user/repos?per_page=100");
	assert.equal(fetchImpl.calls[1].url, "https://api.github.com/user/repos?page=2");
	assert.equal(fetchImpl.calls[0].init.headers.authorization, "Bearer ghp_x");
	assert.equal(fetchImpl.calls[0].init.headers["x-github-api-version"], "2022-11-28");
	assert.equal(fetchImpl.calls[0].init.headers.accept, "application/vnd.github+json");
	await api.getAll("/user/repos", 3);
	assert.equal(fetchImpl.calls.length, 6);
	assert.equal(fetchImpl.calls.some((call) => call.url.includes("page=4")), false, "the page past maxPages is never requested");
});

test("createGitHub maps GitHub failures to stable codes and reports rate headers", async () => {
	const rates = [];
	const fetchImpl = fakeFetch([
		["/user", jsonResponse(401, { message: "Bad credentials" })],
		["/rate", jsonResponse(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0", "x-ratelimit-limit": "5000", "x-ratelimit-reset": "1700000000" })],
		["/forbidden", jsonResponse(403, { message: "Resource not accessible by integration" })],
		["/missing", jsonResponse(404, { message: "Not Found" })],
		["/boom", jsonResponse(500, { message: "Server error" })],
		["/down", () => { throw new TypeError("fetch failed"); }],
		["/slow", (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))))],
	]);
	const api = createGitHub({ token: "t", fetchImpl, timeoutMs: 20, onRate: (rate) => rates.push(rate) });
	await assert.rejects(api.getJson("/user"), (error) => error instanceof GitHubError && error.code === "AUTH_FAILED" && error.status === 401 && error.message === "Bad credentials");
	await assert.rejects(api.getJson("/rate"), (error) => error.code === "RATE_LIMITED" && error.status === 429 && error.extra.resetAt === new Date(1700000000 * 1000).toISOString());
	await assert.rejects(api.getJson("/forbidden"), (error) => error.code === "FORBIDDEN" && error.message === "Resource not accessible by integration");
	await assert.rejects(api.getJson("/missing"), (error) => error.code === "NOT_FOUND");
	await assert.rejects(api.getJson("/boom"), (error) => error.code === "HTTP_500" && error.status === 502);
	await assert.rejects(api.getJson("/down"), (error) => error.code === "NETWORK" && error.message === "fetch failed");
	await assert.rejects(api.getJson("/slow"), (error) => error.code === "NETWORK" && /timeout/.test(error.message));
	// Only answered requests carry rate headers: the two network failures never produce a response.
	assert.equal(rates.length, 5);
	assert.equal(rates[1].remaining, 0);
	assert.throws(() => createGitHub({ token: "t" }), TypeError);
	await assert.rejects(api.repo("../etc/passwd"), (error) => error.code === "INVALID_REPO");
	await assert.rejects(api.repo("a/b?x=1"), (error) => error.code === "INVALID_REPO");
});

/* ------------------------------------------------------------------ */
/* explorer                                                            */
/* ------------------------------------------------------------------ */

/** Substring routes are matched in order, so the specific paths come before `/user`. */
function overviewRoutes(extra = []) {
	return [
		...extra,
		["page=2", jsonResponse(200, [{ id: 9, full_name: "octocat/more" }])],
		["/user/repos", jsonResponse(200, [ORG_REPO, OWN_REPO])],
		["/user", me],
	];
}

test("status reports no token, then resolves from the credential store before the environment", async () => {
	const fetchImpl = fakeFetch([]);
	const creds = memoryCredentials();
	let clock = 1_000_000;
	const explorer = createExplorer({ config: config(), credentials: () => creds, fetchImpl, now: () => clock, env: {} });
	let status = await explorer.status();
	assert.equal(status.configured, false);
	assert.equal(status.token, null);

	clock += 5;
	creds.store.set("GITHUB_TOKEN", "ghp_from_store");
	status = await explorer.status();
	assert.equal(status.configured, true);
	assert.equal(status.token.source, "store");
	assert.equal(status.token.masked, "••••tore");

	creds.store.set("GITHUB_TOKEN", "");
	status = await explorer.status();
	assert.equal(status.configured, false, "an empty stored value is absent everywhere");

	const fromEnv = createExplorer({ config: config({ tokenRef: "MY_GH" }), credentials: () => undefined, fetchImpl, env: { MY_GH: "ghp_from_env" } });
	status = await fromEnv.status();
	assert.equal(status.configured, true);
	assert.equal(status.token.source, "env");
	assert.equal(status.token.ref, "MY_GH");
	assert.equal(fetchImpl.calls.length, 0, "status never calls GitHub");
});

test("setToken probes before storing and never keeps a bad token; unsetToken clears caches", async () => {
	const creds = memoryCredentials();
	let clock = 0;
	let fetchImpl = fakeFetch([["/user", jsonResponse(401, { message: "Bad credentials" })]]);
	const explorer = createExplorer({ config: config(), credentials: () => creds, fetchImpl, now: () => clock, env: {} });
	await assert.rejects(explorer.setToken("ghp_bad"), (error) => error.code === "AUTH_FAILED");
	assert.equal(creds.store.has("GITHUB_TOKEN"), false);
	await assert.rejects(explorer.setToken("has space"), (error) => error.code === "INVALID_TOKEN");

	fetchImpl = fakeFetch(overviewRoutes());
	const ok = createExplorer({ config: config(), credentials: () => creds, fetchImpl, now: () => clock, env: {} });
	const first = await ok.setToken("ghp_good");
	assert.equal(creds.store.get("GITHUB_TOKEN"), "ghp_good");
	assert.equal(first.status.configured, true);
	assert.equal(first.status.user.login, "octocat");
	await ok.overview(false);
	assert.equal(fetchImpl.calls.length, 3, "user (probe), then user and repos");
	// Saving again drops the cache even for the same value; the next read refetches.
	await ok.setToken("ghp_good");
	assert.deepEqual((await ok.overview(false)).repos.map((r) => r.fullName), ["acme/platform", "octocat/dotfiles"]);
	assert.equal(fetchImpl.calls.length, 6, "probe + full overview again");
	const unavailable = createExplorer({ config: config(), credentials: () => undefined, fetchImpl, now: () => clock, env: {} });
	await assert.rejects(unavailable.setToken("ghp_x"), (error) => error.code === "CREDENTIALS_UNAVAILABLE" && error.status === 503);
	await assert.rejects(unavailable.unsetToken(), (error) => error.code === "CREDENTIALS_UNAVAILABLE");
	const afterUnset = await ok.unsetToken();
	assert.equal(afterUnset.status.configured, false);
	assert.equal(creds.store.has("GITHUB_TOKEN"), false);
});

test("overview needs a token, caches for the TTL, and reports a truncated list as a warning", async () => {
	let clock = 0;
	const fetchImpl = fakeFetch([
		["page=2", jsonResponse(200, [{ id: 9, full_name: "octocat/more" }])],
		["/user/repos", jsonResponse(200, [ORG_REPO, OWN_REPO], { link: '<https://api.github.com/user/repos?page=2>; rel="next"' })],
		["/user", me],
	]);
	const explorer = createExplorer({ config: config({ cacheTtlSeconds: 60, maxPages: 2 }), credentials: () => memoryCredentials({ GITHUB_TOKEN: "ghp_env" }), fetchImpl, now: () => clock, env: {} });
	const first = await explorer.overview(false);
	assert.equal(first.user.login, "octocat");
	assert.equal(first.stats.total, 3);
	assert.equal(first.fetchedAt, new Date(0).toISOString());
	assert.deepEqual(first.warnings, []);
	assert.equal(first.truncated, null);
	assert.equal(fetchImpl.calls.length, 3, "user, repos page 1, repos page 2");
	assert.equal(fetchImpl.calls.some((call) => call.url.includes("/user/orgs")), false, "the organization list is never requested");

	clock += 59_000;
	await explorer.overview(false);
	assert.equal(fetchImpl.calls.length, 3, "a fresh overview is served from the cache");

	clock += 2_000;
	await explorer.overview(false);
	assert.equal(fetchImpl.calls.length, 6, "an expired overview is fetched again");

	await explorer.overview(true);
	assert.equal(fetchImpl.calls.length, 9, "force bypasses the cache");

	const none = createExplorer({ config: config(), credentials: () => memoryCredentials(), fetchImpl, now: () => clock, env: {} });
	await assert.rejects(none.overview(true), (error) => error.code === "NOT_CONFIGURED" && error.status === 400);

	const truncating = createExplorer({ config: config({ maxPages: 1 }), credentials: () => memoryCredentials({ GITHUB_TOKEN: "t" }), fetchImpl, now: () => clock, env: {} });
	const cut = await truncating.overview(true);
	assert.deepEqual(cut.warnings, ["truncated"]);
	assert.deepEqual(cut.truncated, { count: 2, pages: 1 });
});

test("repo validates the name, caches per repository, and asks for collaborators only with write access", async () => {
	let clock = 0;
	const fetchImpl = fakeFetch([
		["/repos/octocat/dotfiles/collaborators", jsonResponse(403, { message: "Must have push access" })],
		["/repos/octocat/dotfiles", jsonResponse(200, OWN_REPO)],
		["/repos/acme/platform/collaborators?page=2", jsonResponse(200, [{ login: "extra", type: "User", permissions: { pull: true } }])],
		["/repos/acme/platform/collaborators", jsonResponse(200, [{ login: "octocat", type: "User", permissions: { pull: true, push: true }, role_name: "write" }, { login: "core", type: "Team", permissions: { admin: true }, role_name: "admin" }], { link: '<https://api.github.com/repos/acme/platform/collaborators?page=2>; rel="next"' })],
		["/repos/guest/notes", jsonResponse(200, { ...OWN_REPO, id: 7, name: "notes", full_name: "guest/notes", owner: { login: "guest", type: "User" }, permissions: { pull: true } })],
		["/repos/acme/platform", jsonResponse(200, ORG_REPO)],
	]);
	const explorer = createExplorer({ config: config(), credentials: () => memoryCredentials({ GITHUB_TOKEN: "t" }), fetchImpl, now: () => clock, env: {} });
	await assert.rejects(explorer.repo("../../x", false), (error) => error.code === "INVALID_REPO");

	const mine = await explorer.repo("octocat/dotfiles", false);
	assert.equal(mine.repo.role, "admin");
	assert.equal(mine.collaborators, null);
	assert.deepEqual(mine.warnings, ["collaboratorsFailed"]);
	await explorer.repo("octocat/dotfiles", false);
	assert.equal(fetchImpl.calls.length, 2, "the second read is cached");

	clock += 61_000;
	await explorer.repo("octocat/dotfiles", false);
	assert.equal(fetchImpl.calls.length, 4, "the cached detail expires");

	// A read-only viewer never triggers the collaborators call GitHub would refuse.
	const readOnly = await explorer.repo("guest/notes", false);
	assert.equal(readOnly.collaborators, null);
	assert.deepEqual(readOnly.warnings, ["collaboratorsNeedsWrite"]);
	assert.equal(fetchImpl.calls.some((call) => call.url.includes("/repos/guest/notes/collaborators")), false);

	const org = await explorer.repo("acme/platform", false);
	assert.equal(org.repo.visibility, "internal");
	assert.equal(org.collaborators.length, 3, "Link pages are followed");
	assert.equal(org.collaborators[1].type, "Team");
	assert.equal(org.collaborators[1].role, "admin");
	assert.deepEqual(org.warnings, []);

	const onePage = createExplorer({ config: config({ maxPages: 1 }), credentials: () => memoryCredentials({ GITHUB_TOKEN: "t" }), fetchImpl, now: () => clock, env: {} });
	const cut = await onePage.repo("acme/platform", true);
	assert.deepEqual(cut.warnings, ["collaboratorsTruncated"]);
	assert.equal(explorer.inspect().cached.repos, 3);
	assert.equal(explorer.inspect().build, BUILD);
});

/* ------------------------------------------------------------------ */
/* route                                                               */
/* ------------------------------------------------------------------ */

function fakeRequest({ method = "POST", headers = {}, body = "{}" } = {}) {
	const request = new EventEmitter();
	request.method = method;
	request.headers = headers;
	queueMicrotask(() => {
		request.emit("data", body);
		request.emit("end");
	});
	return request;
}

function fakeResponse() {
	return {
		status: null,
		headers: null,
		body: "",
		writeHead(status, headers) {
			this.status = status;
			this.headers = headers;
		},
		end(chunk = "") {
			this.body += chunk;
		},
	};
}

function exchange(handler, options) {
	return new Promise((resolve, reject) => {
		const response = fakeResponse();
		const request = fakeRequest(options);
		handler(request, response).then(
			() => {
				let parsed = null;
				try {
					parsed = JSON.parse(response.body);
				} catch {
					parsed = null;
				}
				resolve({ status: response.status, headers: response.headers, body: parsed });
			},
			reject,
		);
	});
}

test("the route answers the documented wire format and fences method, type, origin, and body", async () => {
	let clock = 0;
	const fetchImpl = fakeFetch(overviewRoutes());
	const explorer = createExplorer({ config: config(), credentials: () => memoryCredentials({ GITHUB_TOKEN: "t" }), fetchImpl, now: () => clock, env: {} });
	const handler = createHandler(explorer);
	const json = { "content-type": "application/json", host: "127.0.0.1:52777" };

	assert.equal((await exchange(handler, { method: "GET", headers: json })).status, 405);
	assert.equal((await exchange(handler, { method: "POST", headers: { "content-type": "text/plain" } })).status, 415);
	assert.equal((await exchange(handler, { method: "POST", headers: { ...json, origin: "https://evil.example" } })).status, 403);
	const bad = await exchange(handler, { method: "POST", headers: json, body: "{nope" });
	assert.equal(bad.status, 400);
	assert.equal(bad.body.error.code, "INVALID_REQUEST");
	const unknown = await exchange(handler, { method: "POST", headers: json, body: JSON.stringify({ action: "nope" }) });
	assert.equal(unknown.status, 400);
	const sameOrigin = await exchange(handler, { method: "POST", headers: { ...json, origin: "http://127.0.0.1:52777" }, body: JSON.stringify({ action: "status" }) });
	assert.equal(sameOrigin.status, 200);
	assert.equal(sameOrigin.body.ok, true);
	assert.equal(sameOrigin.body.value.configured, true);

	const overview = await exchange(handler, { method: "POST", headers: json, body: JSON.stringify({ action: "overview" }) });
	assert.equal(overview.status, 200);
	assert.equal(overview.body.ok, true);
	assert.equal(overview.body.value.repos.length, 2);
	assert.equal(overview.headers["cache-control"], "no-store");

	const denied = createHandler(createExplorer({ config: config(), credentials: () => memoryCredentials(), fetchImpl, now: () => clock, env: {} }));
	const failure = await exchange(denied, { method: "POST", headers: json, body: JSON.stringify({ action: "overview" }) });
	assert.equal(failure.status, 400);
	assert.equal(failure.body.ok, false);
	assert.equal(failure.body.error.code, "NOT_CONFIGURED");
});

test("apply registers the exact route through webServer, by inject or by a direct read", async () => {
	const routes = [];
	const effects = [];
	const env = { DSH_HOME: path.join(os.tmpdir(), "dgh-unit-home") };
	const logger = { info() {}, warn() {}, error() {} };
	const direct = {
		logger,
		effect: (fn) => {
			effects.push(fn);
			return fn();
		},
		get: () => ({ register: (route) => void routes.push(route) }),
	};
	apply(direct, {}, { env });
	assert.equal(routes.length, 1);
	assert.equal(routes[0].kind, "exact");
	assert.equal(routes[0].path, ROUTE);
	assert.equal(effects.some((effect) => effect.label === undefined), true, "the policy flush disposer is registered as an effect");
	const injected = [];
	apply({ inject: (names, callback) => injected.push([names, callback]), get: () => undefined, effect: (fn) => fn, logger }, {}, { env });
	assert.deepEqual(
		injected.map(([names]) => names),
		[["tools"], ["skills"], ["webServer"]],
		"optional services are reached through inject in a fixed order",
	);
	const webServer = injected.find(([names]) => names[0] === "webServer");
	const scopeRoutes = [];
	webServer[1]({ effect: (fn) => fn(), webServer: { register: (route) => void scopeRoutes.push(route) } });
	assert.equal(scopeRoutes[0].path, ROUTE);
	assert.equal(here.length > 0, true);
});
