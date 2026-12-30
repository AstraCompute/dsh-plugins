/**
 * Gate, skill, tool, and policy-route tests: the `tools/pre-execute` listener
 * against fake tool executions with a stubbed repository resolver, the
 * bundled skill's registration shape, the `github_permission` tool, and the
 * `policy` / `setPolicy` / `clearAudit` route actions over an in-memory
 * policy store.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";

import {
	BUILD,
	GATE_INFO,
	PERMISSION_TOOL,
	PERMISSION_TOOL_DESCRIPTION,
} from "../index.js";
import * as index from "../index.js";
import { DEFAULT_POLICY, normalizePolicy } from "../lib/policy.js";
import { PolicyStore } from "../lib/store.js";

const { ROUTE, ExplorerError, apply, createExplorer, createGate, createHandler, decodeInput, extractOps, permissionToolDefinition, renderPermission, resolveDirectory, skillRegistration, splitFrontmatter } = index;

const here = path.dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function memoryFs() {
	const files = new Map();
	return {
		files,
		readFileSync: (file) => {
			if (!files.has(file)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			return files.get(file);
		},
		writeFileSync: (file, text) => void files.set(file, text),
		mkdirSync: () => {},
	};
}

function memoryStore(policy = DEFAULT_POLICY) {
	const store = new PolicyStore(path.join(os.tmpdir(), "dgh-gate-test", "policy.json"), { fsImpl: memoryFs(), now: () => 1 });
	store.load();
	if (policy !== DEFAULT_POLICY) store.setPolicy(policy);
	return store;
}

const session = { header: { id: "s1" }, id: "s1" };
const agent = { id: "s1", session };

/** A ToolExecution stand-in with the fields the gate reads. */
function execution(name, args, { agent: who = agent } = {}) {
	return { name, arguments: args, agent: who, signal: new AbortController().signal };
}

/** The downstream of the waterfall: records the delegation and answers `allow` by default. */
function downstream(answer = { kind: "allow" }) {
	const calls = [];
	const next = async () => {
		calls.push(true);
		return answer;
	};
	next.calls = calls;
	return next;
}

const resolverFor = (context, calls = []) => ({
	context: async (request) => {
		calls.push(request);
		return typeof context === "function" ? context(request) : context;
	},
});

const githubContext = { root: "/work/repo", remote: "origin", notRepo: false, repo: "acme/platform", host: "github.com", currentBranch: "feat/x", defaultBranch: "main" };

function harness({ policy = DEFAULT_POLICY, context = githubContext, approval, record, workingDirectory = () => "/work/repo" } = {}) {
	const store = memoryStore(policy);
	const calls = [];
	const bundle = { policyStore: store, hosts: new Set(["github.com"]), protectedBranches: ["main", "master"], defaultBranchOf: (repo) => (repo === "acme/platform" ? "main" : null) };
	const gate = createGate({ bundle, resolver: resolverFor(context, calls), workingDirectory, approval, record, processCwd: () => "/fallback" });
	return { store, gate, calls };
}

/* ------------------------------------------------------------------ */
/* extraction                                                          */
/* ------------------------------------------------------------------ */

test("extractOps scans bash and pwsh commands and cua_run_code text, and ignores other tools", () => {
	assert.equal(extractOps(execution("read", { file_path: "/x" })), null);
	assert.equal(extractOps(execution("bash", {})).workdir, null, "a call without arguments scans nothing and names no directory");
	assert.deepEqual(extractOps(execution("bash", { command: "git status" })).ops, []);
	const bash = extractOps(execution("bash", { command: "git push origin main", workdir: "repos/app" }));
	assert.equal(bash.ops.length, 1);
	assert.equal(bash.workdir, "repos/app");
	assert.equal(extractOps(execution("bash", { command: "git push", workdir: "  " })).workdir, null);
	const code = extractOps(execution("cua_run_code", { code: 'execSync("gh pr merge 1")' }));
	assert.equal(code.ops.length, 1);
	assert.equal(code.workdir, null);
	assert.equal(extractOps(undefined), null);
	assert.equal(extractOps(execution("bash", null)).ops.length, 0);
});

test("resolveDirectory expands ~, absolute, and relative directories against the base", () => {
	// resolveDirectory 走平台原生 path.*：Windows 下绝对路径与 resolve 结果为反斜杠形式，
	// 期望值同样用 path.* 计算，而不是写死 POSIX 分隔符。
	assert.equal(resolveDirectory("/work", "~", "/home/u"), "/home/u");
	assert.equal(resolveDirectory("/work", "~/repos", "/home/u"), path.join("/home/u", "repos"));
	assert.equal(resolveDirectory("/work", "/abs/repo", "/home/u"), path.normalize("/abs/repo"));
	assert.equal(resolveDirectory("/work", "repos/app"), path.resolve("/work", "repos/app"));
	assert.equal(resolveDirectory("/work", "../other"), path.resolve("/work", "../other"));
	assert.equal(resolveDirectory("/work", "", "/home/u"), "/work");
	assert.equal(resolveDirectory("/work", null), "/work");
	assert.equal(resolveDirectory(null, "repos/app"), path.normalize("repos/app"));
	assert.equal(resolveDirectory(null, null), null);
});

/* ------------------------------------------------------------------ */
/* gate                                                                */
/* ------------------------------------------------------------------ */

test("the gate denies a protected push before dispatch, with both languages and the stable code", async () => {
	const { store, gate } = harness();
	const next = downstream();
	const decision = await gate(execution("bash", { command: "git push origin main" }), next);
	assert.equal(decision.kind, "deny");
	assert.equal(decision.info.code, GATE_INFO.code);
	assert.equal(decision.info.name, GATE_INFO.name);
	assert.equal(decision.info.reason, "protectedPush=deny@acme/platform/main");
	assert.match(decision.reason, /GitHub 推送权限已拒绝「推送到受保护分支」（acme\/platform@main，默认规则=拒绝，门禁「需要允许」）/);
	assert.match(decision.reason, /GitHub push policy denied push to a protected branch \(acme\/platform@main; the default rule = deny, gate "Ask first"\)/);
	assert.match(decision.reason, /不要换写法重试/);
	assert.equal(next.calls.length, 0, "a denial never reaches the tool");
	assert.equal(store.get().audit.length, 1);
	assert.deepEqual(store.get().audit[0].ops, [{ action: "protectedPush", repo: "acme/platform", branch: "main", decision: "deny", source: "default" }]);
	assert.equal(store.get().audit[0].decision, "deny");
	assert.equal(store.get().audit[0].sessionId, "s1");
	assert.equal(store.get().audit[0].excerpt, "git push origin main");
});

test("the gate asks for an ordinary push, letting a stricter downstream decision win", async () => {
	const { gate } = harness();
	const next = downstream();
	const decision = await gate(execution("bash", { command: "git push -u origin feat/x" }), next);
	assert.equal(decision.kind, "ask");
	assert.equal(decision.displayReason.zh.includes("即将执行 GitHub 写操作「推送分支」（acme/platform@feat/x）"), true);
	assert.match(decision.displayReason.en, /DSH is about to push a branch \(acme\/platform@feat\/x\)/);
	assert.match(decision.reason, /DSH is about to push a branch/);
	assert.equal(next.calls.length, 1, "ask delegates first so a downstream deny or cancel wins");

	const strict = await gate(execution("bash", { command: "git push origin feat/x" }), downstream({ kind: "deny", reason: "sandbox" }));
	assert.equal(strict.kind, "deny");
	assert.equal(strict.reason, "sandbox");
	const cancelled = await gate(execution("bash", { command: "git push origin feat/x" }), downstream({ kind: "cancel" }));
	assert.equal(cancelled.kind, "cancel");
});

test("the gate turns ask into an explained denial when the session's approval policy is never", async () => {
	const { gate, store } = harness({ approval: () => ({ overrideOf: (who) => (who === session ? "never" : "ask") }) });
	const decision = await gate(execution("bash", { command: "git push origin feat/x" }), downstream());
	assert.equal(decision.kind, "deny");
	assert.match(decision.reason, /审批策略为 never/);
	assert.equal(decision.info.code, GATE_INFO.code);
	assert.equal(store.get().audit[0].decision, "ask", "the audit keeps the policy's verdict, not the never-override");
	const other = { id: "s2", session: { header: { id: "s2" } } };
	const asking = await gate(execution("bash", { command: "git push origin feat/x" }, { agent: other }), downstream());
	assert.equal(asking.kind, "ask", "a session that can prompt still asks");
});

test("the gate allows what a repository override permits and records the source", async () => {
	const policy = normalizePolicy({ repos: { "acme/platform": { push: "allow", protectedPush: "ask" } } });
	const { store, gate, calls } = harness({ policy });
	const next = downstream();
	const decision = await gate(execution("bash", { command: "git push origin feat/x" }), next);
	assert.deepEqual(decision, { kind: "allow" });
	assert.equal(next.calls.length, 1);
	assert.equal(store.get().audit[0].ops[0].source, "repo");
	const main = await gate(execution("bash", { command: "git push origin main" }), downstream());
	assert.equal(main.kind, "ask", "the same override may ask for the protected branch");
	assert.equal(calls.length, 2, "both calls resolved the repository through git, once each");
	assert.equal(calls[0].cwd, "/work/repo");
	assert.equal(calls[0].remote, "origin");
});

test("the gate delegates for a disabled policy, read-only commands, unscanned tools, and non-GitHub remotes", async () => {
	const off = harness({ policy: normalizePolicy({ enabled: false }) });
	assert.deepEqual(await off.gate(execution("bash", { command: "git push --force origin main" }), downstream()), { kind: "allow" });
	assert.equal(off.store.get().audit.length, 0, "a disabled policy records nothing");

	const readOnly = harness();
	assert.deepEqual(await readOnly.gate(execution("bash", { command: "git status && git push --dry-run origin main" }), downstream()), { kind: "allow" });
	assert.equal(readOnly.store.get().audit.length, 0, "dry-runs and reads are not decisions");
	assert.deepEqual(await readOnly.gate(execution("bash", { command: "ls -la" }), downstream()), { kind: "allow" });

	const elsewhere = harness({ context: { ...githubContext, repo: "team/tool", host: "gitlab.example.com" } });
	assert.deepEqual(await elsewhere.gate(execution("bash", { command: "git push origin feat" }), downstream()), { kind: "allow" });
	assert.equal(elsewhere.store.get().audit[0].ops[0].decision, "allow");
	assert.equal(elsewhere.store.get().audit[0].ops[0].source, "out-of-scope");

	const notRepo = harness({ context: { root: null, notRepo: true, repo: null, host: null, currentBranch: null, defaultBranch: null } });
	const unknown = await notRepo.gate(execution("bash", { command: "git push origin main" }), downstream());
	assert.equal(unknown.kind, "deny");
	assert.match(unknown.reason, /未知仓库@main/);
});

test("the gate resolves repositories from gh --repo without git, follows cd chains and workdir, and scans program text", async () => {
	const { gate, calls } = harness();
	const decision = await gate(execution("pwsh", { command: "gh pr merge 12 --repo omega/tool" }), downstream());
	assert.equal(decision.kind, "deny");
	assert.equal(decision.info.reason, "merge=deny@omega/tool");
	assert.equal(calls.length, 0, "an explicit --repo never spawns git");

	await gate(execution("bash", { command: "cd ../other && git push", workdir: "repos/current" }), downstream());
	assert.equal(calls.at(-1).cwd, path.resolve("/work/repo", "repos/other"), "a relative workdir resolves against the session directory and cd chains join it");

	await gate(execution("bash", { command: "gh release create v1" }), downstream());
	assert.equal(calls.at(-1).cwd, "/work/repo", "gh without --repo reads the session directory's remote");

	const code = await gate(execution("cua_run_code", { code: 'execSync("gh pr merge 1")' }), downstream());
	assert.equal(code.kind, "deny");
	assert.equal(code.info.reason, "merge=deny@acme/platform", "program text resolves the repository from the session directory like a bare gh call");

	const many = await gate(execution("bash", { command: "git push origin feat && gh pr create" }), downstream());
	assert.equal(many.kind, "ask");
});

test("the gate takes the most severe of several operations and can record through a custom sink", async () => {
	const entries = [];
	const { gate } = harness({ record: (entry) => entries.push(entry) });
	const decision = await gate(execution("bash", { command: "git push origin feat && gh pr merge 1" }), downstream());
	assert.equal(decision.kind, "deny");
	assert.equal(decision.info.reason, "merge=deny@acme/platform");
	assert.equal(entries.length, 1);
	assert.deepEqual(
		entries[0].ops.map((op) => [op.action, op.decision]),
		[
			["push", "ask"],
			["merge", "deny"],
		],
	);
});

test("the gate survives a resolver that throws and a missing agent", async () => {
	const store = memoryStore();
	const bundle = { policyStore: store, hosts: new Set(["github.com"]), protectedBranches: ["main"], defaultBranchOf: () => null };
	const gate = createGate({ bundle, resolver: { context: async () => { throw new Error("git missing"); } }, workingDirectory: () => { throw new Error("no session"); }, processCwd: () => "/fallback" });
	await assert.rejects(gate(execution("bash", { command: "git push origin main" }), downstream()), /git missing/, "a broken resolver surfaces instead of silently allowing");
	const noAgent = createGate({ bundle, resolver: resolverFor({ ...githubContext, repo: null, host: null }), processCwd: () => "/fallback" });
	const decision = await noAgent(execution("bash", { command: "git push origin main" }, { agent: null }), downstream());
	assert.equal(decision.kind, "deny");
	assert.equal(store.get().audit.at(-1).sessionId, null);
});

/* ------------------------------------------------------------------ */
/* skill + tool                                                        */
/* ------------------------------------------------------------------ */

test("the bundled skill registers with frontmatter fields, a body without the frontmatter, and a directory resource base", () => {
	const dir = path.join(here, "..", "skills", "github");
	const skill = skillRegistration(dir);
	assert.equal(skill.name, "github");
	assert.match(skill.description, /git push \/ gh CLI/);
	assert.equal(skill.source, "bundled");
	assert.equal(skill.path, path.join(dir, "SKILL.md"));
	assert.deepEqual(skill.resourceBase, { kind: "directory", path: dir });
	assert.equal(skill.content.startsWith("---"), false);
	assert.match(skill.content, /GITHUB_PUSH_POLICY/);
	assert.equal(fs.existsSync(path.join(skill.resourceBase.path, "references", "gh-recipes.md")), true, "the recipe reference the skill names exists");
	assert.equal(fs.existsSync(path.join(skill.resourceBase.path, "LICENSE-arete.txt")), true, "the upstream license travels with the adaptation");
	const parsed = splitFrontmatter("---\nname: x\ndescription: \"quoted: desc\"\nwhen_to_use: 'when'\n---\nbody");
	assert.deepEqual(parsed, { fields: { name: "x", description: "quoted: desc", when_to_use: "when" }, body: "body" });
	assert.deepEqual(splitFrontmatter("no frontmatter"), { fields: {}, body: "no frontmatter" });
	assert.deepEqual(splitFrontmatter("---\nname: only\nno body"), { fields: {}, body: "---\nname: only\nno body" });
});

test("github_permission answers from the policy alone and renders one readable line", async () => {
	const store = memoryStore(normalizePolicy({ repos: { "acme/platform": { push: "allow" } } }));
	const explorer = createExplorer({ config: index.normalizeConfig({}), credentials: () => undefined, fetchImpl: async () => { throw new Error("offline"); }, env: {}, store });
	const tool = permissionToolDefinition(explorer);
	assert.equal(tool.name, PERMISSION_TOOL);
	assert.equal(tool.description, PERMISSION_TOOL_DESCRIPTION);
	assert.deepEqual(tool.parameters.required, ["operation"]);
	assert.deepEqual(tool.parameters.properties.operation.enum, ["push", "protectedPush", "forcePush", "pullRequest", "merge", "release", "admin"]);
	const allowed = await tool.execute({ operation: "push", repo: "acme/platform", branch: "feat" });
	assert.equal(allowed.ok, true);
	assert.equal(allowed.decision, "allow");
	assert.equal(allowed.source, "repo");
	assert.match(renderPermission(allowed), /GitHub 推送权限：push → ALLOW（acme\/platform@feat，repo）/);
	const protectedBranch = await tool.execute({ operation: "push", repo: "https://github.com/acme/platform.git", branch: "main" });
	assert.equal(protectedBranch.decision, "deny", "a push to the default branch is a protected push even when asked as push");
	assert.equal(protectedBranch.repo, "acme/platform");
	const merge = await tool.execute({ operation: "merge" });
	assert.equal(merge.decision, "deny");
	assert.equal(merge.repo, null);
	assert.match(renderPermission(merge), /默认规则/);
	const off = createExplorer({ config: index.normalizeConfig({}), credentials: () => undefined, fetchImpl: async () => { throw new Error("offline"); }, env: {}, store: memoryStore(normalizePolicy({ enabled: false })) });
	const disabled = await permissionToolDefinition(off).execute({ operation: "merge" });
	assert.equal(disabled.decision, "allow");
	assert.equal(disabled.level, "deny");
	assert.match(disabled.hint, /总开关已关闭/);
	await assert.rejects(tool.execute({ operation: "rm" }), (error) => error instanceof ExplorerError && error.code === "INVALID_REQUEST");
	assert.equal(renderPermission(null), "查询失败。");
	const bare = createExplorer({ config: index.normalizeConfig({}), credentials: () => undefined, fetchImpl: async () => { throw new Error("offline"); }, env: {} });
	await assert.rejects(permissionToolDefinition(bare).execute({ operation: "push" }), (error) => error.code === "POLICY_UNAVAILABLE" && error.status === 503);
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

function exchange(handler, options) {
	return new Promise((resolve, reject) => {
		const response = { status: null, headers: null, body: "", writeHead(status, headers) { this.status = status; this.headers = headers; }, end(chunk = "") { this.body += chunk; } };
		handler(fakeRequest(options), response).then(() => resolve({ status: response.status, body: JSON.parse(response.body) }), reject);
	});
}

test("the route serves policy, setPolicy, and clearAudit over the policy store with stable error codes", async () => {
	const store = memoryStore();
	const explorer = createExplorer({ config: index.normalizeConfig({ protectedBranches: ["main", "release"] }), credentials: () => undefined, fetchImpl: async () => { throw new Error("offline"); }, env: {}, store });
	explorer.setRuntimeStatus({ gate: true, skill: true });
	const handler = createHandler(explorer);
	const json = { "content-type": "application/json", host: "127.0.0.1:52777" };
	assert.deepEqual(decodeInput({ action: "policy" }), { action: "policy", force: false });
	assert.deepEqual(decodeInput({ action: "setPolicy", value: { enabled: false }, junk: 1 }), { action: "setPolicy", force: false, value: { enabled: false } });

	const first = await exchange(handler, { headers: json, body: JSON.stringify({ action: "policy" }) });
	assert.equal(first.status, 200);
	assert.deepEqual(first.body.value.policy, DEFAULT_POLICY);
	assert.deepEqual(first.body.value.audit, []);
	assert.equal(first.body.value.meta.protectedBranches[0], "main");
	assert.deepEqual(first.body.value.meta.actions, ["push", "protectedPush", "forcePush", "pullRequest", "merge", "release", "admin"]);
	assert.deepEqual(first.body.value.gate, { gate: true, tool: false, skill: true });

	const bad = await exchange(handler, { headers: json, body: JSON.stringify({ action: "setPolicy", value: { default: { push: "maybe" } } }) });
	assert.equal(bad.status, 400);
	assert.equal(bad.body.error.code, "INVALID_LEVEL");

	const saved = await exchange(handler, { headers: json, body: JSON.stringify({ action: "setPolicy", value: { repos: { "Acme/Platform": { push: "allow" } } } }) });
	assert.equal(saved.status, 200);
	assert.equal(saved.body.value.policy.repos["acme/platform"].push, "allow");
	assert.equal(store.get().policy.repos["acme/platform"].push, "allow");

	store.record({ decision: "deny", action: "merge" });
	const cleared = await exchange(handler, { headers: json, body: JSON.stringify({ action: "clearAudit" }) });
	assert.deepEqual(cleared.body.value.audit, []);
	assert.equal(cleared.body.value.policy.repos["acme/platform"].push, "allow", "clearing the log keeps the policy");
	assert.equal(explorer.inspect().gate.gate, true);
	assert.equal(explorer.inspect().build, BUILD);
});

test("apply wires the gate, tool, and skill when the services exist, and flushes the store on dispose", () => {
	const effects = [];
	const listeners = [];
	const registered = { tools: [], skills: [], routes: [] };
	const ctx = {
		logger: { info() {}, warn() {}, error() {} },
		effect: (fn, label) => {
			const dispose = fn();
			effects.push({ dispose, label });
			return dispose;
		},
		on: (name, listener, options) => {
			listeners.push({ name, listener, options });
			return () => void listeners.splice(listeners.findIndex((entry) => entry.listener === listener), 1);
		},
		inject: (names, callback) => {
			const scope = {
				effect: (fn) => fn(),
				tools: { register: (definition) => void registered.tools.push(definition) },
				skills: { register: (skill) => void registered.skills.push(skill) },
				webServer: { register: (route) => void registered.routes.push(route) },
			};
			if (names[0] === "tools") callback(scope);
			else if (names[0] === "skills") callback(scope);
		},
		get: () => undefined,
	};
	apply(ctx, { protectedBranches: ["main", "dev"] }, { env: { DSH_HOME: path.join(os.tmpdir(), "dgh-apply-home") }, home: "/unused" });
	assert.equal(listeners.length, 1);
	assert.equal(listeners[0].name, "tools/pre-execute");
	assert.equal(listeners[0].options.prepend, true);
	assert.equal(registered.tools.length, 1);
	assert.equal(registered.tools[0].name, PERMISSION_TOOL);
	assert.equal(registered.skills.length, 1);
	assert.equal(registered.skills[0].name, "github");
	assert.equal(registered.routes.length, 0, "the webServer inject was not invoked by this stub");
	const flush = effects.find((effect) => effect.label === "github-explorer: policy flush");
	assert.equal(typeof flush.dispose, "function");
	assert.equal(effects.some((effect) => effect.label === "github-explorer: push policy gate"), true);
});
