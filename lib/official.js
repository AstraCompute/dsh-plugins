/**
 * dsh-usage-meter — account-level token usage from the providers' own consoles.
 *
 * DeepSeek: an API key reads only the balance (`api.deepseek.com/user/balance`).
 * Token usage lives on the Platform web console:
 *
 *   GET https://platform.deepseek.com/api/v0/usage/by_api_key/amount?start=<sec>&end=<sec>&tz=<sec>
 *
 * one daily bucket per (API key, model) over a window of at most 31 days whose
 * `start` / `end` are local midnights (anything else is refused with
 * `biz_code` 1 INVALID_PARAM). The response is HTTP 200 even when it fails:
 * `code` 40002 (no token) / 40003 (bad token) at the top level, or
 * `data.biz_code` 1 for a bad window. Authentication is the Platform session:
 * the console's `localStorage.userToken` as `Authorization: Bearer …`, or the
 * token DSH's own DeepSeek account sign-in holds, sent as `x-dsh-auth-token`
 * (that token in a Bearer header is refused with 40003).
 *
 * GLM (Zhipu / Z.AI): the console's `credit-usage/usage-detail` answers with
 * the raw API key and carries per-model, per-day input / cached-input /
 * output / total tokens (see `fetchGlmUsageByModel` in quota.js).
 *
 * Both providers are folded into the shape the daily section already renders
 * for this DSH's own logs: `days["YYYY-MM-DD"]["<provider>/<model>"] =
 * { inputTokens, cacheReadTokens, outputTokens }` (Beijing calendar days).
 */
import { DEFAULT_TIMEOUT_MS, getJson, shanghaiDayRange } from "./quota.js";

export const DEEPSEEK_PLATFORM_ORIGIN = "https://platform.deepseek.com";
/** The Platform answers an HTTP 200 for refusals too; failures ride in the body. */
const AUTH_CODES = new Set([40002, 40003]);
/** Beijing days on the wire: the console buckets by the offset it is given. */
export const BEIJING_TZ_SECONDS = 28800;
/** The endpoint refuses windows longer than this. */
export const DEEPSEEK_MAX_WINDOW_DAYS = 31;

/** Browser-like headers the Platform's WAF expects (measured: a bare fetch is answered, these match the console). */
export const DEEPSEEK_PLATFORM_HEADERS = Object.freeze({
	"user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
	accept: "application/json, text/plain, */*",
	"accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
	origin: DEEPSEEK_PLATFORM_ORIGIN,
	referer: DEEPSEEK_PLATFORM_ORIGIN + "/usage",
	"x-client-platform": "web",
});

/** An error that carries a stable code across the wire. */
export function codedError(code, message) {
	return Object.assign(new Error(message), { code });
}

const num = (value) => {
	const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0;
};

/** "YYYY-MM-DD" of an epoch in Asia/Shanghai. */
export function shanghaiDate(ms) {
	const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
	const get = (type) => parts.find((part) => part.type === type)?.value ?? "01";
	return get("year") + "-" + get("month") + "-" + get("day");
}

/** "YYYY-MM" of an epoch in Asia/Shanghai. */
export function shanghaiMonth(ms) {
	return shanghaiDate(ms).slice(0, 7);
}

/** A "YYYY-MM-DD" moved by whole days. */
export function addDays(date, delta) {
	const [year, month, day] = date.split("-").map(Number);
	return new Date(Date.UTC(year, month - 1, day + delta)).toISOString().slice(0, 10);
}

/**
 * The Beijing window of one calendar month for the DeepSeek endpoint: from the
 * month's first midnight to the next month's first midnight, clipped at
 * tomorrow's midnight so the current day's bucket is included and the window
 * never runs into the future. A full month is 31 days, which the endpoint takes.
 * @param month - "YYYY-MM"; anything else falls back to the current month.
 */
export function beijingMonthWindow(month, now = Date.now()) {
	const key = typeof month === "string" && /^\d{4}-\d{2}$/.test(month) ? month : shanghaiMonth(now);
	const start = shanghaiDayRange(key + "-01").start;
	// "2026-13" parses nowhere: treat it like "no month given".
	if (!Number.isFinite(start)) return beijingMonthWindow(shanghaiMonth(now), now);
	const [year, index] = key.split("-").map(Number);
	const next = Date.UTC(year, index, 1) - 8 * 3_600_000;
	const tomorrow = shanghaiDayRange(addDays(shanghaiDate(now), 1)).start;
	const end = Math.min(next, tomorrow);
	return {
		month: key,
		start,
		end: end - 1,
		startSec: Math.floor(start / 1000),
		endSec: Math.floor(end / 1000),
		clipped: end < next,
		days: Math.round((end - start) / 86_400_000),
	};
}

/** The Beijing calendar day of a console bucket time (epoch seconds at local midnight). */
export function bucketDay(epochSeconds, tzSeconds = BEIJING_TZ_SECONDS) {
	const ms = (Number(epochSeconds) + tzSeconds) * 1000;
	return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

/**
 * Fold the per-(API key, model) daily buckets into per-day per-model token
 * buckets. Only the key names leave this function; ids stay on the Host.
 * @returns `{ days, keys, models, total, requests }` in the daily section's shape.
 */
export function parseDeepSeekUsageByApiKey(body, { tzSeconds = BEIJING_TZ_SECONDS } = {}) {
	if (!body || typeof body !== "object") throw codedError("BAD_RESPONSE", "unexpected usage response");
	if (AUTH_CODES.has(body.code)) throw codedError("AUTH_FAILED", body.msg === "Missing Token" ? "missing Platform token" : "Platform token rejected (expired or signed out)");
	if (body.code !== 0) throw codedError("BAD_RESPONSE", "platform code " + String(body.code) + (body.msg ? ": " + String(body.msg) : ""));
	const data = body.data;
	if (!data || typeof data !== "object") throw codedError("BAD_RESPONSE", "unexpected usage response");
	if (AUTH_CODES.has(data.biz_code)) throw codedError("AUTH_FAILED", "Platform token rejected (expired or signed out)");
	if (data.biz_code === 1) throw codedError("INVALID_PARAM", String(data.biz_msg ?? "INVALID_PARAM") + " (window must be at most 31 Beijing days)");
	if (data.biz_code !== 0) throw codedError("BAD_RESPONSE", "platform biz_code " + String(data.biz_code) + (data.biz_msg ? ": " + String(data.biz_msg) : ""));
	const biz = data.biz_data;
	const series = biz?.series;
	if (!biz || typeof biz !== "object" || !Array.isArray(series)) throw codedError("BAD_RESPONSE", "unexpected usage response");

	const days = {};
	const keys = new Set();
	const models = new Set();
	let total = 0;
	let requests = 0;
	for (const entry of series) {
		if (!entry || typeof entry !== "object" || !Array.isArray(entry.buckets)) continue;
		const model = typeof entry.model === "string" && entry.model !== "" ? entry.model : "unknown";
		const keyName = typeof entry.api_key?.name === "string" && entry.api_key.name !== "" ? entry.api_key.name : null;
		if (keyName !== null) keys.add(keyName);
		const modelKey = "deepseek/" + model;
		for (const bucket of entry.buckets) {
			if (!bucket || typeof bucket !== "object") continue;
			const usage = bucket.usage ?? {};
			const cacheHit = num(usage.PROMPT_CACHE_HIT_TOKEN);
			const cacheMiss = num(usage.PROMPT_CACHE_MISS_TOKEN) + num(usage.PROMPT_TOKEN);
			const output = num(usage.RESPONSE_TOKEN) + num(usage.COMPLETION_TOKEN);
			const count = num(usage.REQUEST);
			if (cacheHit + cacheMiss + output === 0 && count === 0) continue;
			const date = bucketDay(bucket.time, tzSeconds);
			if (date === null) continue;
			const day = (days[date] ??= {});
			const slot = (day[modelKey] ??= { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 });
			slot.inputTokens += cacheMiss;
			slot.cacheReadTokens += cacheHit;
			slot.outputTokens += output;
			total += cacheHit + cacheMiss + output;
			requests += count;
			models.add(model);
		}
	}
	// Days in calendar order whatever order the console listed its keys.
	const ordered = {};
	for (const date of Object.keys(days).sort()) ordered[date] = days[date];
	return { days: ordered, keys: [...keys].sort(), models: [...models].sort(), total, requests, bucket: biz.bucket ?? null };
}

/**
 * Fetch one month window of the Platform's token usage.
 * @param token - Platform session token.
 * @param header - `x-dsh-auth-token` for DSH's account token, `authorization` for a pasted web userToken.
 * @param start - window start, epoch seconds at a Beijing midnight.
 * @param end - window end (exclusive), epoch seconds at a Beijing midnight, at most 31 days later.
 */
export async function fetchDeepSeekUsage({ token, header = "x-dsh-auth-token", origin = DEEPSEEK_PLATFORM_ORIGIN, start, end, tzSeconds = BEIJING_TZ_SECONDS, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
	if (typeof token !== "string" || token.trim() === "") throw codedError("NO_TOKEN", "no Platform token");
	const base = String(origin ?? DEEPSEEK_PLATFORM_ORIGIN).replace(/\/+$/, "");
	const query = "start=" + encodeURIComponent(String(Math.floor(start))) + "&end=" + encodeURIComponent(String(Math.floor(end))) + "&tz=" + encodeURIComponent(String(tzSeconds));
	const auth = header === "authorization" ? { authorization: "Bearer " + token } : { [header]: token };
	const body = await getJson(base + "/api/v0/usage/by_api_key/amount?" + query, { ...DEEPSEEK_PLATFORM_HEADERS, ...auth }, timeoutMs, fetchImpl);
	return parseDeepSeekUsageByApiKey(body, { tzSeconds });
}

/**
 * The GLM per-model breakdown of one range as daily buckets. The console's day
 * arrays start at the queried range's first Beijing day.
 * @param byModel - `fetchGlmUsageByModel` output (`models[].uncachedInputTokensByDay` …).
 * @param startDate - "YYYY-MM-DD" of the range's first day.
 */
export function glmUsageDays(byModel, startDate) {
	if (!byModel || !Array.isArray(byModel.models) || typeof startDate !== "string") return {};
	const days = {};
	for (const model of byModel.models) {
		const uncached = Array.isArray(model.uncachedInputTokensByDay) ? model.uncachedInputTokensByDay : [];
		const cached = Array.isArray(model.cachedInputTokensByDay) ? model.cachedInputTokensByDay : [];
		const output = Array.isArray(model.outputTokensByDay) ? model.outputTokensByDay : [];
		const modelKey = "glm/" + (model.code || "unknown");
		for (let index = 0; index < Math.max(uncached.length, cached.length, output.length); index += 1) {
			const slot = { inputTokens: num(uncached[index]), cacheReadTokens: num(cached[index]), outputTokens: num(output[index]) };
			if (slot.inputTokens + slot.cacheReadTokens + slot.outputTokens === 0) continue;
			const date = addDays(startDate, index);
			mergeSlot((days[date] ??= {}), modelKey, slot);
		}
	}
	return days;
}

/** Add `slot` into `days[modelKey]`. */
function mergeSlot(day, modelKey, slot) {
	const current = day[modelKey] ?? { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
	current.inputTokens += slot.inputTokens;
	current.cacheReadTokens += slot.cacheReadTokens;
	current.outputTokens += slot.outputTokens;
	day[modelKey] = current;
}

/** Merge any number of daily maps, summing tokens per day and model. */
export function mergeUsageDays(...maps) {
	const merged = {};
	for (const map of maps) {
		if (!map || typeof map !== "object") continue;
		for (const [date, models] of Object.entries(map)) {
			const day = (merged[date] ??= {});
			for (const [modelKey, slot] of Object.entries(models ?? {})) mergeSlot(day, modelKey, slot);
		}
	}
	return merged;
}

/** Tokens of one bucket as the daily section counts them. */
export function slotTokens(slot) {
	return (slot?.inputTokens ?? 0) + (slot?.cacheReadTokens ?? 0) + (slot?.outputTokens ?? 0);
}
