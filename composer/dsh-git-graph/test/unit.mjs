/**
 * Host-half tests: the pure parsers and lane assigner, the git runner's error
 * classification, repository discovery, the action layer (graph / commit /
 * NOT_A_REPO with discovered repositories), the HTTP envelope, the "never
 * break the Host" guarantee of apply(), and one real-git integration pass
 * over a throwaway repository with a branch and a merge.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";

import { BUILD, ROUTE, VERSION, GraphError, apply, createGitRunner, createGraphService, createHandler, decodeInput, describeGitFailure, discoverRepos, normalizeConfig, resolveRepoDir, sameOrigin } from "../index.js";
import { FIELD, RECORD, assignLanes, parseLog, parseNumstat, parseRefs, parseStatus } from "../lib/graph.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const hasGit = (() => {
	try {
		return spawnSync("git", ["--version"], { stdio: "ignore" }).status === 0;
	} catch {
		return false;
	}
})();
/** A virtual (never-touched) absolute root, so the scripted-filesystem cases work on POSIX and Windows alike. */
const FAKE_ROOT = path.join(path.parse(process.cwd()).root, "dsh-git-graph-fake");

const c = (hash, parents, extra = {}) => ({ hash, parents, author: "A", email: "a@x", time: 1, commitTime: 1, subject: hash, refs: [], ...extra });

/* ------------------------------ parsers ------------------------------ */

test("parseLog splits records, keeps a subject that contains a field separator, skips junk", () => {
	const text = [
		["a".repeat(40), "", "Ada", "ada@x", "1700000000", "1700000001", "root", ""],
		["b".repeat(40), "a".repeat(40), "Bob", "bob@x", "1700000002", "1700000003", "weird" + FIELD + "subject", "HEAD -> main, origin/main, tag: v1"],
		["c".repeat(40), "b".repeat(40) + " " + "d".repeat(40), "Bob", "bob@x", "1700000004", "1700000005", "merge", ""],
		["nothash", "", "x", "x", "1", "1", "junk", ""],
	].map((f) => f.join(FIELD)).join(RECORD + "\n") + RECORD + "\n";
	const commits = parseLog(text);
	assert.equal(commits.length, 3);
	assert.equal(commits[0].parents.length, 0);
	assert.equal(commits[1].subject, "weird" + FIELD + "subject");
	assert.deepEqual(commits[1].refs, ["HEAD -> main", "origin/main", "tag: v1"]);
	assert.deepEqual(commits[2].parents, ["b".repeat(40), "d".repeat(40)]);
	assert.equal(commits[1].time, 1700000002);
	assert.deepEqual(parseLog(""), []);
	assert.deepEqual(parseLog(null), []);
});

test("parseNumstat and parseStatus", () => {
	const stat = parseNumstat("12\t3\tsrc/a.js\n-\t-\timg/logo.png\n0\t0\tempty.txt\n2\t1\told => new.txt\n");
	assert.deepEqual(stat.files.map((f) => [f.path, f.added, f.deleted, f.binary]), [["src/a.js", 12, 3, false], ["img/logo.png", null, null, true], ["empty.txt", 0, 0, false], ["old => new.txt", 2, 1, false]]);
	assert.equal(stat.added, 14);
	assert.equal(stat.deleted, 4);
	const st = parseStatus("## main...origin/main [ahead 2, behind 1]\n M src/a.js\nA  new.js\n D gone.js\nR  old -> new\n?? untracked\nUU conflict\n## ignored second header\n");
	assert.equal(st.branch, "main");
	assert.equal(st.upstream, "origin/main");
	assert.equal(st.ahead, 2);
	assert.equal(st.behind, 1);
	assert.equal(st.modified, 1);
	assert.equal(st.added, 1);
	assert.equal(st.deleted, 1);
	assert.equal(st.renamed, 1);
	assert.equal(st.untracked, 1);
	assert.equal(st.conflicted, 1);
	assert.equal(st.total, 6);
	const detached = parseStatus("## HEAD (no branch)\n");
	assert.equal(detached.detached, true);
	assert.equal(detached.branch, "HEAD");
	assert.deepEqual(parseStatus("").total, 0);
	const refs = parseRefs(["refs/heads/main" + FIELD + "abc1234" + FIELD + "*" + FIELD + "origin/main" + FIELD + "[ahead 1]", "refs/heads/dev" + FIELD + "def5678" + FIELD + " " + FIELD + FIELD, "refs/remotes/origin/HEAD" + FIELD + "abc1234" + FIELD + " " + FIELD + FIELD, "origin/feature" + FIELD + "ffff123" + FIELD + " " + FIELD + FIELD].join("\n"));
	assert.deepEqual(refs, [{ name: "main", short: "abc1234", head: true, upstream: "origin/main", track: "[ahead 1]" }, { name: "dev", short: "def5678", head: false, upstream: null, track: null }, { name: "origin/feature", short: "ffff123", head: false, upstream: null, track: null }], "symbolic origin/HEAD is dropped; names are shortened from full refnames");
});

test("assignLanes: linear history stays on lane 0; a branch and merge fan out and fold back", () => {
	const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40);
	const linear = assignLanes([c(C, [B]), c(B, [A]), c(A, [])]);
	assert.deepEqual(linear.rows.map((r) => r.lane), [0, 0, 0]);
	assert.deepEqual(linear.rows.map((r) => r.outEdges), [[{ from: 0, to: 0 }], [{ from: 0, to: 0 }], []]);
	assert.equal(linear.lanes, 1);

	const M = "1".repeat(40), B2 = "2".repeat(40), A2 = "3".repeat(40), B1 = "4".repeat(40), A1 = "5".repeat(40), Base = "6".repeat(40);
	const { rows, lanes } = assignLanes([c(M, [B2, A2]), c(B2, [B1]), c(A2, [A1]), c(B1, [Base]), c(A1, [Base]), c(Base, [])]);
	assert.equal(lanes, 2);
	assert.deepEqual(rows[0], { lane: 0, pass: [], inEdges: [], outEdges: [{ from: 0, to: 0 }, { from: 0, to: 1 }] }, "merge: first parent straight, second parent fans out");
	assert.deepEqual(rows[1].pass, [0, 1]);
	assert.deepEqual(rows[1].outEdges, [{ from: 0, to: 0 }]);
	assert.deepEqual(rows[2].lane, 1);
	assert.deepEqual(rows[2].outEdges, [{ from: 1, to: 1 }]);
	assert.deepEqual(rows[4].outEdges, [{ from: 1, to: 0 }], "A1's parent Base is already awaited on lane 0, so the edge joins it");
	assert.deepEqual(rows[5], { lane: 0, pass: [0], inEdges: [], outEdges: [] }, "Base is awaited on lane 0 only: A1 already joined that lane above");
	assert.deepEqual(assignLanes([]).rows, []);
});

test("assignLanes: lanes never exceed maxLanes; free slots are reused", () => {
	// Eight concurrent branches from one root, capped at 3 lanes.
	const root = "f".repeat(40);
	const tips = Array.from({ length: 8 }, (_, i) => String(i).repeat(40).slice(0, 40).padEnd(40, "0"));
	const merge = c("e".repeat(40), tips);
	const commits = [merge, ...tips.map((t, i) => c(t, i % 2 === 0 ? [root] : []))];
	const { rows, lanes } = assignLanes(commits, { maxLanes: 3 });
	assert.ok(lanes <= 3, "lanes=" + lanes);
	for (const row of rows) for (const edge of row.outEdges) assert.ok(edge.to < 3 && edge.from < 3);
	// After a lane folds, the next commit reuses the freed slot instead of growing.
	const freed = assignLanes([c("1".repeat(40), ["2".repeat(40), "3".repeat(40)]), c("2".repeat(40), []), c("3".repeat(40), []), c("9".repeat(40), [])]);
	assert.deepEqual(freed.rows[3].lane, 0, "lane 0 is free again after both branches ended");
	assert.ok(freed.lanes <= 2);
});

/* ------------------------------ runner ------------------------------ */

test("createGitRunner classifies failures: ENOENT, timeout, not a repo, dubious ownership, generic", async () => {
	const mk = (impl) => createGitRunner(impl);
	const ok = mk((file, args, opts, cb) => { assert.equal(file, "git"); assert.equal(opts.cwd, "/x"); assert.equal(opts.env.GIT_TERMINAL_PROMPT, "0"); cb(null, "out\n", ""); });
	assert.equal(await ok(["status"], "/x", 1000), "out\n");
	const missing = mk((file, args, opts, cb) => cb(Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" })));
	await assert.rejects(missing(["status"], "/x", 1000), (e) => e instanceof GraphError && e.code === "GIT_MISSING");
	const slow = mk((file, args, opts, cb) => cb(Object.assign(new Error("Command failed: git log"), { killed: true, signal: "SIGTERM" })));
	await assert.rejects(slow(["log"], "/x", 10), (e) => e.code === "GIT_TIMEOUT" && e.status === 504);
	const noRepo = mk((file, args, opts, cb) => cb(Object.assign(new Error("x"), { code: 128 }), undefined, "fatal: not a git repository (or any of the parent directories): .git\n"));
	await assert.rejects(noRepo(["status"], "/x", 10), (e) => e.code === "NOT_A_REPO" && e.status === 409);
	const dubious = mk((file, args, opts, cb) => cb(Object.assign(new Error("x"), { code: 128 }), undefined, "fatal: detected dubious ownership in repository\n"));
	await assert.rejects(dubious(["status"], "/x", 10), (e) => e.code === "GIT_DUBIOUS");
	const generic = mk((file, args, opts, cb) => cb(Object.assign(new Error("x"), { code: 128 }), undefined, "\nwarning: x\nfatal: bad revision 'zzz'\n"));
	const failure = await generic(["log"], "/x", 10).catch((e) => e);
	assert.equal(failure.code, "GIT_FAILED");
	assert.equal(failure.message, "warning: x", "the first stderr line becomes the message");
	assert.equal(describeGitFailure(new Error("plain")).code, "GIT_FAILED");
});

/* ---------------------------- discovery ---------------------------- */

/** A filesystem face that says every directory exists (scripted services never touch the disk). */
const acceptIo = Object.freeze({ stat: async () => ({ isDirectory: () => true }) });
function fakeDir(tree) {
	return {
		stat: async (dir) => (tree[dir] === undefined ? Promise.reject(new Error("ENOENT")) : { isDirectory: () => true }),
		readdir: async (dir) => {
			const node = tree[dir];
			if (node === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			return Object.entries(node).map(([name, type]) => ({ name, isDirectory: () => type === "dir", isFile: () => type === "file" }));
		},
	};
}

test("discoverRepos finds nested repositories breadth-first and skips dependency folders", async () => {
	const p = path.join(FAKE_ROOT, "p");
	const tree = {
		[p]: { "dsh-plugins": "dir", "docs": "dir", "node_modules": "dir", ".hidden": "dir", "README.md": "file" },
		[path.join(p, "dsh-plugins")]: { ".git": "dir", "composer": "dir" },
		[path.join(p, "docs")]: { "site": "dir" },
		[path.join(p, "docs", "site")]: { ".git": "file" },
		[path.join(p, "node_modules")]: { "dep": "dir" },
		[path.join(p, "node_modules", "dep")]: { ".git": "dir" },
		[path.join(p, ".hidden")]: { ".git": "dir" },
	};
	const found = await discoverRepos(p, fakeDir(tree));
	assert.deepEqual(found, [{ rel: "dsh-plugins", name: "dsh-plugins" }, { rel: "docs/site", name: "site" }]);
});

test("resolveRepoDir refuses absolute paths and escapes, accepts nested relative paths", () => {
	const cwd = path.join(FAKE_ROOT, "session");
	assert.equal(resolveRepoDir(cwd, ""), cwd);
	assert.equal(resolveRepoDir(cwd, undefined), cwd);
	assert.equal(resolveRepoDir(cwd, "dsh-plugins"), path.join(cwd, "dsh-plugins"));
	// A Session cwd may arrive with forward slashes; it must be normalised before containment.
	assert.equal(resolveRepoDir(cwd.split(path.sep).join("/"), "dsh-plugins"), path.join(cwd, "dsh-plugins"));
	if (process.platform === "win32") assert.doesNotThrow(() => resolveRepoDir(cwd.toUpperCase(), "dsh-plugins"));
	assert.throws(() => resolveRepoDir(cwd, "../elsewhere"), (e) => e.code === "INVALID_REPO");
	assert.throws(() => resolveRepoDir(cwd, "a/../../b"), (e) => e.code === "INVALID_REPO");
	assert.throws(() => resolveRepoDir(cwd, "/etc"), (e) => e.code === "INVALID_REPO");
});

/* ---------------------------- action layer ---------------------------- */

test("decodeInput validates the request shape", () => {
	assert.deepEqual(decodeInput({ action: "inspect" }), { action: "inspect" });
	assert.deepEqual(decodeInput({ action: "graph", sessionId: "s", repo: "", ref: "__all__", limit: 100 }), { action: "graph", sessionId: "s", repo: undefined, ref: "__all__", limit: 100 });
	assert.deepEqual(decodeInput({ action: "commit", sessionId: "s", hash: "abc1234" }), { action: "commit", sessionId: "s", repo: undefined, hash: "abc1234" });
	assert.throws(() => decodeInput(null), GraphError);
	assert.throws(() => decodeInput([]), GraphError);
	assert.throws(() => decodeInput({ action: "push" }), GraphError);
	assert.throws(() => decodeInput({ action: "graph" }), GraphError);
	assert.throws(() => decodeInput({ action: "graph", sessionId: "" }), GraphError);
	assert.equal(normalizeConfig({ limit: 5, maxLanes: 0, timeoutMs: 99999999 }).limit, 10);
	assert.equal(normalizeConfig(null).all, true);
	assert.equal(normalizeConfig({ all: false }).all, false);
	assert.equal(normalizeConfig(null).initPrompt, null);
	assert.equal(normalizeConfig({ initPrompt: "  do it  ", firstCommitPrompt: "x".repeat(5000) }).initPrompt, "do it");
	assert.equal(normalizeConfig({ firstCommitPrompt: "x".repeat(5000) }).firstCommitPrompt.length, 2000, "prompt overrides are capped");
	assert.equal(normalizeConfig({ initPrompt: 42 }).initPrompt, null);
});

function scriptedGit(scripts) {
	const calls = [];
	const run = async (args, cwd) => {
		calls.push({ args, cwd });
		const key = args[0];
		const script = scripts[key];
		if (script === undefined) throw new GraphError("GIT_FAILED", "unscripted: " + args.join(" "), 500);
		return typeof script === "function" ? script(args, cwd) : script;
	};
	return { run, calls };
}

test("graph action: --all by default, ref validation, more detection, status and branches", async () => {
	const F = FIELD, R = RECORD;
	const commitLine = (h, parents, subject, refs = "") => [h, parents, "Ada", "ada@x", "1700000000", "1700000000", subject, refs].join(F) + R;
	const logAll = commitLine("a".repeat(40), "b".repeat(40), "tip", "HEAD -> main, origin/main") + "\n" + commitLine("b".repeat(40), "", "root") + "\n";
	const repoRoot = path.join(FAKE_ROOT, "repo");
	const { run, calls } = scriptedGit({
		"rev-parse": () => repoRoot + "\n",
		"for-each-ref": () => ["refs/heads/main" + F + "aaaaaaa" + F + "*" + F + "origin/main" + F + "[ahead 1]", "refs/remotes/origin/main" + F + "aaaaaaa" + F + " " + F + F, "refs/remotes/origin/HEAD" + F + "aaaaaaa" + F + " " + F + F, "refs/heads/dev" + F + "bbbbbbb" + F + " " + F + F].join("\n") + "\n",
		log: (args) => { if (args.at(-1) !== "--all") return logAll; assert.ok(args.includes("--all"), "the default page asks for --all"); return logAll; },
		status: () => "## main...origin/main [ahead 1]\n M x.js\n?? y\n",
	});
	const service = createGraphService(normalizeConfig({ limit: 10 }), (id) => (id === "none" ? null : path.join(repoRoot, "sub")), run, acceptIo);
	const page = await service.handleAction({ action: "graph", sessionId: "s" });
	assert.equal(page.repo.name, "repo");
	assert.equal(page.repo.inside, "sub");
	assert.equal(page.ref, "__all__");
	assert.equal(page.commits.length, 2);
	assert.equal(page.more, false);
	assert.equal(page.status.modified, 1);
	assert.equal(page.status.untracked, 1);
	assert.deepEqual(page.branches.map((b) => b.name), ["main", "origin/main", "dev"]);
	assert.equal(page.commits[0].row.lane, 0);
	assert.equal(calls.find((x) => x.args[0] === "log").args.includes("--max-count=11"), true, "one extra commit detects `more`");
	// A known branch narrows the log to that ref; an unknown one is refused before git runs.
	const before = calls.length;
	await assert.rejects(service.handleAction({ action: "graph", sessionId: "s", ref: "nope" }), (e) => e.code === "INVALID_REF");
	assert.equal(calls.length, before + 2, "INVALID_REF costs only the rev-parse + for-each-ref every graph call makes; the log never runs");
	await service.handleAction({ action: "graph", sessionId: "s", ref: "dev" });
	const devCall = calls.at(-2);
	assert.equal(devCall.args[0], "log");
	assert.equal(devCall.args.includes("--all"), false);
	assert.equal(devCall.args.at(-1), "dev");
	// `more` is true when git returned the extra commit.
	const many = scriptedGit({
		"rev-parse": () => repoRoot + "\n", "for-each-ref": () => "", status: () => "",
		log: () => Array.from({ length: 11 }, (_, i) => commitLine(String(i % 10).repeat(40), "", "c" + i)).join(""),
	});
	const svc2 = createGraphService(normalizeConfig({ limit: 10, all: true }), () => repoRoot, many.run, acceptIo);
	const page2 = await svc2.handleAction({ action: "graph", sessionId: "s", limit: 10 });
	assert.equal(page2.more, true);
	assert.equal(page2.commits.length, 10);
	// NO_PROJECT and NOT_A_REPO with discovered repositories attached.
	await assert.rejects(service.handleAction({ action: "graph", sessionId: "none" }), (e) => e.code === "NO_PROJECT");
	const noRepo = scriptedGit({ "rev-parse": () => { throw new GraphError("NOT_A_REPO", "x", 409); } });
	const noRepoCwd = path.join(FAKE_ROOT, "p-no-repo");
	const svc3 = createGraphService(normalizeConfig(null), () => noRepoCwd, noRepo.run, fakeDir({ [noRepoCwd]: { "a": "dir" }, [path.join(noRepoCwd, "a")]: { ".git": "dir" } }));
	const failure = await svc3.handleAction({ action: "graph", sessionId: "s" }).catch((e) => e);
	assert.equal(failure.code, "NOT_A_REPO");
	assert.deepEqual(failure.details, { repos: [{ rel: "a", name: "a" }], prompts: { init: null, firstCommit: null } });
	await assert.rejects(svc3.handleAction({ action: "graph", sessionId: "s", repo: "../x" }), (e) => e.code === "INVALID_REPO");
});

test("commit action: hash validation, show + numstat parsing, NOT_FOUND", async () => {
	const F = FIELD;
	const show = ["a".repeat(40), "b".repeat(40), "Ada", "ada@x", "1700000000", "1700000001", "HEAD -> main", "subject line", "body line 1\nbody line 2\n"].join(F) + RECORD;
	const { run, calls } = scriptedGit({
		"rev-parse": () => "/repo\n",
		show: (args) => (args.includes("-s") ? show : "10\t2\tsrc/a.js\n-\t-\timg.png\n"),
	});
	const service = createGraphService(normalizeConfig(null), () => "/repo", run, acceptIo);
	await assert.rejects(service.handleAction({ action: "commit", sessionId: "s", hash: "zzz" }), (e) => e.code === "INVALID_REQUEST");
	await assert.rejects(service.handleAction({ action: "commit", sessionId: "s", hash: "--upload-pack=evil" }), (e) => e.code === "INVALID_REQUEST");
	const detail = await service.handleAction({ action: "commit", sessionId: "s", hash: "a".repeat(7) });
	assert.equal(detail.commit.subject, "subject line");
	assert.equal(detail.commit.body, "body line 1\nbody line 2");
	assert.deepEqual(detail.commit.refs, ["HEAD -> main"]);
	assert.deepEqual(detail.commit.parents, ["b".repeat(40)]);
	assert.equal(detail.files.length, 2);
	assert.equal(detail.added, 10);
	assert.equal(detail.deleted, 2);
	const diff = calls.filter((x) => x.args[0] === "show").at(-1).args;
	assert.ok(diff.includes("--first-parent") && diff.includes("--numstat") && !diff.includes("-s") && diff.at(-1) === "a".repeat(40), "the stat comes from show --first-parent --numstat <hash>");
	const missing = scriptedGit({ "rev-parse": () => "/repo\n", show: () => { throw new GraphError("GIT_FAILED", "fatal: bad object", 500); } });
	const svc2 = createGraphService(normalizeConfig(null), () => "/repo", missing.run, acceptIo);
	await assert.rejects(svc2.handleAction({ action: "commit", sessionId: "s", hash: "abcdef1" }), (e) => e.code === "NOT_FOUND" && e.status === 404);
});

/* ---------------------------- HTTP layer ---------------------------- */

function fakeRequest({ method = "POST", headers = {}, body } = {}) {
	const req = new EventEmitter();
	req.method = method;
	req.headers = headers;
	queueMicrotask(() => {
		if (body !== undefined) req.emit("data", body);
		req.emit("end");
	});
	return req;
}
function fakeResponse() {
	return {
		status: 0, headers: {}, payload: null,
		writeHead(status, headers) { this.status = status; this.headers = headers; },
		end(text) { this.payload = text === undefined ? null : JSON.parse(text); },
	};
}
const JSON_H = { "content-type": "application/json" };

test("HTTP layer: 405 / 415 / 403 / 200 / error envelopes with details", async () => {
	const { run } = scriptedGit({ "rev-parse": () => { throw new GraphError("NOT_A_REPO", "x", 409, { repos: [{ rel: "a", name: "a" }] }); }, inspect: () => "" });
	const httpCwd = path.join(FAKE_ROOT, "p-http");
	const service = createGraphService(normalizeConfig(null), () => httpCwd, run, fakeDir({ [httpCwd]: { "a": "dir" }, [path.join(httpCwd, "a")]: { ".git": "dir" } }));
	const handler = createHandler(service);
	const notAllowed = fakeResponse();
	await handler(fakeRequest({ method: "GET" }), notAllowed);
	assert.equal(notAllowed.status, 405);
	const wrongType = fakeResponse();
	await handler(fakeRequest({ headers: { "content-type": "text/plain" } }), wrongType);
	assert.equal(wrongType.status, 415);
	const crossOrigin = fakeResponse();
	await handler(fakeRequest({ headers: { ...JSON_H, origin: "https://evil.example", host: "127.0.0.1:52777" } }), crossOrigin);
	assert.equal(crossOrigin.status, 403);
	assert.equal(sameOrigin({ headers: { origin: "http://h", host: "h" } }), true);
	const noRepo = fakeResponse();
	await handler(fakeRequest({ headers: JSON_H, body: JSON.stringify({ action: "graph", sessionId: "s" }) }), noRepo);
	assert.equal(noRepo.status, 409);
	assert.deepEqual(noRepo.payload.error, { code: "NOT_A_REPO", message: "x", details: { repos: [{ rel: "a", name: "a" }], prompts: { init: null, firstCommit: null } } });
	const ok = fakeResponse();
	await handler(fakeRequest({ headers: JSON_H, body: JSON.stringify({ action: "inspect" }) }), ok);
	assert.equal(ok.status, 200);
	assert.equal(ok.payload.value.build, BUILD);
	const badJson = fakeResponse();
	await handler(fakeRequest({ headers: JSON_H, body: "{" }), badJson);
	assert.equal(badJson.status, 400);
	const oversized = fakeResponse();
	await handler(fakeRequest({ headers: JSON_H, body: "x".repeat(17 * 1024) }), oversized);
	assert.equal(oversized.status, 413);
});

/* ------------------------- never break the Host ------------------------- */

test("apply never throws: no webServer, throwing services, and a normal registration", () => {
	const warnings = [];
	const originalWarn = console.warn;
	console.warn = (...args) => warnings.push(args.join(" "));
	globalThis.__DSH_GIT_GRAPH_APPLIED__ = false;
	try {
		apply({}, undefined);
		assert.ok(warnings.some((w) => w.includes("webServer unavailable")));
		apply({ sessions: { get() { throw new Error("boom"); }, list() { throw new Error("boom"); } } }, {});
		const registered = [];
		apply({ effect: (fn) => fn(), inject: (needs, fn) => { assert.deepEqual(needs, ["webServer"]); fn({ effect: (f) => f(), webServer: { register: (route) => registered.push(route) } }); } }, {});
		assert.equal(registered.length, 1);
		assert.equal(registered[0].path, ROUTE);
		assert.equal(registered[0].kind, "exact");
		apply({ effect: (fn) => fn(), inject: (_needs, fn) => fn({ effect: (f) => f(), webServer: { register() { throw new Error("late"); } } }) }, {});
		assert.ok(warnings.some((w) => w.includes("route registration failed")));
		const viaGet = [];
		apply({ effect: (fn) => fn(), get: (name) => (name === "webServer" ? { register: (route) => viaGet.push(route) } : undefined) }, {});
		assert.equal(viaGet.length, 1);
	} finally {
		console.warn = originalWarn;
	}
});

test("build stamps and route are in lockstep with the Client half", () => {
	const client = fs.readFileSync(path.join(here, "..", "client.js"), "utf8");
	assert.equal(client.match(/const BUILD = "([^"]+)"/)[1], BUILD, "client.js BUILD differs from index.js BUILD");
	assert.equal(client.match(/const ROUTE = "([^"]+)"/)[1], ROUTE);
});

test("package manifest: engines.dsh spans the verified DSH range and the version matches VERSION", () => {
	const pkg = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8"));
	assert.equal(pkg.version, VERSION, "package.json version differs from index.js VERSION");
	// 0.4.0-alpha.1 is the runtime this build was verified against. The lower
	// bound must carry the prerelease suffix exactly (a bare ^0.4.0 would
	// reject it) and the range must stop before the next minor.
	assert.equal(pkg.engines.dsh, ">=0.4.0-alpha.1 <0.5.0");
	assert.equal(pkg.dsh.client.platform, "web");
	assert.deepEqual(pkg.dsh.client.inject, ["@deepseek-ai/dsh-client-ui-conversation"], "the Client half waits for the package that provides uiConversation");
});

/* --------------------------- real git integration --------------------------- */

test("real git: a repository with a branch and a merge renders through the service", { skip: hasGit ? false : "git is not installed" }, async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-git-graph-"));
	let outsideDir = null;
	try {
		const cp = await import("node:child_process");
		const g = (args) => cp.execFileSync("git", args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@x", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@x", LC_ALL: "C" }, stdio: ["ignore", "pipe", "pipe"] }).toString();
		g(["init", "-q", "-b", "main"]);
		fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
		g(["add", "."]);
		g(["commit", "-q", "-m", "root"]);
		g(["checkout", "-q", "-b", "feature"]);
		fs.writeFileSync(path.join(dir, "b.txt"), "x\n".repeat(20));
		g(["add", "."]);
		g(["commit", "-q", "-m", "feature: add b"]);
		fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
		g(["add", "."]);
		g(["commit", "-q", "-m", "feature: edit a"]);
		g(["checkout", "-q", "main"]);
		fs.writeFileSync(path.join(dir, "c.txt"), "c\n");
		g(["add", "."]);
		g(["commit", "-q", "-m", "main: add c"]);
		g(["merge", "-q", "--no-ff", "-m", "Merge branch 'feature'", "feature"]);
		fs.writeFileSync(path.join(dir, "untracked.txt"), "u\n");
		fs.mkdirSync(path.join(dir, "sub"));

		const run = createGitRunner();
		outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-git-graph-empty-"));
		const missingDir = path.join(os.tmpdir(), "dsh-git-graph-none-xyz");
		const service = createGraphService(normalizeConfig(null), (id) => (id === "sub" ? path.join(dir, "sub") : id === "outside" ? outsideDir : id === "missing" ? missingDir : dir), run);
		const page = await service.handleAction({ action: "graph", sessionId: "sub" });
		assert.equal(page.repo.name, path.basename(dir));
		assert.equal(page.repo.inside, "sub", "a Session inside the repository still resolves the repository");
		assert.equal(page.commits.length, 5);
		assert.equal(page.commits[0].subject, "Merge branch 'feature'");
		assert.equal(page.commits[0].parents.length, 2);
		assert.equal(page.lanes, 2);
		assert.equal(page.status.modified, 0);
		assert.equal(page.status.untracked, 1);
		assert.equal(page.status.ahead, 0);
		assert.ok(page.branches.some((b) => b.name === "main" && b.head === true));
		assert.ok(page.branches.some((b) => b.name === "feature" && b.head === false));
		const feature = await service.handleAction({ action: "graph", sessionId: "sub", ref: "feature" });
		assert.equal(feature.commits.length, 3);
		assert.equal(feature.ref, "feature");
		await assert.rejects(service.handleAction({ action: "graph", sessionId: "sub", ref: "refs/heads/main" }), (e) => e.code === "INVALID_REF", "only short names the chips offer are accepted");
		const detail = await service.handleAction({ action: "commit", sessionId: "sub", hash: page.commits[0].hash });
		assert.equal(detail.commit.subject, "Merge branch 'feature'");
		assert.equal(detail.files.some((f) => f.path === "b.txt"), true, "a merge shows its diff against the first parent");
		assert.equal(detail.files.find((f) => f.path === "b.txt").added, 20);
		const outside = await service.handleAction({ action: "graph", sessionId: "outside" }).catch((e) => e);
		assert.equal(outside.code, "NOT_A_REPO", "a directory that is not a repository is reported as such");
		assert.deepEqual(outside.details, { repos: [], prompts: { init: null, firstCommit: null } }, "an empty temporary directory has nothing to offer");
		const missing = await service.handleAction({ action: "graph", sessionId: "missing" }).catch((e) => e);
		assert.equal(missing.code, "PROJECT_UNREADABLE", "a directory that does not exist is not mistaken for a missing git");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
		if (outsideDir !== null) fs.rmSync(outsideDir, { recursive: true, force: true });
	}
});
