#!/usr/bin/env node
/**
 * AI 服务商默认值回归测试（离线）
 *
 *   node test/presets.test.js
 *
 * 覆盖：
 * 1. bootstrap.js / preferences.js 两处 AI_PRESETS 必须完全一致（服务商、Base URL、默认模型）；
 * 2. 默认 Base URL 与 2026-12 官方文档核对结果一致，且补全后的端点正确；
 * 3. 旧版内置默认值迁移：只迁移“仍等于旧默认值”的字段，用户自定义值不动；
 * 4. 插件更名后的名称/描述/语言包/界面文案，以及设置页不再自带与 Zotero 自动标题重复的 h1。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src');

let pass = 0, fail = 0;
function check(name, actual, expected) {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	if (ok) { pass++; return; }
	fail++;
	console.log(`✗ ${name}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
}
function checkTrue(name, cond, detail) {
	if (cond) { pass++; return; }
	fail++;
	console.log(`✗ ${name}${detail ? '\n    ' + detail : ''}`);
}

function loadBootstrap() {
	const code = fs.readFileSync(path.join(SRC, 'bootstrap.js'), 'utf8')
		+ '\n;({ AI_PRESETS, AI_PRESET_LEGACY, migrateAiPreset, resolveAiEndpoint })';
	const sandbox = {
		Services: { prefs: { setCharPref() {}, getCharPref: () => '' } },
		Zotero: { debug() {}, HTTP: null },
		console, XMLHttpRequest: function () {}, PathUtils: {}, IOUtils: {}, Components: {},
	};
	sandbox.globalThis = sandbox;
	return vm.runInNewContext(code, sandbox, { filename: 'bootstrap.js' });
}

/* 从 preferences.js 文本里取出 AI_PRESETS 对象字面量再求值，避免执行整个面板脚本 */
function loadPreferencesPresets() {
	const text = fs.readFileSync(path.join(SRC, 'preferences.js'), 'utf8');
	const start = text.indexOf('const AI_PRESETS = {');
	if (start < 0) throw new Error('preferences.js 中找不到 AI_PRESETS');
	const open = text.indexOf('{', start);
	let depth = 0, end = -1;
	for (let i = open; i < text.length; i++) {
		if (text[i] === '{') depth++;
		else if (text[i] === '}') { depth--; if (!depth) { end = i + 1; break; } }
	}
	if (end < 0) throw new Error('AI_PRESETS 对象未闭合');
	return vm.runInNewContext('(' + text.slice(open, end) + ')', {});
}

const api = loadBootstrap();
const prefsPresets = loadPreferencesPresets();

/* ---------- 1. 两份预设必须一致 ---------- */
const keys = Object.keys(api.AI_PRESETS);
check('服务商清单一致', Object.keys(prefsPresets), keys);
for (const k of keys) {
	check(`${k} 的 Base URL 两处一致`, prefsPresets[k] && prefsPresets[k].base, api.AI_PRESETS[k].base);
	check(`${k} 的默认模型两处一致`, prefsPresets[k] && prefsPresets[k].model, api.AI_PRESETS[k].model);
}

/* ---------- 2. 2026-12 官方默认值 ---------- */
const EXPECTED = {
	openai:      ['https://api.openai.com/v1', 'gpt-6-luna'],
	deepseek:    ['https://api.deepseek.com', 'deepseek-flash'],
	moonshot:    ['https://api.moonshot.cn/v1', 'kimi-k3.1-pro'],
	zhipu:       ['https://open.bigmodel.cn/api/paas/v4', 'glm-5.3-flash'],
	dashscope:   ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen3.8-flash'],
	ark:         ['https://ark.cn-beijing.volces.com/api/v3', 'doubao-seed-2-1-lite-260915'],
	qianfan:     ['https://qianfan.baidubce.com/v2', 'ernie-5.1'],
	hunyuan:     ['https://tokenhub.tencentmaas.com/v1', 'hy4-flash'],
	spark:       ['https://spark-api-open.xf-yun.com/x2', 'spark-x'],
	groq:        ['https://api.groq.com/openai/v1', 'openai/gpt-oss-120b'],
	xai:         ['https://api.x.ai/v1', 'grok-4.7'],
	mistral:     ['https://api.mistral.ai/v1', 'mistral-small-latest'],
	gemini:      ['https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-flash-latest'],
	openrouter:  ['https://openrouter.ai/api/v1', ''],
	siliconflow: ['https://api.siliconflow.cn/v1', 'deepseek-ai/DeepSeek-V4-Flash'],
	ollama:      ['http://localhost:11434/v1', 'llama3'],
	custom:      ['https://api.openai.com/v1', ''],
};
check('服务商预设与官方文档核对表一致',
	keys.map((k) => [k, api.AI_PRESETS[k].base, api.AI_PRESETS[k].model]),
	Object.keys(EXPECTED).map((k) => [k, EXPECTED[k][0], EXPECTED[k][1]]));

/* 端点补全：base + /chat/completions；完整端点原样保留 */
for (const k of keys) {
	const p = api.AI_PRESETS[k];
	const ep = api.resolveAiEndpoint(p.base);
	check(`${k} 补全端点`, ep.url, p.base.replace(/\/+$/, '') + '/chat/completions');
	check(`${k} 走 chat 协议`, ep.mode, 'chat');
}
check('DeepSeek 官方 base 不再带 /v1',
	/^https:\/\/api\.deepseek\.com\/chat\/completions$/.test(api.resolveAiEndpoint(api.AI_PRESETS.deepseek.base).url), true);
check('OpenAI 走标准 /v1/chat/completions',
	/^https:\/\/api\.openai\.com\/v1\/chat\/completions$/.test(api.resolveAiEndpoint(api.AI_PRESETS.openai.base).url), true);
check('星火 X2 走 /x2 路径',
	/\/x2\/chat\/completions$/.test(api.resolveAiEndpoint(api.AI_PRESETS.spark.base).url), true);
check('混元走 TokenHub',
	/^https:\/\/tokenhub\.tencentmaas\.com\/v1\/chat\/completions$/.test(api.resolveAiEndpoint(api.AI_PRESETS.hunyuan.base).url), true);

/* ---------- 2b. 官方 API 文档入口 ---------- */
for (const k of keys) {
	check(`${k} 的文档地址两处一致`, prefsPresets[k] && prefsPresets[k].doc, api.AI_PRESETS[k].doc);
	if (k === 'custom') {
		check('自定义服务商不提供文档入口', api.AI_PRESETS[k].doc, '');
	} else {
		checkTrue(`${k} 的文档地址是 https`, /^https:\/\/[^\s]+$/.test(api.AI_PRESETS[k].doc || ''),
			'实际：' + api.AI_PRESETS[k].doc);
	}
}

/* ---------- 3. 旧默认值迁移 ---------- */
const migrated = (provider, base, model) => {
	const ai = { provider, base, model };
	const changed = api.migrateAiPreset(ai);
	return { changed, base: ai.base, model: ai.model };
};
check('DeepSeek 旧 base+model 一起迁移',
	migrated('deepseek', 'https://api.deepseek.com/v1', 'deepseek-chat'),
	{ changed: true, base: 'https://api.deepseek.com', model: 'deepseek-flash' });
check('DeepSeek 完整端点保持不变（仅模型迁移）',
	migrated('deepseek', 'https://api.deepseek.com/chat/completions', 'deepseek-chat'),
	{ changed: true, base: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash' });
check('用户自定义模型不迁移',
	migrated('deepseek', 'https://api.deepseek.com/v1', 'my-finetune'),
	{ changed: true, base: 'https://api.deepseek.com', model: 'my-finetune' });
check('Groq 旧模型迁移', migrated('groq', 'https://api.groq.com/openai/v1', 'llama-3.3-70b-versatile'),
	{ changed: true, base: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' });
check('OpenAI 旧默认模型迁移', migrated('openai', 'https://api.openai.com/v1', 'gpt-4o-mini'),
	{ changed: true, base: 'https://api.openai.com/v1', model: 'gpt-6-luna' });
check('通义旧默认模型迁移', migrated('dashscope', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'),
	{ changed: true, base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.8-flash' });
check('星火旧地址 + 新默认模型 → 迁移地址', migrated('spark', 'https://spark-api-open.xf-yun.com/v1', 'spark-x'),
	{ changed: true, base: 'https://spark-api-open.xf-yun.com/x2', model: 'spark-x' });
check('星火旧地址 + 用户自定义模型 → 地址不动', migrated('spark', 'https://spark-api-open.xf-yun.com/v1', 'generalv3.5'),
	{ changed: false, base: 'https://spark-api-open.xf-yun.com/v1', model: 'generalv3.5' });
check('混元旧地址 + 新默认模型 → 迁移到 TokenHub', migrated('hunyuan', 'https://api.hunyuan.cloud.tencent.com/v1', 'hy4-flash'),
	{ changed: true, base: 'https://tokenhub.tencentmaas.com/v1', model: 'hy4-flash' });
check('混元旧地址 + 旧模型 → 地址不动', migrated('hunyuan', 'https://api.hunyuan.cloud.tencent.com/v1', 'hunyuan-turbos-latest'),
	{ changed: false, base: 'https://api.hunyuan.cloud.tencent.com/v1', model: 'hunyuan-turbos-latest' });
check('旧值全不匹配时不动', migrated('zhipu', 'https://proxy.example.com/v1', 'glm-4-plus'),
	{ changed: false, base: 'https://proxy.example.com/v1', model: 'glm-4-plus' });

/* ---------- 4. 插件名称、设置页标题不重复 ---------- */
const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
check('插件显示名称使用本地化占位符', manifest.name, '__MSG_pluginName__');
check('插件默认语言为英文', manifest.default_locale, 'en');
checkTrue('插件描述使用本地化占位符', manifest.description === '__MSG_pluginDescription__');
const enMessages = JSON.parse(fs.readFileSync(path.join(SRC, '_locales', 'en', 'messages.json'), 'utf8'));
const zhMessages = JSON.parse(fs.readFileSync(path.join(SRC, '_locales', 'zh_CN', 'messages.json'), 'utf8'));
const zhTwMessages = JSON.parse(fs.readFileSync(path.join(SRC, '_locales', 'zh_TW', 'messages.json'), 'utf8'));
check('英文语言包插件名为 TransRead Notebook', enMessages.pluginName.message, 'TransRead Notebook');
check('中文语言包插件名为 译读笔记', zhMessages.pluginName.message, '译读笔记');
check('繁体中文语言包插件名为 译读笔记', zhTwMessages.pluginName.message, '译读笔记');
checkTrue('插件描述按语言覆盖划词翻译、词句摘录与文献解析',
	/translation/i.test(enMessages.pluginDescription.message) && /excerpt/i.test(enMessages.pluginDescription.message) && /analysis/i.test(enMessages.pluginDescription.message)
	&& /划词翻译/.test(zhMessages.pluginDescription.message) && /摘录/.test(zhMessages.pluginDescription.message) && /解析/.test(zhMessages.pluginDescription.message));
const zhFtL = fs.readFileSync(path.join(SRC, 'locale', 'zh-CN', 'zotero-better-translate.ftl'), 'utf8');
const enFtL = fs.readFileSync(path.join(SRC, 'locale', 'en-US', 'zotero-better-translate.ftl'), 'utf8');
checkTrue('语言包分区标题使用对应语言名称',
	/\.label = 译读笔记/.test(zhFtL) && /\.tooltiptext = 译读笔记/.test(zhFtL)
	&& /\.label = TransRead Notebook/.test(enFtL) && /\.tooltiptext = TransRead Notebook/.test(enFtL));
const xhtml = fs.readFileSync(path.join(SRC, 'preferences.xhtml'), 'utf8');
const bootstrapText = fs.readFileSync(path.join(SRC, 'bootstrap.js'), 'utf8');
const prefsText = fs.readFileSync(path.join(SRC, 'preferences.js'), 'utf8');
checkTrue('设置面板标题按系统语言选择中文或英文',
	/function pluginDisplayName\(\)/.test(bootstrapText)
	&& /return \/\^zh\(\?:\[-_\]\|\$\)\/i\.test\(locale\) \? '译读笔记' : 'TransRead Notebook';/.test(bootstrapText)
	&& /label: pluginDisplayName\(\)/.test(bootstrapText)
	&& /lines\.push\(pluginDisplayName\(\) \+ ' 诊断信息'\)/.test(bootstrapText));
checkTrue('设置面板与侧栏当前文案使用新名称，同时保留旧入口文本兼容',
	/译读笔记位置<\/html:label>/.test(xhtml) && !/翻译单词本位置/.test(xhtml)
	&& /译读笔记/.test(prefsText) && !/翻译单词本/.test(prefsText)
	&& /译读笔记/.test(bootstrapText) && /已折叠「译读笔记」/.test(bootstrapText)
	&& /t\.indexOf\('译读笔记'\)/.test(bootstrapText) && /t\.indexOf\('翻译单词本'\)/.test(bootstrapText));
checkTrue('侧栏、弹窗与设置页的阅读页签改名为「提炼」',
	/data-e="tab-read"[^>]*>提炼<\/button>/.test(bootstrapText)
	&& /data-e="tab-compare"[^>]*>对照<\/button>[\s\S]{0,300}data-e="tab-read"[^>]*>提炼<\/button>[\s\S]{0,300}data-e="tab-fav"[^>]*>收藏<\/button>/.test(bootstrapText)
	&& /\[\['trans', '翻译'\], \['read', '提炼'\], \['fav', '收藏'\]\]/.test(bootstrapText)
	&& /<html:span class="zbt-card-t">提炼<\/html:span>/.test(xhtml)
	&& /data-page="trans"[\s\S]{0,500}data-page="read"[\s\S]{0,500}data-page="fav"/.test(xhtml)
	&& /id="zbt-popup-pages"[\s\S]{0,500}data-page="read"[\s\S]{0,500}data-page="fav"/.test(xhtml)
	&& /提炼字段/.test(xhtml) && !/>阅读字段</.test(xhtml)
	&& /「提炼」/.test(prefsText) && !/「阅读」/.test(prefsText)
	&& /提炼」或「收藏」/.test(prefsText) && /「翻译」和「对照」页签始终显示/.test(prefsText));
checkTrue('设置页不再自带插件名的 h1', !/<h1[^>]*>\s*(?:Translation-Notebook|译读笔记[^<]*)\s*<\/h1>/.test(xhtml));
checkTrue('设置页根节点带 main-section（Zotero 会把标题 h1 注入这里）',
	/class="zbt-page main-section"/.test(xhtml));
const css = fs.readFileSync(path.join(SRC, 'preferences.css'), 'utf8');
checkTrue('CSS 仍为注入的 h1 提供样式', /\.zbt-page > h1/.test(css));
checkTrue('设置页有「API 文档」按钮', /id="zbt-ai-doc"/.test(xhtml));
const prefsJS = fs.readFileSync(path.join(SRC, 'preferences.js'), 'utf8');
checkTrue('文档按钮通过 Zotero.launchURL 打开外部浏览器', /launchURL\(url\)/.test(prefsJS) && /Zotero/.test(prefsJS));
checkTrue('文档按钮随服务商切换更新', /updateAiDocButton\(\)/.test(prefsJS) && /zbt-ai-doc/.test(prefsJS));

/* ---------- 5. 文档/清单一致性 ---------- */
const readme = fs.readFileSync(path.join(SRC, 'README.md'), 'utf8');
checkTrue('README 已记录当前 DeepSeek 默认模型', /deepseek-flash/.test(readme));

console.log(`\n预设与设置页测试：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
