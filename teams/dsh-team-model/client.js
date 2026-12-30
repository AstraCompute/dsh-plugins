/**
 * dsh-team-model — Client half.
 *
 * One surface: Settings › Team model (a `settings.section` nav entry; the
 * Plugins page lists the same entry on this bundle). The team follows whatever
 * is configured here; nothing is added to the composer's model menu.
 *
 * The page edits, in one place:
 * - the team default model (the shipped `subagent-model-selection-settings`
 *   `defaultModel`, through `ctx.configForms`);
 * - the global teammate cap (document `globalLimit`) and a cap per lead
 *   configuration (`limits`, may exceed the global one);
 * - the automatic compaction threshold (global, and per lead model), written
 *   by the Host into every Agent preset declaration that carries the row;
 * - teammate types (id / label / keywords / Agent preset) and N lead
 *   configurations (teammate default, per-type models, cap and compaction
 *   threshold, persisted as `leads` / `pairs` / `rules` so even an all-default
 *   card survives a reload); one card shows at a time and the lead-model
 *   select in its head switches between them;
 * - the Host's recent routing decisions, so the user can see why a teammate
 *   got (or kept) its model.
 *
 * Types, cards and caps live in the Host half's document
 * (`DSH_HOME/team-model/state.json`), reached over the same-origin route
 * `POST /dsh-team-model` (usage-meter precedent). The Host applies a type's
 * preset and the routed model when a fresh `subagent` child is created
 * (`agent/created`), before its first step.
 *
 * Unloading the plugin removes the settings entry and keeps every saved value.
 */
window.__ModuleLoader__.load({
	id: "dsh-team-model",
	factory: (require) => {
		// The Host's module loader calls `factory(require)` with no `module` /
		// `exports` in scope (same contract as every shipped bundle); without
		// these two lines the factory throws before `apply` can register.
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");
		const { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } = React;
		const h = React.createElement;

		const BUILD = "2026-12-27.16";
		const NS = "team-model";
		/** Package name; keys the plugin-page configuration section. */
		const PACKAGE = "dsh-team-model";
			/** Settings panel section id (also the Plugins page entry for this bundle). */
		const SETTINGS_SECTION = "team-model";
		/** Host settings namespace of `@deepseek-ai/dsh-subagent` (depth and the teammate count cap). */
		const LIMITS_NS = "subagent";
		/** Field of that namespace: teammates alive at once under one lead. */
		const LIMIT_FIELD = "maxActiveSubagents";
		/** Shipped default when the namespace has not resolved a value yet. */
		const LIMIT_DEFAULT = 8;
		/** Shipped compaction threshold (window fraction) when the setting has not resolved one; DSH 0.4.0-alpha.2 raised it from 0.8 to 0.9. */
		const RATIO_DEFAULT = 0.9;
		/** Percent steps offered in the menus. */
		const RATIO_CHOICES = Object.freeze([50, 55, 60, 65, 70, 75, 80, 85, 90, 95]);
		/** Values offered for a teammate cap. */
		const LIMIT_CHOICES = Object.freeze([1, 2, 3, 4, 5, 6, 8, 10, 12, 16]);
		/** Sentinel key for "no default route": children inherit the lead's route. */
		const FOLLOW_KEY = "follow";
		/** Host settings namespace owned by `@deepseek-ai/dsh-tool-subagent/model-selection-settings`. */
		const SETTINGS_NS = "subagent-model-selection-settings";
		/** Field of that namespace this plugin reads and writes. */
		const FIELD = "defaultModel";
		/** Same-origin route the Host half serves the routing document on. */
		const ROUTE = "/dsh-team-model";
		/** Waits (ms) before asking again while no route owns the path yet (404/405, no envelope). */
		const ROUTE_WAITS = Object.freeze([250, 500, 1000, 2000]);
		/** Waits (ms) before asking again for a model catalog that failed to load. */
		const CATALOG_WAITS = Object.freeze([400, 1200, 3600]);
		const EMPTY_GROUPS = Object.freeze([]);
		const EMPTY_TYPES = Object.freeze([]);

		/* ---------------------------------------------------------------- */
		/* copy                                                              */
		/* ---------------------------------------------------------------- */

		const zh = {
			"option.label": "团队模型",
			"option.follow": "跟随主模型",
			"pane.unavailableGroup": "已保存但当前不可用",
			"status.notWritable": "当前设置文档不可写，无法更改团队模型。",
			"status.formLoading": "正在读取设置…",
			"status.formUnavailable": "团队模型设置当前不可用。",
			"action.retry": "重试",
			"save.pending": "保存中…",
			"save.failed": "无法保存团队模型设置：{message}",
			"save.unavailable": "当前无法更改团队模型设置，请稍后重试。",
			"types.noneYet": "还没有类型。添加后，主 Agent 把委派描述写成「explore: …」即可让该成员用指定模型。",
			"preset.explore": "探索",
			"preset.build": "构建",
			"preset.review": "审查",
			"preset.edit": "编辑",
			"lead.title": "按主模型配置成员模型",
			"page.navTitle": "团队模型",
			"lead.hint": "每个主模型一套配置，这里一次只显示一套：在「主模型」下拉里换一个模型就切到它的那套（标「已配置」的已有配置，没标的选中即新建一套，保存后生效）。主模型用它时，成员按这套里的子代理默认模型和各「类型」模型运行。优先级：委派时显式指定 › 类型模型 › 子代理默认模型 › 团队默认模型 › 跟随主模型。更改立即对所有会话生效。",
			"lead.pick": "主模型",
			"lead.pickPlaceholder": "选择要配置的主模型…",
			"lead.defaultLabel": "子代理默认模型",
			"lead.defaultHint": "该主模型下，未按类型分流的成员使用的模型。",
			"lead.typesLabel": "子代理「类型」模型",
			"lead.defaultFollow": "跟随团队默认模型",
			"lead.typeFollow": "跟随子代理默认",
			"lead.clear": "清除 {lead} 的配置",
			"lead.cardIndex": "第 {index} / {total} 套",
			"lead.configured": "已配置",
			"lead.noneYet": "还没有配置。在「主模型」下拉里选一个模型，就开始为它配置；之后换个主模型即可查看另一套或再新建一套。",
			"limits.title": "团队规模",
			"limits.ceilingHint": "运行时硬上限目前为 {ceiling}（= 全局与各套上限中的最大值，由本插件自动写入 DSH 自带的 subagent 设置）。",
			"limits.hint": "同一主 Agent 下所有层级同时存活的团队成员总数（主 Agent 不计入）。达到上限后再启动成员会被拒绝，直到有成员结束；改动后立即对所有会话生效。",
			"limits.value": "{count} 个成员",
			"limits.invalid": "请输入不小于 1 的整数",
			"limits.save.failed": "无法保存团队规模：{message}",
			"limits.decrease": "减少",
			"limits.increase": "增加",
			"limits.leadFollow": "跟随全局（{count}）",
			"limits.globalGroup": "全局上限",
			"lead.limitLabel": "成员上限",
			"lead.limitHint": "该主模型的成员树里同时存活的成员数上限；留「跟随全局」用全局值。可以超过全局值：运行时硬上限会自动同步为 max(全局, 各套上限)，真正拒绝仍按「本套上限，否则全局」执行。",
			"types.save.failed": "无法保存分流设置：{message}",
			"types.save.conflict": "分流设置已在别处更新，已重新加载，请重试。",
			"page.teamDefault": "团队默认模型",
			"page.teamDefaultHint": "成员未按类型 / 子代理默认分流时使用的模型。它与官方「插件 › 子智能体 › 模型选择」里的「子智能体默认模型」是同一项；官方工具层的调动规则屏蔽期间，由本插件套用。改动后对所有会话立即生效。",
			"routing.bypassed": "官方子代理模型调动规则已屏蔽（各预设 tool-subagent 行 modelSelection=false）：子代理先继承主模型，再由本页决定，主 Agent 也无法再显式指定。",
			"routing.active": "官方子代理模型调动规则仍在生效：主 Agent 可显式指定成员模型，官方「子智能体默认模型」会先于本页套用。要让本页完全做主，请把各预设 tool-subagent 行的 modelSelection / modelDiscovery 改为 false，然后新开会话。",
			"page.quickAdd": "快速添加预置类型：",
			"page.howTitle": "它是怎么生效的",
			"page.howSteps": [
				"主 Agent 调用 subagent 启动成员时，Host 先读这条委派的描述（description）。",
				"按顺序用每个类型的关键字去匹配描述（英文按词边界、中文按子串、不分大小写；类型 id 本身也算关键字），先命中的类型胜出。",
				"命中的类型若设了 Agent 预设，成员在跑第一步之前切换到该预设。",
				"模型按「委派时显式指定 › 该主模型的类型模型 › 该主模型的子代理默认 › 团队默认模型 › 跟随主模型」取第一个命中的，同样在第一步之前切换。团队默认模型也由本插件套用，不依赖官方工具层；官方调动规则屏蔽期间不会有「显式指定」。",
				"以下情况不处理：subagent_fork 分叉出的成员（共享对话，只能跟主模型）、恢复的成员、规则里的模型不在目录中。"
			],
			"page.howCheck": "想知道某次委派有没有生效，看下面的「最近分流记录」。",
			"page.gateTitle": "「智能体团队」关闭时禁止委派",
			"page.gateHint": "模型菜单里的「使用智能体团队」开关关闭时，本插件不再给主 Agent 注入类型提示，并拒绝 subagent / subagent_fork（主 Agent 会收到「团队已关闭」并自行完成工作）；打开开关后恢复分流。关掉本项则保留 DSH 原生行为：团队关闭时仍可用普通子代理。",
			"recent.title": "最近分流记录",
			"recent.hint": "Host 最近 30 次成员启动的归类结果与原因（本进程内，重启后清空）。",
			"recent.empty": "还没有记录。让主 Agent 用 subagent 委派一个描述以类型关键字开头的任务（例如「Explore: …」）试试。",
			"recent.refresh": "刷新",
			"recent.time": "时间",
			"recent.label": "委派描述",
			"recent.result": "结果",
			"recent.already": "已经是 {model}，未改",
			"recent.untyped": "未归类任何类型 → 保持不变",
			"recent.no-rule": "该主模型下无类型模型/子代理默认 → 保持不变",
			"recent.explicit": "主 Agent 显式指定了 {model} → 不改",
			"recent.fork": "分叉成员 → 跟随主模型",
			"recent.not-in-catalog": "{model} 不在模型目录 → 未改",
			"recent.preset.failed": "切换失败",
			"recent.lead": "主模型 {model}",
			"recent.routed.type": "类型模型 → {model}",
			"recent.routed.pair": "子代理默认 → {model}",
			"recent.routed.team": "团队默认模型 → {model}",
			"compaction.title": "自动上下文压缩",
			"compaction.globalLabel": "全局压缩阈值",
			"compaction.globalHint": "上下文用量达到模型窗口的这个百分比时自动压缩（DSH 自带的 compaction-basic 设置，改了即时生效）。",
			"compaction.cardLabel": "压缩百分比",
			"compaction.cardHint": "用这个模型的所有 Agent（主 Agent 和跑在它上面的成员）达到该百分比时压缩；留「继承全局」用全局阈值。",
			"compaction.inherit": "继承全局（{percent}%）",
			"compaction.value": "{percent}%",
			"compaction.save.failed": "无法保存压缩设置：{message}",
			"compaction.unavailable": "当前组合里没有任何 Agent 预设带 compaction-basic 行，无法写入压缩阈值。",
			"compaction.where": "写入到 Agent 预设（{presets}）里 compaction 组的 compaction-basic 行；对新会话生效，当前已打开的会话保持启动时的阈值。",
			"compaction.save.failed": "无法保存压缩设置：{message}",
			"page.typesTitle": "团队成员类型",
			"page.typesHint": "按顺序匹配委派描述里的关键字（英文按词边界、中文按子串，不区分大小写）；类型 id 本身也是关键字，所以描述写成「explore: …」即可命中。每个类型可指定成员启动时使用的 Agent 预设。未命中的成员沿用主 Agent 的预设，模型走下方的配对 / 团队默认。",
			"page.col.id": "id",
			"page.col.model": "模型",
			"page.col.label": "名称",
			"page.col.keywords": "关键字（逗号分隔）",
			"page.col.preset": "Agent 预设",
			"page.presetInherit": "继承主 Agent",
			"page.presetHint": "该类型成员启动时切换到的 Agent 预设（在它第一步之前生效）；留「继承主 Agent」则沿用主 Agent 的预设。",
			"page.presetsLoading": "正在读取 Agent 预设…",
			"page.presetsFailed": "无法读取 Agent 预设列表",
			"page.addType": "添加类型",
			"page.removeType": "删除 {type}",
			"page.save": "保存",
			"page.discard": "放弃",
			"page.saving": "保存中…",
			"page.dirty": "有未保存的更改",
			"page.saved": "已保存",
			"page.reset": "恢复为插件默认",
			"page.resetHint": "删除已保存的文档，回到 cordis.patch.yml 里的 types / rules / pairs / limits。被删掉的那一版保留为 state.json.bak。",
			"page.idInvalid": "id 只能是小写字母、数字和连字符，以字母开头",
			"page.loadFailed": "无法读取分流设置：{message}",
			"page.errorUnreachable": "连不上后台分流服务，请刷新页面；仍然如此的话，重启 DeepSeek Harness 后再打开设置。",
			"page.errorUnauthorized": "登录状态已失效，请刷新页面后重新打开设置。",
			"page.catalogLoading": "正在读取模型目录，读完后这里显示模型名称；已保存的选择不受影响。",
			"page.catalogFailed": "模型目录暂时读不到，下拉里只能选已保存过的模型；已保存的选择不受影响。",
			"page.catalogRetry": "重试读取模型目录",
			"page.catalogFailure": "「{name}」的模型列表读取失败：{message}",
		};
		const en = {
			"option.label": "Team model",
			"option.follow": "Follow lead model",
			"pane.unavailableGroup": "Saved but currently unavailable",
			"status.notWritable": "The settings document is not writable; the team model cannot be changed.",
			"status.formLoading": "Loading the setting…",
			"status.formUnavailable": "The team model setting is unavailable right now.",
			"action.retry": "Retry",
			"save.pending": "Saving…",
			"save.failed": "Could not save the team model setting: {message}",
			"save.unavailable": "The team model setting cannot be changed right now. Try again later.",
			"types.noneYet": "No types yet. After adding one, a delegation described as \"explore: …\" runs that teammate on the model you pick.",
			"preset.explore": "Explore",
			"preset.build": "Build",
			"preset.review": "Review",
			"preset.edit": "Edit",
			"lead.title": "Teammate models per lead model",
			"page.navTitle": "Team model",
			"lead.hint": "One configuration per lead model, and one shows at a time: pick another model in the lead select to switch to its configuration (models marked “configured” already have one; any other creates a new one, kept once you Save). While the lead runs on that model, teammates follow its teammate default and type models. Priority: explicit choice at delegation › type model › teammate default › team default › follow the lead. Applies to every session at once.",
			"lead.pick": "Lead model",
			"lead.pickPlaceholder": "Pick a lead model to configure…",
			"lead.defaultLabel": "Teammate default model",
			"lead.defaultHint": "The model teammates under this lead use unless a type routes them elsewhere.",
			"lead.typesLabel": "Teammate models by type",
			"lead.defaultFollow": "Same as team default",
			"lead.typeFollow": "Same as teammate default",
			"lead.clear": "Clear configuration for {lead}",
			"lead.cardIndex": "Configuration {index} / {total}",
			"lead.configured": "configured",
			"lead.noneYet": "No configuration yet. Pick a model in the lead select to start one; switch leads later to view another or add more.",
			"limits.title": "Team size",
			"limits.ceilingHint": "The runtime ceiling is currently {ceiling} (the largest of the global and per-lead caps, written by this plugin into the shipped subagent setting).",
			"limits.hint": "The total number of teammates alive at once across all levels under one lead (the lead itself is not counted). Once the cap is reached, starting another teammate is refused until one finishes; the change applies to every session at once.",
			"limits.value": "{count} teammates",
			"limits.invalid": "Enter a whole number of at least 1",
			"limits.save.failed": "Could not save the team size: {message}",
			"limits.decrease": "Decrease",
			"limits.increase": "Increase",
			"limits.leadFollow": "Same as global ({count})",
			"limits.globalGroup": "Global cap",
			"lead.limitLabel": "Team size cap",
			"lead.limitHint": "The most teammates alive at once in this lead's tree; \"Same as global\" uses the global cap. May exceed the global cap: the runtime ceiling is kept at max(global, caps) and refusals still follow \"this lead's cap, else the global cap\".",
			"types.save.failed": "Could not save routing settings: {message}",
			"types.save.conflict": "The routing settings changed elsewhere; reloaded, please retry.",
			"page.teamDefault": "Team default model",
			"page.teamDefaultHint": "The model teammates use unless routed by type or by this lead's teammate default. It is the same setting as \"Default Subagent model\" under Plugins › Subagents › Model selection; while the official tool-level routing is switched off, this plugin applies it. Changes apply to every session at once.",
			"routing.bypassed": "Official Subagent model routing is switched off (tool-subagent rows carry modelSelection=false): a teammate inherits the lead's model first and this page alone decides; the lead can no longer choose a model explicitly.",
			"routing.active": "Official Subagent model routing is still active: the lead may choose teammate models explicitly, and the official \"Default Subagent model\" applies before this page. To make this page the only router, set modelSelection / modelDiscovery to false on every preset's tool-subagent row, then start a new session.",
			"page.quickAdd": "Quick-add preset types: ",
			"page.howTitle": "How it applies",
			"page.howSteps": [
				"When the lead starts a teammate with subagent, the Host reads the delegation's description.",
				"Each type's keywords are matched against it in order (English on word boundaries, CJK as substrings, case-insensitive; the type id counts as a keyword); the first match wins.",
				"A matched type that names an Agent preset switches the teammate to it before its first step.",
				"The model is the first hit of: explicit choice at delegation › this lead's type model › this lead's teammate default › team default › follow the lead — also switched before the first step. This plugin applies the team default itself rather than relying on the shipped tool; while the official routing is switched off there is no explicit choice.",
				"Left alone: teammates forked with subagent_fork (they share the conversation), resumed teammates, and routes missing from the catalog."
			],
			"page.howCheck": "To see whether a delegation took effect, check \"Recent routing\" below.",
			"page.gateTitle": "Refuse delegations while Agent Teams is off",
			"page.gateHint": "While the model menu's \"Use Agent Teams\" switch is off, this plugin withholds the teammate-type hint and refuses subagent / subagent_fork (the lead is told Team mode is off and works on its own); turning the switch on restores routing. Off: DSH's stock behaviour stays, so plain subagents remain available with Team off.",
			"recent.title": "Recent routing",
			"recent.hint": "The Host's last 30 teammate starts with their classification and outcome (in-memory; cleared on restart).",
			"recent.empty": "No records yet. Have the lead delegate a task whose description starts with a type keyword (for example \"Explore: …\").",
			"recent.refresh": "Refresh",
			"recent.time": "Time",
			"recent.label": "Delegation",
			"recent.result": "Outcome",
			"recent.already": "Already {model}, unchanged",
			"recent.untyped": "No type matched → unchanged",
			"recent.no-rule": "No type model / teammate default for this lead → unchanged",
			"recent.explicit": "Lead chose {model} explicitly → unchanged",
			"recent.fork": "Forked teammate → follows the lead",
			"recent.not-in-catalog": "{model} is not in the catalog → unchanged",
			"recent.preset.failed": "switch failed",
			"recent.lead": "lead {model}",
			"recent.routed.type": "Type model → {model}",
			"recent.routed.pair": "Teammate default → {model}",
			"recent.routed.team": "Team default → {model}",
			"compaction.title": "Automatic context compaction",
			"compaction.globalLabel": "Global compaction threshold",
			"compaction.globalHint": "Context is compacted once it reaches this share of the model window (the shipped compaction-basic setting; applies at once).",
			"compaction.cardLabel": "Compaction threshold",
			"compaction.cardHint": "Every agent routed to this model (the lead and teammates on it) compacts at this share of its window; \"Same as global\" keeps the global threshold.",
			"compaction.inherit": "Same as global ({percent}%)",
			"compaction.value": "{percent}%",
			"compaction.save.failed": "Could not save compaction settings: {message}",
			"compaction.unavailable": "No Agent preset in this composition carries a compaction-basic row, so the threshold cannot be written.",
			"compaction.where": "Written into the compaction-basic row of the compaction group in Agent presets ({presets}); applies to new sessions, while already-open sessions keep the threshold they started with.",
			"page.typesTitle": "Teammate types",
			"page.typesHint": "Matched in order by keywords in the delegation description (English on word boundaries, CJK as substrings, case-insensitive); the type id is a keyword too, so a description like \"explore: …\" matches. Each type may name the Agent preset its teammates start with. Untyped teammates keep the lead's preset and use the pair / team default below.",
			"page.col.id": "id",
			"page.col.model": "Model",
			"page.col.label": "Label",
			"page.col.keywords": "Keywords (comma-separated)",
			"page.col.preset": "Agent preset",
			"page.presetInherit": "Inherit the lead's",
			"page.presetHint": "The Agent preset teammates of this type are composed with, applied before their first step; \"Inherit the lead's\" keeps the lead's preset.",
			"page.presetsLoading": "Loading agent presets…",
			"page.presetsFailed": "Could not load the agent preset list",
			"page.addType": "Add type",
			"page.removeType": "Remove {type}",
			"page.save": "Save",
			"page.discard": "Discard",
			"page.saving": "Saving…",
			"page.dirty": "Unsaved changes",
			"page.saved": "Saved",
			"page.reset": "Restore plugin defaults",
			"page.resetHint": "Deletes the saved document and returns to the types / rules / pairs / limits in cordis.patch.yml. The removed version is kept as state.json.bak.",
			"page.idInvalid": "id: lower-case letters, digits and hyphens, starting with a letter",
			"page.loadFailed": "Could not load routing settings: {message}",
			"page.errorUnreachable": "The Host half of the plugin is not reachable. Reload the page; if it persists, restart DeepSeek Harness and open Settings again.",
			"page.errorUnauthorized": "The session is no longer signed in. Reload the page and open Settings again.",
			"page.catalogLoading": "Loading the model catalog; model names appear once it is in. Saved choices are not affected.",
			"page.catalogFailed": "The model catalog could not be read; the menus offer saved models only. Saved choices are not affected.",
			"page.catalogRetry": "Retry the model catalog",
			"page.catalogFailure": "The model list of \"{name}\" could not be read: {message}",
		};

		/* ---------------------------------------------------------------- */
		/* styles (shipped ModelSelect / TeamModeToggle skins, dtm- prefix)  */
		/* ---------------------------------------------------------------- */

		const CSS = `
.dtm-summary{display:flex;align-items:center;gap:6px;box-sizing:border-box;width:100%;height:34px;padding:0 8px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;font-weight:400;line-height:20px;text-align:start;cursor:pointer}
.dtm-summary:disabled{opacity:.5;cursor:default}
.dtm-summary:focus-visible{outline:none;background:var(--dsw-alias-interactive-bg-hover)}
.dtm-summaryLabel{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.dtm-summaryValue{flex:none;max-width:62%;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--dsw-alias-label-tertiary);text-align:right}
.dtm-summaryValue[data-available=false]{color:var(--dsw-alias-state-warn-label)}
.dtm-chevron{flex:none;width:12px;height:12px;color:var(--dsw-alias-label-tertiary)}
.dtm-pane{display:flex;flex-direction:column;min-width:0;padding:2px 0}
.dtm-note{margin:0;padding:4px 8px 6px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.dtm-noteFoot{padding:6px 8px 2px;color:var(--dsw-alias-label-tertiary)}
.dtm-group{display:flex;flex-direction:column;min-width:0}
.dtm-groupLabel{padding:4px 7px 2px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dtm-option+.dtm-groupLabel{margin-top:3px}
.dtm-option{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:auto;min-width:100%;max-width:100%;min-height:34px;padding:5px 7px;border:none;border-radius:var(--dsw-radius-md);outline:none;background:transparent;color:inherit;font-family:inherit;text-align:left;cursor:pointer}
.dtm-option:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}
.dtm-option:disabled,.dtm-option[aria-disabled=true]{color:var(--dsw-alias-label-dimmed);cursor:default}
.dtm-copy{display:flex;flex:1;flex-direction:column;min-width:0}
.dtm-name{overflow:hidden;color:inherit;font-size:13px;line-height:18px;font-weight:400;text-overflow:ellipsis;white-space:nowrap}
.dtm-sub{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:15px;white-space:normal;overflow-wrap:anywhere}
.dtm-check{display:grid;place-items:center;flex:0 0 14px;width:14px;height:14px;color:var(--dsw-alias-label-primary)}
.dtm-check svg{width:14px;height:14px;display:block}
.dtm-spinner{box-sizing:border-box;width:12px;height:12px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-state-business-primary);animation:dtm-spin .8s linear infinite}
@keyframes dtm-spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.dtm-spinner{animation:none}}
.dtm-srOnly{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;clip:rect(0 0 0 0);clip-path:inset(50%);overflow:hidden;white-space:nowrap}
.dtm-status,.dtm-empty{padding:8px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.dtm-error{display:flex;align-items:flex-start;justify-content:space-between;gap:6px;margin:2px 0 3px;padding:6px 7px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:16px}
.dtm-warn{display:flex;align-items:flex-start;justify-content:space-between;gap:6px;margin:2px 0 3px;padding:6px 7px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-state-warn-label);font-size:11px;line-height:16px}
.dtm-retry{flex:0 0 auto;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:inherit;font:inherit;font-weight:600;line-height:16px;cursor:pointer}
.dtm-retry:focus-visible{outline:none;background:var(--dsw-alias-interactive-bg-hover)}
.dtm-typeValue{flex:none;max-width:58%;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--dsw-alias-label-tertiary);text-align:right}
.dtm-typeRow[aria-disabled=true]{opacity:.55}
@media(hover:hover){.dtm-summary:not(:disabled):not([aria-disabled=true]):hover,.dtm-option:not(:disabled):not([aria-disabled=true]):hover{background:var(--dsw-alias-interactive-bg-hover)}}
/* Settings page (also rendered from the Plugins page) */
.dtm-page{display:flex;flex-direction:column;gap:16px;min-width:0;padding:4px 0;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.dtm-card{display:flex;flex-direction:column;gap:6px;min-width:0;padding:12px 0;border-top:.5px solid var(--dsw-alias-border-l2)}
.dtm-card:first-child{border-top:none;padding-top:0}
.dtm-page h4{margin:0 0 4px;font-size:13px;font-weight:500;line-height:20px}
.dtm-pageHint{margin:0 0 8px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.dtm-gate{display:flex;align-items:flex-start;gap:8px;margin:0 0 2px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;cursor:pointer}
.dtm-gate input{flex:0 0 auto;margin:4px 0 0;accent-color:var(--dsw-alias-state-business-primary)}
.dtm-gate:has(input:disabled){opacity:.6;cursor:default}
.dtm-table{display:grid;grid-template-columns:minmax(72px,110px) minmax(80px,140px) minmax(160px,1fr) minmax(120px,150px) 28px;gap:6px;align-items:center;min-width:0}
.dtm-table .dtm-select{height:28px;padding-right:4px}
.dtm-tableHead{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;padding:0 2px}
.dtm-input,.dtm-select{box-sizing:border-box;width:100%;min-width:0;height:28px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
.dtm-input:focus-visible,.dtm-select:focus-visible,.dtm-btn:focus-visible,.dtm-iconBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dtm-input[aria-invalid=true]{border-color:var(--dsw-alias-state-error-primary)}
.dtm-btn{box-sizing:border-box;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:28px;cursor:pointer;white-space:nowrap}
.dtm-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dtm-btn:disabled{opacity:.5;cursor:default}
.dtm-btnPrimary{color:var(--dsw-alias-state-business-primary);border-color:var(--dsw-alias-state-business-primary)}
.dtm-btnDanger{color:var(--dsw-alias-state-error-primary)}
.dtm-iconBtn{display:grid;place-items:center;width:24px;height:24px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:16px;line-height:1;cursor:pointer}
.dtm-iconBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-state-error-primary)}
.dtm-iconBtn:disabled{opacity:.4;cursor:default}
.dtm-row{display:grid;grid-template-columns:minmax(120px,200px) minmax(160px,1fr);gap:8px;align-items:center;min-width:0}
.dtm-yaml{margin:0;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:12px/18px ui-monospace, SFMono-Regular, Menlo, monospace;white-space:pre;overflow-x:auto}
.dtm-steps{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:4px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dtm-recentTable{display:grid;grid-template-columns:64px minmax(120px,1fr) minmax(200px,1.4fr);gap:4px 8px;align-items:center;min-width:0}
.dtm-recentRow{display:contents}
.dtm-recentTime{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;font-size:12px}
.dtm-recentLabel{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px}
.dtm-recentResult{min-width:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.dtm-cardItem{display:flex;flex-direction:column;gap:6px;min-width:0;margin-top:10px;padding:10px 10px 8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md)}
.dtm-cardHead{grid-template-columns:minmax(48px,auto) minmax(160px,1fr) 28px;gap:8px}
.dtm-cardIndex{color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dtm-routeTable{display:flex;flex-direction:column;gap:6px;min-width:0;margin-top:2px;padding:8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md)}
.dtm-rowHead{min-height:16px}
.dtm-routeTable .dtm-rowLabel{color:var(--dsw-alias-label-secondary)}
.dtm-stepper{display:flex;align-items:center;gap:6px;min-width:0}
.dtm-stepper .dtm-btn{flex:none;width:28px;padding:0}
.dtm-inputNum{flex:none;width:96px;text-align:center;font-variant-numeric:tabular-nums;-moz-appearance:textfield}
.dtm-inputNum::-webkit-outer-spin-button,.dtm-inputNum::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
.dtm-rowLabel{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.dtm-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;align-items:center}
.dtm-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:1px 4px 1px 8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;color:var(--dsw-alias-label-secondary)}
.dtm-chip span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.dtm-chip button{display:grid;place-items:center;width:18px;height:18px;padding:0;border:none;border-radius:50%;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:14px;line-height:1;cursor:pointer}
.dtm-chip button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-state-error-primary)}
.dtm-foot{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding-top:4px;border-top:.5px solid var(--dsw-alias-border-l2)}
.dtm-footStatus{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.dtm-footStatus[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
.dtm-footStatus[data-tone=ok]{color:var(--dsw-alias-state-success-primary)}
.dtm-summaryLine{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
@media(max-width:520px){.dtm-table{grid-template-columns:minmax(72px,110px) minmax(80px,140px) minmax(120px,150px) 28px}.dtm-table>[data-col=keywords]{display:none}.dtm-row{grid-template-columns:1fr}.dtm-recentTable{grid-template-columns:64px minmax(0,1fr)}.dtm-recentResult{grid-column:2}}
`;

		const STYLE_ID = NS;

		function ensureStyle() {
			if (typeof document === "undefined") return;
			if (document.querySelector('style[data-plugin-css="' + STYLE_ID + '"]') !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = NS;
			tag.dataset.pluginCss = STYLE_ID;
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}

		function removeStyle() {
			if (typeof document === "undefined") return;
			const tag = document.querySelector('style[data-plugin-css="' + STYLE_ID + '"]');
			if (tag !== null) tag.remove();
		}

		/* ---------------------------------------------------------------- */
		/* pure helpers (exported for tests)                                 */
		/* ---------------------------------------------------------------- */

		/** Stable opaque identity for one exact provider/model route; never parsed back. */
		function routeKey(route) {
			return route.provider + "\0" + route.model;
		}

		function sameRoute(left, right) {
			if (left === undefined || right === undefined) return left === right;
			return left.provider === right.provider && left.model === right.model;
		}

		/**
		 * Validate the stored `defaultModel` value. The Host schema already
		 * rejects malformed routes, but a client reads the wire before the Host
		 * has validated a concurrent write; anything that is not two non-empty
		 * strings reads as "follow the lead".
		 */
		function decodeDefaultModel(value) {
			if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
			const provider = value.provider;
			const model = value.model;
			if (typeof provider !== "string" || provider.length === 0) return undefined;
			if (typeof model !== "string" || model.length === 0) return undefined;
			return { provider: provider, model: model };
		}

		/**
		 * The Host's verdict on the shipped tool-level subagent routing, or
		 * `null` when the Host did not say (an older Host half, or no answer).
		 */
		function projectRouting(value) {
			return value === "active" || value === "bypassed" || value === "none" ? value : null;
		}

		/**
		 * Join the live catalog with the stored default route.
		 * @param groups - Catalog provider groups.
		 * @param storedRoute - Stored default route, if any.
		 * @param ready - Whether the catalog has loaded; a stored route no
		 *   adapter advertises is only flagged while the catalog is ready.
		 * @returns {{ groups: Array, unavailable: Array }} candidates.
		 */
		function catalogCandidates(groups, storedRoute, ready) {
			const result = { groups: [], unavailable: [] };
			const seen = new Set();
			for (const group of Array.isArray(groups) ? groups : []) {
				const models = [];
				for (const model of Array.isArray(group.models) ? group.models : []) {
					const key = routeKey({ provider: group.id, model: model.id });
					seen.add(key);
					models.push({
						key: key,
						provider: group.id,
						providerName: group.name,
						id: model.id,
						name: model.name,
						description: model.description,
						available: true,
					});
				}
				if (models.length > 0) result.groups.push({ id: group.id, name: group.name, models: models });
			}
			if (ready && storedRoute !== undefined && !seen.has(routeKey(storedRoute))) {
				result.unavailable.push({
					key: routeKey(storedRoute),
					provider: storedRoute.provider,
					providerName: storedRoute.provider,
					id: storedRoute.model,
					name: storedRoute.model,
					description: undefined,
					available: false,
				});
			}
			return result;
		}

		/**
		 * Resolve the root-menu value for the stored route.
		 * @returns {{ key: string, label: string|null, available: boolean, providerName: string|undefined }}
		 *   `label` is null when the lead's model is followed (the caller shows
		 *   its own localized "follow" copy).
		 */
		function summaryOf(route, groups, ready) {
			if (route === undefined) return { key: FOLLOW_KEY, label: null, available: true, providerName: undefined };
			const group = (Array.isArray(groups) ? groups : []).find((candidate) => candidate.id === route.provider);
			const model = group === undefined ? undefined : (group.models || []).find((candidate) => candidate.id === route.model);
			if (group === undefined || model === undefined) {
				return { key: routeKey(route), label: route.provider + "/" + route.model, available: ready ? false : true, providerName: undefined };
			}
			return { key: routeKey(route), label: model.name, available: true, providerName: group.name };
		}

		/** Display name for a route: catalog model name when known, else provider/model. */
		function routeLabel(route, groups) {
			if (route === undefined) return "";
			const summary = summaryOf(route, groups, true);
			return summary.label ?? "";
		}

		/** The rule for one (lead route, type) pair, or undefined. Mirrors the Host's `resolveRule`. */
		function resolveRule(rules, lead, typeId) {
			let found;
			for (const rule of Array.isArray(rules) ? rules : []) {
				if (rule && rule.type === typeId && sameRoute(rule.lead, lead)) found = rule;
			}
			return found === undefined ? undefined : found.model;
		}

		/** The teammate default paired with one lead route, or undefined. Mirrors the Host's `resolvePair`. */
		function resolvePair(pairs, lead) {
			let found;
			for (const pair of Array.isArray(pairs) ? pairs : []) {
				if (pair && sameRoute(pair.lead, lead)) found = pair;
			}
			return found === undefined ? undefined : found.model;
		}

		/** The per-lead cap configured for one lead route, or undefined. Mirrors the Host's `resolveLimit`. */
		function resolveLimit(limits, lead) {
			let found;
			for (const entry of Array.isArray(limits) ? limits : []) {
				if (entry && sameRoute(entry.lead, lead)) found = entry;
			}
			return found === undefined ? undefined : found.limit;
		}

		/** Lead routes that have a pair, a limit or at least one rule, in first-seen order. */
		function configuredLeads(rules, pairs = [], limits = []) {
			const out = [];
			for (const item of [...(Array.isArray(rules) ? rules : []), ...(Array.isArray(pairs) ? pairs : []), ...(Array.isArray(limits) ? limits : [])]) {
				if (item && item.lead && !out.some((lead) => sameRoute(lead, item.lead))) out.push({ provider: item.lead.provider, model: item.lead.model });
			}
			return out;
		}

		/** Validate a compaction threshold: a number in (0, 1], or a percent string like "80%". Returns the ratio. */
		function parseRatio(value) {
			if (typeof value === "string") {
				const text = value.trim();
				const number = Number(text.endsWith("%") ? text.slice(0, -1) : text);
				if (!Number.isFinite(number)) return undefined;
				return parseRatio(text.endsWith("%") ? number / 100 : number <= 1 ? number : number / 100);
			}
			if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
			if (value > 1 && value <= 100) return parseRatio(value / 100);
			if (value <= 0 || value > 1) return undefined;
			return Math.round(value * 1000) / 1000;
		}

		/** Ratio → whole percent for display. */
		function ratioPercent(ratio) {
			return Math.round((parseRatio(ratio) ?? RATIO_DEFAULT) * 100);
		}

		/** The compaction policy entry for one exact model route, or undefined. */
		function compactionPolicyFor(policies, route) {
			let found;
			for (const policy of Array.isArray(policies) ? policies : []) {
				if (policy && policy.provider === route.provider && policy.model === route.model) found = policy;
			}
			return found === undefined ? undefined : found;
		}

		/** Validate a teammate cap: a safe integer ≥ 1 (the Host schema's floor). */
		function parseLimit(value) {
			const number = typeof value === "number" ? value : Number(String(value ?? "").trim());
			if (!Number.isSafeInteger(number) || number < 1 || Object.is(number, -0)) return undefined;
			return number;
		}

		/** Split a comma-separated field into trimmed, de-duplicated keywords. */
		function parseList(text) {
			const out = [];
			for (const item of String(text ?? "").split(/[,，、\n]/)) {
				const word = item.trim();
				if (word.length > 0 && !out.includes(word)) out.push(word);
			}
			return out;
		}

		function joinList(list) {
			return (Array.isArray(list) ? list : []).join(", ");
		}

		/** Built-in type templates the menu and the settings page add in one tap. */
		/**
		 * Built-in type templates: keywords for classification plus the Agent
		 * preset teammates of the type start with (`""` keeps the lead's).
		 * `ptc` ships with DSH; `developer` and `file-edit` are this user's
		 * presets — a missing preset is skipped by the Host with a log line.
		 */
		const TYPE_PRESETS = Object.freeze([
			Object.freeze({ id: "explore", preset: "ptc", keywords: Object.freeze(["explore", "search", "find", "read", "investigate", "survey", "locate", "调研", "探索", "搜索", "查找", "梳理", "阅读", "定位"]) }),
			Object.freeze({ id: "build", preset: "developer", keywords: Object.freeze(["build", "implement", "create", "develop", "scaffold", "实现", "构建", "开发", "创建", "搭建"]) }),
			Object.freeze({ id: "review", preset: "ptc", keywords: Object.freeze(["review", "check", "verify", "test", "audit", "lint", "审查", "检查", "测试", "校验", "审计"]) }),
			Object.freeze({ id: "edit", preset: "file-edit", keywords: Object.freeze(["edit", "modify", "patch", "change", "update", "rewrite", "refactor", "write", "fix", "编辑", "修改", "补丁", "更改", "更新", "重构", "改写", "修复", "编写"]) }),
		]);

		/** The presets as storable types with localized labels. */
		function presetTypes(t) {
			return TYPE_PRESETS.map((preset) => ({ id: preset.id, label: t("preset." + preset.id), keywords: [...preset.keywords], preset: preset.preset }));
		}

		/** Minimal uSES-compatible snapshot store; returns the same reference when nothing changes. */
		function createStore(initial) {
			let state = initial;
			const listeners = new Set();
			return {
				getSnapshot() { return state; },
				subscribe(listener) {
					listeners.add(listener);
					return () => { listeners.delete(listener); };
				},
				set(next) {
					if (Object.is(next, state)) return;
					state = next;
					for (const listener of [...listeners]) listener();
				},
				update(reducer) {
					const next = reducer(state);
					if (Object.is(next, state)) return;
					state = next;
					for (const listener of [...listeners]) listener();
				},
			};
		}

		/* ---------------------------------------------------------------- */
		/* runtime                                                           */
		/* ---------------------------------------------------------------- */

		let runtime = null;

		/** Replace, add or remove the entry for one lead route in a lead-keyed list. */
		function upsertByLead(list, lead, entry) {
			const others = (Array.isArray(list) ? list : []).filter((item) => !sameRoute(item.lead, lead));
			return entry === undefined ? others : [...others, entry];
		}

		/**
		 * One Host round trip over the same-origin route.
		 * @returns the response `value`.
		 * @throws an Error whose `code` is the envelope's error code and whose
		 *   `status` is the HTTP status; the message is the envelope's, or
		 *   `HTTP <status>` when no envelope came.
		 */
		async function request(body) {
			for (let attempt = 0; ; attempt += 1) {
				const response = await fetch(ROUTE, {
					method: "POST",
					credentials: "same-origin",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
				let envelope = null;
				try {
					envelope = await response.json();
				} catch {
					envelope = null;
				}
				if (envelope && envelope.ok === true) return envelope.value;
				// No route owns the path yet: the Host registers it as soon as its
				// listener is up, and the static fallback answers 404/405 meanwhile
				// with no envelope. The request never reached the document, so asking
				// again is safe and beats showing a bare status code.
				const unclaimed = envelope === null && (response.status === 404 || response.status === 405);
				if (unclaimed && attempt < ROUTE_WAITS.length) {
					await new Promise((resolve) => setTimeout(resolve, ROUTE_WAITS[attempt]));
					continue;
				}
				const error = new Error(envelope?.error?.message ?? "HTTP " + String(response.status));
				error.code = envelope?.error?.code;
				error.status = response.status;
				throw error;
			}
		}

		function createRuntime(ctx, form, limitsForm) {
			const translate = ctx.locale?.bind?.(NS) ?? ((key) => key);
			/**
			 * The text a route failure shows as: the Host's own message when it
			 * sent one, otherwise what to do about the bare status.
			 */
			const describe = (error) => {
				const message = error instanceof Error ? error.message : String(error);
				// A bare status, or the browser's own wording for a request that never got an answer.
				const unreachable = /^HTTP \d+$/.test(message) || /^(Failed to fetch|Load failed|NetworkError)/i.test(message);
				if (!unreachable) return message;
				if (error.status === 401 || error.status === 403) return translate("page.errorUnauthorized") + " (" + message + ")";
				return translate("page.errorUnreachable") + " (" + message + ")";
			};
			const store = createStore({
				form: form.getSnapshot(),
				catalog: { status: "idle", groups: EMPTY_GROUPS, failures: [] },
				pendingKey: null,
				presets: { status: "idle", list: [] },
				limits: limitsForm === undefined
					? { status: "unavailable", value: undefined, writable: false, pending: false }
					: { status: limitsForm.getSnapshot().status, value: limitsForm.getSnapshot().value, writable: limitsForm.getSnapshot().writable, pending: false },
				// Compaction thresholds come from the Agent preset declarations (read view) and are
				// written through the same route; `served` is false when no preset carries the row.
				compaction: { status: "unavailable", value: undefined, writable: false, pending: false, presets: [] },
				config: { status: "idle", types: EMPTY_TYPES, rules: [], pairs: [], limits: [], globalLimit: null, leads: [], teamModeGate: true, officialRouting: "unknown", recent: [], revision: 0, source: "config", saving: null, error: null },
			});
		let catalogGeneration = 0;
		let catalogRetry;
		let disposed = false;

			const publishForm = () => {
				const snapshot = form.getSnapshot();
				store.update((state) => (snapshot === state.form ? state : { ...state, form: snapshot }));
			};

			/** Project the read view's compaction summary into the store slice the UI consumes. */
			const projectCompaction = (summary) => {
				if (summary === undefined || summary === null || typeof summary !== 'object') {
					return { status: "unavailable", value: undefined, writable: false, pending: false, presets: [] };
				}
				const served = summary.served === true;
				return {
					status: served ? "ready" : "unavailable",
					value: { thresholdRatio: parseRatio(summary.thresholdRatio) ?? RATIO_DEFAULT, modelPolicies: Array.isArray(summary.modelPolicies) ? summary.modelPolicies : [] },
					writable: served,
					pending: false,
					presets: Array.isArray(summary.presets) ? summary.presets : [],
				};
			};

			const publishLimits = () => {
				if (limitsForm === undefined) return;
				const snapshot = limitsForm.getSnapshot();
				store.update((state) => ({
					...state,
					limits: { status: snapshot.status, value: snapshot.value, writable: snapshot.writable, pending: state.limits.pending },
				}));
			};

		// Every call supersedes the loads in flight; the generation fence discards their answers.
		async function loadCatalog(attempt = 0) {
			if (disposed) return;
			const generation = ++catalogGeneration;
			if (catalogRetry !== undefined) {
				clearTimeout(catalogRetry);
				catalogRetry = undefined;
			}
			store.update((state) => ({ ...state, catalog: { ...state.catalog, status: "loading" } }));
				let next;
				try {
					const response = await ctx.remote.models.catalog();
					if (generation !== catalogGeneration) return;
					next = response.ok
						? { status: "ready", groups: response.value.groups ?? EMPTY_GROUPS, failures: response.value.failures ?? [] }
						// Keep the last good list on a failed refresh so the pane stays usable.
						: { status: "error", groups: store.getSnapshot().catalog.groups, failures: [] };
				} catch (error) {
					if (generation !== catalogGeneration) return;
				next = { status: "error", groups: store.getSnapshot().catalog.groups, failures: [] };
			}
			store.update((state) => (Object.is(next, state.catalog) ? state : { ...state, catalog: next }));
			// A catalog that failed to load is asked again on its own: right after a cold start
			// the first call can lose the race against the adapters, and a page left without a
			// catalog mislabels every saved model until someone reloads it.
			if (next.status === "error" && attempt < CATALOG_WAITS.length) {
				const retry = setTimeout(() => {
					if (catalogRetry !== retry) return;
					catalogRetry = undefined;
					if (generation === catalogGeneration) void loadCatalog(attempt + 1);
				}, CATALOG_WAITS[attempt]);
				// A pending retry must never keep the page (or a test process) alive.
				retry.unref?.();
				catalogRetry = retry;
			}
		}

			function refreshCatalog() {
				return loadCatalog();
			}

			function resetConnection() {
				if (disposed) return Promise.resolve();
				catalogGeneration += 1;
				store.update((state) => ({
					...state,
					pendingKey: null,
					catalog: { status: "idle", groups: EMPTY_GROUPS, failures: [] },
					config: { ...state.config, status: "idle", saving: null },
					limits: { ...state.limits, pending: false },
					compaction: { ...state.compaction, pending: false },
					presets: { status: "idle", list: state.presets.list },
				}));
				return Promise.all([loadCatalog(), loadConfig()]).then(() => undefined);
			}

			/** Read the routing document from the Host half. */
			async function loadConfig() {
				if (disposed) return;
				store.update((state) => ({ ...state, config: { ...state.config, status: "loading", error: null } }));
				let next;
				try {
					const value = await request({ action: "read" });
					if (disposed) return;
					next = {
						status: "ready",
						types: Array.isArray(value?.types) ? value.types : EMPTY_TYPES,
						rules: Array.isArray(value?.rules) ? value.rules : [],
						pairs: Array.isArray(value?.pairs) ? value.pairs : [],
						limits: Array.isArray(value?.limits) ? value.limits : [],
						globalLimit: Number.isSafeInteger(value?.globalLimit) && value.globalLimit >= 1 ? value.globalLimit : null,
						leads: Array.isArray(value?.leads) ? value.leads.filter((lead) => lead && typeof lead.provider === "string" && typeof lead.model === "string") : [],
						teamModeGate: value?.teamModeGate !== false,
						officialRouting: projectRouting(value?.officialRouting?.state) ?? "unknown",
						recent: Array.isArray(value?.recent) ? value.recent : [],
						revision: Number.isSafeInteger(value?.revision) ? value.revision : 0,
						source: value?.source === "state" ? "state" : "config",
						saving: null,
						error: null,
					};
					const compaction = projectCompaction(value?.compaction);
					store.update((state) => ({ ...state, config: next, compaction: { ...compaction, pending: state.compaction.pending } }));
					return;
				} catch (error) {
					if (disposed) return;
					next = { ...store.getSnapshot().config, status: "error", saving: null, error: describe(error) };
				}
				store.update((state) => ({ ...state, config: next }));
			}

			/**
			 * Persist a patch of the routing document with the revision the editor read.
			 * @param patch - any of types, rules, pairs, limits, globalLimit; omitted
			 *   fields keep their current value.
			 * @param saving - key shown as pending while the write is in flight.
			 * @returns null on success, "conflict" when the Host moved on (the
			 *   store already holds the reloaded document), else a failure message.
			 */
			async function saveConfig(patch, saving) {
				if (disposed) return "disposed";
				const current = store.getSnapshot().config;
				const next = { types: current.types, rules: current.rules, pairs: current.pairs, limits: current.limits, globalLimit: current.globalLimit, leads: current.leads, teamModeGate: current.teamModeGate !== false, ...patch };
				store.update((state) => ({ ...state, config: { ...state.config, saving: saving ?? true, error: null } }));
				try {
					const value = await request({ action: "write", expectedRevision: current.revision, ...next });
					if (disposed) return "disposed";
					const compaction = value?.compaction === undefined ? null : projectCompaction(value.compaction);
					store.update((state) => ({
						...state,
						...(compaction === null ? {} : { compaction }),
						config: {
							...state.config,
							status: "ready",
							types: Array.isArray(value?.types) ? value.types : next.types,
							rules: Array.isArray(value?.rules) ? value.rules : next.rules,
							pairs: Array.isArray(value?.pairs) ? value.pairs : next.pairs,
							limits: Array.isArray(value?.limits) ? value.limits : next.limits,
							globalLimit: Number.isSafeInteger(value?.globalLimit) && value.globalLimit >= 1 ? value.globalLimit : next.globalLimit,
							leads: Array.isArray(value?.leads) ? value.leads : next.leads,
							teamModeGate: typeof value?.teamModeGate === "boolean" ? value.teamModeGate : next.teamModeGate,
							officialRouting: projectRouting(value?.officialRouting?.state) ?? state.config.officialRouting,
							recent: Array.isArray(value?.recent) ? value.recent : current.recent,
							revision: Number.isSafeInteger(value?.revision) ? value.revision : current.revision + 1,
							source: value?.source === "state" ? "state" : "config",
							saving: null,
							error: null,
						},
					}));
					return null;
				} catch (error) {
					if (disposed) return "disposed";
					store.update((state) => ({ ...state, config: { ...state.config, saving: null } }));
					if (error?.code === "REVISION_CONFLICT") {
						await loadConfig();
						return "conflict";
					}
					return describe(error);
				}
			}

			/** Read the Agent preset roster through the optional `remote.agentPresets` namespace. */
			async function loadPresets(remotePresets) {
				if (disposed || remotePresets === undefined) return;
				store.update((state) => ({ ...state, presets: { ...state.presets, status: "loading" } }));
				let next;
				try {
					const response = await remotePresets.list();
					if (disposed) return;
					next = response.ok
						? { status: "ready", list: (Array.isArray(response.value?.presets) ? response.value.presets : []).map((row) => ({ id: String(row.id), name: typeof row.name === "string" && row.name.length > 0 ? row.name : String(row.id) })) }
						: { status: "error", list: store.getSnapshot().presets.list };
				} catch (error) {
					if (disposed) return;
					next = { status: "error", list: store.getSnapshot().presets.list };
				}
				store.update((state) => ({ ...state, presets: next }));
			}

			/** Drop the saved document so the row's `config` seeds apply again. */
			async function resetConfig() {
				if (disposed) return "disposed";
				try {
					const value = await request({ action: "reset" });
					if (disposed) return "disposed";
					const compaction = value?.compaction === undefined ? null : projectCompaction(value.compaction);
					store.update((state) => ({
						...state,
						...(compaction === null ? {} : { compaction }),
						config: {
							...state.config,
							status: "ready",
							types: Array.isArray(value?.types) ? value.types : EMPTY_TYPES,
							rules: Array.isArray(value?.rules) ? value.rules : [],
							pairs: Array.isArray(value?.pairs) ? value.pairs : [],
							limits: Array.isArray(value?.limits) ? value.limits : [],
							globalLimit: Number.isSafeInteger(value?.globalLimit) && value.globalLimit >= 1 ? value.globalLimit : null,
							leads: Array.isArray(value?.leads) ? value.leads : [],
							teamModeGate: value?.teamModeGate !== false,
							officialRouting: projectRouting(value?.officialRouting?.state) ?? state.config.officialRouting,
							recent: Array.isArray(value?.recent) ? value.recent : [],
							revision: Number.isSafeInteger(value?.revision) ? value.revision : 0,
							source: value?.source === "state" ? "state" : "config",
							saving: null,
							error: null,
						},
					}));
					return null;
				} catch (error) {
					return error instanceof Error ? error.message : String(error);
				}
			}

			/**
			 * Set the global compaction threshold (window fraction in (0, 1]); the Host
			 * writes it into every Agent preset declaration that carries the row.
			 * @returns null on success, otherwise a failure code or message.
			 */
			async function setCompactionGlobal(ratio) {
				const parsed = parseRatio(ratio);
				if (parsed === undefined) return "invalid";
				return saveConfig({ compaction: { thresholdRatio: parsed } }, "ratio:global");
			}

			/**
			 * Set or clear the compaction threshold for every agent routed to one model.
			 * @param overrides - optional batch `{ lead, ratio }` (ratio undefined clears).
			 */
			async function setCompactionForLead(lead, ratio, overrides) {
				const batch = overrides ?? [{ lead, ratio }];
				const policies = batch.filter((item) => item.lead !== undefined).map((item) => ({
					provider: item.lead.provider,
					model: item.lead.model,
					thresholdRatio: item.ratio === undefined || item.ratio === null ? null : parseRatio(item.ratio),
				}));
				if (policies.some((policy) => policy.thresholdRatio === undefined)) return "invalid";
				return saveConfig({ compaction: { policies } }, "ratio:" + (batch.length === 1 ? routeKey(batch[0].lead) : "batch"));
			}

			/**
			 * Persist one team-default choice. `undefined` clears the route so children inherit the lead.
			 * @returns null on success, otherwise a failure code or message for the caller to localize.
			 */
			async function select(route) {
				if (disposed) return "disposed";
				const snapshot = form.getSnapshot();
				if (snapshot.status !== "ready") return "unavailable";
				if (!snapshot.writable) return "unavailable";
				const current = decodeDefaultModel(snapshot.value?.[FIELD]);
				if (sameRoute(current, route)) return null;
				const key = route === undefined ? FOLLOW_KEY : routeKey(route);
				store.update((state) => ({ ...state, pendingKey: key }));
				let accepted;
				try {
					accepted = route === undefined
						? await form.unset(FIELD)
						: await form.set(FIELD, { provider: route.provider, model: route.model });
				} catch (error) {
					store.update((state) => ({ ...state, pendingKey: null }));
					return error instanceof Error ? error.message : String(error);
				}
				if (disposed) return "disposed";
				store.update((state) => ({ ...state, pendingKey: null }));
				return accepted ? null : "refused";
			}

			/**
			 * Set the user's global teammate cap (stored in the document; the shipped
			 * `subagent.maxActiveSubagents` becomes the runtime ceiling).
			 * @returns null on success, "conflict", or a failure message.
			 */
			async function setGlobalLimit(limit) {
				const number = parseLimit(limit);
				if (number === undefined) return "invalid";
				return saveConfig({ globalLimit: number }, "global-limit");
			}

			return {
				store,
				select,
				setGlobalLimit,
				setCompactionGlobal,
				setCompactionForLead,
				publishLimits,
				loadCatalog,
				refreshCatalog,
				loadConfig,
				loadPresets,
				saveConfig,
				resetConfig,
				resetConnection,
				publishForm,
			dispose() {
				disposed = true;
				catalogGeneration += 1;
				if (catalogRetry !== undefined) {
					clearTimeout(catalogRetry);
					catalogRetry = undefined;
				}
			},
			};
		}

		/* ---------------------------------------------------------------- */
		/* settings page                                                     */
		/* ---------------------------------------------------------------- */

		function TextField({ value, onInput, ariaLabel, invalid, title, disabled, "data-col": dataCol }) {
			return h("input", {
				type: "text",
				className: "dtm-input",
				"data-col": dataCol,
				value: value,
				"aria-label": ariaLabel,
				"aria-invalid": invalid ? "true" : undefined,
				title: title,
				disabled: disabled,
				onChange: (event) => { onInput(event.target.value); },
			});
		}

	/**
	 * One `<select>` over the catalog, grouped by provider, with a leading placeholder option
	 * (omitted when `placeholder` is empty). Keys listed in `marked` get " · markedLabel" appended,
	 * so a select that switches between configurations can say which leads already have one.
	 */
	function ModelSelect({ value, groups, extraRoutes, placeholder, ariaLabel, disabled, onChange, unavailableLabel, marked, markedLabel }) {
		const markedKeys = Array.isArray(marked) ? marked : [];
		const mark = (key) => (markedKeys.includes(key) && markedLabel ? " · " + markedLabel : "");
		const options = placeholder ? [h("option", { key: "", value: "" }, placeholder)] : [];
		const seen = new Set();
		for (const route of extraRoutes) {
			const key = routeKey(route);
			if (seen.has(key) || groups.some((group) => group.id === route.provider && group.models.some((model) => model.id === route.model))) continue;
			seen.add(key);
			const suffix = unavailableLabel ? " (" + unavailableLabel + ")" : "";
			options.push(h("option", { key: "extra:" + key, value: key }, route.provider + "/" + route.model + suffix + mark(key)));
		}
		for (const group of groups) {
			options.push(h("optgroup", { key: "group:" + group.id, label: group.name },
				group.models.map((model) => {
					const key = routeKey({ provider: group.id, model: model.id });
					return h("option", { key: key, value: key }, model.name + mark(key));
				})));
		}
			return h("select", {
				className: "dtm-select",
				"aria-label": ariaLabel,
				value: value,
				disabled: disabled,
				onChange: (event) => { onChange(event.target.value); },
			}, options);
		}

		/** One `<select>` over the Agent preset roster with a leading "inherit" option. */
		function PresetSelect({ value, roster, placeholder, ariaLabel, disabled, onChange, unavailableLabel }) {
			const options = [h("option", { key: "", value: "" }, placeholder)];
			const seen = new Set();
			for (const row of roster.status === "ready" ? roster.list : []) {
				if (seen.has(row.id)) continue;
				seen.add(row.id);
				options.push(h("option", { key: "preset:" + row.id, value: row.id }, row.name === row.id ? row.id : row.name + " · " + row.id));
			}
			// A saved preset missing from the roster stays selectable instead of snapping to
			// "inherit". The label is a claim about the roster, so it waits until the roster answered.
			if (value.length > 0 && !seen.has(value)) {
				const suffix = roster.status === "ready" && unavailableLabel ? " (" + unavailableLabel + ")" : "";
				options.push(h("option", { key: "preset:" + value, value: value }, value + suffix));
			}
			return h("select", {
				className: "dtm-select",
				"aria-label": ariaLabel,
				value: value,
				disabled: disabled,
				onChange: (event) => { onChange(event.target.value); },
			}, options);
		}

		/** One `<select>` for a per-lead cap: follow the global cap, or 1..16 (plus a saved value outside that range). */
		function LimitSelect({ value, placeholder, ariaLabel, disabled, onChange }) {
			const choices = value !== undefined && !LIMIT_CHOICES.includes(value) ? [...LIMIT_CHOICES, value].sort((a, b) => a - b) : [...LIMIT_CHOICES];
			const options = [h("option", { key: "", value: "" }, placeholder), ...choices.map((count) => h("option", { key: String(count), value: String(count) }, String(count)))];
			return h("select", {
				className: "dtm-select",
				"aria-label": ariaLabel,
				value: value === undefined ? "" : String(value),
				disabled: disabled,
				onChange: (event) => { onChange(event.target.value === "" ? undefined : parseLimit(event.target.value)); },
			}, options);
		}

		/** One `<select>` for a per-model compaction threshold: inherit the global one, or a percent step. */
		function RatioSelect({ value, placeholder, ariaLabel, disabled, onChange }) {
			const choices = value !== undefined && !RATIO_CHOICES.includes(value) ? [...RATIO_CHOICES, value].sort((a, b) => a - b) : [...RATIO_CHOICES];
			const options = [h("option", { key: "", value: "" }, placeholder), ...choices.map((percent) => h("option", { key: String(percent), value: String(percent) }, percent + "%"))];
			return h("select", {
				className: "dtm-select",
				"aria-label": ariaLabel,
				value: value === undefined ? "" : String(value),
				disabled: disabled,
				onChange: (event) => { onChange(event.target.value === "" ? undefined : Number(event.target.value)); },
			}, options);
		}

		/** Per-model compaction overrides (route key → whole percent) from the shipped policy table. */
		function compactionOverrides(policies) {
			const out = {};
			for (const policy of Array.isArray(policies) ? policies : []) {
				const percent = policy ? ratioPercent(policy.thresholdRatio) : undefined;
				if (policy && percent !== undefined) out[policy.provider + "\0" + policy.model] = percent;
			}
			return out;
		}

		function routeFromKey(key) {
			const index = key.indexOf("\0");
			if (index <= 0) return undefined;
			return { provider: key.slice(0, index), model: key.slice(index + 1) };
		}

		const TYPE_ID = /^[a-z][a-z0-9-]{0,31}$/;

		/**
		 * Settings › Team model: the one place that edits everything. The team
		 * default model saves on change (it is the shipped `defaultModel`
		 * setting); types and routing are a staged draft with one Save.
		 */
		function TeamModelSettingsPage(props) {
			const state = props.useTeamModel((snapshot) => snapshot);
			const t = props.t;
			const saveConfig = props.saveConfig;
			const loadConfig = props.loadConfig;
			const resetConfig = props.resetConfig;
			const addType = props.addType;
			const select = props.select;
			const [draft, setDraft] = useState(null);
			const [status, setStatus] = useState(null);
			const [defaultBusy, setDefaultBusy] = useState(false);
			const [defaultStatus, setDefaultStatus] = useState(null);
			const limitInputId = useId();
			const ratioInputId = useId();
			const [limitBusy, setLimitBusy] = useState(false);
			const [limitStatus, setLimitStatus] = useState(null);
		const [ratioBusy, setRatioBusy] = useState(false);
		const [ratioStatus, setRatioStatus] = useState(null);
		const [gateStatus, setGateStatus] = useState(null);
		const [activeKey, setActiveKey] = useState(null);
		const config = state.config;
			const groups = state.catalog.groups;
			// "Saved but currently unavailable" is a claim about the catalog: it is only true once
			// the catalog answered and does not list the model. Before that the saved route is
			// simply shown as-is, so a page that opens before the catalog loads does not tell the
			// user their working configuration is gone.
			const savedLabel = state.catalog.status === "ready" ? t("pane.unavailableGroup") : "";

			useEffect(() => {
				if (config.status === "idle") void loadConfig();
			}, [config.status, loadConfig]);
			// Host-normalized types carry keyword/preset arrays; the text fields edit their joined form.
			// `cards` is editor-only state: one card per lead configuration, in display order.
			// Cards come from the persisted lead list first, then any lead that still carries a value
			// (documents written before cards were listed), so nothing configured ever disappears.
			const cardList = (leads, rules, pairs, limits) => {
				const keys = (Array.isArray(leads) ? leads : []).map(routeKey);
				for (const lead of configuredLeads(rules, pairs, limits)) {
					const key = routeKey(lead);
					if (!keys.includes(key)) keys.push(key);
				}
				return keys;
			};
			const adopt = (revision, types, rules, pairs, limits, leads) => ({ baseline: revision, types: types.map((type) => ({ ...type, keywords: joinList(type.keywords), preset: typeof type.preset === "string" ? type.preset : "" })), rules, pairs, limits: limits ?? [], cards: cardList(leads, rules, pairs, limits), compaction: compactionOverrides(state.compaction.value?.modelPolicies) });
			const draftEmpty = draft === null;
			useEffect(() => {
				if (config.status !== "ready") return;
				setDraft((current) => (current === null || current.baseline === config.revision ? adopt(config.revision, config.types, config.rules, config.pairs, config.limits, config.leads) : current));
			}, [config.status, config.revision, config.types, config.rules, config.pairs, config.limits, config.leads, draftEmpty]);

			if (config.status === "error") {
				return h("div", { className: "dtm-page" },
					h("div", { className: "dtm-error", role: "alert" },
						h("span", null, t("page.loadFailed", { message: config.error ?? "" })),
						h("button", { type: "button", className: "dtm-retry", onClick: () => { void loadConfig(); } }, t("action.retry")),
					));
			}
			if (draft === null) return h("div", { className: "dtm-page" }, h("p", { className: "dtm-summaryLine" }, t("status.formLoading")));

			// Adding, removing or re-keying a card counts as a change even when every field is "follow"/"inherit".
			// An unpicked card ("" key) is UI-only until it gets a lead model, so it never counts as a change.
			const dirty = JSON.stringify(draft.cards.filter(Boolean)) !== JSON.stringify(adopt(config.revision, config.types, config.rules, config.pairs, config.limits, config.leads).cards.filter(Boolean)) || JSON.stringify(draft.types) !== JSON.stringify(adopt(config.revision, config.types, config.rules, config.pairs, config.limits, config.leads).types) || JSON.stringify(draft.rules) !== JSON.stringify(config.rules) || JSON.stringify(draft.pairs) !== JSON.stringify(config.pairs) || JSON.stringify(draft.limits ?? []) !== JSON.stringify(config.limits ?? []) || JSON.stringify(draft.compaction ?? {}) !== JSON.stringify(compactionOverrides(state.compaction.value?.modelPolicies));
			const saving = config.saving === true;
			const updateTypes = (types) => { setDraft((current) => ({ ...current, types: types })); setStatus(null); };
			const updateRules = (rules) => { setDraft((current) => ({ ...current, rules: rules })); setStatus(null); };
			const updatePairs = (pairs) => { setDraft((current) => ({ ...current, pairs: pairs })); setStatus(null); };
			const updateLimits = (limits) => { setDraft((current) => ({ ...current, limits: limits })); setStatus(null); };
			const updateCards = (cards) => { setDraft((current) => ({ ...current, cards: cards })); setStatus(null); };;
			const updateType = (index, patch) => { updateTypes(draft.types.map((item, at) => (at === index ? { ...item, ...patch } : item))); };
			const ids = draft.types.map((type) => type.id.trim().toLowerCase());
			const idsValid = draft.types.every((type) => TYPE_ID.test(type.id.trim().toLowerCase())) && new Set(ids).size === ids.length;

			const save = async () => {
				if (!idsValid) { setStatus({ tone: "error", text: t("page.idInvalid") }); return; }
				const types = draft.types.map((type) => ({ id: type.id.trim().toLowerCase(), label: type.label.trim(), keywords: parseList(type.keywords), preset: (type.preset ?? "").trim().toLowerCase() }));
				const kept = types.map((type) => type.id);
				const rules = draft.rules.filter((rule) => kept.includes(rule.type));
				// Persist the card list itself so an all-default configuration survives a reload.
				const leads = cardKeys.map(routeFromKey).filter((lead) => lead !== undefined);
				const failure = await saveConfig({ types, rules, pairs: draft.pairs, limits: draft.limits ?? [], leads });
				if (failure !== null) {
					setStatus(failure === "conflict" ? { tone: "error", text: t("types.save.conflict") } : { tone: "error", text: t("types.save.failed", { message: failure }) });
					return;
				}
				// Compaction thresholds live in the shipped compaction setting: apply the
				// staged value of every card (undefined clears that model's policy); policies
				// for models without a card are kept as they are.
				const overrides = cardKeys.map((key) => ({ lead: routeFromKey(key), ratio: draft.compaction?.[key] === undefined ? undefined : draft.compaction[key] / 100 })).filter((item) => item.lead !== undefined);
				if (overrides.length > 0) {
					const ratioFailure = await props.setCompactionForLead(undefined, undefined, overrides);
					if (ratioFailure !== null) {
						setStatus({ tone: "error", text: ratioFailure === "unavailable" || ratioFailure === "refused" || ratioFailure === "disposed" ? t("compaction.unavailable") : t("compaction.save.failed", { message: ratioFailure }) });
						return;
					}
				}
				// Re-adopt from the saved document so the baseline matches the new revision and
				// an unpicked ("") card added but never given a lead model disappears.
				setDraft(null);
				setStatus({ tone: "ok", text: t("page.saved") });
			};

			// Team default model: saves immediately through the settings document.
			const form = state.form;
			const formReady = form?.status === "ready" && form.writable === true;
			const defaultRoute = decodeDefaultModel(form?.value?.[FIELD]);
			const chooseDefault = async (key) => {
				const route = routeFromKey(key);
				setDefaultBusy(true);
				setDefaultStatus(null);
				const failure = await select(route);
				setDefaultBusy(false);
				if (failure !== null) setDefaultStatus({ tone: "error", text: failure === "unavailable" || failure === "refused" || failure === "disposed" ? t("save.unavailable") : t("save.failed", { message: failure }) });
			};

			// Lead configurations: one per entry of `draft.cards`, but only one card shows at a time.
			// `activeKey` is the card on screen; it falls back to the first card whenever it is gone
			// (removed, discarded, or no longer in a re-adopted document) and to "" when none exist.
			const cardKeys = draft.cards;
			const activeIndex = cardKeys.includes(activeKey) ? cardKeys.indexOf(activeKey) : 0;
			const cardKey = cardKeys[activeIndex] ?? "";
			const pairFor = (route) => resolvePair(draft.pairs, route);
			// The head select switches configurations: a lead that already has one is shown as it is;
			// any other lead gets a new all-default configuration, appended and shown (kept on Save).
			const switchCard = (nextKey) => {
				if (nextKey === "" || nextKey === cardKey) return;
				if (!cardKeys.includes(nextKey)) updateCards([...cardKeys.filter((key) => key !== ""), nextKey]);
				setActiveKey(nextKey);
			};
			const removeCard = () => {
				const lead = routeFromKey(cardKey);
				setDraft((current) => {
					const compaction = { ...(current.compaction ?? {}) };
					delete compaction[cardKey];
					return { ...current, compaction };
				});
				if (lead !== undefined) {
					updateRules(draft.rules.filter((rule) => !sameRoute(rule.lead, lead)));
					updatePairs(draft.pairs.filter((pair) => !sameRoute(pair.lead, lead)));
					updateLimits((draft.limits ?? []).filter((entry) => !sameRoute(entry.lead, lead)));
				}
				// Show the neighbour of the removed card: the next one, else the previous one.
				const remaining = cardKeys.filter((_, at) => at !== activeIndex);
				updateCards(remaining);
				setActiveKey(remaining[Math.min(activeIndex, remaining.length - 1)] ?? null);
			};
			const activeLead = routeFromKey(cardKey);
			const activeLeadName = activeLead === undefined ? "" : routeLabel(activeLead, groups) || activeLead.provider + "/" + activeLead.model;
			const activePair = activeLead === undefined ? undefined : pairFor(activeLead);
			const presets = presetTypes(t);
			const addedIds = new Set(ids);
			const typeRows = draft.types.map((type, index) => h("div", { key: type.id + ":" + index, className: "dtm-table", "data-dtm-type": type.id },
				h(TextField, { value: type.id, ariaLabel: t("page.col.id"), invalid: !TYPE_ID.test(type.id.trim().toLowerCase()), title: t("page.idInvalid"), onInput: (value) => { updateType(index, { id: value }); } }),
				h(TextField, { value: type.label, ariaLabel: t("page.col.label"), onInput: (value) => { updateType(index, { label: value }); } }),
				h(TextField, { value: type.keywords, "data-col": "keywords", ariaLabel: t("page.col.keywords"), onInput: (value) => { updateType(index, { keywords: value }); } }),
				h(PresetSelect, { value: type.preset ?? "", roster: state.presets, placeholder: t("page.presetInherit"), ariaLabel: t("page.col.preset") + " · " + (type.id || index), unavailableLabel: t("pane.unavailableGroup"), onChange: (value) => { updateType(index, { preset: value }); } }),
				h("button", { type: "button", className: "dtm-iconBtn", "aria-label": t("page.removeType", { type: type.label || type.id }), title: t("page.removeType", { type: type.label || type.id }), onClick: () => { updateTypes(draft.types.filter((_, at) => at !== index)); } }, "×"),
			));

			const limits = state.limits;
			// The user's global cap lives in the routing document; the shipped setting is the runtime ceiling.
			const cap = state.config.globalLimit ?? parseLimit(limits.value?.[LIMIT_FIELD]) ?? LIMIT_DEFAULT;
			const runtimeCap = parseLimit(limits.value?.[LIMIT_FIELD]) ?? LIMIT_DEFAULT;
			const limitsReady = config.status === "ready";
			const compaction = state.compaction;
			const globalPercent = ratioPercent(compaction.value?.thresholdRatio);
			const commitLimit = async (value) => {
				const number = parseLimit(value);
				if (number === undefined) { setLimitStatus({ tone: "error", text: t("limits.invalid") }); return; }
				if (number === cap) { setLimitStatus(null); return; }
				setLimitBusy(true);
				setLimitStatus(null);
				const failure = await props.setGlobalLimit(number);
				setLimitBusy(false);
				if (failure !== null) setLimitStatus({ tone: "error", text: failure === "invalid" ? t("limits.invalid") : failure === "conflict" ? t("types.save.conflict") : failure === "unavailable" || failure === "refused" || failure === "disposed" ? t("save.unavailable") : t("limits.save.failed", { message: failure }) });
			};
			const commitRatio = async (value) => {
				const ratio = parseRatio(value);
				if (ratio === undefined) return;
				setRatioBusy(true);
				setRatioStatus(null);
				const failure = await props.setCompactionGlobal(ratio);
				setRatioBusy(false);
				if (failure !== null) setRatioStatus({ tone: "error", text: failure === "unavailable" || failure === "refused" || failure === "invalid" || failure === "disposed" ? t("compaction.unavailable") : t("compaction.save.failed", { message: failure }) });
			};
			// The Team-mode gate is saved at once like the caps: it is one flag in the same document.
			const commitGate = async (checked) => {
				if (checked === (config.teamModeGate !== false)) return;
				setGateStatus(null);
				const failure = await saveConfig({ teamModeGate: checked }, "team-mode-gate");
				if (failure !== null) setGateStatus({ tone: "error", text: failure === "conflict" ? t("types.save.conflict") : failure === "unavailable" || failure === "refused" || failure === "disposed" ? t("save.unavailable") : t("types.save.failed", { message: failure }) });
			};

			return h("div", { className: "dtm-page", "data-dtm-page": "team-model" },
				h("section", { className: "dtm-card" },
					h("h4", null, t("page.teamDefault")),
					h("p", { className: "dtm-pageHint" }, t("page.teamDefaultHint")),
					config.officialRouting === "active" ? h("p", { className: "dtm-footStatus", "data-tone": "error", role: "status" }, t("routing.active")) : null,
					config.officialRouting === "bypassed" ? h("p", { className: "dtm-footStatus", "data-tone": "ok", role: "status" }, t("routing.bypassed")) : null,
					h("div", { className: "dtm-row" },
						h("span", { className: "dtm-rowLabel" }, t("option.label")),
						h(ModelSelect, {
							value: defaultRoute === undefined ? "" : routeKey(defaultRoute),
							groups: groups,
							extraRoutes: defaultRoute === undefined ? [] : [defaultRoute],
							placeholder: t("option.follow"),
							unavailableLabel: t("pane.unavailableGroup"),
							ariaLabel: t("page.teamDefault"),
							disabled: !formReady || defaultBusy,
							onChange: (key) => { void chooseDefault(key); },
						}),
					),
					form?.status === "ready" && !form.writable ? h("p", { className: "dtm-pageHint" }, t("status.notWritable")) : null,
					form?.status !== "ready" && form?.status !== "unavailable" ? h("p", { className: "dtm-pageHint" }, t("status.formLoading")) : null,
					form?.status === "unavailable" ? h("p", { className: "dtm-pageHint" }, t("status.formUnavailable")) : null,
					defaultBusy ? h("p", { className: "dtm-pageHint", role: "status" }, t("save.pending")) : null,
					defaultStatus === null ? null : h("p", { className: "dtm-footStatus", "data-tone": defaultStatus.tone, role: "alert" }, defaultStatus.text),
				),
				h("section", { className: "dtm-card" },
					h("h4", null, t("limits.title")),
					h("p", { className: "dtm-pageHint" }, t("limits.hint")),
					h("p", { className: "dtm-pageHint" }, t("limits.ceilingHint", { ceiling: String(runtimeCap) })),
					config.status === "ready" ? h("div", { className: "dtm-row" },
						h("label", { className: "dtm-rowLabel", htmlFor: limitInputId }, t("limits.globalGroup")),
						h("div", { className: "dtm-stepper" },
							h("button", { type: "button", className: "dtm-btn", "aria-label": t("limits.decrease"), disabled: !limitsReady || limitBusy || cap <= 1, onClick: () => { void commitLimit(cap - 1); } }, "−"),
							h("input", {
								id: limitInputId,
								className: "dtm-input dtm-inputNum",
								type: "number",
								inputMode: "numeric",
								min: "1",
								step: "1",
								value: cap,
								"aria-label": t("limits.globalGroup"),
								"aria-invalid": limitStatus?.tone === "error" && limitStatus.text === t("limits.invalid") ? "true" : undefined,
								disabled: !limitsReady || limitBusy,
								onKeyDown: (event) => { if (event.key === "Enter") { event.preventDefault(); void commitLimit(event.currentTarget.value); } },
								onBlur: (event) => { void commitLimit(event.currentTarget.value); },
							}),
							h("button", { type: "button", className: "dtm-btn", "aria-label": t("limits.increase"), disabled: !limitsReady || limitBusy, onClick: () => { void commitLimit(cap + 1); } }, "+"),
						),
						h("span", { className: "dtm-footStatus" }, t("limits.value", { count: String(cap) })),
					) : h("p", { className: "dtm-pageHint" }, config.status === "loading" ? t("status.formLoading") : t("status.formUnavailable")),
					limitBusy ? h("p", { className: "dtm-footStatus", role: "status" }, t("save.pending")) : null,
					limitStatus === null ? null : h("p", { className: "dtm-footStatus", "data-tone": limitStatus.tone, role: "alert" }, limitStatus.text),
				),
				h("section", { className: "dtm-card" },
					h("h4", null, t("compaction.title")),
					h("p", { className: "dtm-pageHint" }, t("compaction.globalHint")),
					compaction.status === "ready" ? h("div", { className: "dtm-row" },
						h("label", { className: "dtm-rowLabel", htmlFor: ratioInputId }, t("compaction.globalLabel")),
						h("select", {
							id: ratioInputId,
							className: "dtm-select",
							"aria-label": t("compaction.globalLabel"),
							value: String(globalPercent),
							disabled: !compaction.writable || ratioBusy,
							onChange: (event) => { void commitRatio(Number(event.target.value) / 100); },
						}, [...new Set([...RATIO_CHOICES, globalPercent])].sort((a, b) => a - b).map((value) => h("option", { key: value, value: String(value) }, t("compaction.value", { percent: String(value) })))),
					) : compaction.status === "loading" ? h("p", { className: "dtm-pageHint" }, t("status.formLoading")) : h("p", { className: "dtm-pageHint" }, t("compaction.unavailable")),
					compaction.status === "ready" ? h("p", { className: "dtm-pageHint" }, t("compaction.where", { presets: (compaction.presets ?? []).join(", ") })) : null,
					ratioBusy ? h("p", { className: "dtm-footStatus", role: "status" }, t("save.pending")) : null,
					ratioStatus === null ? null : h("p", { className: "dtm-footStatus", "data-tone": ratioStatus.tone, role: "alert" }, ratioStatus.text),
				),
				h("section", { className: "dtm-card" },
					h("h4", null, t("page.typesTitle")),
					h("p", { className: "dtm-pageHint" }, t("page.typesHint")),
					h("div", { className: "dtm-table", role: "row" },
						h("span", { className: "dtm-tableHead" }, t("page.col.id")),
						h("span", { className: "dtm-tableHead" }, t("page.col.label")),
						h("span", { className: "dtm-tableHead", "data-col": "keywords" }, t("page.col.keywords")),
						h("span", { className: "dtm-tableHead" }, t("page.col.preset")),
						h("span", null),
					),
					typeRows,
					h("p", { className: "dtm-pageHint", style: { marginTop: "-2px" } }, state.presets.status === "loading" ? t("page.presetsLoading") : state.presets.status === "error" ? t("page.presetsFailed") : t("page.presetHint")),
					h("div", { className: "dtm-chips" },
						h("span", null, t("page.quickAdd")),
						presets.map((preset) => h("button", {
							key: "preset:" + preset.id,
							type: "button",
							className: "dtm-btn",
							disabled: saving || addedIds.has(preset.id),
							title: (preset.preset ? "preset: " + preset.preset + " · " : "") + preset.keywords.join(", "),
							onClick: () => { updateTypes([...draft.types, { id: preset.id, label: preset.label, keywords: preset.keywords.join(", "), preset: preset.preset }]); },
						}, (addedIds.has(preset.id) ? "✓ " : "+ ") + preset.label + " · " + preset.id + (preset.preset ? " (" + preset.preset + ")" : ""))),
					),
					h("div", null, h("button", { type: "button", className: "dtm-btn", disabled: saving, onClick: () => { updateTypes([...draft.types, { id: "", label: "", keywords: "", preset: "" }]); } }, t("page.addType"))),
				),
				h("section", { className: "dtm-card" },
					h("h4", null, t("lead.title")),
					h("p", { className: "dtm-pageHint" }, t("lead.hint")),
					state.catalog.status !== "ready" ? h("p", { className: "dtm-pageHint" },
						state.catalog.status === "error" ? t("page.catalogFailed") : t("page.catalogLoading"),
						state.catalog.status === "error" ? h("button", { type: "button", className: "dtm-btn", onClick: () => { props.refreshCatalog?.(); } }, t("page.catalogRetry")) : null,
					) : null,
					// A provider whose model list failed is the one case where the label is true; say why.
					...(state.catalog.failures ?? []).map((failure) => h("p", { key: "catalog-failure:" + failure.id, className: "dtm-pageHint" }, t("page.catalogFailure", { name: failure.name, message: failure.message }))),
					// The one card on screen. Its head select is the switcher between configurations;
					// the key follows the lead so a switch remounts the selects with the new values.
					h("div", { key: "card:" + cardKey, className: "dtm-cardItem", "data-dtm-lead": activeLeadName },
						h("div", { className: "dtm-row dtm-cardHead" },
							h("span", { className: "dtm-rowLabel dtm-cardIndex" }, cardKeys.length === 0 ? "" : t("lead.cardIndex", { index: String(activeIndex + 1), total: String(cardKeys.length) })),
							h(ModelSelect, {
								value: cardKey,
								groups: groups,
								// Every configured lead stays listed (also when it left the catalog) so the user can switch back to it.
								extraRoutes: cardKeys.map(routeFromKey).filter((route) => route !== undefined),
								placeholder: cardKey === "" ? t("lead.pickPlaceholder") : "",
								unavailableLabel: savedLabel,
								marked: cardKeys,
								markedLabel: t("lead.configured"),
								ariaLabel: t("lead.pick"),
								onChange: switchCard,
							}),
							activeLead === undefined ? null : h("button", { type: "button", className: "dtm-iconBtn", "aria-label": t("lead.clear", { lead: activeLeadName }), title: t("lead.clear", { lead: activeLeadName }), disabled: saving, onClick: removeCard }, "×"),
						),
						activeLead === undefined ? h("p", { className: "dtm-pageHint" }, t("lead.noneYet")) : [
							h("div", { key: "pair", className: "dtm-row" },
								h("span", { className: "dtm-rowLabel", title: t("lead.defaultHint") }, t("lead.defaultLabel")),
								h(ModelSelect, {
									value: activePair === undefined ? "" : routeKey(activePair),
									groups: groups,
									extraRoutes: activePair === undefined ? [] : [activePair],
									placeholder: t("lead.defaultFollow"),
									unavailableLabel: savedLabel,
									ariaLabel: t("lead.defaultLabel") + " · " + activeLeadName,
									onChange: (key) => {
										const picked = routeFromKey(key);
										const others = draft.pairs.filter((item) => !sameRoute(item.lead, activeLead));
										updatePairs(picked === undefined ? others : [...others, { lead: activeLead, model: picked }]);
									},
								}),
							),
							h("p", { key: "pairHint", className: "dtm-pageHint", style: { marginTop: "-4px" } }, t("lead.defaultHint")),
							h("div", { key: "limit", className: "dtm-row" },
								h("span", { className: "dtm-rowLabel", title: t("lead.limitHint") }, t("lead.limitLabel")),
								h(LimitSelect, {
									value: resolveLimit(draft.limits ?? [], activeLead),
									placeholder: t("limits.leadFollow", { count: String(cap) }),
									ariaLabel: t("lead.limitLabel") + " · " + activeLeadName,
									disabled: saving,
									onChange: (value) => {
										const others = (draft.limits ?? []).filter((entry) => !sameRoute(entry.lead, activeLead));
										updateLimits(value === undefined ? others : [...others, { lead: activeLead, limit: value }]);
									},
								}),
							),
							h("p", { key: "limitHint", className: "dtm-pageHint", style: { marginTop: "-4px" } }, t("lead.limitHint")),
							state.compaction.status === "ready" ? [
								h("div", { key: "ratio", className: "dtm-row" },
									h("span", { className: "dtm-rowLabel", title: t("compaction.cardHint") }, t("compaction.cardLabel")),
									h(RatioSelect, {
										value: draft.compaction[cardKey],
										placeholder: t("compaction.inherit", { percent: String(globalPercent) }),
										ariaLabel: t("compaction.cardLabel") + " · " + activeLeadName,
										disabled: saving,
										onChange: (value) => { setDraft((current) => ({ ...current, compaction: { ...current.compaction, [cardKey]: value } })); setStatus(null); },
									}),
								),
								h("p", { key: "ratioHint", className: "dtm-pageHint", style: { marginTop: "-4px" } }, t("compaction.cardHint")),
							] : null,
							draft.types.length === 0
								? h("p", { key: "noTypes", className: "dtm-pageHint" }, t("types.noneYet"))
								: h("div", { key: "types", className: "dtm-routeTable" },
									h("div", { className: "dtm-row dtm-rowHead" },
										h("span", { className: "dtm-tableHead" }, t("lead.typesLabel")),
										h("span", { className: "dtm-tableHead" }, t("page.col.model")),
									),
									...draft.types.map((type) => {
										const rule = resolveRule(draft.rules, activeLead, type.id);
										return h("div", { key: "route:" + type.id, className: "dtm-row" },
											h("span", { className: "dtm-rowLabel", title: type.id }, type.label ? type.label + " · " + type.id : type.id),
											h(ModelSelect, {
												value: rule === undefined ? "" : routeKey(rule),
												groups: groups,
												// A saved route that left the catalog stays selectable instead of falling back to the placeholder.
												extraRoutes: rule === undefined ? [] : [rule],
												placeholder: t("lead.typeFollow"),
												unavailableLabel: savedLabel,
												ariaLabel: t("lead.typesLabel") + " · " + activeLeadName + " · " + type.id,
												onChange: (key) => {
													const picked = routeFromKey(key);
													const next = draft.rules.filter((item) => !(item.type === type.id && sameRoute(item.lead, activeLead)));
													if (picked !== undefined) next.push({ lead: activeLead, type: type.id, model: picked });
													updateRules(next);
												},
											}),
										);
									}),
								),
						],
					),
					h("div", { className: "dtm-foot" },
						h("button", { type: "button", className: "dtm-btn dtm-btnPrimary", disabled: !dirty || saving || !idsValid, onClick: () => { void save(); } }, saving ? t("page.saving") : t("page.save")),
						h("button", { type: "button", className: "dtm-btn", disabled: !dirty || saving, onClick: () => { setDraft(adopt(config.revision, config.types, config.rules, config.pairs, config.limits, config.leads)); setStatus(null); } }, t("page.discard")),
						status === null ? (dirty ? h("span", { className: "dtm-footStatus" }, t("page.dirty")) : null) : h("span", { className: "dtm-footStatus", "data-tone": status.tone, role: "status" }, status.text),
						!idsValid ? h("span", { className: "dtm-footStatus", "data-tone": "error" }, t("page.idInvalid")) : null,
					),
				),
				h("section", { className: "dtm-card" },
					h("h4", null, t("page.howTitle")),
					h("label", { className: "dtm-gate", "data-dtm-gate": "" },
						h("input", { type: "checkbox", checked: config.teamModeGate !== false, disabled: config.status !== "ready" || saving, onChange: (event) => { void commitGate(event.currentTarget.checked); } }),
						h("span", null, t("page.gateTitle")),
					),
					h("p", { className: "dtm-pageHint" }, t("page.gateHint")),
					gateStatus === null ? null : h("p", { className: "dtm-pageHint", "data-tone": gateStatus.tone, role: "status" }, gateStatus.text),
					h("ol", { className: "dtm-steps" }, (Array.isArray(t("page.howSteps")) ? t("page.howSteps") : [t("page.howSteps")]).map((step, index) => h("li", { key: index }, step))),
					h("p", { className: "dtm-pageHint" }, t("page.howCheck")),
				),
				h("section", { className: "dtm-card" },
					h("h4", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" } },
						h("span", null, t("recent.title")),
						h("button", { type: "button", className: "dtm-btn", disabled: config.status === "loading", onClick: () => { void loadConfig(); } }, t("recent.refresh")),
					),
					h("p", { className: "dtm-pageHint" }, t("recent.hint")),
					config.recent.length === 0
						? h("p", { className: "dtm-pageHint" }, t("recent.empty"))
						: h("div", { className: "dtm-table dtm-recentTable", role: "table" },
							h("span", { className: "dtm-tableHead" }, t("recent.time")),
							h("span", { className: "dtm-tableHead" }, t("recent.label")),
							h("span", { className: "dtm-tableHead" }, t("recent.result")),
							...[...config.recent].reverse().map((entry, index) => {
								const routeName = (route) => route ? (routeLabel(route, groups) || route.provider + "/" + route.model) : "";
								const result = entry.reason === "routed"
									? t(entry.via === "pair" ? "recent.routed.pair" : entry.via === "team-default" ? "recent.routed.team" : "recent.routed.type", { model: routeName(entry.route) })
									: entry.reason === "already" ? t("recent.already", { model: routeName(entry.route) })
									: entry.reason === "explicit" ? t("recent.explicit", { model: routeName(entry.declared) })
									: entry.reason === "not-in-catalog" ? t("recent.not-in-catalog", { model: routeName(entry.route) })
									: entry.reason === "fork" ? t("recent.fork")
									: entry.reason === "untyped" ? t("recent.untyped")
									: entry.reason === "no-rule" ? t("recent.no-rule")
									: String(entry.reason);
								const typeText = entry.typeId === undefined ? "—" : entry.typeId + (entry.preset === undefined ? "" : " · " + (entry.preset === "failed" ? t("recent.preset.failed") : entry.preset));
								const time = typeof entry.at === "string" ? new Date(entry.at) : null;
								const clock = time !== null && !Number.isNaN(time.getTime()) ? time.toLocaleTimeString([], { hour12: false }) : "";
								return h("div", { key: "recent:" + index, className: "dtm-recentRow", role: "row" },
									h("span", { className: "dtm-recentTime" }, clock),
									h("span", { className: "dtm-recentLabel", title: (entry.label || "") + " · " + t("recent.lead", { model: routeName(entry.lead) }) }, entry.label || "—"),
									h("span", { className: "dtm-recentResult" }, result + " · " + typeText),
								);
							}),
						),
				),
				h("section", { className: "dtm-card" },
					h("h4", null, t("page.reset")),
					h("p", { className: "dtm-pageHint" }, t("page.resetHint")),
					h("div", null, h("button", { type: "button", className: "dtm-btn dtm-btnDanger", disabled: config.source !== "state" || saving, onClick: () => {
						void resetConfig().then((failure) => {
							// Drop the draft so the adoption effect re-reads the Host's fallback document.
							setDraft(null);
							setStatus(failure === null ? { tone: "ok", text: t("page.saved") } : { tone: "error", text: t("types.save.failed", { message: failure }) });
						});
					} }, t("page.reset"))),
				),
			);
		}

		/* ---------------------------------------------------------------- */
		/* plugin                                                            */
		/* ---------------------------------------------------------------- */

		// Associated service keys use `:` (DSH upgrade guide v0.4.0-alpha.1
		// cordis-associate-colon); property access stays `ctx.remote.models`.
		const inject = ["slots", "locale", "remote", "remote:models", "configForms"];

		function apply(ctx) {
			console.info("[team-model] client bundle " + BUILD);
			// A page can materialize the same plugin bundle for more than one Host
			// row; a second registration with the same cell id or pane key would throw.
			if (globalThis.__DSH_TEAM_MODEL_APPLIED__ === true) return;
			globalThis.__DSH_TEAM_MODEL_APPLIED__ = true;
			ctx.effect(() => () => {
				globalThis.__DSH_TEAM_MODEL_APPLIED__ = false;
			}, "team-model: release the apply guard");
			ensureStyle();
			ctx.effect(() => () => removeStyle(), "team-model: styles");
			ctx.effect(() => ctx.locale.register(NS, { zh: zh, en: en }), "team-model: dictionaries");

			// The team default belongs to the shipped Subagent plugin; this package only
			// reads and writes it through the shared settings document.
			const form = ctx.configForms.get(SETTINGS_NS);
			// The teammate cap lives in the shipped `subagent` settings; absent in a
			// profile without that plugin, and then every cap control stays hidden.
			const limitsForm = ctx.configForms.get(LIMITS_NS);
			// The shipped compaction plugin owns the threshold and per-model policies.
			const current = createRuntime(ctx, form, limitsForm);
			runtime = current;
			current.publishForm();
			ctx.effect(() => form.subscribe(() => { current.publishForm(); }), "team-model: setting subscription");
			if (limitsForm !== undefined) {
				current.publishLimits();
				ctx.effect(() => limitsForm.subscribe(() => { current.publishLimits(); }), "team-model: limits subscription");
			}
			// The catalog changes with adapters, model lists, settings commits and reconnects.
			ctx.effect(() => ctx.remote.$on("llm/adapters-updated", () => { void current.refreshCatalog(); }), "team-model: adapter invalidations");
			ctx.effect(() => ctx.remote.$on("llm/models-updated", () => { void current.refreshCatalog(); }), "team-model: model invalidations");
			ctx.effect(() => ctx.remote.$on("settings/document-updated", () => { void current.refreshCatalog(); }), "team-model: settings invalidations");
			ctx.effect(() => ctx.on("connection/reset", () => { void current.resetConnection(); }), "team-model: connection generation");
			ctx.effect(() => () => {
				current.dispose();
				if (runtime === current) runtime = null;
			}, "team-model: runtime");
			// The settings page and the type rows need the catalog and the routing document
			// whether or not the menu row is served.
			void current.loadCatalog();
			void current.loadConfig();
			// The Agent preset roster comes from an optional remote namespace; the
			// preset selects simply stay empty where it is not served.
			let presetsRemote;
			ctx.inject(["remote:agentPresets"], (scope) => {
				presetsRemote = scope.remote.agentPresets;
				const roster = () => { void current.loadPresets(presetsRemote); };
				roster();
				scope.effect(() => scope.remote.$on("plugin-manager/changed", roster), "team-model: preset roster invalidations");
				scope.effect(() => () => { presetsRemote = undefined; }, "team-model: preset roster release");
			});

			// The team follows the Settings configuration; nothing is added to the composer model menu.
			// Settings › Team model (the Plugins page lists the same entry on this
			// bundle): team default, types, routing, and how it applies.
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: SETTINGS_SECTION,
				// After the shipped account (-10), general (0), models (10) and agent presets (20).
				order: 30,
				label: () => ctx.locale.bind(NS)("page.navTitle"),
				locale: NS,
				inject: () => ({
					hooks: { teamModel: current.store },
					saveConfig: current.saveConfig,
					loadConfig: () => { void current.loadConfig(); },
					refreshCatalog: () => { void current.refreshCatalog(); },
					resetConfig: current.resetConfig,
					addType: current.addType,
					setLimit: current.setLimit,
					setLeadLimit: current.setLeadLimit,
					setGlobalLimit: current.setGlobalLimit,
					setCompactionGlobal: current.setCompactionGlobal,
					setCompactionForLead: current.setCompactionForLead,
					setPair: current.setPair,
					select: current.select,
					loadPresets: () => { void current.loadPresets(presetsRemote); },
				}),
			}, TeamModelSettingsPage));
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.NS = NS;
		exports.PACKAGE = PACKAGE;
		exports.SETTINGS_NS = SETTINGS_NS;
		exports.FIELD = FIELD;
		exports.FOLLOW_KEY = FOLLOW_KEY;
		exports.BUILD = BUILD;
		exports.routeKey = routeKey;
		exports.sameRoute = sameRoute;
		exports.decodeDefaultModel = decodeDefaultModel;
		exports.catalogCandidates = catalogCandidates;
		exports.summaryOf = summaryOf;
		exports.routeLabel = routeLabel;
		exports.resolveRule = resolveRule;
		exports.resolvePair = resolvePair;
		exports.resolveLimit = resolveLimit;
		exports.configuredLeads = configuredLeads;
		exports.parseList = parseList;
		exports.parseLimit = parseLimit;
		exports.parseRatio = parseRatio;
		exports.ratioPercent = ratioPercent;
		exports.compactionPolicyFor = compactionPolicyFor;
		exports.RATIO_CHOICES = RATIO_CHOICES;
		exports.LIMIT_CHOICES = LIMIT_CHOICES;
		exports.TYPE_PRESETS = TYPE_PRESETS;
		exports.presetTypes = presetTypes;
		exports.createStore = createStore;
		exports.createRuntime = createRuntime;
		exports.TeamModelSettingsPage = TeamModelSettingsPage;
		// Rendering primitives, exported for the page's render tests.
		exports.ModelSelect = ModelSelect;
		exports.PresetSelect = PresetSelect;
		exports.SETTINGS_SECTION = SETTINGS_SECTION;
		return module.exports;
	},
});
