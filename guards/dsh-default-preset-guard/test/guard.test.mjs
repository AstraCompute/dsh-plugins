import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ORIGINAL, STATUS_PATH, VERSION,
  chooseFallback, createGuard, formatReason, isPresetFailure, resolveConfig, shouldRedirect,
} from '../index.js';

/**
 * dsh-default-preset-guard 的回归：包装的是注册表的 resolve()，锁住的是
 * 「默认预设失效 → 新会话改用健康预设 → 修好后自动恢复」这条契约，
 * 以及包装本身可撤销、不吞掉无关错误。
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');

function remoteError(code, message) {
  const error = new Error(message);
  error.isDSHRemoteError = true;
  error.code = code;
  return error;
}

/**
 * Minimal stand-in for the registry: the three members the guard uses. A class, like
 * the real AgentPresetRegistry, so resolve() is a prototype method the guard shadows.
 */
class FakeRegistry {
  constructor({ defaultId = 'developer', broken = new Set(), missing = new Set(), rows } = {}) {
    this.defaultId = defaultId;
    this.broken = broken;
    this.missing = missing;
    this.roster = rows ?? [
    { id: 'developer', name: '开发者模式', order: 7 },
    { id: 'standard', name: '标准', order: 1 },
    { id: 'cordis', name: '创造模式', order: 5 },
    { id: 'chat', name: '聊天', order: 2 },
  ];
  }

  async resolve(id) {
    const wanted = id ?? this.defaultId;
    if (this.missing.has(wanted)) throw remoteError('agent-preset/not-found', `Unknown agent preset: ${wanted}`);
    return this.broken.has(wanted) ? { id: wanted, broken: `row (${wanted}): never started` } : { id: wanted };
  }

  async list() {
    return this.roster.map((row) => this.broken.has(row.id) || this.missing.has(row.id) ? { ...row, broken: 'unusable' } : row);
  }
}

const fakeRegistry = (options) => new FakeRegistry(options);

function logging() {
  const lines = { warn: [], info: [] };
  return { lines, warn: (m) => lines.warn.push(m), info: (m) => lines.info.push(m) };
}

const config = resolveConfig({});

test('package.json 声明了一个自包含的 bundle，Host 与 Client 两半都能被解析到', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'dsh-default-preset-guard');
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh?.client?.platform, 'web');
  assert.deepEqual(pkg.dsh?.client?.inject, ['@deepseek-ai/dsh-client-ui-conversation', '@deepseek-ai/dsh-client-locale']);
  assert.equal(pkg.exports['.'], './index.js');
  assert.equal(pkg.exports['./client'], './client.js');
  for (const entry of pkg.files) {
    if (entry.includes('*')) {
      const [dir, glob] = entry.split('/');
      assert.ok(existsSync(resolve(root, dir)) && readDirNames(dir).some((f) => f.endsWith(glob.slice(1))), `files 声明的 ${entry} 没有匹配文件`);
    } else {
      assert.ok(existsSync(resolve(root, entry)), `files 声明的 ${entry} 不存在`);
    }
  }
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    if (target.includes('*')) continue;
    assert.ok(existsSync(resolve(root, target)), `exports[${subpath}] 指向的 ${target} 不存在`);
  }
});

function readDirNames(dir) {
  // Windows 没有 `ls`（spawnSync 拿到 null stdout 再 .trim() 会抛 TypeError）；readdirSync 跨平台且不依赖 PATH。
  return readdirSync(resolve(root, dir));
}

test('engines.dsh 以实测宿主为下界（带预发布后缀），并覆盖到 0.5.0 之前', () => {
  const range = JSON.parse(read('package.json')).engines?.dsh;
  assert.equal(range, '>=0.4.0-rc.1 <0.5.0');
  const m = /^>=(\S+)\s+<(\S+)$/.exec(range);
  assert.ok(m, `不支持的范围写法：${range}`);
  const parse = (v) => { const x = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v); assert.ok(x, v); return { c: x.slice(1, 4).map(Number), p: x[4] ?? null }; };
  const cmp = (a, b) => { for (let i = 0; i < 3; i += 1) if (a.c[i] !== b.c[i]) return a.c[i] - b.c[i]; if (a.p === b.p) return 0; if (a.p === null) return 1; if (b.p === null) return -1; return a.p < b.p ? -1 : 1; };
  const ok = (v) => { const x = parse(v); return cmp(x, parse(m[1])) >= 0 && cmp(x, parse(m[2])) < 0; };
  assert.ok(ok('0.4.0-rc.1'), '实测宿主 0.4.0-rc.1 必须在范围内');
  assert.ok(ok('0.4.0'));
  assert.ok(!ok('0.3.0-rc.4'));
  assert.ok(!ok('0.5.0'));
});

test('patch 只插入一行与包同名的 Host 插件；Client 半边由 dsh.client 声明而非 Loader 行', () => {
  const patch = read('cordis.patch.yml');
  assert.match(patch, /^- insert:\n\s+- id: default-preset-guard\n\s+name: dsh-default-preset-guard\n\s+config: \{\}\n$/m);
  assert.doesNotMatch(patch, /\/client/);
});

test('client.js 语法有效，且与 Host 半边约定同一个状态路径', () => {
  const check = spawnSync(process.execPath, ['--check', resolve(root, 'client.js')], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  const client = read('client.js');
  assert.ok(client.includes(`'${STATUS_PATH}'`), 'client 应请求 Host 暴露的状态路径');
  assert.ok(client.includes(`id: 'dsh-default-preset-guard'`), '浏览器模块 id 必须等于包名');
  assert.match(client, /const SLOT = 'conversation\.input\.left';/, '提示应注册在两种输入形态都会渲染的工具栏槽');
  assert.match(client, /ctx\.slots\.inject\(SLOT, /);
  assert.doesNotMatch(client, /DEBUG-dpg/, '不得残留调试标记');
});

test('resolveConfig 合并默认值并拒绝非法配置', () => {
  assert.deepEqual(resolveConfig(undefined), resolveConfig({}));
  assert.equal(resolveConfig({ fallback: 'cordis' }).fallback, 'cordis');
  assert.throws(() => resolveConfig({ fallback: '' }), /fallback/);
  assert.throws(() => resolveConfig({ scope: 'everything' }), /scope/);
  assert.throws(() => resolveConfig({ recheckSeconds: -1 }), /recheckSeconds/);
  assert.throws(() => resolveConfig({ maxReasonChars: 10 }), /maxReasonChars/);
  assert.ok(Object.isFrozen(resolveConfig({})));
});

test('shouldRedirect：默认预设（含未指定）始终归守护管，其他预设只在 scope=any 时接管', () => {
  const args = { defaultId: 'developer', scope: 'default' };
  assert.equal(shouldRedirect({ ...args, requested: undefined }), true);
  assert.equal(shouldRedirect({ ...args, requested: 'developer' }), true);
  assert.equal(shouldRedirect({ ...args, requested: 'cordis' }), false);
  assert.equal(shouldRedirect({ defaultId: 'developer', scope: 'any', requested: 'cordis' }), true);
});

test('isPresetFailure 只认注册表的两个结构性 RemoteError', () => {
  assert.equal(isPresetFailure(remoteError('agent-preset/invalid', 'x')), true);
  assert.equal(isPresetFailure(remoteError('agent-preset/not-found', 'x')), true);
  assert.equal(isPresetFailure(remoteError('agent-preset/locked', 'x')), false);
  assert.equal(isPresetFailure(new Error('agent-preset/invalid')), false);
  assert.equal(isPresetFailure(undefined), false);
});

test('chooseFallback：优先配置项，跳过失效与缺失的候选，绝不回到失效的预设本身', async () => {
  const registry = fakeRegistry({ broken: new Set(['developer', 'standard']) });
  // 与 createGuard 一致：传入绑定到实例的 resolve
  const picked = await chooseFallback({ resolve: registry.resolve.bind(registry), preferred: 'standard', wanted: 'developer', ids: ['developer', 'standard', 'cordis', 'chat'] });
  assert.equal(picked.id, 'cordis', 'standard 失效时应按名册顺序取下一个');
  const missing = fakeRegistry({ missing: new Set(['standard', 'cordis']) });
  const picked2 = await chooseFallback({ resolve: missing.resolve.bind(missing), preferred: 'standard', wanted: 'developer', ids: ['developer', 'standard', 'cordis', 'chat'] });
  assert.equal(picked2.id, 'chat');
  const allBroken = fakeRegistry({ broken: new Set(['developer', 'standard', 'cordis', 'chat']) });
  const none = await chooseFallback({ resolve: allBroken.resolve.bind(allBroken), preferred: 'standard', wanted: 'developer', ids: ['developer', 'standard', 'cordis', 'chat'] });
  assert.equal(none, undefined);
  const wantedOnly = await chooseFallback({ resolve: registry.resolve.bind(registry), preferred: 'developer', wanted: 'developer', ids: ['developer'] });
  assert.equal(wantedOnly, undefined, '失效的预设本身不能成为回退目标');
});

test('formatReason 折叠空白并按上限截断', () => {
  assert.equal(formatReason('  a\n b   c  '), 'a b c');
  assert.equal(formatReason('x'.repeat(50), 40).length, 40);
  assert.ok(formatReason('x'.repeat(50), 40).endsWith('…'));
  assert.equal(formatReason(undefined), '');
});

test('默认预设失效：未指定或显式指定默认预设的新会话都改用 fallback，并报告原因', async () => {
  const registry = fakeRegistry({ broken: new Set(['developer']) });
  const { lines, warn, info } = logging();
  const guard = createGuard({ registry, config, warn, info });
  guard.wrap();

  const implicit = await registry.resolve();
  assert.deepEqual(implicit, { id: 'standard' }, '未指定预设时应回退到 config.fallback');
  const explicit = await registry.resolve('developer');
  assert.deepEqual(explicit, { id: 'standard' });
  assert.equal(guard.state.active, true);
  assert.equal(guard.state.wanted, 'developer');
  assert.equal(guard.state.redirected, 2);

  const status = await guard.status();
  assert.equal(status.active, true);
  assert.equal(status.userDefault, 'developer');
  assert.equal(status.userDefaultName, '开发者模式');
  assert.equal(status.fallback, 'standard');
  assert.equal(status.fallbackName, '标准');
  assert.match(status.reason, /never started/);
  assert.deepEqual(status.healthy, ['standard', 'cordis', 'chat']);
  assert.equal(lines.warn.length, 1, '进入失效状态只告警一次，不随会话数刷屏');
  assert.equal(lines.info.length, 2, '每次改用都记一条 info');
});

test('显式选择的失效非默认预设保持宿主原有行为；scope=any 时同样回退', async () => {
  const registry = fakeRegistry({ broken: new Set(['developer', 'cordis']) });
  const guard = createGuard({ registry, config, warn: () => {}, info: () => {} });
  guard.wrap();
  const untouched = await registry.resolve('cordis');
  assert.equal(untouched.broken, 'row (cordis): never started', 'scope=default 不接管非默认预设');
  assert.equal(guard.state.redirected, 0);
  guard.unwrap();

  const anyRegistry = fakeRegistry({ broken: new Set(['cordis']) });
  const anyGuard = createGuard({ registry: anyRegistry, config: resolveConfig({ scope: 'any' }), warn: () => {}, info: () => {} });
  anyGuard.wrap();
  assert.deepEqual(await anyRegistry.resolve('cordis'), { id: 'standard' });
  assert.equal(anyGuard.state.active, true);
});

test('默认预设健康时完全透传，不产生任何日志', async () => {
  const registry = fakeRegistry();
  const { lines, warn, info } = logging();
  const guard = createGuard({ registry, config, warn, info });
  guard.wrap();
  assert.deepEqual(await registry.resolve(), { id: 'developer' });
  assert.deepEqual(await registry.resolve('cordis'), { id: 'cordis' });
  await guard.recheck();
  assert.equal(guard.state.active, false);
  assert.equal((await guard.status()).active, false);
  assert.equal((await guard.status()).reason, null);
  assert.deepEqual(lines, { warn: [], info: [] });
});

test('默认预设所在插件被整个跳过（not-found）同样回退；无关错误原样抛出', async () => {
  const registry = fakeRegistry({ missing: new Set(['developer']) });
  const guard = createGuard({ registry, config, warn: () => {}, info: () => {} });
  guard.wrap();
  assert.deepEqual(await registry.resolve('developer'), { id: 'standard' });
  assert.match(guard.state.reason, /Unknown agent preset: developer/);
  guard.unwrap();

  const foreign = fakeRegistry();
  foreign.resolve = async () => { throw new Error('disk on fire'); };
  const original = foreign.resolve;
  const g2 = createGuard({ registry: foreign, config, warn: () => {}, info: () => {} });
  g2.wrap();
  await assert.rejects(foreign.resolve('developer'), /disk on fire/);
  assert.equal(g2.state.active, false, '无关错误不改变守护状态');
  g2.unwrap();
  assert.equal(foreign.resolve, original);
});

test('没有任何健康预设时不伪造成功：返回失效结果，由宿主照常报错', async () => {
  const registry = fakeRegistry({ broken: new Set(['developer', 'standard', 'cordis', 'chat']) });
  const guard = createGuard({ registry, config, warn: () => {}, info: () => {} });
  guard.wrap();
  const result = await registry.resolve();
  assert.equal(result.id, 'developer');
  assert.ok(result.broken);
  const status = await guard.status();
  assert.equal(status.active, true);
  assert.equal(status.fallback, null);
  assert.deepEqual(status.healthy, []);
});

test('预设修好后 recheck 察觉恢复：状态回到健康并记录一条恢复日志', async () => {
  const broken = new Set(['developer']);
  const registry = fakeRegistry({ broken });
  const { lines, warn, info } = logging();
  const guard = createGuard({ registry, config, warn, info });
  guard.wrap();
  await registry.resolve();
  assert.equal(guard.state.active, true);
  broken.clear();
  await guard.recheck();
  assert.equal(guard.state.active, false);
  assert.equal(guard.state.since, 0);
  assert.equal((await guard.status()).active, false);
  assert.equal(lines.info.filter((m) => /已恢复/.test(m)).length, 1);
  assert.deepEqual(await registry.resolve(), { id: 'developer' }, '恢复后新会话重新使用默认预设');
});

test('wrap/unwrap 可逆：安装为实例自有属性，撤销后恢复原型方法且不影响他人的覆盖', async () => {
  const registry = fakeRegistry({ broken: new Set(['developer']) });
  const prototype = Object.getPrototypeOf(registry);
  const original = registry.resolve;
  const guard = createGuard({ registry, config, warn: () => {}, info: () => {} });
  guard.wrap();
  assert.equal(Object.hasOwn(registry, 'resolve'), true);
  assert.notEqual(registry.resolve, original);
  assert.equal(prototype.resolve, original, '不得改写原型上的方法');
  guard.unwrap();
  assert.equal(Object.hasOwn(registry, 'resolve'), false);
  assert.equal(registry.resolve, original);
  guard.unwrap(); // 重复撤销必须安全
  assert.equal(registry.resolve, original);

  const custom = fakeRegistry();
  const own = async () => ({ id: 'custom' });
  custom.resolve = own;
  const g3 = createGuard({ registry: custom, config, warn: () => {}, info: () => {} });
  g3.wrap();
  g3.unwrap();
  assert.equal(custom.resolve, own, '实例原有的自有属性应原样恢复');
});

test('导出的常量与 cordis 约定一致', () => {
  assert.equal(ORIGINAL, Symbol.for('cordis.original'));
  assert.equal(STATUS_PATH, '/dsh-default-preset-guard');
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
});
