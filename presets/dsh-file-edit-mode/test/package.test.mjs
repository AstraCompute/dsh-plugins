import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * dsh-file-edit-mode 的 bundle 结构与兼容性回归。
 * 预设本身是声明式的，能被自动化锁住的是：manifest 声明的文件都真实存在、
 * engines.dsh 覆盖当前实测宿主（下界原样带预发布后缀）、
 * patch 不引用 DSH 0.3.0-rc.3 / rc.4 已移除的包与配置键。
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));
const patch = read('cordis.patch.yml');

/** 只认 `>=a <b` 形式（与 engines.dsh 的写法一致）的预发布版本判断。 */
function parseVersion(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version);
  assert.ok(m, `不是合法版本号：${version}`);
  return { core: m.slice(1, 4).map(Number), pre: m[4] ?? null };
}

function compareVersion(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i];
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === null) return 1; // 同一 core 下，不带预发布后缀的版本更高
  if (b.pre === null) return -1;
  return a.pre < b.pre ? -1 : 1;
}

function satisfies(range, version) {
  const m = /^>=(\S+)\s+<(\S+)$/.exec(range);
  assert.ok(m, `不支持的范围写法：${range}`);
  const v = parseVersion(version);
  return compareVersion(v, parseVersion(m[1])) >= 0 && compareVersion(v, parseVersion(m[2])) < 0;
}

test('package.json 声明了一个自包含的 DSH bundle，声明的文件都真实存在', () => {
  assert.equal(pkg.name, 'dsh-file-edit-mode');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml');

  for (const entry of pkg.files) {
    if (entry.endsWith('/**')) {
      const dir = entry.slice(0, -3);
      assert.ok(existsSync(resolve(root, dir)), `files 声明的目录 ${dir} 不存在`);
      assert.ok(readdirSync(resolve(root, dir)).length > 0, `files 声明的目录 ${dir} 为空`);
    } else if (entry.includes('*')) {
      const [dir, glob] = entry.split('/');
      const files = readdirSync(resolve(root, dir));
      assert.ok(files.some((f) => f.endsWith(glob.slice(1))), `files 声明的 ${entry} 没有匹配文件`);
    } else {
      assert.ok(existsSync(resolve(root, entry)), `files 声明的 ${entry} 不存在`);
    }
  }
});

test('engines.dsh 以当前实测宿主为下界（带预发布后缀），并覆盖到 0.5.0 之前', () => {
  const range = pkg.engines?.dsh;
  // 下界原样写运行版本（含预发布后缀）：按 dsh-version.md，`^0.4.1` 会拒绝 0.4.1-alpha.1；
  // v1.0.4 起 tool-cua 按包存在与否条件启用，0.4.0-rc.x 宿主可以装；下界取本轮 Windows 实机
  // 验证宿主 0.4.0-rc.2（更早的 0.4.0 预发布未经实机验证，排除）。
  assert.equal(range, '>=0.4.0-rc.2 <0.5.0');
  assert.ok(satisfies(range, '0.4.0-rc.2'), '实测宿主 0.4.0-rc.2 必须在范围内');
  assert.ok(satisfies(range, '0.4.0'), '0.4.0 正式版应在本预设的兼容范围内（tool-cua 自动禁用）');
  assert.ok(satisfies(range, '0.4.1-alpha.1'), '实测宿主 0.4.1-alpha.1 必须在范围内');
  assert.ok(satisfies(range, '0.4.1'), '0.4.1 正式版应在范围内');
  assert.ok(satisfies(range, '0.4.3'), '0.4.x 应在范围内');
  assert.ok(!satisfies(range, '0.4.0-rc.1'), '0.4.0-rc.1 未实机验证，应排除');
  assert.ok(!satisfies(range, '0.3.0-rc.2'), '0.3.x 宿主不再作为验证目标，应排除');
  assert.ok(!satisfies(range, '0.5.0'), '0.5.0 未验证，应排除');
});

test('v1.0.3 契约：对齐 0.4.1-alpha.1 内置 standard 预设基线（progress-updates、tool-cua）', () => {
  assert.match(patch, /- id: progress-updates\n\s+name: '@deepseek-ai\/dsh-progress-updates'\n\s+- id: agent-instructions\n/);
  // 指南 v0.4.1-alpha.1/cua-preset-tools：本预设走原生逐个工具，暴露 cua_run_code，紧跟 tool-jobs。
  // v1.0.4 起 name 与 config 之间多一行 disabled（见下一个测试），注释行允许夹杂。
  assert.match(patch, /- id: tool-jobs\n\s+name: '@deepseek-ai\/dsh-tool-jobs'\n\s+- id: tool-cua\n\s+name: '@deepseek-ai\/dsh-tool-cua'\n(?:\s+#[^\n]*\n)*\s+disabled: !!js[^\n]*\n\s+config:\n\s+exposedTool: cua_run_code\n/);
});

test('v1.0.4 契约：tool-cua 行按 @deepseek-ai/dsh-tool-cua 是否可解析条件启用（0.4.0-rc.x 兼容）', () => {
  // 0.4.0-rc.x 的 app.asar 没有 @deepseek-ai/dsh-tool-cua；无条件保留该行会让整个预设在激活时
  // import 失败（实测宿主 0.4.0-rc.2），新会话无法创建。disabled 行不会被 Loader import。
  const row = patch.match(/- id: tool-cua\n\s+name: '@deepseek-ai\/dsh-tool-cua'\n((?:[^\n]*\n)+?)\s+config:/)?.[1] ?? '';
  assert.match(row, /disabled: !!js "!ctx\.get\('pluginPackages'\)\?\.packageOf\('@deepseek-ai\/dsh-tool-cua', baseUrl\)"/,
    'tool-cua 行必须用 pluginPackages.packageOf 探测本包，取反后作为 disabled（缺失/服务不可用 → 禁用）');
  assert.doesNotMatch(patch, /name:\s*!!js/);
});

test('patch 只插入 file-edit 预设，且不引用 0.4.0-alpha.1 已移除的包与配置键', () => {
  // 升级指南 v0.3.0-rc.3/workflow-ralph-removal、v0.3.0-rc.4/tool-registry-selector、
  // v0.3.0-rc.4/compaction-basic-retain-keys：这些条目任一残留都会让整个预设被判 agent-preset/invalid。
  assert.match(patch, /- id: preset-file-edit\n\s+name: '@deepseek-ai\/dsh-agent-preset'\n\s+config:\n\s+id: file-edit/);
  for (const removed of [
    '@deepseek-ai/dsh-workflow-ptc',
    '@deepseek-ai/dsh-tool-workflow',
    '@deepseek-ai/dsh-client-ui-workflow-run',
    '@deepseek-ai/dsh-tool-ralph',
    '@deepseek-ai/dsh-agent-tool-presentation',
  ]) {
    assert.ok(!patch.includes(removed), `patch 仍引用已移除的 ${removed}`);
  }
  assert.ok(!patch.includes('workflowEngine'), 'patch 仍有只服务 workflow 的 workflowEngine 隔离');
  assert.ok(!patch.includes('compactionRetries'), 'compaction-basic 已拒绝 compactionRetries');
  // 预设未指定根注册表，按 tool-registry-selector 指引继承最近的根注册表；不要再插第二个根注册表。
  assert.ok(!/dsh-tool-registry-(native|ptc)/.test(patch), 'preset 不应挂载根工具注册表');
});
