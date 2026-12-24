[简体中文](./README.md) | **English**

# dsh-message-recall

> **Local fork notice**: this package is a local fork of **[@kyle123740/dsh-message-recall](https://github.com/kyle123740/dsh-message-recall) v0.3.1** (author [kyle123740](https://github.com/kyle123740), MIT, original `LICENSE` kept verbatim), published under the name `dsh-message-recall-local` so the plugin loads on **DSH `0.4.0-alpha.1`**. It is not an official release and does not represent the original author.
>
> **Local change list (`0.3.1-local.1`, 2026-12-24)**:
> 1. `engines.dsh`: `^0.1.7-alpha.1 || >=0.2.0-alpha.1 <0.4.0-0` → `>=0.4.0-alpha.1 <0.5.0`; the `@deepseek-ai/dsh-llm` / `@deepseek-ai/dsh-session` peer ranges widened to the same range (DSH decides compatibility by `engines.dsh` alone when it is present).
> 2. Package renamed to `dsh-message-recall-local`; the `cordis.patch.yml` row `name` and the `window.__ModuleLoader__.load({ id })` in `lib/client.js` follow it. The row id stays `message-recall`; the `/dsh-message-recall` route, `PLUGIN_ID` and the locale namespace are unchanged.
> 3. `lib/client.js`: after a successful recall, `inputActions.focus()` becomes `inputActions?.focus?.()` — DSH 0.4.0's session-scope `InputActions` prop has `setDraft` but no `focus` (that lives on the InputBar-private `SessionInput`), so the old call threw **after** the Host had already accepted the recall and flashed "operation failed".
> 4. `lib/client.js`: row-key resolution gains `rowKey()` / `isMainPart()` — DSH 0.4.0's `ChatNodeSeat` renders an AI reply's grouped parts (reasoning / process) with `data-chat-flow-key=JSON.stringify([node.key, part])` instead of the bare Node key; matching the flow key verbatim left **AI reply rows without the Reroll / Delete / Trim cluster and never hidden by a tombstone**. The fork reads `data-chat-node-key` first, else parses the JSON pair, decorates only a Node's main part row, and hides every part row with the Node.
> 5. `BUILD` stamp bumped to `2026-12-24.1`; `test/` added (`node --test`), see "Tests & Support Scripts" below.
>
> **The Host half (`lib/main.js`) needed no code change**: `createUserMessage`, `SessionId`, `isReplacementSurfaceEvent` (all from the package roots), the positional `replace` `SurfaceIntent` of `session.append`, `ctx.sessions`, `ctx.agents`, `ctx.sessionQuery.readSession`, the `agent/created` / `agent/pre-step` events and `webServer.register` are all unchanged in 0.4.0-alpha.1 (verified item by item against the installed source and the upgrade guides).

> **In short: let yourself Recall a prompt (together with its AI reply), Reroll an answer in place, Delete a single message, or Trim everything from a point onward in [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/dsh) — without forking a new session or having deleted messages come back after a restart.**

Right **underneath every prompt and AI reply** (always visible, no hovering required), you get a crisp pill toolbar:

```text
Your prompt         [ ↩ Recall ]  |  [ 🗑 Delete ]  [ ✂ Trim ]
AI reply / tool row [ ↻ Reroll ]  |  [ 🗑 Delete ]  [ ✂ Trim ]
```

---

## The Four Actions at a Glance

| Button | Appears on | What happens when you click it | When to use |
| --- | --- | --- | --- |
| **↩ Recall** | Your prompts | **One click**: removes your prompt **together with its AI reply**, and drops your original text **back into the input box** so you can edit and resend. | Sent a typo, forgot context, and want both the question and answer gone cleanly. |
| **↻ Reroll** | AI replies & tool rows | Keeps your prompt intact (including images/files) and **regenerates the answer in place**.<br>• **Latest reply**: 1 click to regenerate immediately<br>• **Earlier reply**: 2 clicks to confirm (trims later turns) | The model gave a weak answer or you switched models and want another take. |
| **🗑 Delete** | Any message | **Two clicks to confirm**: deletes just that message.<br>(Deleting an AI reply with tool calls removes that step's tool results together so the next API call stays valid.) | Remove one unwanted message while keeping surrounding turns intact. |
| **✂ Trim** | Any message | **Two clicks to confirm**: deletes that message and everything after it in place. | The conversation drifted off-track and you want to cut back to an earlier point. |

> **Tip**: If you want **Recall** to remove *only* your prompt without touching the AI reply, set `recallWithReply: false` in the plugin config (see [Optional Config](#optional-config) below), or simply use the **🗑 Delete** button.

---

## Quick Install (3 Steps)

### Step 1: Install the plugin

Run one of the commands below in DSH's built-in terminal (or any terminal with `dsh`):

```bash
# DSH Desktop (install latest from npm)
dsh plugin --profile desktop add @kyle123740/dsh-message-recall

# Or install latest from GitHub
dsh plugin --profile desktop add github:kyle123740/dsh-message-recall

# DSH Web (swap profile to web)
dsh plugin --profile web add @kyle123740/dsh-message-recall
```

To pin `v0.3.1` specifically:

```bash
dsh plugin --profile desktop add @kyle123740/dsh-message-recall@0.3.1
# or
dsh plugin --profile desktop add github:kyle123740/dsh-message-recall#v0.3.1
```

> ⚠️ **Check the scoped package name**: The bare npm package `dsh-message-recall` belongs to a different author's plugin ([Jipcon/DSH-plugins](https://github.com/Jipcon/DSH-plugins)) and is **unrelated** to this repository. This plugin is always scoped as **`@kyle123740/dsh-message-recall`** (`dsh plugin --profile desktop add @kyle123740/dsh-message-recall`).

### Step 2: Enable it in Settings

Open **Settings → Plugins** in DSH and toggle on `message-recall` (`@kyle123740/dsh-message-recall`).

### Step 3: Restart DSH

Restart DSH Desktop (or restart the target profile and reload the page), and hover buttons will appear on every message.

### Update & Uninstall

```bash
# Local fork: reinstall from the local directory (or pick it in DSH Plugins > Add plugin)
dsh plugin --profile desktop add <path to message-recall-local>

# Uninstall (use the full scoped package name)
dsh plugin --profile desktop remove dsh-message-recall-local
```

Uninstalling is non-destructive: session files remain intact and previously hidden rows simply become visible again.

---

## Compatibility

| Item | Details |
| --- | --- |
| **Supported range** | Local fork: DSH `>=0.4.0-alpha.1 <0.5.0` (`engines.dsh`). Upstream `0.3.1`: `0.1.7`, `0.2.x`, `0.3.x` |
| **Tested on** | Local fork: **DSH `0.4.0-alpha.1`** (isolated profile: `--dump-config`, boot activation, client slot registration, Host route; see `test/` and the adaptation notes). Upstream: `0.3.0-rc.1`, `0.2.2-rc.5`, `0.2.1` / `0.2.0` / `0.1.7` |
| **Check your version** | Run `dsh --version` |

---

## FAQ

<details>
<summary><b>1. Will the AI still remember deleted/recalled messages, or will they come back after a restart?</b></summary>

**No.** Removed messages leave both the **model context** and the **chat UI**, and tombstones are flushed to the durable session log so deletions stay gone across reloads and restarts.

</details>

<details>
<summary><b>2. Why don't the buttons appear when I hover?</b></summary>

Common causes:
1. **The Agent is currently running**: buttons hide while a response or tool call is in flight to prevent race conditions;
2. **DSH has not been restarted after installation**;
3. **System prompts** cannot be recalled or deleted;
4. **Compacted history** already folded by compaction cannot be split row-by-row.

</details>

<details>
<summary><b>3. Can I undo a deletion? Is the text gone forever?</b></summary>

There is **no in-UI undo button**. However, DSH session logs are append-only (`$DSH_HOME/sessions/<project>/<session-id>/session.v4.jsonl.zstd`), so the raw events remain on disk and can be inspected if needed with `scripts/read-session-log.mjs`.

</details>

<details>
<summary><b>4. How do I recall only my own prompt without deleting the AI reply?</b></summary>

Either use the **🗑 Delete** button on your prompt row (which only removes that single row), or set `recallWithReply: false` in the plugin config below.

</details>

---

## Optional Config

No configuration is needed out of the box. If you want `Recall` to leave the AI reply intact, add:

```yaml
- id: message-recall
  name: '@kyle123740/dsh-message-recall'
  config:
    recallWithReply: false     # set false to recall only the prompt itself (default: true)
    emptyContentGuard: true    # auto-migrate legacy empty tombstones & guard blank user messages (default: true)
```

---

## Technical Internals, HTTP API & Development (For Developers)

<details>
<summary><b>Expand for architecture, append-only tombstones, HTTP API, test suites & diagnostics</b></summary>

### 1. How It Works

1. **Append-only tombstones**: Uses the same `Session.append("user/message", ..., { surfaceOp: { op: "replace", startSeq, endSeq } })` surface replacement mechanism as official compaction.
2. **Durable v4 source identity**: Format v4 rejects `source.kind: "plugin"`, so tombstones declare `source.kind: "user"` with `source.producer: "message-recall"`.
3. **Non-empty placeholder & clean reroll**: Standard tombstones carry `content: [{ type: "text", text: "[已撤回]" }]` so strict OpenAI-compatible gateways never return HTTP 400 on empty user messages. `reroll` carries the cloned original user prompt (preserving images/files) and triggers regeneration via `agent.followup` rewritten to `runtime-context` in `agent/pre-step`.
4. **Client-derived transcript hiding**: Mounts into `conversation.input.overlay`, subscribes to `eventSource`, derives hidden rows via `shadowRanges`, and hides orphaned `turn-tail` / `turn-process` rows and empty `ChatGroupSeat` wrappers.
5. **Security & capability boundaries**: The client only sends same-origin `POST /dsh-message-recall` requests to the local DSH process (no external network access); the host performs persistence strictly through DSH's session storage APIs with no subprocess execution or direct credential access.

### 2. HTTP Endpoint

```http
POST /dsh-message-recall
Content-Type: application/json

{ "sessionId": "session-…", "action": "recall" | "delete" | "deleteFrom" | "reroll", "seq": 42 }
// Or use "messageId" instead of "seq"; optional boolean "includeReply" for action:"recall"
// Diagnostic / migration: { "sessionId": "session-…", "action": "inspect" | "migrate" }
```

### 3. Tests & Support Scripts

```bash
npm test   # node --test "test/**/*.test.mjs" — package consistency + the Host half imports against the real 0.4.0 exports
```

`test/package.test.mjs` needs no `npm install`: it checks that `package.json`, `cordis.patch.yml` and `lib/client.js` agree on the package name, then uses Electron-as-node (`ELECTRON_RUN_AS_NODE=1`) to dynamically `import()` the `@deepseek-ai/dsh-llm` and `@deepseek-ai/dsh-session` entries inside the installation's `app.asar`, asserts `createUserMessage`, `SessionId` and `isReplacementSurfaceEvent` are functions, and finally loads `lib/main.js` itself against those exports. The installation is read from `$DSH_INSTALL_DIR`, else from `/Applications/DeepSeek Harness.app`.

The upstream repository's `scripts/verify*.mjs` are not published to npm and are not part of this fork.

Read-only log inspection tools (no running DSH needed):

```bash
node scripts/explain-session.mjs "<session-dir>/session.v4.jsonl.zstd" --rows
node scripts/list-sessions.mjs "$DSH_HOME/sessions" --hours 6
node scripts/scan-replace.mjs "$DSH_HOME/sessions" --hours 24
node scripts/read-session-log.mjs "<session-dir>/session.v4.jsonl.zstd"
```

UI Console diagnostics:

```js
JSON.stringify(window.__MCR_DEBUG__, null, 1)
```

</details>

---

## Credits

Design informed by community DSH plugins: [dsh-turn-hard-delete](https://github.com/shuanzhe/dsh-turn-hard-delete), [dsh-rewind](https://github.com/SiriLee/dsh-rewind), and `dsh-plugin-session-delete`.

## Changelog

### 0.3.1-local.1 (2026-12-24, local fork)

- **Root cause**: after DSH auto-upgraded to `0.4.0-alpha.1` on 2026-12-23, upstream `0.3.1` declares `engines.dsh` `^0.1.7-alpha.1 || >=0.2.0-alpha.1 <0.4.0-0` (and the same peer ranges), so the launcher skips the whole bundle with `incompatible-version` (`skipping profile bundle ... incompatible with dsh 0.4.0-alpha.1`). The older installed `0.2.1` had already broken on the removed `@deepseek-ai/dsh-session/surface` subpath; `0.3.1` no longer touches it.
- **Verified against the upgrade guides** (v0.2.1-alpha.3 `engines.dsh` first; v0.2.2-rc.1 `Session.append` overloads; v0.2.2-rc.2 client module metadata, WebServer routes defaulting to `auth: 'required'`, subpath cleanup; v0.2.2-rc.5 `sessionQuery.inspectSession` removed; v0.2.3-alpha.2 React 19, standard props, DOM roots; v0.2.3-alpha.3 `dsh-session-store`; v0.2.3-alpha.4 `ctx.agents`; v0.3.0-rc.2 `ChatSnapshot.legacy` removed; v0.3.0-rc.3 `session/page` removed; v0.3.0-rc.4 `agent/request-finish`; v0.4.0-alpha.1 `agentCarrier`, associated keys with `:`, `EventOptions`): every Host-side surface is unchanged; on the client side two things differ: `InputActions.focus` does not exist, and Chat keys an AI reply's grouped parts as `JSON.stringify([node.key, part])` in `data-chat-flow-key` (not in the guides; found by reading the installed `ChatNodeSeat.tsx` and the live page).
- **Changed**: see the notice at the top. `package.json` (name, version, `engines.dsh`, peer ranges, `scripts.test`), `cordis.patch.yml` (row `name`), `lib/client.js` (module id, `BUILD`, optional `focus` call, `rowKey()` / `isMainPart()` row-key resolution and main-part decoration), `README.md` / `README.en.md`, new `test/package.test.mjs`. `lib/main.js` and `LICENSE` are unchanged.
- **End to end (isolated profile = dsh-base + dsh-web-app + this package)**: `--dump-config` without skipping; boot log without did-not-activate; `window.__DSH_BOOT__.entries` lists the package and all its inject rows resolve; the Host route answers 401 without a cookie, 405 to GET / 400 to an empty POST / 200 to `inspect` with one; in the real page, opening a read-only copy of a Session decorates all four rows (two prompts, two AI replies), deleting a prompt, deleting an AI reply and recalling a prompt (draft restored, no error) each remove the row, and after a Host restart the two deletions stay hidden (the tombstones are on disk).
- **Remaining risk**: `session.snapshotEvents()` is `@deprecated` in the 0.4.0 source (still available; the source says existing logic may stay unmigrated for now); the client relies on Chat's `data-chat-flow*` DOM markers, which are not a public API and may change when Chat is refactored.

## Licence

[MIT](./LICENSE)
