/**
 * Push-policy tests: the policy model, the shell scanner for `git push` and
 * `gh`, repository reference parsing, action resolution, and decisions. All
 * pure; nothing here touches the network or the filesystem.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import {
	ACTIONS,
	DEFAULT_POLICY,
	GATES,
	PolicyError,
	combineDecisions,
	decide,
	effectiveRule,
	gateLevels,
	matchingGate,
	normalizePolicy,
	parseRepoRef,
	redact,
	resolveAction,
	scanCode,
	scanCommand,
	splitCommands,
	stripHeredocs,
	tokenize,
} from "../lib/policy.js";

const ops = (text, state) => scanCommand(text, state).map((op) => [op.tool, op.action, op.repo, op.branch, op.remote, op.force, op.delete, op.tag, op.all, op.dryRun, op.dir, op.unknown].map((v) => v ?? (v === false ? false : v === null ? null : v)));
const brief = (text, state) => scanCommand(text, state).map((op) => ({ tool: op.tool, action: op.action, repo: op.repo, branch: op.branch, remote: op.remote, force: op.force, delete: op.delete, tag: op.tag, all: op.all, dryRun: op.dryRun, dir: op.dir, unknown: op.unknown }));

/* ------------------------------------------------------------------ */
/* policy model                                                        */
/* ------------------------------------------------------------------ */

test("normalizePolicy fills the shipped defaults and rejects malformed documents", () => {
	assert.deepEqual(normalizePolicy(undefined), DEFAULT_POLICY);
	assert.deepEqual(normalizePolicy({}), DEFAULT_POLICY);
	const partial = normalizePolicy({ enabled: false, default: { push: "allow" }, repos: { "Acme/Platform": { merge: "allow" }, "octocat/*": { push: "deny" }, "empty/x": {} } });
	assert.equal(partial.enabled, false);
	assert.equal(partial.default.push, "allow");
	assert.equal(partial.default.merge, "deny", "unmentioned actions keep the default");
	assert.deepEqual(partial.repos, { "acme/platform": { merge: "allow" }, "octocat/*": { push: "deny" } }, "keys are lowercased and empty overrides dropped");
	for (const [value, code] of [
		[{ enabled: "yes" }, "INVALID_ENABLED"],
		[{ default: { push: "maybe" } }, "INVALID_LEVEL"],
		[{ repos: [] }, "INVALID_REPOS"],
		[{ repos: { nope: { push: "allow" } } }, "INVALID_REPO_KEY"],
		[{ repos: { "a/b": "allow" } }, "INVALID_REPO_RULE"],
		[{ repos: { "a/b": { merge: "sometimes" } } }, "INVALID_LEVEL"],
		["policy", "INVALID_POLICY"],
	]) {
		assert.throws(() => normalizePolicy(value), (error) => error instanceof PolicyError && error.code === code, JSON.stringify(value));
	}
});

test("effectiveRule resolves the repository override, then owner/*, then the default, always complete", () => {
	const policy = normalizePolicy({ default: { push: "ask", merge: "deny" }, repos: { "acme/platform": { push: "allow" }, "acme/*": { merge: "allow" }, "omega/tool": { forcePush: "allow" } } });
	const allDefault = Object.fromEntries(ACTIONS.map((action) => [action, "default"]));
	const allGuarded = Object.fromEntries(ACTIONS.map((action) => [action, "guarded"]));
	assert.deepEqual(effectiveRule(policy, "ACME/platform"), { rule: { ...policy.default, push: "allow", merge: "allow" }, source: "repo", sources: { ...allDefault, push: "repo", merge: "owner" }, gate: "custom", gates: { ...allGuarded, push: "custom", merge: "custom" } }, "the repository override layers over owner/* action by action");
	assert.deepEqual(effectiveRule(policy, "acme/other"), { rule: { ...policy.default, merge: "allow" }, source: "owner", sources: { ...allDefault, merge: "owner" }, gate: "custom", gates: { ...allGuarded, merge: "custom" } });
	assert.deepEqual(effectiveRule(policy, "omega/tool"), { rule: { ...policy.default, forcePush: "allow" }, source: "repo", sources: { ...allDefault, forcePush: "repo" }, gate: "custom", gates: { ...allGuarded, forcePush: "custom" } });
	assert.deepEqual(effectiveRule(policy, "omega/other"), { rule: policy.default, source: "default", sources: allDefault, gate: "guarded", gates: allGuarded }, "the default rule names the preset it equals");
	assert.deepEqual(effectiveRule(normalizePolicy({ default: { merge: "allow" } }), null).gate, "custom", "a tuned default is a custom gate");
	const mixed = normalizePolicy({ repos: { "acme/platform": { push: "allow" }, "acme/*": { merge: "allow" } } });
	assert.deepEqual(effectiveRule(mixed, "acme/platform").sources, { ...allDefault, push: "repo", merge: "owner" }, "each level is credited to the layer that set it");
	assert.equal(ACTIONS.every((action) => action in effectiveRule(policy, "acme/platform").rule), true);
});

test("named gates: the four presets expand to complete rules and a complete rule maps back to its gate", () => {
	assert.deepEqual(GATES.map((gate) => gate.id), ["open", "guarded", "locked", "custom"]);
	assert.deepEqual(gateLevels("open"), Object.fromEntries(ACTIONS.map((action) => [action, "allow"])));
	assert.deepEqual(gateLevels("guarded"), DEFAULT_POLICY.default);
	assert.deepEqual(gateLevels("locked"), Object.fromEntries(ACTIONS.map((action) => [action, "deny"])));
	assert.equal(gateLevels("custom"), null);
	assert.equal(gateLevels("nope"), null);
	assert.equal(matchingGate(DEFAULT_POLICY.default), "guarded");
	assert.equal(matchingGate(gateLevels("open")), "open");
	assert.equal(matchingGate(gateLevels("locked")), "locked");
	assert.equal(matchingGate({ ...DEFAULT_POLICY.default, merge: "allow" }), "custom");
	assert.equal(matchingGate(undefined), "custom");
});

const allDefaultOf = (policy) => Object.fromEntries(ACTIONS.map((action) => [action, "default"]));
const allGuardedOf = () => Object.fromEntries(ACTIONS.map((action) => [action, "guarded"]));

test("a repository can be set to a named gate; explicit levels on the same override win over the gate", () => {
	const policy = normalizePolicy({ repos: { "acme/platform": { gate: "open" }, "omega/*": { gate: "locked" }, "omega/tool": { gate: "open", merge: "ask" }, "acme/other": { gate: "custom", push: "deny" } } });
	assert.deepEqual(policy.repos["acme/platform"], { gate: "open" }, "a preset needs no levels");
	assert.equal(effectiveRule(policy, "acme/platform").gate, "open");
	assert.deepEqual(effectiveRule(policy, "omega/tool").gates, { ...Object.fromEntries(ACTIONS.map((action) => [action, "open"])), merge: "open" }, "a tuned level under a named gate still credits the gate");
	assert.deepEqual(effectiveRule(policy, "acme/platform").rule, gateLevels("open"));
	assert.deepEqual(effectiveRule(policy, "acme/platform").sources, Object.fromEntries(ACTIONS.map((action) => [action, "repo"])), "the gate sets every action");
	assert.equal(effectiveRule(policy, "omega/tool").gate, "open", "the gate stays named even when one level is tuned");
	assert.equal(effectiveRule(policy, "omega/tool").rule.merge, "ask", "an explicit level beats the gate's level");
	assert.equal(effectiveRule(policy, "omega/tool").rule.push, "allow");
	assert.equal(effectiveRule(policy, "omega/other").rule.push, "deny", "owner/* locked applies to siblings");
	assert.equal(effectiveRule(policy, "acme/other").gate, "custom");
	assert.equal(effectiveRule(policy, "acme/other").rule.push, "deny");
	assert.equal(effectiveRule(policy, "acme/other").rule.merge, "deny", "a custom gate inherits the default for unset actions");
	assert.throws(() => normalizePolicy({ repos: { "a/b": { gate: "yolo" } } }), (error) => error.code === "INVALID_GATE");
	assert.deepEqual(normalizePolicy({ repos: { "a/b": { gate: "custom" } } }).repos["a/b"], { gate: "custom" }, "a custom gate with nothing set is kept as the user's choice");
	// A listed repository set back to follow the default keeps its row but contributes nothing.
	const following = normalizePolicy({ repos: { "acme/platform": { gate: "default" }, "omega/*": { gate: "locked" }, "omega/tool": { gate: "default" }, "acme/other": { gate: "default", push: "allow" } } });
	assert.deepEqual(following.repos["acme/platform"], { gate: "default" });
	assert.deepEqual(effectiveRule(following, "acme/platform"), { rule: following.default, source: "default", sources: allDefaultOf(following), gate: "guarded", gates: allGuardedOf() }, "following the default behaves as if unlisted");
	assert.equal(effectiveRule(following, "omega/tool").rule.push, "deny", "an owner/* gate still applies to a repository that follows the default");
	assert.equal(effectiveRule(following, "omega/tool").gate, "locked");
	assert.equal(effectiveRule(following, "acme/other").rule.push, "ask", "dormant levels under gate default are ignored");
	const open = decide(policy, scanCommand("gh pr merge 1 --repo acme/platform")[0], { github: true, repo: "acme/platform" });
	assert.equal(open.decision, "allow");
	assert.equal(open.gate, "open");
	assert.match(open.reason.zh, /按该仓库的覆盖规则放行（允许，门禁「放行」）/);
	const locked = decide(policy, scanCommand("git push origin feat")[0], { github: true, repo: "omega/other" });
	assert.equal(locked.decision, "deny");
	assert.equal(locked.gate, "locked");
	assert.match(locked.reason.en, /the organization override = deny, gate "Locked"/);
});

test("combineDecisions picks the most severe and keeps the first on ties", () => {
	const allow = { decision: "allow", action: "push" };
	const ask = { decision: "ask", action: "pullRequest" };
	const deny = { decision: "deny", action: "merge" };
	assert.equal(combineDecisions([allow, ask, deny]), deny);
	assert.equal(combineDecisions([ask, allow]), ask);
	assert.equal(combineDecisions([allow, allow]), allow);
	assert.equal(combineDecisions([]), null);
});

/* ------------------------------------------------------------------ */
/* tokenizing                                                          */
/* ------------------------------------------------------------------ */

test("tokenize and splitCommands honour quotes, escapes, comments, and operators", () => {
	assert.deepEqual(splitCommands("git status && git push origin main; echo done"), [["git", "status"], ["git", "push", "origin", "main"], ["echo", "done"]].map((words) => ({ words })));
	assert.deepEqual(splitCommands('echo "a b"  \'c d\'  e\\ f'), [{ words: ["echo", "a b", "c d", "e f"] }]);
	assert.deepEqual(splitCommands("ls # git push origin main\ngh pr view"), [{ words: ["ls"] }, { words: ["gh", "pr", "view"] }], "a comment hides the rest of its line and newline separates");
	assert.deepEqual(splitCommands("cd /x && (git push) | tee log"), [{ words: ["cd", "/x"] }, { words: ["git", "push"] }, { words: ["tee", "log"] }]);
	assert.deepEqual(splitCommands("a=$(git push) `gh pr merge`"), [{ words: ["a="] }, { words: ["git", "push"] }, { words: ["gh", "pr", "merge"] }], "command substitution and backticks expose the inner command");
	assert.deepEqual(splitCommands(""), []);
	assert.deepEqual(tokenize('"say \\"hi\\""'), [{ type: "word", value: 'say "hi"', quoted: true }]);
});

/* ------------------------------------------------------------------ */
/* git push                                                            */
/* ------------------------------------------------------------------ */

test("scanCommand classifies git push forms: plain, remote, refspecs, force, delete, tags, all, dry-run", () => {
	assert.deepEqual(brief("git push"), [{ tool: "git", action: "push", repo: null, branch: null, remote: null, force: false, delete: false, tag: false, all: false, dryRun: false, dir: null, unknown: false }]);
	assert.deepEqual(brief("git push origin feature/x"), [{ tool: "git", action: "push", repo: null, branch: "feature/x", remote: "origin", force: false, delete: false, tag: false, all: false, dryRun: false, dir: null, unknown: false }]);
	assert.deepEqual(brief("git push origin"), [{ tool: "git", action: "push", repo: null, branch: null, remote: "origin", force: false, delete: false, tag: false, all: false, dryRun: false, dir: null, unknown: false }]);
	assert.deepEqual(brief("git push upstream"), [{ tool: "git", action: "push", repo: null, branch: null, remote: "upstream", force: false, delete: false, tag: false, all: false, dryRun: false, dir: null, unknown: false }], "a lone well-known remote name is a remote");
	assert.deepEqual(brief("git push feature/x"), [{ tool: "git", action: "push", repo: null, branch: "feature/x", remote: null, force: false, delete: false, tag: false, all: false, dryRun: false, dir: null, unknown: false }], "a lone other word is a refspec");
	const [force] = scanCommand("git push --force origin HEAD:refs/heads/main");
	assert.equal(force.force, true);
	assert.equal(force.branch, "main");
	assert.equal(force.remote, "origin");
	assert.equal(force.flags.includes("--force"), true);
	const [lease] = scanCommand("git push -fu origin feat");
	assert.equal(lease.force, true);
	assert.equal(lease.branch, "feat");
	assert.deepEqual(lease.flags.sort(), ["-f", "-u"]);
	const [plus] = brief("git push origin +feat:feat2");
	assert.equal(plus.force, true);
	assert.equal(plus.branch, "feat2");
	const [del] = brief("git push origin --delete old-branch");
	assert.equal(del.delete, true);
	assert.equal(del.branch, "old-branch");
	const [delShort] = scanCommand("git push origin -d old-branch release");
	assert.equal(delShort.delete, true);
	assert.deepEqual(delShort.branches, ["old-branch", "release"]);
	const [colon] = brief("git push origin :gone");
	assert.equal(colon.delete, true);
	const [tags] = brief("git push origin v1.0.0 --tags");
	assert.equal(tags.tag, true);
	assert.equal(tags.branch, null, "a tag refspec is not a branch");
	const [tagRef] = brief("git push origin refs/tags/v2");
	assert.equal(tagRef.tag, true);
	const [all] = brief("git push --all origin");
	assert.equal(all.all, true);
	assert.equal(all.remote, "origin");
	const [mirror] = brief("git push --mirror");
	assert.equal(mirror.all, true);
	const [dry] = brief("git push -n origin main");
	assert.equal(dry.dryRun, true);
	assert.equal(dry.branch, "main");
	const [leaseOnly] = brief("git push --force-with-lease=feat origin feat");
	assert.equal(leaseOnly.force, true);
	assert.equal(leaseOnly.branch, "feat");
	const [recv] = brief("git push --receive-pack=/x origin main");
	assert.equal(recv.branch, "main", "a value-taking long flag does not swallow the refspec");
	assert.equal(ops("git push --no-verify origin main").length, 1);
});

test("heredoc bodies are data: documentation mentioning git push is not scanned, later lines still are", () => {
	const body = [
		"cat > /tmp/pr-body.md <<'EOF'",
		"## 测试",
		"- `cd … && sudo git push --force` → deny；git push origin main 也只是文字",
		"gh pr merge 1 --repo a/b",
		"EOF",
		"git push -u origin feat/x",
	].join("\n");
	const ops = scanCommand(body);
	assert.deepEqual(ops.map((op) => [op.action, op.remote]), [["push", "origin"]], "only the real push after the terminator is an operation");
	assert.equal(stripHeredocs(body).includes("sudo git push"), false);
	assert.equal(stripHeredocs(body).split("\n").length, 2, "the operator line and the following command survive");
	assert.deepEqual(scanCommand("git commit -F - <<EOF\ngit push --force\nEOF"), [], "an unquoted delimiter works too");
	assert.deepEqual(scanCommand("cat <<-\"MSG\"\n\tgit push\n\tMSG\ngh release create v1").map((op) => op.action), ["release"], "a tab-stripped quoted delimiter ends on the tag line");
	assert.deepEqual(scanCommand("echo 'no heredoc'; git push origin main").map((op) => op.action), ["push"], "text without a heredoc operator is untouched");
});

test("scanCommand ignores git reads, local writes, and non-push subcommands", () => {
	for (const text of ["git status", "git fetch origin", "git pull", "git commit -m x", "git branch -D main", "git remote add origin https://github.com/a/b", "git tag -d v1", "git clone https://github.com/a/b", "git log -p", "git -c core.pager=cat log"]) {
		assert.deepEqual(scanCommand(text), [], text);
	}
	assert.equal(brief("git -C /repo push origin main")[0].dir, "/repo", "git -C names the directory for this call");
	assert.equal(brief("git --git-dir=/x/.git push")[0].dir, null);
});

test("scanCommand follows cd chains, shells, eval, and sudo/env prefixes", () => {
	const state = { dir: null };
	// cd 链与绝对目录经 path.normalize / path.join 产出平台原生分隔符（Windows 为反斜杠），
	// Host 侧 resolveDirectory 用同一套 path.* 解析，运行时两端一致；期望值因此也按平台计算。
	const reposApp = path.join("repos", "app");
	assert.deepEqual(
		brief("cd repos && cd app && git push", state),
		[{ tool: "git", action: "push", repo: null, branch: null, remote: null, force: false, delete: false, tag: false, all: false, dryRun: false, dir: reposApp, unknown: false }],
	);
	assert.equal(state.dir, reposApp);
	assert.equal(brief("cd /abs && git push", { dir: null })[0].dir, path.normalize("/abs"));
	assert.equal(brief("cd /abs && cd ../rel && git push", { dir: null })[0].dir, path.normalize("/rel"), "relative cds join the chain");
	assert.equal(brief("cd ~ && git push", { dir: null })[0].dir, "~");
	assert.deepEqual(brief("git -C /repo push && git push", { dir: null }).map((op) => op.dir), ["/repo", null], "-C applies to its own call only");
	assert.deepEqual(brief('bash -c "git push origin main"', state), [{ tool: "git", action: "push", repo: null, branch: "main", remote: "origin", force: false, delete: false, tag: false, all: false, dryRun: false, dir: reposApp, unknown: false }], "a nested shell inherits the cd chain");
	assert.equal(brief("sh -lc 'git push --force'").length, 1);
	assert.equal(brief("zsh -x -c 'git push'").length, 1);
	assert.equal(brief("bash -lc 'git push'").length, 1);
	assert.equal(brief("bash script.sh").length, 0, "a shell running a file cannot be read; documented limitation");
	assert.equal(brief("eval 'git push'").length, 1);
	assert.equal(brief("sudo git push").length, 1);
	assert.equal(brief("env GH_TOKEN=x GIT_ASKPASS=1 git push").length, 1);
	assert.equal(brief("nohup git push &").length, 1);
	assert.equal(brief("/usr/bin/git push").length, 1);
	assert.equal(brief("time git push").length, 1);
	assert.equal(brief("cd - && git push", { dir: "/prev" }).length, 1);
	assert.equal(scanCommand("cd - && git push", { dir: "/prev" })[0].dir, null, "cd - falls back to the session directory");
	assert.equal(brief("echo git push").length, 0);
	assert.equal(brief("git push origin main 2>&1 | tail -5").length, 1, "pipes and redirections around the push still scan");
	assert.equal(brief("git push origin main > /tmp/out").length, 1);
	assert.equal(brief("git push 2>/dev/null || echo fail").length, 1);
});

/* ------------------------------------------------------------------ */
/* gh                                                                  */
/* ------------------------------------------------------------------ */

test("scanCommand maps gh subcommands to operations and leaves reads alone", () => {
	const cases = [
		["gh pr create --title x", "pullRequest", null],
		["gh pr edit 1 --title y", "pullRequest", null],
		["gh pr comment 1 -b ok", "pullRequest", null],
		["gh pr review 1 --approve", "pullRequest", null],
		["gh pr merge 1 --squash", "merge", null],
		["gh pr close 1", "pullRequest", null],
		["gh pr ready 1", "pullRequest", null],
		["gh release create v1", "release", null],
		["gh release upload v1 a.zip", "release", null],
		["gh release delete v1", "release", null],
		["gh repo delete a/b", "admin", null],
		["gh repo rename new", "admin", null],
		["gh repo create x --public", "admin", null],
		["gh secret set K", "admin", null],
		["gh variable set K", "admin", null],
		["gh workflow run ci.yml", "admin", null],
		["gh run cancel 1", "admin", null],
		["gh label create bug", "admin", null],
		["gh gist create f", "admin", null],
		["gh api -X DELETE repos/a/b", "admin", null],
		["gh api --method=PATCH repos/a/b", "admin", null],
		["gh api graphql -f q=x", "admin", null],
		["gh ruleset list", "admin", null],
		["gh someplugin do", "admin", null],
	];
	for (const [text, action, repo] of cases) {
		const [op] = scanCommand(text);
		assert.equal(op?.action, action, text);
		assert.equal(op?.repo, repo, text);
		assert.equal(op?.tool, "gh", text);
	}
	assert.equal(scanCommand("gh someplugin do")[0].unknown, true, "an unrecognized subcommand is flagged so the message can say so");
	for (const text of [
		"gh pr view",
		"gh pr list",
		"gh pr checks 1 --watch",
		"gh pr diff 1",
		"gh pr status",
		"gh release view v1",
		"gh release list",
		"gh repo view",
		"gh repo clone a/b",
		"gh repo list",
		"gh secret list",
		"gh workflow list",
		"gh run list",
		"gh run watch 1",
		"gh api repos/a/b",
		"gh api -X GET repos/a/b",
		"gh issue create -t x",
		"gh issue comment 1",
		"gh issue close 1",
		"gh auth status",
		"gh auth login",
		"gh status",
		"gh search repos x",
		"gh browse",
		"gh label list",
		"gh gist list",
		"gh config list",
		"gh alias set cp 'pr create'",
		"gh",
	]) {
		assert.deepEqual(scanCommand(text), [], text);
	}
});

test("gh --repo / -R in every spelling names the repository; PowerShell separators scan too", () => {
	const spellings = ["-R acme/platform", "--repo acme/platform", "--repo=acme/platform", "-Racme/platform", "-R https://github.com/acme/platform", "-R acme/platform.git", "-R acme/platform#12"];
	for (const spelling of spellings) {
		const [op] = scanCommand("gh pr merge 1 " + spelling);
		assert.equal(op.repo, "acme/platform", spelling);
	}
	const [inline] = scanCommand("gh repo delete -R acme/platform --yes");
	assert.equal(inline.repo, "acme/platform");
	assert.equal(inline.action, "admin");
	assert.deepEqual(brief("gh pr view; gh pr merge 1; gh release create v1").map((op) => op.action), ["merge", "release"]);
	assert.equal(scanCommand("gh pr create -t x -R")[0].repo, null, "a dangling -R reads nothing");
	assert.deepEqual(parseRepoRef("acme/platform"), "acme/platform");
	assert.deepEqual(parseRepoRef("https://github.com/acme/platform/"), "acme/platform");
	assert.equal(parseRepoRef("acme"), null);
	assert.equal(parseRepoRef("acme/platform/extra"), null);
	assert.equal(parseRepoRef(undefined), null);
	assert.equal(parseRepoRef("a b/c"), null);
});

/* ------------------------------------------------------------------ */
/* program text                                                        */
/* ------------------------------------------------------------------ */

test("scanCode flags literal git push and gh fragments in a program text", () => {
	const code = [
		"const { execSync } = await import('node:child_process');",
		'execSync("git push origin main");',
		'execSync("git push --force");',
		'execSync("gh pr merge 1 --squash");',
		'execSync("gh pr view");',
		'execSync("echo git pushed");',
	].join("\n");
	const found = scanCode(code);
	assert.deepEqual(
		found.map((op) => [op.tool, op.action, op.force]),
		[
			["gh", "merge", false],
			["git", "push", false],
			["git", "push", true],
		],
	);
	assert.deepEqual(scanCode("console.log('nothing')"), []);
});

/* ------------------------------------------------------------------ */
/* decisions                                                           */
/* ------------------------------------------------------------------ */

const ctx = { repo: "acme/platform", github: true, currentBranch: "feat", defaultBranch: "develop", protectedBranches: ["main", "master"] };

test("resolveAction maps a push to its operation once branches are known", () => {
	const push = (args, context) => resolveAction(scanCommand("git push " + args)[0], context);
	assert.equal(push("", ctx), "push");
	assert.equal(push("origin feat", ctx), "push");
	assert.equal(push("origin main", ctx), "protectedPush");
	assert.equal(push("origin HEAD:refs/heads/master", ctx), "protectedPush");
	assert.equal(push("origin HEAD:refs/heads/develop", ctx), "protectedPush", "the repository's default branch is protected even when unlisted");
	assert.equal(push("origin main", { ...ctx, currentBranch: "main" }), "protectedPush");
	assert.equal(push("", { ...ctx, currentBranch: "main" }), "protectedPush", "a bare push pushes the current branch");
	assert.equal(push("", { ...ctx, currentBranch: null }), "push", "an unknown current branch is treated as a plain push");
	assert.equal(push("--force origin feat", ctx), "forcePush");
	assert.equal(push("--force-with-lease origin feat", ctx), "forcePush");
	assert.equal(push("origin --delete feat", ctx), "forcePush");
	assert.equal(push("origin +feat:feat", ctx), "forcePush");
	assert.equal(push("origin v1.0", ctx), "push", "a bare version-looking word is a refspec, not a tag");
	assert.equal(push("origin v1.0 --tags", ctx), "release");
	assert.equal(push("origin refs/tags/v1", ctx), "release");
	assert.equal(push("--all", ctx), "protectedPush");
	assert.equal(push("--mirror", ctx), "protectedPush");
	assert.equal(push("--dry-run origin main", ctx), "read");
	assert.equal(resolveAction({ tool: "gh", action: "merge" }, ctx), "merge");
	assert.equal(resolveAction({ tool: "gh", action: "read" }, ctx), "read");
});

test("decide applies the default rule, repository overrides, and owner wildcards with bilingual reasons", () => {
	const policy = normalizePolicy({ repos: { "acme/platform": { push: "allow" }, "omega/*": { merge: "ask" } } });
	const push = (args, context, p = policy) => decide(p, scanCommand("git push " + args)[0], context);
	const allowed = push("origin feat", ctx);
	assert.equal(allowed.decision, "allow");
	assert.equal(allowed.source, "repo");
	assert.equal(allowed.action, "push");
	assert.equal(allowed.branch, "feat");
	assert.match(allowed.reason.zh, /该仓库的覆盖规则/);
	assert.match(allowed.reason.en, /this repository's override/);
	const denied = push("origin main", ctx);
	assert.equal(denied.decision, "deny");
	assert.equal(denied.source, "default", "the override sets only push, so protectedPush falls to the default");
	assert.match(denied.reason.zh, /GitHub 推送权限已拒绝「推送到受保护分支」（acme\/platform@main，默认规则=拒绝，门禁「需要允许」）/, "the note names the gate behind this operation's level, not the override's gate");
	assert.match(denied.reason.zh, /不要换写法重试/);
	assert.match(denied.reason.zh, /推送权限/);
	assert.match(denied.reason.en, /GitHub push policy denied push to a protected branch \(acme\/platform@main; the default rule = deny, gate "Ask first"\)/);
	const asked = decide(policy, scanCommand("gh pr create")[0], { ...ctx, repo: "omega/tool" });
	assert.equal(asked.decision, "ask");
	assert.equal(asked.source, "default", "omega/* sets only merge, so pullRequest comes from the default");
	assert.match(asked.reason.zh, /即将执行 GitHub 写操作「Pull Request 写操作」（omega\/tool）/);
	const merged = decide(policy, scanCommand("gh pr merge 1")[0], { ...ctx, repo: "omega/tool" });
	assert.equal(merged.decision, "ask");
	assert.equal(merged.source, "owner");
	const force = push("--force origin feat", ctx);
	assert.equal(force.decision, "deny");
	assert.match(force.reason.zh, /命令：git push --force origin feat/);
	assert.equal(decide(policy, scanCommand("git push origin main")[0], ctx).excerpt, "git push origin main");
});

test("decide handles unknown repositories, non-GitHub remotes, read-only calls, and unknown subcommands", () => {
	const unknown = decide(DEFAULT_POLICY, scanCommand("git push origin main")[0], { ...ctx, repo: null });
	assert.equal(unknown.decision, "deny");
	assert.equal(unknown.source, "default");
	assert.match(unknown.reason.zh, /未知仓库/);
	const askedUnknown = decide(DEFAULT_POLICY, scanCommand("git push")[0], { github: true, repo: null });
	assert.equal(askedUnknown.decision, "ask");
	assert.match(askedUnknown.reason.zh, /未能识别目标仓库，按默认规则处理/);
	const elsewhere = decide(DEFAULT_POLICY, scanCommand("git push origin main")[0], { ...ctx, github: false });
	assert.equal(elsewhere.decision, "allow");
	assert.equal(elsewhere.source, "out-of-scope");
	const read = decide(DEFAULT_POLICY, scanCommand("git push --dry-run")[0], ctx);
	assert.equal(read.decision, "allow");
	assert.equal(read.source, "read");
	const flagged = decide(DEFAULT_POLICY, scanCommand("gh someplugin do")[0], ctx);
	assert.equal(flagged.decision, "deny");
	assert.equal(flagged.unknownCommand, true);
	assert.equal(flagged.action, "admin");
	const disabled = decide(normalizePolicy({ enabled: false }), scanCommand("git push origin main")[0], ctx);
	assert.equal(disabled.decision, "deny", "decide itself ignores `enabled`; the gate reads it before calling");
});

test("a compound command yields one decision per operation and the gate can take the worst", () => {
	const found = scanCommand("cd app && git push origin feat && gh pr create --title x && gh pr merge 1");
	assert.deepEqual(found.map((op) => resolveAction(op, ctx)), ["push", "pullRequest", "merge"]);
	const worst = combineDecisions(found.map((op) => decide(DEFAULT_POLICY, op, { ...ctx, repo: "acme/platform" })));
	assert.equal(worst.action, "merge");
	assert.equal(worst.decision, "deny");
	assert.equal(found[0].dir, "app");
});

test("redact keeps credentials out of recorded excerpts", () => {
	assert.equal(redact("git push https://user:ghp_abcdefghijklmnopqrst@github.com/a/b"), "git push https://user:***@github.com/a/b");
	assert.equal(redact("curl -H 'Authorization: token ghp_abcdefghijklmnopqrst' https://api.github.com"), "curl -H 'Authorization: token ***' https://api.github.com");
	assert.equal(redact("export GITHUB_TOKEN=github_pat_abcdefghijklmnopqrst"), "export GITHUB_TOKEN=***");
	assert.equal(redact("git push https://github.com/octocat/dotfiles"), "git push https://github.com/octocat/dotfiles", "a URL without credentials is untouched");
	assert.equal(redact("ghp_short"), "ghp_short", "short fixture-like strings are not tokens");
	assert.equal(redact(null), "");
	assert.equal(scanCommand("git push https://user:ghp_abcdefghijklmnopqrst@github.com/octocat/dotfiles")[0].excerpt, "git push https://user:***@github.com/octocat/dotfiles");
	assert.equal(scanCode('execSync("gh api -H \'Authorization: token ghp_abcdefghijklmnopqrst\'")')[0].excerpt.includes("ghp_"), false);
});
