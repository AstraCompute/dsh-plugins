/**
 * State-file and repository-discovery tests: the policy store's atomic,
 * debounced persistence and its tolerance of a damaged file, remote URL
 * parsing (credentials never survive), and the git-backed resolver against
 * an `execFile` double with a cache.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

import { DEFAULT_POLICY, PolicyError } from "../lib/policy.js";
import { AUDIT_LIMIT, PolicyStore, defaultState, writeAtomic } from "../lib/store.js";
import { createRemoteResolver, githubHosts, hostnameOf, parseRemoteUrl } from "../lib/git-remote.js";

/* ------------------------------------------------------------------ */
/* policy store                                                        */
/* ------------------------------------------------------------------ */

/** An in-memory fs double exposing what the store uses. */
function memoryFs(initial = {}) {
	const files = new Map(Object.entries(initial));
	const fsImpl = {
		files,
		readFileSync: (file) => {
			if (!files.has(file)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			return files.get(file);
		},
		writeFileSync: (file, text) => void files.set(file, text),
		mkdirSync: () => {},
		mkdir: (_dir, _options, callback) => callback(null),
		writeFile: (file, text, callback) => {
			files.set(file, text);
			callback(null);
		},
	};
	return fsImpl;
}

test("PolicyStore loads the shipped policy when the file is missing and reports a damaged file without blocking", () => {
	const file = path.join(os.tmpdir(), "dgh-policy-test", "missing.json");
	const store = new PolicyStore(file, { fsImpl: memoryFs() });
	assert.deepEqual(store.load(), defaultState());
	assert.equal(store.loadWarning, null);

	const damaged = new PolicyStore(file, { fsImpl: memoryFs({ [file]: "{not json" }) });
	const state = damaged.load();
	assert.deepEqual(state.policy, DEFAULT_POLICY);
	assert.match(damaged.loadWarning, /not loaded/);

	const badPolicy = new PolicyStore(file, { fsImpl: memoryFs({ [file]: JSON.stringify({ policy: { default: { push: "maybe" } }, audit: [{ at: 1 }, "junk"] }) }) });
	const recovered = badPolicy.load();
	assert.deepEqual(recovered.policy, DEFAULT_POLICY);
	assert.match(badPolicy.loadWarning, /INVALID_LEVEL/);
	assert.deepEqual(recovered.audit, [{ at: 1 }], "junk audit entries are dropped");

	const notObject = new PolicyStore(file, { fsImpl: memoryFs({ [file]: "[]" }) });
	assert.deepEqual(notObject.load().policy, DEFAULT_POLICY);
	assert.equal(notObject.loadWarning, "state file is not an object");
});

test("setPolicy normalizes, record bounds the log, and flush writes atomically through tmp + rename", async () => {
	const file = path.join(os.tmpdir(), "dgh-policy-test", "state.json");
	const fsImpl = memoryFs();
	const renames = [];
	const rename = (tmp, target, callback) => {
		renames.push([tmp, target]);
		fsImpl.files.set(target, fsImpl.files.get(tmp));
		fsImpl.files.delete(tmp);
		callback(null);
	};
	const store = new PolicyStore(file, { fsImpl, rename, now: () => 42 });
	store.load();
	const policy = store.setPolicy({ repos: { "Acme/Platform": { push: "allow" } } });
	assert.deepEqual(policy.repos, { "acme/platform": { push: "allow" } });
	assert.equal(store.get().policy.repos["acme/platform"].push, "allow");
	assert.throws(() => store.setPolicy({ repos: { nope: {} } }), PolicyError);
	assert.equal(store.get().policy.repos["acme/platform"].push, "allow", "a rejected policy changes nothing");
	store.record({ decision: "deny", action: "merge" });
	store.record({ decision: "allow", action: "push" });
	assert.deepEqual(store.get().audit.map((entry) => [entry.at, entry.decision]), [[42, "allow"], [42, "deny"]], "newest first with the clock stamp");
	for (let i = 0; i < AUDIT_LIMIT + 20; i += 1) store.record({ decision: "ask", action: "push", i });
	assert.equal(store.get().audit.length, AUDIT_LIMIT);
	assert.equal(store.get().audit[0].i, AUDIT_LIMIT + 19);
	assert.equal(store.get().audit[AUDIT_LIMIT - 1].i, 20);

	await store.flush();
	await store.flush();
	assert.equal(renames.length, 1, "two flushes with one change write once, through a sibling temp file");
	assert.match(renames[0][0], /\.tmp-\d+$/);
	assert.equal(renames[0][1], file);
	const saved = JSON.parse(fsImpl.files.get(file));
	assert.equal(saved.policy.repos["acme/platform"].push, "allow");
	assert.equal(saved.audit.length, AUDIT_LIMIT);
	assert.equal(store.dirty, false);

	store.clearAudit();
	assert.equal(store.get().audit.length, 0);
	store.dispose();
	assert.equal(JSON.parse(fsImpl.files.get(file)).audit.length, 0, "dispose writes when dirty");
	assert.equal(fsImpl.files.get(file).includes(".tmp-"), false, "the document lands on its final name");
});

test("writeAtomic retries transient rename failures and surfaces permanent ones", async () => {
	const attempts = [];
	const fail = (code) => (tmp, file, callback) => {
		attempts.push(code);
		callback(code === null ? null : Object.assign(new Error(code), { code }));
	};
	const ok = await writeAtomic("/tmp/x/state.json", "{}", { fsImpl: memoryFs(), rename: (tmp, file, callback) => callback(null) });
	assert.equal(ok, undefined);
	await assert.rejects(writeAtomic("/tmp/x/state.json", "{}", { fsImpl: memoryFs(), rename: fail("EPERM"), retries: 2, delayMs: 0 }), /EPERM/);
	assert.deepEqual(attempts, ["EPERM", "EPERM", "EPERM"], "EPERM is retried until retries run out, then surfaced");
	attempts.length = 0;
	await assert.rejects(writeAtomic("/tmp/x/state.json", "{}", { fsImpl: memoryFs(), rename: fail("ENOENT"), retries: 2, delayMs: 0 }), /ENOENT/);
	assert.deepEqual(attempts, ["ENOENT"], "a permanent error is not retried");
	let n = 0;
	const flaky = (tmp, file, callback) => {
		n += 1;
		callback(n === 1 ? Object.assign(new Error("EBUSY"), { code: "EBUSY" }) : null);
	};
	await writeAtomic("/tmp/x/state.json", "{}", { fsImpl: memoryFs(), rename: flaky, retries: 2, delayMs: 0 });
	assert.equal(n, 2, "a transient failure is retried and the write succeeds");
});

/* ------------------------------------------------------------------ */
/* remote URL parsing                                                  */
/* ------------------------------------------------------------------ */

test("parseRemoteUrl reads every GitHub remote spelling and drops credentials", () => {
	const cases = [
		["git@github.com:acme/platform.git", "github.com", "acme/platform"],
		["git@github.com:acme/platform", "github.com", "acme/platform"],
		["ssh://git@github.com/acme/platform.git", "github.com", "acme/platform"],
		["ssh://git@github.com:2222/acme/platform.git", "github.com", "acme/platform"],
		["https://github.com/acme/platform.git", "github.com", "acme/platform"],
		["https://github.com/acme/platform/", "github.com", "acme/platform"],
		["https://user:ghp_secret@github.com/acme/platform.git", "github.com", "acme/platform"],
		["https://github.com/acme/platform.git/", "github.com", "acme/platform"],
		["git://github.com/acme/platform.git", "github.com", "acme/platform"],
		["git@ghe.example.com:team/repo.git", "ghe.example.com", "team/repo"],
		["https://ghe.example.com/api/v3/team/repo.git", "ghe.example.com", "team/repo"],
		["github.com/acme/platform", "github.com", "acme/platform"],
		["HTTPS://GitHub.COM/Acme/Platform.GIT", "github.com", "Acme/Platform"],
	];
	for (const [url, host, fullName] of cases) {
		const parsed = parseRemoteUrl(url);
		assert.equal(parsed?.host, host, url);
		assert.equal(parsed?.fullName, fullName, url);
		assert.equal(JSON.stringify(parsed).includes("ghp_secret"), false, "credentials never survive parsing");
		assert.deepEqual(Object.keys(parsed).sort(), ["fullName", "host", "owner", "repo"]);
	}
	for (const url of ["/srv/git/repo.git", "../repo.git", "..", "C:\\repos\\x", "file:///srv/x.git", "", "   ", null, undefined, "https://github.com/onlyone", "git@github.com:", "origin", "git@github.com:acme/.."]) {
		assert.equal(parseRemoteUrl(url), null, String(url));
	}
});

test("hostnameOf and githubHosts include the Enterprise bases", () => {
	assert.equal(hostnameOf("https://api.github.com"), "api.github.com");
	assert.equal(hostnameOf("https://ghe.example.com/api/v3/"), "ghe.example.com");
	assert.equal(hostnameOf("not a url"), null);
	assert.deepEqual([...githubHosts({})], ["github.com"]);
	assert.deepEqual([...githubHosts({ webBase: "https://ghe.example.com", apiBase: "https://ghe.example.com/api/v3" })].sort(), ["ghe.example.com", "github.com"], "one Enterprise host is added once");
});

/* ------------------------------------------------------------------ */
/* resolver                                                            */
/* ------------------------------------------------------------------ */

/** An execFile double answering by git subcommand and recording calls. */
function fakeGit(routes) {
	const calls = [];
	const impl = (file, args, options, callback) => {
		calls.push({ file, args, options });
		const key = args.slice(2).join(" ");
		const answer = routes[key];
		queueMicrotask(() => {
			if (answer === undefined) callback(Object.assign(new Error("unknown"), { code: 1 }), "");
			else callback(null, answer);
		});
	};
	impl.calls = calls;
	return impl;
}

test("createRemoteResolver asks git for the root, remote, branches, and caches per repository", async () => {
	let clock = 0;
	const execFile = fakeGit({
		"rev-parse --show-toplevel": "/work/repo\n",
		"remote get-url --push origin": "git@github.com:acme/platform.git\n",
		"rev-parse --abbrev-ref HEAD": "feat/x\n",
		"symbolic-ref --short refs/remotes/origin/HEAD": "origin/main\n",
	});
	const resolver = createRemoteResolver({ execFile, now: () => clock });
	const context = await resolver.context({ cwd: "/work/repo/sub" });
	assert.deepEqual(context, { root: "/work/repo", remote: "origin", notRepo: false, repo: "acme/platform", host: "github.com", currentBranch: "feat/x", defaultBranch: "main" });
	assert.equal(execFile.calls[0].args.slice(0, 3).join(" "), "-C /work/repo/sub rev-parse", "git runs against the given directory first");
	assert.equal(execFile.calls[1].args[0], "-C");
	assert.equal(execFile.calls[1].args[1], "/work/repo", "later calls run against the repository root");
	assert.equal(execFile.calls[1].options.env.GIT_TERMINAL_PROMPT, "0", "git never prompts for credentials from the gate");
	assert.equal(execFile.calls[1].options.timeout, 4000);

	clock += 1000;
	await resolver.context({ cwd: "/work/repo/sub" });
	assert.equal(execFile.calls.length, 4, "a fresh answer is served from the cache");
	clock += 30_000;
	await resolver.context({ cwd: "/work/repo/sub" });
	assert.equal(execFile.calls.length, 8, "an expired answer is fetched again");
	await resolver.context({ cwd: "/work/repo/sub", remote: "upstream" });
	assert.equal(execFile.calls.length, 12, "another remote is another cache entry");
	resolver.clear();
	await resolver.context({ cwd: "/work/repo/sub" });
	assert.equal(execFile.calls.length, 16);
});

test("createRemoteResolver handles non-repositories, renamed remotes, detached HEAD, and missing metadata", async () => {
	const notRepo = createRemoteResolver({ execFile: fakeGit({}) });
	assert.deepEqual(await notRepo.context({ cwd: "/plain" }), { root: null, notRepo: true, repo: null, host: null, currentBranch: null, defaultBranch: null });
	assert.deepEqual(await notRepo.context({ cwd: "" }), { root: null, notRepo: true, repo: null, host: null, currentBranch: null, defaultBranch: null }, "an empty cwd never spawns git");

	const execFile = fakeGit({
		"rev-parse --show-toplevel": "/work/repo\n",
		"config --get remote.upstream.url": "https://github.com/acme/platform.git\n",
		"remote": "upstream\n",
		"rev-parse --abbrev-ref HEAD": "HEAD\n",
	});
	const renamed = createRemoteResolver({ execFile });
	const context = await renamed.context({ cwd: "/work/repo" });
	assert.equal(context.remote, "upstream", "a lone remote with another name is used when origin is absent");
	assert.equal(context.repo, "acme/platform");
	assert.equal(context.currentBranch, null, "detached HEAD has no branch");
	assert.equal(context.defaultBranch, null);

	const local = createRemoteResolver({ execFile: fakeGit({ "rev-parse --show-toplevel": "/work/repo\n", "remote get-url --push origin": "/srv/git/repo.git\n" }) });
	const localContext = await local.context({ cwd: "/work/repo" });
	assert.equal(localContext.repo, null);
	assert.equal(localContext.host, null);

	const controller = new AbortController();
	controller.abort();
	const aborted = createRemoteResolver({ execFile: fakeGit({ "rev-parse --show-toplevel": "/x\n" }) });
	assert.equal((await aborted.context({ cwd: "/work/repo", signal: controller.signal })).root, null, "an aborted signal never spawns git");
});
