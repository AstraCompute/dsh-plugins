/**
 * dsh-github-explorer — push policy: model, command parsing, and decisions.
 *
 * Pure: no config, credentials, clock, or filesystem. The Host gate feeds
 * `scanCommand` the text of a shell tool call, resolves the repository and
 * branch around each parsed operation, and asks `decide` for one of three
 * levels — `allow`, `ask`, `deny` — per operation.
 *
 * Seven operations cover every way a shell command writes to GitHub:
 *   push           `git push` of a non-protected branch
 *   protectedPush  `git push` to main / master / the repository's default branch, or --all / --mirror
 *   forcePush      --force / -f / --force-with-lease / `+refspec` / deleting a remote ref
 *   pullRequest    `gh pr create|edit|comment|review|ready|close|reopen`
 *   merge          `gh pr merge`
 *   release        `gh release create|upload|delete|edit`, pushing tags
 *   admin          `gh repo|secret|variable|workflow|ruleset|gist|api` writes and any unrecognized `gh` subcommand
 */
import path from "node:path";

export const ACTIONS = Object.freeze(["push", "protectedPush", "forcePush", "pullRequest", "merge", "release", "admin"]);
export const LEVELS = Object.freeze(["allow", "ask", "deny"]);
export const POLICY_VERSION = 1;
export const DEFAULT_PROTECTED_BRANCHES = Object.freeze(["main", "master"]);

/** The shipped policy: ordinary pushes and pull requests ask, everything heavier is denied. */
export const DEFAULT_POLICY = Object.freeze({
	version: POLICY_VERSION,
	enabled: true,
	default: Object.freeze({ push: "ask", protectedPush: "deny", forcePush: "deny", pullRequest: "ask", merge: "deny", release: "deny", admin: "deny" }),
	repos: Object.freeze({}),
});

const allOf = (level) => Object.freeze(Object.fromEntries(ACTIONS.map((action) => [action, level])));

/**
 * The named gates a repository can be set to — the repo-first vocabulary the
 * page offers. Each gate expands to a complete rule; `custom` carries no
 * levels of its own and means "whatever the override sets per operation".
 */
export const GATES = Object.freeze([
	Object.freeze({ id: "open", zh: "放行", en: "Open", description: Object.freeze({ zh: "不询问：所有 GitHub 写操作直接允许", en: "No prompts: every GitHub write is allowed" }), levels: allOf("allow") }),
	Object.freeze({ id: "guarded", zh: "需要允许", en: "Ask first", description: Object.freeze({ zh: "推送与 PR 先询问；推默认分支、强推、合并、发版、管理拒绝", en: "Pushes and pull requests ask; protected pushes, force pushes, merges, releases, and admin are denied" }), levels: Object.freeze({ ...DEFAULT_POLICY.default }) }),
	Object.freeze({ id: "locked", zh: "禁止", en: "Locked", description: Object.freeze({ zh: "所有 GitHub 写操作拒绝", en: "Every GitHub write is denied" }), levels: allOf("deny") }),
	Object.freeze({ id: "custom", zh: "自定义", en: "Custom", description: Object.freeze({ zh: "逐项设置 7 类操作", en: "Set each of the seven operations" }), levels: null }),
]);
export const GATE_IDS = Object.freeze(GATES.map((gate) => gate.id));
const gateById = (id) => GATES.find((gate) => gate.id === id) ?? null;
/** The complete levels of a named gate, or null for `custom` / unknown ids. */
export const gateLevels = (id) => gateById(id)?.levels ?? null;
/** The gate whose levels equal a complete rule exactly, or `custom` when none does. */
export function matchingGate(levels) {
	for (const gate of GATES) if (gate.levels !== null && ACTIONS.every((action) => gate.levels[action] === levels?.[action])) return gate.id;
	return "custom";
}

export const ACTION_LABEL = Object.freeze({
	push: { zh: "推送分支", en: "push a branch" },
	protectedPush: { zh: "推送到受保护分支", en: "push to a protected branch" },
	forcePush: { zh: "强制推送或删除远端分支", en: "force-push or delete a remote branch" },
	pullRequest: { zh: "Pull Request 写操作", en: "write to a pull request" },
	merge: { zh: "合并 Pull Request", en: "merge a pull request" },
	release: { zh: "发布 Release 或推送标签", en: "publish a release or push tags" },
	admin: { zh: "仓库管理或 API 写操作", en: "repository administration or an API write" },
});

export const LEVEL_LABEL = Object.freeze({
	allow: { zh: "允许", en: "allow" },
	ask: { zh: "询问", en: "ask" },
	deny: { zh: "拒绝", en: "deny" },
});

const SEVERITY = { allow: 0, ask: 1, deny: 2 };
const REPO_KEY = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+|\*)$/;

/** A malformed policy; `code` is stable so the page can name the field. */
export class PolicyError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "PolicyError";
		this.code = code;
	}
}

/* ------------------------------------------------------------------ */
/* policy model                                                        */
/* ------------------------------------------------------------------ */

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function normalizeRule(raw, fallback, where) {
	const rule = {};
	for (const action of ACTIONS) {
		const level = raw[action] === undefined ? fallback[action] : raw[action];
		if (!LEVELS.includes(level)) throw new PolicyError("INVALID_LEVEL", where + "." + action + " must be one of " + LEVELS.join("/"));
		rule[action] = level;
	}
	return rule;
}

/**
 * Validate and complete a policy document. Missing fields take the shipped
 * defaults; repository keys are lowercased `owner/repo` or `owner/*`; an
 * override with no valid level is dropped so it cannot mask the default.
 */
export function normalizePolicy(value) {
	if (value === undefined || value === null) return normalizePolicy(DEFAULT_POLICY);
	if (!isPlainObject(value)) throw new PolicyError("INVALID_POLICY", "policy must be an object");
	const enabled = value.enabled === undefined ? DEFAULT_POLICY.enabled : value.enabled;
	if (typeof enabled !== "boolean") throw new PolicyError("INVALID_ENABLED", "enabled must be a boolean");
	const fallback = isPlainObject(DEFAULT_POLICY.default) ? DEFAULT_POLICY.default : {};
	const base = isPlainObject(value.default) ? value.default : {};
	const defaults = normalizeRule(base, fallback, "default");
	const repos = {};
	if (value.repos !== undefined && !isPlainObject(value.repos)) throw new PolicyError("INVALID_REPOS", "repos must be an object");
	for (const [key, raw] of Object.entries(value.repos ?? {})) {
		const lowered = String(key).trim().toLowerCase();
		if (!REPO_KEY.test(lowered)) throw new PolicyError("INVALID_REPO_KEY", "repos." + key + " must look like owner/repo or owner/*");
		if (!isPlainObject(raw)) throw new PolicyError("INVALID_REPO_RULE", "repos." + key + " must be an object");
		const rule = normalizeRule(raw, defaults, "repos." + lowered);
		// Keep the gate plus only the actions the override actually sets; the rest inherit.
		const override = {};
		if (raw.gate !== undefined) {
			// "default" keeps the repository listed while it follows the default gate.
			if (raw.gate !== "default" && !GATE_IDS.includes(raw.gate)) throw new PolicyError("INVALID_GATE", "repos." + key + ".gate must be one of " + [...GATE_IDS, "default"].join("/"));
			override.gate = raw.gate;
		}
		for (const action of ACTIONS) if (raw[action] !== undefined) override[action] = rule[action];
		if (Object.keys(override).length > 0) repos[lowered] = override;
	}
	return { version: POLICY_VERSION, enabled, default: defaults, repos };
}

/**
 * The rule a repository resolves to: its own override, then `owner/*`, then
 * the default; `rule` is always complete. `source` names the layer that set
 * anything; `sources[action]` names the layer each level actually came from,
 * so a message never credits a repository override for a level it never set.
 * `gate` is the gate behind the rule and `gates[action]` the gate behind each
 * level. An override with `gate: "default"` is a listed repository that
 * follows the default: it contributes nothing, so `owner/*` still applies.
 */
export function effectiveRule(policy, repo) {
	// The default rule is a gate too: name the preset it equals, or `custom`.
	const defaultGate = matchingGate(policy.default);
	const defaults = { rule: { ...policy.default }, source: "default", sources: Object.fromEntries(ACTIONS.map((action) => [action, "default"])), gate: defaultGate, gates: Object.fromEntries(ACTIONS.map((action) => [action, defaultGate])) };
	if (typeof repo !== "string" || repo === "") return defaults;
	const key = repo.toLowerCase();
	const own = policy.repos[key];
	const owner = policy.repos[key.split("/")[0] + "/*"];
	if (!isPlainObject(own) && !isPlainObject(owner)) return defaults;
	// A named gate expands to all seven levels; explicit levels on the same override win
	// over it. `gate: "default"` keeps the row listed but contributes nothing, so an
	// `owner/*` gate still applies to that repository.
	const expand = (override) => {
		if (!isPlainObject(override) || override.gate === "default") return {};
		const preset = override.gate !== undefined && override.gate !== "custom" ? gateLevels(override.gate) : null;
		const { gate: _named, ...levels } = override;
		return { ...(preset ?? {}), ...levels };
	};
	// The gate an override names: a preset, `custom` when it only carries levels, or nothing.
	const overrideGate = (override) => {
		if (!isPlainObject(override) || override.gate === "default") return null;
		if (override.gate !== undefined) return override.gate;
		return Object.keys(override).length > 0 ? "custom" : null;
	};
	const ownLevels = expand(own);
	const ownerLevels = expand(owner);
	const rule = { ...policy.default, ...ownerLevels, ...ownLevels };
	const sources = {};
	for (const action of ACTIONS) sources[action] = ownLevels[action] !== undefined ? "repo" : ownerLevels[action] !== undefined ? "owner" : "default";
	const ownGate = overrideGate(own);
	const ownerGate = overrideGate(owner);
	const gate = ownGate ?? ownerGate ?? defaultGate;
	const source = ACTIONS.some((action) => sources[action] === "repo") ? "repo" : ACTIONS.some((action) => sources[action] === "owner") ? "owner" : "default";
	// Per operation, the gate behind its level: an override's named gate, `custom` when it only carries levels, else the default's.
	const gates = {};
	for (const action of ACTIONS) gates[action] = sources[action] === "repo" ? ownGate : sources[action] === "owner" ? ownerGate : defaultGate;
	return { rule, source, sources, gate, gates };
}

/** The most severe of several decisions; the first one wins ties so the message names the first operation. */
export function combineDecisions(decisions) {
	let worst = null;
	for (const decision of decisions) {
		if (worst === null || SEVERITY[decision.decision] > SEVERITY[worst.decision]) worst = decision;
	}
	return worst;
}

/* ------------------------------------------------------------------ */
/* shell tokenizing                                                    */
/* ------------------------------------------------------------------ */

/**
 * Heredoc bodies are data, not commands: a commit message or PR body that
 * mentions `git push` must not read as one. Lines after `<<TAG`, `<<-TAG`,
 * or a quoted delimiter are dropped until a line holding only the tag; the
 * operator's own line stays. A quoted `"<< x"` inside a string is mistaken
 * for a heredoc and hides the rest of the text — the trade-off favours not
 * blocking documentation over scanning that rare remainder.
 */
export function stripHeredocs(text) {
	const lines = String(text ?? "").split("\n");
	const out = [];
	const pending = [];
	for (const line of lines) {
		if (pending.length > 0) {
			const trimmed = line.replace(/^\t+/, "").replace(/\s+$/, "");
			if (trimmed === pending[0]) pending.shift();
			continue;
		}
		out.push(line);
		const operator = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g;
		for (const match of line.matchAll(operator)) pending.push(match[2]);
	}
	return out.join("\n");
}

/**
 * Quote-aware tokenizer for a POSIX-ish shell line. Produces `word` tokens
 * (quotes removed) and `op` tokens for `;`, `&&`, `||`, `|`, `&`, `(`, `)`,
 * backticks, and newlines. `$(...)` opens a group so the inner command is
 * scanned too. PowerShell's `;` and `|` separators are covered by the same
 * operators; its backtick escape is read as a word character, which only
 * makes the following token longer and never hides a command word.
 */
export function tokenize(text) {
	const source = stripHeredocs(text);
	const tokens = [];
	let word = "";
	let has = false;
	let quoted = false;
	const pushWord = () => {
		if (has) tokens.push({ type: "word", value: word, quoted });
		word = "";
		has = false;
		quoted = false;
	};
	const pushOp = (op) => {
		pushWord();
		tokens.push({ type: "op", value: op });
	};
	let i = 0;
	while (i < source.length) {
		const c = source[i];
		if (c === "'") {
			const end = source.indexOf("'", i + 1);
			word += end === -1 ? source.slice(i + 1) : source.slice(i + 1, end);
			has = true;
			quoted = true;
			i = end === -1 ? source.length : end + 1;
			continue;
		}
		if (c === '"') {
			i += 1;
			has = true;
			quoted = true;
			while (i < source.length && source[i] !== '"') {
				if (source[i] === "\\" && i + 1 < source.length && /[$`"\\\n]/.test(source[i + 1])) {
					word += source[i + 1];
					i += 2;
					continue;
				}
				word += source[i];
				i += 1;
			}
			i += 1;
			continue;
		}
		if (c === "\\") {
			if (i + 1 < source.length) {
				word += source[i + 1];
				has = true;
				i += 2;
			} else i += 1;
			continue;
		}
		if (c === "#" && !has) {
			const end = source.indexOf("\n", i);
			i = end === -1 ? source.length : end;
			continue;
		}
		if (c === "\n") {
			pushOp(";");
			i += 1;
			continue;
		}
		if (/\s/.test(c)) {
			pushWord();
			i += 1;
			continue;
		}
		if (c === ";") {
			pushOp(";");
			i += 1;
			continue;
		}
		if (c === "&") {
			if (source[i + 1] === "&") {
				pushOp("&&");
				i += 2;
			} else {
				pushOp("&");
				i += 1;
			}
			continue;
		}
		if (c === "|") {
			if (source[i + 1] === "|") {
				pushOp("||");
				i += 2;
			} else {
				pushOp("|");
				i += 1;
			}
			continue;
		}
		if (c === "(" || c === ")" || c === "`") {
			pushOp(c);
			i += 1;
			continue;
		}
		if (c === "$" && source[i + 1] === "(") {
			pushOp("(");
			i += 2;
			continue;
		}
		word += c;
		has = true;
		i += 1;
	}
	pushWord();
	return tokens;
}

/** Simple commands of one shell text, in order: each is the word list between operators. */
export function splitCommands(text) {
	const commands = [];
	let words = [];
	for (const token of tokenize(text)) {
		if (token.type === "op") {
			if (words.length > 0) commands.push({ words });
			words = [];
			continue;
		}
		words.push(token.value);
	}
	if (words.length > 0) commands.push({ words });
	return commands;
}

/* ------------------------------------------------------------------ */
/* git push                                                            */
/* ------------------------------------------------------------------ */

const SHORT_FLAGS = { f: "force", d: "delete", n: "dryRun", u: "upstream", q: "quiet", v: "verbose", a: "all", t: "tags", m: "mirror" };

/** `git push …` words after `push` → the operation they describe (not yet classified). */
export function parseGitPush(args, base = {}) {
	const op = {
		tool: "git",
		action: "push",
		excerpt: base.excerpt ?? "",
		repo: null,
		remote: null,
		branch: base.branch ?? null,
		tag: false,
		force: false,
		delete: false,
		all: false,
		dryRun: false,
		dir: base.dir ?? null,
		unknown: false,
		flags: [],
	};
	const positional = [];
	let i = 0;
	const takeValue = (flag) => {
		i += 1;
		return args[i];
	};
	while (i < args.length) {
		const arg = args[i];
		if (arg === "--") {
			positional.push(...args.slice(i + 1));
			break;
		}
		if (arg.startsWith("--")) {
			const [name, ...rest] = arg.slice(2).split("=");
			const inline = rest.length > 0 ? rest.join("=") : undefined;
			switch (name) {
				case "force":
					op.force = true;
					op.flags.push(arg);
					break;
				case "force-with-lease":
				case "force-if-includes":
					op.force = true;
					op.flags.push("--" + name);
					break;
				case "delete":
					op.delete = true;
					op.flags.push("--delete");
					break;
				case "dry-run":
					op.dryRun = true;
					break;
				case "all":
				case "mirror":
				case "branches":
					op.all = true;
					op.flags.push("--" + name);
					break;
				case "tags":
					op.tag = true;
					op.flags.push("--tags");
					break;
				case "set-upstream":
				case "quiet":
				case "verbose":
				case "porcelain":
				case "atomic":
				case "no-verify":
				case "follow-tags":
				case "thin":
				case "no-thin":
				case "progress":
				case "no-progress":
					break;
				case "receive-pack":
				case "exec":
				case "push-option":
				case "repo":
				case "server":
				case "signed":
					if (inline === undefined) i += 1;
					break;
				default:
					// Unknown long flags never carry a refspec; skip their value when one follows a non-refspec word.
					if (inline === undefined && i + 1 < args.length && !args[i + 1].startsWith("-") && args[i + 1].includes("=")) i += 1;
			}
			i += 1;
			continue;
		}
		if (arg.startsWith("-") && arg.length > 1) {
			for (const ch of arg.slice(1)) {
				if (ch === "C") {
					op.dir = takeValue(ch);
					break;
				}
				const flag = SHORT_FLAGS[ch];
				if (flag === "force") op.force = true;
				else if (flag === "delete") op.delete = true;
				else if (flag === "dryRun") op.dryRun = true;
				else if (flag === "all" || flag === "mirror") op.all = true;
				else if (flag === "tags") op.tag = true;
				if (flag !== undefined) op.flags.push("-" + ch);
			}
			i += 1;
			continue;
		}
		positional.push(arg);
		i += 1;
	}
	// Positionals: [remote] refspec… — a lone well-known remote name is a remote, otherwise a refspec.
	let refspecs = positional;
	if (positional.length > 0) {
		const first = positional[0];
		if (positional.length > 1 || first === "origin" || first === "upstream") {
			op.remote = first;
			refspecs = positional.slice(1);
		}
	}
	const branches = [];
	for (const spec of refspecs) {
		let text = spec;
		if (text.startsWith("+")) {
			op.force = true;
			text = text.slice(1);
		}
		if (text === "" || text === ":") {
			op.delete = true;
			continue;
		}
		const colon = text.indexOf(":");
		const src = colon === -1 ? text : text.slice(0, colon);
		const dst = colon === -1 ? null : text.slice(colon + 1);
		if (src.startsWith("refs/tags/") || (dst ?? "").startsWith("refs/tags/")) op.tag = true;
		if (dst === "" || (colon !== -1 && src === "")) op.delete = true;
		const branch = (dst ?? src).replace(/^refs\/heads\//, "");
		if (branch !== "HEAD" && branch !== "" && !branch.startsWith("refs/")) branches.push(branch);
		else if (branch === "HEAD" && dst === null) branches.push(null);
	}
	// `git push --delete main release` names branches directly.
	if (op.delete && branches.length === 0) for (const spec of refspecs) branches.push(spec.replace(/^refs\/heads\//, ""));
	// With `--tags` or a refs/tags refspec the push is a release; bare words then name tags, not branches.
	if (op.tag) branches.length = 0;
	op.branch = branches.length > 0 ? branches[0] : null;
	op.branches = branches;
	return op;
}

/* ------------------------------------------------------------------ */
/* gh                                                                  */
/* ------------------------------------------------------------------ */

const GH_READ_GROUPS = new Set(["auth", "config", "status", "search", "browse", "alias", "extension", "completion", "help", "environment", "hosts", "gpg-key", "ssh-key", "codespace", "issue"]);
const GH_WRITE = {
	pr: { create: "pullRequest", edit: "pullRequest", comment: "pullRequest", review: "pullRequest", ready: "pullRequest", close: "pullRequest", reopen: "pullRequest", merge: "merge", squash: "merge", rebase: "merge" },
	release: { create: "release", upload: "release", delete: "release", edit: "release" },
	repo: { delete: "admin", rename: "admin", edit: "admin", archive: "admin", unarchive: "admin", transfer: "admin", sync: "admin", create: "admin", fork: "admin" },
	secret: { set: "admin", delete: "admin", remove: "admin" },
	variable: { set: "admin", delete: "admin", remove: "admin" },
	workflow: { run: "admin", disable: "admin", enable: "admin", "disable-all": "admin", "enable-all": "admin" },
	run: { cancel: "admin", rerun: "admin", watch: "read", view: "read", list: "read", download: "read" },
	label: { create: "admin", edit: "admin", delete: "admin", clone: "admin" },
	gist: { create: "admin", edit: "admin", delete: "admin" },
	ruleset: { "*": "admin" },
	project: { "*": "admin" },
	milestone: { "*": "admin" },
	branch: { "*": "admin" },
};
const GH_READ_VERBS = new Set(["view", "list", "diff", "checks", "status", "download", "clone", "gitremote", "set-default", "item-list", "field-list", "help"]);

/** `gh …` words after `gh` → the operation, or `null` for a read-only invocation. */
export function parseGh(args, base = {}) {
	const op = {
		tool: "gh",
		action: "read",
		excerpt: base.excerpt ?? "",
		repo: null,
		remote: null,
		branch: null,
		tag: false,
		force: false,
		delete: false,
		all: false,
		dryRun: false,
		dir: base.dir ?? null,
		unknown: false,
		flags: [],
		subcommand: null,
	};
	let method = "GET";
	let i = 0;
	const group = [];
	while (i < args.length) {
		const arg = args[i];
		if (arg === "--repo" || arg === "-R" || arg === "--repo-name") {
			op.repo = parseRepoRef(args[i + 1]);
			i += 2;
			continue;
		}
		if (arg.startsWith("--repo=") || arg.startsWith("-R") && arg.length > 2 && !arg.startsWith("--")) {
			op.repo = parseRepoRef(arg.slice(arg.indexOf("=") + 1).replace(/^-R/, ""));
			i += 1;
			continue;
		}
		if (arg === "--method" || arg === "-X") {
			method = String(args[i + 1] ?? "GET").toUpperCase();
			i += 2;
			continue;
		}
		if (arg.startsWith("--method=")) {
			method = arg.slice(9).toUpperCase();
			i += 1;
			continue;
		}
		if (arg.startsWith("-")) {
			if (["--hostname", "-t", "--token", "-p", "--profile", "--jq", "--template", "-f", "--field", "-F", "--raw-field", "--input"].includes(arg)) i += 2;
			else i += 1;
			continue;
		}
		group.push(arg);
		i += 1;
	}
	if (group.length === 0) return null;
	const [name, sub, ...rest] = group;
	op.subcommand = [name, sub].filter(Boolean).join(" ");
	if (GH_READ_GROUPS.has(name)) return null;
	if (name === "api") {
		// `graphql` and `--input` are POST even without -X; a bare endpoint path is a GET.
		const implicitWrite = group[1] === "graphql" || args.some((arg) => arg === "--input" || arg.startsWith("--input="));
		if ((method === "GET" || method === "HEAD") && !implicitWrite) return null;
		op.action = "admin";
		op.flags.push("-X " + (implicitWrite ? "POST" : method));
		return op;
	}
	const verbs = GH_WRITE[name];
	if (verbs === undefined) {
		op.action = "admin";
		op.unknown = true;
		return op;
	}
	const verb = sub ?? "";
	const action = verbs[verb] ?? (verb !== "" && verbs["*"] !== undefined ? verbs["*"] : GH_READ_VERBS.has(verb) ? "read" : undefined);
	if (action === undefined || action === "read") return null;
	op.action = action;
	return op;
}

/**
 * Credentials that ride a command line never reach the decision log: the
 * password of a `scheme://user:pass@host` URL and GitHub token prefixes
 * become `***`.
 */
export function redact(text) {
	return String(text ?? "")
		.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)[^@\s/]+@/gi, "$1***@")
		.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g, "***");
}

/** `owner/repo`, `https://host/owner/repo(.git)`, `owner/repo#1` → `owner/repo` or null. */
export function parseRepoRef(value) {
	if (typeof value !== "string") return null;
	let text = value.trim();
	if (text === "") return null;
	const hash = text.indexOf("#");
	if (hash !== -1) text = text.slice(0, hash);
	const scheme = /^https?:\/\/[^/]+\/(.+)$/i.exec(text);
	if (scheme) text = scheme[1];
	text = text.replace(/\.git$/i, "").replace(/\/+$/, "");
	const parts = text.split("/").filter(Boolean);
	if (parts.length !== 2) return null;
	if (!/^[A-Za-z0-9_.-]+$/.test(parts[0]) || !/^[A-Za-z0-9_.-]+$/.test(parts[1])) return null;
	return parts[0] + "/" + parts[1];
}

/* ------------------------------------------------------------------ */
/* command scanning                                                    */
/* ------------------------------------------------------------------ */

const PREFIX_WORDS = new Set(["sudo", "command", "exec", "time", "nohup", "builtin", "nice", "env", "xargs"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "ash"]);
const baseName = (word) => word.slice(word.lastIndexOf("/") + 1);

/** Words with `sudo`/`env VAR=…`/`time`/`command` prefixes removed. */
function stripPrefixes(words) {
	let w = words;
	while (w.length > 0) {
		const head = baseName(w[0]);
		if (head === "env" || head === "xargs") {
			w = w.slice(1);
			while (w.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) w = w.slice(1);
			continue;
		}
		if (PREFIX_WORDS.has(head)) {
			w = w.slice(1);
			continue;
		}
		return w;
	}
	return w;
}

/** Short-option clusters of a shell invocation: `-c`, `-lc`, `-xc`; the script follows. */
function shellScript(words) {
	let i = 1;
	for (; i < words.length; i += 1) {
		const word = words[i];
		if (word === "-c" || word === "--command") return words[i + 1] ?? null;
		if (word.startsWith("-") && !word.startsWith("--")) {
			if (word.includes("c")) return words[i + 1] ?? null;
			continue;
		}
		// A long option may take the next word as its value; stop rather than guess.
		if (word.startsWith("--")) return word.includes("=") ? shellScript([words[0], ...words.slice(i + 1)]) : null;
		break;
	}
	return null;
}

/**
 * The GitHub-writing operations a shell text would run, in order.
 * `state.dir` carries the `cd` chain across commands so `cd ../other && git push`
 * resolves the other repository; `git -C` sets `dir` for that call alone.
 */
export function scanCommand(text, state = { dir: null }) {
	const out = [];
	for (const { words } of splitCommands(text)) {
		if (words.length === 0) continue;
		const w = stripPrefixes(words);
		if (w.length === 0) continue;
		const head = baseName(w[0]);
		const excerpt = redact(w.join(" ")).slice(0, 200);
		if (head === "cd") {
			const target = w[1] ?? "~";
			if (target === "-") state.dir = null;
			else if (target.startsWith("~")) state.dir = target;
			else if (path.isAbsolute(target)) state.dir = path.normalize(target);
			else state.dir = path.normalize(state.dir ? path.join(state.dir, target) : target);
			continue;
		}
		if (SHELLS.has(head)) {
			const script = shellScript(w);
			if (typeof script === "string") out.push(...scanCommand(script, state));
			continue;
		}
		if (head === "eval") {
			out.push(...scanCommand(w.slice(1).join(" "), state));
			continue;
		}
		if (head === "git") {
			let rest = w.slice(1);
			let dir = state.dir;
			while (rest.length > 0 && rest[0].startsWith("-")) {
				if (rest[0] === "-C") {
					dir = rest[1];
					rest = rest.slice(2);
					continue;
				}
				if (rest[0] === "-c") {
					rest = rest.slice(2);
					continue;
				}
				rest = rest.slice(1);
			}
			if (rest[0] !== "push") continue;
			out.push(parseGitPush(rest.slice(1), { excerpt, dir, branch: null }));
			continue;
		}
		if (head === "gh") {
			const op = parseGh(w.slice(1), { excerpt, dir: state.dir });
			if (op !== null) out.push(op);
		}
	}
	return out;
}

const CODE_PATTERNS = [
	[/\bgh\s+pr\s+(?:merge|squash|rebase)\b/gi, "merge"],
	[/\bgh\s+release\s+(?:create|upload|delete|edit)\b/gi, "release"],
	[/\bgh\s+(?:repo\s+(?:delete|rename|edit|archive|unarchive|transfer|sync|create|fork)|api|secret\s+(?:set|delete|remove)|variable\s+(?:set|delete|remove)|workflow\s+(?:run|disable|enable)|gist\s+(?:create|edit|delete)|ruleset|label\s+(?:create|edit|delete|clone))\b/gi, "admin"],
	[/\bgh\s+pr\s+(?:create|edit|comment|review|ready|close|reopen)\b/gi, "pullRequest"],
];

/**
 * Best-effort scan of a program text (`cua_run_code`) that may spawn a shell:
 * literal `git push` / `gh …` fragments become operations with an unknown
 * repository and branch. A deliberate obfuscation defeats this; it exists to
 * catch the plain case, not to be a security boundary.
 */
export function scanCode(text) {
	const source = String(text ?? "");
	const out = [];
	for (const [pattern, action] of CODE_PATTERNS) {
		for (const match of source.matchAll(pattern)) {
			out.push({
				tool: "gh",
				action,
				excerpt: redact(match[0]).slice(0, 200),
				repo: null,
				remote: null,
				branch: null,
				tag: action === "release",
				force: false,
				delete: false,
				all: false,
				dryRun: false,
				dir: null,
				unknown: false,
				flags: [],
				subcommand: null,
			});
		}
	}
	for (const match of source.matchAll(/\bgit\s+(?:-C\s+\S+\s+)?push\b([^\n"'`;|&)]*)/gi)) {
		const tail = match[1] ?? "";
		out.push({
			tool: "git",
			action: "push",
			excerpt: redact(match[0]).slice(0, 200),
			repo: null,
			remote: null,
			branch: null,
			tag: /--tags\b|\brefs\/tags\//.test(tail),
			force: /(?:^|\s)(?:-f|--force|--force-with-lease|--force-if-includes)(?:\s|=|$)|^\s*\+/.test(tail),
			delete: /(?:^|\s)(?:-d|--delete)(?:\s|=|$)/.test(tail),
			all: /(?:^|\s)(?:--all|--mirror|-a)(?:\s|=|$)/.test(tail),
			dryRun: /(?:^|\s)(?:-n|--dry-run)(?:\s|=|$)/.test(tail),
			dir: null,
			unknown: false,
			flags: [],
		});
	}
	return out;
}

/* ------------------------------------------------------------------ */
/* decisions                                                           */
/* ------------------------------------------------------------------ */

const stripHeads = (branch) => String(branch ?? "").replace(/^refs\/heads\//, "");

/** The operation a `git push` performs once the repository's branches are known. */
export function resolveAction(op, context = {}) {
	if (op.tool !== "git") return op.action;
	if (op.dryRun) return "read";
	if (op.delete || op.force) return "forcePush";
	if (op.tag) return "release";
	if (op.all) return "protectedPush";
	const branch = stripHeads(op.branch) || stripHeads(context.currentBranch);
	if (branch === "") return "push";
	const protectedBranches = Array.isArray(context.protectedBranches) ? context.protectedBranches.map(stripHeads) : [...DEFAULT_PROTECTED_BRANCHES];
	if (protectedBranches.includes(branch) || (context.defaultBranch && stripHeads(context.defaultBranch) === branch)) return "protectedPush";
	return "push";
}

function describe({ decision, action, level, source, repo, branch, op, gate, unresolved }) {
	const label = ACTION_LABEL[action] ?? { zh: action, en: action };
	const target = repo ? repo + (branch ? "@" + branch : "") : "未知仓库" + (branch ? "@" + branch : "");
	const targetEn = repo ? target : "unknown repository" + (branch ? "@" + branch : "");
	const via = source === "repo" ? "该仓库的覆盖规则" : source === "owner" ? "所属组织的覆盖规则" : "默认规则";
	const viaEn = source === "repo" ? "this repository's override" : source === "owner" ? "the organization override" : "the default rule";
	const named = gate && gate !== "custom" ? gateById(gate) : null;
	const gateNote = named ? "，门禁「" + named.zh + "」" : "";
	const gateNoteEn = named ? ", gate " + JSON.stringify(named.en) : "";
	const excerpt = op?.excerpt ? "命令：" + op.excerpt : "";
	const excerptEn = op?.excerpt ? "Command: " + op.excerpt : "";
	if (decision === "deny") {
		return {
			zh: `GitHub 推送权限已拒绝「${label.zh}」（${target}，${via}=${LEVEL_LABEL[level ?? "deny"].zh}${gateNote}）。${excerpt} 不要换写法重试；如需放行，请用户在左侧栏 GitHub 面板 →「推送权限」里调整该仓库的门禁或默认规则，或由用户手动执行。`,
			en: `GitHub push policy denied ${label.en} (${targetEn}; ${viaEn} = ${LEVEL_LABEL[level ?? "deny"].en}${gateNoteEn}). ${excerptEn} Do not retry another way; to permit it, ask the user to change the repository's gate or the default rule in the GitHub panel → Push policy, or to run it themselves.`,
		};
	}
	if (decision === "ask") {
		const note = unresolved ? "未能识别目标仓库，按默认规则处理。" : "";
		const noteEn = unresolved ? "The target repository could not be identified, so the default rule applies." : "";
		return {
			zh: `DSH 即将执行 GitHub 写操作「${label.zh}」（${target}）。${excerpt} ${note}请确认是否放行。`,
			en: `DSH is about to ${label.en} (${targetEn}). ${excerptEn} ${noteEn}Allow it?`,
		};
	}
	return { zh: `按${via}放行（${LEVEL_LABEL[level ?? "allow"].zh}${gateNote}）。`, en: `Allowed by ${viaEn} (${LEVEL_LABEL[level ?? "allow"].en}${gateNoteEn}).` };
}

/**
 * One operation against one policy.
 * @param op - an item of `scanCommand` / `scanCode`.
 * @param context - `{ repo, github, currentBranch, defaultBranch, protectedBranches }`;
 *   `repo` is `owner/repo` or null, `github` is false for a resolved non-GitHub remote.
 */
export function decide(policy, op, context = {}) {
	const repo = typeof context.repo === "string" && context.repo !== "" ? context.repo : null;
	const branch = op.tool === "git" ? stripHeads(op.branch) || stripHeads(context.currentBranch) || null : op.branch ?? null;
	const action = resolveAction(op, context);
	const base = { action, repo, branch, tool: op.tool, excerpt: op.excerpt, unknownCommand: op.unknown === true };
	if (action === "read") return { ...base, decision: "allow", level: "allow", source: "read", reason: { zh: "只读操作。", en: "Read-only operation." } };
	if (context.github === false) return { ...base, decision: "allow", level: "allow", source: "out-of-scope", reason: { zh: "远程不是 GitHub，不在本策略范围内。", en: "The remote is not GitHub; outside this policy." } };
	const { rule, sources, gate, gates } = effectiveRule(policy, repo);
	const level = rule[action];
	const decision = level;
	const source = sources[action];
	return {
		...base,
		decision,
		level,
		source,
		gate,
		gateOfAction: gates[action],
		reason: describe({ decision, action, level, source, repo, branch, op, gate: gates[action], unresolved: repo === null }),
	};
}
