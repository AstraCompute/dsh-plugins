/**
 * Runs under Electron-as-node (ELECTRON_RUN_AS_NODE=1) so Node can read inside
 * app.asar. Usage: electron host-import.mjs <dsh install dir> <plugin lib/main.js>
 *
 * 1. Imports the installed @deepseek-ai/dsh-llm and @deepseek-ai/dsh-session
 *    entries by file:// URL and reports which of the names the Host half
 *    uses are exported functions.
 * 2. Loads the plugin's own lib/main.js against those real exports (a resolve
 *    hook maps its bare @deepseek-ai/* specifiers to the installation) and
 *    drives the pure Host logic over synthetic Session logs.
 * Prints one JSON document; exits non-zero on an unexpected failure.
 */
import { createRequire, registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { readFileSync } from 'node:fs'

const [anchor, pluginMain] = process.argv.slice(2)
const report = { anchor, pluginMain, packages: {}, checks: {} }

function fail(message) {
  report.error = message
  console.log(JSON.stringify(report))
  process.exit(1)
}

if (!anchor || !pluginMain) fail('usage: host-import.mjs <dsh install dir> <plugin lib/main.js>')

const anchorRequire = createRequire(path.join(anchor, 'package.json'))

/** Read one installed package's manifest through the installation anchor. */
function manifestOf(specifier) {
  return JSON.parse(readFileSync(anchorRequire.resolve(`${specifier}/package.json`), 'utf8'))
}

/** Resolve one installed package's root entry to an absolute file inside the installation. */
function entryOf(specifier) {
  try {
    return anchorRequire.resolve(specifier)
  } catch {
    const root = path.dirname(anchorRequire.resolve(`${specifier}/package.json`))
    const entry = manifestOf(specifier).exports['.']
    const target = typeof entry === 'string' ? entry : (entry.import ?? entry.default ?? entry.require)
    return path.join(root, target)
  }
}

const pluginUrl = pathToFileURL(pluginMain).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    // Only the plugin's own module lives outside the installation; everything
    // it imports from @deepseek-ai/* resolves from the installation anchor.
    if (specifier.startsWith('@deepseek-ai/') && context.parentURL === pluginUrl) {
      try {
        return { url: pathToFileURL(entryOf(specifier)).href, format: 'module', shortCircuit: true }
      } catch (error) {
        fail(`cannot resolve ${specifier} from ${anchor}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return nextResolve(specifier, context)
  },
})

try {
  const expected = {
    '@deepseek-ai/dsh-llm': ['createUserMessage'],
    '@deepseek-ai/dsh-session': ['SessionId', 'isReplacementSurfaceEvent'],
  }
  const mods = {}
  for (const [specifier, names] of Object.entries(expected)) {
    const entry = entryOf(specifier)
    const mod = await import(pathToFileURL(entry).href)
    mods[specifier] = mod
    report.packages[specifier] = {
      version: manifestOf(specifier).version,
      entry,
      exports: Object.fromEntries(names.map((name) => [name, typeof mod[name]])),
    }
    for (const name of names) {
      if (typeof mod[name] !== 'function') fail(`${specifier} does not export function ${name}`)
    }
  }

 // The plugin's Host half, loaded against the real installation exports.
 const plugin = await import(pluginUrl)
 report.checks.pluginLoaded = true
  // Every package the Client half asks to load first must resolve from the installation too.
  const pluginManifest = JSON.parse(readFileSync(path.resolve(path.dirname(pluginMain), '..', 'package.json'), 'utf8'))
  report.clientInject = (pluginManifest.dsh?.client?.inject ?? []).map((specifier) => {
    try { return { specifier, version: manifestOf(specifier).version } } catch (error) { fail(`dsh.client.inject entry ${specifier} is not installed: ${error instanceof Error ? error.message : String(error)}`) }
  })
 report.checks.hostExports = {
    name: plugin.name,
    inject: plugin.inject,
    apply: typeof plugin.apply,
    RECALL_PATH: plugin.RECALL_PATH,
    PLUGIN_ID: plugin.PLUGIN_ID,
  }
  if (plugin.name !== 'message-recall') fail(`Host name is ${String(plugin.name)}`)
  if (JSON.stringify(plugin.inject) !== JSON.stringify(['sessions', 'agents', 'webServer'])) fail(`Host inject is ${JSON.stringify(plugin.inject)}`)
  if (typeof plugin.apply !== 'function') fail('Host apply is not a function')

  // A fresh synthetic Session log, built with the real message constructors:
  // system node, one user prompt (seq 2), one assistant step (seq 4).
  const { createUserMessage, createAssistantMessage } = mods['@deepseek-ai/dsh-llm']
  const session = mods['@deepseek-ai/dsh-session']
  const now = Date.now()
  function makeSession() {
    const user = createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } })
    const assistant = createAssistantMessage({
      content: [{ type: 'text', text: 'hi there' }],
      source: { provider: 'fixture', model: 'fixture' },
    })
    const events = [
      { type: 'system/message', seq: 0, time: now, surfaceOp: 'append', data: { turn: 0, step: 0, message: { role: 'system', id: 'sys', content: [{ type: 'text', text: 'system' }], source: { kind: 'system-prompt' } } } },
      { type: 'turn/start', seq: 1, time: now, data: { turn: 1 } },
      { type: 'user/message', seq: 2, time: now, surfaceOp: 'append', data: user },
      { type: 'step/start', seq: 3, time: now, data: { turn: 1, step: 1 } },
      { type: 'assistant/message', seq: 4, time: now, surfaceOp: 'append', data: { turn: 1, step: 1, message: assistant, stream: [] } },
      { type: 'step/end', seq: 5, time: now, data: { turn: 1, step: 1 } },
      { type: 'turn/end', seq: 6, time: now, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    const nodes = [0, 2, 4]
    const appended = []
    const fake = {
      id: session.SessionId('fixture'),
      snapshotEvents: () => events.slice(),
      surface: { nodes },
      append(type, data, opts) {
        const event = { type, seq: events.length, time: now, data, ...opts }
        events.push(event)
        const start = nodes.indexOf(opts.surfaceOp.startSeq)
        const end = nodes.indexOf(opts.surfaceOp.endSeq)
        nodes.splice(start, end - start + 1, event.seq)
        appended.push(event)
        return event
      },
      events, nodes, appended,
    }
    return fake
  }
  const text = (event) => event.data.content.map((block) => block.text).join('')
  const expectReplacement = (event, startSeq, endSeq, sources) => {
    if (event.type !== 'user/message' || event.data.role !== 'user') fail(`seq ${event.seq}: tombstone is not a user message`)
    if (event.surfaceOp.op !== 'replace' || event.surfaceOp.startSeq !== startSeq || event.surfaceOp.endSeq !== endSeq) fail(`seq ${event.seq}: surfaceOp ${JSON.stringify(event.surfaceOp)}`)
    if (JSON.stringify(event.sourceEventSeqs) !== JSON.stringify(sources)) fail(`seq ${event.seq}: sourceEventSeqs ${JSON.stringify(event.sourceEventSeqs)}`)
    if (event.data.source.kind !== 'user' || event.data.source.producer !== 'message-recall') fail(`seq ${event.seq}: source ${JSON.stringify(event.data.source)}`)
    if (text(event) !== plugin.PLACEHOLDER_TEXT) fail(`seq ${event.seq}: content must be the non-empty placeholder, got ${JSON.stringify(event.data.content)}`)
    if (session.isReplacementSurfaceEvent(event) !== true || session.isAppendSurfaceEvent(event) !== false) fail(`seq ${event.seq}: real 0.4.0 surface guards do not read the tombstone as a replacement`)
  }

  const seed = makeSession()
  if (JSON.stringify(plugin.foldSurfaceNodes(seed.events)) !== JSON.stringify([0, 2, 4])) fail(`foldSurfaceNodes -> ${JSON.stringify(plugin.foldSurfaceNodes(seed.events))}`)
  report.checks.foldSurfaceNodes = [0, 2, 4]

 // recall: the prompt and its reply step leave the surface behind one tombstone.
 const rs = makeSession()
  const recallValue = plugin.applyRecall(rs, { action: 'recall', seq: 2 })
  const tombstone = rs.appended[0]
  expectReplacement(tombstone, 2, 4, [2, 4])
  if (tombstone.data.source.action !== 'recall') fail(`recall action ${tombstone.data.source.action}`)
  if (JSON.stringify(recallValue.removed) !== JSON.stringify([2, 4]) || JSON.stringify(recallValue.kinds) !== JSON.stringify(['user', 'assistant'])) fail(`recall result ${JSON.stringify(recallValue)}`)
  if (JSON.stringify(rs.nodes) !== JSON.stringify([0, 7])) fail(`surface after recall ${JSON.stringify(rs.nodes)}`)
  report.checks.recall = { span: [2, 4], removed: recallValue.removed, kinds: recallValue.kinds, surface: rs.nodes.slice(), role: tombstone.data.role, sourceKind: tombstone.data.source.kind, producer: tombstone.data.source.producer, content: text(tombstone) }

  // A second click on the replaced prompt is refused.
  let refused = ''
  try { plugin.applyRecall(rs, { action: 'delete', seq: 2 }) } catch (error) { refused = error.code }
  if (refused !== 'TARGET_NOT_FOUND') fail(`second delete -> ${refused}`)
  refused = ''
  try { plugin.applyRecall(rs, { action: 'delete', seq: 7 }) } catch (error) { refused = error.code }
  if (refused !== 'TARGET_NOT_FOUND') fail(`delete on tombstone -> ${refused}`)
  report.checks.replacedTarget = 'TARGET_NOT_FOUND'

  // recall with includeReply=false: only the prompt goes.
  const rs2 = makeSession()
  const solo = plugin.applyRecall(rs2, { action: 'recall', seq: 2, includeReply: false })
  expectReplacement(rs2.appended[0], 2, 2, [2])
  if (JSON.stringify(solo.removed) !== JSON.stringify([2]) || JSON.stringify(rs2.nodes) !== JSON.stringify([0, 7, 4])) fail(`solo recall ${JSON.stringify(solo)} surface ${JSON.stringify(rs2.nodes)}`)
  report.checks.recallWithoutReply = { removed: solo.removed, surface: rs2.nodes.slice() }

  // delete: only the assistant step goes, the prompt stays.
  const ds = makeSession()
  const deleted = plugin.applyRecall(ds, { action: 'delete', seq: 4 })
  expectReplacement(ds.appended[0], 4, 4, [4])
  if (deleted.action !== 'delete' || JSON.stringify(deleted.removed) !== JSON.stringify([4]) || JSON.stringify(deleted.kinds) !== JSON.stringify(['assistant']) || JSON.stringify(ds.nodes) !== JSON.stringify([0, 2, 7])) fail(`delete ${JSON.stringify(deleted)} surface ${JSON.stringify(ds.nodes)}`)
  report.checks.delete = { action: deleted.action, removed: deleted.removed, kinds: deleted.kinds, surface: ds.nodes.slice() }

  // deleteFrom: the target and everything after it, up to the log tail.
  const fs2 = makeSession()
  const trimmed = plugin.applyRecall(fs2, { action: 'deleteFrom', seq: 2 })
  expectReplacement(fs2.appended[0], 2, 4, [2, 4])
  if (trimmed.action !== 'deleteFrom' || JSON.stringify(fs2.nodes) !== JSON.stringify([0, 7])) fail(`deleteFrom ${JSON.stringify(trimmed)} surface ${JSON.stringify(fs2.nodes)}`)
  report.checks.deleteFrom = { action: trimmed.action, removed: trimmed.removed, surface: fs2.nodes.slice() }

 // reroll: the answer and its tail go, the prompt is re-anchored by a carrier.
 const rr = makeSession()
 const reroll = plugin.applyRecall(rr, { action: 'reroll', seq: 4 })
 const carrier = rr.appended[0]
  // Unlike a tombstone, the carrier re-anchors the original prompt text.
  if (carrier.type !== 'user/message' || carrier.data.role !== 'user' || carrier.surfaceOp.op !== 'replace' || carrier.surfaceOp.startSeq !== 2 || carrier.surfaceOp.endSeq !== 4 || JSON.stringify(carrier.sourceEventSeqs) !== JSON.stringify([2, 4])) fail(`carrier ${JSON.stringify({ ...carrier, data: { ...carrier.data, id: String(carrier.data.id) } })}`)
  if (carrier.data.source.kind !== 'user' || carrier.data.source.producer !== 'message-recall' || carrier.data.source.action !== 'reroll' || carrier.data.source.rerollPromptSeq !== 2 || JSON.stringify(carrier.data.source.removed) !== JSON.stringify([4]) || text(carrier) !== 'hello' || plugin.isRerollCarrier(carrier) !== true) fail(`reroll carrier ${JSON.stringify(carrier.data.source)} text ${text(carrier)}`)
  if (session.isReplacementSurfaceEvent(carrier) !== true || session.isAppendSurfaceEvent(carrier) !== false) fail('real 0.4.0 surface guards do not read the carrier as a replacement')
  if (reroll.action !== 'reroll' || reroll.targetSeq !== 4 || rr.appended.length !== 1) fail(`reroll ${JSON.stringify(reroll)}`)
  // The carrier now stands in for the prompt: locating seq 2 lands on it.
  const located = plugin.applyRecall(rr, { action: 'delete', seq: 2 })
  expectReplacement(rr.appended[1], 7, 7, [7])
  if (JSON.stringify(located.removed) !== JSON.stringify([2, 7]) || JSON.stringify(rr.nodes) !== JSON.stringify([0, 8])) fail(`delete through carrier ${JSON.stringify(located)} surface ${JSON.stringify(rr.nodes)}`)
  report.checks.reroll = { action: reroll.action, removed: reroll.removed, carrierSeq: carrier.seq, carrierAction: carrier.data.source.action, surface: rr.nodes.slice() }

  // System prompts are never deletable.
  refused = ''
  try { plugin.applyRecall(makeSession(), { action: 'delete', seq: 0 }) } catch (error) { refused = error.code }
  if (refused !== 'NOT_DELETABLE') fail(`delete system -> ${refused}`)
  refused = ''
  try { plugin.applyRecall(makeSession(), { action: 'recall', seq: 4 }) } catch (error) { refused = error.code }
  if (refused !== 'NOT_A_USER_MESSAGE') fail(`recall assistant -> ${refused}`)
  report.checks.refusals = { system: 'NOT_DELETABLE', assistant: 'NOT_A_USER_MESSAGE' }

  // Legacy empty tombstones are repaired in place with a non-empty placeholder.
 const legacy = { type: 'user/message', seq: 7, time: now, surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 }, sourceEventSeqs: [2], data: createUserMessage({ content: [], source: { kind: 'user', producer: 'message-recall', action: 'delete', removed: [2], kinds: ['user'] } }) }
 const legacyAppended = []
  const legacyEvents = makeSession().events.concat(legacy)
  const legacySurface = [0, legacy.seq]
 const legacySession = {
    snapshotEvents: () => legacyEvents.slice(),
    surface: { nodes: legacySurface },
    append(type, data, opts) {
      const event = { type, seq: legacyEvents.length, time: now, data, ...opts }
      legacyEvents.push(event)
      legacySurface.splice(legacySurface.indexOf(opts.surfaceOp.startSeq), 1, event.seq)
      legacyAppended.push(event)
      return event
    },
 }
 if (plugin.isLegacyTombstone(legacy) !== true) fail('fixture is not a legacy tombstone')
 const migrated = plugin.migrateLegacyTombstones(legacySession)
 const repair = legacyAppended[0]
  if (migrated !== 1 || legacyAppended.length !== 1 || repair.data.source.action !== 'migrate' || repair.data.source.originalAction !== 'delete' || JSON.stringify(repair.data.source.removed) !== JSON.stringify([2]) || repair.surfaceOp.startSeq !== 7 || repair.surfaceOp.endSeq !== 7 || text(repair) !== plugin.PLACEHOLDER_TEXT || plugin.isLegacyTombstone(repair) !== false) fail(`migrate ${JSON.stringify({ migrated, repair: repair && { ...repair, data: { ...repair.data, id: String(repair.data.id) } } })}`)
  // Idempotent: the repaired node left the surface, so a second pass appends nothing.
  if (plugin.migrateLegacyTombstones(legacySession) !== 0 || legacyAppended.length !== 1) fail(`second migrate pass appended ${legacyAppended.length - 1} events`)
  report.checks.migrate = { migrated, action: repair.data.source.action, originalAction: repair.data.source.originalAction, removed: repair.data.source.removed, span: [7, 7], content: text(repair) }

  // Pure message guards used by the agent/pre-step listener.
  const blank = plugin.guardBlankUserMessages([{ role: 'user', content: [] }, { role: 'assistant', content: [] }, { role: 'user', content: [{ type: 'text', text: ' ' }] }])
  if (blank.count !== 1 || blank.messages[0].content[0].text !== plugin.PLACEHOLDER_TEXT || blank.messages[1].content.length !== 0 || blank.messages[2].content[0].text !== ' ') fail(`guardBlankUserMessages ${JSON.stringify(blank)}`)
  const wake = plugin.rewriteRerollWakeMessages([{ role: 'user', source: { kind: 'user', producer: 'message-recall', action: plugin.REROLL_WAKE_ACTION } }, { role: 'user', source: { kind: 'user' } }])
  if (wake.count !== 1 || wake.messages[0].source.kind !== 'runtime-context' || wake.messages[1].source.kind !== 'user') fail(`rewriteRerollWakeMessages ${JSON.stringify(wake)}`)
  report.checks.guards = 'ok'

  report.ok = true
} catch (error) {
  fail(error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error))
}
console.log(JSON.stringify(report))
