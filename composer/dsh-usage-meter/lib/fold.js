/**
 * dsh-usage-meter — pure folds shared by the live `session/event` listener
 * (index.js) and the history scan (history.js). No Node, no DSH imports.
 *
 * The per-step timing mirrors the shipped `sessionStats` projection
 * (dsh-session-stats): first token = first non-empty text/reasoning/tool-call
 * delta of the attempt stream, decode = first token → `assistant/message`.
 * The peak record is a *per-step* figure (one request), whereas the shipped
 * activity pill shows the whole-session aggregate.
 */

/* ---------------------------------------------------------------- */
/* stream reading                                                    */
/* ---------------------------------------------------------------- */

/** Whether one stream chunk carries the model's first output token (dsh-llm isTokenDelta). */
export function isTokenDelta(chunk) {
	if (!chunk || typeof chunk !== "object") return false;
	if (chunk.type === "text-delta" || chunk.type === "reasoning-delta") return chunk.text !== "";
	if (chunk.type === "tool-call-delta") return chunk.argumentsDelta !== "" || chunk.name !== undefined;
	return false;
}

/**
 * Time of the first token in one compact stream, or null when it carries none.
 * Mirrors dsh-llm `assistantStreamFirstTokenTime`: raw `chunk` records read
 * `time`; packed runs reconstruct member times from `time0` + `dt`.
 * @param stream - compact records of one durable Assistant settlement.
 * @returns epoch milliseconds, or null.
 */
export function firstTokenTimeOf(stream) {
	if (!Array.isArray(stream)) return null;
	for (const record of stream) {
		if (!record || typeof record !== "object") continue;
		if (record.type === "chunk") {
			if (isTokenDelta(record.chunk)) return record.time;
			continue;
		}
		if (record.type === "tool-call-chunks" && record.name !== undefined) return record.time0;
		const fragments = record.type === "tool-call-chunks" ? record.args : record.texts;
		if (!Array.isArray(fragments)) continue;
		let time = record.time0;
		for (let index = 0; index < fragments.length; index += 1) {
			if (index > 0) time += record.dt?.[index - 1] ?? 0;
			if (fragments[index] !== "") return time;
		}
	}
	return null;
}

/* ---------------------------------------------------------------- */
/* usage                                                             */
/* ---------------------------------------------------------------- */

function nonNegative(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Normalized usage buckets of one `assistant/message`, or null when unreported.
 * `inputTokens` is the provider's uncached prompt count (same reading as
 * dsh-token-meter's `uncachedInputTokens`).
 * @param usage - the event's optional usage record.
 */
export function usageBuckets(usage) {
	if (typeof usage !== "object" || usage === null) return null;
	const input = nonNegative(usage.inputTokens);
	const output = nonNegative(usage.outputTokens);
	if (input === null && output === null) return null;
	return {
		inputTokens: input ?? 0,
		outputTokens: output ?? 0,
		cacheReadTokens: nonNegative(usage.cacheReadTokens) ?? 0,
		cacheWriteTokens: nonNegative(usage.cacheWriteTokens) ?? 0,
	};
}

/** Add usage buckets into an accumulator (mutates `target`). */
export function addBuckets(target, usage) {
	target.inputTokens += usage.inputTokens;
	target.outputTokens += usage.outputTokens;
	target.cacheReadTokens += usage.cacheReadTokens;
	target.cacheWriteTokens += usage.cacheWriteTokens;
	return target;
}

/** Billed total: every prompt-side bucket plus output (the shipped usage pill's aggregate). */
export function totalTokens(buckets) {
	return buckets.inputTokens + buckets.outputTokens + buckets.cacheReadTokens + buckets.cacheWriteTokens;
}

export function emptyBuckets() {
	return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
}

/* ---------------------------------------------------------------- */
/* step fold                                                         */
/* ---------------------------------------------------------------- */

const NOTHING = Object.freeze({ timed: null, usage: null });

/**
 * Fold one session event into the open-step state.
 *
 * State is `{ turn, step, startTime, firstTokenTime }` while a step is open,
 * else null. The result carries:
 * - `state`   — the next open-step state (same reference when unchanged).
 * - `timed`   — per-step timing once an `assistant/message` closes its step
 *               with a known first token and a reported output count.
 * - `usage`   — the message's usage buckets, when reported.
 * @param state - current open-step state (or null).
 * @param event - a SessionEvent.
 */
export function foldStep(state, event) {
	const type = event?.type;
	const data = event?.data ?? {};
	const matches = state !== null && state.turn === data.turn && state.step === data.step;
	switch (type) {
		case "step/start":
			return { state: { turn: data.turn, step: data.step, startTime: event.time, firstTokenTime: null }, timed: null, usage: null };
		case "llm/retry-started": {
			if (!matches || state.firstTokenTime === null) return { state, ...NOTHING };
			// The retried attempt restarts the stream: time decode from ITS first token.
			return { state: { ...state, firstTokenTime: null }, timed: null, usage: null };
		}
		case "assistant/attempt": {
			if (!matches || state.firstTokenTime !== null) return { state, ...NOTHING };
			const first = firstTokenTimeOf(data.stream);
			if (first === null) return { state, ...NOTHING };
			return { state: { ...state, firstTokenTime: first }, timed: null, usage: null };
		}
		case "assistant/message": {
			const usage = usageBuckets(data.usage);
			const source = data.message?.source;
			const from = {
				model: typeof source?.model === "string" && source.model !== "" ? source.model : null,
				provider: typeof source?.provider === "string" && source.provider !== "" ? source.provider : null,
			};
			if (!matches) return { state, timed: null, usage, ...from };
			const first = state.firstTokenTime ?? firstTokenTimeOf(data.stream);
			let timed = null;
			if (first !== null && usage !== null && usage.outputTokens > 0) {
				const decodeMs = Math.max(0, event.time - first);
				timed = {
					outputTokens: usage.outputTokens,
					decodeMs,
					tps: decodeMs > 0 ? usage.outputTokens / (decodeMs / 1000) : null,
					at: event.time,
					turn: data.turn,
					step: data.step,
					provider: typeof source?.provider === "string" ? source.provider : null,
					model: typeof source?.model === "string" ? source.model : null,
				};
			}
			return { state: null, timed, usage, ...from };
		}
		case "step/end":
			return matches ? { state: null, timed: null, usage: null } : { state, ...NOTHING };
		default:
			return { state, ...NOTHING };
	}
}

/**
 * Whether a timed step qualifies for the peak record. Short replies make a
 * per-step rate meaningless (1 token in 5 ms reads as 200 tok/s), so a
 * candidate needs a real decode span and a real output.
 * @param timed - a fold result's `timed`.
 * @param limits - `{ peakMinTokens, peakMinDecodeMs }`.
 */
export function qualifiesForPeak(timed, limits) {
	if (timed === null || timed.tps === null || !Number.isFinite(timed.tps)) return false;
	return timed.outputTokens >= limits.peakMinTokens && timed.decodeMs >= limits.peakMinDecodeMs;
}

/** Whether `candidate` beats the current peak record. */
export function isBetterPeak(candidate, current) {
	if (current === null || current === undefined) return true;
	return candidate.tps > current.tps;
}

/** Durable record shape of one peak step. */
export function toPeak(timed, sessionId) {
	return {
		tps: timed.tps,
		outputTokens: timed.outputTokens,
		decodeMs: timed.decodeMs,
		at: timed.at,
		turn: timed.turn,
		step: timed.step,
		provider: timed.provider,
		model: timed.model,
		sessionId: sessionId ?? null,
	};
}

/* ---------------------------------------------------------------- */
/* records                                                           */
/* ---------------------------------------------------------------- */

/**
 * Per-session record. `throughSeq` is an EXCLUSIVE watermark: events with
 * `seq < throughSeq` are already folded into the project (live counting and
 * the history scan both skip them and only ever raise it), so a scan never
 * double counts what live counting saw, and vice versa.
 */
export function emptySessionRecord(cwd) {
	return { cwd: cwd ?? null, throughSeq: 0, steps: 0, timedSteps: 0, decodeMs: 0, decodeTokens: 0, requests: 0, peak: null, createdAt: null, updatedAt: null };
}

export function emptyProject() {
	return { ...emptyBuckets(), requests: 0, sessions: {}, firstAt: null, lastAt: null, scannedAt: null };
}

/** Accumulate one usage sample into a project record (mutates `project`). */
export function addProjectUsage(project, usage, at, sessionId) {
	addBuckets(project, usage);
	project.requests += 1;
	if (typeof sessionId === "string" && sessionId !== "") project.sessions[sessionId] = true;
	if (project.firstAt === null || (typeof at === "number" && at < project.firstAt)) project.firstAt = at ?? null;
	if (typeof at === "number" && (project.lastAt === null || at > project.lastAt)) project.lastAt = at;
	return project;
}

/* ---------------------------------------------------------------- */
/* daily × model totals (all providers, from session usage events)   */
/* ---------------------------------------------------------------- */

/** "YYYY-MM-DD" of an epoch in Asia/Shanghai (the calendar the panel shows). */
export function dayKeyOf(ms) {
	const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
	const get = (type) => parts.find((part) => part.type === type)?.value ?? "01";
	return get("year") + "-" + get("month") + "-" + get("day");
}

/** Stable key of one model of one provider: "provider/model" (provider may be absent). */
export function modelKeyOf(model, provider) {
	const name = typeof model === "string" && model !== "" ? model : "unknown";
	return typeof provider === "string" && provider !== "" ? provider + "/" + name : name;
}

/**
 * Accumulate one assistant/message's usage into `daily[day][modelKey]`
 * (mutates `daily`). Every model of every provider the session log carries
 * lands here, so the daily view covers DSH's whole usage rather than one plan.
 */
export function addDailyUsage(daily, usage, time, model, provider) {
	if (!usage || !(typeof time === "number" && Number.isFinite(time))) return daily;
	const day = dayKeyOf(time);
	const key = modelKeyOf(model, provider);
	const bucket = daily[day] ?? (daily[day] = {});
	bucket[key] = addBuckets(bucket[key] ?? emptyBuckets(), usage);
	return daily;
}

/* ---------------------------------------------------------------- */
/* storage layout                                                    */
/* ---------------------------------------------------------------- */

/**
 * Session-persistence project directory for one cwd, as the shipped JSONL
 * backend names it: the leading separator is dropped, every other separator
 * becomes `-`, every non-ASCII code point becomes `~HEX`, and `--` is added
 * on each side: `/a/b` → `--a-b--`. Used only to DISCOVER stored session
 * ids; their logs are read through the official
 * `sessionData.open(id, { mode: 'read' })`.
 * @param cwd - a session header cwd.
 */
/**
 * The shipped JSONL persistence project directory name for a cwd
 * (mirrors `projectKey` in @deepseek-ai/dsh-session-persistence-jsonl):
 * separators and `:` become `-` (runs collapse), only [A-Za-z0-9._-] stay
 * literal, every other UTF-16 code unit (including `~`) is escaped as
 * `~XXXX`, leading `-` is dropped, the body is bounded to 251 chars and
 * wrapped in `--...--`. `undefined`/`""` select the shipped `_no-cwd` group.
 */
export function normalizeCwd(cwd) {
	if (typeof cwd !== "string" || cwd === "") return "_no-cwd";
	let readable = "";
	let separatorRun = false;
	for (let index = 0; index < cwd.length; index += 1) {
		const code = cwd.charCodeAt(index);
		const ch = String.fromCharCode(code);
		if (ch === "/" || ch === "\\" || ch === ":") {
			if (!separatorRun) readable += "-";
			separatorRun = true;
		} else if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) {
			readable += ch;
			separatorRun = false;
		} else {
			readable += "~" + code.toString(16).toUpperCase().padStart(4, "0");
			separatorRun = false;
		}
	}
	return "--" + ((readable.replace(/^-+/, "") || "root").slice(0, 251)) + "--";
}

/* ---------------------------------------------------------------- */
/* formatting                                                        */
/* ---------------------------------------------------------------- */

/** Compact count: 517 / 12.2K / 1.2M (locale-neutral). */
export function formatCompact(value) {
	const n = Number.isFinite(value) ? Math.max(0, value) : 0;
	const scaled = (candidate) => (candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10));
	if (n < 1000) return String(Math.round(n));
	if (n < 1_000_000) return scaled(n / 1000) + "K";
	return scaled(n / 1_000_000) + "M";
}

/** Tokens per second: one decimal below 100, whole above. */
export function formatTps(value) {
	if (value === null || value === undefined || !Number.isFinite(value)) return "—";
	return value >= 100 ? value.toFixed(0) : value.toFixed(1);
}

/** Integer percentage 0–100, or null without a total. */
export function percentOf(used, total) {
	if (!(total > 0) || !Number.isFinite(used)) return null;
	return Math.max(0, Math.min(100, Math.round((used / total) * 100)));
}

/** Quota severity by the tighter window: ok < 50, warn < 80, crit ≥ 80. */
export function severityOf(percentage) {
	if (percentage === null || percentage === undefined) return "ok";
	if (percentage >= 80) return "crit";
	if (percentage >= 50) return "warn";
	return "ok";
}

/** Days of the daily aggregate at or after `since` ("YYYY-MM-DD"), untouched order. */
export function sliceDailySince(days, since) {
	if (typeof since !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(since)) return days ?? {};
	const out = {};
	for (const [date, models] of Object.entries(days ?? {})) if (date >= since) out[date] = models;
	return out;
}
