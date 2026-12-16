import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * dsh-developer-mode 的 bundle 结构与兼容性回归。
 * 这个 bundle 没有运行时代码，能被自动化锁住的就是：manifest 声明的东西都真实存在、
 * patch 只插入一条 developer 预设、不再依赖 DSH 0.2.2-rc.1 已移除的子路径、
 * engines.dsh 覆盖当前实测宿主、SKILL 正文不会触发 tool-result-pruner 的裁剪。
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));
const patch = read('cordis.patch.yml');

/** preset 里 tool-result-pruner 的阈值；渲染结果超过它会在压缩时被裁掉尾部章节。 */
const PRUNER_THRESHOLD_CHARS = 8192;
/** `<skill_resources>` 前言的字符预算（实测约 163，留余量）。 */
const PREAMBLE_BUDGET_CHARS = 400;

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
  assert.equal(pkg.name, 'dsh-developer-mode');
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
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    if (target.includes('*')) continue;
    assert.ok(existsSync(resolve(root, target)), `exports[${subpath}] 指向的 ${target} 不存在`);
  }
  assert.equal(pkg.repository?.directory, 'presets/dsh-developer-mode');
});

test('patch 只插入一条 developer 预设，且不再引用 DSH 0.2.2-rc.1 移除的 list-agents 子路径', () => {
  assert.match(patch, /^- insert:/m);
  const presetRows = patch.match(/name: '@deepseek-ai\/dsh-agent-preset'/g) ?? [];
  assert.equal(presetRows.length, 1, 'patch 里应恰好有一条 dsh-agent-preset 行');
  assert.match(patch, /- id: preset-developer\n\s+name: '@deepseek-ai\/dsh-agent-preset'\n\s+config:\n\s+id: developer\n/);
  assert.match(patch, /\n\s+order: 5\n/);
  // list_agents 已并入 dsh-tool-subagent-control 主插件；保留旧子路径行会让整个预设在 0.3.x 被判 broken
  // （注释里允许出现这个子路径名，这里只禁止真正的 Loader 行）
  assert.doesNotMatch(patch, /id:\s*tool-subagent-list-agents\b/);
  assert.doesNotMatch(patch, /name:\s*'@deepseek-ai\/dsh-tool-subagent-control\/list-agents'/);
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-subagent-control'\n/);
});

test('engines.dsh 从去掉 list-agents 行的版本起算，并覆盖当前实测宿主', () => {
  const range = pkg.engines?.dsh;
  assert.equal(range, '>=0.2.2-rc.1 <0.4.0');
  assert.ok(satisfies(range, '0.3.0-rc.2'), '实测宿主 0.3.0-rc.2 必须在范围内');
  assert.ok(satisfies(range, '0.3.5'), '0.3.x 正式版应在范围内');
  assert.ok(!satisfies(range, '0.2.1-rc.5'), '0.2.1 仍需要 list-agents 行，不应落在范围内');
  assert.ok(!satisfies(range, '0.4.0'), '0.4.0 未验证，应排除');
});

test('技能与本地化资源齐全，SKILL 正文给 tool-result-pruner 阈值留有余量', () => {
  const references = readdirSync(resolve(root, 'skills/dev-workflow/references'))
    .filter((f) => f.endsWith('.md'))
    .sort();
  assert.deepEqual(references, [
    'architecture-design.md',
    'delivery-template.md',
    'engineering-standards.md',
    'git-github.md',
    'review-checklist.md',
  ]);
  for (const reference of references) {
    assert.ok(read(`skills/dev-workflow/references/${reference}`).trim().length > 0, `${reference} 为空`);
  }

  const skillChars = Array.from(read('skills/dev-workflow/SKILL.md')).length;
  const budget = PRUNER_THRESHOLD_CHARS - PREAMBLE_BUDGET_CHARS;
  assert.ok(skillChars <= budget, `SKILL.md ${skillChars} 字符，超过预算 ${budget}（阈值 ${PRUNER_THRESHOLD_CHARS}）`);

  for (const locale of ['zh', 'en']) {
    const meta = JSON.parse(read(`locale/${locale}.json`)).meta;
    assert.ok(meta?.title, `locale/${locale}.json 缺少 meta.title`);
    assert.ok(meta?.description, `locale/${locale}.json 缺少 meta.description`);
  }
  assert.ok(existsSync(resolve(root, 'icon.svg')));
  assert.ok(existsSync(resolve(root, 'LICENSE')));
});
