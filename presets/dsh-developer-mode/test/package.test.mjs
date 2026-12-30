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
  // 5 已被官方 cordis 预设、6 已被 file-edit 预设占用，避免名册排序歧义
  assert.match(patch, /\n\s+order: 7\n/);
  // list_agents 已并入 dsh-tool-subagent-control 主插件；保留旧子路径行会让整个预设在 0.3.x 被判 broken
  // （注释里允许出现这个子路径名，这里只禁止真正的 Loader 行）
  assert.doesNotMatch(patch, /id:\s*tool-subagent-list-agents\b/);
  assert.doesNotMatch(patch, /name:\s*'@deepseek-ai\/dsh-tool-subagent-control\/list-agents'/);
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-subagent-control'\n/);
});

test('v0.3 契约：挂载官方 dsh-doc 技能面、对齐官方工具面、delegation 配置符合升级指南', () => {
  // 技能面：customSkillDirs 恰好两项——本包 dev-workflow 在前，官方 agent-preset/skills 在后
  // （dsh-doc、dsh-upgrade-plugin 按包解析不复制，随 DSH 升级自动更新）
  const skillDirs = patch.match(/customSkillDirs:\n((?:[^\n]*\n)+?)(?=\s+- id: tool-skill)/)?.[1] ?? '';
  const entries = skillDirs.split('\n').filter((line) => line.trim().startsWith('- !!js'));
  assert.equal(entries.length, 2, 'customSkillDirs 应恰好两项');
  assert.match(entries[0], /resolve\('dsh-developer-mode\/package\.json'\)/);
  // Desktop 下 !!js 的 baseUrl 是 profile 根，官方裸写法解析不到安装自带的包，必须先走
  // ctx.get('pluginPackages').packageOf()（与 Loader 同一套 interception），再回退裸写法
  assert.match(entries[1], /ctx\.get\('pluginPackages'\)\?\.packageOf\('@deepseek-ai\/dsh-agent-preset'/);
  assert.match(entries[1], /resolve\('@deepseek-ai\/dsh-agent-preset\/package\.json'\)/);
  assert.match(entries[1], /'skills'/);
  // 与官方 cordis 预设一致：dsh-doc 已覆盖这两个用户级 skill，排除以减少常驻 description
  assert.match(patch, /- id: tool-skill\n\s+name: '@deepseek-ai\/dsh-tool-skill'\n(?:\s+#[^\n]*\n)*\s+config:\n(?:\s+#[^\n]*\n)*\s+excludedSkills: \[official-plugins, personalized-pages\]\n/);
  // 工具面对齐 standard/cordis（plugin-market 受 profileContext 守卫）
  for (const [id, name] of [
    ['tool-schedule', '@deepseek-ai/dsh-tool-schedule'],
    ['tool-plugin-market', '@deepseek-ai/dsh-plugin-market/tools'],
    ['tool-cordis', '@deepseek-ai/dsh-tool-cordis'],
  ]) {
    assert.match(patch, new RegExp(`- id: ${id}\\n\\s+name: '${name.replace(/\./g, '\\.')}'`), `缺少 ${id} 行`);
  }
  assert.match(patch, /- id: tool-plugin-market\n\s+name: '@deepseek-ai\/dsh-plugin-market\/tools'\n\s+disabled: !!js "!ctx\.get\('profileContext'\)"/);
  // delegation（v0.2.1-rc.1 subagent-control-tools；v0.2.2-rc.1 subagent-interrupt-default）
  assert.match(
    patch,
    /- id: tool-subagent-control\n\s+name: '@deepseek-ai\/dsh-tool-subagent-control'\n\s+config:\n(?:\s+#[^\n]*\n)*\s+interrupt: false\n/,
  );
  const subagent = patch.match(/- id: tool-subagent\n\s+name: '@deepseek-ai\/dsh-tool-subagent'\n\s+config:\n((?:[^\n]*\n)+?)(?=\s+- id:)/)?.[1] ?? '';
  assert.match(subagent, /modelSelection: true/, 'spawn 子代理应启用 modelSelection');
  assert.match(subagent, /modelDiscovery: true/, 'spawn 子代理应启用 modelDiscovery（每作用域唯一发现所有者）');
  // 注释里允许提到这个旧键名（说明它被取代了），这里只禁止真正的 Loader 配置键
  assert.doesNotMatch(patch, /\n\s+modelSelectionSettings:/, 'modelSelectionSettings 已被 modelSelection 取代');
  // persona：只在【1 探索与复用】加一句 dsh-doc 路由指针；工具名改用 0.2.2-rc.3 起的 cordis_inspect
  assert.match(patch, /【1 探索与复用[^\n]*dsh-doc/);
  assert.doesNotMatch(patch, /cordis_inspect_list|cordis_inspect_query/);
});

test('engines.dsh 以当前实测宿主为下界（带预发布后缀），并覆盖到 0.5.0 之前', () => {
  const range = pkg.engines?.dsh;
  // 下界原样写运行版本（含预发布后缀）：按 dsh-version.md，`^0.4.1` 会拒绝 0.4.1-alpha.1；
  // v0.3.4 起 tool-cua 按包存在与否条件启用，0.4.0-rc.x 宿主可以装；下界取本轮 Windows 实机
  // 验证宿主 0.4.0-rc.2（更早的 0.4.0 预发布未经实机验证，排除）。
  assert.equal(range, '>=0.4.0-rc.2 <0.5.0');
  assert.ok(satisfies(range, '0.4.0-rc.2'), '实测宿主 0.4.0-rc.2 必须在范围内');
  assert.ok(satisfies(range, '0.4.0'), '0.4.0 正式版应在本预设的兼容范围内（tool-cua 自动禁用）');
  assert.ok(satisfies(range, '0.4.1-alpha.1'), '实测宿主 0.4.1-alpha.1 必须在范围内');
  assert.ok(satisfies(range, '0.4.1'), '0.4.1 正式版应在范围内');
  assert.ok(satisfies(range, '0.4.3'), '0.4.x 应在范围内');
  assert.ok(!satisfies(range, '0.4.0-rc.1'), '0.4.0-rc.1 未实机验证，应排除');
  assert.ok(!satisfies(range, '0.3.0-rc.4'), '0.3.x 宿主不再作为验证目标，应排除');
  assert.ok(!satisfies(range, '0.5.0'), '0.5.0 未验证，应排除');
});

test('v0.3.3 契约：对齐 0.4.1-alpha.1 内置预设基线（progress-updates、tool-cua、扁平化的子代理行）', () => {
  // 指南 v0.4.1-alpha.1/session-modes 第 5 条：覆盖/声明要以新默认声明为基础。
  // progress-updates 紧跟 persona（与内置 standard/ptc 的位置一致）
  assert.match(patch, /- id: persona\n\s+name: '@deepseek-ai\/dsh-persona'\n\s+config:\n\s+prefix: \|-\n(?:[^\n]*\n)+?\s+- id: progress-updates\n\s+name: '@deepseek-ai\/dsh-progress-updates'\n\s+- id: agent-instructions\n/);
  // 指南 v0.4.1-alpha.1/cua-preset-tools：自定义预设需显式加载 tool-cua 才保留电脑操作；
  // 本预设走原生逐个工具（无 tool-registry-ptc），所以暴露 cua_run_code，紧跟 tool-jobs。
  // v0.3.4 起 name 与 config 之间多一行 disabled（见下一个测试），注释行允许夹杂。
  assert.match(patch, /- id: tool-jobs\n\s+name: '@deepseek-ai\/dsh-tool-jobs'\n\s+- id: tool-cua\n\s+name: '@deepseek-ai\/dsh-tool-cua'\n(?:\s+#[^\n]*\n)*\s+disabled: !!js[^\n]*\n\s+config:\n\s+exposedTool: cua_run_code\n/);
  // 0.4.1 内置预设不再用 cordis:group 包裹子代理工具：三行必须直接位于 plugins 顶层。
  assert.doesNotMatch(patch, /- id: delegation\n/, 'delegation 组包裹已退役');
  for (const id of ['tool-subagent-control', 'tool-subagent', 'tool-subagent-fork']) {
    assert.match(patch, new RegExp(`^          - id: ${id}\n`, 'm'), `${id} 应为 plugins 顶层的直接行`);
  }
});

test('v0.3.4 契约：tool-cua 行按 @deepseek-ai/dsh-tool-cua 是否可解析条件启用（0.4.0-rc.x 兼容）', () => {
  // 0.4.0-rc.x 的 app.asar 没有 @deepseek-ai/dsh-tool-cua；无条件保留该行会让整个预设在激活时
  // import 失败（实测宿主 0.4.0-rc.2），而本预设常被设为默认预设 → 每次新建会话都失败。
  // Loader 对 disabled 的 !!js 表达式在每次 mount 决策时同步求值；disabled 行不会走到 import。
  const row = patch.match(/- id: tool-cua\n\s+name: '@deepseek-ai\/dsh-tool-cua'\n((?:[^\n]*\n)+?)\s+config:/)?.[1] ?? '';
  assert.match(row, /disabled: !!js "!ctx\.get\('pluginPackages'\)\?\.packageOf\('@deepseek-ai\/dsh-tool-cua', baseUrl\)"/,
    'tool-cua 行必须用 pluginPackages.packageOf 探测本包，取反后作为 disabled（缺失/服务不可用 → 禁用）');
  // 探测表达式只允许出现在 disabled 里，不得把 !!js 写进 name
  assert.doesNotMatch(patch, /name:\s*!!js/);
});

test('patch 不再引用 DSH 0.3.0-rc.3 移除的 workflow / Ralph 条目及其 workflowEngine 隔离', () => {
  // 升级指南 v0.3.0-rc.3/workflow-ralph-removal：workflow/Ralph 工具与执行引擎已一并移除。
  // 保留这些 Loader 行会让整个「开发者模式」预设在 0.4.x 被判 agent-preset/invalid，
  // 又因为它是档案的默认预设，每一次新建会话都会失败（实测 0.4.0-alpha.1）。
  for (const name of [
    '@deepseek-ai/dsh-workflow-ptc',
    '@deepseek-ai/dsh-tool-workflow',
    '@deepseek-ai/dsh-client-ui-workflow-run',
    '@deepseek-ai/dsh-tool-ralph',
  ]) {
    assert.doesNotMatch(patch, new RegExp(`name:\s*'${name.replace(/\./g, '\\.')}'`), `不应再有 ${name} 行`);
  }
  assert.doesNotMatch(patch, /- id: (workflow-ptc|tool-workflow|tool-ralph|ui-workflow-run)\b/);
  // workflowEngine 隔离只服务于已移除的 workflow 条目，指南要求一并移除
  assert.doesNotMatch(patch, /\n\s+isolate:\n\s+workflowEngine: true/, '不应再有 workflowEngine 隔离');
  // 指南第 2 步：系统提示词的 toolOrder 里也不再排列 workflow / ralph
  assert.doesNotMatch(patch, /toolOrder:[^\]]*\b(workflow|ralph)\b/);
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
