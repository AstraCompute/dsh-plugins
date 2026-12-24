/**
 * Local-fork contract tests (node --test, no npm install needed).
 *
 * Structure: the manifest, the bundle patch and the Client module id must agree,
 * the Host/Client wire must match, and the 0.4.0 adaptation must stay in place.
 *
 * Host half: `helpers/host-import.mjs` runs under Electron-as-node so Node can read
 * inside app.asar, imports the installed @deepseek-ai/dsh-llm and
 * @deepseek-ai/dsh-session entries, asserts the names the Host half uses are
 * functions, then loads lib/main.js itself against those exports and drives its
 * pure logic over synthetic Session logs.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (relative) => readFileSync(path.join(root, relative), 'utf8')
const pkg = JSON.parse(read('package.json'))
const client = read('lib/client.js')
const host = read('lib/main.js')
const patch = read('cordis.patch.yml')

const NAME = 'dsh-message-recall-local'
const VERSION = '0.3.1-local.1'
const ENGINES = '>=0.4.0-alpha.1 <0.5.0'
const UPSTREAM = '@kyle123740/dsh-message-recall'

/** Compare two loose versions (`0.4.0-alpha.1` sorts before `0.4.0`). */
function compareVersions(a, b) {
  const parse = (version) => {
    const [core, ...pre] = version.split('-')
    const numbers = core.split('.').map(Number)
    return { numbers, pre: pre.join('-').split('.').filter(Boolean) }
  }
  const left = parse(a)
  const right = parse(b)
  for (let index = 0; index < 3; index += 1) {
    const difference = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0)
    if (difference !== 0) return Math.sign(difference)
  }
  if (left.pre.length === 0 && right.pre.length === 0) return 0
  if (left.pre.length === 0) return 1
  if (right.pre.length === 0) return -1
  for (let index = 0; index < Math.max(left.pre.length, right.pre.length); index += 1) {
    const l = left.pre[index]
    const r = right.pre[index]
    if (l === undefined) return -1
    if (r === undefined) return 1
    if (l === r) continue
    const ln = /^\d+$/.test(l)
    const rn = /^\d+$/.test(r)
    if (ln && rn) return Math.sign(Number(l) - Number(r))
    if (ln) return -1
    if (rn) return 1
    return l < r ? -1 : 1
  }
  return 0
}

/** Whether `version` satisfies `>=<lower> <<upper>` exactly as written in this fork. */
function satisfiesRange(version, range) {
  const match = /^>=(\S+) <(\S+)$/.exec(range)
  assert.ok(match, `unsupported range ${range}`)
  return compareVersions(version, match[1]) >= 0 && compareVersions(version, match[2]) < 0
}

/** Rows of the bundle patch, read without a YAML dependency (flat `insert` list). */
function patchRows(text) {
  const rows = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '')
    const id = /^\s*-?\s*id:\s*['"]?([^'"\s]+)['"]?\s*$/.exec(line)
    const name = /^\s*name:\s*['"]?([^'"\s]+)['"]?\s*$/.exec(line)
    if (id) rows.push({ id: id[1], name: undefined })
    else if (name && rows.length > 0) rows.at(-1).name = name[1]
  }
  return rows
}

test('manifest: local fork name, version, engines.dsh and widened peer ranges', () => {
  assert.equal(pkg.name, NAME)
  assert.equal(pkg.version, VERSION)
  assert.equal(pkg.engines.dsh, ENGINES)
  assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-llm'], ENGINES)
  assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-session'], ENGINES)
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.private, true, 'a local fork must not be published to npm')
  assert.equal(pkg.type, 'module')
})

test('manifest: Host and Client entries exist and are shipped', () => {
  assert.equal(pkg.exports['.'], './lib/main.js')
  assert.equal(pkg.exports['./client'], './lib/client.js')
  assert.equal(pkg.exports['./package.json'], './package.json')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  for (const file of ['lib/main.js', 'lib/client.js', 'cordis.patch.yml', 'LICENSE', 'README.md', 'README.en.md']) {
    assert.ok(existsSync(path.join(root, file)), `${file} is missing`)
  }
  for (const entry of ['lib', 'test', 'cordis.patch.yml']) assert.ok(pkg.files.includes(entry), `files must list ${entry}`)
})

test('bundle patch: one row, id message-recall, named after the fork package', () => {
  const rows = patchRows(patch)
  assert.deepEqual(rows, [{ id: 'message-recall', name: NAME }])
  assert.ok(patch.includes('- insert:'), 'the patch must be an insert layer')
})

test('client module: the ModuleLoader id equals the package name', () => {
  const match = /^window\.__ModuleLoader__\.load\(\{ id: "([^"]+)", factory: \(require\) => \{/m.exec(client)
  assert.ok(match, 'client.js must start with window.__ModuleLoader__.load({ id, factory })')
  assert.equal(match[1], NAME)
  // The upstream name may survive in comments (attribution), never as the module id.
  assert.doesNotMatch(client, /__ModuleLoader__\.load\(\{ id: "@kyle123740\//)
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.deepEqual(pkg.dsh.client.inject, [
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-conversation',
    '@deepseek-ai/dsh-client-ui-chat',
  ])
})

test('wire: Host and Client agree on route, plugin id and the overlay slot', () => {
  const hostRoute = /^const RECALL_PATH = "([^"]+)";/m.exec(host)
  const clientRoute = /^const ROUTE = "([^"]+)";/m.exec(client)
  assert.ok(hostRoute && clientRoute, 'both halves must declare the route')
  assert.equal(hostRoute[1], clientRoute[1])
  assert.equal(hostRoute[1], '/dsh-message-recall')
  assert.match(host, /^const PLUGIN_ID = "message-recall";/m)
  assert.match(client, /^const PLUGIN_ID = "message-recall";/m)
  assert.match(client, /^const NS = "message-recall";/m)
  assert.match(host, /^const name = "message-recall";/m)
  assert.match(host, /^const inject = \["sessions", "agents", "webServer"\];/m)
  assert.match(client, /^const inject = \["slots", "locale", "sessions"\];/m)
  assert.match(client, /ctx\.slots\.inject\("conversation\.input\.overlay"/)
  // 0.4.0-alpha.1: ctx.on listener options are an EventOptions object, never a boolean.
    assert.doesNotMatch(host, /ctx\.on\([^\n]*\},\s*(true|false)\)/)
})

test('client 0.4.0 adaptation: InputActions.focus is optional', () => {
  assert.match(client, /inputActions\?\.setDraft\(target\.text\);/)
  assert.match(client, /inputActions\?\.focus\?\.\(\);/, 'InputActions has no focus() in 0.4.0; the call must be optional')
  assert.doesNotMatch(client, /inputActions\?\.focus\(\);/, 'a bare focus() throws after a successful recall')
})

/** Load lib/client.js through a ModuleLoader shim; the factory only needs React hooks at call time. */
let clientModule = null
function loadClientModule() {
  if (clientModule !== null) return Promise.resolve(clientModule)
  let registration = null
  globalThis.window = { __ModuleLoader__: { load(value) { registration = value } } }
  return import(pathToFileURL(path.join(root, 'lib', 'client.js')).href).then(() => {
    delete globalThis.window
    assert.ok(registration, 'client.js must register through window.__ModuleLoader__.load')
    clientModule = registration.factory((specifier) => {
    assert.equal(specifier, 'react')
    return { createElement: () => null, useCallback: (fn) => fn, useEffect: () => {}, useState: () => [0, () => {}] }
    })
    return clientModule
  }, (error) => { delete globalThis.window; throw error })
}

test('client 0.4.0 adaptation: grouped Chat rows resolve to their Node key', async () => {
  const mod = await loadClientModule()
  const row = (attrs) => ({ dataset: attrs })
  assert.equal(mod.rowKey(row({ chatFlowKey: '13:input-messageabc' })), '13:input-messageabc')
  assert.equal(mod.rowKey(row({ chatFlowKey: '["14:assistant-step1:1","reasoning"]' })), '14:assistant-step1:1')
  assert.equal(mod.rowKey(row({ chatFlowKey: '["14:assistant-step1:1","reasoning"]', chatNodeKey: '14:assistant-step1:1' })), '14:assistant-step1:1')
  assert.equal(mod.rowKey(row({ chatFlowKey: '[not json' })), '[not json')
  assert.equal(mod.isMainPart(row({ chatGroupPart: undefined })), true)
  assert.equal(mod.isMainPart(row({ chatGroupPart: 'response' })), true)
  assert.equal(mod.isMainPart(row({ chatGroupPart: 'reasoning' })), false)
  assert.equal(mod.isMainPart(row({ chatGroupPart: 'process' })), false)
})

test('client: tombstone hiding derives from surfaceOp ranges and producer identity', async () => {
  const mod = await loadClientModule()
  const event = (seq, source, op) => ({ seq, type: 'user/message', surfaceOp: op, data: { source } })
  const window = { entries: [
    { type: 'event', event: event(30, { kind: 'user' }, 'append') },
    { type: 'event', event: event(40, { kind: 'user', producer: 'message-recall', action: 'delete', removed: [36] }, { op: 'replace', startSeq: 36, endSeq: 36 }) },
    { type: 'event', event: event(41, { kind: 'user', producer: 'other-plugin', action: 'delete', removed: [37] }, { op: 'replace', startSeq: 37, endSeq: 37 }) },
  ] }
  const notes = mod.tombstonesOf(window)
  assert.deepEqual(notes.map((note) => [note.seq, note.action, note.startSeq, note.endSeq, note.removed]), [[40, 'delete', 36, 36, [36]]])
  const hidden = mod.shadowRanges(notes)
  assert.equal(hidden(36), true)
  assert.equal(hidden(37), false, 'another producer\'s tombstone never hides a row')
  assert.equal(hidden(30), false)
  assert.equal(hidden(undefined), false)
})

test('README and LICENSE keep the upstream attribution and list the local changes', () => {
  for (const file of ['README.md', 'README.en.md']) {
    const text = read(file)
    assert.ok(text.includes(UPSTREAM), `${file} must name the upstream package`)
    assert.ok(text.includes('kyle123740'), `${file} must name the author`)
    assert.ok(text.includes('0.3.1'), `${file} must name the upstream version`)
    assert.ok(text.includes(NAME), `${file} must name the fork package`)
    assert.ok(text.includes('2026-12-24'), `${file} must carry the changelog date`)
  }
  const license = read('LICENSE')
  assert.ok(license.startsWith('MIT License'))
  assert.ok(license.includes('Copyright (c) 2026 kyle123740'))
})

test('lib/main.js and lib/client.js parse as ECMAScript modules', () => {
  for (const file of ['lib/main.js', 'lib/client.js']) {
    const result = spawnSync(process.execPath, ['--check', path.join(root, file)], { encoding: 'utf8' })
    assert.equal(result.status, 0, `${file}: ${result.stderr}`)
  }
})

test('Host half imports against the installed DSH exports and its logic holds on synthetic logs', (t) => {
  const electron = process.env.DSH_NODE_EXECUTABLE ?? '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
  if (!existsSync(electron)) {
    t.skip(`DSH Electron runtime not found at ${electron}; set DSH_NODE_EXECUTABLE`)
    return
  }
  const anchor = process.env.DSH_INSTALL_DIR
    ?? path.resolve(path.dirname(electron), '..', 'Resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh')
  const result = spawnSync(electron, [
    path.join(root, 'test', 'helpers', 'host-import.mjs'),
    anchor,
    path.join(root, 'lib', 'main.js'),
  ], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  assert.equal(result.status, 0, `host-import helper failed:\n${result.stderr}\n${result.stdout}`)
  const report = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
  assert.equal(report.ok, true, report.error)

  for (const [specifier, names] of Object.entries({
    '@deepseek-ai/dsh-llm': ['createUserMessage'],
    '@deepseek-ai/dsh-session': ['SessionId', 'isReplacementSurfaceEvent'],
  })) {
    const installed = report.packages[specifier]
    assert.ok(satisfiesRange(installed.version, ENGINES), `${specifier} ${installed.version} is outside ${ENGINES}`)
    for (const name of names) assert.equal(installed.exports[name], 'function', `${specifier}.${name}`)
  }
  assert.equal(report.checks.pluginLoaded, true)
  assert.deepEqual(report.checks.hostExports, {
    name: 'message-recall', inject: ['sessions', 'agents', 'webServer'], apply: 'function', RECALL_PATH: '/dsh-message-recall', PLUGIN_ID: 'message-recall',
  })
  for (const entry of report.clientInject ?? []) {
    assert.ok(entry.version, `dsh.client.inject entry ${entry.specifier} must be installed`)
  }
  assert.deepEqual(report.checks.recall, {
    span: [2, 4], removed: [2, 4], kinds: ['user', 'assistant'], surface: [0, 7], role: 'user', sourceKind: 'user', producer: 'message-recall', content: '[已撤回]',
  })
  assert.deepEqual(report.checks.recallWithoutReply, { removed: [2], surface: [0, 7, 4] })
  assert.deepEqual(report.checks.delete, { action: 'delete', removed: [4], kinds: ['assistant'], surface: [0, 2, 7] })
  assert.deepEqual(report.checks.deleteFrom, { action: 'deleteFrom', removed: [2, 4], surface: [0, 7] })
  assert.equal(report.checks.replacedTarget, 'TARGET_NOT_FOUND')
  assert.equal(report.checks.reroll.carrierAction, 'reroll')
  assert.deepEqual(report.checks.refusals, { system: 'NOT_DELETABLE', assistant: 'NOT_A_USER_MESSAGE' })
  assert.equal(report.checks.migrate.migrated, 1)
  assert.equal(report.checks.migrate.content, '[已撤回]')
  assert.equal(report.checks.guards, 'ok')
})
