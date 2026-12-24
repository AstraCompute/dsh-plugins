/**
 * dsh-default-preset-guard — Host half.
 *
 * 为什么需要它
 * ------------
 * DSH 把「新会话默认使用哪个 Agent 预设」保存在档案里（agent-preset-registry 条目
 * 的 volatile 字段 selectedDefault）。当默认预设来自第三方插件（例如「开发者模式」）
 * 时，DSH 升级可能让该预设的某一行引用已不存在的包：注册表把该定义标记为
 * broken，此后每一次新建会话都在 mount 处抛出 agent-preset/invalid，界面显示
 * 「新建会话失败：agent-preset/invalid: …」；若提供默认预设的插件被整个跳过，
 * 则抛 agent-preset/not-found。两种情况下用户都无法新建任何会话。
 *
 * 机制（不修改任何官方包；已对照 DSH 0.4.0-alpha.1 源码）
 * ------------------------------------------------------
 * 新建会话统一经过 dsh-api-session-controller 的 composeAgent()：
 *
 *   const resolvedId = (await presets.resolve(presetId)).id
 *   … await presets.mount(agentCtx, resolvedId)
 *
 * resolve() 的返回值已经带有 broken 诊断，但宿主不处理。本插件在注册表实例上
 * 包装 resolve：当请求的是默认预设（或未指定预设）且它 broken / not-found 时，
 * 返回第一个健康预设（优先 config.fallback，其次名册顺序）的解析结果。于是
 * mount 成功、会话以回退预设记录，模式选择器也与实际一致。
 *
 * - 用户保存在档案里的 selectedDefault 不被改写；预设修复后包装自然停止介入，
 *   并记录「已恢复」。
 * - 显式选择的非默认预设若 broken，保持宿主原有行为（scope: "default"）；
 *   scope: "any" 时任何 broken 预设都会回退。
 * - cordis 把服务以 traceable 代理的形式交给调用方；Symbol.for("cordis.original")
 *   取回真实实例，在其上定义自有属性 resolve，所有调用方都能看到；停用时删除
 *   该自有属性即恢复原型方法。
 *
 * 告知用户
 * --------
 * Host 半边在同一源路径 STATUS_PATH 上提供只读 JSON 状态；Client 半边
 * （client.js）在输入框下方（conversation.composer.dock）显示失效的预设、
 * 原因、已改用的预设与恢复方式。
 */

/** Host-side protocol version reported by the status route. */
export const VERSION = "1.0.0";
/** Same-origin, read-only status route registered on the Host web server. */
export const STATUS_PATH = "/dsh-default-preset-guard";
/** cordis hands out traceable service proxies; this symbol returns the real instance. */
export const ORIGINAL = Symbol.for("cordis.original");
/** Marker placed on the wrapper so restore only removes our own override. */
const WRAP_MARK = "__defaultPresetGuard";

export const DEFAULT_CONFIG = Object.freeze({
  /** Preferred fallback preset id; used only when it is itself healthy. */
  fallback: "standard",
  /** `default`: redirect only when the request names no preset or names the default; `any`: redirect every broken preset. */
  scope: "default",
  /** Seconds between re-checks of the default preset; 0 disables the periodic check. */
  recheckSeconds: 30,
  /** Longest diagnostic excerpt kept for display. */
  maxReasonChars: 240,
});

/**
 * Validate the loader row's config and merge it over the defaults.
 * @param raw - the row's `config` value (or nothing).
 * @returns immutable effective config.
 */
export function resolveConfig(raw) {
  const merged = { ...DEFAULT_CONFIG, ...(raw === null || typeof raw !== "object" ? {} : raw) };
  if (typeof merged.fallback !== "string" || !merged.fallback.trim()) {
    throw new Error("default-preset-guard: fallback must be a non-empty preset id");
  }
  if (merged.scope !== "default" && merged.scope !== "any") {
    throw new Error("default-preset-guard: scope must be 'default' or 'any'");
  }
  if (!Number.isFinite(merged.recheckSeconds) || merged.recheckSeconds < 0 || merged.recheckSeconds > 86400) {
    throw new Error("default-preset-guard: recheckSeconds must be a number between 0 and 86400");
  }
  if (!Number.isInteger(merged.maxReasonChars) || merged.maxReasonChars < 40 || merged.maxReasonChars > 2000) {
    throw new Error("default-preset-guard: maxReasonChars must be an integer between 40 and 2000");
  }
  return Object.freeze(merged);
}

/**
 * Whether an error thrown by the registry means "this preset cannot be used".
 * Uses the structural RemoteError marker, so it also matches across module copies.
 * @param error - anything thrown by `resolve`.
 * @returns true for agent-preset/invalid and agent-preset/not-found.
 */
export function isPresetFailure(error) {
  return !!error && typeof error === "object" && error.isDSHRemoteError === true
    && (error.code === "agent-preset/not-found" || error.code === "agent-preset/invalid");
}

/**
 * Whether a failed request for `requested` should be redirected.
 * @param args - the requested id (undefined = default), the current default id and the scope.
 * @returns true when the guard owns this request.
 */
export function shouldRedirect({ requested, defaultId, scope }) {
  if (scope === "any") return true;
  return requested === undefined || requested === defaultId;
}

/**
 * Find the first healthy preset: the preferred id first, then roster order, never `wanted`.
 * @param args - resolve (the registry's original resolve), preferred id, the failed id and roster ids.
 * @returns the healthy preset's resolution, or undefined when none is healthy.
 */
export async function chooseFallback({ resolve, preferred, wanted, ids }) {
  const candidates = [];
  if (typeof preferred === "string" && preferred && preferred !== wanted) candidates.push(preferred);
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id === "string" && id && id !== wanted && !candidates.includes(id)) candidates.push(id);
  }
  for (const id of candidates) {
    let result;
    try {
      result = await resolve(id);
    } catch {
      continue; // a candidate that is missing or otherwise unusable is simply skipped
    }
    if (result && typeof result === "object" && result.broken === undefined && typeof result.id === "string") return result;
  }
  return undefined;
}

/**
 * Collapse a diagnostic to one display line.
 * @param reason - raw diagnostic from the registry or an error message.
 * @param maxChars - longest excerpt kept.
 * @returns single-line text, possibly truncated with an ellipsis.
 */
export function formatReason(reason, maxChars = DEFAULT_CONFIG.maxReasonChars) {
  const text = String(reason ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars - 1) + "…";
}

/**
 * Build the guard around one registry instance (the real instance, not its proxy).
 * @param options - registry, effective config and log sinks.
 * @returns wrap/unwrap/recheck/status plus the live state, for tests and the status route.
 */
export function createGuard({ registry, config, warn = () => {}, info = () => {} }) {
  if (!registry || typeof registry.resolve !== "function") throw new Error("default-preset-guard: registry has no resolve()");
  const base = registry.resolve.bind(registry);
  const state = {
    /** true while the default preset cannot be used. */
    active: false,
    /** id of the default preset that failed. */
    wanted: undefined,
    /** diagnostic of the failure, as reported. */
    reason: undefined,
    /** preset new sessions are redirected to; undefined when nothing is healthy. */
    fallbackId: undefined,
    /** epoch ms of the first failure in the current episode. */
    since: 0,
    /** sessions redirected since the Host started. */
    redirected: 0,
    /** epoch ms of the last recheck. */
    checkedAt: 0,
  };
  let previousOwn;

  async function roster() {
    try {
      return await registry.list();
    } catch {
      return [];
    }
  }

  function noteBroken({ wanted, reason, fallbackId }) {
    const sameEpisode = state.active && state.wanted === wanted;
    if (!sameEpisode) {
      state.since = Date.now();
      warn(`default-preset-guard: 默认预设「${wanted}」不可用，新建会话将改用其他预设；原因：${formatReason(reason, config.maxReasonChars)}`);
    }
    state.active = true;
    state.wanted = wanted;
    state.reason = reason;
    if (fallbackId !== undefined || !sameEpisode) state.fallbackId = fallbackId;
    state.checkedAt = Date.now();
  }

  function noteHealthy() {
    if (state.active) info(`default-preset-guard: 默认预设「${state.wanted}」已恢复可用，不再回退`);
    state.active = false;
    state.wanted = undefined;
    state.reason = undefined;
    state.fallbackId = undefined;
    state.since = 0;
    state.checkedAt = Date.now();
  }

  async function redirect(wanted, reason) {
    const rows = await roster();
    const fallback = await chooseFallback({
      resolve: base,
      preferred: config.fallback,
      wanted,
      ids: rows.map((row) => row.id),
    });
    noteBroken({ wanted, reason, fallbackId: fallback?.id });
    if (fallback === undefined) return undefined;
    state.redirected += 1;
    info(`default-preset-guard: 已将本次新建会话从「${wanted}」改用「${fallback.id}」（累计 ${state.redirected} 次）`);
    return fallback;
  }

  const guarded = async (id) => {
    let result;
    try {
      result = await base(id);
    } catch (error) {
      if (!isPresetFailure(error) || !shouldRedirect({ requested: id, defaultId: registry.defaultId, scope: config.scope })) throw error;
      const fallback = await redirect(registry.defaultId, error.message);
      if (fallback === undefined) throw error;
      return { id: fallback.id };
    }
    const isDefaultRequest = id === undefined || id === registry.defaultId;
    if (result.broken === undefined) {
      if (isDefaultRequest) noteHealthy();
      return result;
    }
    if (!shouldRedirect({ requested: id, defaultId: registry.defaultId, scope: config.scope })) return result;
    const fallback = await redirect(result.id, result.broken);
    if (fallback === undefined) return result;
    return { id: fallback.id };
  };

  /** Install the wrapper as an own property so every caller's proxy resolves to it. */
  function wrap() {
    previousOwn = Object.getOwnPropertyDescriptor(registry, "resolve");
    guarded[WRAP_MARK] = true;
    Object.defineProperty(registry, "resolve", { value: guarded, writable: true, configurable: true, enumerable: false });
  }

  /** Remove the wrapper and restore whatever own property the instance had before. */
  function unwrap() {
    if (registry.resolve?.[WRAP_MARK] !== true) return;
    if (previousOwn) Object.defineProperty(registry, "resolve", previousOwn);
    else delete registry.resolve;
  }

  /** Re-read the default preset so recovery after a plugin update is noticed without a restart. */
  async function recheck() {
    const id = registry.defaultId;
    if (id === undefined) {
      noteHealthy();
      return;
    }
    try {
      const result = await base(id);
      if (result.broken === undefined) noteHealthy();
      else noteBroken({ wanted: id, reason: result.broken, fallbackId: state.wanted === id ? state.fallbackId : undefined });
    } catch (error) {
      if (!isPresetFailure(error)) throw error;
      noteBroken({ wanted: id, reason: error.message, fallbackId: state.wanted === id ? state.fallbackId : undefined });
    }
  }

  /** Read-only snapshot for the Client half. */
  async function status() {
    const rows = await roster();
    // Only a declared roster name counts: built-in presets declare none, so the Client
    // applies the same display names the mode picker uses instead of showing a raw id.
    const nameOf = (id) => (id === undefined || id === null ? null : (rows.find((row) => row.id === id)?.name ?? null));
    return {
      ok: true,
      version: VERSION,
      active: state.active,
      scope: config.scope,
      fallbackPreference: config.fallback,
      userDefault: registry.defaultId ?? null,
      userDefaultName: nameOf(registry.defaultId),
      reason: state.active ? formatReason(state.reason, config.maxReasonChars) : null,
      fallback: state.active ? (state.fallbackId ?? null) : null,
      fallbackName: state.active ? nameOf(state.fallbackId) : null,
      since: state.active && state.since ? state.since : null,
      redirected: state.redirected,
      checkedAt: state.checkedAt || null,
      healthy: rows.filter((row) => row.broken === undefined).map((row) => row.id),
    };
  }

  return { wrap, unwrap, recheck, status, state };
}

/** Serve the guard's status as JSON on the Host web server (GET/HEAD only). */
async function handleStatus(guard, request, response) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { "content-type": "text/plain; charset=utf-8", allow: "GET, HEAD" });
    response.end("method not allowed");
    return;
  }
  let body;
  try {
    body = JSON.stringify(await guard.status());
  } catch (error) {
    body = JSON.stringify({ ok: false, error: String(error?.message ?? error) });
    response.writeHead(500, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(body);
    return;
  }
  response.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-length": Buffer.byteLength(body),
  });
  response.end(request.method === "HEAD" ? undefined : body);
}

/** No service is strictly required: the guard waits for the registry and stays inactive without it. */
export const inject = [];

export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig);
  const logger = ctx.logger;
  ctx.inject(["agentPresets"], (child) => {
    const proxy = child.agentPresets;
    const registry = proxy?.[ORIGINAL] ?? proxy;
    if (!registry || typeof registry.resolve !== "function" || typeof registry.list !== "function") {
      logger.warn("default-preset-guard: agent-preset-registry has an unexpected shape; guard inactive");
      return;
    }
    const guard = createGuard({
      registry,
      config,
      warn: (message) => logger.warn(message),
      info: (message) => logger.info(message),
    });
    child.effect(() => {
      guard.wrap();
      logger.info(`default-preset-guard: guarding new-session preset resolution (fallback="${config.fallback}", scope=${config.scope})`);
      void guard.recheck().catch(() => {});
      const timer = config.recheckSeconds > 0
        ? setInterval(() => void guard.recheck().catch(() => {}), config.recheckSeconds * 1000)
        : undefined;
      return () => {
        if (timer) clearInterval(timer);
        guard.unwrap();
      };
    }, "default-preset-guard: resolve wrapper");
    child.inject(["webServer"], (web) => {
      web.effect(
        () => web.webServer.register({ kind: "exact", path: STATUS_PATH, handler: (request, response) => handleStatus(guard, request, response) }),
        "default-preset-guard: status route",
      );
    });
  });
}
