'use strict';

/* 自检：脚本被加载即标记（prefs + debug，不依赖 IOUtils） */
try { Services.prefs.setCharPref('extensions.zotero.bettertranslate.evaluated', String(Date.now())); } catch (e) {}
try { Zotero.debug('[TransRead-Notebook] EVALUATED'); } catch (e) {}

/* ============================================================
 *  译读笔记（TransRead Notebook，原 Translation-Notebook / zotero-better-translate）  (Zotero 7 ~ 11)
 *  单词→词典，短语/句→AI；结果浮层显示；
 *  收藏原文存本地 CSV，并注册到右侧信息栏「译读笔记」区块。
 * ============================================================ */

const PLUGIN_ID = 'zotero-better-translate@zrb.local';
let ZBT_VERSION = '1.6.90';
const LOG_PREF = 'extensions.zotero.bettertranslate.log';
const LOG_MAX = 60;

/* 适配层：adapter.js 由 startup 载入；缺失时各处按降级路径走 */
function adapter() {
	try { return (typeof ZBTAdapter !== 'undefined' && ZBTAdapter) ? ZBTAdapter : null; } catch (e) { return null; }
}

/* 错误环形日志：只留最近 60 条，写进偏好，供「复制诊断信息」导出 */
function logEvent(tag, msg) {
	try {
		const raw = Services.prefs.getStringPref(LOG_PREF, '');
		const arr = JSON.parse(raw || '[]');
		arr.push({ t: Date.now(), tag: String(tag || ''), msg: String(msg == null ? '' : msg).slice(0, 400) });
		while (arr.length > LOG_MAX) arr.shift();
		Services.prefs.setCharPref(LOG_PREF, JSON.stringify(arr));
	} catch (e) {}
}
function logErr(tag, e) {
	let detail = '';
	try {
		detail = (e && (e.message || e)) || '';
		const st = e && e.stack ? String(e.stack).split('\n').slice(1, 3).join(' | ') : '';
		if (st) detail += ' @ ' + st;
	} catch (err) { detail = 'unknown'; }
	try { Zotero.debug('[TransRead-Notebook] ' + tag + ': ' + detail); } catch (err) {}
	logEvent(tag, detail);
	return detail;
}
function readLog() {
	try { return JSON.parse(Services.prefs.getCharPref(LOG_PREF) || '[]'); } catch (e) { return []; }
}
function readRawDiagPref(key) {
	try { return Services.prefs.getCharPref('extensions.zotero.bettertranslate.' + key); } catch (e) { return ''; }
}
function buildDiagnostics() {
	const lines = [];
	const fmt = (ts) => { try { return new Date(ts).toLocaleString(); } catch (e) { return String(ts); } };
	lines.push(pluginDisplayName() + ' 诊断信息');
	lines.push('插件版本: ' + ZBT_VERSION);
	try { lines.push('Zotero: ' + Zotero.version + ' (' + (Services.appinfo && Services.appinfo.OS) + ')'); } catch (e) {}
	try { lines.push('运行环境: Zotero ' + Zotero.appName); } catch (e) {}
	try { lines.push('平台: ' + Services.appinfo.OS + ' / ' + Services.appinfo.version); } catch (e) {}
	for (const k of ['pane-error', 'copy-error']) {
		const v = readRawDiagPref(k);
		if (v) lines.push('状态 ' + k + ': ' + v);
	}
	let cfg = null;
	try { cfg = loadSettings(); } catch (e) {}
	if (cfg && cfg.ai) {
		lines.push('服务商: ' + (cfg.ai.provider || '') + ' | 模型: ' + (cfg.ai.model || '') + ' | 端点: ' + (cfg.ai.base || ''));
		lines.push('Key: ' + (cfg.ai.key ? '(已填写, ' + String(cfg.ai.key).length + ' 字符)' : '(空)'));
		lines.push('语言: ' + (cfg.ai.source || 'auto') + ' → ' + (cfg.ai.target || ''));
	}
	try {
		const noteId = Services.prefs.getCharPref(FAVS_PREF);
		lines.push('收藏 CSV: ' + favFilePath());
		if (noteId) lines.push('收藏笔记 id: ' + noteId);
	} catch (e) {}
	const log = readLog();
	lines.push('最近错误: ' + (log.length ? '' : '无'));
	for (const it of log.slice(-20)) lines.push('  [' + fmt(it.t) + '] ' + it.tag + ': ' + it.msg);
	return lines.join('\n');
}

let ROOT_URI = '';
const PREF_SETTINGS = 'extensions.zotero.bettertranslate.settings';
const PREF_FILE_NAME = 'zotero-better-translate.json';
const CONFIG_SCHEMA_VERSION = 2;
const CONFIG_BACKUP_FILE_NAME = 'zotero-better-translate.backup.json';
const FAV_HEADER = '文献,原文,时间,译文,评级';
const FAV_PANE_ID = 'zbt-favorites';
const FAV_HEADER_L10N = 'zbt-item-pane-header';
const FAV_SIDENAV_L10N = 'zbt-item-pane-sidenav';
/* Zotero 会把注册 ID 加插件前缀（插件ID-paneID），运行时以 registerSection 返回值为准 */
let FAV_DOM_PANE_ID = FAV_PANE_ID;
function favDomId() { return FAV_DOM_PANE_ID || FAV_PANE_ID; }

/* ---------------- AI 服务商（OpenAI 兼容） ----------------
 * 2026-12 按各家官方文档重新核对：base 只填到 /chat/completions 之前，
 * 请求时由 resolveAiEndpoint() 统一补全；model 取各家当前主力/低成本型号。
 * 官方已停用的旧默认值见下方 AI_PRESET_LEGACY，读取旧配置时自动迁移。
 */
const AI_PRESETS = {
	openai:      { label: 'OpenAI',               base: 'https://api.openai.com/v1',                        model: 'gpt-6-luna', doc: 'https://platform.openai.com/docs/quickstart' },
	deepseek:    { label: 'DeepSeek',             base: 'https://api.deepseek.com',                         model: 'deepseek-flash', doc: 'https://api-docs.deepseek.com/zh-cn/' },
	moonshot:    { label: 'Kimi / Moonshot',      base: 'https://api.moonshot.cn/v1',                       model: 'kimi-k3.1-pro', doc: 'https://platform.kimi.com/docs/get-api-key' },
	zhipu:       { label: '智谱 GLM',             base: 'https://open.bigmodel.cn/api/paas/v4',             model: 'glm-5.3-flash', doc: 'https://docs.bigmodel.cn/cn/guide/start/quick-start' },
	dashscope:   { label: '通义千问 Qwen',        base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.8-flash', doc: 'https://www.alibabacloud.com/help/zh/model-studio/get-api-key' },
	ark:         { label: '豆包 / 火山方舟',      base: 'https://ark.cn-beijing.volces.com/api/v3',          model: 'doubao-seed-2-1-lite-260915', doc: 'https://ark.volcengine.com/region:cn-beijing/docs/base-url-and-authentication' },
	qianfan:     { label: '百度文心(千帆)',       base: 'https://qianfan.baidubce.com/v2',                  model: 'ernie-5.1', doc: 'https://cloud.baidu.com/doc/qianfan/s/Hmh4suq26' },
	hunyuan:     { label: '腾讯混元 (TokenHub)', base: 'https://tokenhub.tencentmaas.com/v1',             model: 'hy4-flash', doc: 'https://cloud.tencent.com/document/product/1823/130078' },
	spark:       { label: '讯飞星火',             base: 'https://spark-api-open.xf-yun.com/x2',             model: 'spark-x', doc: 'https://www.xfyun.cn/doc/spark/X1http.html' },
	groq:        { label: 'Groq',                 base: 'https://api.groq.com/openai/v1',                   model: 'openai/gpt-oss-120b', doc: 'https://console.groq.com/docs/quickstart' },
	xai:         { label: 'xAI Grok',             base: 'https://api.x.ai/v1',                              model: 'grok-4.7', doc: 'https://docs.x.ai/docs/quickstart' },
	mistral:     { label: 'Mistral',              base: 'https://api.mistral.ai/v1',                        model: 'mistral-small-latest', doc: 'https://docs.mistral.ai/getting-started/quickstart/' },
	gemini:      { label: 'Google Gemini',        base: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-flash-latest', doc: 'https://ai.google.dev/gemini-api/docs/openai' },
	openrouter:  { label: 'OpenRouter',           base: 'https://openrouter.ai/api/v1',                     model: '', doc: 'https://openrouter.ai/docs/quickstart' },
	siliconflow: { label: '硅基流动 SiliconFlow', base: 'https://api.siliconflow.cn/v1',                    model: 'deepseek-ai/DeepSeek-V4-Flash', doc: 'https://docs.siliconflow.cn/cn/userguide/quickstart' },
	ollama:      { label: 'Ollama（本机）',       base: 'http://localhost:11434/v1',                        model: 'llama3', doc: 'https://docs.ollama.com/api/openai-compatibility' },
	custom:      { label: '自定义（OpenAI 兼容）', base: 'https://api.openai.com/v1',                       model: '', doc: '' }
};

/* 旧版内置默认值：仅当保存的配置仍与旧默认值逐字相同时迁移，用户改过的不动。
 * - DeepSeek：2026-07-24 起 deepseek-chat / deepseek-reasoner 停用，官方 base_url 也不再带 /v1
 * - Kimi K2 及更早模型 2026-12 底下线；智谱 / 千帆 / Groq / 硅基流动的旧默认型号均已停用
 */
const AI_PRESET_LEGACY = {
	openai:      { model: ['gpt-4o-mini'] },
	deepseek:    { base: ['https://api.deepseek.com/v1'], model: ['deepseek-chat', 'deepseek-reasoner'] },
	dashscope:   { model: ['qwen-plus', 'qwen3.5-plus'] },
	hunyuan:     { base: ['https://api.hunyuan.cloud.tencent.com/v1'] },
	spark:       { base: ['https://spark-api-open.xf-yun.com/v1'] },
	moonshot:    { model: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'] },
	zhipu:       { model: ['glm-4-flash'] },
	qianfan:     { model: ['ernie-4.0-8k'] },
	groq:        { model: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'] },
	siliconflow: { model: ['deepseek-ai/DeepSeek-V3'] }
};
/* 旧版星火/混元没有默认模型：用户填过自己的模型时保持旧地址，避免把旧模型带到新端点 */
const AI_PRESET_BASE_GUARD = {
	spark: (ai) => !ai.model || ai.model === AI_PRESETS.spark.model,
	hunyuan: (ai) => !ai.model || ai.model === AI_PRESETS.hunyuan.model
};
function migrateAiPreset(ai) {
	const legacy = AI_PRESET_LEGACY[ai.provider];
	const preset = AI_PRESETS[ai.provider];
	if (!legacy || !preset) return false;
	let changed = false;
	if (legacy.base && legacy.base.indexOf(ai.base) !== -1) {
		const guard = AI_PRESET_BASE_GUARD[ai.provider];
		if (!guard || guard(ai)) {
			ai.base = preset.base;
			changed = true;
		}
	}
	if (legacy.model && legacy.model.indexOf(ai.model) !== -1 && preset.model) {
		ai.model = preset.model;
		changed = true;
	}
	return changed;
}

/* ---------------- 词典 ---------------- */
const DICT_PRESETS = {
	youdao:   { label: '有道词典（免费）', url: 'https://dict.youdao.com/jsonapi?q={word}', path: '', lang: 'zh', key: false },
	freedict: { label: 'Free Dictionary API', url: 'https://api.dictionaryapi.dev/api/v2/entries/en/{word}', path: '', lang: 'en', key: false },
	wordnik:  { label: 'Wordnik（需Key）', url: 'https://api.wordnik.com/v4/word.json/{word}/definitions?limit=4&api_key={key}', path: '', lang: 'en', key: true },
	merriam:  { label: 'Merriam-Webster（需Key）', url: 'https://www.dictionaryapi.com/api/v3/references/collegiate/json/{word}?key={key}', path: '', lang: 'en', key: true },
	urban:    { label: 'Urban Dictionary', url: 'https://api.urbandictionary.com/v0/define?term={word}', path: 'list', lang: 'en', key: false },
	webster:  { label: 'Merriam-Webster Thesaurus（同义·需Key）', url: 'https://www.dictionaryapi.com/api/v3/references/thesaurus/json/{word}?key={key}', path: '', lang: 'en', key: true },
	ecdict:   { label: 'ECDICT 在线词典（需网关）', url: '', path: '', lang: 'zh', key: false },
	cambridge:{ label: '剑桥在线词典（需网关）', url: '', path: '', lang: 'zh', key: false },
	baiduHan: { label: '百度智能云汉语词典（需网关）', url: '', path: '', lang: 'zh', key: true },
	eudic:    { label: '欧路词典（需网关）', url: '', path: '', lang: 'zh', key: true },
	wiktionary: { label: '维基词典 Wiktionary（免费英文释义）', url: 'https://en.wiktionary.org/api/rest_v1/page/definition/{word}', path: '', lang: 'en', key: false },
	mymemory: { label: 'MyMemory 翻译（免费 GET）', url: 'https://api.mymemory.translated.net/get?q={word}&langpair=en|zh-CN', path: 'matches', lang: 'zh', key: false },
	deepl: { label: 'DeepL 翻译（官方·需 Key）', url: '', path: '', lang: 'zh', key: true },
	baiduFanyi: { label: '百度翻译开放平台（需 Key·网关/POST）', url: '', path: '', lang: 'zh', key: true },
	youdaoZhi: { label: '有道智云翻译（需 Key·网关/POST）', url: '', path: '', lang: 'zh', key: true },
	tencentFanyi: { label: '腾讯云翻译（需 Key·网关/POST）', url: '', path: '', lang: 'zh', key: true },
	google: { label: 'Google 翻译（需自建代理/网关）', url: '', path: '', lang: 'zh', key: false },
	microsoft: { label: '微软翻译 Azure（需 Key·网关/POST）', url: '', path: '', lang: 'zh', key: true },
	lingva: { label: 'Lingva 翻译（开源·需自建实例/网关）', url: '', path: '', lang: 'zh', key: false },
	oxford: { label: '牛津词典 Oxford（需 Key·网关/POST）', url: '', path: '', lang: 'en', key: true },
	custom:   { label: '自定义 HTTP JSON 词典', url: '', path: 'data.translations', lang: 'zh', key: false }
};

const AUTO_LANG = 'auto';

/* 旧版默认提示词（用于自动升级，用户自定义过的保持不变） */
const LEGACY_PROMPT = '请把下面的{source}内容翻译成{target}，保持术语准确、语言通顺。只输出译文，不要任何解释或额外内容。\n\n{text}';
const LEGACY_WORD_PROMPT = '请给出英文单词 {word} 的简明{target}释义（尽量标注词性），只输出结果。';

const OLD_DEFAULT_PROMPT = '你是一位专业、严谨的翻译引擎，擅长学术论文、技术文档、商业与日常文本的{source}与{target}互译。\n\n翻译要求：\n1. 忠实传译：不增译、不漏译、不擅自改写；术语采用该领域规范译法（人名、机构名首次出现可保留原文并附译名）。\n2. 文体相称：原文正式则用书面语，口语则保持自然口语；技术文档保持术语一致与句式清晰。\n3. 语言自然：{target}表达通顺地道，避免逐字硬译与“翻译腔”。\n4. 格式保留：保留原有分段、编号与换行；列表项各自成行。\n5. 只输出译文本身：不加前缀、注释或解释，不重复原文，不展示思考过程。\n\n待翻译内容：\n{text}';
// 1.0.5–1.0.10 的默认提示词：曾要求用 **加粗** 标出术语
const OLD_DEFAULT_PROMPT_BOLD = '你是一位专业、严谨的翻译引擎，擅长学术论文、技术文档、商业与日常文本的{source}与{target}互译。\n\n翻译要求：\n1. 忠实传译：不增译、不漏译、不擅自改写；术语采用该领域规范译法（人名、机构名首次出现可保留原文并附译名）。\n2. 文体相称：原文正式则用书面语，口语则保持自然口语；技术文档保持术语一致与句式清晰。\n3. 语言自然：{target}表达通顺地道，避免逐字硬译与“翻译腔”。\n4. 格式保留：保留原有分段、编号与换行；列表项各自成行。\n5. 只输出译文本身：不加前缀、注释或解释，不重复原文，不展示思考过程。\n6. 轻量排版：用 **加粗** 标出关键术语，按原文自然分段；除原文自带列表外不要使用标题、代码块或项目符号。\n\n待翻译内容：\n{text}';

// 1.0.11 起：译文不使用任何加粗/强调
const DEFAULT_PROMPT = '你是一位专业、严谨的翻译引擎，擅长学术论文、技术文档、商业与日常文本的{source}与{target}互译。\n\n翻译要求：\n1. 忠实传译：不增译、不漏译、不擅自改写；术语采用该领域规范译法（人名、机构名首次出现可保留原文并附译名）。\n2. 文体相称：原文正式则用书面语，口语则保持自然口语；技术文档保持术语一致与句式清晰。\n3. 语言自然：{target}表达通顺地道，避免逐字硬译与“翻译腔”。\n4. 格式保留：保留原有分段、编号与换行；列表项各自成行。\n5. 只输出译文本身：不加前缀、注释或解释，不重复原文，不展示思考过程。\n6. 排版克制：按原文自然分段；不使用加粗、斜体、标题、代码块或项目符号（原文自带的列表除外）。\n\n待翻译内容：\n{text}';
const OLD_DEFAULT_WORD_PROMPT = '你是资深的英语词汇教学专家，正在讲解英文单词 “{word}”。请全程使用{target}输出，按下面的结构分层讲解，让学习者既懂意思、也会使用：\n\n【释义】按常用度列出词性与核心含义（多条请用 1. 2. 3. 编号），每条简明准确。\n【理解】用一两句话讲清这个词的核心概念或语感（如多义词义项间的联系、与中文直觉的差异），帮助真正理解而非死记硬背。\n【用法】给出最常见的 2–4 条搭配或句型，每行一条：搭配 —— 简短地道的英文例句（例句后附{target}译文）。\n【辨析】若存在易混淆词、常见拼写或发音易错点，用一句话提示；没有则省略本段。\n\n要求：例句短小真实、贴近日常或学术语境；内容精炼、层次清晰，除以上小节外不要输出任何其它内容。';

// Markdown 版单词提示词：小节用 ### 标题、释义用有序列表、词性加粗、搭配用行内代码
const DEFAULT_WORD_PROMPT = '你是资深的英语词汇教学专家，正在讲解英文单词 “{word}”。请全程使用{target}输出，并严格按下面的 Markdown 结构组织答案，只输出这些内容，不要前言、结语或代码块包裹：\n\n### 释义\n按常用度列出词性与核心含义，每条一行：**词性.** 释义（多条请用 1. 2. 3. 编号）\n\n### 理解\n用一两句话讲清这个词的核心概念或语感（如多义词义项之间的联系、与中文直觉的差异），帮助真正理解而非死记硬背。\n\n### 用法\n给出最常见的 2–4 条搭配或句型，每行一条：`搭配` —— 简短地道的英文例句（例句后附{target}译文）\n\n### 辨析\n若存在易混淆词、常见拼写或发音易错点，用一句话提示；没有则整节省略。\n\n要求：例句短小真实、贴近日常或学术语境；内容精炼，层次清晰。';

/* 译文显示模式：translation=普通（只显示译文）/ bilingual=对照（原文在上、译文在下） */
function displayMode(v) { return v === 'bilingual' ? 'bilingual' : 'translation'; }
const DEFAULT_FONT_SIZE = 13.5;

/* 页面显示设置：
   sidePages  = 右侧「译读笔记」可显示的页签（至少保留一个）
   popupPages = 翻译弹窗里除「翻译」之外额外显示的页签 */
const SIDE_PAGE_ORDER = ['trans', 'read', 'fav'];
const POPUP_PAGE_ORDER = ['read', 'fav'];
function normalizedSidePages(value) {
	const arr = Array.isArray(value) ? value : SIDE_PAGE_ORDER;
	const out = SIDE_PAGE_ORDER.filter(k => arr.indexOf(k) >= 0);
	return out.length ? out : SIDE_PAGE_ORDER.slice();
}
function normalizedPopupPages(value) {
	const arr = Array.isArray(value) ? value : POPUP_PAGE_ORDER;
	return POPUP_PAGE_ORDER.filter(k => arr.indexOf(k) >= 0);
}

const DEFAULT_SETTINGS = {
	ai: {
		provider: 'deepseek', base: AI_PRESETS.deepseek.base, key: '', model: AI_PRESETS.deepseek.model,
		source: AUTO_LANG, target: '中文', keys: {}, prompt: DEFAULT_PROMPT, wordPrompt: DEFAULT_WORD_PROMPT,
		thinking: 'off'
	},
	dict: { provider: 'youdao', url: DICT_PRESETS.youdao.url, path: '', lang: 'zh', headers: '', keys: {} },
	ui: { mode: 'auto', display: 'translation', wordLink: true, fontSize: DEFAULT_FONT_SIZE, sidePages: SIDE_PAGE_ORDER.slice(), popupPages: POPUP_PAGE_ORDER.slice() },
	read: { extras: '' },
	fav: { dir: '' },
	pdf: { enginePython: '' }
};

const POPUP_CSS = `
/* ===== 弹窗基础样式 ===== */
	.tpz-ov, .tpz-ov * { box-sizing: border-box; }
.tpz-ov {
		--sub:#63636a; --line:rgba(0,0,0,.07); --line-strong:rgba(0,0,0,.11); --hover:rgba(120,120,120,.09);
		display:flex; flex-direction:column; gap:6px;
		background:#ffffff; color:#1b1a1f;
		border:1px solid var(--line); border-radius:var(--r-win, 12px);
		box-shadow:0 6px 20px rgba(0,0,0,.07), 0 1px 2px rgba(0,0,0,.04);
		padding:7px 10px 7px; width:100%;
		font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue","PingFang SC","Microsoft YaHei",sans-serif;
		font-size:calc(var(--tpz-fs, 13.5px) * 1); line-height:1.5;
}
.tpz-ov .tpz-head { display:flex; align-items:center; gap:6px; user-select:none;
		margin:-8px -11px 6px; padding:8px 11px 6px;
		background:linear-gradient(180deg, #ededef, #e6e6e9);
		border-radius:var(--r-win, 12px) var(--r-win, 12px) 0 0;
}
.tpz-ov .tpz-tab { display:inline-flex; align-items:center; justify-content:center; height:24px;
		border:none; border-radius:var(--r-ctl, 6px); background:transparent;
		color:#5a5a63; font-family:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 0.889); font-weight:500; line-height:1; padding:0 11px;
		cursor:pointer; user-select:none; white-space:nowrap;
}
.tpz-ov .tpz-tab { display:inline-flex; align-items:center; justify-content:center; height:20px;
		border:1px solid transparent; border-radius:var(--r-ctl, 6px); background:transparent;
		color:var(--sub); font-family:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 0.889); line-height:1; padding:0 11px;
		cursor:pointer; user-select:none; white-space:nowrap;
}
.tpz-ov .tpz-tab:hover { color:#2c2c33; background:rgba(0,0,0,.045);

}
.tpz-ov .tpz-tab.is-on { background:rgba(0,0,0,.075); color:#1b1a1f; font-weight:600;
		box-shadow:inset 0 0 0 .5px rgba(0,0,0,.06);
}
.tpz-ov .tpz-headtools { margin-left:auto; display:flex; gap:2px; align-items:center;
}
.tpz-ov .tpz-btn { border:1px solid transparent; border-radius:var(--r-ctl, 6px); background:transparent; color:inherit;
		font-size:calc(var(--tpz-fs, 13.5px) * 0.963); padding:2px 9px; cursor:pointer; font-family:inherit;
}
.tpz-ov .tpz-btn:hover { background:var(--hover);
}
.tpz-ov .tpz-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap;
		margin-top:6px;
}
.tpz-ov .tpz-action { display:inline-flex; align-items:center; gap:5px;
		border:1px solid var(--line); border-radius:var(--r-ctl, 6px); background:rgba(128,128,128,.02); color:inherit;
		font-size:calc(var(--tpz-fs, 13.5px) * 0.889); line-height:1.15; padding:4px 10px; cursor:pointer; font-family:inherit; user-select:none;
}
.tpz-ov .tpz-action:hover { background:var(--hover);
}
.tpz-ov .tpz-action svg { width:13px; height:13px; flex:none; display:block;
}
.tpz-ov .tpz-pair {
		display:flex; flex-direction:column; gap:4px; min-height:0; max-height:40vh; overflow:auto;
		background:rgba(128,128,128,.035); border:none; border-radius:var(--r-win-inner, 6px);
		scrollbar-width:thin; scrollbar-color:rgba(0,0,0,.16) transparent;
}
.tpz-ov .tpz-out { width:100%; background:transparent; border:none; border-radius:0;
		padding:5px 7px; font-size:calc(var(--tpz-fs, 13.5px) * 1); color:inherit; outline:none; white-space:pre-wrap; word-break:break-word;
		user-select:text; min-height:44px; max-height:none; overflow:visible; font-family:inherit;
}
/* 译文区/滚动容器都不要圆角矩形焦点框（滚动时会被误认为选区） */
.tpz-ov .tpz-out:focus, .tpz-ov .tpz-out:focus-visible,
.tpz-ov .tpz-pair:focus, .tpz-ov .tpz-pair:focus-visible { outline:none !important; }
.tpz-ov .tpz-pair > .tpz-out { max-height:none; overflow:visible; }
/* 逐句对照：每组「原」一行 +「译」一行，行首小字作 gutter */
.tpz-ov .tpz-lp { margin:0 0 8px; }
.tpz-ov .tpz-lp:last-child { margin-bottom:0; }
.tpz-ov .tpz-lp-src, .tpz-ov .tpz-lp-trans { position:relative; padding-left:21px; }
.tpz-ov .tpz-lp-src {
		color:#5f5f67; font-size:calc(var(--tpz-fs, 13.5px) * 0.926); line-height:1.62;
		white-space:pre-wrap; overflow-wrap:anywhere; word-break:break-word; user-select:text;
}
.tpz-ov .tpz-lp-trans {
		color:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 1); line-height:1.62;
		white-space:normal; overflow-wrap:anywhere; word-break:break-word; user-select:text;
}
.tpz-ov .tpz-lp-src::before, .tpz-ov .tpz-lp-trans::before {
		position:absolute; left:0; top:0; width:16px; text-align:center;
		color:rgba(0,0,0,.34); font-size:calc(var(--tpz-fs, 13.5px) * 0.741); line-height:1.62; letter-spacing:0;
}
.tpz-ov .tpz-lp-src::before { content:'原'; }
.tpz-ov .tpz-lp-trans::before { content:'译'; }
.tpz-ov .tpz-lp-src + .tpz-lp-trans { margin-top:1px; }
.tpz-ov .tpz-lp-trans > :first-child { margin-top:0; }
.tpz-ov .tpz-lp-trans > :last-child { margin-bottom:0; }
.tpz-ov .tpz-lp-trans p { margin:0 0 5px; }
.tpz-ov .tpz-lp-trans ul, .tpz-ov .tpz-lp-trans ol { margin:2px 0 4px; padding-left:18px; }
.tpz-ov .tpz-lp.is-word .tpz-lp-src {
		font-size:calc(var(--tpz-fs, 13.5px) * 1.16); font-weight:600; color:inherit; line-height:1.4;
}
.tpz-ov .tpz-lp.is-word .tpz-lp-src::before { content:'词'; }
.tpz-ov .tpz-lp.is-word .tpz-lp-trans::before { content:'释'; }
.tpz-ov .tpz-out.tpz-err .tpz-lp-src { color:#5f5f67; }
.tpz-ov .tpz-wordhint {
		margin-top:6px; font-size:calc(var(--tpz-fs, 13.5px) * 0.778); line-height:1.5; color:var(--sub);
}
.tpz-ov .tpz-wordhint[hidden] { display:none !important; }
.tpz-ov mark.tpz-hl {
		background:linear-gradient(180deg, transparent 10%, rgba(64,132,255,.24) 10%, rgba(64,132,255,.24) 92%, transparent 92%);
		color:inherit; border-radius:var(--r-ctl, 6px); padding:0 1px;
		box-shadow:inset 0 -1.5px 0 rgba(43,102,211,.55);
		box-decoration-break:clone; -webkit-box-decoration-break:clone;
}
.tpz-ov .tpz-out p { margin:0 0 5px;
}
.tpz-ov .tpz-out p:last-child { margin-bottom:0;
}
/* ===== 头部按钮的细线圆角框 ===== */
	.tpz-ov .tpz-ibtn { display:inline-flex; align-items:center; justify-content:center; min-width:22px; height:22px;
		padding:0 5px; border:1px solid var(--line); border-radius:var(--r-ctl, 6px); background:rgba(255,255,255,.55);
		color:var(--sub); cursor:pointer; font-family:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 0.852); line-height:1;
}
.tpz-ov .tpz-ibtn + .tpz-ibtn { margin-left:3px;
}
.tpz-ov .tpz-ibtn:hover { background:#fff; border-color:var(--line-strong); color:#2f2f36;
}
.tpz-ov .tpz-ibtn:disabled { opacity:.35; cursor:default; }
.tpz-ov .tpz-ibtn:disabled:hover { background:rgba(255,255,255,.55); border-color:var(--line); color:var(--sub); }
.tpz-ov .tpz-ibtn svg { width:13px; height:13px; display:block;
}
.tpz-ov .tpz-ibtn.tpz-close { font-size:calc(var(--tpz-fs, 13.5px) * 0.963);
}
.tpz-ov .tpz-ibtn { width:22px; min-width:22px; padding:0;
}
/* ===== 右下角字号控件 ===== */
	.tpz-ov .tpz-zoom { display:inline-flex; align-items:stretch; height:22px; margin-left:auto;
		border:1px solid var(--line); border-radius:var(--r-ctl, 6px); overflow:hidden; background:rgba(255,255,255,.55);
}
.tpz-ov .tpz-zbtn { display:inline-flex; align-items:center; border:none; background:transparent; color:var(--sub);
		font-family:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 0.852); line-height:1; padding:0 9px; cursor:pointer; letter-spacing:.3px;
}
.tpz-ov .tpz-zbtn + .tpz-zbtn { border-left:1px solid var(--line);
}
.tpz-ov .tpz-zbtn:hover { background:rgba(255,255,255,.9); color:#2f2f36;
}
/* ===== 阅读页：单项加入 / 手动编辑 / 底部按钮 ===== */
.tpz-ov .tpz-vbtn { width:19px; height:19px; display:inline-flex; align-items:center; justify-content:center; padding:0;
		border:1px solid var(--line); border-radius:var(--r-ctl, 6px); background:rgba(255,255,255,.75); color:var(--sub); cursor:pointer;
}
.tpz-ov .tpz-vbtn:hover { background:#fff; border-color:var(--line-strong); color:#2f2f36;
}
.tpz-ov .tpz-vbtn svg { width:11px; height:11px;
}
.tpz-ov .tpz-readbar { display:flex; align-items:center; gap:8px; margin-top:9px;
}
/* ===== 收藏页 ===== */
	.tpz-ov .tpz-fbar { display:flex; align-items:center; gap:4px; flex-wrap:wrap;
}
.tpz-ov .tpz-fchip { display:inline-flex; align-items:center; height:22px; font-size:calc(var(--tpz-fs, 13.5px) * 0.852); line-height:1; padding:0 9px;
		border-radius:var(--r-ctl, 6px); border:1px solid var(--line); color:var(--sub); background:rgba(255,255,255,.75);
		cursor:pointer; user-select:none; white-space:nowrap;
}
.tpz-ov .tpz-fchip:hover { color:#3a3a40;
}
.tpz-ov .tpz-fchip.is-on { border-color:var(--line-strong); background:var(--z-selected); color:var(--z-text); font-weight:600;
}
.tpz-ov .tpz-fchip small { font-weight:400; color:var(--sub);
}
.tpz-ov .tpz-fsearch { margin-left:auto; display:flex; align-items:center; gap:4px; height:22px;
		border:1px solid var(--line); border-radius:var(--r-ctl, 6px); background:rgba(128,128,128,.03); padding:0 6px;
}
.tpz-ov .tpz-fsearch input { border:none; background:transparent; outline:none; font-family:inherit;
		font-size:calc(var(--tpz-fs, 13.5px) * 0.852); color:inherit; width:88px; padding:2px 0;
}
.tpz-ov .tpz-fsearch svg { width:11px; height:11px; color:var(--sub);
}
.tpz-ov .tpz-flist { display:flex; flex-direction:column; border:1px solid var(--line); border-radius:var(--r-win-inner, 6px);
		background:#fff; max-height:238px; overflow:auto;
}
.tpz-ov .tpz-frow { display:grid; grid-template-columns:42px minmax(0,1fr) minmax(0,1fr) 69px; gap:0;
		align-items:stretch; padding:0; cursor:pointer; border-bottom:1px solid var(--ctl-line);
}
.tpz-ov .tpz-fcell { display:flex; flex-direction:column; gap:3px; min-width:0; max-width:100%; padding:7px 9px;
		border-right:1px solid var(--ctl-line); overflow:hidden;
}
.tpz-ov .tpz-fsrc { font-size:calc(var(--tpz-fs, 13.5px) * 0.926); color:#6a6a72; line-height:1.5; cursor:pointer;
		white-space:normal; overflow-wrap:anywhere; word-break:break-word; max-width:100%;
}
.tpz-ov .tpz-floc { margin-right:4px; font-size:calc(var(--tpz-fs, 13.5px) * 0.926); color:rgba(0,0,0,.38);
}
.tpz-ov .tpz-flocval { font-size:calc(var(--tpz-fs, 13.5px) * 0.926);
}
.tpz-ov.tpz-dark .tpz-floc { color:rgba(255,255,255,.38); }
.tpz-ov .tpz-fsrc:hover { color:#2f2f36; text-decoration:underline; text-underline-offset:2px;
}
.tpz-ov .tpz-frow { background:#fff;
}
.tpz-ov .tpz-frow.is-even { background:#f7f7f8;
}
.tpz-ov .tpz-frow:hover, .tpz-ov .tpz-frow.is-even:hover { background:#eef0f3;
}
.tpz-ov .tpz-fkind { justify-self:center; align-self:start; height:16px; margin:7px 0 0; font-size:calc(var(--tpz-fs, 13.5px) * 0.741); line-height:15px;
		padding:0 5px; border-radius:var(--r-ctl, 6px); border:1px solid var(--line-strong); color:var(--sub); white-space:nowrap;
}
.tpz-ov .tpz-frow > .tpz-fkind { border-right:none;
}
.tpz-ov .tpz-fkind.w { color:#4a4a52;
}
.tpz-ov .tpz-ftext { font-size:calc(var(--tpz-fs, 13.5px) * 0.926); line-height:1.45; white-space:normal; overflow-wrap:anywhere; word-break:break-word; max-width:100%;
}
.tpz-ov .tpz-ftime { font-size:calc(var(--tpz-fs, 13.5px) * 0.926); color:#6a6a72; line-height:1.5;
		white-space:normal; overflow-wrap:anywhere; word-break:break-word; max-width:100%;
}
.tpz-ov .tpz-ffoot { display:flex; align-items:center; justify-content:flex-start; gap:8px; font-size:calc(var(--tpz-fs, 13.5px) * 0.852); color:var(--sub);
}
/* ===== 收藏页：右侧星级评级 ===== */
	.tpz-ov .tpz-fstars { display:flex; align-items:flex-start; justify-content:flex-end; gap:0; padding:8px 7px 0 0;
		grid-column:4; grid-row:1; min-width:0; max-width:100%; overflow:hidden;
}
.tpz-ov .tpz-star { border:none; background:transparent; padding:0; font-size:calc(var(--tpz-fs, 13.5px) * 0.815); line-height:1;
		color:rgba(0,0,0,.16); cursor:pointer; font-family:inherit; transition:color .1s ease;
}
.tpz-ov .tpz-star:hover { color:rgba(0,0,0,.35);
}
.tpz-ov .tpz-star.is-on { color:#e6a817;
}
.tpz-ov .tpz-star.is-on:hover { color:#d99b0c;
}
.tpz-ov.tpz-dark .tpz-star { color:rgba(255,255,255,.2); }
.tpz-ov.tpz-dark .tpz-star.is-on { color:#f0b429; }
/* ===== 收藏页：译文行 / 对照视图 ===== */
	.tpz-ov .tpz-ftr { font-size:calc(var(--tpz-fs, 13.5px) * 0.852); color:#4a4a52; line-height:1.45; margin-top:0;
		white-space:normal; overflow-wrap:anywhere; word-break:break-word; max-width:100%;
}
.tpz-ov .tpz-fhead { display:grid; grid-template-columns:42px minmax(0,1fr) minmax(0,1fr) 69px; gap:0; position:sticky; top:0; z-index:2; background:#fff;
		padding:0; font-size:calc(var(--tpz-fs, 13.5px) * 0.778); color:var(--sub); letter-spacing:.2px;
		border-bottom:none;
}
.tpz-ov .tpz-fh { padding:6px 9px; border-right:none;
		white-space:nowrap; overflow:hidden; text-overflow:ellipsis; text-align:center;
}
.tpz-ov .tpz-ftr.is-empty { color:var(--sub); opacity:.75; text-decoration:underline dotted; text-underline-offset:2px; cursor:pointer;
}
/* ===== 阅读（变量与实验设计）页 ===== */
	.tpz-ov .tpz-card { display:flex; flex-direction:column; gap:2px; padding:6px 9px 7px;
		background:rgba(128,128,128,.035); border:1px solid var(--line); border-radius:var(--r-win-inner, 6px); max-height:52vh; overflow:auto;
}
.tpz-ov .tpz-csec { padding:4px 0 5px;
}
.tpz-ov .tpz-csec + .tpz-csec { margin-top:12px;
}
.tpz-ov .tpz-clabel { display:flex; align-items:center; gap:5px; font-size:calc(var(--tpz-fs, 13.5px) * 0.852); font-weight:600;
		color:var(--sub); letter-spacing:.3px; margin-bottom:4px;
}
.tpz-ov .tpz-clabel .tpz-dot { width:5px; height:5px; border-radius:50%; background:rgba(0,0,0,.24); flex:none;
}
.tpz-ov .tpz-clabel .tpz-dot.dv { background:rgba(0,0,0,.38);
}
.tpz-ov .tpz-clabel .tpz-dot.cf { background:rgba(0,0,0,.13);
}
.tpz-ov .tpz-clabel .tpz-dot.ex { background:rgba(0,0,0,.2);
}
.tpz-ov .tpz-vname { font-size:calc(var(--tpz-fs, 13.5px) * 0.963); font-weight:600;
}
.tpz-ov .tpz-badge { font-size:calc(var(--tpz-fs, 13.5px) * 0.778); line-height:1.3; padding:1px 6px; border-radius:var(--r-ctl, 6px);
		border:1px solid var(--line-strong); color:var(--sub); background:rgba(255,255,255,.75); white-space:nowrap;
}
.tpz-ov .tpz-badge.within { border-style:dashed;
}
.tpz-ov .tpz-vdef { font-size:calc(var(--tpz-fs, 13.5px) * 0.852); color:var(--sub); line-height:1.55; margin:2px 0 4px;
}
.tpz-ov .tpz-vdef b { font-weight:600; color:#45454d;
}
.tpz-ov .tpz-empty { font-size:calc(var(--tpz-fs, 13.5px) * 0.926); color:var(--sub);
}
.tpz-ov .tpz-tagbtn { display:inline-flex; align-items:center; gap:5px; height:22px; border:1px solid var(--line);
		border-radius:var(--r-ctl, 6px); background:rgba(255,255,255,.9); color:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 0.889); line-height:1;
		padding:0 10px; cursor:pointer; font-family:inherit;
}
.tpz-ov .tpz-tagbtn:hover { background:var(--hover);
}
.tpz-ov .tpz-tagbtn:disabled { opacity:.38; cursor:default; background:transparent; border-color:var(--ctl-line, var(--line)); color:var(--sub);
}
.tpz-ov .tpz-tagbtn:disabled:hover { background:transparent;
}
.tpz-ov .tpz-tagbtn svg { width:12px; height:12px;
}
/* ===== 设计规范微调：8px 栅格、统一控件高度、统一左边界 ===== */
	.tpz-ov { padding:10px 12px 9px;
}
.tpz-ov .tpz-head { margin:0 0 10px; padding-bottom:2px;
}
.tpz-ov .tpz-tabs { padding:1px; gap:1px;
}
.tpz-ov .tpz-tab { height:20px; padding:0 11px;
}
.tpz-ov .tpz-out { padding:8px 10px;
}
.tpz-ov .tpz-actions { margin-top:8px; gap:6px;
}
.tpz-ov .tpz-action { height:22px; padding:0 9px;
}
.tpz-ov .tpz-fbar { margin:0 0 7px; gap:6px;
}
.tpz-ov .tpz-fchip { height:22px; padding:0 9px;
}
.tpz-ov .tpz-fsearch { height:22px;
}
.tpz-ov .tpz-flist { margin:0;
}
.tpz-ov .tpz-frow { padding:0;
}
.tpz-ov .tpz-ffoot { margin-top:8px; gap:7px;
}
.tpz-ov .tpz-card { padding:10px 10px 11px;
}
.tpz-ov .tpz-csec + .tpz-csec { margin-top:10px;
}
.tpz-ov .tpz-clabel { margin-bottom:5px;
}
.tpz-ov .tpz-readbar { margin-top:8px;
}
.tpz-ov .tpz-tagbtn { height:22px; padding:0 10px;
}
.tpz-ov .tpz-linkbtn { display:inline-flex; align-items:center; height:22px; padding:0 9px;
		border:1px solid var(--line); border-radius:var(--r-ctl, 6px); background:rgba(255,255,255,.55);
		color:var(--sub); font-family:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 0.852); cursor:pointer;
}
.tpz-ov .tpz-linkbtn:hover { background:#fff; border-color:var(--line-strong); color:#2f2f36;
}
.tpz-ov .tpz-fcount { font-size:calc(var(--tpz-fs, 13.5px) * 0.852); color:var(--sub);
}
/* ===== 阅读页：实验设计 / 自变量 / 因变量 / 无关变量 各自成框 ===== */
.tpz-ov .tpz-card { padding:0; border:none; background:transparent;
}
.tpz-ov .tpz-csec { margin:0; padding:8px 11px 10px; border:1px solid var(--ctl-line, var(--line));
		border-radius:var(--r-win-inner, 6px); background:rgba(128,128,128,.03);
}
.tpz-ov .tpz-csec + .tpz-csec { margin-top:8px;
}
.tpz-ov .tpz-clabel { margin:0 0 6px; padding:0; font-size:calc(var(--tpz-fs, 13.5px) * 0.852); letter-spacing:.4px; color:var(--sub);
}
.tpz-ov .tpz-vname { font-size:calc(var(--tpz-fs, 13.5px) * 0.963); line-height:1.6;
}
.tpz-ov .tpz-vdef { margin:3px 0 0; line-height:1.85;
}
.tpz-ov .tpz-vdef { display:flex; gap:2px; align-items:flex-start;
}
.tpz-ov .tpz-vdef b { flex:none;
}
.tpz-ov .tpz-fv { flex:1; min-width:0; border-radius:var(--r-ctl, 6px);
}
.tpz-ov .tpz-fv:hover, .tpz-ov .tpz-vname:hover {
		background:rgba(120,120,120,.06);
}
.tpz-ov .tpz-fv:focus, .tpz-ov .tpz-vname:focus {
		outline:none; background:rgba(120,120,120,.09); box-shadow:inset 0 0 0 1px rgba(90,120,200,.22);
}

/* ===== 阅读页：标签列 + 值列，行斑马纹 ===== */
.tpz-ov .tpz-card { overflow:auto; min-height:0;
}
.tpz-ov .tpz-csec { flex:0 0 auto; padding:0; overflow:hidden;
}
.tpz-ov .tpz-clabel { position:relative; margin:0; padding:9px 11px 5px; white-space:nowrap; font-size:calc(var(--tpz-fs, 13.5px) * 0.85);
}
.tpz-ov .tpz-clabel .tpz-dot { position:absolute; left:5px; top:50%; margin-top:-2.5px;
}
.tpz-ov .tpz-rrow { display:flex; align-items:center; gap:15px; padding:5px 20px 5px 14px; min-height:28px;
		background:#fff;
}
.tpz-ov .tpz-rrow.is-alt { background:#f7f7f8;
}
.tpz-ov .tpz-rrow.is-added { background:#f3f8f2;
}
.tpz-ov .tpz-rlab { flex:none; width:var(--labw, 132px); display:flex; align-items:center; gap:4px; min-width:0;
		text-align:left; line-height:1.5;
}
.tpz-ov .tpz-rlab .tpz-vname, .tpz-ov .tpz-rlab .tpz-lvname { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0;
}
.tpz-ov .tpz-rlab .tpz-vname:focus, .tpz-ov .tpz-rlab .tpz-lvname:focus { overflow:visible; text-overflow:clip;
}
.tpz-ov .tpz-rrow.is-sub > .tpz-rlab { padding-left:2ch; box-sizing:border-box;
}
.tpz-ov .tpz-rval { flex:1; min-width:0; padding:3px 8px; border-radius:var(--r-ctl, 6px);
}
.tpz-ov .tpz-rrow .tpz-fv { display:block; flex:1 1 auto; min-width:40px;
		white-space:pre-wrap; overflow-wrap:anywhere; word-break:break-word;
}

.tpz-ov .tpz-vname { font-weight:600;
}
.tpz-ov .tpz-lvname { font-weight:400; color:#3a3a42;
}
.tpz-ov.tpz-dark .tpz-rrow { background:transparent; }
.tpz-ov.tpz-dark .tpz-rrow.is-alt { background:rgba(255,255,255,.045); }
.tpz-ov .tpz-flabel { flex:none; font-size:calc(var(--tpz-fs, 13.5px) * 0.93); font-weight:600; color:#45454d;
}
.tpz-ov .tpz-lvname { flex:none; font-weight:500; }.tpz-ov.tpz-dark .tpz-csec { background:rgba(255,255,255,.045); }

	/* ===== 生产环境：定位 / 状态 / 页签 / 提示 ===== */
	.tpz-ov { position:fixed; z-index:2147483000; opacity:0; pointer-events:none;
		box-shadow:0 18px 44px rgba(0,0,0,.16), 0 2px 6px rgba(0,0,0,.06);
		transition:opacity .12s ease; will-change:opacity; }
	.tpz-ov.tpz-show { opacity:1; pointer-events:auto; }
	.tpz-ov .tpz-pane[hidden] { display:none !important; }
	.tpz-ov .tpz-pane { display:flex; flex-direction:column; gap:8px; min-height:0; }
	.tpz-ov.tpz-max { width:100% !important; height:100% !important; left:0 !important; top:0 !important; border-radius:0; }
	.tpz-ov.tpz-max .tpz-out, .tpz-ov.tpz-max .tpz-pair, .tpz-ov.tpz-max .tpz-card, .tpz-ov.tpz-max .tpz-flist { max-height:none !important; }
	.tpz-ov .tpz-out { font-size:var(--tpz-fs, 13.5px); }
	.tpz-ov .tpz-ftext, .tpz-ov .tpz-vdef { font-size:calc(var(--tpz-fs, 13.5px) * 0.93); }
	.tpz-ov .tpz-toast { position:absolute; left:50%; bottom:44px; transform:translateX(-50%);
		background:rgba(28,28,32,.86); color:#fff; font-size:calc(var(--tpz-fs, 13.5px) * 0.852); line-height:1; padding:6px 11px;
		border-radius:var(--r-ctl, 6px); opacity:0; transition:opacity .18s ease; pointer-events:none; max-width:78%; text-align:center; }
	.tpz-ov .tpz-toast.is-on { opacity:1; }
	.tpz-ov .tpz-empty { font-size:calc(var(--tpz-fs, 13.5px) * 0.889); color:var(--sub); padding:10px 2px; }
	.tpz-ov.tpz-dark .tpz-head { background:linear-gradient(180deg, #2c2c33, #26262c); }
	.tpz-ov.tpz-dark .tpz-tab { color:#a6a6b0; }
	.tpz-ov.tpz-dark .tpz-tab:hover { color:#e3e3ea; background:rgba(255,255,255,.06); }
	.tpz-ov.tpz-dark .tpz-tab.is-on { background:rgba(255,255,255,.14); color:#fff; box-shadow:none; }
	.tpz-ov.tpz-dark { background:#202027; color:#e7e7ee; --sub:#a2a2ad; --line:rgba(255,255,255,.13);
		--line-strong:rgba(255,255,255,.22); --hover:rgba(255,255,255,.08); }
	.tpz-ov.tpz-dark .tpz-flist { background:#26262d; }
	.tpz-ov.tpz-dark .tpz-frow { background:#26262d; }
	.tpz-ov.tpz-dark .tpz-frow.is-even { background:#2b2b33; }
	.tpz-ov.tpz-dark .tpz-frow:hover { background:#33333c; }
	.tpz-ov.tpz-dark .tpz-fhead { background:#26262d; }
	.tpz-ov.tpz-dark .tpz-tab.is-on { background:#3a3a44; }
	.tpz-ov.tpz-dark .tpz-ibtn, .tpz-ov.tpz-dark .tpz-linkbtn, .tpz-ov.tpz-dark .tpz-zbtn,
	.tpz-ov.tpz-dark .tpz-vbtn, .tpz-ov.tpz-dark .tpz-tagbtn { background:rgba(255,255,255,.06); }
	.tpz-ov.tpz-dark .tpz-pair, .tpz-ov.tpz-dark .tpz-card { background:rgba(255,255,255,.035); }
	.tpz-ov.tpz-dark .tpz-pair { scrollbar-color:rgba(255,255,255,.18) transparent; }
	.tpz-ov.tpz-dark .tpz-lp-src { color:#b8b8c2; }
	.tpz-ov.tpz-dark .tpz-lp-src::before, .tpz-ov.tpz-dark .tpz-lp-trans::before { color:rgba(255,255,255,.42); }
	.tpz-ov.tpz-dark .tpz-lp.is-word .tpz-lp-src { color:#f0f0f4; }
	.tpz-ov.tpz-dark .tpz-out.tpz-err .tpz-lp-src { color:#b8b8c2; }
	.tpz-ov.tpz-dark mark.tpz-hl { background:rgba(124,156,245,.30); color:inherit; box-shadow:inset 0 -1.5px 0 rgba(124,156,245,.65); }


	.tpz-ov .tpz-phon { display:flex; flex-wrap:wrap; gap:5px; }
	.tpz-ov .tpz-phon .tpz-btn { height:22px; padding:0 8px; border:1px solid var(--line);
		border-radius:var(--r-ctl, 6px); background:#fff; color:var(--sub); font:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 0.852); cursor:pointer; }
	.tpz-ov .tpz-phon .tpz-btn:hover { background:var(--hover); color:#1b1a1f; }
	.tpz-ov .tpz-err { color:#b3261e; }
	.tpz-ov.tpz-dark .tpz-phon .tpz-btn { background:rgba(255,255,255,.06); color:#c9c9d2; }

	/* ===== 右侧信息栏「收藏列表」分区（沿用上一版） ===== */
.tpz-sec button { margin:0; }
.tpz-sec, .tpz-sec * { box-sizing:border-box;
}
.tpz-sec { width:100%; font-size:calc(var(--tpz-fs, 13.5px) * 0.963);
	--tpz-sec-sel-bg: rgba(255,255,255,.80); --tpz-sec-sel-bg-hover: rgba(255,255,255,.90);
	--tpz-sec-btn-bg: transparent; --tpz-sec-btn-bg-hover: rgba(128,128,128,.12);
	--tpz-sec-btn-border: 1px solid rgba(128,128,128,.22);
	--r-min: 6px; --r-win: 12px; --r-card: 8px; --r-ctl: 6px;
	--r-squircle: superellipse(1.6);
}
.tpz-sec-tools { display:grid; grid-template-columns:repeat(4,1fr); gap:6px; width:100%; margin:2px 0 6px;
}
.tpz-sec-tool { height:26px; box-sizing:border-box; display:flex; align-items:center; justify-content:center; gap:3px;
	border:var(--tpz-sec-btn-border); border-radius:var(--r-ctl, 6px); background:var(--tpz-sec-btn-bg); color:inherit;
	font-size:calc(var(--tpz-fs, 13.5px) * 0.889); cursor:pointer; overflow:hidden; white-space:nowrap;
}
.tpz-sec-tool:hover { background:var(--tpz-sec-btn-bg-hover);
}
.tpz-sec-searchrow { margin-bottom:6px;
}
.tpz-sec-input { width:100%; border:none; border-bottom:1px solid rgba(128,128,128,.45); background:transparent;
	color:inherit; padding:4px 2px; font-size:calc(var(--tpz-fs, 13.5px) * 0.926); outline:none;
}
.tpz-sec-list { overflow-y:auto; max-height:46vh;
}
.tpz-sec-item { padding:8px 2px; border-bottom:1px solid rgba(128,128,128,.16);
}
.tpz-sec-src { display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; cursor:pointer;
}
.tpz-sec-src.tpz-exp { display:block; -webkit-line-clamp:unset; white-space:pre-wrap; overflow:visible;
}
.tpz-sec-doc { font-weight:400; font-size:calc(var(--tpz-fs, 13.5px) * 0.852); opacity:.55; margin:3px 0;
}
.tpz-sec-time { font-size:calc(var(--tpz-fs, 13.5px) * 0.815); opacity:.6;
}
.tpz-sec-acts { display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-top:5px;
}
.tpz-sec .tpz-actbtn { display:inline-flex; align-items:center; justify-content:center; height:18px; padding:0 6px;
	border:none; border-radius:var(--r-ctl, 6px); background:transparent; color:inherit; font-family:inherit;
	font-size:calc(var(--tpz-fs, 13.5px) * 0.852); line-height:1; opacity:.55; cursor:pointer; transition:opacity .1s ease, background .1s ease;
}
.tpz-sec .tpz-actbtn:hover { opacity:1; background:rgba(128,128,128,.12);
}
.tpz-sec .tpz-actbtn[data-a="del"]:hover { opacity:1; color:#c0392b; background:rgba(192,57,43,.08);
}
.tpz-sec-note { font-size:calc(var(--tpz-fs, 13.5px) * 0.815); opacity:.75; margin-top:6px;
}

	/* ===== 右侧信息栏：筛选与排序（沿用上一版） ===== */
.tpz-sortmenu { display:flex; flex-direction:column; gap:2px; border:1px solid rgba(128,128,128,.18); border-radius:var(--r-card, 8px);
	padding:4px; margin-bottom:6px;
}
.tpz-sec .tpz-sortopt { border-radius:var(--r-ctl, 6px); }
.tpz-filters { display:flex; gap:8px; align-items:center; margin-top:8px; flex-wrap:wrap;
}
.tpz-filters .tpz-fbtn { border:var(--tpz-sec-btn-border); border-radius:var(--r-ctl, 6px); background:var(--tpz-sec-btn-bg);
	color:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 0.889); padding:3px 14px; cursor:pointer; font-family:inherit;
}
.tpz-filters .tpz-fbtn:hover { background:var(--tpz-sec-btn-bg-hover);
}
.tpz-filters .tpz-fbtn.on { background:var(--tpz-sec-btn-bg); border-color:rgba(128,128,128,.55); font-weight:600;
}
.tpz-filters .tpz-fbtn.on:hover { background:var(--tpz-sec-btn-bg-hover); border-color:rgba(128,128,128,.65);
}

	/* ===== 标题栏最终样式：色块通栏 + macOS 页签（左上角） ===== */
	.tpz-ov, .tpz-ov * { box-sizing:border-box; }
	.tpz-ov { padding:12px 12px 10px; }
	.tpz-ov .tpz-head {
		display:flex; align-items:center; gap:6px; user-select:none;
		margin:-13px -13px 10px; padding:9px 13px 8px;
		background:linear-gradient(180deg, #ececee, #e4e4e8);
		border-radius:var(--r-win, 12px) var(--r-win, 12px) 0 0;
	}
	.tpz-ov .tpz-tabs { display:flex; align-items:center; gap:2px; padding:0; height:26px; background:transparent; border-radius:0; }
	.tpz-ov .tpz-tab {
		display:inline-flex; align-items:center; justify-content:center; height:24px;
		border:none; border-radius:var(--r-ctl, 6px); background:transparent; color:#5a5a63;
		font-family:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 0.889); font-weight:500; line-height:1; padding:0 11px;
		cursor:pointer; user-select:none; white-space:nowrap;
	}
	.tpz-ov .tpz-tab:hover { color:#2c2c33; background:rgba(0,0,0,.045); }
	.tpz-ov .tpz-tab.is-on { background:rgba(0,0,0,.08); color:#1b1a1f; font-weight:600; box-shadow:inset 0 0 0 .5px rgba(0,0,0,.06); }
	.tpz-ov.tpz-dark .tpz-head { background:linear-gradient(180deg, #2d2d34, #26262c); }
	.tpz-ov.tpz-dark .tpz-tab { color:#a8a8b2; }
	.tpz-ov.tpz-dark .tpz-tab:hover { color:#e6e6ec; background:rgba(255,255,255,.06); }
	.tpz-ov.tpz-dark .tpz-tab.is-on { background:rgba(255,255,255,.15); color:#fff; box-shadow:none; }

	/* ===== 控件线框统一：浅一档、同色、6px 控件圆角 ===== */
	.tpz-ov {
		--ctl-line: rgba(0,0,0,.06);
		--ctl-line-2: rgba(0,0,0,.10);
		--ctl-r: var(--r-ctl, 6px);
	}
	.tpz-ov .tpz-action, .tpz-ov .tpz-ibtn, .tpz-ov .tpz-zoom, .tpz-ov .tpz-linkbtn, .tpz-ov .tpz-tagbtn, .tpz-ov .tpz-fsearch, .tpz-ov .tpz-fchip, .tpz-ov .tpz-vbtn {
		border:1px solid var(--ctl-line); border-radius:var(--ctl-r);
	}
	.tpz-ov .tpz-action:hover, .tpz-ov .tpz-ibtn:hover, .tpz-ov .tpz-linkbtn:hover,
	.tpz-ov .tpz-tagbtn:hover, .tpz-ov .tpz-vbtn:hover {
		border-color:var(--ctl-line-2);
	}
	.tpz-ov .tpz-fchip.is-on { border-color:var(--ctl-line-2); }
	.tpz-ov .tpz-zbtn + .tpz-zbtn { border-left:1px solid var(--ctl-line); }
	.tpz-ov.tpz-dark {
		--ctl-line: rgba(255,255,255,.10);
		--ctl-line-2: rgba(255,255,255,.18);
	}

	/* ===== 最大化：内容区拉伸、底部按钮贴近下边缘 ===== */
	.tpz-ov.tpz-max { padding:0 12px 5px; }
	.tpz-ov.tpz-max .tpz-head { margin:0 -13px 8px; border-radius:0; }
	.tpz-ov.tpz-max .tpz-pane { flex:1 1 auto; min-height:0; }
	.tpz-ov.tpz-max .tpz-out {
		flex:1 1 auto; min-height:0; max-height:none !important;
		padding:10px 12px; overflow:auto;
	}
	.tpz-ov.tpz-max .tpz-flist,
	.tpz-ov.tpz-max .tpz-card {
		flex:1 1 auto; min-height:0; max-height:none !important; overflow:auto;
	}
	.tpz-ov.tpz-max .tpz-actions { margin-top:6px; }
	.tpz-ov.tpz-max .tpz-ffoot { margin-top:6px; }
	.tpz-ov.tpz-max .tpz-readbar { margin-top:6px; }

	/* ===== 页签合并为一个整体（同字号控件的分段样式） ===== */
	.tpz-ov .tpz-tabs {
		display:inline-flex; align-items:stretch; gap:0; padding:0; height:24px;
		border:1px solid var(--ctl-line); border-radius:var(--ctl-r); overflow:hidden;
		background:rgba(255,255,255,.55);
	}
	.tpz-ov .tpz-tab {
		display:inline-flex; align-items:center; justify-content:center;
		height:22px; margin:0; border:none; border-radius:0; padding:0 13px;
		background:transparent; color:#5a5a63;
		font-family:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 0.889); font-weight:500; line-height:1;
		cursor:pointer; user-select:none; white-space:nowrap;
	}
	.tpz-ov .tpz-tab + .tpz-tab { border-left:1px solid var(--ctl-line); }
	.tpz-ov .tpz-tab:hover { background:rgba(0,0,0,.045); color:#2c2c33; }
	.tpz-ov .tpz-tab.is-on { background:rgba(0,0,0,.08); color:#1b1a1f; font-weight:600; box-shadow:none; }
	.tpz-ov.tpz-dark .tpz-tabs { background:rgba(255,255,255,.06); }
	.tpz-ov.tpz-dark .tpz-tab { color:#a8a8b2; }
	.tpz-ov.tpz-dark .tpz-tab:hover { color:#e6e6ec; background:rgba(255,255,255,.06); }
	.tpz-ov.tpz-dark .tpz-tab.is-on { background:rgba(255,255,255,.15); color:#fff; }
/* ===== 阅读页：统一字号与字重、加大框内边距 ===== */
.tpz-ov .tpz-clabel { padding:10px 20px 6px 14px; font-size:calc(var(--tpz-fs, 13.5px) * 0.93); font-weight:400; letter-spacing:0; color:#3a3a42;
}
.tpz-ov .tpz-rrow { padding:6px 20px 6px 14px;
}
.tpz-ov .tpz-rlab { font-size:calc(var(--tpz-fs, 13.5px) * 0.93); font-weight:400;
}
.tpz-ov .tpz-rval { padding:4px 10px;
}
.tpz-ov .tpz-rrow .tpz-fv { font-size:calc(var(--tpz-fs, 13.5px) * 0.93); font-weight:400;
}
.tpz-ov .tpz-vname, .tpz-ov .tpz-flabel, .tpz-ov .tpz-lvname { font-weight:400; font-size:calc(var(--tpz-fs, 13.5px) * 0.926); color:inherit;
}
.tpz-ov .tpz-badge { font-size:calc(var(--tpz-fs, 13.5px) * 0.926); font-weight:400; height:auto; padding:0 4px; line-height:1.6; border-radius:var(--r-ctl, 6px);
}
.tpz-ov .tpz-rrow.is-sub > .tpz-rlab { padding-left:2ch; box-sizing:border-box;
}
/* ===== 阅读页：定义/内容列强制左对齐 ===== */
.tpz-ov .tpz-rrow, .tpz-ov .tpz-rlab, .tpz-ov .tpz-rval { text-align:left; }
.tpz-ov .tpz-rval, .tpz-ov .tpz-rrow .tpz-fv, .tpz-ov .tpz-rlab .tpz-vname,
.tpz-ov .tpz-rlab .tpz-lvname, .tpz-ov .tpz-flabel { text-align:left; justify-content:flex-start; }
.tpz-ov .tpz-rval .tpz-fv { display:block; width:100%; margin:0; }

/* ===== 阅读页：名称超过 1/3 宽度时换行而不是省略 ===== */
.tpz-ov .tpz-rlab.is-wrap { align-items:flex-start; }
.tpz-ov .tpz-rlab.is-wrap .tpz-vname,
.tpz-ov .tpz-rlab.is-wrap .tpz-lvname { white-space:normal; overflow-wrap:anywhere; word-break:break-word;
		overflow:visible; text-overflow:clip;
}
.tpz-ov .tpz-rlab.is-wrap .tpz-vbtn { margin-top:1px; }

/* ===== 同心圆角系统（Concentric Radius）=====
   基准：6px 保底 / 6px 控件 / 8px 卡片 / 12px 窗口
   贴边嵌套：内圆角 = max(8px, 外圆角 - 内边距 - 描边)
   留白更大、视觉脱钩时：组件使用自身圆角（卡片/浮层 12px）
   Corner Smoothing 60% ≈ superellipse(1.6)（支持 corner-shape 的引擎生效） */
.tpz-ov {
	--r-min: 6px;
	--r-win: 12px;
	--r-card: 8px;
	--r-ctl: 6px;
	--r-win-pad: 8px;    /* 弹窗四边内边距（与边框保持等距） */
	--r-win-ring: 1px;   /* 弹窗外圈 box-shadow 描边 */
	--r-win-inner: max(var(--r-min), calc(var(--r-win) - var(--r-win-pad) - var(--r-win-ring)));
	--r-card-pad: 8px;   /* 侧栏页面内容内边距 */
	--r-card-ring: 1px;  /* 侧栏页面外描边 */
	--r-card-inner: max(var(--r-min), calc(var(--r-card) - var(--r-card-pad) - var(--r-card-ring)));
}
.tpz-ov { border-radius: var(--r-win); }
.tpz-ov .tpz-head { border-radius: var(--r-win) var(--r-win) 0 0; }
.tpz-ov .tpz-csec,
.tpz-ov .tpz-card,
.tpz-ov .tpz-flist,
.tpz-ov .tpz-pair,
.tpz-ov .tpz-fbar,
.tpz-ov .tpz-empty { border-radius: var(--r-win-inner); }
.tpz-ov .tpz-sortmenu,
.tpz-ov .tpz-fsortmenu { border-radius: var(--r-card); }
.tpz-ov .tpz-sec-tool { border-radius: var(--r-ctl); }
.tpz-ov .tpz-action,
.tpz-ov .tpz-btn,
.tpz-ov .tpz-ibtn,
.tpz-ov .tpz-zoom,
.tpz-ov .tpz-zbtn,
.tpz-ov .tpz-linkbtn,
.tpz-ov .tpz-tagbtn,
.tpz-ov .tpz-fsearch,
.tpz-ov .tpz-fchip,
.tpz-ov .tpz-fbtn,
.tpz-ov .tpz-vbtn,
.tpz-ov .tpz-tabs,
.tpz-ov .tpz-tab,
.tpz-ov .tpz-badge,
.tpz-ov .tpz-fkind,
.tpz-ov .tpz-rval,
.tpz-ov .tpz-actbtn,
.tpz-ov .tpz-fsortopt,
.tpz-ov .tpz-toast,
.tpz-ov .tpz-out code,
.tpz-ov .tpz-out pre { border-radius: var(--r-ctl); }
.tpz-ov mark.tpz-hl { border-radius: var(--r-ctl); }
.tpz-ov .tpz-phon .tpz-btn { border-radius: var(--r-ctl); }

/* Corner Smoothing 60%：近似为 superellipse(1.6)。
   Zotero 10 / Firefox 140 尚不解析 corner-shape，会安全降级为圆形 border-radius；
   支持该属性的引擎会自动获得 Apple 式连续曲率。 */
.tpz-ov, .tpz-ov *, .tpz-sec, .tpz-sec * { corner-shape: var(--r-squircle, superellipse(1.6)); }
.tpz-ov .tpz-dot, .tpz-ov .tpz-rdel, .tpz-ov .tpz-fselbox { corner-shape: round; }

/* 键盘可见焦点：只在键盘操作时出现，不干扰鼠标点击 */
.tpz-ov button:focus-visible,
.tpz-ov [contenteditable]:focus-visible { outline:2px solid rgba(90,120,200,.45); outline-offset:1px; }
.tpz-ov button:disabled { opacity:.4; cursor:default; }

/* 细滚动条，避免默认粗条把 8px 内边距吃掉 */
.tpz-ov .tpz-out::-webkit-scrollbar,
.tpz-ov .tpz-pair::-webkit-scrollbar,
.tpz-ov .tpz-card::-webkit-scrollbar,
.tpz-ov .tpz-flist::-webkit-scrollbar { width:8px; }
.tpz-ov .tpz-out::-webkit-scrollbar-thumb,
.tpz-ov .tpz-pair::-webkit-scrollbar-thumb,
.tpz-ov .tpz-card::-webkit-scrollbar-thumb,
.tpz-ov .tpz-flist::-webkit-scrollbar-thumb { background:rgba(0,0,0,.16); border-radius:var(--r-ctl, 6px); }
.tpz-dark .tpz-out::-webkit-scrollbar-thumb,
.tpz-dark .tpz-pair::-webkit-scrollbar-thumb,
.tpz-dark .tpz-card::-webkit-scrollbar-thumb,
.tpz-dark .tpz-flist::-webkit-scrollbar-thumb { background:rgba(255,255,255,.18); }

/* 次级文字统一到 #6a6a72，不再用低透明度黑，避免深色主题下发糊 */
.tpz-ov .tpz-floc,
.tpz-ov .tpz-ftime,
.tpz-ov .tpz-fsrc { color:#6a6a72; }

/* 分段控件：外框圆角，内部页签必须保持直角，否则选中块像浮动的圆角按钮 */
.tpz-ov .tpz-tabs .tpz-tab { border-radius:0; }
.tpz-ov .tpz-fv { border-radius:var(--r-ctl); }

/* 搜索框此前沿用了浏览器默认的 13.33px，比同排控件大一号 */
.tpz-ov .tpz-fsearch { font-size:calc(var(--tpz-fs, 13.5px) * 0.926); font-family:inherit; }
.tpz-ov .tpz-fsearch::placeholder { color:#8a8a92; }
.tpz-ov button, .tpz-ov input { font-family:inherit; }
/* 徽章原先与按钮同高（22px），作为标签偏重，压到 19px 左右 */
.tpz-ov .tpz-badge { height:auto; padding:0 5px; line-height:1.55; }

/* ===== 阅读页：字段行的删除 / 添加 ===== */
.tpz-ov .tpz-fpickwrap { margin:6px 0 2px 11px; }
.tpz-ov .tpz-fpick { display:flex; flex-wrap:wrap; gap:6px; margin:8px 0 2px; }

.tpz-ov .tpz-rdel { flex:none; width:16px; min-width:16px; height:16px; padding:0; margin-left:2px;
	display:inline-flex; align-items:center; justify-content:center; border:none; background:transparent;
	border-radius:50%; color:var(--sub); opacity:.30; font-size:calc(var(--tpz-fs, 13.5px) * 0.95); line-height:1; }
.tpz-ov .tpz-rrow:hover .tpz-rdel { opacity:.75; }
.tpz-ov .tpz-rdel:hover { opacity:1; color:#b23b34; background:rgba(178,59,52,.10); }
.tpz-ov .tpz-radd { display:inline-flex; align-items:center; margin:6px 0 2px 11px; padding:0 8px; height:22px;
	border:1px dashed var(--ctl-line-2); border-radius:var(--ctl-r); background:transparent;
	color:var(--sub); font-size:calc(var(--tpz-fs, 13.5px) * 0.89); }
.tpz-ov .tpz-radd { gap:5px; }
.tpz-ov .tpz-addico { width:12px; height:12px; flex:0 0 auto; display:block; }
.tpz-ov .tpz-radd:hover { background:rgba(128,128,128,.08); color:#2f2f36; }
.tpz-ov.tpz-dark .tpz-radd:hover { background:rgba(255,255,255,.10); color:#f2f2f4; }
.tpz-ov.tpz-dark .tpz-rdel:hover { color:#ff8f86; background:rgba(255,143,134,.14); }

/* ===== 字号控件：单个圆角框内 A− / A+，中间 1px 分隔线（1.0.46 样式） ===== */
.tpz-ov .tpz-zoom { display:inline-flex; align-items:stretch; height:22px; margin-left:auto;
	border:1px solid var(--ctl-line); border-radius:var(--ctl-r); overflow:hidden; background:rgba(255,255,255,.55); gap:0; }
.tpz-ov .tpz-zbtn { display:inline-flex; align-items:center; height:auto; border:none; border-radius:0; background:transparent;
	color:var(--sub); font-size:calc(var(--tpz-fs, 13.5px) * 0.852); line-height:1; padding:0 9px; letter-spacing:.3px; }
.tpz-ov .tpz-zbtn + .tpz-zbtn { border-left:1px solid var(--ctl-line); }
.tpz-ov .tpz-zbtn:hover { background:rgba(255,255,255,.9); color:#2f2f36; }
.tpz-ov .tpz-zbtn + .tpz-zbtn, .tpz-ov .tpz-zbtn + .tpz-zbtn:hover { border-left:1px solid var(--ctl-line); }
.tpz-ov.tpz-dark .tpz-zbtn + .tpz-zbtn, .tpz-ov.tpz-dark .tpz-zbtn + .tpz-zbtn:hover { border-left-color:rgba(255,255,255,.16); }
.tpz-ov.tpz-dark .tpz-zoom { background:rgba(255,255,255,.06); }
.tpz-ov.tpz-dark .tpz-zbtn:hover { background:rgba(255,255,255,.12); color:#f2f2f4; }

/* ===== 被试间 / 被试内徽章：统一虚线 ===== */
.tpz-ov .tpz-badge, .tpz-ov .tpz-badge.between, .tpz-ov .tpz-badge.within { border-style:dashed; }
.tpz-ov.tpz-dark .tpz-badge { border-style:dashed; }

	/* ===== 字号缩放：控件随字号长高，文字不被固定高度裁切 ===== */
	.tpz-ov { font-size:var(--tpz-fs, 13.5px); }
	.tpz-ov .tpz-action, .tpz-ov .tpz-tagbtn, .tpz-ov .tpz-linkbtn, .tpz-ov .tpz-actbtn, .tpz-ov .tpz-ibtn, .tpz-ov .tpz-zbtn, .tpz-ov .tpz-fchip, .tpz-ov .tpz-tab, .tpz-ov .tpz-fsearch, .tpz-ov .tpz-sec-tool {
		height:auto; min-height:calc(var(--tpz-fs, 13.5px) * 1.63); line-height:normal;
	}
	.tpz-ov .tpz-tabs { height:auto; min-height:calc(var(--tpz-fs, 13.5px) * 1.78); }
	.tpz-ov .tpz-fkind { height:auto; line-height:1.4; padding:0 1px; }
	.tpz-ov .tpz-star { line-height:1.2; padding:1px 0; }

	/* ===== 页签选中态：浅灰纸片 + 近白轨道，和标题栏明确分层 ===== */
	.tpz-ov .tpz-tabs { background:rgba(255,255,255,.62); }
	.tpz-ov .tpz-tab.is-on {
		background:#c9cbd1; color:#1b1a1f; font-weight:600;
		box-shadow:0 0 0 .5px rgba(0,0,0,.10) inset;
	}
	.tpz-ov .tpz-tab.is-on:hover { background:#c9cbd1; color:#1b1a1f; }
	.tpz-ov.tpz-dark .tpz-tabs { background:rgba(255,255,255,.06); }
	.tpz-ov.tpz-dark .tpz-tab.is-on {
		background:rgba(255,255,255,.22); color:#ffffff;
		box-shadow:0 0 0 .5px rgba(255,255,255,.14) inset;
	}
	.tpz-ov.tpz-dark .tpz-tab.is-on:hover { background:rgba(255,255,255,.22); color:#ffffff; }

	/* ===== 按钮文字：一律水平/垂直居中 ===== */
	.tpz-ov button, .tpz-sec-tool, .tpz-fbtn, .tpz-sortopt, .tpz-actbtn {
		display:inline-flex; align-items:center; justify-content:center; text-align:center;
		line-height:normal;
	}
	.tpz-ov .tpz-zbtn { letter-spacing:normal; }
	.tpz-ov .tpz-star { line-height:1; padding:0; }

/* 字号控件：两格等宽、文字光学居中 */
.tpz-ov .tpz-zbtn { width:30px; min-width:30px; padding:0 0 1px 0; justify-content:center; }
.tpz-ov .tpz-zoom { height:22px; align-items:center; }

/* ===== 1.3.4 译文显示区：音标/提示并入卡片，四边距与窗格 8px 节奏一致 ===== */
.tpz-ov .tpz-pair > .tpz-phon { flex:none; padding:1em 1em 0; }
.tpz-ov .tpz-pair > .tpz-phon:empty { display:none; }
.tpz-ov .tpz-pair > .tpz-wordhint { margin:0; padding:0 1em 1em; }

/* ===== 统一规范：8px 节奏、22px 控件、6px 控件圆角 ===== */
.tpz-ov { padding:var(--r-win-pad, 8px); gap:8px; }
.tpz-ov .tpz-head { margin:calc(var(--r-win-pad, 8px) * -1) calc(var(--r-win-pad, 8px) * -1) 0; padding:var(--r-win-pad, 8px); gap:8px; }
.tpz-ov .tpz-tabs { height:auto; min-height:max(24px, calc(var(--tpz-fs, 13.5px) * 1.78)); }
.tpz-ov .tpz-tab { height:auto; min-height:max(22px, calc(var(--tpz-fs, 13.5px) * 1.63)); padding:0 12px; }
.tpz-ov .tpz-action, .tpz-ov .tpz-linkbtn, .tpz-ov .tpz-tagbtn, .tpz-ov .tpz-fchip, .tpz-ov .tpz-fsearch, .tpz-ov .tpz-ibtn, .tpz-ov .tpz-zbtn, .tpz-ov .tpz-btn {
	box-sizing:border-box; height:auto; min-height:max(22px, calc(var(--tpz-fs, 13.5px) * 1.63));
	border-radius:var(--ctl-r);
}
.tpz-ov .tpz-ibtn { width:max(22px, calc(var(--tpz-fs, 13.5px) * 1.63)); min-width:0; padding:0; }
.tpz-ov .tpz-action, .tpz-ov .tpz-linkbtn, .tpz-ov .tpz-tagbtn, .tpz-ov .tpz-fchip { padding:0 10px; }
.tpz-ov .tpz-fsearch { padding:0 8px; }
.tpz-ov .tpz-zoom { height:auto; min-height:max(22px, calc(var(--tpz-fs, 13.5px) * 1.63)); align-items:stretch; }
.tpz-ov .tpz-pane { gap:8px; }
.tpz-ov .tpz-zoom .tpz-zbtn { min-height:0; }
.tpz-ov .tpz-fkind { height:auto; min-height:0; line-height:1.5; border-radius:var(--r-ctl, 6px); }
.tpz-ov .tpz-actions, .tpz-ov .tpz-ffoot, .tpz-ov .tpz-readbar { gap:8px; margin-top:0; }
.tpz-ov .tpz-fbar { gap:6px; margin:0; }
.tpz-ov .tpz-csec { padding:10px 12px; }
.tpz-ov .tpz-csec + .tpz-csec { margin-top:10px; }
.tpz-ov .tpz-clabel { margin:0; padding:2px 0 6px 14px; }
.tpz-ov .tpz-out { padding:8px 10px; }

/* ===== 收藏表格：星级列加宽、单元格留白加大 ===== */
.tpz-ov .tpz-frow, .tpz-ov .tpz-fhead { grid-template-columns:44px minmax(0,1fr) minmax(0,1fr) 92px; }
.tpz-ov .tpz-fcell { padding:9px 12px; gap:4px; }
.tpz-ov .tpz-fh { padding:8px 12px; }
.tpz-ov .tpz-fkind { padding:0 2px; }
.tpz-ov .tpz-fstars { justify-content:center; gap:3px; padding:9px 6px 0 6px; }
.tpz-ov .tpz-star { font-size:calc(var(--tpz-fs, 13.5px) * 0.86); line-height:1; padding:0; }

/* ===== 1.0.83 页签 / A−A+：统一分段控件样式，去掉选中内框与焦点框 ===== */
.tpz-ov .tpz-tabs,
.tpz-ov .tpz-zoom {
	display:inline-flex; align-items:stretch; gap:0; padding:0;
	border:1px solid var(--ctl-line); border-radius:var(--ctl-r);
	overflow:hidden; background:rgba(255,255,255,.55);
}
.tpz-ov .tpz-tabs { height:auto; min-height:max(24px, calc(var(--tpz-fs, 13.5px) * 1.78)); }
.tpz-ov .tpz-zoom { height:auto; min-height:max(22px, calc(var(--tpz-fs, 13.5px) * 1.63)); margin-left:auto; }
.tpz-ov .tpz-tab,
.tpz-ov .tpz-zbtn {
	display:inline-flex; align-items:center; justify-content:center;
	height:auto; margin:0; border:none; border-radius:0; background:transparent;
	color:#5a5a63; font-family:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 0.889);
	font-weight:500; line-height:1; cursor:pointer; user-select:none; white-space:nowrap;
}
.tpz-ov .tpz-tab { min-height:max(22px, calc(var(--tpz-fs, 13.5px) * 1.63)); padding:0 12px; }
.tpz-ov .tpz-zbtn { min-height:0; width:34px; min-width:34px; padding:0 9px; letter-spacing:normal; font-weight:400; }
.tpz-ov .tpz-tab + .tpz-tab,
.tpz-ov .tpz-zbtn + .tpz-zbtn { border-left:1px solid var(--ctl-line); }
.tpz-ov .tpz-tab:hover,
.tpz-ov .tpz-zbtn:hover { background:rgba(0,0,0,.045); color:#2c2c33; }
.tpz-ov .tpz-tab.is-on {
	background:#c9cbd1; color:#1b1a1f; font-weight:600; box-shadow:none;
}
.tpz-ov .tpz-tab.is-on:hover { background:#c9cbd1; color:#1b1a1f; }
/* 首尾页签/缩放按钮自己做圆角，避免容器裁切产生的毛边 */
.tpz-ov .tpz-tabs .tpz-tab:first-child,
.tpz-ov .tpz-zoom .tpz-zbtn:first-child {
	border-radius:var(--ctl-r) 0 0 var(--ctl-r);
}
.tpz-ov .tpz-tabs .tpz-tab:last-child,
.tpz-ov .tpz-zoom .tpz-zbtn:last-child {
	border-radius:0 var(--ctl-r) var(--ctl-r) 0;
}
/* 点击选中时不要出现额外焦点框/内框 */
.tpz-ov .tpz-tab:focus, .tpz-ov .tpz-tab:focus-visible,
.tpz-ov .tpz-zbtn:focus, .tpz-ov .tpz-zbtn:focus-visible {
	outline:none !important; box-shadow:none;
}
.tpz-ov.tpz-dark .tpz-tabs,
.tpz-ov.tpz-dark .tpz-zoom { background:rgba(255,255,255,.06); }
.tpz-ov.tpz-dark .tpz-tab,
.tpz-ov.tpz-dark .tpz-zbtn { color:#a8a8b2; }
.tpz-ov.tpz-dark .tpz-tab:hover,
.tpz-ov.tpz-dark .tpz-zbtn:hover { background:rgba(255,255,255,.06); color:#e6e6ec; }
.tpz-ov.tpz-dark .tpz-tab.is-on { background:rgba(255,255,255,.22); color:#fff; box-shadow:none; }
.tpz-ov.tpz-dark .tpz-tab.is-on:hover { background:rgba(255,255,255,.22); color:#fff; }
.tpz-ov.tpz-dark .tpz-tab + .tpz-tab,
.tpz-ov.tpz-dark .tpz-zbtn + .tpz-zbtn { border-left-color:rgba(255,255,255,.10); }

/* ===== 1.0.87 Zotero 配色 + 标题栏严丝合缝 ===== */
.tpz-ov {
	--z-bg:#fff; --z-header:#f2f2f2; --z-sidepane:#f2f2f2; --z-toolbar:#f9f9f9;
	--z-text:rgba(0,0,0,.851); --z-text2:rgba(0,0,0,.549); --z-text3:rgba(0,0,0,.251);
	--z-border:rgba(0,0,0,.149); --z-border-soft:rgba(0,0,0,.078);
	--z-control:#fff; --z-selected:#fff; --z-hover:rgba(0,0,0,.051);
	--z-stripe:rgba(0,0,0,.031); --z-accent:#4072e5; --z-scroll:rgb(194,194,194);
	--sub:var(--z-text2); --line:var(--z-border-soft); --line-strong:var(--z-border);
	--hover:var(--z-hover); --ctl-line:var(--z-border-soft); --ctl-line-2:var(--z-border);
	background:var(--z-bg); color:var(--z-text); border:none;
	box-shadow:0 0 0 1px var(--z-border), 0 10px 30px rgba(0,0,0,.14), 0 2px 6px rgba(0,0,0,.05);
}
.tpz-ov.tpz-dark {
	--z-bg:#1e1e1e; --z-header:#272727; --z-sidepane:#303030; --z-toolbar:#272727;
	--z-text:rgba(255,255,255,.898); --z-text2:rgba(255,255,255,.549); --z-text3:rgba(255,255,255,.301);
	--z-border:rgba(255,255,255,.18); --z-border-soft:rgba(255,255,255,.09);
	--z-control:#404040; --z-selected:#404040; --z-hover:rgba(255,255,255,.059);
	--z-stripe:rgba(255,255,255,.0314); --z-accent:#4072e5; --z-scroll:rgb(117,117,117);
	--sub:var(--z-text2); --line:var(--z-border-soft); --line-strong:var(--z-border);
	--hover:var(--z-hover); --ctl-line:var(--z-border-soft); --ctl-line-2:var(--z-border);
	background:var(--z-bg); color:var(--z-text); border:none;
	box-shadow:0 0 0 1px var(--z-border), 0 12px 32px rgba(0,0,0,.45), 0 2px 8px rgba(0,0,0,.25);
}
/* 标题栏：负边距额外多 -1px，覆盖弹窗的 1px 边框，背景到达窗口边缘 */
.tpz-ov .tpz-head {
	margin:calc(var(--r-win-pad, 8px) * -1) calc(var(--r-win-pad, 8px) * -1) 0;
	padding:var(--r-win-pad, 8px);
	background:var(--z-header);
	border-bottom:1px solid var(--z-border-soft);
	border-radius:var(--r-win, 12px) var(--r-win, 12px) 0 0;
}
.tpz-ov.tpz-dark .tpz-head { background:var(--z-header); }
.tpz-ov.tpz-max .tpz-head { margin:0 -12px 8px; padding-left:12px; padding-right:12px; border-radius:0; }
/* 页签/字号：Zotero 侧栏灰轨道 + 白色/深灰选中块 */
.tpz-ov .tpz-tabs, .tpz-ov .tpz-zoom { background:var(--z-sidepane); border-color:var(--z-border-soft); }
.tpz-ov .tpz-tab, .tpz-ov .tpz-zbtn { color:var(--z-text2); }
.tpz-ov .tpz-tab:hover, .tpz-ov .tpz-zbtn:hover { background:var(--z-hover); color:var(--z-text); }
.tpz-ov .tpz-tab.is-on { background:var(--z-selected); color:var(--z-text); box-shadow:none; }
.tpz-ov .tpz-tab.is-on:hover { background:var(--z-selected); color:var(--z-text); }
.tpz-ov .tpz-tab + .tpz-tab, .tpz-ov .tpz-zbtn + .tpz-zbtn { border-left-color:var(--z-border-soft); }
.tpz-ov.tpz-dark .tpz-tabs, .tpz-ov.tpz-dark .tpz-zoom { background:var(--z-sidepane); border-color:var(--z-border-soft); }
.tpz-ov.tpz-dark .tpz-tab, .tpz-ov.tpz-dark .tpz-zbtn { color:var(--z-text2); }
.tpz-ov.tpz-dark .tpz-tab:hover, .tpz-ov.tpz-dark .tpz-zbtn:hover { background:var(--z-hover); color:var(--z-text); }
.tpz-ov.tpz-dark .tpz-tab.is-on { background:var(--z-selected); color:var(--z-text); box-shadow:none; }
.tpz-ov.tpz-dark .tpz-tab.is-on:hover { background:var(--z-selected); color:var(--z-text); }
.tpz-ov.tpz-dark .tpz-tab + .tpz-tab, .tpz-ov.tpz-dark .tpz-zbtn + .tpz-zbtn { border-left-color:var(--z-border-soft); }
/* 内容区：Zotero 的极浅条纹/深色底 */
.tpz-ov .tpz-pair { background:var(--z-stripe); scrollbar-color:var(--z-scroll) transparent; }
.tpz-ov.tpz-dark .tpz-pair { background:var(--z-stripe); scrollbar-color:var(--z-scroll) transparent; }
.tpz-ov .tpz-lp-src { color:var(--z-text2); }
.tpz-ov.tpz-dark .tpz-lp-src { color:var(--z-text2); }
.tpz-ov .tpz-lp-src::before, .tpz-ov .tpz-lp-trans::before { color:var(--z-text3); }
.tpz-ov.tpz-dark .tpz-lp-src::before, .tpz-ov.tpz-dark .tpz-lp-trans::before { color:var(--z-text3); }
.tpz-ov .tpz-out.tpz-err .tpz-lp-src, .tpz-ov.tpz-dark .tpz-out.tpz-err .tpz-lp-src { color:var(--z-text2); }
/* 按钮：Zotero 工具栏的透明/细线/hover 方式 */
.tpz-ov .tpz-action { background:transparent; border-color:var(--z-border-soft); color:var(--z-text2); }
.tpz-ov .tpz-action:hover { background:var(--z-hover); border-color:var(--z-border); color:var(--z-text); }
.tpz-ov .tpz-ibtn { color:var(--z-text2); }
.tpz-ov .tpz-ibtn:hover { background:var(--z-hover); border-color:var(--z-border); color:var(--z-text); }
.tpz-ov.tpz-dark .tpz-action { background:transparent; border-color:var(--z-border-soft); color:var(--z-text2); }
.tpz-ov.tpz-dark .tpz-action:hover { background:var(--z-hover); border-color:var(--z-border); color:var(--z-text); }
.tpz-ov.tpz-dark .tpz-ibtn { background:transparent; color:var(--z-text2); }
.tpz-ov.tpz-dark .tpz-ibtn:hover { background:var(--z-hover); border-color:var(--z-border); color:var(--z-text); }
/* 收藏列表的深色底改成 Zotero 背景/侧栏/条纹 */
.tpz-ov.tpz-dark .tpz-flist, .tpz-ov.tpz-dark .tpz-frow { background:var(--z-bg); }
.tpz-ov.tpz-dark .tpz-fhead { background:var(--z-toolbar); }
.tpz-ov.tpz-dark .tpz-frow.is-even { background:#262626; }
.tpz-ov.tpz-dark .tpz-frow:hover { background:var(--z-hover); }
/* 悬停强调：Zotero accent blue #4072e5 */
.tpz-ov mark.tpz-hl {
	background:linear-gradient(180deg, transparent 10%, rgba(64,114,229,.20) 10%, rgba(64,114,229,.20) 92%, transparent 92%);
	box-shadow:inset 0 -1.5px 0 rgba(64,114,229,.65);
}
.tpz-ov.tpz-dark mark.tpz-hl {
	background:rgba(64,114,229,.35);
	box-shadow:inset 0 -1.5px 0 rgba(122,160,255,.75);
}

/* ===== 1.0.89 最大化：内容填满，底部操作栏统一贴底 ===== */
.tpz-ov.tpz-max .tpz-pane { flex:1 1 auto; min-height:0; }
/* 翻译页：译文滚动容器/可编辑区一起长高，按钮落到窗口底部 */
.tpz-ov.tpz-max .tpz-pair {
	flex:1 1 auto; min-height:0; max-height:none !important;
}
.tpz-ov.tpz-max .tpz-pair > .tpz-out {
	flex:1 1 auto; min-height:0; max-height:none !important;
	overflow:visible; /* 滚动交给 .tpz-pair，避免双层滚动条 */
}
.tpz-ov.tpz-max .tpz-actions,
.tpz-ov.tpz-max .tpz-ffoot,
.tpz-ov.tpz-max .tpz-readbar {
	flex:none; margin-top:auto;
}
/* 收藏/阅读页：列表/卡片填满剩余高度，底部按钮贴底 */
.tpz-ov.tpz-max .tpz-flist,
.tpz-ov.tpz-max .tpz-card {
	flex:1 1 auto; min-height:0; max-height:none !important; overflow:auto;
}

/* ===== 1.0.90 A−A+ 与操作按钮同色：用实色，避免灰底透色偏深 ===== */
.tpz-ov .tpz-action,
.tpz-ov .tpz-zbtn { color:#737373; }
.tpz-ov.tpz-dark .tpz-action,
.tpz-ov.tpz-dark .tpz-zbtn { color:#9a9a9a; }

/* ===== 1.0.91 页签文字不加粗、颜色加深；A−A+ 与「复制译文」同色 ===== */
.tpz-ov .tpz-tab,
.tpz-ov .tpz-tab.is-on { font-weight:400; }
.tpz-ov .tpz-tab { color:#46464e; }
.tpz-ov .tpz-tab:hover { color:#2b2b32; }
.tpz-ov .tpz-tab.is-on,
.tpz-ov .tpz-tab.is-on:hover { color:#1b1a1f; }
.tpz-ov .tpz-action,
.tpz-ov .tpz-zbtn { color:#737373; }
.tpz-ov.tpz-dark .tpz-tab { color:#c4c4cd; }
.tpz-ov.tpz-dark .tpz-tab:hover { color:#f0f0f4; }
.tpz-ov.tpz-dark .tpz-tab.is-on,
.tpz-ov.tpz-dark .tpz-tab.is-on:hover { color:#ffffff; }
.tpz-ov.tpz-dark .tpz-action,
.tpz-ov.tpz-dark .tpz-zbtn { color:#9a9a9a; }

/* ===== 1.0.92 A−A+ 与「复制译文」文字颜色在所有状态下保持一致 ===== */
.tpz-ov { --tpz-action-ink:#737373; }
.tpz-ov.tpz-dark { --tpz-action-ink:#9a9a9a; }
.tpz-ov .tpz-action,
.tpz-ov .tpz-action:hover,
.tpz-ov .tpz-action:focus,
.tpz-ov .tpz-action:active,
.tpz-ov .tpz-zbtn,
.tpz-ov .tpz-zbtn:hover,
.tpz-ov .tpz-zbtn:focus,
.tpz-ov .tpz-zbtn:active { color:var(--tpz-action-ink); }
.tpz-ov.tpz-dark .tpz-action,
.tpz-ov.tpz-dark .tpz-action:hover,
.tpz-ov.tpz-dark .tpz-action:focus,
.tpz-ov.tpz-dark .tpz-action:active,
.tpz-ov.tpz-dark .tpz-zbtn,
.tpz-ov.tpz-dark .tpz-zbtn:hover,
.tpz-ov.tpz-dark .tpz-zbtn:focus,
.tpz-ov.tpz-dark .tpz-zbtn:active { color:var(--tpz-action-ink); }

/* ===== 1.0.93 收藏表格：完整边框 / 字号自适应 / 文本可选复制 ===== */
.tpz-ov .tpz-flist {
	border:1px solid var(--line-strong, var(--line));
	border-radius:var(--r-win-inner, 6px);
}
.tpz-ov .tpz-fhead,
.tpz-ov .tpz-frow {
	grid-template-columns:
		max(56px, calc(var(--tpz-fs, 13.5px) * 2.5 + 24px))
		minmax(0, 1.15fr)
		minmax(0, 1fr)
		max(92px, calc(var(--tpz-fs, 13.5px) * 5 + 20px));
}
.tpz-ov .tpz-fhead {
	border-bottom:1px solid var(--line-strong, var(--line));
}
.tpz-ov .tpz-frow {
	border-bottom:1px solid var(--line-strong, var(--line));
	cursor:default;
}
.tpz-ov .tpz-fcell {
	padding:calc(var(--tpz-fs, 13.5px) * 0.6) calc(var(--tpz-fs, 13.5px) * 0.8);
	gap:calc(var(--tpz-fs, 13.5px) * 0.28);
	border-right:1px solid var(--line-strong, var(--line)); border-radius:0;
	cursor:text; user-select:text; -moz-user-select:text;
}
.tpz-ov .tpz-fcell:last-child,
.tpz-ov .tpz-fh:last-child { border-right:none; }
.tpz-ov .tpz-fh {
	padding:calc(var(--tpz-fs, 13.5px) * 0.58) calc(var(--tpz-fs, 13.5px) * 0.8);
	border-right:1px solid var(--line-strong, var(--line));
}
.tpz-ov .tpz-fcell-kind {
	align-items:center; justify-content:flex-start; text-align:center;
	padding-left:calc(var(--tpz-fs, 13.5px) * 0.4);
	padding-right:calc(var(--tpz-fs, 13.5px) * 0.4);
}
.tpz-ov .tpz-fcell-kind .tpz-fkind { margin:0; align-self:center; justify-self:center; }
.tpz-ov .tpz-fcell-stars {
	align-items:center; justify-content:flex-start;
	padding-left:calc(var(--tpz-fs, 13.5px) * 0.25);
	padding-right:calc(var(--tpz-fs, 13.5px) * 0.25);
	cursor:default; user-select:none; -moz-user-select:none;
}
.tpz-ov .tpz-fcell-stars .tpz-fstars {
	grid-column:auto; grid-row:auto; padding:0; align-items:center; justify-content:center;
	overflow:visible; gap:3px;
}
.tpz-ov .tpz-flist ::selection { background:rgba(64,114,229,.28); }
/* A−/A+ 随字号一起变宽，避免大字号时控件内文字被裁切 */
.tpz-ov .tpz-zoom .tpz-zbtn {
	width:max(34px, calc(var(--tpz-fs, 13.5px) * 1.9 + 8px));
	min-width:0;
}
.tpz-ov .tpz-ffoot,
.tpz-ov .tpz-readbar { flex-wrap:wrap; row-gap:6px; }

/* ===== 1.0.94 A−/A+ 控件底色改为白色，和普通按钮保持一致 ===== */
.tpz-ov .tpz-zoom { background:var(--z-control, #fff); }
.tpz-ov.tpz-dark .tpz-zoom { background:var(--z-control, #404040); }

/* ===== 1.0.95 译文文本框：四边统一 1em 内边距，避免文字贴边/溢出 ===== */
.tpz-ov .tpz-out,
.tpz-ov.tpz-max .tpz-out { padding:1em; }

/* ===== 1.0.96 字号重置按钮：图标按钮，紧贴 A+ 右侧 ===== */
.tpz-ov .tpz-zreset { padding:0; }
.tpz-ov .tpz-zreset svg { width:1em; height:1em; display:block; }

/* ===== 1.0.97 收藏表格最后一行同样保留单元格下边框 ===== */
.tpz-ov .tpz-frow:last-child { border-bottom:1px solid var(--line-strong, var(--line)); }

/* ===== 1.0.99 收藏页工具栏：搜索框 + 排序/删除/本地按钮 ===== */
.tpz-ov .tpz-fbar-right {
	--tpz-fctrl-w: max(84px, calc(var(--tpz-fs, 13.5px) * 4.6 + 24px));
	display:flex; align-items:stretch; justify-content:flex-end; flex-wrap:wrap; gap:6px; row-gap:6px;
	margin-left:auto; max-width:100%;
}
.tpz-ov .tpz-fbar-right > .tpz-fchip,
.tpz-ov .tpz-fbar-right > .tpz-fsearch {
	flex:0 0 var(--tpz-fctrl-w); width:var(--tpz-fctrl-w); min-width:0;
}
.tpz-ov .tpz-fbar-right .tpz-fsearch { margin-left:0; background:rgba(255,255,255,.75); }
.tpz-ov .tpz-fbar-right .tpz-fsearch input { flex:1 1 auto; width:auto; min-width:0; }
.tpz-ov .tpz-fsearch .tpz-fsearch-ico { flex:none; font-size:calc(var(--tpz-fs, 13.5px) * 0.9); line-height:1; user-select:none; }
.tpz-ov .tpz-fchip.tpz-fdel.is-armed { color:#b3261e; border-color:rgba(179,38,30,.45); background:rgba(179,38,30,.08); }
.tpz-ov.tpz-dark .tpz-fchip.tpz-fdel.is-armed { color:#ff8f86; border-color:rgba(255,143,134,.45); background:rgba(255,143,134,.12); }

/* ===== 1.0.98 单词/译文 Markdown 排版：列表缩进、标题、代码等 ===== */
.tpz-ov .tpz-out ul,
.tpz-ov .tpz-out ol {
	margin:.45em 0 .55em; padding-left:1.55em; list-style-position:outside;
}
.tpz-ov .tpz-out ol { padding-left:1.85em; }
.tpz-ov .tpz-out ul ul, .tpz-ov .tpz-out ul ol,
.tpz-ov .tpz-out ol ul, .tpz-ov .tpz-out ol ol {
	margin:.2em 0 .25em; padding-left:1.35em;
}
.tpz-ov .tpz-out li { margin:.22em 0; padding-left:.1em; line-height:1.65; }
.tpz-ov .tpz-out li:first-child { margin-top:0; }
.tpz-ov .tpz-out li:last-child { margin-bottom:0; }
.tpz-ov .tpz-out li::marker { color:var(--sub); }
.tpz-ov .tpz-out .md-h1,
.tpz-ov .tpz-out .md-h2,
.tpz-ov .tpz-out .md-h3,
.tpz-ov .tpz-out .md-h4 {
	margin:1em 0 .42em; padding-bottom:.22em; font-weight:600; line-height:1.4;
	color:var(--z-text); border-bottom:1px solid var(--line);
}
.tpz-ov .tpz-out .md-h1 { font-size:1.14em; }
.tpz-ov .tpz-out .md-h2 { font-size:1.08em; }
.tpz-ov .tpz-out .md-h3 { font-size:1em; }
.tpz-ov .tpz-out .md-h4 { font-size:.93em; color:var(--sub); border-bottom:none; padding-bottom:0; }
.tpz-ov .tpz-out .md-sec { margin:.8em 0 .32em; font-weight:600; line-height:1.5; color:var(--z-text); }
.tpz-ov .tpz-out > :first-child { margin-top:0; }
.tpz-ov .tpz-out > :last-child { margin-bottom:0; }
.tpz-ov .tpz-out strong { font-weight:600; }
.tpz-ov .tpz-out a { color:var(--z-accent, #4072e5); text-decoration:underline; text-underline-offset:2px; }
.tpz-ov .tpz-out code {
	font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
	font-size:.9em; padding:.08em .32em; border-radius:var(--r-ctl, 6px); background:rgba(128,128,128,.12);
}
.tpz-ov .tpz-out pre {
	margin:.6em 0; padding:.65em .8em; border:1px solid var(--line); border-radius:var(--r-ctl, 6px);
	background:rgba(128,128,128,.08); overflow:auto; line-height:1.55;
}
.tpz-ov .tpz-out pre code { padding:0; background:transparent; font-size:.9em; }
.tpz-ov .tpz-out blockquote {
	margin:.4em 0 .6em; padding:2px 0 2px 10px; border-left:2px solid var(--line-strong); color:var(--sub);
}
.tpz-ov .tpz-out hr { margin:.8em 0; border:none; border-top:1px solid var(--line); }

/* ===== 1.0.100 排序箭头菜单 / 评级列圆形多选框 ===== */
.tpz-ov .tpz-fbar-right > .tpz-fsortwrap {
	flex:0 0 var(--tpz-fctrl-w); width:var(--tpz-fctrl-w); min-width:0;
}
.tpz-ov .tpz-fsortwrap { position:relative; display:flex; }
.tpz-ov .tpz-fbar-right .tpz-fsortwrap > .tpz-fsortbtn { flex:1 1 auto; width:100%; min-width:0; }
.tpz-ov .tpz-fsortbtn.is-open { background:var(--z-hover); }
.tpz-ov .tpz-fsortmenu {
	position:absolute; top:calc(100% + 7px); right:0; z-index:60;
	display:flex; flex-direction:column; gap:2px; min-width:max(148px, 100%);
	padding:4px; border:1px solid var(--line-strong); border-radius:var(--r-card, 8px);
	background:var(--z-bg, #fff); box-shadow:0 8px 24px rgba(0,0,0,.16), 0 2px 6px rgba(0,0,0,.08);
	white-space:nowrap;
}
.tpz-ov .tpz-fsortmenu[hidden] { display:none; }
.tpz-ov .tpz-fsortmenu::before {
	content:''; position:absolute; top:-6px; right:max(14px, calc(var(--tpz-fctrl-w, 90px) * 0.5 - 5px));
	width:10px; height:10px; background:var(--z-bg, #fff);
	border-left:1px solid var(--line-strong); border-top:1px solid var(--line-strong);
	transform:rotate(45deg); border-top-left-radius:2px;
}
.tpz-ov .tpz-fsortopt {
	display:flex; align-items:center; justify-content:flex-start; gap:5px;
	width:100%; height:auto; min-height:max(26px, calc(var(--tpz-fs, 13.5px) * 1.8)); padding:3px 8px; border:none; border-radius:var(--r-ctl, 6px);
	background:transparent; color:var(--z-text); font:inherit;
	font-size:calc(var(--tpz-fs, 13.5px) * 0.852); line-height:1; text-align:left; cursor:pointer;
}
.tpz-ov .tpz-fsortopt::before {
	content:''; flex:none; width:10px; height:10px; font-size:.85em; line-height:1;
	color:var(--z-accent, #4072e5); text-align:center;
}
.tpz-ov .tpz-fsortopt.is-on::before { content:'✓'; }
.tpz-ov .tpz-fsortopt:hover { background:var(--z-hover); }
.tpz-ov .tpz-fsortopt.is-on { font-weight:600; }
.tpz-ov.tpz-dark .tpz-fsortmenu { box-shadow:0 10px 28px rgba(0,0,0,.5), 0 2px 8px rgba(0,0,0,.3); }
.tpz-ov .tpz-fcell-stars.is-pick { align-items:center; justify-content:center; cursor:pointer; }
.tpz-ov .tpz-frow.is-picked { background:rgba(64,114,229,.07); }
.tpz-ov.tpz-dark .tpz-frow.is-picked { background:rgba(64,114,229,.20); }
.tpz-ov .tpz-fselbox {
	box-sizing:border-box; width:1.35em; height:1.35em; min-width:1.35em; min-height:1.35em;
	padding:0; margin:0; border:1.5px solid var(--line-strong); border-radius:50%;
	background:var(--z-control, #fff); color:transparent;
	font-size:calc(var(--tpz-fs, 13.5px) * 1); line-height:1;
	display:inline-flex; align-items:center; justify-content:center; cursor:pointer; flex:none;
	transition:background .12s ease, border-color .12s ease, color .12s ease;
}
.tpz-ov .tpz-fselbox:hover { border-color:var(--z-accent, #4072e5); }
.tpz-ov .tpz-fselbox.is-on { background:var(--z-accent, #4072e5); border-color:var(--z-accent, #4072e5); color:#fff; }
.tpz-ov .tpz-fselbox.is-on::after { content:'✓'; font-size:.78em; font-weight:700; line-height:1; }


/* ===== 1.0.101 收藏页工具栏：非最大化两行铺满 / 最大化紧凑等宽 ===== */
.tpz-ov .tpz-fsortmenu { left:50%; right:auto; transform:translateX(-50%); }
.tpz-ov .tpz-fsortmenu::before {
	left:50%; right:auto; transform:translateX(-50%) rotate(45deg);
}
.tpz-ov:not(.tpz-max) .tpz-fbar {
	display:grid; grid-template-columns:repeat(5, minmax(0,1fr)); gap:6px; align-items:stretch;
}
.tpz-ov:not(.tpz-max) .tpz-fbar > .tpz-fchip {
	width:100%; min-width:0; padding:0 4px; justify-content:center;
	font-size:calc(var(--tpz-fs, 13.5px) * 0.82); overflow:hidden;
}
.tpz-ov:not(.tpz-max) .tpz-fbar-right {
	grid-column:1 / -1; display:grid; grid-template-columns:repeat(4, minmax(0,1fr)); gap:6px;
	align-items:stretch; justify-content:normal; margin-left:0; width:100%; max-width:none;
}
.tpz-ov:not(.tpz-max) .tpz-fbar-right > .tpz-fchip,
.tpz-ov:not(.tpz-max) .tpz-fbar-right > .tpz-fsearch,
.tpz-ov:not(.tpz-max) .tpz-fbar-right > .tpz-fsortwrap {
	flex:initial; width:auto; min-width:0;
}
.tpz-ov:not(.tpz-max) .tpz-fbar-right > .tpz-fchip { padding:0 6px; }
.tpz-ov.tpz-max .tpz-fbar {
	--tpz-fctrl-w:max(76px, calc(var(--tpz-fs, 13.5px) * 4 + 16px));
	display:flex; align-items:stretch; gap:4px; flex-wrap:wrap;
	margin-top:-8px; margin-bottom:2px;
}
.tpz-ov.tpz-max .tpz-fbar > .tpz-fchip {
	flex:0 0 var(--tpz-fctrl-w); width:var(--tpz-fctrl-w); min-width:0; padding:0 6px; justify-content:center;
}
.tpz-ov.tpz-max .tpz-fbar-right {
	--tpz-fctrl-w:max(76px, calc(var(--tpz-fs, 13.5px) * 4 + 16px));
	flex:0 0 auto; margin-left:auto; gap:4px; row-gap:4px; justify-content:flex-start;
}
.tpz-ov.tpz-max .tpz-fbar-right > .tpz-fchip { padding:0 6px; }


/* ===== 1.1.1 右侧收藏列表：直角连体页签 + 与弹窗一致的页面表面 ===== */
.tpz-sec-frame {
	display:flex; flex-direction:column; flex:1 1 0; min-height:0; width:100%;
	border:1px solid rgba(128,128,128,.24); border-radius:var(--r-ctl, 6px);
	overflow:hidden;
}
.tpz-sec-tabs {
	display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:0; width:100%;
	margin:0; border:none; border-bottom:1px solid rgba(128,128,128,.24); border-radius:0;
	background:rgba(128,128,128,.06); overflow:visible;
}
.tpz-sec-tab {
	display:flex; align-items:center; justify-content:center; height:26px; box-sizing:border-box;
	margin:0; width:100%; min-width:0;
	border:none; border-right:1px solid rgba(128,128,128,.24); border-radius:0;
	background:transparent; color:inherit; font-family:inherit;
	font-size:calc(var(--tpz-fs, 13.5px) * 0.889); font-weight:400; line-height:1; cursor:pointer; white-space:nowrap;
	padding:0 6px; appearance:none;
}
.tpz-sec-tab:last-child { border-right:none; }
.tpz-sec-tab:hover { background:rgba(128,128,128,.08); }
.tpz-sec-tab.is-on { background:var(--tpz-sec-sel-bg); font-weight:400; }
.tpz-sec-tab.is-on:hover { background:var(--tpz-sec-sel-bg-hover); }
@media (prefers-color-scheme: dark) {
	.tpz-sec { --tpz-sec-sel-bg: rgba(255,255,255,.16); --tpz-sec-sel-bg-hover: rgba(255,255,255,.22); }
}
.tpz-sec-pane[hidden] { display:none !important; }
.tpz-sec-empty {
	margin:0; padding:16px 10px; border:1px dashed rgba(128,128,128,.24); border-radius:var(--r-card, 8px);
	background:rgba(128,128,128,.025); font-size:calc(var(--tpz-fs, 13.5px) * 0.852); line-height:1.6;
	opacity:.66; text-align:center;
}
.tpz-sec-toast { display:none; font-size:calc(var(--tpz-fs, 13.5px) * 0.815); margin-top:6px; opacity:.85; }
.tpz-sec-toast.is-on { display:block; }
.tpz-sec .tpz-ov.tpz-sideview {
	position:static !important; left:auto !important; top:auto !important; right:auto !important; bottom:auto !important;
	width:100% !important; height:auto !important; max-height:none !important; margin:0 !important;
	min-width:0 !important; z-index:auto !important;
	padding:8px 1px !important; border:none !important; border-radius:0 !important;
	background:transparent !important; box-shadow:none !important; gap:8px !important;
	display:flex !important; flex-direction:column !important;
	opacity:1 !important; pointer-events:auto !important; overflow:visible !important;
}
.tpz-sec .tpz-ov.tpz-sideview[hidden] { display:none !important; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-pair { max-height:42vh; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card { max-height:58vh; overflow:auto; }
/* 贴边内圆角：sideview 8px 外圆角 − 8px 内边距 − 1px 描边 = -1px → 6px 保底 */
.tpz-sec .tpz-ov.tpz-sideview {
	--r-side-inner: var(--r-card-inner);
}
/* 1.3.10：侧边栏翻译/阅读页移除外层白色圆角背景，仅保留内容与间距 */
.tpz-sec .tpz-ov.tpz-sideview {
	border-radius:0 !important;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card,
.tpz-sec .tpz-ov.tpz-sideview .tpz-csec,
.tpz-sec .tpz-ov.tpz-sideview .tpz-pair,
.tpz-sec .tpz-ov.tpz-sideview .tpz-flist { border-radius: var(--r-side-inner); }

/* ===== 1.3.6 阅读页：卡片只保留圆角浅底，不加边框线 ===== */
.tpz-sec .tpz-ov.tpz-sideview .tpz-csec { border:none; }
.tpz-sec .tpz-ov.tpz-sideview > .tpz-card { margin:0; padding:0; }

/* ===== 1.1.2 侧栏收藏页底部筛选常驻 + 翻译/阅读操作整行铺满 ===== */
.tpz-sec .tpz-filters {
	display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:6px; width:100%;
	margin:4px 0 0; padding:6px 0 4px; position:sticky; bottom:0; z-index:3;
	background:var(--tpz-sec-bg, #f2f2f2); border-top:none;
}
.tpz-sec .tpz-filters .tpz-fbtn {
	width:100%; min-width:0; height:26px; padding:0 6px; box-sizing:border-box;
	display:flex; align-items:center; justify-content:center;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-actions {
	display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:6px; width:100%;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-actions .tpz-action {
	width:100%; min-width:0; padding:0 6px; justify-content:center; box-sizing:border-box;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-readbar {
	display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:6px; width:100%;
}
.tpz-sec-frame > .tpz-sec-pane-read > .tpz-ov.tpz-sideview > .tpz-readbar {
	width:100%; margin-left:0; margin-right:0; margin-top:0 !important;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-readbar .tpz-tagbtn {
	width:100%; min-width:0; padding:0 6px; justify-content:center; box-sizing:border-box;
}

/* ===== 1.3.3 右侧三页占满剩余高度：底部操作区常驻，内容区内部滚动 ===== */
item-pane-custom-section.tpz-sec-slot:has(collapsible-section.tpz-sec-coll[open]) { flex:1 1 auto !important; min-height:0 !important; }
collapsible-section.tpz-sec-coll[open] { flex:1 1 auto !important; min-height:0 !important; }
collapsible-section.tpz-sec-coll[open] > .tpz-sec-body { flex:1 1 auto !important; min-height:0 !important; display:flex !important; flex-direction:column; }
.tpz-sec { flex:1 1 auto !important; min-height:0 !important; display:flex !important; flex-direction:column; }
.tpz-sec-frame > .tpz-sec-tabs { flex:0 0 auto; }
.tpz-sec-frame > .tpz-sec-pane { flex:1 1 0; min-height:0; display:flex; flex-direction:column; }
.tpz-sec-frame > .tpz-sec-pane[hidden] { display:none !important; }
.tpz-sec-frame > .tpz-sec-pane > * { flex:0 0 auto; }
.tpz-sec-frame > .tpz-sec-pane > .tpz-sec-list { flex:1 1 0; min-height:0; max-height:none; overflow-y:auto; }
.tpz-sec-frame > .tpz-sec-pane > .tpz-filters { flex:0 0 auto; position:static; bottom:auto; }
.tpz-sec-frame > .tpz-sec-pane > .tpz-sec-empty { flex:1 1 auto; display:flex; align-items:center; justify-content:center; }
.tpz-sec-frame > .tpz-sec-pane > .tpz-sec-empty[hidden] { display:none !important; }
.tpz-sec-frame > .tpz-sec-pane > .tpz-ov.tpz-sideview { flex:1 1 0; min-height:0; }
.tpz-sec .tpz-ov.tpz-sideview > * { flex:0 0 auto; }
.tpz-sec .tpz-ov.tpz-sideview > .tpz-pair { flex:1 1 0; min-height:0; max-height:none; overflow:auto; }
.tpz-sec .tpz-ov.tpz-sideview > .tpz-card { flex:1 1 0; min-height:0; max-height:none; overflow:auto; }

/* ===== 1.3.7 侧边栏统一使用弹窗的 8px 间距节奏 ===== */
.tpz-sec-frame > .tpz-sec-pane { gap:8px; }
.tpz-sec-tools { gap:8px; margin:0; }
.tpz-sec-searchrow { margin-bottom:0; }
.tpz-sec-note { margin-top:0; }
.tpz-sec-note[hidden], .tpz-sec-note:empty { display:none !important; }
.tpz-sec .tpz-sortmenu { margin-bottom:0; }
.tpz-sec .tpz-sec-acts { gap:8px; margin-top:8px; }
.tpz-sec .tpz-filters { gap:8px; margin-top:0; }
.tpz-sec .tpz-sec-toast { margin-top:0; }
.tpz-sec .tpz-sec-empty { border-radius:var(--r-ctl, 6px); }
.tpz-sec .tpz-ov.tpz-sideview .tpz-actions { gap:8px; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-readbar { gap:8px; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card { gap:8px; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-csec + .tpz-csec { margin-top:0; }

/* ===== 1.3.8 侧边栏左右对齐与按钮基准圆角 ===== */
.tpz-sec { padding-left:0; padding-right:0; }
.tpz-sec .tpz-sortmenu { border-radius:var(--r-ctl, 6px); }
.tpz-sec .tpz-ov.tpz-sideview > .tpz-actions,
.tpz-sec .tpz-ov.tpz-sideview > .tpz-readbar { margin-top:9px; }

/* ===== 1.6.37 右侧阅读页：内容与按钮统一使用 8px 内边距 ===== */
.tpz-sec-frame > .tpz-sec-pane-read { padding:8px; }
.tpz-sec-frame > .tpz-sec-pane-read > .tpz-ov.tpz-sideview { padding:0 !important; gap:8px !important; }

/* ===== 1.6.40 右侧阅读页：标题、文本框与按钮左边缘统一对齐 ===== */
.tpz-sec .tpz-ov.tpz-sideview .tpz-csec { padding-left:0; padding-right:0; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-sub > .tpz-rlab { padding-left:0; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd { margin-left:0; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-fpickwrap { margin-left:0; }

/* ===== 1.6.41 右侧阅读页：变量行横跨整页，名称使用简洁圆角文本框 ===== */
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab {
	flex:0 0 auto; width:100%; max-width:none;
	display:flex; align-items:center; gap:8px; min-width:0;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vname {
	display:block; flex:1 1 auto; width:auto; min-width:0; box-sizing:border-box;
	height:32px; min-height:32px; padding:5px 8px;
	border:1px solid rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff); color:inherit;
	line-height:20px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
	box-shadow:none;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab.is-wrap .tpz-vname {
	white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
	overflow-wrap:normal; word-break:normal;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vname:hover {
	background:var(--tpz-page-bg, #fff); box-shadow:none;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vname:focus {
	background:var(--tpz-page-bg, #fff) !important;
	box-shadow:none !important; outline:none !important;
	border-color:rgba(128,128,128,.4) !important;
	overflow-x:auto; text-overflow:clip; scrollbar-width:none;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-rdel {
	flex:0 0 32px; width:32px; min-width:32px;
	height:32px !important; min-height:32px !important;
	padding:0; box-sizing:border-box;
	border:1px solid rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff); opacity:1;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn { color:var(--sub); }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn svg { width:12px; height:12px; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn:hover {
	background:var(--tpz-page-bg, #fff); border-color:rgba(128,128,128,.4); color:inherit;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab > .tpz-rdel {
	margin-left:auto; color:var(--sub); opacity:1;
	font-size:calc(var(--tpz-fs, 13.5px) * 1.2); line-height:1;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow:hover .tpz-rdel { opacity:1; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rdel:hover {
	background:rgba(178,59,52,.08); border-color:rgba(178,59,52,.35); color:#b23b34; opacity:1;
}

/* ===== 1.6.42 右侧阅读页：统一字级、控件高度与 8px 间距节奏 ===== */
.tpz-sec .tpz-ov.tpz-sideview {
	--tpz-read-fs: calc(var(--tpz-fs, 13.5px) * 0.963);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-csec { padding:0; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel {
	margin:0 0 8px; padding:0;
	font-size:var(--tpz-read-fs); line-height:20px; font-weight:600;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab { line-height:20px; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var { gap:8px; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-flabel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-lvname,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-fv,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vname,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-badge {
	font-size:var(--tpz-read-fs);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-fv {
	min-height:32px; padding:5px 8px; line-height:20px;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-badge {
	display:inline-flex; align-items:center; height:26px; padding:0 8px; box-sizing:border-box;
	line-height:1; background:var(--tpz-page-bg, #fff);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-fv:hover {
	background:var(--tpz-page-bg, #fff);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-fv:focus {
	background:var(--tpz-page-bg, #fff) !important;
	outline:none !important; box-shadow:none !important;
	border-color:rgba(128,128,128,.4) !important;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd {
	margin:8px 0 0; padding:0 8px; height:26px;
	border-color:rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff); font-size:var(--tpz-read-fs);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd:hover { background:rgba(128,128,128,.06); }
.tpz-sec .tpz-ov.tpz-sideview .tpz-fpickwrap { margin:0; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-fpick { margin:8px 0 0 0; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-readbar .tpz-tagbtn {
	border-color:rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff); font-size:var(--tpz-read-fs);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-readbar .tpz-tagbtn:hover:not(:disabled) {
	background:rgba(128,128,128,.06);
}
.tpz-sec .tpz-ov.tpz-sideview > .tpz-card {
	margin-right:calc(var(--tpz-read-sbw, 0px) * -1);
	scrollbar-width:thin; scrollbar-color:rgba(0,0,0,.18) transparent;
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark > .tpz-card {
	scrollbar-color:rgba(255,255,255,.18) transparent;
}

/* ===== 1.6.44 右侧阅读页：标签与删除按钮同尺寸、与文本框同高 ===== */
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab > .tpz-rdel {
	flex:0 0 32px; width:32px; min-width:32px;
	height:32px !important; min-height:32px !important;
	margin-left:auto; padding:0; box-sizing:border-box;
	border:1px solid var(--line); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff); color:var(--sub); opacity:1;
	font-size:calc(var(--tpz-fs, 13.5px) * 0.963); line-height:1;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab > .tpz-rdel:hover {
	background:var(--hover); border-color:var(--line-strong); color:inherit; opacity:1;
}

/* ===== 1.6.45 右侧阅读页：变量定义框与名称框等宽，多行显示 ===== */
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var > .tpz-rval {
	align-self:flex-start;
	width:var(--tpz-var-name-w, 100%);
	max-width:100%;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var > .tpz-rval > .tpz-fv {
	min-height:64px;
	white-space:pre-wrap; overflow-wrap:anywhere; word-break:break-word;
}

/* ===== 1.6.32 右侧翻译页：整页译文框延伸到底部，按钮与底部圆角同心 ===== */
.tpz-sec-frame > .tpz-sec-pane-trans { padding:0; gap:0; }
.tpz-sec .tpz-ov.tpz-sideview.tpz-transview {
	--tpz-trans-action-inset:8px;
	position:relative !important; padding:0 !important; gap:0 !important;
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-transview > .tpz-pair {
	border-radius:0 0 calc(var(--r-ctl, 6px) - 1px) calc(var(--r-ctl, 6px) - 1px);
	padding-bottom:calc(var(--tpz-fs, 13.5px) * 1.63 + 24px);
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-transview > .tpz-actions {
	position:absolute;
	left:0; right:0; bottom:0;
	width:auto;
	margin-top:0 !important; padding:var(--tpz-trans-action-inset);
	background:var(--tpz-sec-bg, #f2f2f2); box-sizing:border-box;
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-transview > .tpz-actions > .tpz-action {
	border-radius:var(--r-ctl, 6px);
}
.tpz-sec-frame > .tpz-sec-pane-trans > .tpz-sec-empty,
.tpz-sec-frame > .tpz-sec-pane-read > .tpz-sec-empty { border:none; background:transparent; }

/* ===== 1.6.30 右侧收藏页：内容与按钮距整体外框四周等距 ===== */
.tpz-sec-frame > .tpz-sec-pane-fav { padding:8px; }
.tpz-sec-frame > .tpz-sec-pane-fav > .tpz-filters { margin:0; padding:0; }

/* ===== 1.6.39 右侧侧栏：三页内容区与文本框统一白色底 ===== */
.tpz-sec { --tpz-page-bg:#fff; }
@media (prefers-color-scheme: dark) {
	.tpz-sec { --tpz-page-bg:var(--tpz-sec-bg, #1e1e1e); }
}
.tpz-sec-frame,
.tpz-sec-frame > .tpz-sec-pane,
.tpz-sec .tpz-ov.tpz-sideview .tpz-pair,
.tpz-sec .tpz-ov.tpz-sideview .tpz-csec,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-fv,
.tpz-sec .tpz-sec-empty,
.tpz-sec .tpz-filters,
.tpz-sec .tpz-ov.tpz-sideview.tpz-transview > .tpz-actions {
	background:var(--tpz-page-bg, #fff);
}

/* ===== 1.3.12 阅读页：行背景去掉，只保留灰色分组卡片 + 浅色细边文本框 ===== */
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-alt,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-added { background:transparent !important; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow { padding:0; gap:8px; align-items:stretch; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow + .tpz-rrow { margin-top:8px; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval {
	box-sizing:border-box; flex:1 1 0; min-width:0; min-height:32px;
	border:1px solid rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:transparent; padding:4px 8px;
}

/* ===== 1.6.33 右侧阅读页：标题在上、文本框在下，文本框直接承担边框与圆角 ===== */
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel {
	padding-left:0; font-weight:600;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel .tpz-dot { display:none; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow {
	flex-direction:column; align-items:stretch; gap:4px; padding:0;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow + .tpz-rrow { margin-top:8px; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab {
	flex:0 0 auto; width:auto; max-width:none;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval {
	flex:0 0 auto; width:100%; min-width:0; min-height:0; padding:0;
	border:none; border-radius:0; background:transparent;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-fv {
	display:block; width:100%; min-height:32px; padding:4px 8px; box-sizing:border-box;
	border:1px solid rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
}

/* ===== 1.6.33 右侧侧栏：所有按钮高度统一为 26px ===== */
.tpz-sec { --tpz-sec-btn-h: 26px; }
.tpz-sec button {
	height:var(--tpz-sec-btn-h) !important;
	min-height:var(--tpz-sec-btn-h) !important;
	max-height:none !important;
}

/* ===== 1.5.0 可配置页面显示 ===== */
	.tpz-ov .tpz-tab[hidden] { display:none !important; }
	.tpz-ov .tpz-action[hidden] { display:none !important; }
	.tpz-ov .tpz-ibtn[hidden] { display:none !important; }
	.tpz-sec-tab[hidden] { display:none !important; }
/* 侧栏页签由固定三列改为可伸缩列，隐藏部分页签后剩余页签等分铺满 */
.tpz-sec-tabs { display:flex; }
.tpz-sec-tab { flex:1 1 0; width:auto; }
.tpz-sec-tab.is-last-visible { border-right:none; }
/* 弹窗页签隐藏后，让可见的首尾页签自己带正确的圆角/分隔线 */
.tpz-ov .tpz-tabs .tpz-tab.tpz-tab-first-visible { border-left:none; border-radius:var(--ctl-r) 0 0 var(--ctl-r); }
.tpz-ov .tpz-tabs .tpz-tab.tpz-tab-last-visible { border-radius:0 var(--ctl-r) var(--ctl-r) 0; }
.tpz-ov .tpz-tabs .tpz-tab.tpz-tab-only-visible { border-left:none; border-radius:var(--ctl-r); }

/* ===== 1.6.25 弹窗阅读页：标题一行、内容下一行（侧边栏保持原左右布局） ===== */
.tpz-ov:not(.tpz-sideview) .tpz-rrow {
	display:flex; flex-direction:column; align-items:stretch; gap:4px;
	padding:6px 10px 7px; min-height:0; background:transparent !important;
}
.tpz-ov:not(.tpz-sideview) .tpz-rrow + .tpz-rrow { margin-top:6px; }
.tpz-ov:not(.tpz-sideview) .tpz-rlab {
	flex:0 0 auto; width:auto; max-width:none; min-width:0;
	display:flex; align-items:center; gap:5px; white-space:normal; line-height:1.45;
}
.tpz-ov:not(.tpz-sideview) .tpz-rrow.is-sub > .tpz-rlab { padding-left:0; }
.tpz-ov:not(.tpz-sideview) .tpz-rval {
	flex:0 0 auto; width:100%; min-width:0; min-height:0; padding:0;
	box-sizing:border-box; border:none; border-radius:0; background:transparent;
}
/* 1.6.26：圆角矩形直接加在可编辑文本框上，不再有外层框 */
.tpz-ov:not(.tpz-sideview) .tpz-rrow .tpz-fv {
	display:block; width:100%; min-height:30px; padding:6px 9px; box-sizing:border-box;
	border:1px solid var(--ctl-line, var(--line)); border-radius:var(--r-ctl, 6px);
	background:rgba(128,128,128,.035);
	transition:background-color .12s ease, border-color .12s ease, box-shadow .12s ease;
}
.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-rrow .tpz-fv { background:rgba(255,255,255,.045); }
.tpz-ov:not(.tpz-sideview) .tpz-rrow.is-added .tpz-fv {
	border-color:rgba(90,160,100,.35); background:rgba(90,160,100,.06);
}
.tpz-ov:not(.tpz-sideview) .tpz-rrow .tpz-fv:hover { background:rgba(120,120,120,.065); }
.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-rrow .tpz-fv:hover { background:rgba(255,255,255,.075); }
.tpz-ov:not(.tpz-sideview) .tpz-rrow .tpz-fv:focus {
	outline:none; background:#fff; box-shadow:inset 0 0 0 1px rgba(90,120,200,.22);
}
.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-rrow .tpz-fv:focus { background:rgba(255,255,255,.07); }
.tpz-ov:not(.tpz-sideview) .tpz-rlab .tpz-vname,
.tpz-ov:not(.tpz-sideview) .tpz-rlab .tpz-lvname {
	white-space:normal; overflow:visible; text-overflow:clip;
}

/* ===== 1.6.41 弹窗阅读页：去掉文本框外层分组圆角框 ===== */
.tpz-ov:not(.tpz-sideview) .tpz-csec {
	border:none; border-radius:0; background:transparent;
}

/* ===== 1.6.47 阅读页：统一文本框宽度、添加按钮移入标题行、移除设计说明 ===== */
.tpz-ov .tpz-clabel { justify-content:space-between; }
.tpz-ov .tpz-clabel-text { display:flex; align-items:center; gap:5px; min-width:0; }
.tpz-ov:not(.tpz-sideview) .tpz-clabel > .tpz-radd {
	display:inline-flex; align-items:center; justify-content:center;
	flex:0 0 22px; width:22px; min-width:22px;
	height:22px !important; min-height:22px !important;
	margin:0 0 0 auto; padding:0; box-sizing:border-box;
	border:1px solid var(--line); border-radius:var(--r-ctl, 6px);
	background:transparent; color:inherit;
}
.tpz-ov:not(.tpz-sideview) .tpz-clabel > .tpz-radd:hover { background:rgba(128,128,128,.08); color:#2f2f36; }
.tpz-ov:not(.tpz-sideview) .tpz-fpickwrap .tpz-radd {
	display:inline-flex; align-items:center; justify-content:center;
	width:22px; min-width:22px; height:22px !important; min-height:22px !important;
	margin-left:0; padding:0; box-sizing:border-box;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel {
	display:flex; align-items:center; justify-content:space-between; gap:8px;
	min-height:32px; margin:0 0 8px; padding:0;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd {
	display:inline-flex; align-items:center; justify-content:center;
	flex:0 0 32px; width:32px; min-width:32px;
	height:32px !important; min-height:32px !important;
	margin:0 0 0 auto; padding:0; box-sizing:border-box;
	border:1px solid rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd:hover { background:rgba(128,128,128,.06); }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd svg { width:12px; height:12px; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd {
	display:inline-flex; align-items:center; justify-content:center;
	width:32px; min-width:32px;
	height:32px !important; min-height:32px !important;
	margin:0; padding:0; box-sizing:border-box;
	border:1px solid rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd:hover { background:rgba(128,128,128,.06); }
.tpz-sec .tpz-ov.tpz-sideview .tpz-fpickwrap {
	display:flex; flex-direction:column; align-items:flex-end; gap:8px;
	width:100%; margin:0;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-fpick { align-self:stretch; margin:0; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab.is-wrap { align-items:center; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab.is-wrap .tpz-vbtn,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab.is-wrap .tpz-rdel { margin-top:0; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vname {
	flex:0 0 calc(100% - 80px);
	width:calc(100% - 80px);
	max-width:calc(100% - 80px);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var > .tpz-rval {
	align-self:flex-start;
	flex:0 0 auto;
	width:calc(100% - 80px);
	max-width:calc(100% - 80px);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rbadgeline {
	display:flex; align-items:center; justify-content:flex-start; margin:0;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rbadgeline .tpz-badge {
	display:inline-flex; align-items:center; height:26px; padding:0 8px; box-sizing:border-box;
	line-height:1; font-size:var(--tpz-read-fs); background:var(--tpz-page-bg, #fff);
}

/* ===== 1.6.48 右侧阅读页：文本框横跨整页；操作按钮改为 16px 圆形并叠在文本框右上角 ===== */
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel { min-height:20px; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd {
	flex:0 0 16px; width:16px; min-width:16px;
	height:16px !important; min-height:16px !important;
	margin:0 0 0 auto; padding:0;
	border:1px solid rgba(128,128,128,.28); border-radius:50%;
	background:var(--tpz-page-bg, #fff); color:var(--sub);
	box-shadow:0 1px 2px rgba(0,0,0,.08);
	transition:background-color .14s ease, border-color .14s ease, color .14s ease, box-shadow .14s ease, transform .14s ease;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd:hover {
	border-color:rgba(64,114,229,.55); color:#4072e5;
	box-shadow:0 2px 5px rgba(64,114,229,.20); transform:translateY(-1px);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd:focus-visible {
	outline:2px solid rgba(64,114,229,.45); outline-offset:1px;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd {
	width:16px; min-width:16px;
	height:16px !important; min-height:16px !important;
	margin:0; padding:0;
	border:1px solid rgba(128,128,128,.28); border-radius:50%;
	background:var(--tpz-page-bg, #fff); color:var(--sub);
	box-shadow:0 1px 2px rgba(0,0,0,.08);
	transition:background-color .14s ease, border-color .14s ease, color .14s ease, box-shadow .14s ease, transform .14s ease;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd:hover {
	border-color:rgba(64,114,229,.55); color:#4072e5;
	box-shadow:0 2px 5px rgba(64,114,229,.20); transform:translateY(-1px);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd:focus-visible {
	outline:2px solid rgba(64,114,229,.45); outline-offset:1px;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd .tpz-addico,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd svg {
	width:8px; height:8px; stroke-width:1.7;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab { position:relative; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vname {
	flex:1 1 auto; width:100%; max-width:100%;
	padding-right:48px;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab:not(:has(.tpz-vbtn)) .tpz-vname {
	padding-right:28px;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab > .tpz-rdel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-rdel {
	position:absolute; top:-8px; right:6px;
	flex:none; width:16px; min-width:16px;
	height:16px !important; min-height:16px !important;
	margin:0; padding:0; box-sizing:border-box;
	display:inline-flex; align-items:center; justify-content:center;
	border:1px solid rgba(128,128,128,.28); border-radius:50%;
	background:var(--tpz-page-bg, #fff); color:var(--sub);
	box-shadow:0 1px 2px rgba(0,0,0,.08);
	opacity:1; line-height:1;
	transition:background-color .14s ease, border-color .14s ease, color .14s ease, box-shadow .14s ease, transform .14s ease;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn { right:26px; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn svg { width:9px; height:9px; stroke-width:1.7; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rdel { font-size:9px; line-height:1; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn:hover {
	border-color:rgba(64,114,229,.55); color:#4072e5;
	box-shadow:0 2px 5px rgba(64,114,229,.20); transform:translateY(-1px);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rdel:hover {
	border-color:rgba(178,59,52,.55); color:#b23b34;
	box-shadow:0 2px 5px rgba(178,59,52,.18); transform:translateY(-1px);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-vbtn:focus-visible,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rdel:focus-visible {
	outline:2px solid rgba(64,114,229,.45); outline-offset:1px;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var > .tpz-rval {
	position:relative;
	align-self:stretch;
	flex:0 0 auto;
	width:100%;
	max-width:100%;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-fv { width:100%; }
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark .tpz-card .tpz-rlab .tpz-vbtn:hover,
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark .tpz-card .tpz-clabel > .tpz-radd:hover,
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark .tpz-radd:hover {
	color:#7fa5ff; border-color:rgba(127,165,255,.55);
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark .tpz-card .tpz-rdel:hover {
	color:#ff8f86; border-color:rgba(255,143,134,.55); box-shadow:0 2px 5px rgba(0,0,0,.35);
}

/* ===== 1.6.49 右侧阅读页：设计/结论等字段的删除按钮回到标题行右侧 ===== */
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow:not(.is-var) .tpz-rlab > .tpz-rdel {
	position:static; top:auto; right:auto;
	margin:0 0 0 auto;
	flex:0 0 16px;
}
/* 所有删除按钮里的「✕」统一字号与字体，避免标题行和变量名称框中的叉叉大小不一致 */
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rdel {
	font-family:inherit; font-size:9px !important; font-weight:400; line-height:1 !important;
}

/* ===== 1.6.50 右侧阅读页：变量名称行的标签/删除按钮与第一行内容垂直居中 ===== */
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var .tpz-rlab .tpz-vbtn,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var .tpz-rlab > .tpz-rdel {
	top:7px;
}
/* 字段标题统一加粗；实验设计标题行的删除按钮与标题同一行、位于右侧 */
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-flabel { font-weight:600; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-rdel {
	position:static; top:auto; right:auto;
	flex:0 0 16px; width:16px; min-width:16px;
	height:16px !important; min-height:16px !important;
	margin:0 0 0 auto; padding:0; box-sizing:border-box;
	display:inline-flex; align-items:center; justify-content:center;
	border:1px solid rgba(128,128,128,.28); border-radius:50%;
	background:var(--tpz-page-bg, #fff); color:var(--sub);
	box-shadow:0 1px 2px rgba(0,0,0,.08);
	opacity:1; line-height:1;
	transition:background-color .14s ease, border-color .14s ease, color .14s ease, box-shadow .14s ease, transform .14s ease;
}

/* ===== 1.6.51 右侧阅读页：圆形操作按钮降低阴影，加入浅灰细微纹理 ===== */
.tpz-sec .tpz-ov.tpz-sideview {
	--tpz-act-bg: linear-gradient(180deg, #f7f7f8 0%, #ededf0 100%);
	--tpz-act-tex: rgba(120,120,130,.06);
	--tpz-act-shadow: 0 1px 1px rgba(0,0,0,.04);
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark {
	--tpz-act-bg: linear-gradient(180deg, #3b3b43 0%, #33333b 100%);
	--tpz-act-tex: rgba(255,255,255,.05);
	--tpz-act-shadow: 0 1px 1px rgba(0,0,0,.22);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab > .tpz-rdel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-rdel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-rdel {
	background-color:transparent;
	background-image: repeating-linear-gradient(135deg, var(--tpz-act-tex) 0 1px, transparent 1px 3px), var(--tpz-act-bg);
	box-shadow: var(--tpz-act-shadow);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd:hover,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd:hover,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn:hover,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-rdel:hover,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-rdel:hover {
	background-color:transparent;
	background-image: repeating-linear-gradient(135deg, var(--tpz-act-tex) 0 1px, transparent 1px 3px), var(--tpz-act-bg);
	box-shadow: 0 1px 2px rgba(64,114,229,.10);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rdel:hover {
	background-color:transparent;
	background-image: repeating-linear-gradient(135deg, var(--tpz-act-tex) 0 1px, transparent 1px 3px), var(--tpz-act-bg);
	box-shadow: 0 1px 2px rgba(178,59,52,.10);
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark .tpz-card .tpz-rdel:hover {
	box-shadow: 0 1px 2px rgba(0,0,0,.20);
}

/* ===== 1.6.52 右侧阅读页：顶层字段标题编号；按钮更白、纹理更细（Smartisan OS 风格） ===== */
.tpz-sec .tpz-ov.tpz-sideview {
	--tpz-act-bg: linear-gradient(180deg, #f9f9fa 0%, #f0f0f2 100%);
	--tpz-act-tex: rgba(120,120,130,.045);
	--tpz-act-shadow: inset 0 1px 0 rgba(255,255,255,.92), 0 1px 1px rgba(0,0,0,.025);
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark {
	--tpz-act-bg: linear-gradient(180deg, #3d3d45 0%, #35353d 100%);
	--tpz-act-tex: rgba(255,255,255,.045);
	--tpz-act-shadow: inset 0 1px 0 rgba(255,255,255,.12), 0 1px 1px rgba(0,0,0,.20);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab > .tpz-rdel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-rdel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-rdel {
	background-color:transparent;
	background-image: repeating-linear-gradient(135deg, var(--tpz-act-tex) 0 .5px, transparent .5px 2px), var(--tpz-act-bg);
	box-shadow: var(--tpz-act-shadow);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd:hover,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd:hover,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn:hover,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-rdel:hover,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-rdel:hover {
	background-color:transparent;
	background-image: repeating-linear-gradient(135deg, var(--tpz-act-tex) 0 .5px, transparent .5px 2px), var(--tpz-act-bg);
	box-shadow: inset 0 1px 0 rgba(255,255,255,.98), 0 1px 2px rgba(64,114,229,.06);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rdel:hover {
	background-color:transparent;
	background-image: repeating-linear-gradient(135deg, var(--tpz-act-tex) 0 .5px, transparent .5px 2px), var(--tpz-act-bg);
	box-shadow: inset 0 1px 0 rgba(255,255,255,.98), 0 1px 2px rgba(178,59,52,.06);
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark .tpz-card .tpz-rdel:hover {
	box-shadow: inset 0 1px 0 rgba(255,255,255,.14), 0 1px 2px rgba(0,0,0,.18);
}

/* ===== 1.6.54 阅读页：标题与序号取消加粗；底部添加入口增加「添加字段」标题 ===== */
.tpz-ov .tpz-clabel,
.tpz-ov .tpz-flabel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-flabel { font-weight:400; }
.tpz-ov .tpz-faddhead { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.tpz-ov .tpz-faddtitle { font-weight:400; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-fpickwrap { align-items:stretch; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-faddhead { min-height:20px; width:100%; }
.tpz-sec .tpz-ov.tpz-sideview .tpz-faddtitle {
	font-size:var(--tpz-read-fs); line-height:20px; color:inherit;
}

/* ===== 1.6.55 右侧阅读页：操作按钮底色更白，保留细纹与轻阴影 ===== */
.tpz-sec .tpz-ov.tpz-sideview {
	--tpz-act-bg: linear-gradient(180deg, #ffffff 0%, #f6f6f8 100%);
	--tpz-act-tex: rgba(120,120,130,.03);
	--tpz-act-shadow: inset 0 1px 0 rgba(255,255,255,.98), 0 1px 1px rgba(0,0,0,.015);
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark {
	--tpz-act-bg: linear-gradient(180deg, #43434b 0%, #3b3b43 100%);
	--tpz-act-tex: rgba(255,255,255,.035);
	--tpz-act-shadow: inset 0 1px 0 rgba(255,255,255,.13), 0 1px 1px rgba(0,0,0,.18);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab > .tpz-rdel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-rdel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-rdel {
	border-color:rgba(128,128,128,.22);
}

/* ===== 1.6.56 右侧阅读页：圆形操作按钮整体更浅、存在感更低 ===== */
.tpz-sec .tpz-ov.tpz-sideview {
	--tpz-act-bg: linear-gradient(180deg, #ffffff 0%, #fafafb 100%);
	--tpz-act-tex: rgba(120,120,130,.018);
	--tpz-act-shadow: inset 0 1px 0 rgba(255,255,255,.90), 0 1px 1px rgba(0,0,0,.008);
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark {
	--tpz-act-bg: linear-gradient(180deg, #3d3d45 0%, #37373f 100%);
	--tpz-act-tex: rgba(255,255,255,.025);
	--tpz-act-shadow: inset 0 1px 0 rgba(255,255,255,.08), 0 1px 1px rgba(0,0,0,.15);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-radd,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab > .tpz-rdel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-rdel,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-clabel > .tpz-rdel {
	border-color:rgba(128,128,128,.14);
	color:rgba(99,99,106,.68);
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark .tpz-radd,
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark .tpz-card .tpz-clabel > .tpz-radd,
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark .tpz-card .tpz-rlab > .tpz-rdel,
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark .tpz-card .tpz-rval > .tpz-rdel,
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark .tpz-card .tpz-clabel > .tpz-rdel {
	border-color:rgba(255,255,255,.10);
	color:rgba(226,226,234,.62);
}

/* ===== 1.6.57 右侧阅读页：文本框去掉边框，使用极浅灰背景 ===== */
.tpz-sec .tpz-ov.tpz-sideview {
	--tpz-read-field-bg: #f9f9fa;
	--tpz-read-field-hover: #f4f4f6;
	--tpz-read-field-focus: #f0f0f3;
}
.tpz-sec .tpz-ov.tpz-sideview.tpz-dark {
	--tpz-read-field-bg: rgba(255,255,255,.035);
	--tpz-read-field-hover: rgba(255,255,255,.055);
	--tpz-read-field-focus: rgba(255,255,255,.075);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vname,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-fv {
	border-color:transparent !important;
	background:var(--tpz-read-field-bg);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vname:hover,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-fv:hover {
	border-color:transparent !important;
	background:var(--tpz-read-field-hover);
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vname:focus,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rval > .tpz-fv:focus {
	border-color:transparent !important;
	background:var(--tpz-read-field-focus) !important;
	box-shadow:none !important; outline:none !important;
}

/* ===== 1.6.57 字段序号改为独立小标签，标题保持常规字重 ===== */
.tpz-ov .tpz-clabel-text { gap:6px; }
.tpz-ov .tpz-ftitle { display:inline-flex; align-items:center; gap:6px; min-width:0; }
.tpz-ov .tpz-field-name { min-width:0; }
.tpz-ov .tpz-field-no {
	display:inline-flex; align-items:center; justify-content:center;
	min-width:22px; height:18px; padding:0 5px; box-sizing:border-box;
	border:1px solid rgba(128,128,128,.14); border-radius:5px;
	background:rgba(128,128,128,.045); color:var(--sub);
	font-size:10px; font-weight:400; line-height:1; letter-spacing:.2px;
	font-variant-numeric:tabular-nums; white-space:nowrap; flex:none;
}
.tpz-ov.tpz-dark .tpz-field-no {
	border-color:rgba(255,255,255,.12); background:rgba(255,255,255,.06);
}

/* ===== 1.6.59 变量名称框内的按钮仅悬停/聚焦时显示 ===== */
@media (hover:hover) {
	.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var .tpz-rlab .tpz-vbtn,
	.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var .tpz-rlab > .tpz-rdel {
		opacity:0;
		pointer-events:none;
		transition:opacity .14s ease, background-color .14s ease, border-color .14s ease, color .14s ease, box-shadow .14s ease, transform .14s ease;
	}
	.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var .tpz-rlab:hover .tpz-vbtn,
	.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var .tpz-rlab:hover > .tpz-rdel,
	.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var .tpz-rlab:focus-within .tpz-vbtn,
	.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rrow.is-var .tpz-rlab:focus-within > .tpz-rdel {
		opacity:1;
		pointer-events:auto;
	}
}

/* ===== 1.6.60 圆形按钮减号图标，并与添加按钮保持相同长宽 ===== */
.tpz-sec .tpz-ov.tpz-sideview .tpz-radd,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rdel {
	width:16px; min-width:16px;
	height:16px !important; min-height:16px !important;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-card .tpz-rdel .tpz-delico {
	width:8px; height:8px; stroke-width:1.7; display:block;
}

/* ===== 1.6.61 弹窗阅读页：移植右侧阅读页样式 ===== */
.tpz-ov:not(.tpz-sideview) .tpz-readpane { --tpz-page-bg:#fff; }
.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane { --tpz-page-bg:#202027; }
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-readbar {
	display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto; align-items:center;
	gap:8px; width:100%;
}
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-readbar .tpz-tagbtn {
	width:100%; min-width:0; padding:0 6px; justify-content:center; box-sizing:border-box;
	height:26px !important; min-height:26px !important;
}
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-readbar .tpz-zoom { margin-left:0; justify-self:end; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane > .tpz-card { margin:0; padding:0; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card { gap:8px; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-csec + .tpz-csec { margin-top:0; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-csec { padding-left:0; padding-right:0; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-sub > .tpz-rlab { padding-left:0; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab {
	flex:0 0 auto; width:100%; max-width:none;
	display:flex; align-items:center; gap:8px; min-width:0;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vname {
	display:block; flex:1 1 auto; width:auto; min-width:0; box-sizing:border-box;
	height:32px; min-height:32px; padding:5px 8px;
	border:1px solid rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff); color:inherit;
	line-height:20px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
	box-shadow:none;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab.is-wrap .tpz-vname {
	white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
	overflow-wrap:normal; word-break:normal;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vname:hover {
	background:var(--tpz-page-bg, #fff); box-shadow:none;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vname:focus {
	background:var(--tpz-page-bg, #fff) !important;
	box-shadow:none !important; outline:none !important;
	border-color:rgba(128,128,128,.4) !important;
	overflow-x:auto; text-overflow:clip; scrollbar-width:none;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-rdel {
	flex:0 0 32px; width:32px; min-width:32px;
	height:32px !important; min-height:32px !important;
	padding:0; box-sizing:border-box;
	border:1px solid rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff); opacity:1;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn { color:var(--sub); }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn svg { width:12px; height:12px; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn:hover {
	background:var(--tpz-page-bg, #fff); border-color:rgba(128,128,128,.4); color:inherit;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab > .tpz-rdel {
	margin-left:auto; color:var(--sub); opacity:1;
	font-size:calc(var(--tpz-fs, 13.5px) * 1.2); line-height:1;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow:hover .tpz-rdel { opacity:1; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rdel:hover {
	background:rgba(178,59,52,.08); border-color:rgba(178,59,52,.35); color:#b23b34; opacity:1;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane {
	--tpz-read-fs: calc(var(--tpz-fs, 13.5px) * 0.963);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-csec { padding:0; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel {
	margin:0 0 8px; padding:0;
	font-size:var(--tpz-read-fs); line-height:20px; font-weight:600;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab { line-height:20px; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var { gap:8px; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-flabel,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-lvname,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-fv,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vname,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-badge {
	font-size:var(--tpz-read-fs);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-fv {
	min-height:32px; padding:5px 8px; line-height:20px;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-badge {
	display:inline-flex; align-items:center; height:26px; padding:0 8px; box-sizing:border-box;
	line-height:1; background:var(--tpz-page-bg, #fff);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-fv:hover {
	background:var(--tpz-page-bg, #fff);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-fv:focus {
	background:var(--tpz-page-bg, #fff) !important;
	outline:none !important; box-shadow:none !important;
	border-color:rgba(128,128,128,.4) !important;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd {
	margin:8px 0 0; padding:0 8px; height:26px;
	border-color:rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff); font-size:var(--tpz-read-fs);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd:hover { background:rgba(128,128,128,.06); }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-fpickwrap { margin:0; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-fpick { margin:8px 0 0 0; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-readbar .tpz-tagbtn {
	border-color:rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff); font-size:var(--tpz-read-fs);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-readbar .tpz-tagbtn:hover:not(:disabled) {
	background:rgba(128,128,128,.06);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane > .tpz-card {
	margin-right:calc(var(--tpz-read-sbw, 0px) * -1);
	scrollbar-width:thin; scrollbar-color:rgba(0,0,0,.18) transparent;
}

.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane > .tpz-card {
	scrollbar-color:rgba(255,255,255,.18) transparent;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab > .tpz-rdel {
	flex:0 0 32px; width:32px; min-width:32px;
	height:32px !important; min-height:32px !important;
	margin-left:auto; padding:0; box-sizing:border-box;
	border:1px solid var(--line); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff); color:var(--sub); opacity:1;
	font-size:calc(var(--tpz-fs, 13.5px) * 0.963); line-height:1;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab > .tpz-rdel:hover {
	background:var(--hover); border-color:var(--line-strong); color:inherit; opacity:1;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var > .tpz-rval {
	align-self:flex-start;
	width:var(--tpz-var-name-w, 100%);
	max-width:100%;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var > .tpz-rval > .tpz-fv {
	min-height:64px;
	white-space:pre-wrap; overflow-wrap:anywhere; word-break:break-word;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-pair,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-csec,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-fv {
	background:var(--tpz-page-bg, #fff);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-alt,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-added { background:transparent !important; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow { padding:0; gap:8px; align-items:stretch; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow + .tpz-rrow { margin-top:8px; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval {
	box-sizing:border-box; flex:1 1 0; min-width:0; min-height:32px;
	border:1px solid rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:transparent; padding:4px 8px;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel {
	padding-left:0; font-weight:600;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel .tpz-dot { display:none; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow {
	flex-direction:column; align-items:stretch; gap:4px; padding:0;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow + .tpz-rrow { margin-top:8px; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab {
	flex:0 0 auto; width:auto; max-width:none;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval {
	flex:0 0 auto; width:100%; min-width:0; min-height:0; padding:0;
	border:none; border-radius:0; background:transparent;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-fv {
	display:block; width:100%; min-height:32px; padding:4px 8px; box-sizing:border-box;
	border:1px solid rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel {
	display:flex; align-items:center; justify-content:space-between; gap:8px;
	min-height:32px; margin:0 0 8px; padding:0;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd {
	display:inline-flex; align-items:center; justify-content:center;
	flex:0 0 32px; width:32px; min-width:32px;
	height:32px !important; min-height:32px !important;
	margin:0 0 0 auto; padding:0; box-sizing:border-box;
	border:1px solid rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd:hover { background:rgba(128,128,128,.06); }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd svg { width:12px; height:12px; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd {
	display:inline-flex; align-items:center; justify-content:center;
	width:32px; min-width:32px;
	height:32px !important; min-height:32px !important;
	margin:0; padding:0; box-sizing:border-box;
	border:1px solid rgba(128,128,128,.22); border-radius:var(--r-ctl, 6px);
	background:var(--tpz-page-bg, #fff);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd:hover { background:rgba(128,128,128,.06); }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-fpickwrap {
	display:flex; flex-direction:column; align-items:flex-end; gap:8px;
	width:100%; margin:0;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-fpick { align-self:stretch; margin:0; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab.is-wrap { align-items:center; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab.is-wrap .tpz-vbtn,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab.is-wrap .tpz-rdel { margin-top:0; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vname {
	flex:0 0 calc(100% - 80px);
	width:calc(100% - 80px);
	max-width:calc(100% - 80px);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var > .tpz-rval {
	align-self:flex-start;
	flex:0 0 auto;
	width:calc(100% - 80px);
	max-width:calc(100% - 80px);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rbadgeline {
	display:flex; align-items:center; justify-content:flex-start; margin:0;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rbadgeline .tpz-badge {
	display:inline-flex; align-items:center; height:26px; padding:0 8px; box-sizing:border-box;
	line-height:1; font-size:var(--tpz-read-fs); background:var(--tpz-page-bg, #fff);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel { min-height:20px; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd {
	flex:0 0 16px; width:16px; min-width:16px;
	height:16px !important; min-height:16px !important;
	margin:0 0 0 auto; padding:0;
	border:1px solid rgba(128,128,128,.28); border-radius:50%;
	background:var(--tpz-page-bg, #fff); color:var(--sub);
	box-shadow:0 1px 2px rgba(0,0,0,.08);
	transition:background-color .14s ease, border-color .14s ease, color .14s ease, box-shadow .14s ease, transform .14s ease;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd:hover {
	border-color:rgba(64,114,229,.55); color:#4072e5;
	box-shadow:0 2px 5px rgba(64,114,229,.20); transform:translateY(-1px);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd:focus-visible {
	outline:2px solid rgba(64,114,229,.45); outline-offset:1px;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd {
	width:16px; min-width:16px;
	height:16px !important; min-height:16px !important;
	margin:0; padding:0;
	border:1px solid rgba(128,128,128,.28); border-radius:50%;
	background:var(--tpz-page-bg, #fff); color:var(--sub);
	box-shadow:0 1px 2px rgba(0,0,0,.08);
	transition:background-color .14s ease, border-color .14s ease, color .14s ease, box-shadow .14s ease, transform .14s ease;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd:hover {
	border-color:rgba(64,114,229,.55); color:#4072e5;
	box-shadow:0 2px 5px rgba(64,114,229,.20); transform:translateY(-1px);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd:focus-visible {
	outline:2px solid rgba(64,114,229,.45); outline-offset:1px;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd .tpz-addico,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd svg {
	width:8px; height:8px; stroke-width:1.7;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab { position:relative; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vname {
	flex:1 1 auto; width:100%; max-width:100%;
	padding-right:48px;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab:not(:has(.tpz-vbtn)) .tpz-vname {
	padding-right:28px;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab > .tpz-rdel,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-rdel {
	position:absolute; top:-8px; right:6px;
	flex:none; width:16px; min-width:16px;
	height:16px !important; min-height:16px !important;
	margin:0; padding:0; box-sizing:border-box;
	display:inline-flex; align-items:center; justify-content:center;
	border:1px solid rgba(128,128,128,.28); border-radius:50%;
	background:var(--tpz-page-bg, #fff); color:var(--sub);
	box-shadow:0 1px 2px rgba(0,0,0,.08);
	opacity:1; line-height:1;
	transition:background-color .14s ease, border-color .14s ease, color .14s ease, box-shadow .14s ease, transform .14s ease;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn { right:26px; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn svg { width:9px; height:9px; stroke-width:1.7; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rdel { font-size:9px; line-height:1; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn:hover {
	border-color:rgba(64,114,229,.55); color:#4072e5;
	box-shadow:0 2px 5px rgba(64,114,229,.20); transform:translateY(-1px);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rdel:hover {
	border-color:rgba(178,59,52,.55); color:#b23b34;
	box-shadow:0 2px 5px rgba(178,59,52,.18); transform:translateY(-1px);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-vbtn:focus-visible,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rdel:focus-visible {
	outline:2px solid rgba(64,114,229,.45); outline-offset:1px;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var > .tpz-rval {
	position:relative;
	align-self:stretch;
	flex:0 0 auto;
	width:100%;
	max-width:100%;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-fv { width:100%; }

.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn:hover,
.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd:hover,
.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-radd:hover {
	color:#7fa5ff; border-color:rgba(127,165,255,.55);
}

.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rdel:hover {
	color:#ff8f86; border-color:rgba(255,143,134,.55); box-shadow:0 2px 5px rgba(0,0,0,.35);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow:not(.is-var) .tpz-rlab > .tpz-rdel {
	position:static; top:auto; right:auto;
	margin:0 0 0 auto;
	flex:0 0 16px;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rdel {
	font-family:inherit; font-size:9px !important; font-weight:400; line-height:1 !important;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var .tpz-rlab .tpz-vbtn,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var .tpz-rlab > .tpz-rdel {
	top:7px;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-flabel { font-weight:600; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-rdel {
	position:static; top:auto; right:auto;
	flex:0 0 16px; width:16px; min-width:16px;
	height:16px !important; min-height:16px !important;
	margin:0 0 0 auto; padding:0; box-sizing:border-box;
	display:inline-flex; align-items:center; justify-content:center;
	border:1px solid rgba(128,128,128,.28); border-radius:50%;
	background:var(--tpz-page-bg, #fff); color:var(--sub);
	box-shadow:0 1px 2px rgba(0,0,0,.08);
	opacity:1; line-height:1;
	transition:background-color .14s ease, border-color .14s ease, color .14s ease, box-shadow .14s ease, transform .14s ease;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane {
	--tpz-act-bg: linear-gradient(180deg, #f7f7f8 0%, #ededf0 100%);
	--tpz-act-tex: rgba(120,120,130,.06);
	--tpz-act-shadow: 0 1px 1px rgba(0,0,0,.04);
}

.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane {
	--tpz-act-bg: linear-gradient(180deg, #3b3b43 0%, #33333b 100%);
	--tpz-act-tex: rgba(255,255,255,.05);
	--tpz-act-shadow: 0 1px 1px rgba(0,0,0,.22);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab > .tpz-rdel,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-rdel,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-rdel {
	background-color:transparent;
	background-image: repeating-linear-gradient(135deg, var(--tpz-act-tex) 0 1px, transparent 1px 3px), var(--tpz-act-bg);
	box-shadow: var(--tpz-act-shadow);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd:hover,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd:hover,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn:hover,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-rdel:hover,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-rdel:hover {
	background-color:transparent;
	background-image: repeating-linear-gradient(135deg, var(--tpz-act-tex) 0 1px, transparent 1px 3px), var(--tpz-act-bg);
	box-shadow: 0 1px 2px rgba(64,114,229,.10);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rdel:hover {
	background-color:transparent;
	background-image: repeating-linear-gradient(135deg, var(--tpz-act-tex) 0 1px, transparent 1px 3px), var(--tpz-act-bg);
	box-shadow: 0 1px 2px rgba(178,59,52,.10);
}

.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rdel:hover {
	box-shadow: 0 1px 2px rgba(0,0,0,.20);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane {
	--tpz-act-bg: linear-gradient(180deg, #f9f9fa 0%, #f0f0f2 100%);
	--tpz-act-tex: rgba(120,120,130,.045);
	--tpz-act-shadow: inset 0 1px 0 rgba(255,255,255,.92), 0 1px 1px rgba(0,0,0,.025);
}

.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane {
	--tpz-act-bg: linear-gradient(180deg, #3d3d45 0%, #35353d 100%);
	--tpz-act-tex: rgba(255,255,255,.045);
	--tpz-act-shadow: inset 0 1px 0 rgba(255,255,255,.12), 0 1px 1px rgba(0,0,0,.20);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab > .tpz-rdel,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-rdel,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-rdel {
	background-color:transparent;
	background-image: repeating-linear-gradient(135deg, var(--tpz-act-tex) 0 .5px, transparent .5px 2px), var(--tpz-act-bg);
	box-shadow: var(--tpz-act-shadow);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd:hover,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd:hover,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn:hover,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-rdel:hover,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-rdel:hover {
	background-color:transparent;
	background-image: repeating-linear-gradient(135deg, var(--tpz-act-tex) 0 .5px, transparent .5px 2px), var(--tpz-act-bg);
	box-shadow: inset 0 1px 0 rgba(255,255,255,.98), 0 1px 2px rgba(64,114,229,.06);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rdel:hover {
	background-color:transparent;
	background-image: repeating-linear-gradient(135deg, var(--tpz-act-tex) 0 .5px, transparent .5px 2px), var(--tpz-act-bg);
	box-shadow: inset 0 1px 0 rgba(255,255,255,.98), 0 1px 2px rgba(178,59,52,.06);
}

.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rdel:hover {
	box-shadow: inset 0 1px 0 rgba(255,255,255,.14), 0 1px 2px rgba(0,0,0,.18);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-flabel { font-weight:400; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-fpickwrap { align-items:stretch; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-faddhead { min-height:20px; width:100%; }

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-faddtitle {
	font-size:var(--tpz-read-fs); line-height:20px; color:inherit;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane {
	--tpz-act-bg: linear-gradient(180deg, #ffffff 0%, #f6f6f8 100%);
	--tpz-act-tex: rgba(120,120,130,.03);
	--tpz-act-shadow: inset 0 1px 0 rgba(255,255,255,.98), 0 1px 1px rgba(0,0,0,.015);
}

.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane {
	--tpz-act-bg: linear-gradient(180deg, #43434b 0%, #3b3b43 100%);
	--tpz-act-tex: rgba(255,255,255,.035);
	--tpz-act-shadow: inset 0 1px 0 rgba(255,255,255,.13), 0 1px 1px rgba(0,0,0,.18);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab > .tpz-rdel,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-rdel,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-rdel {
	border-color:rgba(128,128,128,.22);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane {
	--tpz-act-bg: linear-gradient(180deg, #ffffff 0%, #fafafb 100%);
	--tpz-act-tex: rgba(120,120,130,.018);
	--tpz-act-shadow: inset 0 1px 0 rgba(255,255,255,.90), 0 1px 1px rgba(0,0,0,.008);
}

.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane {
	--tpz-act-bg: linear-gradient(180deg, #3d3d45 0%, #37373f 100%);
	--tpz-act-tex: rgba(255,255,255,.025);
	--tpz-act-shadow: inset 0 1px 0 rgba(255,255,255,.08), 0 1px 1px rgba(0,0,0,.15);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab > .tpz-rdel,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-rdel,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-rdel {
	border-color:rgba(128,128,128,.14);
	color:rgba(99,99,106,.68);
}

.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-radd,
.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-radd,
.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab > .tpz-rdel,
.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-rdel,
.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-clabel > .tpz-rdel {
	border-color:rgba(255,255,255,.10);
	color:rgba(226,226,234,.62);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane {
	--tpz-read-field-bg: #f9f9fa;
	--tpz-read-field-hover: #f4f4f6;
	--tpz-read-field-focus: #f0f0f3;
}

.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane {
	--tpz-read-field-bg: rgba(255,255,255,.035);
	--tpz-read-field-hover: rgba(255,255,255,.055);
	--tpz-read-field-focus: rgba(255,255,255,.075);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vname,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-fv {
	border-color:transparent !important;
	background:var(--tpz-read-field-bg);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vname:hover,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-fv:hover {
	border-color:transparent !important;
	background:var(--tpz-read-field-hover);
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vname:focus,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rval > .tpz-fv:focus {
	border-color:transparent !important;
	background:var(--tpz-read-field-focus) !important;
	box-shadow:none !important; outline:none !important;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-radd,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rlab .tpz-vbtn,
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rdel {
	width:16px; min-width:16px;
	height:16px !important; min-height:16px !important;
}

.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rdel .tpz-delico {
	width:8px; height:8px; stroke-width:1.7; display:block;
}

@media (hover:hover) {
	.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var .tpz-rlab .tpz-vbtn,
	.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var .tpz-rlab > .tpz-rdel {
		opacity:0;
		pointer-events:none;
		transition:opacity .14s ease, background-color .14s ease, border-color .14s ease, color .14s ease, box-shadow .14s ease, transform .14s ease;
	}
	.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var .tpz-rlab:hover .tpz-vbtn,
	.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var .tpz-rlab:hover > .tpz-rdel,
	.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var .tpz-rlab:focus-within .tpz-vbtn,
	.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-card .tpz-rrow.is-var .tpz-rlab:focus-within > .tpz-rdel {
		opacity:1;
		pointer-events:auto;
	}
}

/* ===== 1.6.62 弹窗阅读页：底部两个按钮与 A−/A+/重置字号按钮同高、同字体字号与同文字颜色 ===== */
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-readbar .tpz-tagbtn {
	height:auto !important;
	min-height:max(22px, calc(var(--tpz-fs, 13.5px) * 1.63)) !important;
	font-family:inherit;
	font-size:calc(var(--tpz-fs, 13.5px) * 0.889);
	font-weight:400;
	line-height:1;
	color:var(--tpz-action-ink);
}
.tpz-ov.tpz-dark:not(.tpz-sideview) .tpz-readpane .tpz-readbar .tpz-tagbtn {
	color:var(--tpz-action-ink);
}

/* ===== 1.6.63 右侧侧边栏：顶部页签/工具按钮与底部操作按钮统一为弹窗底部按钮样式 ===== */
.tpz-sec { --tpz-action-ink:#737373; }
@media (prefers-color-scheme: dark) {
	.tpz-sec { --tpz-action-ink:#9a9a9a; }
}
.tpz-sec .tpz-sec-tab,
.tpz-sec .tpz-sec-tool,
.tpz-sec .tpz-filters .tpz-fbtn,
.tpz-sec .tpz-ov.tpz-sideview .tpz-actions .tpz-action,
.tpz-sec .tpz-ov.tpz-sideview .tpz-readbar .tpz-tagbtn {
	height:max(22px, calc(var(--tpz-fs, 13.5px) * 1.63)) !important;
	min-height:max(22px, calc(var(--tpz-fs, 13.5px) * 1.63)) !important;
	font-family:inherit;
	font-size:calc(var(--tpz-fs, 13.5px) * 0.889);
	font-weight:400;
	line-height:1;
	letter-spacing:normal;
	color:var(--tpz-action-ink);
}

/* ===== 1.6.65 右侧侧边栏：翻译/收藏/阅读三页签文字颜色加深 ===== */
.tpz-sec .tpz-sec-tab { color:#5a5a63; }
@media (prefers-color-scheme: dark) {
	.tpz-sec .tpz-sec-tab { color:#c4c4cd; }
}

/* ===== 1.6.67 阅读页：底部新增全文提取按钮，三按钮等宽 ===== */
.tpz-ov:not(.tpz-sideview) .tpz-readpane .tpz-readbar {
	grid-template-columns:repeat(3,minmax(0,1fr)) auto;
}
.tpz-sec .tpz-ov.tpz-sideview .tpz-readbar {
	grid-template-columns:repeat(3,minmax(0,1fr));
}
.tpz-ov .tpz-readbar .tpz-tagbtn {
	display:block !important; min-width:0; overflow:hidden; text-align:center;
	white-space:nowrap; text-overflow:ellipsis;
	line-height:calc(max(22px, calc(var(--tpz-fs, 13.5px) * 1.63)) - 2px) !important;
}
.tpz-ov .tpz-fpick .tpz-fchip {
	display:block !important; max-width:100%; min-width:0; text-align:center;
	white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
	line-height:calc(max(22px, calc(var(--tpz-fs, 13.5px) * 1.63)) - 2px) !important;
}


/* ===== 1.6.73 弹窗：PDF 原文 / 译文左右对照（连续滚动） ===== */
.tpz-ov .tpz-cmppane { gap:8px; }
.tpz-ov.tpz-max .tpz-cmppane { min-height:0; }
.tpz-ov .tpz-cmpbtn { display:inline-flex; align-items:center; justify-content:center;
	height:max(22px, calc(var(--tpz-fs, 13.5px) * 1.63)); min-height:max(22px, calc(var(--tpz-fs, 13.5px) * 1.63));
	padding:0 10px; border:1px solid var(--ctl-line, rgba(0,0,0,.08)); border-radius:var(--r-ctl, 6px);
	background:rgba(127,127,127,.055); color:#5a5a63; font-family:inherit;
	font-size:calc(var(--tpz-fs, 13.5px) * 0.889); line-height:1; cursor:pointer; white-space:nowrap; }
.tpz-ov .tpz-cmpbtn:hover:not(:disabled) { background:rgba(127,127,127,.12); color:#2c2c33; }
.tpz-ov .tpz-cmpbtn:disabled { opacity:.45; cursor:default; }
.tpz-ov.tpz-dark .tpz-cmpbtn { background:rgba(255,255,255,.06); color:#c8c8d0; border-color:var(--z-border-soft, rgba(255,255,255,.12)); }
.tpz-ov.tpz-dark .tpz-cmpbtn:hover:not(:disabled) { background:rgba(255,255,255,.13); color:#fff; }
.tpz-ov .tpz-cmpview { flex:1 1 auto; min-height:0; display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:10px; }
.tpz-ov .tpz-cmpview.tpz-cmp-left-off,
.tpz-ov .tpz-cmpview.tpz-cmp-right-off { grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr); }
.tpz-ov .tpz-cmpcol { display:flex; flex-direction:column; min-width:0; min-height:0; overflow:hidden;
	background:var(--z-bg, #fff); border:1px solid var(--line, rgba(0,0,0,.08)); border-radius:8px; }
.tpz-ov .tpz-cmpcol[hidden] { display:none !important; }
.tpz-ov .tpz-cmpcolh { flex:none; display:flex; align-items:center; justify-content:space-between; gap:8px; padding:4px 9px;
	background:rgba(127,127,127,.06); border-bottom:1px solid var(--line, rgba(0,0,0,.08));
	font-size:calc(var(--tpz-fs, 13.5px) * 0.852); color:var(--sub); white-space:nowrap; }
.tpz-ov .tpz-cmptitle { display:inline-flex; align-items:center; gap:6px; min-width:0; }
.tpz-ov .tpz-cmpwinbtns { display:inline-flex; align-items:center; gap:4px; flex:none; }
.tpz-ov .tpz-cmpwinbtn { display:inline-flex; align-items:center; justify-content:center; width:18px; height:18px; padding:0;
	border:1px solid var(--line-strong, rgba(0,0,0,.11)); border-radius:4px; background:rgba(255,255,255,.55); color:var(--sub);
	font:inherit; font-size:calc(var(--tpz-fs, 13.5px) * 0.78); line-height:1; cursor:pointer; }
.tpz-ov .tpz-cmpwinbtn:hover { background:#fff; color:#2c2c33; }
.tpz-ov.tpz-dark .tpz-cmpwinbtn { background:rgba(255,255,255,.06); color:#c8c8d0; border-color:var(--z-border-soft, rgba(255,255,255,.12)); }
.tpz-ov.tpz-dark .tpz-cmpwinbtn:hover { background:rgba(255,255,255,.13); color:#fff; }
.tpz-ov .tpz-cmpheadacts { display:inline-flex; align-items:center; gap:6px; flex:none; }
.tpz-ov .tpz-cmpheadacts .tpz-cmpbtn { height:max(20px, calc(var(--tpz-fs, 13.5px) * 1.45)); min-height:max(20px, calc(var(--tpz-fs, 13.5px) * 1.45));
	width:calc(var(--tpz-fs, 13.5px) * 6.25 - 0.375px); flex:0 0 auto;
	padding:0 8px; font-size:calc(var(--tpz-fs, 13.5px) * 0.82); }
.tpz-ov .tpz-histmenu { position:fixed; z-index:2147482000; width:min(300px, calc(100vw - 16px)); max-height:280px; overflow:auto;
	padding:4px; background:#fff; border:1px solid var(--line-strong, rgba(0,0,0,.12)); border-radius:8px;
	box-shadow:0 6px 20px rgba(0,0,0,.16); }
.tpz-ov.tpz-dark .tpz-histmenu { background:#2b2b2f; border-color:rgba(255,255,255,.14); box-shadow:0 6px 20px rgba(0,0,0,.4); }
.tpz-ov .tpz-histmenu-item { display:flex; flex-direction:column; align-items:flex-start; gap:2px; width:100%; padding:6px 8px;
	border:0; border-radius:6px; background:transparent; color:inherit; font:inherit; text-align:left; cursor:pointer; }
.tpz-ov .tpz-histmenu-item:hover { background:rgba(127,127,127,.1); }
.tpz-ov .tpz-histmenu-item.is-on { background:rgba(64,114,229,.1); }
.tpz-ov .tpz-histmenu-title { width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
	font-size:calc(var(--tpz-fs, 13.5px) * 0.889); line-height:1.35; }
.tpz-ov .tpz-histmenu-meta { width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
	font-size:calc(var(--tpz-fs, 13.5px) * 0.77); line-height:1.25; color:var(--sub); }
.tpz-ov .tpz-histmenu-empty { padding:8px; font-size:calc(var(--tpz-fs, 13.5px) * 0.889); color:var(--sub); }
.tpz-ov .tpz-cmpcanvas { flex:1 1 auto; min-height:0; overflow:hidden; padding:0; display:block; position:relative;
	background:#f1f1f3; overscroll-behavior:contain; }
.tpz-ov .tpz-cmpstack { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; }
.tpz-ov.tpz-dark .tpz-cmpcanvas { background:#16161a; }
.tpz-ov.tpz-dark .tpz-cmpcolh { background:rgba(255,255,255,.05); }
@media (max-width:640px) {
	.tpz-ov .tpz-cmpview { grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr) minmax(0,1fr); }
}
`;

/* ---------------- 基础 ---------------- */
const _log = (m) => { try { Zotero.debug('[TransRead-Notebook] ' + m); } catch (e) {} };
/* 诊断标记：写入 prefs，终端执行 grep bettertranslate prefs.js 即可查看（无需调试输出） */
function dbgFav(key, val) {
	try { Services.prefs.setCharPref('extensions.zotero.bettertranslate.fav.' + key, String(val == null ? '' : val).slice(0, 500)); } catch (e) {}
}
function describeEntry(el) {
	if (!el) return 'NONE';
	const cls = typeof el.className === 'string' ? el.className : '';
	return ((el.tagName || '') + '.' + cls + ' data-pane=' + (el.getAttribute && el.getAttribute('data-pane')) + ' title=' + (el.title || ''));
}
/* 本插件自身的浮层/弹窗/列表 UI：绝不能当作“右侧窗格入口” */
function isPluginUI(el) {
	try {
		if (!el || !el.closest) return false;
		return !!el.closest('.tpz-ov, .tpz-action, .tpz-actions, .tpz-sec');
	} catch (e) { return false; }
}
function ensureButtonTooltip(btn) {
	try {
		if (!btn || btn.tagName !== 'BUTTON') return;
		const current = btn.getAttribute('title');
		if (current && current.trim()) return;
		let label = btn.getAttribute('aria-label') || '';
		if (!label) label = String(btn.textContent || '').replace(/\s+/g, ' ').trim();
		if (label) btn.setAttribute('title', label);
	} catch (e) {}
}
function installButtonTooltips(doc) {
	try {
		if (!doc || doc.__zbtButtonTooltips) return;
		doc.__zbtButtonTooltips = true;
		doc.addEventListener('mouseover', (e) => {
			const target = e.target;
			const btn = target && target.closest ? target.closest('button') : null;
			if (!btn || !btn.closest || !btn.closest('.tpz-ov, .tpz-sec')) return;
			ensureButtonTooltip(btn);
		}, true);
	} catch (e) {}
}
const windowHandlers = new Map();
let globalHooked = false;
let readerToolbarTimer = null;
let paneRegistered = false;
let FAV = { refresh: null };
let favSectionRegistered = false;
const docStates = new WeakMap();
let lastPopupState = null;
let sideTab = 'fav';
const docList = [];
let settingsObserver = null;

function getMainWindows() {
	try { if (Zotero && typeof Zotero.getMainWindows === 'function') return Zotero.getMainWindows(); } catch (e) {}
	return [];
}
function getPrefPanes() {
	for (const win of getMainWindows()) {
		try { if (win.Zotero && win.Zotero.PreferencePanes && typeof win.Zotero.PreferencePanes.register === 'function') return win.Zotero.PreferencePanes; } catch (e) {}
	}
	try { if (Zotero && Zotero.PreferencePanes) return Zotero.PreferencePanes; } catch (e) {}
	return null;
}
let paneRegistering = false;
let paneRegisterError = '';
// 设置面板与 Zotero 插件列表按界面语言显示名称；其他语言回退英文。
function pluginDisplayName() {
	let locale = '';
	try { locale = String((typeof Zotero !== 'undefined' && Zotero.locale) || ''); } catch (e) {}
	if (!locale) {
		try { locale = String(Services.locale.appLocaleAsBCP47 || ''); } catch (e) {}
	}
	if (!locale) {
		try { locale = String((Services.locale.requestedLocales || [])[0] || ''); } catch (e) {}
	}
	return /^zh(?:[-_]|$)/i.test(locale) ? '译读笔记' : 'TransRead Notebook';
}
async function registerPreferencePane() {
	if (paneRegistered || paneRegistering) return;
	const PP = getPrefPanes();
	if (!PP) return;
	paneRegistering = true;
	try {
		await PP.register({
			pluginID: PLUGIN_ID,
			label: pluginDisplayName(),
			src: 'preferences.xhtml',
			scripts: ['preferences.js'],
			stylesheets: ['preferences.css'],
		});
		paneRegistered = true;
		paneRegisterError = '';
		try { Services.prefs.setCharPref('extensions.zotero.bettertranslate.pane-error', ''); } catch (e) {}
		_log('设置面板已注册');
	} catch (e) {
		// register() 是异步的：失败必须记录下来，并在下次主窗口加载时重试，否则设置里会永远没有本插件页
		paneRegistered = false;
		paneRegisterError = String((e && e.message) || e);
		try { Services.prefs.setCharPref('extensions.zotero.bettertranslate.pane-error', paneRegisterError); } catch (e2) {}
		_log('registerPreferencePane 失败：' + paneRegisterError);
	} finally {
		paneRegistering = false;
	}
}

function configFilePath() {
	try { return PathUtils.join(PathUtils.profileDir, PREF_FILE_NAME); } catch (e) { return null; }
}
function readConfigFile() {
	const p = configFilePath();
	if (!p) return null;
	try { return Zotero.File.getContentsFromURL(Zotero.File.pathToFileURI(p)); } catch (e) { return null; }
}
function configBackupPath() {
	try { return PathUtils.join(PathUtils.profileDir, CONFIG_BACKUP_FILE_NAME); } catch (e) { return null; }
}
function readConfigBackup() {
	const p = configBackupPath();
	if (!p) return null;
	try { return Zotero.File.getContentsFromURL(Zotero.File.pathToFileURI(p)); } catch (e) { return null; }
}
let configPermsChecked = false;
function ensureConfigPermissions() {
	if (configPermsChecked) return;
	configPermsChecked = true;
	try {
		const p = configFilePath(); const bp = configBackupPath();
		if (p) IOUtils.setPermissions(p, 0o600).catch(() => {});
		if (bp) IOUtils.setPermissions(bp, 0o600).catch(() => {});
	} catch (e) {}
}
async function writeConfigFile(obj) {
	const p = configFilePath();
	if (!p) return;
	// 保留上一份可解析配置作为恢复点；损坏的旧文件不覆盖备份。
	try {
		const old = await IOUtils.readUTF8(p);
		if (old && old.trim()) {
			JSON.parse(old);
			const bp = configBackupPath();
			if (bp) await IOUtils.writeUTF8(bp, old);
		}
	} catch (e) {}
	try { await IOUtils.writeJSON(p, obj); } catch (e) {}
	try {
		await IOUtils.setPermissions(p, 0o600);
		const bp = configBackupPath(); if (bp) await IOUtils.setPermissions(bp, 0o600);
	} catch (e) {}
	configPermsChecked = true;
}
function setupConfigBridge(Z) {
	if (!Z || Z.__zbtCfgBridge) return;
	Z.__zbtCfgBridge = {
		file: () => { try { return favFilePath(); } catch (e) { return null; } },
		readRaw: () => {
			for (const raw of [readConfigFile(), readConfigBackup()]) {
				if (!raw) continue;
				try { if (JSON.parse(raw).ai) return raw; } catch (e) {}
			}
			return readConfigFile() || '';
		},
		writeRaw: async (json) => {
			try {
				await writeConfigFile(JSON.parse(json));
				try { Services.prefs.setCharPref(PREF_SETTINGS, JSON.stringify({ _rev: Date.now() })); } catch (e) {}
				return true;
			} catch (e) { return false; }
		},
		testAi: async (obj) => {
			try { return Object.assign({ ok: true }, await testAiConnection(obj)); }
			catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
		}
	};
}

/* 仅用于设置页「测试连接」：发一次最小非流式请求，返回耗时与最短回复。 */
async function testAiConnection(cfg) {
	const t0 = Date.now();
	const ep = resolveAiEndpoint(cfg && cfg.ai && cfg.ai.base);
	const model = String((cfg && cfg.ai && cfg.ai.model) || '').trim();
	if (!model) throw new Error('未填写 AI 模型名');
	const key = String((cfg && cfg.ai && cfg.ai.key) || '').replace(/[^\x20-\x7E]/g, '').trim();
	const headers = { 'Content-Type': 'application/json' };
	if (key) headers['Authorization'] = 'Bearer ' + key;
	const body = buildAiBody(ep.mode, model, 'ping', 'auto', 'You are a connection test. Reply with OK only.');
	const res = await httpRequest('POST', ep.url, { headers, body: JSON.stringify(body), timeout: 20000 });
	if (res.status >= 400) throw aiHttpError(res, ep.url);
	let obj = null;
	try { obj = JSON.parse(res.text); } catch (e) {}
	if (!obj) throw new Error('服务返回成功，但响应不是 JSON');
	const text = String(extractAiText(ep.mode, obj) || '').trim();
	if (!text) throw new Error('服务返回成功，但未解析到文本');
	return { ms: Date.now() - t0, text: text.slice(0, 80) };
}

function loadSettings() {
	let saved = {};
	let loadedFrom = 'file';
	let prefRaw = '';
	try { prefRaw = Services.prefs.getCharPref(PREF_SETTINGS, '') || ''; } catch (e) {}
	try { const r = readConfigFile(); if (r) { ensureConfigPermissions(); const p = JSON.parse(r) || {}; if (p.ai) saved = p; } } catch (e) {}
	if (!saved.ai) {
		loadedFrom = 'backup';
		try { const r = readConfigBackup(); if (r) { const p = JSON.parse(r) || {}; if (p.ai) saved = p; } } catch (e) {}
	}
	// 兼容旧版：只有文件与备份都不存在时，才从旧偏好键中读取完整的旧配置。
	if (!saved.ai && prefRaw) {
		loadedFrom = 'pref';
		try { const p = JSON.parse(prefRaw) || {}; if (p.ai) saved = p; } catch (e) {}
	}
	if (!saved.ai) { saved = {}; loadedFrom = 'default'; }
	const cfg = {
		ai: Object.assign({}, DEFAULT_SETTINGS.ai, saved.ai || {}),
		dict: Object.assign({}, DEFAULT_SETTINGS.dict, saved.dict || {}),
		ui: Object.assign({}, DEFAULT_SETTINGS.ui, saved.ui || {}),
		read: Object.assign({}, DEFAULT_SETTINGS.read, saved.read || {}),
		fav: Object.assign({}, DEFAULT_SETTINGS.fav, saved.fav || {}),
		pdf: Object.assign({}, DEFAULT_SETTINGS.pdf, saved.pdf || {})
	};
	cfg.schemaVersion = CONFIG_SCHEMA_VERSION;
	cfg.ui.sidePages = normalizedSidePages(cfg.ui.sidePages);
	cfg.ui.popupPages = normalizedPopupPages(cfg.ui.popupPages);
	if (!cfg.ai.keys || typeof cfg.ai.keys !== 'object') cfg.ai.keys = {};
	cfg.ai.key = cfg.ai.keys[cfg.ai.provider] || (saved.ai && saved.ai.key) || '';
	if (!cfg.dict.keys || typeof cfg.dict.keys !== 'object') cfg.dict.keys = {};
	const dP = DICT_PRESETS[cfg.dict.provider] || DICT_PRESETS.youdao;
	if (!cfg.dict.url) cfg.dict.url = dP.url;
	if (!cfg.dict.lang) cfg.dict.lang = dP.lang;
	const aP = AI_PRESETS[cfg.ai.provider] || AI_PRESETS.openai;
	if (!cfg.ai.base || !cfg.ai.base.startsWith('http')) cfg.ai.base = aP.base;
	if (!cfg.ai.model && aP.model) cfg.ai.model = aP.model;
	// 旧版内置默认地址/模型已被官方停用：仅当配置仍等于旧默认值时迁移到当前默认值
	const presetMigrated = migrateAiPreset(cfg.ai);
	if (!cfg.ai.source) cfg.ai.source = AUTO_LANG;
	if (!cfg.ai.target) cfg.ai.target = '中文';
	const promptBefore = cfg.ai.prompt, wordPromptBefore = cfg.ai.wordPrompt;
	// 旧版默认提示词自动升级为专业版（用户曾自定义过的保持不变）
	if (typeof OLD_DEFAULT_PROMPT !== 'undefined' && cfg.ai.prompt === OLD_DEFAULT_PROMPT) cfg.ai.prompt = DEFAULT_PROMPT;
	if (typeof OLD_DEFAULT_PROMPT_BOLD !== 'undefined' && cfg.ai.prompt === OLD_DEFAULT_PROMPT_BOLD) cfg.ai.prompt = DEFAULT_PROMPT;
	if (typeof LEGACY_PROMPT !== 'undefined' && cfg.ai.prompt === LEGACY_PROMPT) cfg.ai.prompt = DEFAULT_PROMPT;
	if (typeof OLD_DEFAULT_WORD_PROMPT !== 'undefined' && cfg.ai.wordPrompt === OLD_DEFAULT_WORD_PROMPT) cfg.ai.wordPrompt = DEFAULT_WORD_PROMPT;
	if (typeof LEGACY_WORD_PROMPT !== 'undefined' && cfg.ai.wordPrompt === LEGACY_WORD_PROMPT) cfg.ai.wordPrompt = DEFAULT_WORD_PROMPT;
	const prefIsMarker = prefRaw.indexOf('"_rev"') >= 0 && !/"ai"\s*:/.test(prefRaw);
	const prefNeedsCleanup = !!prefRaw && !prefIsMarker;
	const needsPersist = loadedFrom !== 'default' && (
		loadedFrom !== 'file' || saved.schemaVersion !== CONFIG_SCHEMA_VERSION ||
		cfg.ai.prompt !== promptBefore || cfg.ai.wordPrompt !== wordPromptBefore || presetMigrated || prefNeedsCleanup
	);
	if (needsPersist) {
		try { saveSettings(cfg); } catch (e) {}
	}
	return cfg;
}
function saveSettings(cfg) {
	// 配置文件是唯一主存储；偏好键只保留极小的修订号用来通知设置变更。
	// 这样不会触碰 Zotero 偏好键的字符串长度上限，也不会在 prefs.js 留下第二份明文配置。
	try {
		return writeConfigFile(cfg).then(() => {
			try { Services.prefs.setCharPref(PREF_SETTINGS, JSON.stringify({ _rev: Date.now() })); } catch (e) {}
		}).catch(() => {});
	} catch (e) { return Promise.resolve(); }
}

function currentSidePages() {
	try { return normalizedSidePages((loadSettings().ui || {}).sidePages); } catch (e) { return SIDE_PAGE_ORDER.slice(); }
}
function currentPopupPages() {
	try { return normalizedPopupPages((loadSettings().ui || {}).popupPages); } catch (e) { return POPUP_PAGE_ORDER.slice(); }
}

/* 按设置显示/隐藏弹窗页签；「翻译」页始终显示。返回当前可见页签。 */
function applyPopupTabVisibility(st) {
	const optional = currentPopupPages();
	const order = ['trans', 'compare', 'read', 'fav'];
	const visible = order.filter(k => k === 'trans' || k === 'compare' || optional.indexOf(k) >= 0);
	const allTabs = ['trans', 'read', 'fav', 'compare'];
	for (const k of allTabs) {
		const b = st && st.tabBtns && st.tabBtns[k];
		if (!b) continue;
		const on = visible.indexOf(k) >= 0;
		b.hidden = !on;
		b.classList.toggle('tpz-tab-first-visible', on && k === visible[0]);
		b.classList.toggle('tpz-tab-last-visible', on && k === visible[visible.length - 1]);
		b.classList.toggle('tpz-tab-only-visible', on && visible.length === 1);
	}
	try { if (st && st.favOpenBtn) st.favOpenBtn.hidden = currentSidePages().indexOf('fav') < 0; } catch (e) {}
	return visible;
}
function refreshOpenPopupTabs() {
	try {
		for (const doc of docList) {
			const st = docStates.get(doc);
			if (!st || !st.ovEl) continue;
			const visible = applyPopupTabVisibility(st);
			if (visible.indexOf(st.tab) < 0) setTab(st, 'trans');
		}
	} catch (e) {}
}

/* ---------------- HTTP ---------------- */
function httpRequest(method, url, { headers = {}, body = null, timeout = 60000 } = {}) {
	const clean = {};
	for (const k in headers) {
		const v = String(headers[k] || '').replace(/[^\x20-\x7E]/g, '').trim();
		if (v) clean[k] = v;
	}
	headers = clean;
	const xhr = () => new Promise((resolve, reject) => {
		try {
			const x = new XMLHttpRequest();
			x.open(method, url, true);
			x.timeout = timeout;
			for (const k in headers) { try { x.setRequestHeader(k, headers[k]); } catch (e) {} }
			x.onload = () => resolve({ status: x.status, text: x.responseText || '' });
			x.onerror = () => reject(new Error('网络错误'));
			x.ontimeout = () => reject(new Error('请求超时'));
			x.send(body);
		} catch (e) { reject(e); }
	});
	const ZH = Zotero.HTTP && typeof Zotero.HTTP.request === 'function' ? Zotero.HTTP : null;
	if (!ZH) return xhr();
	return ZH.request(method, url, { body, headers, timeout, responseType: 'text' })
		.then((res) => {
			let text = '';
			if (res) {
				if (typeof res.responseText === 'string') text = res.responseText;
				else if (typeof res.response === 'string') text = res.response;
				else if (res.response != null) { try { text = JSON.stringify(res.response); } catch (e) {} }
			}
			return { status: res ? res.status : 0, text };
		})
		.catch((e) => {
			const m = String((e && e.message) || e);
			if (/Headers|ByteString/i.test(m)) return xhr();
			// Zotero.HTTP 对非 2xx 会直接 reject（UnexpectedStatusException），这里还原成普通响应，
			// 交给调用方给出「HTTP 401 原文」这类可读错误，避免一律显示“网络错误”。
			const x = e && e.xmlhttp;
			const status = Number((e && e.status) || (x && x.status) || 0);
			if (status) {
				let text = '';
				try { text = (x && x.responseText) || ''; } catch (_) {}
				return { status, text };
			}
			throw new Error(/timeout|超时/i.test(m) ? '请求超时' : ('网络错误：' + (m || '连接失败')));
		});
}

/* ---------------- 文本判定 ---------------- */
function cleanText(s) {
	if (!s) return '';
	return String(s).replace(/\u00ad/g, '').replace(/\s+/g, ' ').replace(/\u00a0/g, ' ')
		.replace(/^[\s"'“”‘’([{]+|[\s"'“”‘’.,;:!?)\]}.]+$/g, '');
}
// 从选中文本中提取「单个单词」：允许两侧引号/括号/标点，允许连字符、撇号、缩写点，
// 兼容 PDF 断行连字符（trans- lation → translation）。不是单个单词时返回 ''。
// 含中文/日文/韩文字符的选择一律不当英文单词，交给 AI 翻译。
function extractWord(t) {
	let s = String(t == null ? '' : t).trim();
	if (!s) return '';
	if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(s)) return '';
	s = s.replace(/-\s+/g, '-');
	s = s.replace(/^[\s"'“”‘’`´()[\]{}（）【】《》〈〉「」『』<>,.;:!?、，。；：！？…~·]+/, '')
		.replace(/[\s"'“”‘’`´()[\]{}（）【】《》〈〉「」『』<>,.;:!?、，。；：！？…~·]+$/, '');
	if (!s || s.length > 45) return '';
	if (!/\p{L}/u.test(s)) return '';
	if (!/^[\p{L}\p{N}][\p{L}\p{N}'’\-.]*$/u.test(s)) return '';
	return s;
}
/* ---------------- AI 翻译 ---------------- */
const AI_SYSTEM_PROMPT = 'You are a precise academic translator. Output only the translation.';
// 逐句对照模式：要求每句译文单独一行，便于与原文逐句配对
const AI_LINE_SYSTEM_PROMPT = AI_SYSTEM_PROMPT + ' Translate sentence by sentence: output exactly one translated sentence per line, matching the source sentence count and order. Never merge or split source sentences.';
// 点词对照：让模型把选中的原文词/短语对齐到译文中的最短片段
const AI_ALIGN_SYSTEM_PROMPT = 'You are a precise bilingual word-alignment assistant. Return only a compact JSON object, no markdown, no explanation.';

// 地址解析：已填完整端点就原样用（避免把 /chat/completions 再拼一次），
// 只有填到 Base URL（/v1、/api/v3 为止）时才自动补 /chat/completions。
function resolveAiEndpoint(raw) {
	const base = String(raw || '').trim().replace(/\/+$/, '');
	if (!/^https?:\/\//i.test(base)) throw new Error('AI 接口地址无效（需以 http:// 或 https:// 开头）：' + (base || '（空）'));
	if (/\/chat\/completions$/i.test(base)) return { url: base, mode: 'chat' };
	if (/\/responses$/i.test(base)) return { url: base, mode: 'responses' };
	return { url: base + '/chat/completions', mode: 'chat' };
}

// 两套协议各用一套请求体：Responses 接口不接受 messages 字段（会 400 unknown field "messages"）
// thinking：off=关闭深度思考（最快，默认）、auto=服务商默认、on=开启（更准但更慢）
function buildAiBody(mode, model, prompt, thinking, system) {
	const sys = system || AI_SYSTEM_PROMPT;
	let body;
	if (mode === 'responses') {
		body = { model, instructions: sys, input: prompt, temperature: 0.2, stream: false };
	} else {
		body = {
			model,
			messages: [
				{ role: 'system', content: sys },
				{ role: 'user', content: prompt }
			],
			temperature: 0.2,
			stream: false
		};
	}
	if (thinking && thinking !== 'auto') body.thinking = { type: thinking === 'on' ? 'enabled' : 'disabled' };
	return body;
}

// 两套协议各有一套返回结构：Responses 的是 output[].content[].text，且通常夹带 reasoning 条目
function extractAiText(mode, obj) {
	if (!obj) return '';
	if (mode === 'responses') {
		if (typeof obj.output_text === 'string' && obj.output_text.trim()) return obj.output_text;
		const list = Array.isArray(obj.output) ? obj.output : [];
		const parts = [];
		for (const item of list) {
			if (!item || item.type !== 'message' || !Array.isArray(item.content)) continue;
			for (const c of item.content) {
				if (c && typeof c.text === 'string' && (c.type === 'output_text' || c.type === 'text')) parts.push(c.text);
			}
		}
		if (parts.join('').trim()) return parts.join('');
	}
	const ch = obj.choices && obj.choices[0];
	let out = ch && ch.message && ch.message.content;
	if (out == null && ch) out = ch.text != null ? ch.text : ch.output_text;
	if (typeof out === 'string') return out;
	if (Array.isArray(out)) return out.map(p => (p && (p.text || p.content)) || '').join('');
	return '';
}

// 非 2xx 转成可读错误：带状态码、服务商原文和真实请求端点，方便自查地址
function aiHttpError(res, endpoint) {
	let msg = '';
	try {
		const o = JSON.parse(res.text);
		const err = o && (o.error || o);
		msg = (err && (err.message || err.code)) || (o && o.message) || '';
	} catch (e) {}
	if (!msg) msg = String(res.text || '').replace(/\s+/g, ' ').slice(0, 160);
	let hint = '';
	if (res.status === 400) hint = '常见原因：模型名不对，或该地址不支持当前协议';
	else if (res.status === 401 || res.status === 403) hint = 'API Key 无效或无权访问该模型';
	else if (res.status === 404) hint = '接口地址可能不完整或路径多余，请核对：' + endpoint;
	else if (res.status === 429) hint = '触发限流，请稍后重试';
	return new Error('HTTP ' + res.status + (msg ? '：' + String(msg) : '') + (hint ? '\n（' + hint + '）' : ''));
}


// 流式增量：Responses 是 response.output_text.delta，Chat 是 choices[0].delta.content
function sseDelta(mode, ev) {
	if (!ev) return '';
	if (mode === 'responses') {
		if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') return ev.delta;
		return '';
	}
	const ch = Array.isArray(ev.choices) ? ev.choices[0] : null;
	const c = ch && ch.delta ? ch.delta.content : null;
	if (typeof c === 'string') return c;
	if (Array.isArray(c)) return c.map(p => (p && (p.text || p.content)) || '').join('');
	return '';
}

// 译文缓存：同一段文本重复选中时直接出结果（30 分钟、最多 80 条）
const AI_CACHE = new Map();
const AI_CACHE_MAX = 80;
const AI_CACHE_TTL = 30 * 60 * 1000;
// 有的服务商不认识 thinking 字段：命中一次 400 后对该端点不再发送
const aiNoThinking = new Set();

function aiCacheKey(url, model, prompt) { return url + '\u0001' + model + '\u0001' + prompt; }
function aiCacheGet(k) {
	const e = AI_CACHE.get(k);
	if (!e) return '';
	if (Date.now() - e.ts > AI_CACHE_TTL) { AI_CACHE.delete(k); return ''; }
	AI_CACHE.delete(k);
	AI_CACHE.set(k, e);
	return e.text;
}
function aiCacheSet(k, text) {
	if (!text) return;
	AI_CACHE.set(k, { text, ts: Date.now() });
	while (AI_CACHE.size > AI_CACHE_MAX) {
		const first = AI_CACHE.keys().next();
		if (first.done) break;
		AI_CACHE.delete(first.value);
	}
}
/* 点词对照的对齐结果缓存：同一句/同一译文/同一词 30 分钟内不重复请求 */
const ALIGN_CACHE = new Map();
const ALIGN_CACHE_MAX = 120;
const ALIGN_CACHE_TTL = 30 * 60 * 1000;
function alignCacheKey(src, trans, word) { return src + '\u0001' + trans + '\u0001' + word; }
function alignCacheGet(k) {
	const e = ALIGN_CACHE.get(k);
	if (!e) return undefined;
	if (Date.now() - e.ts > ALIGN_CACHE_TTL) { ALIGN_CACHE.delete(k); return undefined; }
	ALIGN_CACHE.delete(k);
	ALIGN_CACHE.set(k, e);
	return e.match;
}
function alignCacheSet(k, match) {
	ALIGN_CACHE.set(k, { match: String(match || ''), ts: Date.now() });
	while (ALIGN_CACHE.size > ALIGN_CACHE_MAX) {
		const first = ALIGN_CACHE.keys().next();
		if (first.done) break;
		ALIGN_CACHE.delete(first.value);
	}
}

async function aiPostOnce(url, headers, body) {
	const res = await httpRequest('POST', url, { headers, body: JSON.stringify(body) });
	if (res.status >= 400) throw aiHttpError(res, url);
	let obj = null;
	try { obj = JSON.parse(res.text); } catch (e) {}
	if (!obj) throw new Error('AI 返回无法解析（' + url + '）');
	return obj;
}

// 逐块读取 SSE：每收到一段就回调，让弹窗边生成边显示
async function aiStreamOnce(url, headers, body, mode, onDelta, signal) {
	if (typeof fetch !== 'function') { const e = new Error('stream unsupported'); e.code = 'NO_STREAM'; throw e; }
	const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
	if (!res.ok) {
		let text = '';
		try { text = await res.text(); } catch (e) {}
		throw aiHttpError({ status: res.status, text }, url);
	}
	if (!res.body || typeof res.body.getReader !== 'function') { const e = new Error('stream unsupported'); e.code = 'NO_STREAM'; throw e; }
	const reader = res.body.getReader();
	const dec = new TextDecoder('utf-8');
	let buf = '', acc = '';
	for (;;) {
		const step = await reader.read();
		if (step.done) break;
		buf += dec.decode(step.value, { stream: true });
		let idx;
		while ((idx = buf.indexOf('\n')) >= 0) {
			let line = buf.slice(0, idx);
			buf = buf.slice(idx + 1);
			line = line.replace(/\r$/, '').trim();
			if (!line || line.charAt(0) === ':' || line.indexOf('data:') !== 0) continue;
			const data = line.slice(5).trim();
			if (!data || data === '[DONE]') continue;
			let ev = null;
			try { ev = JSON.parse(data); } catch (e) { continue; }
			const d = sseDelta(mode, ev);
			if (d) {
				acc += d;
				try { if (onDelta) onDelta(acc); } catch (e) {}
			}
		}
	}
	return acc;
}

async function aiTranslate(text, isWord, cfg, opts) {
	opts = opts || {};
	const { url, mode } = resolveAiEndpoint(cfg.ai.base);
	if (!cfg.ai.model) throw new Error('未填写 AI 模型名');
	const tpl = isWord
		? (cfg.ai.wordPrompt && cfg.ai.wordPrompt.trim() ? cfg.ai.wordPrompt : DEFAULT_WORD_PROMPT)
		: (cfg.ai.prompt && cfg.ai.prompt.trim() ? cfg.ai.prompt : DEFAULT_PROMPT);
	const src = cfg.ai.source && cfg.ai.source !== AUTO_LANG ? cfg.ai.source : '自动检测';
	const prompt = tpl.replace(/\{source\}/g, src).replace(/\{target\}/g, cfg.ai.target || '中文')
		.replace(/\{text\}/g, text).replace(/\{word\}/g, text).trim();
	if (!prompt) throw new Error('提示词为空');
	const key = String(cfg.ai.key || '').replace(/[^\x20-\x7E]/g, '').trim();
	const headers = { 'Content-Type': 'application/json' };
	if (key) headers['Authorization'] = 'Bearer ' + key;

	// 逐句对照模式换一套 system prompt，缓存键也要区分，避免命中普通模式的整段译文
	const lineMode = !isWord && displayMode(cfg.ui && cfg.ui.display) === 'bilingual';
	const system = lineMode ? AI_LINE_SYSTEM_PROMPT : AI_SYSTEM_PROMPT;
	const cacheKey = aiCacheKey(url, cfg.ai.model, prompt + '\u0002' + system);
	const cached = aiCacheGet(cacheKey);
	if (cached) {
		if (opts.onCached) { try { opts.onCached(cached); } catch (e) {} }
		return cached;
	}

	const thinking = aiNoThinking.has(url) ? 'auto' : (cfg.ai.thinking || 'off');
	const wantStream = typeof opts.onDelta === 'function';

	const run = async (stream, th) => {
		const body = buildAiBody(mode, cfg.ai.model, prompt, th, system);
		if (stream) {
			body.stream = true;
			return await aiStreamOnce(url, headers, body, mode, opts.onDelta, opts.signal);
		}
		body.stream = false;
		return extractAiText(mode, await aiPostOnce(url, headers, body));
	};

	let out = '';
	try {
		out = await run(wantStream, thinking).catch((e) => {
			const msg = String((e && e.message) || e);
			if (e && e.code === 'NO_STREAM') return run(false, thinking);
			if (thinking !== 'auto' && /thinking|unknown field|unsupported|not supported/i.test(msg)) {
				aiNoThinking.add(url);
				return run(wantStream, 'auto');
			}
			throw e;
		});
		// 服务端忽略 stream 时返回空：退回一次性请求
		if (wantStream && !out) out = await run(false, thinking);
	} finally {
		/* 完成后不 retain 任何流句柄 */
	}
	out = String(out || '').trim().replace(/^```[\s\S]*?\n/, '').replace(/```$/, '').replace(/^['"“”]+|['"“”]+$/g, '').trim();
	if (!isWord) out = out.replace(/\*\*|__/g, '');
	if (!out) throw new Error('AI 返回为空（' + url + '）');
	aiCacheSet(cacheKey, out);
	return out;
}

/* 点词对照：解析模型返回的 {"match":"..."}，容错纯文本/围栏 JSON */
function parseAlignMatch(text, translation) {
	const raw = String(text == null ? '' : text).trim();
	let match = '';
	try {
		const o = parseJsonLoose(raw);
		if (o && typeof o === 'object') match = String(o.match || o.translation || o.text || '');
	} catch (e) {}
	if (!match) {
		const m = raw.match(/"match"\s*:\s*"([^"]*)"/i);
		if (m) match = m[1];
	}
	match = match.replace(/^["“'`]+|["”'`]+$/g, '').replace(/\*\*/g, '').trim();
	if (!match && translation) {
		const t = raw.replace(/^["“'`]+|["”'`]+$/g, '').replace(/\*\*/g, '').trim();
		if (t && t.length <= 80 && String(translation).indexOf(t) !== -1) match = t;
	}
	return match;
}
async function aiAlignWord(srcText, transText, word, cfg) {
	const ep = resolveAiEndpoint(cfg.ai.base);
	if (!cfg.ai.model) throw new Error('未填写 AI 模型名');
	const key = String(cfg.ai.key || '').replace(/[^\x20-\x7E]/g, '').trim();
	const headers = { 'Content-Type': 'application/json' };
	if (key) headers['Authorization'] = 'Bearer ' + key;
	const prompt = '原文：\n' + srcText + '\n\n译文：\n' + transText + '\n\n选中的原文词/短语：\n' + word
		+ '\n\n请找出译文中与该词/短语在当前语境下对应的最短连续片段，只返回 JSON：{"match":"译文片段"}；没有对应时返回 {"match":""}。';
	const body = buildAiBody(ep.mode, cfg.ai.model, prompt, 'auto', AI_ALIGN_SYSTEM_PROMPT);
	const res = await httpRequest('POST', ep.url, { headers, body: JSON.stringify(body), timeout: 30000 });
	if (res.status >= 400) throw aiHttpError(res, ep.url);
	let obj = null;
	try { obj = JSON.parse(res.text); } catch (e) {}
	if (!obj) throw new Error('对齐返回无法解析');
	return parseAlignMatch(extractAiText(ep.mode, obj), transText);
}

/* ---------------- 词典 ---------------- */
function parseHeaders(s) {
	const h = {};
	for (const line of String(s || '').split(/\r?\n/)) {
		const i = line.indexOf(':');
		if (i > 0) h[line.slice(0, i).trim()] = line.slice(i + 1).trim();
	}
	return h;
}
const EXAM_TAGS = '高中|初中|小学|考研|商务英语|四六级|大学英语|英语考试|中考|小升初|专业[四八]级|少儿英语|成人英语|剑桥英语|CET-?[46]|TOEFL|IELTS|GRE|GMAT|SAT|专四|专八|英语四级|英语六级';
function junkClean(l) {
	const re = new RegExp('(^|[\\s·])(' + EXAM_TAGS + ')(?=[\\s·]|$)', 'g');
	const out = String(l).replace(re, '$1').replace(/[\s·]+/g, ' ').trim();
	return { clean: out, empty: out.length < 2 };
}
// 词典条目 → Markdown 列表：词性加粗，其余做列表项，渲染后干净紧凑
function dictLinesToMd(lines) {
	const out = [];
	for (const raw of lines || []) {
		const l = String(raw || '').trim();
		if (!l) continue;
		const m = l.match(/^([a-z]{1,6}\.)\s*(.+)$/i);
		if (m) out.push('- **' + m[1] + '** ' + m[2]);
		else out.push('- ' + l);
	}
	return out.join('\n');
}
function collectDictLines(node, depth, lang, out) {
	if (!node || depth > 9) return;
	if (typeof node === 'string') {
		let l = String(node).trim().replace(/\s+/g, ' ');
		if (!l || l.length < 2 || l.length > 260) return;
		const jc = junkClean(l);
		if (jc.empty) return;
		l = jc.clean;
		const cjk = /[\u4e00-\u9fff]/.test(l);
		if (lang === 'zh' && !cjk) return;
		if (lang === 'en' && cjk) return;
		if (/^https?:/i.test(l) || /^\d+$/.test(l) || /^\/[^/]+\/$/.test(l)) return;
		if (lang === 'en' && !/\s/.test(l) && !/^(n|v|adj|adv|vt|vi|prep|conj|pron|int|num|aux|art|abbr)\.$/.test(l)) return;
		out.push(l);
		return;
	}
	if (Array.isArray(node)) { for (const x of node) collectDictLines(x, depth + 1, lang, out); return; }
	if (typeof node === 'object') {
		for (const k in node) {
			const v = node[k];
			if (k === 'i' || k === 't' || k === 'text' || k === 'definition' || k === 'translation' || k === 'shortdef') collectDictLines(v, depth + 1, lang, out);
			else if (v && typeof v === 'object') collectDictLines(v, depth + 1, lang, out);
		}
	}
}
async function getDictJSON(url, headers) {
	const res = await httpRequest('GET', url, { headers });
	if (res.status >= 400) throw new Error('HTTP ' + res.status);
	try { return JSON.parse(res.text); } catch (e) { throw new Error('返回无法解析'); }
}
async function youdaoLookup(word) {
	const q = encodeURIComponent(word);
	const urls = [
		'https://dict.youdao.com/jsonapi?q=' + q,
		'https://dict.youdao.com/suggest?num=6&ver=3.0&doctype=json&cache=false&le=en&q=' + q
	];
	let text = '', phon = null;
	for (let i = 0; i < urls.length; i++) {
		try {
			const obj = await getDictJSON(urls[i], {});
			if (i === 1) {
				const es = (obj && obj.data && obj.data.entries) || [];
				const hit = es.find(e => String(e && e.entry || '').toLowerCase() === word.toLowerCase()) || es[0];
				if (hit && hit.explain && !text) text = String(hit.explain).trim();
				continue;
			}
			const w0 = obj && obj.ec && obj.ec.word && obj.ec.word[0];
			if (w0) {
				const us = String(w0.usphone || '').trim();
				const uk = String(w0.ukphone || '').trim();
				if (us || uk) phon = { us, uk };
			}
			const lines = [];
			collectDictLines(obj && obj.ec, 0, 'zh', lines);
			const clean = [];
			const seen = new Set();
			for (const l of lines) {
				if (seen.has(l)) continue;
				seen.add(l);
				clean.push(l);
				if (clean.length >= 6) break;
			}
			if (clean.length) text = dictLinesToMd(clean);
		} catch (e) { /* try next */ }
	}
	if (!text) throw new Error('有道接口不可用');
	return { text, phon };
}
async function dictLookup(word, cfg) {
	const provider = cfg.dict.provider;
	if (provider === 'off') throw new Error('词典已关闭');
	const preset = DICT_PRESETS[provider];
	if (provider === 'youdao') return youdaoLookup(word);
	const isCustom = provider === 'custom';
	let url;
	if (preset && preset.url) {
		url = preset.url.replace(/\{word\}/g, encodeURIComponent(word));
	} else {
		url = String(cfg.dict.url || '').replace(/\{word\}/g, encodeURIComponent(word));
		if (!/^https?:\/\//i.test(url)) throw new Error('该词典需要网关地址：请在设置中填写接入 URL');
	}
	const key = (cfg.dict.keys || {})[provider] || '';
	if (/\{key\}/.test(url) && !key) throw new Error('该词典需要 API Key：请在设置中填写');
	url = url.replace(/\{key\}/g, encodeURIComponent(key));
	const obj = await getDictJSON(url, parseHeaders(cfg.dict.headers || ''));
	const lang = cfg.dict.lang || 'zh';
	const lines = [];
	const root = isCustom ? resolve(obj, cfg.dict.path) : obj;
	collectDictLines(root, 0, lang, lines);
	const clean = [];
	const seen = new Set();
	for (const l of lines) {
		if (seen.has(l)) continue;
		seen.add(l);
		clean.push(l);
		if (clean.length >= 8) break;
	}
	if (!clean.length) throw new Error('词典无结果');
	return { text: dictLinesToMd(clean), phon: null };
}
function resolve(o, path) {
	if (!path) return o;
	let c = o;
	for (const seg of String(path).split('.').map(x => x.trim()).filter(Boolean)) {
		if (c == null) return null;
		c = c[seg];
	}
	return c;
}

/* ================= PDF 译文对照（BabelDOC 本地排版引擎） ================= */
const PDF_LANG_MAP = {
	'中文': 'zh-CN', 'English': 'en', '日本語': 'ja', '한국어': 'ko', 'Français': 'fr', 'Deutsch': 'de',
	'Español': 'es', 'Português': 'pt', 'Русский': 'ru', 'Italiano': 'it', 'Nederlands': 'nl',
	'Polski': 'pl', 'Svenska': 'sv', 'Dansk': 'da', 'Norsk': 'no', 'Suomi': 'fi', 'Ελληνικά': 'el',
	'Türkçe': 'tr', 'العربية': 'ar', 'עברית': 'he', 'हिन्दी': 'hi', 'ไทย': 'th', 'Tiếng Việt': 'vi',
	'Bahasa Indonesia': 'id', 'Bahasa Melayu': 'ms', 'Українська': 'uk', 'Čeština': 'cs', 'Magyar': 'hu',
	'Română': 'ro', 'Български': 'bg', 'Српски': 'sr', 'Hrvatski': 'hr', 'Slovenčina': 'sk',
	'Slovenščina': 'sl', 'Lietuvių': 'lt', 'Latviešu': 'lv', 'Eesti': 'et', 'Íslenska': 'is',
	'Gaeilge': 'ga', 'Català': 'ca', 'فارسی': 'fa', 'اردو': 'ur', 'বাংলা': 'bn', 'සිංහල': 'si',
	'မြန်မာ': 'my', 'ខ្មែរ': 'km', 'ລາວ': 'lo', 'Монгол': 'mn', 'Қазақ': 'kk', 'Oʻzbek': 'uz',
	'Azərbaycan': 'az', 'ქართული': 'ka', 'Հայերեն': 'hy', 'isiZulu': 'zu', 'Kiswahili': 'sw',
	'Hausa': 'ha', 'Yorùbá': 'yo', 'አማርኛ': 'am', '中文(繁体)': 'zh-TW'
};
function pdfLangCode(label) {
	const k = String(label || '').trim();
	if (PDF_LANG_MAP[k]) return PDF_LANG_MAP[k];
	return /^[a-zA-Z]{2,3}(?:-[a-zA-Z]{2,4})?$/.test(k) ? k : 'en';
}
function pdfEngineBaseUrl(raw) {
	let base = String(raw || '').trim().replace(/\/+$/, '');
	if (!/^https?:\/\//i.test(base)) throw new Error('AI 接口地址无效');
	if (/\/responses$/i.test(base)) throw new Error('PDF 对照翻译暂不支持 Responses 接口，请改用 Chat Completions 地址');
	if (/\/chat\/completions$/i.test(base)) base = base.replace(/\/chat\/completions$/i, '');
	return base;
}
function pdfSourceLang(text, configured) {
	if (configured && configured !== AUTO_LANG) return pdfLangCode(configured);
	const s = String(text || '').slice(0, 50000);
	const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
	const latin = (s.match(/[A-Za-z]/g) || []).length;
	if (cjk > 50 && cjk * 4 > latin) return 'zh-CN';
	return 'en';
}
function pdfSafeFilename(name) {
	return String(name || '译文').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || '译文';
}
async function findPdfEnginePython() {
	const candidates = [];
	try { const cfg = loadSettings(); if (cfg.pdf && cfg.pdf.enginePython) candidates.push(String(cfg.pdf.enginePython)); } catch (e) {}
	let home = '';
	try { home = PathUtils.homeDir || ''; } catch (e) {}
	if (!home) { try { home = Services.dirsvc.get('Home', Ci.nsIFile).path; } catch (e) {} }
	if (home) {
		candidates.push(PathUtils.join(home, 'Zotero', 'transread-pdf-engine', 'venv', 'bin', 'python'));
		candidates.push(PathUtils.join(home, '.local', 'share', 'uv', 'tools', 'babeldoc', 'bin', 'python'));
		candidates.push(PathUtils.join(home, 'Zotero', 'transread-pdf-engine', 'venv', 'Scripts', 'python.exe'));
	}
	try { candidates.push(PathUtils.join(PathUtils.profileDir, 'transread-pdf-engine', 'venv', 'bin', 'python')); } catch (e) {}
	for (const p of candidates) {
		if (!p) continue;
		try { if (await IOUtils.exists(p)) return p; } catch (e) {}
	}
	throw new Error('未找到 PDF 排版翻译引擎（BabelDOC）。请安装到 ~/Zotero/transread-pdf-engine/venv，或在插件配置中设置 pdf.enginePython。');
}
function pdfTextModelFromData(data) {
	let text = '';
	const chars = [];
	const items = (data && Array.isArray(data.items)) ? data.items : [];
	for (const it of items) {
		const str = String((it && it.t) || '');
		const x = Number(it && it.x) || 0;
		const y = Number(it && it.y) || 0;
		const w = Number(it && it.w) || 0;
		const h = Number(it && it.h) || 0;
		const n = str.length;
		for (let k = 0; k < n; k++) {
			const cw = n ? w / n : 0;
			chars.push({ ch: str[k], box: { x: x + cw * k, y, w: cw, h } });
			text += str[k];
		}
		if (it && it.eol) {
			chars.push({ ch: '\n', box: null });
			text += '\n';
		}
	}
	return { text, chars };
}
function pdfLocateMatch(text, match) {
	const full = String(text || '');
	const needle = String(match || '').trim();
	if (!needle) return null;
	const norm = (s, stripSpaces) => {
		let out = '', map = [];
		for (let i = 0; i < s.length; i++) {
			const ch = s[i];
			if (/\s/.test(ch)) {
				if (!stripSpaces && !out.endsWith(' ')) { out += ' '; map.push(i); }
				continue;
			}
			out += ch;
			map.push(i);
		}
		return { out, map };
	};
	let a = norm(full, false), b = norm(needle, false);
	let idx = a.out.indexOf(b.out);
	if (idx < 0) { a = norm(full, true); b = norm(needle, true); idx = a.out.indexOf(b.out); }
	if (idx < 0 || !b.out.length) return null;
	return [a.map[idx], a.map[idx + b.out.length - 1]];
}
const PDF_PAGE_LAYOUT_CACHE = new WeakMap();
function pdfPageLayout(model) {
	if (!model || !Array.isArray(model.chars)) return { lines: [], paras: [], charPara: [] };
	const cached = PDF_PAGE_LAYOUT_CACHE.get(model);
	if (cached) return cached;
	const points = [];
	const hs = [], ws = [];
	for (let i = 0; i < model.chars.length; i++) {
		const c = model.chars[i];
		const b = c && c.box;
		if (!b || !isFinite(b.x) || !isFinite(b.y) || !isFinite(b.w) || !isFinite(b.h) || !(b.w > 0) || !(b.h > 0)) continue;
		points.push({ i, x: b.x, x1: b.x + b.w, y: b.y, y1: b.y + b.h, yc: b.y + b.h / 2, h: b.h, ch: c.ch });
		if (c.ch && !/\s/.test(c.ch)) { hs.push(b.h); ws.push(b.w); }
	}
	if (!points.length) {
		const empty = { lines: [], paras: [], charPara: [] };
		PDF_PAGE_LAYOUT_CACHE.set(model, empty);
		return empty;
	}
	const median = (a) => { a.sort((x, y) => x - y); return a[Math.floor(a.length / 2)] || 0; };
	const medianH = median(hs) || median(points.map(p => p.h)) || 0.015;
	const medianW = median(ws) || median(points.map(p => p.x1 - p.x)) || 0.005;
	const rowTol = Math.max(0.0028, medianH * 0.42);
	points.sort((a, b) => (a.yc - b.yc) || (a.x - b.x));
	const rows = [];
	for (const p of points) {
		let row = rows[rows.length - 1];
		if (!row || p.yc - row.yc > rowTol) {
			row = { yc: p.yc, points: [] };
			rows.push(row);
		}
		row.points.push(p);
	}
	const xGap = Math.max(0.018, medianW * 3.2);
	const lines = [];
	for (const row of rows) {
		row.points.sort((a, b) => a.x - b.x);
		let cur = null, lastX = -1;
		for (const p of row.points) {
			if (cur && p.x - lastX > xGap) { lines.push(cur); cur = null; }
			if (!cur) {
				cur = { x0: p.x, x1: p.x1, y0: p.y, y1: p.y1, h: p.h, chars: [p.i] };
			} else {
				cur.x0 = Math.min(cur.x0, p.x);
				cur.x1 = Math.max(cur.x1, p.x1);
				cur.y0 = Math.min(cur.y0, p.y);
				cur.y1 = Math.max(cur.y1, p.y1);
				cur.h = Math.max(cur.h || 0, p.h);
				cur.chars.push(p.i);
			}
			lastX = Math.max(lastX, p.x1);
		}
		if (cur) lines.push(cur);
	}
	lines.sort((a, b) => (a.y0 - b.y0) || (a.x0 - b.x0));
	const paras = [];
	const maxGap = Math.max(0.005, medianH * 0.35);
	for (const line of lines) {
		const lw = Math.max(1e-6, line.x1 - line.x0);
		let best = null;
		for (const p of paras) {
			const pw = Math.max(1e-6, p.x1 - p.x0);
			const xov = Math.max(0, Math.min(line.x1, p.x1) - Math.max(line.x0, p.x0));
			if (xov <= 0 || xov / Math.min(lw, pw) < 0.3) continue;
			const gap = line.y0 - p.y1;
			if (gap < -medianH * 0.6 || gap > maxGap) continue;
			if (line.x0 - (p.baseX0 != null ? p.baseX0 : p.x0) > 0.012) continue;
			const lineH = Math.max(1e-6, line.h || (line.y1 - line.y0));
			const prevH = Math.max(1e-6, p.lastH || lineH);
			if (lineH / prevH > 1.32 || prevH / lineH > 1.32) continue;
			const score = Math.abs(gap) - xov / Math.max(lw, pw) * 0.001;
			if (!best || score < best.score) best = { score, p };
		}
		if (best) {
			const p = best.p;
			p.lines.push(line);
			p.x0 = Math.min(p.x0, line.x0);
			p.x1 = Math.max(p.x1, line.x1);
			p.y0 = Math.min(p.y0, line.y0);
			p.y1 = Math.max(p.y1, line.y1);
			p.baseX0 = Math.min(p.baseX0 != null ? p.baseX0 : p.x0, line.x0);
			p.lastH = line.h || (line.y1 - line.y0);
			for (const i of line.chars) p.chars.push(i);
		} else {
			paras.push({ x0: line.x0, x1: line.x1, y0: line.y0, y1: line.y1, baseX0: line.x0, lastH: line.h || (line.y1 - line.y0), lines: [line], chars: line.chars.slice() });
		}
	}
	const charPara = new Array(model.chars.length).fill(-1);
	for (let pi = 0; pi < paras.length; pi++) {
		const p = paras[pi];
		p.chars.sort((a, b) => a - b);
		p.text = p.chars.map(i => model.chars[i].ch || '').join('');
		p.solidCount = 0;
		for (let k = 0; k < p.text.length; k++) if (!/\s/.test(p.text[k])) p.solidCount++;
		for (const i of p.chars) charPara[i] = pi;
	}
	const out = { lines, paras, charPara };
	PDF_PAGE_LAYOUT_CACHE.set(model, out);
	return out;
}
function pdfSentenceRanges(text) {
	const raw = String(text || '');
	const parts = splitSentences(raw);
	const fallback = [{ start: 0, end: Math.max(0, raw.length - 1), text: raw }];
	if (parts.length <= 1) return fallback;
	let compact = '';
	const map = [];
	for (let i = 0; i < raw.length; i++) {
		if (!/\s/.test(raw[i])) { compact += raw[i]; map.push(i); }
	}
	const out = [];
	let cursor = 0;
	for (const part of parts) {
		const target = String(part || '').replace(/\s+/g, '');
		if (!target) continue;
		let at = compact.indexOf(target, cursor);
		if (at < 0) at = compact.indexOf(target.slice(0, Math.min(16, target.length)), cursor);
		if (at < 0) continue;
		const end = Math.min(compact.length - 1, at + target.length - 1);
		out.push({ start: map[at], end: map[end], text: part });
		cursor = at + target.length;
	}
	return out.length ? out : fallback;
}
function pdfSentenceGeometry(model, para) {
	const ranges = pdfSentenceRanges(para.text);
	const out = [];
	for (const r of ranges) {
		const a = Math.max(0, Math.min(para.chars.length - 1, r.start));
		const b = Math.max(a, Math.min(para.chars.length - 1, r.end));
		let y0 = Infinity, y1 = -Infinity, hit = false;
		for (let k = a; k <= b; k++) {
			const c = model.chars[para.chars[k]];
			const box = c && c.box;
			if (!box) continue;
			hit = true;
			y0 = Math.min(y0, box.y);
			y1 = Math.max(y1, box.y + box.h);
		}
		if (!hit) continue;
		out.push({ start: para.chars[a], end: para.chars[b], y0, y1, h: Math.max(1e-6, y1 - y0) });
	}
	return out;
}
function pdfMatchingTargetParas(layout, para) {
	const sw = Math.max(1e-6, para.x1 - para.x0);
	const sh = Math.max(1e-6, para.y1 - para.y0);
	const out = [];
	for (const p of layout.paras) {
		const pw = Math.max(1e-6, p.x1 - p.x0);
		const ph = Math.max(1e-6, p.y1 - p.y0);
		const xov = Math.min(p.x1, para.x1) - Math.max(p.x0, para.x0);
		if (xov <= 0 || xov / Math.min(pw, sw) < 0.2) continue;
		const yov = Math.min(p.y1, para.y1) - Math.max(p.y0, para.y0);
		if (yov < Math.max(0.001, Math.min(ph, sh) * 0.2)) continue;
		out.push(p);
	}
	if (out.length) return out.sort((a, b) => a.y0 - b.y0);
	let best = null;
	const mid = (para.y0 + para.y1) / 2;
	for (const p of layout.paras) {
		const pw = Math.max(1e-6, p.x1 - p.x0);
		const xov = Math.min(p.x1, para.x1) - Math.max(p.x0, para.x0);
		if (xov <= 0 || xov / Math.min(pw, sw) < 0.2) continue;
		const dist = Math.abs((p.y0 + p.y1) / 2 - mid);
		if (!best || dist < best.dist) best = { dist, p };
	}
	return best ? [best.p] : [];
}
function pdfTargetSentences(model, paras) {
	const out = [];
	for (const p of paras) for (const s of pdfSentenceGeometry(model, p)) out.push(s);
	return out.sort((a, b) => (a.y0 - b.y0) || (a.start - b.start));
}
function pdfLocalAlignSelection(srcModel, start, end, dstModel) {
	if (!srcModel || !dstModel || !(start >= 0) || !(end >= 0)) return null;
	if (start > end) { const t = start; start = end; end = t; }
	const sl = pdfPageLayout(srcModel);
	const dl = pdfPageLayout(dstModel);
	const max = Math.min(srcModel.chars.length - 1, end);
	const ids = [];
	const seen = new Set();
	for (let i = Math.max(0, start); i <= max; i++) {
		const pi = sl.charPara[i];
		if (pi >= 0 && !seen.has(pi)) { seen.add(pi); ids.push(pi); }
	}
	let lo = Infinity, hi = -1;
	for (const pi of ids) {
		const para = sl.paras[pi];
		const positions = [];
		let selectedSolid = 0;
		for (let k = 0; k < para.chars.length; k++) {
			const idx = para.chars[k];
			if (idx < start || idx > end) continue;
			positions.push(k);
			if (!/\s/.test(para.text[k] || '')) selectedSolid++;
		}
		if (!positions.length) continue;
		const dstParas = pdfMatchingTargetParas(dl, para);
		if (!dstParas.length) continue;
		const dstChars = [];
		for (const p of dstParas) for (const idx of p.chars) dstChars.push(idx);
		dstChars.sort((a, b) => a - b);
		if (!dstChars.length) continue;
		if (selectedSolid / Math.max(1, para.solidCount) >= 0.82) {
			lo = Math.min(lo, dstChars[0]);
			hi = Math.max(hi, dstChars[dstChars.length - 1]);
			continue;
		}
		const srcSents = pdfSentenceRanges(para.text);
		const dstSents = pdfTargetSentences(dstModel, dstParas);
		if (!srcSents.length || !dstSents.length) {
			lo = Math.min(lo, dstChars[0]);
			hi = Math.max(hi, dstChars[dstChars.length - 1]);
			continue;
		}
		const s0 = positions[0], s1 = positions[positions.length - 1];
		let si = [];
		for (let k = 0; k < srcSents.length; k++) if (srcSents[k].end >= s0 && srcSents[k].start <= s1) si.push(k);
		if (!si.length) {
			const mid = (s0 + s1) / 2;
			let bi = 0, bd = Infinity;
			for (let k = 0; k < srcSents.length; k++) {
				const d = mid < srcSents[k].start ? srcSents[k].start - mid : (mid > srcSents[k].end ? mid - srcSents[k].end : 0);
				if (d < bd) { bd = d; bi = k; }
			}
			si = [bi];
		}
		let t0 = 0, t1 = dstSents.length - 1;
		if (srcSents.length === dstSents.length) {
			t0 = Math.max(0, Math.min(dstSents.length - 1, si[0]));
			t1 = Math.max(t0, Math.min(dstSents.length - 1, si[si.length - 1]));
		} else {
			const dstText = dstChars.map(idx => (dstModel.chars[idx] && dstModel.chars[idx].ch) || '').join('');
			const srcLen = Math.max(1, para.text.length), dstLen = Math.max(1, dstText.length);
			const p0 = s0 / srcLen * dstLen;
			const p1 = Math.max(p0, (s1 + 1) / srcLen * dstLen - 1);
			const offsets = new Map();
			for (let off = 0; off < dstChars.length; off++) offsets.set(dstChars[off], off);
			const ds = dstSents.map(s => ({ start: offsets.get(s.start), end: offsets.get(s.end) }));
			let ti = [];
			for (let k = 0; k < ds.length; k++) if (ds[k].end != null && ds[k].start != null && ds[k].end >= p0 && ds[k].start <= p1) ti.push(k);
			if (!ti.length) {
				const mid = (p0 + p1) / 2;
				let bi = 0, bd = Infinity;
				for (let k = 0; k < ds.length; k++) {
					if (ds[k].start == null || ds[k].end == null) continue;
					const d = mid < ds[k].start ? ds[k].start - mid : (mid > ds[k].end ? mid - ds[k].end : 0);
					if (d < bd) { bd = d; bi = k; }
				}
				ti = [bi];
			}
			t0 = ti[0];
			t1 = ti[ti.length - 1];
		}
		const a = dstSents[Math.max(0, Math.min(dstSents.length - 1, t0))].start;
		const b = dstSents[Math.max(0, Math.min(dstSents.length - 1, t1))].end;
		lo = Math.min(lo, a, b);
		hi = Math.max(hi, a, b);
	}
	return hi >= lo ? [lo, hi] : null;
}
function pdfNativeMainWindow(st) {
	try {
		const readerWindow = st && st.doc && st.doc.defaultView;
		if (readerWindow) {
			const e = Services.wm.getEnumerator('navigator:browser');
			while (e.hasMoreElements()) {
				const w = e.getNext();
				try {
					for (const b of w.document.querySelectorAll('browser')) {
						try { if (b.contentWindow === readerWindow) return w; } catch (e2) {}
					}
				} catch (e2) {}
			}
		}
	} catch (e) {}
	try {
		const w = Services.wm.getMostRecentWindow('navigator:browser');
		if (w && w.document && w.document.createXULElement) return w;
	} catch (e) {}
	try {
		const w = Zotero.getMainWindow();
		if (w && w.document && w.document.createXULElement) return w;
	} catch (e) {}
	throw new Error('未找到 Zotero 主窗口');
}
async function pdfWaitNativeFrame(frame) {
	const start = Date.now();
	while (Date.now() - start < 20000) {
		try {
			const w = frame.contentWindow;
			if (w && w.wrappedJSObject && w.wrappedJSObject.createReader) return w;
		} catch (e) {}
		await Zotero.Promise.delay(50);
	}
	throw new Error('Zotero 原生阅读器加载超时');
}
function pdfNativeReaderView(reader) {
	if (!reader) return null;
	try {
		const inst = reader._internalReader;
		const view = inst && inst._primaryView;
		const win = view && view._iframeWindow;
		if (!win) return null;
		return { inst, view, win, w: win.wrappedJSObject || win };
	} catch (e) { return null; }
}
function pdfNativeTextHelperForReader(reader) {
	const view = pdfNativeReaderView(reader);
	if (!view) throw new Error('Zotero 原生阅读器尚未就绪');
	const w = view.w;
	if (!w.__zbtNativeText) {
		const code = '(function(page) {' +
			'return page.getTextContent().then(function(tc) {' +
			'var lib = window.pdfjsLib;' +
			'var vp = page.getViewport({scale: 1});' +
			'var items = [];' +
			'for (var i = 0; i < tc.items.length; i++) {' +
			'var it = tc.items[i];' +
			'var str = (typeof it.str === "string") ? it.str : "";' +
			'if (!str.length) { if (it.hasEOL) items.push({t:"",x:0,y:0,w:0,h:0,eol:true}); continue; }' +
			'var tx = lib.Util.transform(vp.transform, it.transform);' +
			'var fh = Math.hypot(tx[2], tx[3]);' +
			'var left = tx[4];' +
			'var top = tx[5] - fh;' +
			'var wdt = it.width || 0;' +
			'items.push({t:str, x:left / vp.width, y:top / vp.height, w:wdt / vp.width, h:fh / vp.height, eol:!!it.hasEOL});' +
			'}' +
			'return JSON.stringify({width: vp.width, height: vp.height, items: items});' +
			'});' +
			'})';
		w.__zbtNativeText = w.eval(code);
	}
	return w.__zbtNativeText;
}
async function pdfNativePageTextModel(st, side, pageNo) {
	const cmp = st && st._cmp;
	if (!cmp) throw new Error('对照页未初始化');
	const reader = side === 'L' ? cmp.origReader : cmp.transReader;
	if (!reader) throw new Error('PDF 阅读器尚未加载');
	const cacheKey = 'textCache' + side;
	if (!cmp[cacheKey]) cmp[cacheKey] = new Map();
	if (cmp[cacheKey].has(pageNo)) return cmp[cacheKey].get(pageNo);
	const p = (async () => {
		const view = pdfNativeReaderView(reader);
		if (!view) throw new Error('Zotero 原生阅读器尚未就绪');
		const w = view.w;
		const pdfDoc = w.PDFViewerApplication && w.PDFViewerApplication.pdfDocument;
		if (!pdfDoc) throw new Error('PDF 文档尚未加载');
		const rawPage = await pdfDoc.getPage(pageNo);
		const page = (rawPage && rawPage.wrappedJSObject) ? rawPage.wrappedJSObject : rawPage;
		const helper = pdfNativeTextHelperForReader(reader);
		const json = await helper(page);
		if (st._cmp !== cmp) throw new Error('PDF 已更新');
		const model = pdfTextModelFromData(JSON.parse(json));
		pdfPageLayout(model);
		return model;
	})();
	cmp[cacheKey].set(pageNo, p);
	p.then((model) => { p._model = model; }).catch(() => {});
	try { return await p; } catch (e) { cmp[cacheKey].delete(pageNo); throw e; }
}
function pdfNativeReadyPageTextModel(cmp, side, pageNo) {
	const cache = cmp && cmp['textCache' + side];
	const p = cache && cache.get(pageNo);
	return p && p._model ? p._model : null;
}
async function pdfPrefetchNativePage(st, pageNo) {
	const cmp = st && st._cmp;
	if (!cmp || !cmp.origReader || !cmp.transReader) return false;
	const n = Number(pageNo) || 1;
	await Promise.allSettled([
		pdfNativePageTextModel(st, 'L', n),
		pdfNativePageTextModel(st, 'R', n)
	]);
	return true;
}
function pdfNativeInjectHighlightStyle(reader) {
	const view = pdfNativeReaderView(reader);
	if (!view) return null;
	const doc = view.win.document;
	if (doc.getElementById('tpz-native-hl-style')) return doc;
	const style = doc.createElement('style');
	style.id = 'tpz-native-hl-style';
	style.textContent = '.tpz-native-hl { position:absolute; inset:0; pointer-events:none; overflow:hidden; z-index:4; }' +
		'.tpz-native-hlrect { position:absolute; background:rgba(64,114,229,.26); border-radius:2px; pointer-events:none; }' +
		'.tpz-native-hlrect.is-target { background:rgba(64,114,229,.4); }';
	(doc.head || doc.documentElement).appendChild(style);
	return doc;
}
function pdfNativePageElement(reader, pageNo) {
	const view = pdfNativeReaderView(reader);
	if (!view) return null;
	const doc = view.win.document;
	return doc.querySelector('.page[data-page-number="' + pageNo + '"]') ||
		doc.querySelector('.page[data-page="' + pageNo + '"]');
}
function pdfNativeClearHighlightVisuals(reader) {
	const view = pdfNativeReaderView(reader);
	if (!view) return;
	try { view.win.document.querySelectorAll('.tpz-native-hl').forEach(el => el.remove()); } catch (e) {}
}
function pdfNativeClearCompareSelection(st) {
	const cmp = st && st._cmp;
	if (!cmp) return false;
	let had = false;
	cmp.selSeq = (cmp.selSeq || 0) + 1;
	cmp._lastSelText = '';
	cmp._lastSelAt = 0;
	for (const side of ['L', 'R']) {
		const timerKey = '_selTimer' + side;
		if (cmp[timerKey]) { try { clearTimeout(cmp[timerKey]); } catch (e) {} cmp[timerKey] = 0; }
		const reader = side === 'L' ? cmp.origReader : cmp.transReader;
		if (cmp['hl' + side]) had = true;
		cmp['hl' + side] = null;
		if (!reader) continue;
		try {
			const view = pdfNativeReaderView(reader);
			const sel = view && view.win && view.win.getSelection ? view.win.getSelection() : null;
			if (sel && (sel.rangeCount || !sel.isCollapsed)) { sel.removeAllRanges(); had = true; }
		} catch (e) {}
		try { pdfNativeClearHighlightVisuals(reader); } catch (e) {}
	}
	return had;
}
function pdfNativeDrawHighlights(st, side, pageNo, model, start, end, cls) {
	const cmp = st && st._cmp;
	if (!cmp || !model || start < 0 || end < 0) return false;
	const reader = side === 'L' ? cmp.origReader : cmp.transReader;
	if (!reader) return false;
	if (start > end) { const t = start; start = end; end = t; }
	cmp['hl' + side] = { pageNo, model, start, end, cls: cls || 'is-source' };
	pdfNativeClearHighlightVisuals(reader);
	const pageEl = pdfNativePageElement(reader, pageNo);
	const doc = pageEl && pdfNativeInjectHighlightStyle(reader);
	if (!pageEl || !doc) return false;
	const layer = doc.createElement('div');
	layer.className = 'tpz-native-hl';
	const blocks = [];
	let cur = null;
	const flush = () => { if (cur) { blocks.push(cur); cur = null; } };
	for (let i = start; i <= end; i++) {
		const ch = model.chars[i];
		const b = ch && ch.box;
		if (!b) { flush(); continue; }
		if (cur && Math.abs(cur.y - b.y) < 0.006 && b.x <= cur.x + cur.w + 0.03 && b.x >= cur.x - 0.005) {
			cur.w = Math.max(cur.w, b.x + b.w - cur.x);
			cur.h = Math.max(cur.h, b.h);
		} else {
			flush();
			cur = { x: b.x, y: b.y, w: b.w, h: b.h };
		}
	}
	flush();
	for (const b of blocks) {
		const d = doc.createElement('div');
		d.className = 'tpz-native-hlrect ' + (cls || 'is-source');
		d.style.left = (b.x * 100) + '%';
		d.style.top = (b.y * 100) + '%';
		d.style.width = (b.w * 100) + '%';
		d.style.height = (b.h * 100) + '%';
		layer.appendChild(d);
	}
	pageEl.appendChild(layer);
	return true;
}
function pdfNativePage(reader) {
	const view = pdfNativeReaderView(reader);
	const viewer = view && view.w.PDFViewerApplication && view.w.PDFViewerApplication.pdfViewer;
	return viewer ? Number(viewer.currentPageNumber) || 0 : 0;
}
function pdfNativeGoToPage(reader, pageNo) {
	const view = pdfNativeReaderView(reader);
	if (!view) return false;
	const app = view.w.PDFViewerApplication;
	const viewer = app && app.pdfViewer;
	const n = Number(pageNo) || 1;
	try {
		if (viewer) {
			const target = Math.max(1, Math.min(Number(viewer.pagesCount) || 1, n));
			if (Number(viewer.currentPageNumber) !== target) viewer.currentPageNumber = target;
			return true;
		}
	} catch (e) {}
	try {
		if (reader && typeof reader.navigate === 'function') {
			reader.navigate({ pageIndex: Math.max(0, n - 1) });
			return true;
		}
	} catch (e) {}
	return false;
}
async function pdfNativeEnsurePage(st, side, pageNo) {
	const cmp = st && st._cmp;
	if (!cmp) return null;
	const reader = side === 'L' ? cmp.origReader : cmp.transReader;
	if (!reader) return null;
	pdfNativeGoToPage(reader, pageNo);
	const start = Date.now();
	while (Date.now() - start < 2500) {
		const el = pdfNativePageElement(reader, pageNo);
		if (el) return el;
		await Zotero.Promise.delay(40);
	}
	return pdfNativePageElement(reader, pageNo);
}
function pdfNativeOnPageChange(st, side, pageNo) {
	const cmp = st && st._cmp;
	if (!cmp || !pageNo) return;
	const other = side === 'L' ? cmp.transReader : cmp.origReader;
	if (!other) return;
	const now = Date.now();
	if (cmp._pageSync && cmp._pageSync.side !== side && now - cmp._pageSync.t < 450) return;
	cmp._pageSync = { side, page: pageNo, t: now };
	if (pdfNativePage(other) !== pageNo) pdfNativeGoToPage(other, pageNo);
	try { pdfPrefetchNativePage(st, pageNo).catch(() => {}); } catch (e) {}
}
async function pdfNativeHandleSelection(st, side, pageNo, text) {
	const cmp = st && st._cmp;
	if (!cmp) return;
	const otherSide = side === 'L' ? 'R' : 'L';
	const selectedReader = side === 'L' ? cmp.origReader : cmp.transReader;
	const otherReader = side === 'L' ? cmp.transReader : cmp.origReader;
	if (!selectedReader || !otherReader) return;
	const now = Date.now();
	const key = side + '\u0001' + pageNo + '\u0001' + text;
	if (cmp._lastSelText === key && now - (cmp._lastSelAt || 0) < 600) return;
	cmp._lastSelText = key;
	cmp._lastSelAt = now;
	const seq = ++cmp.selSeq;
	const selected = String(text || '').replace(/\s+/g, ' ').trim();
	if (!selected) return;
	const selectedReady = pdfNativeReadyPageTextModel(cmp, side, pageNo);
	const otherReady = pdfNativeReadyPageTextModel(cmp, otherSide, pageNo);
	if (selectedReady && otherReady) {
		pdfNativeRenderLocalSelection(st, side, pageNo, selected, selectedReady, otherSide, otherReady);
		return;
	}
	let selectedModel = null, otherModel = null;
	try {
		const got = await Promise.all([
			pdfNativePageTextModel(st, side, pageNo),
			pdfNativePageTextModel(st, otherSide, pageNo)
		]);
		selectedModel = got[0];
		otherModel = got[1];
	} catch (e) {
		_log('pdf-align: ' + ((e && e.message) || e));
		return;
	}
	if (st._cmp !== cmp || cmp.selSeq !== seq) return;
	if (!pdfNativePageElement(otherReader, pageNo)) {
		try { pdfNativeGoToPage(otherReader, pageNo); } catch (e) {}
		await pdfNativeEnsurePage(st, otherSide, pageNo);
	}
	if (st._cmp !== cmp || cmp.selSeq !== seq) return;
	pdfNativeRenderLocalSelection(st, side, pageNo, selected, selectedModel, otherSide, otherModel);
}
function pdfNativeRenderLocalSelection(st, side, pageNo, selected, selectedModel, otherSide, otherModel) {
	const cmp = st && st._cmp;
	if (!cmp || !selectedModel || !otherModel) return false;
	const selectedRange = pdfLocateMatch(selectedModel.text, selected);
	if (!selectedRange) {
		try { flash(st, '未找到对应片段'); } catch (e) {}
		return false;
	}
	pdfNativeDrawHighlights(st, side, pageNo, selectedModel, selectedRange[0], selectedRange[1], 'is-source');
	const otherReader = side === 'L' ? cmp.transReader : cmp.origReader;
	if (!otherReader) return false;
	const range = pdfLocalAlignSelection(selectedModel, selectedRange[0], selectedRange[1], otherModel);
	if (!range) {
		try { flash(st, '未找到对应片段'); } catch (e) {}
		return false;
	}
	try { if (pdfNativePage(otherReader) !== pageNo) pdfNativeGoToPage(otherReader, pageNo); } catch (e) {}
	return pdfNativeDrawHighlights(st, otherSide, pageNo, otherModel, range[0], range[1], 'is-target');
}
function pdfNativeAttachHooks(st, side, reader) {
	const cmp = st && st._cmp;
	if (!cmp || !reader) return;
	const view = pdfNativeReaderView(reader);
	if (!view) return;
	const app = view.w.PDFViewerApplication;
	const win = view.win;
	const doc = win.document;
	if (cmp.hookCleanup && cmp.hookCleanup[side]) {
		for (const fn of cmp.hookCleanup[side].splice(0)) { try { fn(); } catch (e) {} }
	}
	if (!cmp.hookCleanup) cmp.hookCleanup = { L: [], R: [] };
	if (!cmp.hookCleanup[side]) cmp.hookCleanup[side] = [];
	const timerKey = '_selTimer' + side;
	const checkSelection = () => {
		if (st._cmp !== cmp || !st.ovVisible || st.tab !== 'compare') return;
		const otherReader = side === 'L' ? cmp.transReader : cmp.origReader;
		if (!otherReader) return;
		let sel = null;
		try { sel = win.getSelection(); } catch (e) { return; }
		if (!sel || sel.isCollapsed || !sel.rangeCount) return;
		let range = null;
		try { range = sel.getRangeAt(0); } catch (e) { return; }
		let node = range.startContainer;
		if (node && node.nodeType === 3) node = node.parentElement;
		if (!node || !node.closest || !node.closest('.textLayer')) return;
		const text = String(sel).replace(/\s+/g, ' ').trim();
		if (!text) return;
		try {
			const tool = reader._internalReader && reader._internalReader._state && reader._internalReader._state.tool;
			const tt = tool && (tool.type || tool);
			if (tt && tt !== 'pointer' && tt !== 'hand') return;
		} catch (e) {}
		const pageEl = node.closest('.page');
		const pageNo = Number(pageEl && (pageEl.getAttribute('data-page-number') || (pageEl.dataset && pageEl.dataset.pageNumber))) || 1;
		pdfNativeHandleSelection(st, side, pageNo, text).catch(e => { try { logErr('pdf-align', e); } catch (e2) {} });
	};
	const schedule = (ev) => {
		if (ev && ev.type === 'mouseup' && ev.button !== 0) return;
		if (ev && ev.target && ev.target.closest && !ev.target.closest('.textLayer')) return;
		if (cmp[timerKey]) { clearTimeout(cmp[timerKey]); cmp[timerKey] = 0; }
		checkSelection();
	};
	const cancelSelection = (ev) => {
		if (ev && ev.button !== 0) return;
		if (st._cmp !== cmp || !st.ovVisible || st.tab !== 'compare') return;
		try { pdfNativeClearCompareSelection(st); } catch (e) {}
	};
	doc.addEventListener('mouseup', schedule, true);
	doc.addEventListener('keyup', schedule, true);
	doc.addEventListener('pointerdown', cancelSelection, true);
	cmp.hookCleanup[side].push(() => {
		try { doc.removeEventListener('mouseup', schedule, true); } catch (e) {}
		try { doc.removeEventListener('keyup', schedule, true); } catch (e) {}
		try { doc.removeEventListener('pointerdown', cancelSelection, true); } catch (e) {}
		if (cmp[timerKey]) { clearTimeout(cmp[timerKey]); cmp[timerKey] = 0; }
	});
	if (app && app.eventBus) {
		const onView = (ev) => {
			try {
				const p = (ev && ev.location && ev.location.pageNumber) || Number(app.pdfViewer.currentPageNumber) || 0;
				if (p) pdfNativeOnPageChange(st, side, p);
			} catch (e) {}
		};
		const onRendered = (ev) => {
			const p = Number(ev && ev.pageNumber) || 0;
			if (!p) return;
			const spec = cmp['hl' + side];
			if (spec && spec.pageNo === p) {
				pdfNativeDrawHighlights(st, side, p, spec.model, spec.start, spec.end, spec.cls);
			}
		};
		app.eventBus.on('updateviewarea', onView);
		app.eventBus.on('pagerendered', onRendered);
		cmp.hookCleanup[side].push(() => {
			try { app.eventBus.off('updateviewarea', onView); } catch (e) {}
			try { app.eventBus.off('pagerendered', onRendered); } catch (e) {}
		});
	}
}
function pdfNativeCompactToolbar(reader) {
	const uiWin = reader && reader._iframeWindow;
	const doc = uiWin && uiWin.document;
	if (!doc || !doc.documentElement) return;
	if (doc.getElementById('tpz-compact-toolbar-style')) return;
	const style = doc.createElement('style');
	style.id = 'tpz-compact-toolbar-style';
	style.textContent = '.toolbar { height:28.7px !important; min-height:28.7px !important; padding-inline:5.6px 2.8px; }' +
		'.toolbar .start, .toolbar .center, .toolbar .end { zoom:0.7; }' +
		'#split-view, .split-view { top:28.7px !important; }' +
		'#sidebarContainer { top:28.7px !important; }' +
		'.sidebar-resizer { top:28.7px !important; }';
	(doc.head || doc.documentElement).appendChild(style);
}
function pdfNativeDestroyReader(reader, frame) {
	try {
		const view = pdfNativeReaderView(reader);
		const inst = view && view.inst;
		if (inst && typeof inst.destroy === 'function') inst.destroy();
	} catch (e) {}
	try { if (reader && typeof reader.uninit === 'function') reader.uninit(); } catch (e) {}
	try { if (frame && frame.remove) frame.remove(); } catch (e) {}
}
function pdfDisposeCompare(cmp) {
	if (!cmp) return;
	try { pdfDropHistoryMenu(cmp); } catch (e) {}
	cmp.historyOpen = false;
	for (const k of ['_selTimerL', '_selTimerR']) { if (cmp[k]) { try { clearTimeout(cmp[k]); } catch (e) {} cmp[k] = 0; } }
	if (cmp.hookCleanup) {
		for (const side of ['L', 'R']) {
			for (const fn of (cmp.hookCleanup[side] || []).splice(0)) { try { fn(); } catch (e) {} }
		}
	}
	for (const side of ['L', 'R']) {
		cmp['mountSeq' + side] = (cmp['mountSeq' + side] || 0) + 1;
		const camel = side === 'L' ? 'orig' : 'trans';
		pdfNativeDestroyReader(cmp[camel + 'Reader'], cmp[camel + 'Frame']);
		cmp[camel + 'Reader'] = null;
		cmp[camel + 'Frame'] = null;
		cmp['textCache' + side] = new Map();
		cmp['hl' + side] = null;
	}
	cmp.hookCleanup = { L: [], R: [] };
	cmp._pageSync = null;
	cmp._mountingL = null;
	cmp._mountingR = null;
	cmp.selSeq = (cmp.selSeq || 0) + 1;
}
function pdfNewCompareState(st) {
	return {
		itemId: Number(st.itemId) || 0, title: st.itemTitle || '', pdfPath: '', parentId: 0,
		loading: null, _discovering: false, busy: false, stage: '', resultPath: '', error: '',
		attached: false, attachedItemID: 0, transAttachmentID: 0,
		origReader: null, transReader: null, origFrame: null, transFrame: null,
		mountSeqL: 0, mountSeqR: 0, hookCleanup: { L: [], R: [] },
		textCacheL: new Map(), textCacheR: new Map(), hlL: null, hlR: null,
		_pageSync: null, _lastSelText: '', _lastSelAt: 0, _selTimerL: 0, _selTimerR: 0, selSeq: 0,
		_mountingL: null, _mountingR: null,
		translations: [], minL: false, minR: false, closedL: false, closedR: false,
		historyOpen: false, historyMenu: null, historyCleanup: []
	};
}
function pdfUnmountNativeReader(st, side) {
	const cmp = st && st._cmp;
	if (!cmp) return;
	cmp['mountSeq' + side] = (cmp['mountSeq' + side] || 0) + 1;
	for (const k of ['_selTimerL', '_selTimerR']) { if (cmp[k]) { try { clearTimeout(cmp[k]); } catch (e) {} cmp[k] = 0; } }
	if (cmp.hookCleanup && cmp.hookCleanup[side]) {
		for (const fn of cmp.hookCleanup[side].splice(0)) { try { fn(); } catch (e) {} }
	}
	const camel = side === 'L' ? 'orig' : 'trans';
	pdfNativeDestroyReader(cmp[camel + 'Reader'], cmp[camel + 'Frame']);
	cmp[camel + 'Reader'] = null;
	cmp[camel + 'Frame'] = null;
	cmp['textCache' + side] = new Map();
	cmp['hl' + side] = null;
	cmp._pageSync = null;
	try { pdfPositionNativeReaders(st); } catch (e) {}
}
function pdfUnmountNativeReaders(st) {
	if (!st || !st._cmp) return;
	pdfUnmountNativeReader(st, 'L');
	pdfUnmountNativeReader(st, 'R');
}
function pdfCompareSideHidden(cmp, side) {
	if (!cmp) return false;
	return side === 'L' ? !!(cmp.minL || cmp.closedL) : !!(cmp.minR || cmp.closedR);
}
function pdfApplyCompareVisibility(st) {
	const cmp = st && st._cmp;
	if (!cmp || !st.ovEl) return;
	const leftHidden = pdfCompareSideHidden(cmp, 'L');
	const rightHidden = pdfCompareSideHidden(cmp, 'R');
	if (st.cmpColL) st.cmpColL.hidden = leftHidden;
	if (st.cmpColR) st.cmpColR.hidden = rightHidden;
	if (st.cmpViewEl) {
		st.cmpViewEl.classList.toggle('tpz-cmp-left-off', leftHidden);
		st.cmpViewEl.classList.toggle('tpz-cmp-right-off', rightHidden);
	}
	if (st.cmpRestoreBtn) st.cmpRestoreBtn.disabled = !(leftHidden || rightHidden);
	try { pdfPositionNativeReaders(st); } catch (e) {}
	pdfUpdateCompareUI(st);
}
function pdfCloseCompareSide(st, side) {
	const cmp = st && st._cmp;
	if (!cmp) return;
	if (side === 'R') { try { pdfCloseHistoryMenu(st, false); } catch (e) {} }
	if (side === 'L') { cmp.closedL = true; cmp.minL = false; }
	else { cmp.closedR = true; cmp.minR = false; }
	pdfUnmountNativeReader(st, side);
	cmp._pageSync = null;
	pdfApplyCompareVisibility(st);
}
function pdfMinimizeCompareSide(st, side) {
	const cmp = st && st._cmp;
	if (!cmp) return;
	if (side === 'R') { try { pdfCloseHistoryMenu(st, false); } catch (e) {} }
	if (side === 'L') { cmp.minL = true; cmp.closedL = false; }
	else { cmp.minR = true; cmp.closedR = false; }
	pdfApplyCompareVisibility(st);
}
function pdfRestoreCompareSides(st) {
	const cmp = st && st._cmp;
	if (!cmp || !(cmp.minL || cmp.minR || cmp.closedL || cmp.closedR)) return;
	cmp.minL = false; cmp.minR = false; cmp.closedL = false; cmp.closedR = false;
	pdfApplyCompareVisibility(st);
	pdfEnsureCompareView(st);
}
function pdfDisposeNativeReader(st, side) { pdfUnmountNativeReader(st, side); }
async function pdfMountNativeReader(st, side, itemID) {
	const cmp = st && st._cmp;
	if (!cmp) throw new Error('对照页未初始化');
	const seqKey = 'mountSeq' + side;
	pdfUnmountNativeReader(st, side);
	const seq = (cmp[seqKey] || 0) + 1;
	cmp[seqKey] = seq;
	const camel = side === 'L' ? 'orig' : 'trans';
	const mw = pdfNativeMainWindow(st);
	const frame = mw.document.createXULElement('browser');
	frame.setAttribute('type', 'content');
	frame.setAttribute('primary', 'true');
	frame.setAttribute('transparent', 'transparent');
	frame.setAttribute('tooltip', 'iframeTooltip');
	frame.setAttribute('src', 'resource://zotero/reader/reader.html');
	frame.style.cssText = 'position:fixed;left:-20000px;top:-20000px;width:900px;height:700px;border:0;z-index:2147483000;background:#fff;';
	cmp[camel + 'Frame'] = frame;
	mw.document.documentElement.appendChild(frame);
	let reader = null;
	try {
		await pdfWaitNativeFrame(frame);
		if (st._cmp !== cmp || cmp[seqKey] !== seq) { try { frame.remove(); } catch (e) {} return null; }
		reader = await Zotero.Reader.openPreview(itemID, frame);
		reader._tpzCompareEmbedded = true;
		reader._sidebarOpen = false;
		reader._sidebarWidth = 240;
		reader._contextPaneOpen = false;
		reader._bottomPlaceholderHeight = 0;
		reader._showContextPaneToggle = false;
		const baseProto = Object.getPrototypeOf(Object.getPrototypeOf(reader));
		reader._isReadOnly = () => false;
		if (baseProto && typeof baseProto._createGetSDTPack === 'function') {
			reader._createGetSDTPack = function (targetWindow) {
				const oldTransient = this._isTransient;
				this._isTransient = () => false;
				try { return baseProto._createGetSDTPack.call(this, targetWindow); }
				finally { this._isTransient = oldTransient; }
			};
		}
		reader._open = async function (opts) {
			const ok = await baseProto._open.call(this, Object.assign({}, opts || {}, { preview: false }));
			if (!ok) return ok;
			let n = 0;
			while (!(this._internalReader && this._internalReader._primaryView && this._internalReader._primaryView._iframeWindow) && n < 500) {
				await Zotero.Promise.delay(10);
				n++;
			}
			await this._internalReader._primaryView.initializedPromise;
			return ok;
		};
		const ok = await reader._open({ state: { pageIndex: 0, scale: 'page-width', scrollMode: 0, spreadMode: 0 } });
		if (!ok) throw new Error('无法打开 PDF 附件');
		const view = pdfNativeReaderView(reader);
		if (view && view.w.PDFViewerApplication && view.w.PDFViewerApplication.firstPagePromise) {
			try { await view.w.PDFViewerApplication.firstPagePromise; } catch (e) {}
		}
		try { reader._internalReader.toggleSidebar(false); } catch (e) {}
		if (st._cmp !== cmp || cmp[seqKey] !== seq) {
			pdfNativeDestroyReader(reader, frame);
			return null;
		}
		cmp[camel + 'Reader'] = reader;
		pdfNativeAttachHooks(st, side, reader);
		pdfNativeCompactToolbar(reader);
		if (side === 'R' && cmp.origReader) {
			pdfNativeOnPageChange(st, 'L', pdfNativePage(cmp.origReader) || 1);
		} else if (side === 'L' && cmp.transReader) {
			pdfNativeOnPageChange(st, 'R', pdfNativePage(cmp.transReader) || 1);
		}
		pdfPositionNativeReaders(st);
		if (side === 'R' && cmp.origReader) {
			try { await pdfPrefetchNativePage(st, pdfNativePage(reader) || 1); } catch (e) {}
		}
		setTimeout(() => {
			try {
				if (st._cmp !== cmp || cmp[camel + 'Reader'] !== reader) return;
				const live = pdfNativeReaderView(reader);
				const viewer = live && live.w.PDFViewerApplication && live.w.PDFViewerApplication.pdfViewer;
				if (viewer) viewer.currentScaleValue = 'page-width';
			} catch (e) {}
		}, 120);
		return reader;
	} catch (e) {
		if (cmp[camel + 'Reader'] === reader) cmp[camel + 'Reader'] = null;
		if (cmp[camel + 'Frame'] === frame) cmp[camel + 'Frame'] = null;
		pdfNativeDestroyReader(reader, frame);
		throw e;
	}
}
function pdfPositionNativeReaders(st) {
	const cmp = st && st._cmp;
	if (!cmp) return;
	const show = !!(st.ovEl && st.ovVisible && st.tab === 'compare');
	for (const side of ['L', 'R']) {
		const camel = side === 'L' ? 'orig' : 'trans';
		const frame = cmp[camel + 'Frame'];
		if (!frame) continue;
		const host = side === 'L' ? st.cmpWrapL : st.cmpWrapR;
		const sideHidden = pdfCompareSideHidden(cmp, side) || (side === 'R' && cmp.historyOpen);
		if (!show || sideHidden || !host) { try { frame.hidden = true; } catch (e) {} continue; }
		let hr = null;
		try { hr = host.getBoundingClientRect(); } catch (e) {}
		if (!hr || hr.width < 10 || hr.height < 10) { try { frame.hidden = true; } catch (e) {} continue; }
		let ox = 0, oy = 0;
		try {
			const mw = frame.ownerDocument.defaultView;
			let outer = null;
			try {
				const w = st.doc && st.doc.defaultView;
				if (w && w.frameElement) outer = w.frameElement;
			} catch (e) {}
			if (!outer) {
				try {
					const list = mw.document.querySelectorAll('browser');
					for (const b of list) {
						try { if (b.contentWindow === (st.doc && st.doc.defaultView)) { outer = b; break; } } catch (e) {}
					}
				} catch (e) {}
			}
			if (outer) {
				const r = outer.getBoundingClientRect();
				ox = r.left; oy = r.top;
			} else {
				try {
					const rw = st.doc && st.doc.defaultView;
					if (rw) {
						ox = Number(rw.mozInnerScreenX) - Number(mw.mozInnerScreenX || mw.screenX) || 0;
						oy = Number(rw.mozInnerScreenY) - Number(mw.mozInnerScreenY || mw.screenY) || 0;
					}
				} catch (e) {}
			}
		} catch (e) {}
		try {
			frame.hidden = false;
			frame.style.left = Math.round(ox + hr.left) + 'px';
			frame.style.top = Math.round(oy + hr.top) + 'px';
			frame.style.width = Math.round(hr.width) + 'px';
			frame.style.height = Math.round(hr.height) + 'px';
		} catch (e) {}
	}
}
async function pdfFindTranslationAttachments(origItem, title) {
	if (!origItem) return [];
	let candidates = [];
	let parentID = origItem.parentItemID || (origItem.parentItem && origItem.parentItem.id) || 0;
	if (parentID) {
		try {
			const parent = await Zotero.Items.getAsync(parentID);
			const ids = parent && typeof parent.getAttachments === 'function' ? parent.getAttachments() : [];
			for (const id of ids) {
				try { const it = Zotero.Items.get(id); if (it) candidates.push(it); } catch (e) {}
			}
		} catch (e) {}
	} else {
		try {
			const all = await Zotero.Items.getAll(origItem.libraryID, false, false);
			if (Array.isArray(all)) candidates = all;
		} catch (e) {}
	}
	const clean = (s) => String(s || '').trim().replace(/\.pdf$/i, '');
	const base = clean(title || origItem.getField('title') || '');
	const list = [];
	for (const it of candidates) {
		if (!it || it.id === origItem.id || it.deleted) continue;
		let isPdf = false;
		try { isPdf = typeof it.isPDFAttachment === 'function' && it.isPDFAttachment(); } catch (e) {}
		if (!isPdf) continue;
		let t = '';
		try { t = clean(it.getField('title') || ''); } catch (e) {}
		if (!t) continue;
		const matches = (base && t === base + '（译文）') ||
			(base && t.startsWith(base) && /（译文）$/.test(t)) ||
			(!base && /（译文）$/.test(t));
		if (matches) list.push(it);
	}
	list.sort((a, b) => {
		const ta = String(a.dateModified || ''), tb = String(b.dateModified || '');
		return tb.localeCompare(ta) || (b.id || 0) - (a.id || 0);
	});
	return list;
}
async function pdfFindTranslationAttachment(origItem, title) {
	const list = await pdfFindTranslationAttachments(origItem, title);
	return list[0] || null;
}
async function pdfImportTranslationAttachment(st, resultPath) {
	const cmp = st && st._cmp;
	if (!cmp || !resultPath) throw new Error('译文 PDF 未生成');
	let att = null;
	try { att = await Zotero.Items.getAsync(cmp.itemId); } catch (e) { att = Zotero.Items.get(cmp.itemId); }
	const parentId = cmp.parentId || (att && (att.parentItemID || (att.parentItem && att.parentItem.id))) || 0;
	const title = String(cmp.title || (att && att.getField('title')) || '文献') + '（译文）';
	const opts = { file: resultPath, title, contentType: 'application/pdf' };
	if (parentId) opts.parentItemID = parentId;
	else if (att) opts.libraryID = att.libraryID;
	return await Zotero.Attachments.importFromFile(opts);
}
async function pdfRefreshTranslationList(st) {
	const cmp = st && st._cmp;
	if (!cmp) return [];
	try {
		let orig = null;
		try { orig = await Zotero.Items.getAsync(cmp.itemId); } catch (e) { orig = Zotero.Items.get(cmp.itemId); }
		const list = await pdfFindTranslationAttachments(orig, cmp.title);
		if (st._cmp === cmp) cmp.translations = Array.isArray(list) ? list : [];
		return Array.isArray(list) ? list : [];
	} catch (e) {
		return Array.isArray(cmp.translations) ? cmp.translations : [];
	}
}
function pdfHistoryMeta(item) {
	try {
		const raw = item && (item.dateModified || item.dateAdded);
		if (!raw) return '';
		const d = new Date(raw);
		if (isNaN(d.getTime())) return '';
		const p = (n) => String(n).padStart(2, '0');
		return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
	} catch (e) { return ''; }
}
function pdfDropHistoryMenu(cmp) {
	if (!cmp) return;
	try { if (cmp.historyMenu) cmp.historyMenu.remove(); } catch (e) {}
	cmp.historyMenu = null;
	const cleanups = (cmp.historyCleanup || []).splice(0);
	for (const fn of cleanups) { try { fn(); } catch (e) {} }
}
function pdfCloseHistoryMenu(st, keepHidden) {
	const cmp = st && st._cmp;
	if (!cmp) return;
	pdfDropHistoryMenu(cmp);
	cmp.historyOpen = !!keepHidden;
	try { pdfPositionNativeReaders(st); } catch (e) {}
}
async function pdfOpenHistoryMenu(st) {
	const cmp = st && st._cmp;
	if (!cmp || cmp.busy || cmp.closedR || cmp.minR) return;
	if (cmp.historyOpen) { pdfCloseHistoryMenu(st, false); return; }
	if (cmp._historyOpening) return;
	cmp._historyOpening = true;
	try {
		const all = await pdfRefreshTranslationList(st);
		if (st._cmp !== cmp) return;
		const list = [];
		for (const item of all) {
			try { if (await item.getFilePathAsync()) list.push(item); } catch (e) {}
		}
		if (st._cmp !== cmp) return;
		cmp.translations = list;
		pdfUpdateCompareUI(st);
		if (!list.length) { flash(st, '暂无历史译文'); return; }
		pdfDropHistoryMenu(cmp);
		const doc = st.doc;
		const menu = doc.createElement('div');
		menu.className = 'tpz-histmenu';
		menu.setAttribute('role', 'menu');
		menu.setAttribute('aria-label', '历史译文');
		for (let i = 0; i < list.length; i++) {
			const item = list[i];
			const cur = item.id === cmp.transAttachmentID;
			const btn = doc.createElement('button');
			btn.type = 'button';
			btn.className = 'tpz-histmenu-item' + (cur ? ' is-on' : '');
			btn.setAttribute('role', 'menuitemradio');
			btn.setAttribute('aria-checked', cur ? 'true' : 'false');
			const title = doc.createElement('span');
			title.className = 'tpz-histmenu-title';
			try { title.textContent = String(item.getField('title') || '（译文）'); } catch (e) { title.textContent = '（译文）'; }
			const meta = doc.createElement('span');
			meta.className = 'tpz-histmenu-meta';
			meta.textContent = [pdfHistoryMeta(item), i === 0 ? '最新' : '', cur ? '当前' : ''].filter(Boolean).join(' · ');
			btn.title = '打开历史译文：' + title.textContent;
			btn.appendChild(title);
			btn.appendChild(meta);
			btn.addEventListener('click', (e) => {
				try { e.preventDefault(); e.stopPropagation(); } catch (err) {}
				const id = item.id;
				if (id === cmp.transAttachmentID && cmp.transReader) {
					pdfCloseHistoryMenu(st, false);
					return;
				}
				pdfCloseHistoryMenu(st, true);
				pdfSwitchTranslation(st, id).catch((err) => flash(st, '打开历史译文失败：' + ((err && err.message) || err)));
			});
			menu.appendChild(btn);
		}
		st.ovEl.appendChild(menu);
		cmp.historyMenu = menu;
		const rb = st.cmpHistory.getBoundingClientRect();
		const vw = doc.defaultView.innerWidth || 800;
		const vh = doc.defaultView.innerHeight || 600;
		let rightRect = null;
		try { rightRect = st.cmpWrapR ? st.cmpWrapR.getBoundingClientRect() : null; } catch (e) {}
		const mwMax = rightRect && rightRect.width > 0 ? Math.max(140, Math.min(300, rightRect.width - 8)) : 300;
		menu.style.width = Math.round(mwMax) + 'px';
		const mw = menu.offsetWidth || mwMax;
		const mh = menu.offsetHeight || 200;
		const minLeft = rightRect ? Math.max(8, rightRect.left + 4) : 8;
		const maxLeft = Math.max(minLeft, vw - mw - 8);
		const left = Math.min(Math.max(minLeft, rb.right - mw), maxLeft);
		let top = rb.bottom + 4;
		if (top + mh > vh - 8) top = Math.max(8, rb.top - mh - 4);
		menu.style.left = Math.round(left) + 'px';
		menu.style.top = Math.round(top) + 'px';
		const cleanup = [];
		const onDown = (e) => {
			if (!cmp.historyMenu) return;
			const t = e.target;
			if (cmp.historyMenu.contains(t) || (st.cmpHistory && st.cmpHistory.contains(t))) return;
			pdfCloseHistoryMenu(st, false);
		};
		doc.addEventListener('pointerdown', onDown, true);
		cleanup.push(() => { try { doc.removeEventListener('pointerdown', onDown, true); } catch (e) {} });
		const onBlur = () => { if (cmp.historyOpen) pdfCloseHistoryMenu(st, false); };
		try { doc.defaultView.addEventListener('blur', onBlur); } catch (e) {}
		cleanup.push(() => { try { doc.defaultView.removeEventListener('blur', onBlur); } catch (e) {} });
		const closeOnReader = () => { if (cmp.historyOpen) pdfCloseHistoryMenu(st, false); };
		for (const reader of [cmp.origReader, cmp.transReader]) {
			if (!reader) continue;
			const docs = [];
			try { if (reader._iframeWindow && reader._iframeWindow.document) docs.push(reader._iframeWindow.document); } catch (e) {}
			try { const v = pdfNativeReaderView(reader); if (v && v.win && v.win.document) docs.push(v.win.document); } catch (e) {}
			for (const d of docs) {
				try { d.addEventListener('pointerdown', closeOnReader, true); } catch (e) {}
				try { d.addEventListener('wheel', closeOnReader, { capture: true, passive: true }); } catch (e) {}
				cleanup.push(() => {
					try { d.removeEventListener('pointerdown', closeOnReader, true); } catch (e) {}
					try { d.removeEventListener('wheel', closeOnReader, { capture: true, passive: true }); } catch (e) {}
				});
			}
		}
		cmp.historyCleanup = cleanup;
		cmp.historyOpen = true;
		try { pdfPositionNativeReaders(st); } catch (e) {}
		try {
			const first = menu.querySelector('.tpz-histmenu-item.is-on') || menu.querySelector('.tpz-histmenu-item');
			if (first) first.focus();
		} catch (e) {}
	} finally {
		cmp._historyOpening = false;
	}
}
async function pdfSwitchTranslation(st, itemID) {
	const cmp = st && st._cmp;
	if (!cmp) return;
	if (itemID === cmp.transAttachmentID && cmp.transReader) { pdfCloseHistoryMenu(st, false); return; }
	const oldID = cmp.transAttachmentID || 0;
	const oldPath = cmp.resultPath || '';
	let item = null;
	try { item = await Zotero.Items.getAsync(itemID); } catch (e) { item = Zotero.Items.get(itemID); }
	if (!item || !(typeof item.isPDFAttachment === 'function' && item.isPDFAttachment())) throw new Error('译文附件不存在');
	const path = await item.getFilePathAsync();
	if (!path) throw new Error('译文文件已不存在');
	cmp.closedR = false;
	cmp.minR = false;
	cmp.transAttachmentID = item.id;
	cmp.attached = true;
	cmp.attachedItemID = item.id;
	cmp.resultPath = path;
	cmp.error = '';
	pdfUpdateCompareUI(st);
	try {
		if (st.ovVisible && st.tab === 'compare' && st._cmp === cmp) await pdfMountNativeReader(st, 'R', item.id);
		flash(st, '已打开历史译文');
	} catch (e) {
		if (oldID) {
			try {
				cmp.transAttachmentID = oldID;
				cmp.attached = true;
				cmp.attachedItemID = oldID;
				let oldPath2 = oldPath;
				if (!oldPath2) {
					const oldItem = await Zotero.Items.getAsync(oldID);
					oldPath2 = (oldItem && await oldItem.getFilePathAsync()) || '';
				}
				cmp.resultPath = oldPath2;
				if (st.ovVisible && st.tab === 'compare' && st._cmp === cmp) await pdfMountNativeReader(st, 'R', oldID);
			} catch (e2) {}
		} else {
			cmp.transAttachmentID = 0;
			cmp.attached = false;
			cmp.attachedItemID = 0;
			cmp.resultPath = '';
		}
		throw e;
	} finally {
		cmp.historyOpen = false;
		try { pdfPositionNativeReaders(st); } catch (e) {}
		pdfUpdateCompareUI(st);
	}
}
function pdfUpdateCompareUI(st) {
	const cmp = st && st._cmp;
	if (!cmp || !st.ovEl) return;
	const busy = !!cmp.busy;
	const result = !!cmp.resultPath || !!cmp.transAttachmentID;
	if (st.cmpGen) {
		st.cmpGen.disabled = !cmp.itemId || busy || !!cmp.loading || !!cmp._discovering;
		st.cmpGen.textContent = busy ? '生成中…' : (result ? '重新生成' : '生成译文');
		st.cmpGen.title = busy ? (cmp.stage || '正在生成译文…') : '使用当前 AI 服务翻译整篇 PDF，保留原版式';
	}
	if (st.cmpAttach) {
		const saved = !!cmp.transAttachmentID;
		st.cmpAttach.disabled = !cmp.resultPath || busy || saved;
		st.cmpAttach.textContent = saved ? '已保存为附件' : '保存为附件';
		st.cmpAttach.title = saved ? '译文已自动保存为 Zotero 附件，可直接缩放、选择和批注' : '保存译文 PDF 到 Zotero 本地存储，并添加为当前文献的附件';
	}
	if (st.cmpHistory) {
		const list = Array.isArray(cmp.translations) ? cmp.translations : [];
		st.cmpHistory.disabled = !cmp.itemId || busy || !list.length;
		st.cmpHistory.title = list.length ? ('选择已有的历史译文并打开（共 ' + list.length + ' 个）') : '暂无历史译文';
	}
	if (st.cmpRestoreBtn) st.cmpRestoreBtn.disabled = !(cmp.minL || cmp.minR || cmp.closedL || cmp.closedR);
}
function pdfEnsureCompareView(st) {
	if (!st || !st.ovEl) return;
	const itemID = Number(st.itemId) || 0;
	if (!st._cmp || st._cmp.itemId !== itemID) {
		if (st._cmp) pdfDisposeCompare(st._cmp);
		st._cmp = pdfNewCompareState(st);
	}
	const cmp = st._cmp;
	cmp.itemId = itemID;
	cmp.title = st.itemTitle || cmp.title || '';
	try { pdfApplyCompareVisibility(st); } catch (e) {}
	if (!itemID) {
		cmp.error = '当前没有打开的文献';
		pdfUpdateCompareUI(st);
		return;
	}
	if (!cmp.pdfPath && !cmp.loading) {
		cmp._discovering = true;
		cmp.loading = (async () => {
			const id = itemID;
			let it = null;
			try { it = await Zotero.Items.getAsync(id); } catch (e) { it = Zotero.Items.get(id); }
			if (!it || !(typeof it.isPDFAttachment === 'function' && it.isPDFAttachment())) throw new Error('当前文献不是 PDF 附件');
			const path = await it.getFilePathAsync();
			if (!path) throw new Error('无法定位原文 PDF 文件');
			if (cmp.itemId !== id) return;
			cmp.pdfPath = path;
			cmp.parentId = it.parentItemID || (it.parentItem && it.parentItem.id) || 0;
			let translations = [];
			try { translations = await pdfFindTranslationAttachments(it, cmp.title); } catch (e) {}
			if (cmp.itemId !== id) return;
			cmp.translations = Array.isArray(translations) ? translations : [];
			let trans = null;
			if (cmp.itemId !== id) return;
			for (const candidate of cmp.translations) {
				try {
					const tp = await candidate.getFilePathAsync();
					if (tp) {
						trans = candidate;
						cmp.transAttachmentID = candidate.id;
						cmp.attached = true;
						cmp.attachedItemID = candidate.id;
						cmp.resultPath = tp;
						break;
					}
				} catch (e) {}
			}
			cmp.error = '';
		})().catch(e => {
			if (cmp.itemId === itemID) {
				cmp.error = String((e && e.message) || e);
				try { flash(st, '打开原文 PDF 失败：' + cmp.error); } catch (e2) {}
			}
		}).finally(() => {
			cmp._discovering = false;
			cmp.loading = null;
			if (st._cmp === cmp) {
				pdfUpdateCompareUI(st);
				if (cmp.pdfPath) pdfEnsureCompareView(st);
			}
		});
	}
	const canMount = !!(st.ovVisible && st.tab === 'compare');
	if (cmp.pdfPath && canMount) {
		if (!cmp.origReader && !cmp._mountingL && !cmp.closedL) {
			cmp._mountingL = (async () => {
				try {
					await pdfMountNativeReader(st, 'L', itemID);
					if (st._cmp === cmp) cmp.error = '';
				} catch (e) {
					if (st._cmp === cmp) {
						cmp.error = String((e && e.message) || e);
						try { flash(st, '打开原文 PDF 失败：' + cmp.error); } catch (e2) {}
					}
				} finally {
					cmp._mountingL = null;
					if (st._cmp === cmp) pdfUpdateCompareUI(st);
				}
			})();
		}
		if (cmp.transAttachmentID && !cmp.transReader && !cmp._mountingR && !cmp.busy && !cmp.closedR) {
			const tid = cmp.transAttachmentID;
			cmp._mountingR = (async () => {
				try {
					await pdfMountNativeReader(st, 'R', tid);
					if (st._cmp === cmp) cmp.error = '';
				} catch (e) {
					if (st._cmp === cmp) {
						cmp.error = String((e && e.message) || e);
						try { flash(st, '打开译文 PDF 失败：' + cmp.error); } catch (e2) {}
					}
				} finally {
					cmp._mountingR = null;
					if (st._cmp === cmp) pdfUpdateCompareUI(st);
				}
			})();
		}
	}
	pdfUpdateCompareUI(st);
}
async function pdfStartCompareGeneration(st) {
	if (!st || !st.ovEl) return;
	pdfEnsureCompareView(st);
	const cmp = st._cmp;
	if (!cmp || cmp.busy) return;
	if (cmp.loading) { try { await cmp.loading; } catch (e) {} }
	if (!cmp.pdfPath) {
		cmp.error = cmp.error || '无法读取当前 PDF 文件';
		pdfUpdateCompareUI(st);
		flash(st, cmp.error);
		return;
	}
	const oldTransID = cmp.transAttachmentID || 0;
	const oldResultPath = cmp.resultPath || '';
	cmp.busy = true;
	cmp.error = '';
	cmp.stage = '正在准备 PDF 排版翻译…';
	cmp.resultPath = '';
	cmp.transAttachmentID = 0;
	cmp.attached = false;
	cmp.attachedItemID = 0;
	pdfUnmountNativeReader(st, 'R');
	pdfUpdateCompareUI(st);
	let procDone = false;
	let procErr = '';
	try {
		const cfg = loadSettings();
		const ai = (cfg && cfg.ai) || {};
		if (!ai.base || !ai.model) throw new Error('请先在设置中配置 AI 服务');
		const apiKey = String((ai.keys && ai.keys[ai.provider]) || ai.key || '').trim();
		if (!apiKey && ai.provider !== 'ollama') throw new Error('请先在设置中填写 AI API Key');
		const baseUrl = pdfEngineBaseUrl(ai.base);
		const python = await findPdfEnginePython();
		let fullText = '';
		try { const source = await readingStructureForItem(cmp.itemId); fullText = readingFullTextFromSource(source); } catch (e) {}
		const langIn = pdfSourceLang(fullText, ai.source);
		const langOut = pdfLangCode(ai.target || '中文');
		let tmpBase = '/tmp';
		try { tmpBase = Zotero.getTempDirectory().path; } catch (e) {}
		const workDir = PathUtils.join(tmpBase, 'transread-pdf-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
		const outDir = PathUtils.join(workDir, 'out');
		const engineWork = PathUtils.join(workDir, 'work');
		await IOUtils.makeDirectory(workDir, { recursive: true });
		await IOUtils.makeDirectory(outDir, { recursive: true });
		await IOUtils.makeDirectory(engineWork, { recursive: true });
		try { await IOUtils.setPermissions(workDir, 0o700); } catch (e) {}
		const helperSource = await Zotero.File.getContentsFromURL(ROOT_URI + 'pdf_compare_engine.py');
		if (!helperSource) throw new Error('缺少 PDF 对照翻译组件');
		const helperPath = PathUtils.join(workDir, 'pdf_compare_engine.py');
		await IOUtils.writeUTF8(helperPath, helperSource);
		const statusPath = PathUtils.join(workDir, 'status.json');
		const reqPath = PathUtils.join(workDir, 'request.json');
		const thinking = ai.thinking === 'on' ? 'enabled' : (ai.thinking === 'off' ? 'disabled' : '');
		const request = {
			input: cmp.pdfPath, outputDir: outDir, workDir: engineWork, statusPath,
			langIn, langOut, baseUrl, model: ai.model, apiKey: apiKey || 'sk-no-key', thinking
		};
		await IOUtils.writeJSON(reqPath, request);
		try { await IOUtils.setPermissions(reqPath, 0o600); } catch (e) {}
		cmp.stage = '正在启动 PDF 排版翻译引擎…';
		pdfUpdateCompareUI(st);
		Zotero.Utilities.Internal.exec(python, [helperPath, '--request', reqPath]).then(() => {
			procDone = true;
		}).catch(e => {
			procDone = true;
			procErr = String((e && e.message) || e);
		});
		let status = null;
		const deadline = Date.now() + 45 * 60 * 1000;
		while (Date.now() < deadline) {
			await Zotero.Promise.delay(700);
			try { if (await IOUtils.exists(statusPath)) status = JSON.parse(await IOUtils.readUTF8(statusPath)); } catch (e) {}
			if (status) {
				if (status.state === 'error') throw new Error(status.error || 'PDF 排版翻译失败');
				if (status.state === 'done') break;
				if (status.stage && status.stage !== cmp.stage) { cmp.stage = status.stage; pdfUpdateCompareUI(st); }
			}
			if (procDone) {
				await Zotero.Promise.delay(350);
				try { if (await IOUtils.exists(statusPath)) status = JSON.parse(await IOUtils.readUTF8(statusPath)); } catch (e) {}
				if (status && status.state === 'done') break;
				if (status && status.state === 'error') throw new Error(status.error || 'PDF 排版翻译失败');
				throw new Error(procErr || 'PDF 排版翻译引擎意外退出');
			}
		}
		if (!status || status.state !== 'done') throw new Error('PDF 排版翻译超时');
		if (!status.result || !(await IOUtils.exists(status.result))) throw new Error('译文 PDF 未生成');
		cmp.resultPath = status.result;
		cmp.stage = '正在保存译文附件…';
		pdfUpdateCompareUI(st);
		const att = await pdfImportTranslationAttachment(st, status.result);
		let oldHadAnnotations = false;
		if (oldTransID) {
			try {
				const oldItem = await Zotero.Items.getAsync(oldTransID);
				if (oldItem && !oldItem.deleted) {
					const anns = typeof oldItem.getAnnotations === 'function' ? oldItem.getAnnotations() : [];
					oldHadAnnotations = anns.length > 0;
					if (!oldHadAnnotations && oldItem.isEditable()) {
						try { await oldItem.eraseTx(); } catch (e) {}
					}
				}
			} catch (e) {}
		}
		cmp.transAttachmentID = att.id;
		cmp.attached = true;
		cmp.attachedItemID = att.id;
		try { cmp.resultPath = (await att.getFilePathAsync()) || status.result; } catch (e) { cmp.resultPath = status.result; }
		try { await pdfRefreshTranslationList(st); } catch (e) {}
		cmp.closedR = false;
		cmp.minR = false;
		cmp.historyOpen = false;
		cmp.stage = '正在载入译文…';
		pdfUpdateCompareUI(st);
		if (st.ovVisible && st.tab === 'compare' && st._cmp === cmp) {
			await pdfMountNativeReader(st, 'R', att.id);
		}
		cmp.error = '';
		flash(st, oldHadAnnotations ? '译文已生成；旧译文有批注，已保留' : '译文已生成并保存为附件');
	} catch (e) {
		cmp.error = String((e && e.message) || e);
		try { logErr('pdf-compare', e); } catch (e2) {}
		if (oldTransID) {
			try {
				const oldItem = await Zotero.Items.getAsync(oldTransID);
				if (oldItem && !oldItem.deleted) {
					cmp.transAttachmentID = oldTransID;
					cmp.attached = true;
					cmp.attachedItemID = oldTransID;
					cmp.resultPath = oldResultPath || (await oldItem.getFilePathAsync()) || '';
					if (st.ovVisible && st.tab === 'compare' && st._cmp === cmp) {
						await pdfMountNativeReader(st, 'R', oldTransID);
					}
				}
			} catch (e2) {}
		}
		flash(st, '生成译文失败：' + cmp.error);
	} finally {
		cmp.busy = false;
		cmp.stage = '';
		pdfUpdateCompareUI(st);
		try { pdfPositionNativeReaders(st); } catch (e) {}
	}
}
async function pdfAttachCompareTranslation(st) {
	const cmp = st && st._cmp;
	if (!cmp || !cmp.resultPath || cmp.transAttachmentID) return;
	try {
		const att = await pdfImportTranslationAttachment(st, cmp.resultPath);
		cmp.transAttachmentID = att.id;
		cmp.attached = true;
		cmp.attachedItemID = att.id;
		try { cmp.resultPath = (await att.getFilePathAsync()) || cmp.resultPath; } catch (e) {}
		try { await pdfRefreshTranslationList(st); } catch (e) {}
		pdfUpdateCompareUI(st);
		if (st.ovVisible && st.tab === 'compare') await pdfMountNativeReader(st, 'R', att.id);
		flash(st, '已保存为附件');
	} catch (e) {
		cmp.error = String((e && e.message) || e);
		pdfUpdateCompareUI(st);
		flash(st, '添加附件失败：' + cmp.error);
		try { logErr('pdf-attach', e); } catch (e2) {}
	}
}

/* ---------------- 浮层 UI ---------------- */
function getState(doc, win) {
	let st = docStates.get(doc);
	if (!st) {
		st = {
			doc, win,
			lastText: '', seq: 0, busy: false, engineLabel: '', aiAbort: null,
			resultText: '', outRendered: '', outDisplay: '', err: false, note: '', display: 'translation',
			pairEl: null, scrollEl: null, wordLink: true, wordHintEl: null, _hoverSrc: null, _hoverWord: '', _hoverT: 0, _wordSeq: 0,
			itemId: 0, itemTitle: '', wordText: '', wordPhon: null, dark: false,
			ovEl: null, engineEl: null, phonEl: null, outEl: null, noteEl: null,
			copyBtn: null, favBtn: null, closeBtn: null,
			tab: 'trans', maxed: false, fontSize: 13.5,
			tabBtns: {}, panes: {},
			favOpenBtn: null, favBtnAside: null, toastEl: null,
			fbarEl: null, flistEl: null, fcountEl: null, fheadEl: null, openFavBtn: null,
			fbarBuilt: false, fchips: null, fSearch: null, favRows: [], favKind: 'all', favQuery: '',
			favSort: 'file', favDelMode: false, favDelSel: null, favDeleting: false,
			rcardEl: null, tagAllBtn: null, copyNoteBtn: null, fullBtn: null, vars: null, varsText: '', varsBusy: false, varsBusyText: '', readText: '', _readMode: '', _fullItemId: 0, _fullSelText: '', _lastSelText: '', addedTags: null,
			_cmp: null, cmpLeft: null, cmpRight: null, cmpWrapL: null, cmpWrapR: null, cmpGen: null, cmpAttach: null,
			cmpViewEl: null, cmpColL: null, cmpColR: null, cmpCloseL: null, cmpCloseR: null, cmpMinL: null, cmpMinR: null,
			cmpRestoreBtn: null, cmpHistory: null,
			outDirty: false, forceOut: false, ovVisible: false, styleEl: null, ovCleanup: []
		};
		if (!doc.getElementById('tpz-style')) {
			const s = doc.createElement('style');
			s.id = 'tpz-style';
			s.textContent = POPUP_CSS;
			(doc.head || doc.documentElement).appendChild(s);
			st.styleEl = s;
		}
		docStates.set(doc, st);
		if (!docList.includes(doc)) docList.push(doc);
		try {
			const dw = win || doc.defaultView;
			if (dw) dw.addEventListener('unload', () => {
				try { if (st.aiAbort) st.aiAbort.abort(); } catch (e) {}
				try { const i = docList.indexOf(doc); if (i >= 0) docList.splice(i, 1); } catch (e) {}
				try { docStates.delete(doc); } catch (e) {}
				try { if (lastPopupState === st) lastPopupState = null; } catch (e) {}
			}, { once: true });
		} catch (e) {}
	}
	return st;
}
function makeSideState(doc, kind) {
	let fz = DEFAULT_FONT_SIZE;
	try {
		const ui = (loadSettings().ui || {});
		if (typeof ui.fontSize === 'number' && ui.fontSize >= 11 && ui.fontSize <= 26) fz = ui.fontSize;
	} catch (e) {}
	return {
		doc, win: doc.defaultView,
		lastText: '', seq: 0, busy: false, engineLabel: '', aiAbort: null,
		resultText: '', outRendered: '', outDisplay: '', err: false, note: '', display: 'translation',
		pairEl: null, scrollEl: null, wordLink: true, wordHintEl: null, _hoverSrc: null, _hoverWord: '', _hoverT: 0, _wordSeq: 0,
		itemId: 0, itemTitle: '', wordText: '', wordPhon: null, dark: false,
		ovEl: null, engineEl: null, phonEl: null, outEl: null, noteEl: null,
		copyBtn: null, favBtn: null, closeBtn: null,
		tab: kind === 'read' ? 'read' : 'trans', maxed: true, fontSize: fz, tabBtns: {}, panes: {},
		favOpenBtn: null, favBtnAside: null, toastEl: null,
		fbarEl: null, flistEl: null, fcountEl: null, fheadEl: null, openFavBtn: null,
		fbarBuilt: false, fchips: null, fSearch: null, favRows: [], favKind: 'all', favQuery: '',
		favSort: 'file', favDelMode: false, favDelSel: null, favDeleting: false,
		rcardEl: null, tagAllBtn: null, copyNoteBtn: null, vars: null, varsText: '', varsBusy: false, addedTags: null,
		outDirty: false, forceOut: false, ovVisible: true, styleEl: null, ovCleanup: []
	};
}
function installTabsCloseGuard(win) {
	if (!win) return;
	try {
		const tabs = win.Zotero_Tabs;
		if (!tabs || typeof tabs.close !== 'function') return;
		const old = win.__zbtTabsCloseGuard;
		if (old && old.tabs === tabs && tabs.close === old.fn) return;
		const orig = tabs.close;
		const guarded = function (ids, options) {
			try { preserveMaximizedOverlaysForTabClose(win, ids); } catch (e) { try { logErr('reader-close-preserve', e); } catch (e2) {} }
			return orig.apply(this, arguments);
		};
		tabs.close = guarded;
		win.__zbtTabsCloseGuard = { tabs, orig, fn: guarded };
	} catch (e) { try { logErr('reader-close-guard', e); } catch (e2) {} }
}
function uninstallTabsCloseGuard(win) {
	try {
		const g = win && win.__zbtTabsCloseGuard;
		if (g && g.tabs && g.tabs.close === g.fn) g.tabs.close = g.orig;
		if (win) { try { delete win.__zbtTabsCloseGuard; } catch (e) { win.__zbtTabsCloseGuard = null; } }
	} catch (e) {}
}
function sameChromeWindow(a, b) {
	if (!a || !b) return false;
	if (a === b) return true;
	try {
		const aw = a.wrappedJSObject || a;
		const bw = b.wrappedJSObject || b;
		return aw === bw;
	} catch (e) { return false; }
}
function sameDocument(a, b) {
	if (!a || !b) return false;
	if (a === b) return true;
	try {
		const aw = a.wrappedJSObject || a;
		const bw = b.wrappedJSObject || b;
		if (aw === bw) return true;
	} catch (e) {}
	try { return sameChromeWindow(a.defaultView, b.defaultView); } catch (e) { return false; }
}
function readerForDocument(doc) {
	try {
		const readers = Zotero && Zotero.Reader && Array.isArray(Zotero.Reader._readers) ? Zotero.Reader._readers : [];
		for (const r of readers) {
			try {
				if (!r || !r._iframeWindow) continue;
				if (sameDocument(r._iframeWindow.document, doc) || sameChromeWindow(r._iframeWindow, doc.defaultView)) return r;
			} catch (e) {}
		}
	} catch (e) {}
	return null;
}
function readerDocState(reader) {
	if (!reader) return null;
	let topWin = null, topDoc = null;
	try { topWin = reader._iframeWindow; topDoc = topWin && topWin.document; } catch (e) {}
	try {
		const direct = topDoc && docStates.get(topDoc);
		if (direct && direct.ovVisible && direct.maxed) return direct;
	} catch (e) {}
	let fallback = null;
	for (const d of docList) {
		const st = docStates.get(d);
		if (!st || !st.ovVisible || !st.maxed) continue;
		if (sameDocument(st.doc, topDoc)) return st;
		let win = null;
		try { win = st.win || (st.doc && st.doc.defaultView); } catch (e) {}
		if (sameChromeWindow(win, topWin)) return st;
		if (!fallback && st.itemId && reader.itemID && st.itemId === reader.itemID) fallback = st;
	}
	return fallback;
}
function preserveMaximizedOverlaysForTabClose(win, ids) {
	if (!win || !win.Zotero_Tabs) return;
	const tabs = win.Zotero_Tabs;
	let list;
	if (ids == null) list = [tabs.selectedID];
	else if (Array.isArray(ids)) list = ids;
	else list = [ids];
	const activeID = tabs.selectedID;
	// 后台标签里的旧弹窗原本不可见，关闭它时不应把弹窗突然带到当前页面上方
	if (list.indexOf(activeID) < 0) return;
	let reader = null;
	try {
		if (Zotero && Zotero.Reader && typeof Zotero.Reader.getByTabID === 'function') reader = Zotero.Reader.getByTabID(activeID);
	} catch (e) {}
	if (!reader) return;
	try { detachMaximizedOverlayFromReader(reader); } catch (e) { try { logErr('reader-close-preserve', e); } catch (e2) {} }
}
function detachMaximizedOverlayFromReader(reader) {
	if (!reader) return false;
	const st = readerDocState(reader);
	if (!st || !st.ovVisible || !st.maxed || !st.ovEl || !st.ovEl.isConnected || st._detachHost) return false;
	const doc = st.doc;
	if (!doc) return false;
	let win = null;
	try { win = reader._window; } catch (e) {}
	if (!win || win.closed) return false;
	const mainDoc = win.document;
	if (!mainDoc || typeof mainDoc.createXULElement !== 'function') return false;
	const oldBrowser = reader._iframe;
	if (!oldBrowser || !oldBrowser.isConnected || typeof oldBrowser.swapFrameLoaders !== 'function') return false;
	try {
		if (typeof mainDoc.getElementById === 'function' && mainDoc.getElementById('zbt-detached-reader-host')) return false;
	} catch (e) {}
	const deck = (typeof mainDoc.getElementById === 'function' && mainDoc.getElementById('tabs-deck')) || null;
	let rect = null;
	try {
		const r = reader._tabContainer && reader._tabContainer.getBoundingClientRect ? reader._tabContainer.getBoundingClientRect() : null;
		if (r && r.width > 0 && r.height > 0) rect = r;
	} catch (e) {}
	if (!rect) {
		try {
			const r = deck && deck.getBoundingClientRect ? deck.getBoundingClientRect() : null;
			if (r && r.width > 0 && r.height > 0) rect = r;
		} catch (e) {}
	}
	if (!rect) return false;
	let host = null, browser = null, swapped = false, resizeHandler = null, ro = null;
	try {
		host = mainDoc.createXULElement('box');
		host.id = 'zbt-detached-reader-host';
		host.setAttribute('flex', '1');
		host.style.position = 'fixed';
		host.style.zIndex = '2147483000';
		host.style.display = 'flex';
		host.style.overflow = 'hidden';
		host.style.background = '#fff';
		host.style.margin = '0';
		host.style.padding = '0';
		host.style.border = '0';
		const fitHost = () => {
			try {
				let r = null;
				if (deck && deck.isConnected) r = deck.getBoundingClientRect();
				if (!r || !r.width || !r.height) r = rect;
				host.style.left = Math.round(r.left) + 'px';
				host.style.top = Math.round(r.top) + 'px';
				host.style.width = Math.round(r.width) + 'px';
				host.style.height = Math.round(r.height) + 'px';
			} catch (e) {}
		};
		fitHost();
		browser = mainDoc.createXULElement('browser');
		browser.setAttribute('class', 'reader');
		browser.setAttribute('flex', '1');
		browser.setAttribute('type', 'content');
		browser.setAttribute('transparent', 'true');
		browser.setAttribute('tooltip', 'html-tooltip');
		browser.style.width = '100%';
		browser.style.height = '100%';
		browser.style.flex = '1 1 auto';
		host.appendChild(browser);
		(mainDoc.documentElement || mainDoc.body).appendChild(host);
		browser.swapFrameLoaders(oldBrowser);
		swapped = true;
		if (!browser.contentWindow || !sameDocument(browser.contentWindow.document, doc)) throw new Error('阅读器页面迁移后文档不一致');
		try { browser.docShellIsActive = true; } catch (e) {}
		resizeHandler = () => fitHost();
		win.addEventListener('resize', resizeHandler);
		try {
			if (deck && typeof win.ResizeObserver === 'function') {
				ro = new win.ResizeObserver(() => fitHost());
				ro.observe(deck);
			}
		} catch (e) { ro = null; }
		const cleanup = () => {
			try { if (resizeHandler) win.removeEventListener('resize', resizeHandler); } catch (e) {}
			try { if (ro) ro.disconnect(); } catch (e) {}
			try { if (host && host.parentNode) host.remove(); } catch (e) {}
		};
		st._detachHost = host;
		st._detachBrowser = browser;
		st._detachReader = reader;
		st._detachCleanup = cleanup;
		return true;
	} catch (e) {
		if (swapped) { try { oldBrowser.swapFrameLoaders(browser); } catch (e2) {} }
		try { if (resizeHandler) win.removeEventListener('resize', resizeHandler); } catch (e2) {}
		try { if (ro) ro.disconnect(); } catch (e2) {}
		try { if (host && host.parentNode) host.remove(); } catch (e2) {}
		try { logErr('reader-close-preserve', e); } catch (e2) {}
		return false;
	}
}
function releaseDetachedReader(st) {
	if (!st) return;
	try { if (st._detachCleanup) st._detachCleanup(); } catch (e) {}
	st._detachCleanup = null;
	st._detachHost = null;
	st._detachBrowser = null;
	st._detachReader = null;
}
function closeOverlay(st) {
	try {
		if (!st || !st.ovEl) return;
		st.ovEl.classList.remove('tpz-show');
		st.ovEl.style.opacity = '0';
		st.ovEl.style.pointerEvents = 'none';
		st.ovVisible = false;
		const cmp = st._cmp;
		if (cmp) {
			try { pdfCloseHistoryMenu(st, false); } catch (e) {}
			cmp.minL = false; cmp.minR = false; cmp.closedL = false; cmp.closedR = false;
			if (!cmp.busy && !cmp.loading) {
				cmp.pdfPath = '';
				cmp.loading = null;
				cmp._discovering = false;
				cmp.translations = [];
				cmp.transAttachmentID = 0;
				cmp.attached = false;
				cmp.attachedItemID = 0;
				cmp.resultPath = '';
				cmp.error = '';
			}
		}
		try { pdfUnmountNativeReaders(st); } catch (e) {}
		try { if (st.favCloseSort) st.favCloseSort(); } catch (e) {}
		try { if (st.favExitDel) st.favExitDel(); } catch (e) {}
	} catch (e) {}
	for (const off of (st.ovCleanup || []).splice(0)) { try { off(); } catch (e) {} }
	releaseDetachedReader(st);
}
function noteMaxDbg(o) {
	try {
		const prev = Services.prefs.getCharPref('extensions.zotero.bettertranslate.maxdbg');
		const arr = JSON.parse(prev || '[]');
		o.t = Date.now();
		arr.push(o);
		Services.prefs.setCharPref('extensions.zotero.bettertranslate.maxdbg', JSON.stringify(arr.slice(-8)));
	} catch (e) {}
}
function addOutsideClosers(st) {
	// 只清理旧监听；绝不在绑定/显示时把弹窗关掉
	const seen = new Set();
	const handlers = [];
	const h = (e) => {
		try {
			if (!st.ovVisible || !st.ovEl) return;
			const path = (e.composedPath && e.composedPath()) || [];
			const inDom = !!(e.target && st.ovEl.contains(e.target));
			const r = st.ovEl.getBoundingClientRect();
			const x = e.clientX, y = e.clientY;
			const inRect = !!(x != null && y != null && r.width > 0 && r.height > 0
				&& x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1);
			if (path.indexOf(st.ovEl) >= 0) return;
			// 刚点过最大化/还原的 400ms 内忽略外部点击（避免按钮位移后被当成"点外面"）
			if (Date.now() - (st._maxT || 0) < 400) return;
			if (inDom) return;
			if (inRect) return;
			noteMaxDbg({ ev: e.type, tgt: (e.target && (e.target.className || e.target.nodeName)) || '', inDom, inRect, maxed: !!st.maxed });
			closeOverlay(st);
		} catch (err) {}
	};
	(function walk(winDoc, depth) {
		try {
			if (!winDoc || depth > 4 || seen.has(winDoc)) return;
			seen.add(winDoc);
			winDoc.addEventListener('mousedown', h, true);
			winDoc.addEventListener('pointerdown', h, true);
			handlers.push(() => { try { winDoc.removeEventListener('mousedown', h, true); } catch (e) {} try { winDoc.removeEventListener('pointerdown', h, true); } catch (e) {} });
			const w = winDoc.defaultView;
			if (w && w.frames) {
				for (let i = 0; i < w.frames.length; i++) {
					try { walk(w.frames[i].document, depth + 1); } catch (e) {}
				}
			}
		} catch (e) {}
	})(st.doc, 0);
	for (const off of (st.ovCleanup || []).splice(0)) { try { off(); } catch (e) {} }
	st.ovCleanup = handlers;
}
const POPUP_ICONS = {
	dir: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" shape-rendering="geometricPrecision" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M2.5 5.6 8 2.8l5.5 2.8v5L8 13.2l-5.5-2.8z"/><path d="M2.5 5.6 8 8.4l5.5-2.8M8 8.4v4.8"/></svg>',
	copy: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" shape-rendering="geometricPrecision" stroke-linejoin="round" aria-hidden="true"><rect x="5.6" y="5.6" width="8" height="8" rx="1.6"/><path d="M10.6 5.6V3.9a1.2 1.2 0 0 0-1.2-1.2H3.9a1.2 1.2 0 0 0-1.2 1.2v5.5a1.2 1.2 0 0 0 1.2 1.2h1.7"/></svg>',
	bookmark: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" shape-rendering="geometricPrecision" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M4 2.6h8v10.8L8 10.6l-4 2.8z"/></svg>'
};
const READER_TOOLBAR_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M3.2 3.2h13.6c.9 0 1.6.7 1.6 1.6v7.7c0 .9-.7 1.6-1.6 1.6h-5.3l-4.1 3v-3H3.2c-.9 0-1.6-.7-1.6-1.6V4.8c0-.9.7-1.6 1.6-1.6Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/><text x="10" y="12.2" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif" font-size="8.2" font-weight="600" fill="currentColor">译</text></svg>`;
function setActionBtn(btn, iconKey, label) {
	if (!btn) return;
	btn.innerHTML = (POPUP_ICONS[iconKey] || '') + '<span>' + label + '</span>';
	btn.title = label;
}

function bindOverlayResize(st) {
	try {
		if (st._resizeBound || !st.doc || !st.doc.defaultView) return;
		st._resizeBound = true;
		let raf = 0;
		st.doc.defaultView.addEventListener('resize', () => {
			if (raf) st.doc.defaultView.cancelAnimationFrame(raf);
			raf = st.doc.defaultView.requestAnimationFrame(() => { raf = 0; fitOverlay(st); refreshReadMetrics(st); });
		});
	} catch (e) {}
}
function ensureOverlay(st) {
	if (st.ovEl) return st.ovEl;
	bindOverlayResize(st);
	const doc = st.doc;
	try { installButtonTooltips(doc); } catch (e) {}
	const ov = doc.createElement('div');
	ov.className = 'tpz-ov';
	const svgMax = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" shape-rendering="geometricPrecision"><path d="M9.6 2.6h3.8v3.8M6.4 13.4H2.6V9.6M13.4 2.6 9.2 6.8M2.6 13.4l4.2-4.2"/></svg>';
	const svgRestore = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision" aria-hidden="true"><path d="M2.1 2.9h3.4l1.7 1.7v8.5H2.1z"/><path d="M5.5 2.9v1.7h1.7"/><path d="M3.3 7h2.8M3.3 9.3h2.8"/><path d="M8.8 2.9h3.4l1.7 1.7v8.5H8.8z"/><path d="M12.2 2.9v1.7h1.7"/><path d="M10 7h2.8M10 9.3h2.8"/></svg>';
	const svgReset = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision" aria-hidden="true"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>';
	const zoom = '<span class="tpz-zoom" title="字号"><button type="button" class="tpz-zbtn" data-e="fzdec" title="缩小">A−</button><button type="button" class="tpz-zbtn" data-e="fzinc" title="放大">A+</button><button type="button" class="tpz-zbtn tpz-zreset" data-e="fzreset" title="重置为默认字号" aria-label="重置字号">' + svgReset + '</button></span>';
	ov.innerHTML = `
		<div class="tpz-head">
			<div class="tpz-tabs">
				<button type="button" class="tpz-tab is-on" data-e="tab-trans" title="翻译">翻译</button>
				<button type="button" class="tpz-tab" data-e="tab-compare" title="PDF 原文与译文左右对照">对照</button>
				<button type="button" class="tpz-tab" data-e="tab-read" title="提炼">提炼</button>
				<button type="button" class="tpz-tab" data-e="tab-fav" title="收藏">收藏</button>
			</div>
			<div class="tpz-headtools">
				<button type="button" class="tpz-ibtn" data-e="cmprestore" disabled hidden title="打开已最小化的对照窗口" aria-label="打开已最小化的对照窗口">${svgRestore}</button>
				<button type="button" class="tpz-ibtn" data-e="max" title="最大化">${svgMax}</button>
				<button type="button" class="tpz-ibtn tpz-close" data-e="close" title="关闭">✕</button>
			</div>
		</div>
		<div class="tpz-pane" data-e="pane-trans">
			<div class="tpz-pair" data-e="pair">
				<div class="tpz-phon" data-e="phon"></div>
				<div class="tpz-out" contenteditable="true" data-e="out"></div>
				<div class="tpz-wordhint" data-e="wordhint" hidden>悬停原文中的单词/短语，可高亮译文中对应片段</div>
			</div>
			<div class="tpz-actions">
				<button type="button" class="tpz-action" data-e="copy" title="复制译文"></button>
				<button type="button" class="tpz-action" data-e="fav" title="收藏原文"></button>
				<button type="button" class="tpz-action" data-e="favopen" title="打开收藏"></button>
				${zoom}
			</div>
		</div>
		<div class="tpz-pane" data-e="pane-fav" hidden>
			<div class="tpz-fbar" data-e="fbar"></div>
			<div class="tpz-flist" data-e="flist"></div>
			<div class="tpz-ffoot">
				<button type="button" class="tpz-linkbtn" data-e="openfav" title="打开本地收藏文件">打开本地收藏</button>
				<span class="tpz-fcount" data-e="fcount"></span>
				${zoom}
			</div>
		</div>
		<div class="tpz-pane tpz-readpane" data-e="pane-read" hidden>
			<div class="tpz-card" data-e="rcard"></div>
			<div class="tpz-readbar">
				<button type="button" class="tpz-tagbtn tpz-fullbtn" data-e="fulltext" title="全文提取：根据整篇文献全文提取字段">全文提取</button>
				<button type="button" class="tpz-tagbtn" data-e="tagall" title="变量转标签">变量转标签</button>
				<button type="button" class="tpz-tagbtn" data-e="copynote" title="复制到笔记">复制到笔记</button>
				${zoom}
			</div>
		</div>
		<div class="tpz-pane tpz-cmppane" data-e="pane-compare" hidden>
			<div class="tpz-cmpview" data-e="cmpview">
				<div class="tpz-cmpcol">
					<div class="tpz-cmpcolh">
						<span class="tpz-cmptitle">
							<span class="tpz-cmpwinbtns">
								<button type="button" class="tpz-cmpwinbtn" data-e="cmpcloseL" title="关闭原文页面" aria-label="关闭原文页面">✕</button>
								<button type="button" class="tpz-cmpwinbtn" data-e="cmpminL" title="最小化原文页面" aria-label="最小化原文页面">－</button>
							</span>
							<span>原文 PDF</span>
						</span>
					</div>
					<div class="tpz-cmpcanvas" data-e="cmpwrapL">
						<div class="tpz-cmpstack" data-e="cmpleft"></div>
					</div>
				</div>
				<div class="tpz-cmpcol">
					<div class="tpz-cmpcolh">
						<span class="tpz-cmptitle">
							<span class="tpz-cmpwinbtns">
								<button type="button" class="tpz-cmpwinbtn" data-e="cmpcloseR" title="关闭译文页面" aria-label="关闭译文页面">✕</button>
								<button type="button" class="tpz-cmpwinbtn" data-e="cmpminR" title="最小化译文页面" aria-label="最小化译文页面">－</button>
							</span>
							<span>译文 PDF</span>
						</span>
						<span class="tpz-cmpheadacts" data-e="cmpheadacts">
							<button type="button" class="tpz-cmpbtn" data-e="cmpgen" title="使用当前 AI 服务翻译整篇 PDF，保留原版式">生成译文</button>
							<button type="button" class="tpz-cmpbtn" data-e="cmpattach" disabled title="保存译文 PDF 到 Zotero 本地存储，并添加为当前文献的附件">保存为附件</button>
							<button type="button" class="tpz-cmpbtn" data-e="cmphistory" disabled title="选择已有的历史译文并打开">历史译文</button>
						</span>
					</div>
					<div class="tpz-cmpcanvas" data-e="cmpwrapR">
						<div class="tpz-cmpstack" data-e="cmpright"></div>
					</div>
				</div>
			</div>
		</div>
		<div class="tpz-toast" data-e="toast"></div>`;
	(doc.body || doc.documentElement).appendChild(ov);
	st.ovEl = ov;
	const q = (k) => ov.querySelector('[data-e=' + k + ']');
	st.phonEl = q('phon'); st.outEl = q('out');
	st.pairEl = q('pair'); st.scrollEl = st.pairEl;
	st.wordHintEl = q('wordhint');
	try { const _c = loadSettings(); st.fontSize = Number(_c && _c.ui && _c.ui.fontSize) || DEFAULT_FONT_SIZE; } catch (e) {}
	if (st.pairEl) st.pairEl.style.setProperty('--tpz-fs', (st.fontSize || DEFAULT_FONT_SIZE) + 'px');
	if (st.outEl) st.outEl.style.setProperty('--tpz-fs', (st.fontSize || DEFAULT_FONT_SIZE) + 'px');
	st.copyBtn = q('copy'); st.favBtn = q('fav'); st.favOpenBtn = q('favopen');
	st.closeBtn = q('close'); st.maxBtn = q('max');
	// 双击标题栏最大化/还原；双击页签或按钮不触发
	const headEl = ov.querySelector('.tpz-head');
	if (headEl) {
		headEl.addEventListener('dblclick', (e) => {
			try {
				if (e.target.closest && e.target.closest('button, .tpz-tab, .tpz-ibtn, .tpz-headtools, input, a')) return;
				e.preventDefault();
				e.stopPropagation();
				toggleMax(st);
			} catch (err) {}
		});
	}
	st.tabBtns = { trans: q('tab-trans'), fav: q('tab-fav'), read: q('tab-read'), compare: q('tab-compare') };
	st.panes = { trans: q('pane-trans'), fav: q('pane-fav'), read: q('pane-read'), compare: q('pane-compare') };
	try { applyPopupTabVisibility(st); } catch (e) {}
	st.fbarEl = q('fbar'); st.flistEl = q('flist'); st.fcountEl = q('fcount');
	st.openFavBtn = q('openfav'); st.rcardEl = q('rcard'); st.fullBtn = q('fulltext'); st.tagAllBtn = q('tagall'); st.copyNoteBtn = q('copynote');
	st.cmpLeft = q('cmpleft'); st.cmpRight = q('cmpright'); st.cmpWrapL = q('cmpwrapL'); st.cmpWrapR = q('cmpwrapR');
	st.cmpGen = q('cmpgen'); st.cmpAttach = q('cmpattach');
	st.cmpViewEl = q('cmpview'); st.cmpColL = st.cmpWrapL && st.cmpWrapL.closest ? st.cmpWrapL.closest('.tpz-cmpcol') : null;
	st.cmpColR = st.cmpWrapR && st.cmpWrapR.closest ? st.cmpWrapR.closest('.tpz-cmpcol') : null;
	st.cmpCloseL = q('cmpcloseL'); st.cmpCloseR = q('cmpcloseR'); st.cmpMinL = q('cmpminL'); st.cmpMinR = q('cmpminR');
	st.cmpRestoreBtn = q('cmprestore'); st.cmpHistory = q('cmphistory');
	st.toastEl = q('toast');

	setActionBtn(st.copyBtn, 'copy', '复制译文');
	setActionBtn(st.favBtn, 'bookmark', '收藏原文');
	setActionBtn(st.favOpenBtn, 'dir', '打开收藏');
	if (st.favBtn) st.favBtn.title = '把当前选中的原文存入译读笔记';
	if (st.favOpenBtn) st.favOpenBtn.title = '打开收藏页';

	st.copyBtn.addEventListener('click', () => {
		const t = outTranslationText(st).trim() || st.lastText;
		if (t) { copyText(doc, t); setNote(st, '已复制译文'); }
	});
	st.favBtn.addEventListener('click', () => appendFavorite(st));
	st.favOpenBtn.addEventListener('click', () => { try { toggleFavPane(st, true); } catch (e) {} });
	st.closeBtn.addEventListener('click', () => closeOverlay(st));
	st.maxBtn.addEventListener('click', () => toggleMax(st));
	for (const [k, b] of Object.entries(st.tabBtns)) if (b) b.addEventListener('click', () => setTab(st, k));
	if (st.fullBtn) st.fullBtn.addEventListener('click', () => {
		extractFullTextVars(st).catch((e) => flash(st, '全文提取失败：' + ((e && e.message) || e)));
	});
	if (st.tagAllBtn) st.tagAllBtn.addEventListener('click', () => addVarTags(st, 'all'));
	if (st.copyNoteBtn) st.copyNoteBtn.addEventListener('click', () => {
		copyVarsToNote(st).catch((e) => {
			const msg = String((e && e.message) || e);
			noteDiag('throw:' + msg);
			flash(st, '复制到笔记失败：' + msg);
		});
	});
	if (st.cmpGen) st.cmpGen.addEventListener('click', () => {
		pdfStartCompareGeneration(st).catch((e) => flash(st, '生成译文失败：' + ((e && e.message) || e)));
	});
	if (st.cmpAttach) st.cmpAttach.addEventListener('click', () => pdfAttachCompareTranslation(st));
	if (st.cmpHistory) st.cmpHistory.addEventListener('click', () => {
		pdfOpenHistoryMenu(st).catch((e) => flash(st, '读取历史译文失败：' + ((e && e.message) || e)));
	});
	if (st.cmpRestoreBtn) st.cmpRestoreBtn.addEventListener('click', () => { try { pdfRestoreCompareSides(st); } catch (e) {} });
	if (st.cmpCloseL) st.cmpCloseL.addEventListener('click', () => { try { pdfCloseCompareSide(st, 'L'); } catch (e) {} });
	if (st.cmpCloseR) st.cmpCloseR.addEventListener('click', () => { try { pdfCloseCompareSide(st, 'R'); } catch (e) {} });
	if (st.cmpMinL) st.cmpMinL.addEventListener('click', () => { try { pdfMinimizeCompareSide(st, 'L'); } catch (e) {} });
	if (st.cmpMinR) st.cmpMinR.addEventListener('click', () => { try { pdfMinimizeCompareSide(st, 'R'); } catch (e) {} });
	if (st.openFavBtn) st.openFavBtn.addEventListener('click', () => { const r = revealFavFile(); flash(st, r ? ('已打开：' + r) : '无法定位收藏文件'); });

	// 字号：全局记忆
	let fz = DEFAULT_FONT_SIZE;
	try {
		const ui = (loadSettings().ui || {});
		if (typeof ui.fontSize === 'number' && ui.fontSize >= 11 && ui.fontSize <= 26) fz = ui.fontSize;
	} catch (e) {}
	st.fontSize = fz;
	ov.style.setProperty('--tpz-fs', fz + 'px');
	const applyFont = (delta, absolute) => {
		const cur = Number(st.fontSize) || DEFAULT_FONT_SIZE;
		const n = absolute != null
			? Math.max(11, Math.min(26, absolute))
			: Math.max(11, Math.min(26, cur + delta));
		if (n === st.fontSize) return;
		st.fontSize = n;
		if (st.ovEl) st.ovEl.style.setProperty('--tpz-fs', n + 'px');
		if (st.pairEl) st.pairEl.style.setProperty('--tpz-fs', n + 'px');
		if (st.outEl) st.outEl.style.setProperty('--tpz-fs', n + 'px');
		try {
			const cfg = loadSettings();
			if (!cfg.ui || typeof cfg.ui !== 'object') cfg.ui = {};
			cfg.ui.fontSize = n;
			saveSettings(cfg);
		} catch (e) {}
		try { refreshReadMetrics(st); } catch (e) {}
		fitOverlay(st);
	};
	for (const b of ov.querySelectorAll('[data-e=fzdec]')) b.addEventListener('click', (e) => { e.stopPropagation(); applyFont(-1); });
	for (const b of ov.querySelectorAll('[data-e=fzinc]')) b.addEventListener('click', (e) => { e.stopPropagation(); applyFont(1); });
	for (const b of ov.querySelectorAll('[data-e=fzreset]')) b.addEventListener('click', (e) => { e.stopPropagation(); applyFont(0, DEFAULT_FONT_SIZE); });

	st.outEl.addEventListener('input', () => {
		st.outDirty = true; st.resultText = outTranslationText(st);
		st._wordSeq++; resetHover(st); clearWordHighlights(st);
	});
	st.outEl.addEventListener('mousemove', (e) => onHoverMove(st, e));
	st.outEl.addEventListener('mouseleave', () => clearHover(st));
	st.outEl.addEventListener('mousedown', (e) => {
		if (!e.target.closest || !e.target.closest('.tpz-lp-src')) clearHover(st);
	});
	// Esc：先退出全屏，再关闭弹窗
	st._esc = (e) => {
		try {
			if (e.key !== 'Escape') return;
			if (st._cmp && st._cmp.historyOpen) {
				e.preventDefault();
				e.stopPropagation();
				pdfCloseHistoryMenu(st, false);
				return;
			}
			if (st.maxed) { toggleMax(st); return; }
			if (st.ovVisible) closeOverlay(st);
		} catch (err) {}
	};
	try { doc.addEventListener('keydown', st._esc, true); } catch (e) {}

	// 拖动：只移动位置
	const startDrag = (e) => {
		if (st.maxed) return;
		if (e.button !== undefined && e.button !== 0 && e.type === 'mousedown') return;
		if (e.target.closest('button, input, select, textarea, .tpz-out, .tpz-vdef, .tpz-flist, .tpz-cmpview, .tpz-cmpstack, .tpz-histmenu, [contenteditable="true"]')) return;
		e.preventDefault();
		e.stopPropagation();
		const r = ov.getBoundingClientRect();
		const dx = (e.clientX != null ? e.clientX : 0) - r.left;
		const dy = (e.clientY != null ? e.clientY : 0) - r.top;
		const W = doc.defaultView;
		const mv = (ev) => {
			const cx = ev.clientX != null ? ev.clientX : 0;
			const cy = ev.clientY != null ? ev.clientY : 0;
			const vw = W.innerWidth, vh = W.innerHeight;
			ov.style.left = Math.max(4, Math.min(cx - dx, vw - 80)) + 'px';
			ov.style.top = Math.max(4, Math.min(cy - dy, vh - 50)) + 'px';
			try { pdfPositionNativeReaders(st); } catch (e) {}
		};
		const up = (ev) => {
			try { ev.stopPropagation(); } catch (e) {}
			try { pdfPositionNativeReaders(st); } catch (e) {}
			W.removeEventListener('mousemove', mv, true); W.removeEventListener('mouseup', up, true);
			W.removeEventListener('pointermove', mv, true); W.removeEventListener('pointerup', up, true);
		};
		W.addEventListener('mousemove', mv, true); W.addEventListener('mouseup', up, true);
		W.addEventListener('pointermove', mv, true); W.addEventListener('pointerup', up, true);
	};
	ov.addEventListener('mousedown', startDrag);
	ov.addEventListener('pointerdown', startDrag);
	ov.addEventListener('pointerdown', (ev) => {
		if (ev && ev.button !== 0) return;
		if (st.tab !== 'compare') return;
		try { pdfNativeClearCompareSelection(st); } catch (e) {}
	}, true);
	return ov;
}

function setTab(st, name) {
	if (!st.ovEl) return;
	let visibleTabs = ['trans'];
	try { visibleTabs = applyPopupTabVisibility(st); } catch (e) {}
	if (visibleTabs.indexOf(name) < 0) name = 'trans';
	if (name !== 'fav') {
		try { if (st.favCloseSort) st.favCloseSort(); } catch (e) {}
		try { if (st.favExitDel) st.favExitDel(); } catch (e) {}
	}
	if (name !== 'compare' && st._cmp && st._cmp.historyOpen) {
		try { pdfCloseHistoryMenu(st, false); } catch (e) {}
	}
	st.tab = name;
	if (name !== 'compare') { try { pdfNativeClearCompareSelection(st); } catch (e) {} }
	if (st.cmpRestoreBtn) st.cmpRestoreBtn.hidden = name !== 'compare';
	for (const k of ['trans', 'fav', 'read', 'compare']) {
		if (st.tabBtns[k]) st.tabBtns[k].classList.toggle('is-on', k === name);
		if (st.panes[k]) st.panes[k].hidden = (k !== name);
	}
	if (name === 'fav') renderFavPane(st);
	if (name === 'read') renderReadPane(st);
	if (name === 'compare') {
		if (!st.maxed) { try { toggleMax(st); } catch (e) {} }
		pdfEnsureCompareView(st);
		try {
			st.doc.defaultView.setTimeout(() => {
				try { pdfPositionNativeReaders(st); } catch (e) {}
			}, 80);
		} catch (e) {}
	}
	try { pdfPositionNativeReaders(st); } catch (e) {}
	fitOverlay(st);
}
function refreshReadMetrics(st) {
	try { if (st && st.rcardEl) sizeReadLabels(st.rcardEl); } catch (e) {}
}
function toggleMax(st) {
	if (!st.ovEl) return;
	st.maxed = !st.maxed;
	st._maxT = Date.now();
	st.ovEl.classList.toggle('tpz-max', !!st.maxed);
	if (st.maxBtn) st.maxBtn.title = st.maxed ? '还原' : '最大化';
	if (st.maxed) {
		const reader = readerForDocument(st.doc);
		if (reader) installTabsCloseGuard(reader._window);
	}
	noteMaxDbg({ ev: 'toggleMax', maxed: !!st.maxed });
	if (!st.maxed) {
		st.ovEl.style.width = '';
		// 还原时确保浮层仍然可见（防止被外部点击判定误关）
		if (st.ovVisible) {
			st.ovEl.classList.add('tpz-show');
			st.ovEl.style.opacity = '1';
			st.ovEl.style.pointerEvents = 'auto';
		}
		fitOverlay(st);
	}
	try { refreshReadMetrics(st); } catch (e) {}
	try { pdfPositionNativeReaders(st); } catch (e) {}
}
function flash(st, msg) {
	try {
		if (!msg || !st.toastEl) return;
		st.toastEl.textContent = msg;
		st.toastEl.classList.add('is-on');
		clearTimeout(st._toastTimer);
		st._toastTimer = setTimeout(() => { try { st.toastEl.classList.remove('is-on'); } catch (e) {} }, 1800);
	} catch (e) {}
}

/* ---------------- 点词对照 ---------------- */
function clearWordHighlights(st) {
	try {
		if (!st || !st.outEl) return;
		st.outEl.querySelectorAll('mark.tpz-hl').forEach((m) => {
			const p = m.parentNode;
			if (!p) return;
			while (m.firstChild) p.insertBefore(m.firstChild, m);
			p.removeChild(m);
			p.normalize();
		});
	} catch (e) {}
}
function highlightTranslationMatch(st, transEl, needle, word) {
	if (!st || !st.doc || !transEl) return false;
	const needleText = String(needle || '').trim();
	if (!needleText) return false;
	try {
		const doc = st.doc;
		const walker = doc.createTreeWalker(transEl, 4, null); // 4 = NodeFilter.SHOW_TEXT
		const nodes = [];
		let full = '';
		let n;
		while ((n = walker.nextNode())) {
			const v = n.nodeValue || '';
			if (!v) continue;
			nodes.push({ node: n, start: full.length, end: full.length + v.length });
			full += v;
		}
		if (!full || !nodes.length) return false;
		let idx = full.indexOf(needleText);
		let len = needleText.length;
		if (idx < 0) idx = full.toLowerCase().indexOf(needleText.toLowerCase());
		if (idx < 0 || !len) return false;
		const startInfo = nodes.find((x) => idx >= x.start && idx < x.end);
		const endPos = idx + len;
		const endInfo = nodes.find((x) => endPos > x.start && endPos <= x.end);
		if (!startInfo || !endInfo) return false;
		// 只在同一个文本节点内高亮，避免跨元素切分造成译文 DOM 损坏
		if (startInfo.node !== endInfo.node) return false;
		const node = startInfo.node;
		const startOff = idx - startInfo.start;
		const endOff = endPos - startInfo.start;
		if (startOff < 0 || endOff > String(node.nodeValue || '').length) return false;
		const parent = node.parentNode;
		if (!parent) return false;
		node.splitText(endOff);
		const middle = node.splitText(startOff);
		const mark = doc.createElement('mark');
		mark.className = 'tpz-hl';
		if (word) mark.title = '原文：' + word;
		parent.replaceChild(mark, middle);
		mark.appendChild(middle);
		return true;
	} catch (e) {
		return false;
	}
}
let _wordSeg = null;
function wordAtOffset(text, offset) {
	const s = String(text || '');
	if (!s) return '';
	const off = Math.max(0, Math.min(Number(offset) || 0, s.length));
	const tryAt = (i) => {
		if (i < 0 || i >= s.length) return '';
		if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
			try {
				if (!_wordSeg) _wordSeg = new Intl.Segmenter(undefined, { granularity: 'word' });
				for (const part of _wordSeg.segment(s)) {
					if (i >= part.index && i < part.index + part.segment.length) {
						return part.isWordLike ? part.segment : '';
					}
				}
				return '';
			} catch (e) {}
		}
		const isWord = (ch) => /[\p{L}\p{N}\p{M}'’-]/u.test(ch);
		if (!isWord(s[i])) return '';
		// 无 Intl.Segmenter 时，CJK 取单字，避免把整句当成一个词
		if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(s[i])) return s[i];
		let a = i, b = i + 1;
		while (a > 0 && isWord(s[a - 1])) a--;
		while (b < s.length && isWord(s[b])) b++;
		return s.slice(a, b);
	};
	return tryAt(off) || tryAt(off - 1);
}
function sourceAtPoint(st, x, y) {
	const doc = st.doc;
	let node = null, offset = 0;
	try {
		if (doc.caretPositionFromPoint) {
			const p = doc.caretPositionFromPoint(x, y);
			if (p) { node = p.offsetNode; offset = p.offset; }
		} else if (doc.caretRangeFromPoint) {
			const r = doc.caretRangeFromPoint(x, y);
			if (r) { node = r.startContainer; offset = r.startOffset; }
		}
	} catch (e) { return null; }
	if (!node || node.nodeType !== 3) return null;
	const parent = node.parentElement;
	const srcLine = parent && parent.closest ? parent.closest('.tpz-lp-src') : null;
	if (!srcLine || !st.outEl.contains(srcLine)) return null;
	const lp = srcLine.closest('.tpz-lp');
	const transLine = lp && lp.querySelector('.tpz-lp-trans');
	if (!transLine) return null;
	const word = wordAtOffset(node.nodeValue || '', offset);
	if (!word) return null;
	const srcText = String(srcLine.textContent || '').trim();
	const transText = String(transLine.textContent || '').trim();
	if (!srcText || !transText) return null;
	return { srcLine, transLine, word, srcText, transText };
}
function resetHover(st) {
	if (!st) return;
	if (st._hoverT) { clearTimeout(st._hoverT); st._hoverT = 0; }
	st._hoverSrc = null;
	st._hoverWord = '';
}
function clearHover(st) {
	if (!st) return;
	const had = !!(st._hoverSrc || st._hoverWord || st._hoverT);
	resetHover(st);
	if (had) {
		st._wordSeq++;
		clearWordHighlights(st);
	}
}
function onHoverMove(st, e) {
	if (!st || !st.outEl || !st.wordLink || st.busy || st.err || st.wordText) return;
	const hit = sourceAtPoint(st, e.clientX, e.clientY);
	if (!hit) { clearHover(st); return; }
	if (st._hoverSrc === hit.srcLine && st._hoverWord === hit.word) return;
	resetHover(st);
	st._hoverSrc = hit.srcLine;
	st._hoverWord = hit.word;
	st._wordSeq++;
	clearWordHighlights(st);
	st._hoverT = setTimeout(() => {
		if (!st._hoverSrc || !st._hoverWord) return;
		doWordAlign(st, hit.srcText, hit.transText, hit.word, hit.transLine);
	}, 320);
}
async function doWordAlign(st, srcText, transText, word, transLine) {
	const cfg = loadSettings();
	if (!cfg || !cfg.ui || cfg.ui.wordLink === false) return;
	const seq = ++st._wordSeq;
	clearWordHighlights(st);
	const ck = alignCacheKey(srcText, transText, word);
	const cached = alignCacheGet(ck);
	if (cached !== undefined) {
		if (cached) {
			if (!highlightTranslationMatch(st, transLine, cached, word)) flash(st, '未能定位：' + cached);
		} else {
			flash(st, '未找到「' + word + '」的对应译文');
		}
		return;
	}
	try {
		const match = await aiAlignWord(srcText, transText, word, cfg);
		if (seq !== st._wordSeq || !st.ovEl || !st.ovEl.isConnected) return;
		alignCacheSet(ck, match);
		if (!match) {
			flash(st, '未找到「' + word + '」的对应译文');
			return;
		}
		if (!highlightTranslationMatch(st, transLine, match, word)) {
			flash(st, '未能定位：' + match);
		}
	} catch (e) {
		if (seq !== st._wordSeq) return;
		flash(st, '点词对照失败：' + ((e && e.message) || e));
	}
}

/* ---------------- 收藏页 ---------------- */
const FAV_KINDS = [['all', '全部'], ['word', '单词'], ['phrase', '短语'], ['sentence', '句子'], ['paragraph', '段落']];
const FAV_SORTS = [['file', '原顺序'], ['new', '时间 新→旧'], ['old', '时间 旧→新'], ['doc', '按文献']];
function kindOfSrc(t) {
	const s = String(t || '').trim();
	if (!s) return 'phrase';
	if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(s)) {
		const n = (s.match(/[。！？!?](?=\s|$)/g) || []).length;
		if (n >= 2) return 'paragraph';
		if (/[。！？!?]$/.test(s)) return 'sentence';
		return s.length <= 4 ? 'word' : 'phrase';
	}
	if (!/\s/.test(s)) return 'word';
	const n = (s.match(/[.!?。！？](?=\s|$)/g) || []).length;
	if (n >= 2) return 'paragraph';
	if (/[.!?。！？]$/.test(s)) return 'sentence';
	return 'phrase';
}
function elOf(doc, tag, cls, text) {
	const n = doc.createElement(tag);
	if (cls) n.className = cls;
	if (text != null) n.textContent = text;
	return n;
}
function svgEl(doc, tag, attrs) {
	const n = doc.createElementNS('http://www.w3.org/2000/svg', tag);
	if (attrs) Object.keys(attrs).forEach(k => n.setAttribute(k, attrs[k]));
	return n;
}
function hasTextSelection(doc) {
	try {
		const w = doc && doc.defaultView;
		const sel = (w && w.getSelection) ? w.getSelection() : (doc && doc.getSelection ? doc.getSelection() : null);
		return !!(sel && !sel.isCollapsed && String(sel).trim());
	} catch (e) { return false; }
}
async function renderFavPane(st) {
	if (!st.ovEl) return;
	const doc = st.doc;
	if (!st.fbarBuilt && st.fbarEl) {
		st.fbarBuilt = true;
		st.fchips = {};
		let bSort = null, bDel = null, bLocal = null, sortWrap = null, sortMenu = null;
		let sortOpen = false;
		const sortLabel = () => {
			const mode = st.favSort || 'file';
			return (FAV_SORTS.find(x => x[0] === mode) || FAV_SORTS[0])[1];
		};
		const syncSortMenu = () => {
			if (bSort) bSort.title = '排序：' + sortLabel();
			if (sortMenu) {
				const mode = st.favSort || 'file';
				for (const opt of sortMenu.querySelectorAll('.tpz-fsortopt')) {
					const on = opt.getAttribute('data-sort-mode') === mode;
					opt.classList.toggle('is-on', on);
					opt.setAttribute('aria-checked', on ? 'true' : 'false');
				}
			}
		};
		const closeSortMenu = () => {
			sortOpen = false;
			if (sortMenu) sortMenu.hidden = true;
			if (bSort) { bSort.classList.remove('is-open'); bSort.setAttribute('aria-expanded', 'false'); }
		};
		const openSortMenu = () => {
			if (!sortMenu) return;
			syncSortMenu();
			sortOpen = true;
			sortMenu.hidden = false;
			if (bSort) { bSort.classList.add('is-open'); bSort.setAttribute('aria-expanded', 'true'); }
		};
		const syncDelBtn = () => {
			if (!bDel) return;
			const n = st.favDelSel ? st.favDelSel.size : 0;
			const active = !!st.favDelMode;
			bDel.classList.toggle('is-armed', active);
			bDel.setAttribute('aria-pressed', active ? 'true' : 'false');
			if (active) {
				bDel.title = n ? ('点击删除已勾选的 ' + n + ' 条收藏') : '未勾选条目，再次点击可取消删除模式';
				bDel.setAttribute('aria-label', n ? '删除已选收藏' : '取消删除');
			} else {
				bDel.title = '删除收藏（进入勾选模式）';
				bDel.setAttribute('aria-label', '删除');
			}
		};
		const clearDel = (rerender) => {
			if (!st.favDelMode && (!st.favDelSel || !st.favDelSel.size)) return;
			st.favDelMode = false;
			st.favDelSel = new Set();
			syncDelBtn();
			if (rerender) renderFavList(st);
		};
		const onDocDown = (ev) => {
			if (!sortOpen) return;
			if (sortWrap && ev.target && sortWrap.contains(ev.target)) return;
			closeSortMenu();
		};
		try {
			st.doc.addEventListener('pointerdown', onDocDown, true);
			st.doc.addEventListener('mousedown', onDocDown, true);
		} catch (e) {}

		for (const [k, label] of FAV_KINDS) {
			const c = elOf(doc, 'span', 'tpz-fchip');
			const sm = elOf(doc, 'small');
			c.append(doc.createTextNode(label + ' '), sm);
			st.fchips[k] = { el: c, n: sm };
			c.addEventListener('click', () => { closeSortMenu(); clearDel(false); st.favKind = k; renderFavList(st); });
			st.fbarEl.appendChild(c);
		}
		const right = elOf(doc, 'div', 'tpz-fbar-right');
		const box = elOf(doc, 'span', 'tpz-fsearch');
		const ico = elOf(doc, 'span', 'tpz-fsearch-ico', '🔍');
		ico.setAttribute('aria-hidden', 'true');
		box.appendChild(ico);
		const inp = elOf(doc, 'input');
		inp.type = 'search'; inp.placeholder = '搜索'; inp.setAttribute('aria-label', '搜索收藏');
		inp.addEventListener('input', () => { closeSortMenu(); clearDel(false); st.favQuery = inp.value; renderFavList(st); });
		inp.addEventListener('mousedown', (e) => e.stopPropagation());
		box.appendChild(inp);
		right.appendChild(box);
		const mkAct = (label, title, aria, cls, e, parent) => {
			const b = elOf(doc, 'button', 'tpz-fchip ' + cls);
			b.type = 'button';
			b.textContent = label;
			b.title = title;
			b.setAttribute('aria-label', aria);
			b.setAttribute('data-e', e);
			(parent || right).appendChild(b);
			return b;
		};
		sortWrap = elOf(doc, 'span', 'tpz-fsortwrap');
		right.appendChild(sortWrap);
		bSort = mkAct('⇅ 排序', '排序', '排序', 'tpz-fsortbtn', 'fav-sort', sortWrap);
		bSort.setAttribute('aria-haspopup', 'menu');
		bSort.setAttribute('aria-expanded', 'false');
		sortMenu = elOf(doc, 'div', 'tpz-fsortmenu');
		sortMenu.setAttribute('role', 'menu');
		sortMenu.hidden = true;
		sortWrap.appendChild(sortMenu);
		for (const [mode, label] of FAV_SORTS) {
			const opt = elOf(doc, 'button', 'tpz-fsortopt', label);
			opt.type = 'button';
			opt.title = label;
			opt.setAttribute('role', 'menuitemradio');
			opt.setAttribute('aria-checked', 'false');
			opt.setAttribute('data-sort-mode', mode);
			opt.addEventListener('click', (ev) => {
				ev.stopPropagation();
				st.favSort = mode;
				closeSortMenu();
				syncSortMenu();
				renderFavList(st);
				if (st.flistEl) st.flistEl.scrollTop = 0;
				flash(st, '排序：' + label);
			});
			sortMenu.appendChild(opt);
		}
		bDel = mkAct('🗑 删除', '删除收藏（进入勾选模式）', '删除', 'tpz-fdel', 'fav-del');
		bDel.setAttribute('aria-pressed', 'false');
		bLocal = mkAct('★ 本地', '打开本地收藏文件', '本地', 'tpz-flocal', 'fav-local');
		st.fbarEl.appendChild(right);
		st.fSearch = inp;
		st.favCloseSort = closeSortMenu;
		st.favExitDel = () => clearDel(true);
		st.favSyncDel = syncDelBtn;
		syncSortMenu();
		syncDelBtn();

		bSort.addEventListener('click', (ev) => {
			ev.stopPropagation();
			if (sortOpen) closeSortMenu(); else openSortMenu();
		});
		bDel.addEventListener('click', async () => {
			if (st.favDeleting) return;
			closeSortMenu();
			try {
				if (!st.favDelMode) {
					const shown = favFilteredRows(st);
					if (!shown.length) { flash(st, '没有可删除的收藏'); return; }
					st.favDelMode = true;
					st.favDelSel = new Set();
					syncDelBtn();
					renderFavList(st);
					flash(st, '在评级列勾选要删除的条目，再点「删除」');
					return;
				}
				const idxs = Array.from(st.favDelSel || []);
				if (!idxs.length) {
					clearDel(false);
					renderFavList(st);
					flash(st, '已取消删除');
					return;
				}
				st.favDeleting = true;
				try {
					await deleteFavoriteIndices(idxs);
					st.favDelMode = false;
					st.favDelSel = new Set();
					syncDelBtn();
					await renderFavPane(st);
					try { if (FAV.refresh) FAV.refresh(); } catch (e) {}
					flash(st, '已删除 ' + idxs.length + ' 条收藏');
				} finally { st.favDeleting = false; }
			} catch (e) {
				flash(st, '删除失败：' + ((e && e.message) || e));
				st.favDelMode = false;
				st.favDelSel = new Set();
				syncDelBtn();
				renderFavList(st);
			}
		});
		bLocal.addEventListener('click', () => {
			closeSortMenu();
			const r = revealFavFile();
			flash(st, r ? ('已打开：' + r) : '无法定位收藏文件');
		});
	}
	let rows = [];
	try { rows = await parseFavorites(); } catch (e) { rows = []; }
	if (!rows.length) {
		try { if (await importFavsFromNote()) rows = await parseFavorites(); } catch (e) {}
	}
	st.favRows = rows;
	renderFavList(st);
}
function favFilteredRows(st) {
	const rows = st.favRows || [];
	const q = String(st.favQuery || '').trim().toLowerCase();
	const out = rows.filter(r => {
		if ((st.favKind || 'all') !== 'all' && kindOfSrc(r.source) !== st.favKind) return false;
		if (q && !((r.source || '').toLowerCase().includes(q) || (r.trans || '').toLowerCase().includes(q) || (r.doc || '').toLowerCase().includes(q))) return false;
		return true;
	});
	const mode = st.favSort || 'file';
	if (mode === 'new' || mode === 'old') {
		out.sort((a, b) => {
			const c = String(a.time || '').localeCompare(String(b.time || ''));
			return mode === 'old' ? c : -c;
		});
	} else if (mode === 'doc') {
		out.sort((a, b) => String(a.doc || '').localeCompare(String(b.doc || '')) || String(b.time || '').localeCompare(String(a.time || '')));
	}
	return out;
}
function favStars(rating) {
	const n = Math.max(0, Math.min(5, parseInt(rating, 10) || 0));
	return '★'.repeat(n) + '☆'.repeat(5 - n);
}
function locateSource(st, r) {
	try {
		if (!r || !r.itemId) { flash(st, '这条没有记录出处'); return; }
		const item = Zotero.Items.get(r.itemId);
		if (!item) { flash(st, '出处条目已不在库中'); return; }
		let pane = null;
		try { pane = Zotero.getActiveZoteroPane(); } catch (e) {}
		if (!pane) { try { pane = Zotero.getMainWindow().ZoteroPane; } catch (e) {} }
		if (pane && pane.selectItem) pane.selectItem(item.id);
		const t = item.getField ? (item.getField('title') || '') : '';
		flash(st, '已定位：' + (t || r.doc || '该文献'));
	} catch (e) {
		flash(st, '定位失败：' + ((e && e.message) || e));
	}
}
function renderFavList(st) {
	if (!st.ovEl) return;
	const doc = st.doc;
	const rows = st.favRows || [];
	const delMode = !!st.favDelMode;
	if (!st.favDelSel) st.favDelSel = new Set();
	const counts = { all: rows.length, word: 0, phrase: 0, sentence: 0, paragraph: 0 };
	rows.forEach(r => { counts[kindOfSrc(r.source)] = (counts[kindOfSrc(r.source)] || 0) + 1; });
	if (st.fchips) for (const [k, c] of Object.entries(st.fchips)) {
		c.n.textContent = counts[k] || 0;
		c.el.classList.toggle('is-on', (st.favKind || 'all') === k);
	}
	const shown = favFilteredRows(st);
	const list = st.flistEl;
	try { if (st.fheadEl && st.fheadEl.parentNode) st.fheadEl.parentNode.removeChild(st.fheadEl); st.fheadEl = null; } catch (e) {}
	if (list) {
		list.replaceChildren();
		if (!shown.length) list.appendChild(elOf(doc, 'div', 'tpz-empty', rows.length ? '没有匹配的条目' : '暂无收藏'));
		else {
			const head = elOf(doc, 'div', 'tpz-fhead');
			for (const t of ['类型', '原文', '译文', '评级']) head.appendChild(elOf(doc, 'span', 'tpz-fh', t));
			list.appendChild(head);
			st.fheadEl = head;
		}
		shown.forEach((r, ri) => {
			const row = elOf(doc, 'div', 'tpz-frow' + (ri % 2 ? ' is-even' : ''));
			const k = kindOfSrc(r.source);
			// 借用 Zotero Reader 的 reference-row 白名单类，避免其 pointerdown 全局拦截收藏文本的拖选
			const kindCell = elOf(doc, 'div', 'tpz-fcell tpz-fcell-kind reference-row');
			kindCell.appendChild(elOf(doc, 'span', 'tpz-fkind' + (k === 'word' ? ' w' : ''), (FAV_KINDS.find(x => x[0] === k) || [null, ''])[1]));
			row.appendChild(kindCell);
			const srcCell = elOf(doc, 'div', 'tpz-fcell reference-row');
			const ftext = elOf(doc, 'div', 'tpz-ftext', r.source || '—');
			srcCell.appendChild(ftext);
			const srcLine = elOf(doc, 'div', 'tpz-fsrc');
			srcLine.appendChild(elOf(doc, 'span', 'tpz-floc', '原文位置：'));
			srcLine.appendChild(elOf(doc, 'span', 'tpz-flocval', (r.doc || '未记录出处') + (r.page ? ' · p.' + r.page : '')));
			srcLine.title = '点击定位到该文献';
			srcLine.addEventListener('click', (ev) => { ev.stopPropagation(); if (hasTextSelection(st.doc)) return; locateSource(st, r); });
			srcCell.appendChild(srcLine);
			const timeLine = elOf(doc, 'div', 'tpz-ftime');
			timeLine.appendChild(elOf(doc, 'span', 'tpz-floc', '收藏时间：'));
			timeLine.appendChild(elOf(doc, 'span', 'tpz-flocval', r.time || '—'));
			srcCell.appendChild(timeLine);
			row.appendChild(srcCell);
			const tCell = elOf(doc, 'div', 'tpz-fcell reference-row');
			const tcell = elOf(doc, 'div', 'tpz-ftr' + (r.trans ? '' : ' is-empty'), r.trans || '补译');
			if (!r.trans) {
				tcell.title = '点击补译并写入收藏文件';
				tcell.addEventListener('click', async (ev) => {
					ev.stopPropagation();
					if (tcell.dataset.busy) return;
					tcell.dataset.busy = '1';
					tcell.textContent = '正在翻译…';
					try {
						const cfg = loadSettings();
						const out = await aiTranslate(r.source, false, cfg);
						r.trans = out;
						tcell.textContent = out;
						tcell.classList.remove('is-empty');
						tcell.title = '';
						await setFavoriteTrans(st, r.li, out);
						flash(st, '已补译并写入译文列');
					} catch (e) {
						tcell.textContent = '补译';
						flash(st, '补译失败：' + ((e && e.message) || e));
					} finally { delete tcell.dataset.busy; }
				});
			}
			tCell.appendChild(tcell);
			row.appendChild(tCell);
			const starsCell = elOf(doc, 'div', 'tpz-fcell tpz-fcell-stars' + (delMode ? ' is-pick' : ''));
			let rowPick = null;
			if (delMode) {
				const on = st.favDelSel.has(r.li);
				const pick = elOf(doc, 'button', 'tpz-fselbox' + (on ? ' is-on' : ''));
				pick.type = 'button';
				pick.setAttribute('role', 'checkbox');
				pick.setAttribute('aria-checked', on ? 'true' : 'false');
				pick.setAttribute('aria-label', '选择删除此条收藏');
				pick.title = '选择删除此条收藏';
				pick.addEventListener('click', (ev) => {
					ev.stopPropagation();
					const next = !pick.classList.contains('is-on');
					pick.classList.toggle('is-on', next);
					pick.setAttribute('aria-checked', next ? 'true' : 'false');
					row.classList.toggle('is-picked', next);
					if (next) st.favDelSel.add(r.li); else st.favDelSel.delete(r.li);
					if (st.favSyncDel) st.favSyncDel();
				});
				if (on) row.classList.add('is-picked');
				starsCell.appendChild(pick);
				rowPick = pick;
			} else {
				const stars = elOf(doc, 'div', 'tpz-fstars');
				stars.title = '点击星星评分（再点同星级可清除）';
				for (let k = 1; k <= 5; k++) {
					const on = (r.rating || 0) >= k;
					const b = elOf(doc, 'button', 'tpz-star' + (on ? ' is-on' : ''), '★');
					b.setAttribute('type', 'button');
					b.title = '评分 ' + k + ' 星（再点同星级可清除）';
					b.setAttribute('data-v', String(k));
					b.addEventListener('click', (ev) => {
						ev.stopPropagation();
						const val = (r.rating || 0) === k ? 0 : k;
						r.rating = val;
						stars.querySelectorAll('.tpz-star').forEach((el2, i2) => el2.classList.toggle('is-on', val >= i2 + 1));
						setFavoriteRating(st, r.li, val);
					});
					stars.appendChild(b);
				}
				starsCell.appendChild(stars);
			}
			row.appendChild(starsCell);
			row.title = delMode ? '点击选择此条收藏' : ('点击复制原文；拖选文字可复制片段' + (r.trans ? '；按住 ⌥ 复制译文' : ''));
			row.addEventListener('click', (ev) => {
				if (hasTextSelection(st.doc)) return;
				if (st.favDelMode) {
					if (rowPick) rowPick.click();
					return;
				}
				const t = ev.altKey && r.trans ? r.trans : r.source;
				if (t) { copyText(st.doc, t); flash(st, ev.altKey && r.trans ? '已复制译文' : '已复制原文'); }
			});
			list.appendChild(row);
		});
	}
	if (st.fcountEl) st.fcountEl.textContent = '共 ' + shown.length + ' 条';
	try {
		const foot = st.fcountEl && st.fcountEl.parentNode;
		const missing = rows.filter(r => !r.trans).length;
		if (foot) {
			let b = foot.querySelector('.tpz-fixall');
			if (missing && !b) {
				b = elOf(st.doc, 'button', 'tpz-linkbtn tpz-fixall');
				b.type = 'button';
				b.title = '补全所有缺失的译文';
				b.textContent = '补全译文（' + missing + '）';
				b.addEventListener('click', () => fixAllFavTrans(st, b));
				foot.insertBefore(b, st.fcountEl);
			} else if (!missing && b) b.remove();
			else if (b && !st._fixingTrans) b.textContent = '补全译文（' + missing + '）';
		}
	} catch (e) {}
}

/* ---------------- 阅读页：变量与实验设计 ---------------- */
const VAR_SYSTEM = 'You extract research variables from a methods paragraph. Reply with JSON only.';
/* 模型偶尔会带围栏或客套话，容错地取出 JSON 对象 */
function parseJsonLoose(s) {
	let t = String(s || '').trim();
	t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
	const a = t.indexOf('{'), b = t.lastIndexOf('}');
	if (a >= 0 && b > a) t = t.slice(a, b + 1);
	try { return JSON.parse(t); } catch (e) { throw new Error('返回内容不是 JSON'); }
}
/* 阅读页可选字段（key 稳定，label 用于展示与提示词） */
const READ_PRESETS = [
	['question', '科学问题'], ['hypothesis', '假设'], ['basis', '假设依据'], ['novelty', '创新点'],
	['design', '实验设计'], ['iv', '自变量'], ['dv', '因变量'], ['cv', '无关变量'],
	['subjects', '被试'], ['materials', '材料'], ['method', '实验方法'], ['stats', '统计方法'],
	['results', '主要结果'], ['limitation', '研究不足'], ['future', '未来研究方向'], ['conclusion', '结论']
];
const READ_LABELS = {};
READ_PRESETS.forEach(([k, v]) => { READ_LABELS[k] = v; });
const READ_DEFAULT_FIELDS = ['design', 'iv', 'dv', 'cv'];

/* ===== 阅读页自动分析：按文献结构定位章节，再按预算截取正文 ===== */
const READ_AUTO_MAX_CHARS = 16000;
const READ_FULLTEXT_CHUNK_CHARS = 20000;
const READ_STRUCTURE_CACHE = new Map();
const READ_AUTO_CACHE = new Map();

function readingNormTitle(s) {
	return String(s || '').normalize('NFC').toLowerCase()
		.replace(/[’']/g, "'").replace(/[\s:：.,;·—–\-()（）]/g, '');
}
function readingStripTitleNumber(s) {
	return String(s || '').replace(/[\u00a0\u200b-\u200d\ufeff]/g, ' ')
		.replace(/\s+/g, ' ').trim()
		.replace(/^\s*(?:(?:\d+(?:\.\d+)*)[.、．)]?|[一二三四五六七八九十]+[、.．]|[（(][一二三四五六七八九十\d]+[）)]|第[一二三四五六七八九十\d]+[章节部分]?)[：:、.\s]*/u, '')
		.trim();
}
function readingNumLevel(s) {
	const t = String(s || '').trim();
	const m = t.match(/^(\d+(?:\.\d+)*)(?:[.、．)]|\s)/);
	if (m) return m[1].split('.').length;
	if (/^[一二三四五六七八九十]+[、.．]/.test(t)) return 1;
	if (/^[（(][一二三四五六七八九十]+[）)]/.test(t)) return 2;
	if (/^\d+[、.．]/.test(t)) return 2;
	return 0;
}
function readingSectionCats(title) {
	const t = String(title || '').toLowerCase();
	const c = new Set();
	if (/\babstract\b|\bsummary\b|\bresumo\b|\bresumen\b|\bzusammenfassung\b/.test(t) || /^(摘要|内容摘要|概要)/.test(t)) c.add('abstract');
	if (/\bintroduction\b|\bbackground\b|\bliterature review\b|\btheoretical framework\b|\bconceptual framework\b/.test(t) || /(引言|前言|绪论|问题提出|研究背景|文献综述)/.test(t)) c.add('intro');
	if (/\bmethod(?:s|ology)?\b|\bmaterials?(?:\s*(?:and|&)\s*methods?)?\b|\bparticipants?\b|\bsubjects?\b|\bprocedure\b|\bmeasures?\b|\binstruments?\b|\bapparatus\b|\bstimuli\b|\btask(?:s)?\b|\binstructions?\b|\bcoding\b|\banalytic approach\b|\bdata\s*(?:analysis|processing)\b|\bstatistical analysis\b|\b(?:research|study)\s*design\b/.test(t) || /(研究方法|方法|实验设计|研究设计|被试|参与者|研究对象|测量|材料|程序|工具|数据处理|统计分析)/.test(t)) c.add('methods');
	if (/\bresults?\b|\bfindings?\b/.test(t) || /(结果|发现)/.test(t)) c.add('results');
	if (/\bdiscussion\b|\bconclusions?\b|\bfinal remarks\b|\blimitations?\b|\bfuture (?:research|directions?|studies)\b|\bgeneral discussion\b/.test(t) || /(讨论|结论|局限|未来研究|展望)/.test(t)) c.add('discussion');
	if (/\b(?:references?|bibliography|works cited|literature cited)\b/.test(t) || /(参考文献|引用文献)/.test(t)
		|| /\backnowledg|\bfunding\b|\bfinancial support\b|\bconflict of interest\b|\bcompeting interests\b|\bauthor contributions?\b|\bdata availability\b|\bethics approval\b|\bsupplementary\b|\bdisclosure statement\b/.test(t)
		|| /(致谢|基金|利益冲突|作者贡献|附录)/.test(t)) c.add('ignore');
	return c;
}
function readingMajorTitle(title) {
	const core = readingStripTitleNumber(title).replace(/[：:].*$/, '').trim();
	return /^(abstract|summary|introduction|background|methods?|methodology|materials?\s*(?:and|&)\s*methods?|results?(?:\s*(?:and|&)\s*discussion)?|discussion|conclusions?|final remarks|general discussion|references?|bibliography|works cited|literature cited|摘要|引言|前言|绪论|方法|研究方法|结果|结果与讨论|讨论|结论|参考文献)$/i.test(core);
}
function readingPlainText(node) {
	if (!node) return '';
	if (typeof node === 'string') return node;
	if (Array.isArray(node)) return node.map(readingPlainText).join('');
	if (typeof node.text === 'string') return node.text;
	if (Array.isArray(node.content)) return node.content.map(readingPlainText).join('');
	return '';
}
function readingBlockPage(block) {
	try {
		const a = block && block.anchor && block.anchor.pageRects && block.anchor.pageRects[0];
		return a && Number.isFinite(a[0]) ? a[0] : -1;
	} catch (e) { return -1; }
}
function readingFlattenOutline(outline, depth, out) {
	const list = outline || [];
	for (const o of list) {
		if (!o) continue;
		const ref = Array.isArray(o.ref) && Number.isInteger(o.ref[0]) ? o.ref[0] : null;
		out.push({ title: String(o.title || '').replace(/\s+/g, ' ').trim(), ref, level: depth || 1, norm: readingNormTitle(o.title) });
		if (Array.isArray(o.children) && o.children.length) readingFlattenOutline(o.children, (depth || 1) + 1, out);
	}
	return out;
}
function readingBuildSections(structure) {
	const content = structure && Array.isArray(structure.content) ? structure.content : [];
	if (!content.length) return [];
	const outline = readingFlattenOutline(structure.catalog && structure.catalog.outline, 1, []);
	const byRef = new Map(), byNorm = new Map();
	for (const o of outline) {
		if (o.ref != null && !byRef.has(o.ref)) byRef.set(o.ref, o);
		if (o.norm && !byNorm.has(o.norm)) byNorm.set(o.norm, o);
	}
	const map = new Map();
	for (let i = 0; i < content.length; i++) {
		const b = content[i];
		if (!b || b.type !== 'heading' || b.flowClass === 'excluded' || b.flowClass === 'auxiliary') continue;
		const title = readingPlainText(b).replace(/\s+/g, ' ').trim();
		if (!title) continue;
		const cats = readingSectionCats(title);
		const o = byRef.get(i) || byNorm.get(readingNormTitle(title));
		let level = o ? o.level : readingNumLevel(title);
		if (!level) level = readingMajorTitle(title) ? 1 : 2;
		map.set(i, { start: i, title, level, cats, major: readingMajorTitle(title) });
	}
	let hasAbs = [...map.values()].some(h => h.cats.has('abstract'));
	if (!hasAbs) {
		for (let i = 0; i < Math.min(content.length, 80); i++) {
			const b = content[i];
			if (!b || b.flowClass === 'excluded' || b.flowClass === 'auxiliary') continue;
			const t = readingPlainText(b).replace(/\s+/g, ' ').trim();
			const m = t.match(/^(abstract|summary|摘要|内容摘要|概要)(?=$|[\s:：.\-–—])/i);
			if (m) {
				if (!map.has(i)) {
					const h = { start: i, title: m[1], level: 1, cats: new Set(['abstract']), major: true };
					map.set(i, h);
				}
				hasAbs = true;
				break;
			}
			if (b.type === 'heading') {
				const c = readingSectionCats(t);
				if (c.has('intro') || c.has('methods') || c.has('results')) break;
			}
		}
	}
	let heads = [...map.values()].sort((a, b) => a.start - b.start || a.level - b.level);
	const uniq = [];
	for (const h of heads) {
		if (uniq.length && uniq[uniq.length - 1].start === h.start) {
			if (h.level < uniq[uniq.length - 1].level) uniq[uniq.length - 1] = h;
		} else uniq.push(h);
	}
	heads = uniq;
	for (let i = 0; i < heads.length; i++) {
		const h = heads[i];
		let end = content.length - 1;
		for (let j = i + 1; j < heads.length; j++) {
			const stop = h.major ? heads[j].major : (heads[j].level <= h.level);
			if (stop) { end = heads[j].start - 1; break; }
		}
		if (h.cats.has('abstract')) {
			const p0 = readingBlockPage(content[h.start]);
			if (p0 >= 0) {
				for (let k = h.start + 1; k <= end; k++) {
					if (readingBlockPage(content[k]) > p0) { end = k - 1; break; }
				}
			}
		}
		const chunks = [];
		for (let k = h.start; k <= end; k++) {
			const b = content[k];
			if (!b || b.flowClass === 'excluded' || b.flowClass === 'auxiliary') continue;
			if (b.type === 'image' || b.type === 'equation') continue;
			const t = readingPlainText(b).replace(/\s+/g, ' ').trim();
			if (t) chunks.push(t);
		}
		const text = chunks.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
		if (text.length > 20) heads[i] = { ...h, end, text };
		else heads[i] = { ...h, end, text: '' };
	}
	return heads.filter(h => h.text);
}
function readingNeededCategories(keys, customs) {
	const need = new Set(['abstract']);
	const map = {
		question: ['intro'], hypothesis: ['intro'], basis: ['intro'], novelty: ['intro'],
		design: ['methods', 'results'], iv: ['methods', 'results'], dv: ['methods', 'results'], cv: ['methods', 'results'],
		subjects: ['methods'], materials: ['methods'], method: ['methods'], stats: ['methods', 'results'],
		results: ['results'], limitation: ['discussion'], future: ['discussion'], conclusion: ['discussion']
	};
	const unknown = (customs && customs.length) || (keys || []).some(k => !map[k]);
	if (unknown) {
		need.add('intro'); need.add('methods'); need.add('results'); need.add('discussion');
	} else {
		for (const k of keys || []) for (const c of (map[k] || [])) need.add(c);
	}
	return need;
}
function readingPrimaryCategory(cats, need) {
	for (const c of ['abstract', 'methods', 'results', 'intro', 'discussion']) {
		if (cats.has(c) && need.has(c)) return c;
	}
	return 'other';
}
function readingRemoveOverlaps(list) {
	const sorted = list.slice().sort((a, b) => a.start - b.start || b.end - a.end);
	const out = [];
	for (const s of sorted) {
		let absorbed = false;
		for (let i = 0; i < out.length; i++) {
			const o = out[i];
			const overlap = s.start <= o.end && s.end >= o.start;
			if (!overlap) continue;
			if (s.start >= o.start && s.end <= o.end) { absorbed = true; break; }
			// 父章节与子章节可能共享边界或部分重叠：保留正文覆盖更大的那个
			if (String(s.text || '').length > String(o.text || '').length) out.splice(i--, 1);
			else { absorbed = true; break; }
		}
		if (!absorbed) out.push(s);
	}
	return out.sort((a, b) => a.start - b.start);
}
function readingPickSections(sections, need) {
	const eligible = sections.filter(s => s && !s.cats.has('ignore'));
	let local = readingRemoveOverlaps(eligible.filter(s => [...s.cats].some(c => need.has(c))));
	const missing = ['methods', 'results', 'intro', 'discussion'].filter(c => need.has(c) && !local.some(s => s.cats.has(c)));
	let fallback = false;
	let fallbackStart = 0, fallbackEnd = null;
	if (!local.length || missing.length) {
		const nonAbs = local.filter(s => !s.cats.has('abstract'));
		let start = nonAbs.length ? Math.min(...nonAbs.map(s => s.start)) : (eligible.length ? Math.min(...eligible.map(s => s.start)) : 0);
		const fallbackList = readingRemoveOverlaps(eligible.filter(s => s.start >= start));
		if (fallbackList.length) {
			local = readingRemoveOverlaps(local.filter(s => s.cats.has('abstract')).concat(fallbackList));
			fallback = true;
			fallbackStart = start;
			const stop = sections.filter(s => s.cats.has('ignore') && s.start > start).sort((a, b) => a.start - b.start)[0];
			if (stop) fallbackEnd = stop.start - 1;
		}
	}
	return { sections: local, fallback, missing, fallbackStart, fallbackEnd };
}
function readingWaterfill(sections, cap) {
	const state = sections.map(s => ({ s, take: 0, left: s.text.length }));
	let rem = Math.max(0, cap);
	while (rem > 0) {
		const active = state.filter(x => x.left > 0);
		if (!active.length) break;
		const share = Math.max(1, Math.floor(rem / active.length));
		let used = 0;
		for (const x of active) {
			const add = Math.min(share, x.left, rem);
			if (add <= 0) break;
			x.take += add; x.left -= add; rem -= add; used += add;
			if (rem <= 0) break;
		}
		if (!used) break;
	}
	return state.map(x => ({ ...x.s, take: x.take, truncated: x.take < x.s.text.length }));
}
function readingAllocateExcerptSections(sections, need, maxChars, fallback) {
	const picked = [];
	if (fallback) {
		let rem = maxChars;
		for (const s of sections.slice().sort((a, b) => a.start - b.start)) {
			if (rem <= 0) break;
			const take = Math.min(s.text.length, rem);
			if (take <= 0) continue;
			picked.push({ ...s, take, truncated: take < s.text.length });
			rem -= take;
		}
		return picked;
	}
	const hasCore = need.has('methods') || need.has('results');
	const caps = {
		abstract: 2600, methods: 9000, results: 8000,
		intro: hasCore ? 7000 : 10000, discussion: hasCore ? 5500 : 8000, other: 4000
	};
	let rem = maxChars;
	for (const cat of ['abstract', 'methods', 'results', 'intro', 'discussion', 'other']) {
		if (cat !== 'other' && !need.has(cat)) continue;
		const group = sections.filter(s => readingPrimaryCategory(s.cats, need) === cat);
		if (!group.length) continue;
		const cap = Math.min(caps[cat], rem);
		const got = readingWaterfill(group, cap).filter(s => s.take > 0);
		picked.push(...got);
		rem -= got.reduce((a, s) => a + s.take, 0);
		if (rem <= 0) break;
	}
	return picked.sort((a, b) => a.start - b.start);
}
function readingComposeExcerpt(title, chosen, extras) {
	const lines = [];
	if (title) lines.push('文献：' + title);
	if (chosen.length) lines.push('读取章节：' + chosen.map(s => s.title).join('；'));
	if (extras && extras.fallback) lines.push('说明：文献未提供完整章节标题，已回退读取相关正文并按字符预算截断。');
	lines.push('');
	for (const s of chosen) {
		lines.push('=== ' + s.title + ' ===');
		lines.push(s.text.slice(0, s.take).trim());
		if (s.truncated) lines.push('…（本节已按字符预算截断）');
		lines.push('');
	}
	return {
		text: lines.join('\n').trim(),
		sections: chosen.map(s => ({ title: s.title, chars: s.text.length, sentChars: s.take, truncated: !!s.truncated })),
		fallback: !!(extras && extras.fallback),
		mode: (extras && extras.mode) || 'sdt',
		needed: extras && extras.needed ? [...extras.needed] : [],
		totalSections: extras && extras.totalSections || 0
	};
}
function readingRangeText(content, start, end, maxChars) {
	const limit = Math.max(0, maxChars || READ_AUTO_MAX_CHARS);
	let rem = limit;
	const chunks = [];
	let truncated = false;
	for (let i = Math.max(0, start | 0); i <= end; i++) {
		const b = content[i];
		if (!b || b.flowClass === 'excluded' || b.flowClass === 'auxiliary') continue;
		if (b.type === 'image' || b.type === 'equation') continue;
		const t = readingPlainText(b).replace(/\s+/g, ' ').trim();
		if (!t) continue;
		if (rem <= 0) { truncated = true; break; }
		const part = t.slice(0, rem);
		chunks.push(part);
		rem -= part.length;
		if (part.length < t.length) { truncated = true; break; }
	}
	let text = chunks.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
	if (text.length > limit) { text = text.slice(0, limit).trimEnd(); truncated = true; }
	return { text, truncated };
}
function readingExcerptFromStructure(structure, schema, opts) {
	const options = opts || {};
	const keys = (schema && schema.keys) || READ_DEFAULT_FIELDS.slice();
	const customs = (schema && schema.customs) || [];
	const need = readingNeededCategories(keys, customs);
	const sections = readingBuildSections(structure);
	const pick = readingPickSections(sections, need);
	const maxChars = options.maxChars || READ_AUTO_MAX_CHARS;
	let chosen = null;
	if (pick.fallback) {
		const content = structure && Array.isArray(structure.content) ? structure.content : [];
		const range = readingRangeText(content, pick.fallbackStart, pick.fallbackEnd == null ? content.length - 1 : pick.fallbackEnd, maxChars);
		if (range.text) {
			chosen = [{ title: '相关正文（回退）', start: pick.fallbackStart, end: pick.fallbackEnd == null ? content.length - 1 : pick.fallbackEnd, text: range.text, take: range.text.length, truncated: range.truncated }];
		}
	}
	if (!chosen) chosen = readingAllocateExcerptSections(pick.sections, need, maxChars, pick.fallback);
	const props = (structure && structure.metadata && structure.metadata.source && structure.metadata.source.properties) || {};
	const title = String(props.Title || props.title || '').replace(/\s+/g, ' ').trim();
	const out = readingComposeExcerpt(title, chosen, { fallback: pick.fallback, mode: 'sdt', needed: need, totalSections: sections.length });
	out.missing = pick.missing;
	out.structure = structure;
	return out;
}
function readingPlainSections(text) {
	const lines = String(text || '').replace(/\r/g, '').split('\n');
	const sections = [];
	let cur = null;
	const flush = () => {
		if (!cur) return;
		const body = cur.lines.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
		if (body) sections.push({ start: cur.start, end: cur.start, title: cur.title, level: 1, cats: readingSectionCats(cur.title), major: readingMajorTitle(cur.title), text: body });
		cur = null;
	};
	for (const raw of lines) {
		const t = raw.replace(/\s+/g, ' ').trim();
		if (!t) { if (cur) cur.lines.push(''); continue; }
		const isHead = t.length <= 90 && readingMajorTitle(t);
		if (isHead) { flush(); cur = { start: sections.length, title: t, lines: [] }; }
		else {
			if (!cur) cur = { start: sections.length, title: '全文', lines: [] };
			cur.lines.push(t);
		}
	}
	flush();
	if (!sections.length) {
		const body = String(text || '').replace(/\r/g, '').trim();
		if (body) sections.push({ start: 0, end: 0, title: '全文', level: 1, cats: new Set(), major: false, text: body });
	}
	return sections;
}
function readingExcerptFromPlainText(text, schema, opts) {
	const options = opts || {};
	const keys = (schema && schema.keys) || READ_DEFAULT_FIELDS.slice();
	const customs = (schema && schema.customs) || [];
	const need = readingNeededCategories(keys, customs);
	const sections = readingPlainSections(text);
	const pick = readingPickSections(sections, need);
	const chosen = readingAllocateExcerptSections(pick.sections, need, options.maxChars || READ_AUTO_MAX_CHARS, pick.fallback);
	const out = readingComposeExcerpt('', chosen, { fallback: pick.fallback, mode: 'text', needed: need, totalSections: sections.length });
	out.missing = pick.missing;
	return out;
}
/* 全文提取：不按章节筛选、不应用 16000 字符预算，保留文献所有正文文本。 */
function readingFullTextFromStructure(structure) {
	const content = structure && Array.isArray(structure.content) ? structure.content : [];
	const chunks = [];
	for (const b of content) {
		if (!b || b.type === 'image' || b.type === 'equation') continue;
		const t = readingPlainText(b).replace(/\s+/g, ' ').trim();
		if (t) chunks.push(t);
	}
	return chunks.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function readingFullTextFromSource(source) {
	if (!source) return '';
	if (source.mode === 'sdt') return readingFullTextFromStructure(source.structure);
	return String(source.text || '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function splitFullTextChunks(text, maxChars) {
	const raw = String(text || '').replace(/\r/g, '').trim();
	const limit = Math.max(1000, Number(maxChars) || READ_FULLTEXT_CHUNK_CHARS);
	if (!raw) return [];
	if (raw.length <= limit) return [raw];
	const chunks = [];
	let start = 0;
	while (start < raw.length) {
		let end = Math.min(raw.length, start + limit);
		if (end < raw.length) {
			const floor = start + Math.floor(limit * 0.6);
			const slice = raw.slice(floor, end);
			let cut = -1;
			for (let i = slice.length - 1; i >= 0; i--) {
				if (slice[i] === '\n') { cut = floor + i + 1; break; }
			}
			if (cut < 0) {
				for (let i = slice.length - 1; i >= 0; i--) {
					if (/[.!?。！？]/.test(slice[i]) && (i + 1 >= slice.length || /\s|["'”’)\]]/.test(slice[i + 1]))) { cut = floor + i + 1; break; }
				}
			}
			if (cut < 0) {
				for (let i = slice.length - 1; i >= 0; i--) {
					if (/\s/.test(slice[i])) { cut = floor + i + 1; break; }
				}
			}
			if (cut < start + Math.floor(limit * 0.5)) cut = end;
			end = cut;
		}
		const piece = raw.slice(start, end).trim();
		if (piece) chunks.push(piece);
		start = end;
		while (start < raw.length && /\s/.test(raw[start])) start++;
	}
	return chunks;
}
function mergeReadVarsList(parts, schema) {
	const list = (Array.isArray(parts) ? parts : []).filter(v => v && typeof v === 'object' && !Array.isArray(v));
	if (!list.length) return {};
	if (list.length === 1) return normalizeReadVars(list[0], schema);
	for (const v of list) normalizeReadVars(v, schema);
	const out = {};
	const designs = [];
	for (const v of list) {
		const d = String(v.design == null ? '' : v.design).trim();
		if (d && d !== '无' && designs.indexOf(d) < 0) designs.push(d);
	}
	out.design = designs[0] || '无';
	const normName = (s) => String(s || '').trim().toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
	for (const key of ['ivs', 'dvs', 'cvs']) {
		const arr = [];
		const byName = new Map();
		for (const v of list) {
			for (const raw of (Array.isArray(v[key]) ? v[key] : [])) {
				if (!raw || typeof raw !== 'object') continue;
				const name = String(raw.name || '').trim();
				const id = normName(name) || ('__' + arr.length + ':' + JSON.stringify(raw).slice(0, 100));
				let dst = byName.get(id);
				if (!dst) {
					dst = JSON.parse(JSON.stringify(raw));
					byName.set(id, dst);
					arr.push(dst);
					continue;
				}
				if (!String(dst.name || '').trim() && name) dst.name = name;
				for (const f of ['type', 'definition', 'measure', 'control']) {
					const nv = String(raw[f] == null ? '' : raw[f]).trim();
					const cur = String(dst[f] == null ? '' : dst[f]).trim();
					if (nv && (!cur || (nv.length > cur.length && !cur.includes(nv)))) dst[f] = nv;
				}
				for (const f of Object.keys(raw)) {
					if (!(f in dst) && f !== 'levels' && raw[f] != null) dst[f] = raw[f];
				}
				if (Array.isArray(raw.levels) && raw.levels.length) {
					if (!Array.isArray(dst.levels)) dst.levels = [];
					const byLevel = new Map();
					for (const lev of dst.levels) {
						const lk = normName(lev && lev.name);
						if (lk) byLevel.set(lk, lev);
					}
					for (const lev of raw.levels) {
						if (!lev || typeof lev !== 'object') continue;
						let lk = normName(lev.name);
						if (!lk) lk = '__' + dst.levels.length;
						const ex = byLevel.get(lk);
						if (!ex) {
							const copy = JSON.parse(JSON.stringify(lev));
							dst.levels.push(copy);
							byLevel.set(lk, copy);
						} else {
							const nd = String(lev.definition == null ? '' : lev.definition).trim();
							const od = String(ex.definition == null ? '' : ex.definition).trim();
							if (nd && (!od || (nd.length > od.length && !od.includes(nd)))) ex.definition = nd;
						}
					}
				}
			}
		}
		out[key] = arr;
	}
	const items = new Map();
	const order = [];
	for (const v of list) {
		for (const it of (Array.isArray(v.items) ? v.items : [])) {
			if (!it || typeof it !== 'object') continue;
			const key = String(it.key || '').trim();
			if (!key) continue;
			const label = String(it.label || '').trim();
			const content = String(it.content == null ? '' : it.content).trim();
			if (!items.has(key)) {
				items.set(key, { key, label: label || key, content });
				order.push(key);
				continue;
			}
			const dst = items.get(key);
			if (!dst.label && label) dst.label = label;
			if (!content || content === '未提及') continue;
			if (!dst.content || dst.content === '未提及') dst.content = content;
			else if (content !== dst.content && !dst.content.includes(content) && !content.includes(dst.content)) dst.content += '\n\n' + content;
		}
	}
	const schemaKeys = Array.isArray(schema && schema.keys) ? schema.keys : [];
	const customs = Array.isArray(schema && schema.customs) ? schema.customs : [];
	for (const k of schemaKeys) {
		if (['design', 'iv', 'dv', 'cv'].indexOf(k) >= 0) continue;
		if (!items.has(k)) { items.set(k, { key: k, label: READ_LABELS[k] || k, content: '未提及' }); order.push(k); }
	}
	for (const c of customs) {
		const key = 'x:' + c;
		if (!items.has(key)) { items.set(key, { key, label: c, content: '未提及' }); order.push(key); }
	}
	out.items = order.map(k => items.get(k));
	for (const v of list) for (const k of Object.keys(v)) if (!(k in out)) out[k] = v[k];
	return normalizeReadVars(out, schema);
}
async function readingStructureForItem(itemID) {
	const key = String(itemID);
	if (READ_STRUCTURE_CACHE.has(key)) return READ_STRUCTURE_CACHE.get(key);
	const p = (async () => {
		let sdtError = null;
		try {
			if (Zotero.SDT && typeof Zotero.SDT.getReader === 'function') {
				const reader = await Zotero.SDT.getReader(itemID, { isPriority: true });
				if (reader && typeof reader.materialize === 'function') {
					const structure = await reader.materialize();
					if (structure && Array.isArray(structure.content) && structure.content.length) return { mode: 'sdt', structure };
				}
			}
		} catch (e) { sdtError = e; }
		try {
			if (Zotero.PDFWorker && typeof Zotero.PDFWorker.getFullText === 'function') {
				const got = await Zotero.PDFWorker.getFullText(itemID, null, true);
				if (got && got.text) return { mode: 'text', text: String(got.text) };
			}
		} catch (e2) {
			throw new Error('无法读取文献正文：' + String((e2 && e2.message) || e2));
		}
		throw new Error('无法读取文献正文' + (sdtError ? '：' + String((sdtError && sdtError.message) || sdtError) : ''));
	})();
	READ_STRUCTURE_CACHE.set(key, p);
	p.catch(() => READ_STRUCTURE_CACHE.delete(key));
	while (READ_STRUCTURE_CACHE.size > 4) {
		const first = READ_STRUCTURE_CACHE.keys().next().value;
		if (first === key) break;
		READ_STRUCTURE_CACHE.delete(first);
	}
	return p;
}
function readingAutoCacheKey(itemID, schema) {
	let cfg = {};
	try { cfg = loadSettings(); } catch (e) {}
	const ai = (cfg && cfg.ai) || {};
	return JSON.stringify([String(itemID), (schema && schema.keys) || [], (schema && schema.customs) || [], ai.base || '', ai.model || '', ai.target || '', ai.thinking || '']);
}
function readingAutoEntry(itemID, schema) {
	const key = readingAutoCacheKey(itemID, schema);
	let entry = READ_AUTO_CACHE.get(key);
	if (entry && entry.error && entry.errorAt && Date.now() - entry.errorAt > 60000) {
		READ_AUTO_CACHE.delete(key);
		entry = null;
	}
	if (entry) return entry;
	entry = { key, itemID, schema, vars: null, error: null, errorAt: 0, excerpt: null, done: false, loading: null };
	entry.loading = (async () => {
		let cfg;
		try { cfg = loadSettings(); } catch (e) { cfg = {}; }
		if (!cfg.ai || !cfg.ai.base || !cfg.ai.model) throw new Error('未配置 AI 服务');
		const source = await readingStructureForItem(itemID);
		const excerpt = source.mode === 'sdt'
			? readingExcerptFromStructure(source.structure, schema)
			: readingExcerptFromPlainText(source.text, schema);
		entry.excerpt = excerpt;
		if (!excerpt.text) throw new Error('未找到与提炼字段相关的章节');
		try {
			Services.prefs.setCharPref('extensions.zotero.bettertranslate.readscope', JSON.stringify({ itemID, mode: excerpt.mode, fallback: excerpt.fallback, sections: excerpt.sections, totalSections: excerpt.totalSections, chars: excerpt.text.length }));
			Services.prefs.setCharPref('extensions.zotero.bettertranslate.readsource', 'document');
		} catch (e) {}
		entry.vars = normalizeReadVars(await aiVars(excerpt.text, cfg, schema), schema);
		entry.error = null;
		return entry.vars;
	})().catch(e => {
		entry.vars = null;
		entry.error = String((e && e.message) || e);
		entry.errorAt = Date.now();
		logErr('auto-read', e);
	}).finally(() => { entry.done = true; entry.loading = null; });
	READ_AUTO_CACHE.set(key, entry);
	while (READ_AUTO_CACHE.size > 12) {
		const first = READ_AUTO_CACHE.keys().next().value;
		if (first === key) break;
		READ_AUTO_CACHE.delete(first);
	}
	return entry;
}
function readingOpenReaderForItem(itemID) {
	try {
		const readers = (Zotero.Reader && Array.isArray(Zotero.Reader._readers))
			? Zotero.Reader._readers.filter(r => r && r.itemID && !r._isTabClosed)
			: [];
		if (!readers.length) return null;
		const score = (r) => {
			let n = 0;
			try {
				const d = r._iframeWindow && r._iframeWindow.document;
				if (d && d.visibilityState !== 'hidden') n += 2;
				if (d && typeof d.hasFocus === 'function' && d.hasFocus()) n += 4;
			} catch (e) {}
			if (lastPopupState && lastPopupState.itemId === r.itemID) n += 1;
			return n;
		};
		const best = (list) => list.slice().sort((a, b) => score(b) - score(a))[0] || null;
		if (!itemID) {
			const hit = best(readers);
			return hit && score(hit) > 0 ? hit : null;
		}
		const direct = best(readers.filter(r => r.itemID === itemID));
		if (direct) return direct;
		let item = null;
		try { item = Zotero.Items.get(itemID); } catch (e) {}
		if (!item) return null;
		const ids = [];
		try { if (typeof item.getAttachments === 'function') ids.push(...item.getAttachments()); } catch (e) {}
		try { if (item.isAttachment && item.isAttachment && item.isAttachment()) ids.push(item.id); } catch (e) {}
		return best(readers.filter(r => ids.indexOf(r.itemID) >= 0));
	} catch (e) { return null; }
}
function readingSelectionForReader(reader) {
	const st = lastPopupState;
	if (!st || !st.lastText) return null;
	if (reader && st.itemId && st.itemId === reader.itemID) return st;
	if (reader && reader._iframeWindow && reader._iframeWindow.document && st.doc === reader._iframeWindow.document) return st;
	return null;
}

function readExtras(extras) {
	return String(extras || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 12);
}
/* 归一化阅读页字段配置：keys 为预设键（保序去重），customs 为自定义项名 */
function readSchema(cfg) {
	const r = (cfg && cfg.read) || {};
	let keys = Array.isArray(r.fields) ? r.fields.filter(k => READ_LABELS[k]) : [];
	keys = [...new Set(keys)];
	if (!keys.length) keys = READ_DEFAULT_FIELDS.slice();
	const extras = readExtras(r.extras);
	const selectedCustom = Array.isArray(r.extrasSelected) ? new Set(r.extrasSelected.map(String)) : null;
	// 旧版配置没有 extrasSelected：自定义字段默认全部选中
	const customs = selectedCustom ? extras.filter(name => selectedCustom.has(name)) : extras.slice();
	const valid = new Set(keys);
	customs.forEach(name => valid.add('x:' + name));
	let order = Array.isArray(r.order) ? r.order.map(String).filter(id => valid.has(id)) : [];
	order = [...new Set(order)];
	// 旧配置没有 order 时沿用原来的阅读页顺序：实验设计 → 自变量 → 因变量 → 无关变量 → 其它字段
	const legacy = [];
	['design', 'iv', 'dv', 'cv'].forEach(k => { if (keys.indexOf(k) >= 0) legacy.push(k); });
	keys.forEach(k => { if (['design', 'iv', 'dv', 'cv'].indexOf(k) < 0) legacy.push(k); });
	customs.forEach(name => legacy.push('x:' + name));
	legacy.forEach(id => { if (order.indexOf(id) < 0) order.push(id); });
	const orderedKeys = order.filter(id => id.indexOf('x:') !== 0);
	const orderedCustoms = order.filter(id => id.indexOf('x:') === 0).map(id => id.slice(2));
	return { keys: orderedKeys, customs: orderedCustoms, allCustoms: extras, order };
}
/* 阅读页提取结果归一化：实验设计为空时直接写「无」，并不再保留旧的说明字段 */
function normalizeReadVars(v, schema) {
	if (!v || typeof v !== 'object') return v;
	const keys = (schema && schema.keys) || READ_DEFAULT_FIELDS.slice();
	if (keys.indexOf('design') >= 0) {
		const d = String(v.design == null ? '' : v.design).trim();
		v.design = (!d || d === '未提及') ? '无' : d;
	}
	try { if ('note' in v) delete v.note; } catch (e) {}
	return v;
}
function buildVarBody(mode, model, text, thinking, target, schema, fullText, part) {
	const lang = (target && String(target).trim()) || '中文';
	const keys = (schema && schema.keys) || READ_DEFAULT_FIELDS.slice();
	const customs = (schema && schema.customs) || [];
	const generic = keys.filter(k => !['design', 'iv', 'dv', 'cv'].includes(k)).map(k => READ_LABELS[k]).concat(customs);
	const has = (k) => keys.indexOf(k) >= 0;
	let spec = '字段要求：\n';
	if (has('design')) spec += '- design：字符串，形如 "2（自变量1：水平1、水平2）× 2（自变量2：水平1、水平2）"；单因素写成 "2（教学方式：传统讲授、翻转课堂）"；如果没有实验设计，直接写 "无"。\n';
	if (has('iv')) spec += '- ivs：数组，每项 {"name":"自变量名","type":"between" 或 "within" 或 ""（不确定时留空）,"definition":"该自变量的操作性定义","levels":[{"name":"水平名","definition":"该水平的操作定义或具体取值"}]}。levels 必须给每个水平写一句定义。\n';
	if (has('dv')) spec += '- dvs：数组，每项 {"name":"因变量名","definition":"操作性定义","measure":"用什么指标测量"}；没有就空数组。\n';
	if (has('cv')) spec += '- cvs：数组，无关变量（控制变量/额外变量），每项 {"name":"变量名","definition":"它为何可能影响结果","control":"研究中如何控制或平衡它"}；没有就空数组。\n';
	if (generic.length) {
		spec += '- items：数组，必须恰好 ' + generic.length + ' 项，每项 {"key":"字段键","label":"字段名","content":"抽取到的内容"}；'
			+ 'label 必须原样使用这些字段名：' + generic.map(x => '「' + x + '」').join('、')
			+ '；段落没有提到的项，content 写 "未提及"。\n';
	}
	const partInfo = part && part.total > 1 ? part : null;
	const intro = fullText
		? (partInfo
			? '请阅读下面提供的文献全文第 ' + partInfo.index + '/' + partInfo.total + ' 部分，并根据本部分内容抽取研究设计信息。只输出一个 JSON 对象，不要任何解释、不要代码块围栏。\n\n'
			: '请阅读下面提供的文献全文（包含摘要、引言、方法、结果、讨论、结论等全部正文），综合全文抽取研究设计信息。只输出一个 JSON 对象，不要任何解释、不要代码块围栏。\n\n')
		: '请阅读下面提供的研究文本（可能只包含与当前字段相关的摘要、方法、结果等章节），抽取研究设计信息。只输出一个 JSON 对象，不要任何解释、不要代码块围栏。\n\n';
	const guard = fullText
		? (partInfo
			? '\n要求：只依据本部分明确提供的信息；未提及的字段写 "未提及" 或返回空数组，不要猜测其它部分。\n\n'
			: '\n要求：请综合全文各章节的信息，不要只看摘要或方法；只依据下方明确提供的信息，未明确提及的内容不要推测。\n\n')
		: '\n要求：只依据下方明确提供的信息；未提供的章节或内容不要推测。\n\n';
	const prompt = intro
		+ spec
		+ guard
		+ '输出语言：' + lang + '。design、ivs 的 name/definition/levels、dvs 的 name/definition/measure、cvs 的 name/definition/control、items 的 content 都必须用' + lang + '书写；专业术语可保留英文原词并用括号注明。\n\n文本：\n';
	const body = mode === 'responses'
		? { model, instructions: VAR_SYSTEM, input: prompt + text, temperature: 0.1, stream: false }
		: { model, messages: [{ role: 'system', content: VAR_SYSTEM }, { role: 'user', content: prompt + text }], temperature: 0.1, stream: false };
	if (thinking && thinking !== 'auto') body.thinking = { type: thinking === 'on' ? 'enabled' : 'disabled' };
	return body;
}
async function aiVars(text, cfg, schema, fullText, part) {
	const ep = resolveAiEndpoint(cfg.ai.base);
	const headers = { 'Content-Type': 'application/json' };
	if (cfg.ai.key) headers.Authorization = 'Bearer ' + cfg.ai.key;
	const body = buildVarBody(ep.mode, cfg.ai.model, text, cfg.ai.thinking || 'off', cfg.ai.target, schema, fullText, part);
	const res = await httpRequest('POST', ep.url, { headers, body: JSON.stringify(body), timeout: fullText ? 90000 : 60000 });
	if (!res || res.status < 200 || res.status >= 300) throw new Error(aiHttpError(res, ep.url));
	let obj = null;
	try { obj = JSON.parse(res.text); } catch (e) { throw new Error('返回内容不是 JSON'); }
	const out = extractAiText(ep.mode, obj);
	return parseJsonLoose(out);
}
async function ensureVars(st) {
	if (st.varsBusy) return;
	const text = cleanText(st.readText || st.lastText || '');
	if (!text) { st.vars = null; renderReadPane(st); return; }
	if (st.vars && st.varsText === text && !st.vars.error) { renderReadPane(st); return; }
	st.varsBusy = true; st.varsBusyText = '正在分析…'; st.varsText = text; st.vars = null;
	const token = (st._varsSeq = (st._varsSeq || 0) + 1);
	renderReadPane(st);
	try {
		const cfg = loadSettings();
		if (!cfg.ai || !cfg.ai.base || !cfg.ai.model) throw new Error('未配置 AI 服务');
		st.schema = readSchema(cfg);
		const got = await aiVars(text, cfg, st.schema);
		if (token !== st._varsSeq) return;
		st.vars = normalizeReadVars(got, st.schema);
	} catch (e) {
		if (token !== st._varsSeq) return;
		logErr('vars', e);
		st.vars = { error: String((e && e.message) || e) };
	} finally { if (token === st._varsSeq) { st.varsBusy = false; st.varsBusyText = ''; } }
	if (token === st._varsSeq) renderReadPane(st);
}
async function aiVarsWithRetry(text, cfg, schema, fullText, part, st, token) {
	let last = null;
	for (let attempt = 0; attempt < 3; attempt++) {
		if (st && st._varsSeq !== token) { const e = new Error('已取消'); e.cancelled = true; throw e; }
		try {
			return await aiVars(text, cfg, schema, fullText, part);
		} catch (e) {
			last = e;
			if (st && st._varsSeq !== token) throw e;
			const msg = String((e && e.message) || e);
			const retryable = /请求超时|网络错误|HTTP\s+(?:429|5\d\d)|返回内容不是 JSON|不是 JSON|未能解析|Unexpected|timed out|timeout/i.test(msg);
			if (!retryable || attempt >= 2) throw e;
			await new Promise(resolve => setTimeout(resolve, 800 * (attempt + 1)));
		}
	}
	throw last;
}
async function analyzeFullTextVars(fullText, cfg, schema, st, token) {
	const chunks = splitFullTextChunks(fullText, READ_FULLTEXT_CHUNK_CHARS);
	if (!chunks.length) throw new Error('未能读取文献全文');
	if (chunks.length === 1) {
		if (st) {
			st.varsBusyText = '正在分析全文…';
			try { renderReadPane(st); } catch (e) {}
		}
		const got = await aiVarsWithRetry(chunks[0], cfg, schema, true, null, st, token);
		return st && st._varsSeq !== token ? null : got;
	}
	const parts = [];
	for (let i = 0; i < chunks.length; i++) {
		if (st && st._varsSeq !== token) return null;
		if (st) {
			st.varsBusyText = '正在分析全文（' + (i + 1) + '/' + chunks.length + '）…';
			try { renderReadPane(st); } catch (e) {}
		}
		try {
			const got = await aiVarsWithRetry(chunks[i], cfg, schema, true, { index: i + 1, total: chunks.length }, st, token);
			if (st && st._varsSeq !== token) return null;
			parts.push(got);
		} catch (e) {
			if (e && e.cancelled) throw e;
			throw new Error('第 ' + (i + 1) + '/' + chunks.length + ' 部分提取失败：' + String((e && e.message) || e));
		}
	}
	return mergeReadVarsList(parts, schema);
}
async function extractFullTextVars(st) {
	if (!st) return;
	const itemID = Number(st.itemId) || 0;
	if (!itemID) {
		st.vars = { error: '当前没有打开的文献' };
		renderReadPane(st);
		return;
	}
	const token = (st._varsSeq = (st._varsSeq || 0) + 1);
	st._readMode = 'full';
	st._fullItemId = itemID;
	st._fullSelText = String(st.lastText || '');
	st.readText = '';
	st.varsBusy = true;
	st.varsBusyText = '正在读取全文…';
	st.vars = null;
	st.varsText = '';
	renderReadPane(st);
	try {
		const cfg = loadSettings();
		if (!cfg.ai || !cfg.ai.base || !cfg.ai.model) throw new Error('未配置 AI 服务');
		st.schema = readSchema(cfg);
		const source = await readingStructureForItem(itemID);
		if (token !== st._varsSeq) return;
		const fullText = readingFullTextFromSource(source);
		if (!fullText) throw new Error('未能读取文献全文');
		st.readText = fullText;
		st.varsText = fullText;
		try {
			Services.prefs.setCharPref('extensions.zotero.bettertranslate.readscope', JSON.stringify({ itemID, mode: 'fulltext', fallback: false, sections: [], totalSections: 0, chars: fullText.length }));
			Services.prefs.setCharPref('extensions.zotero.bettertranslate.readsource', 'fulltext');
		} catch (e) {}
		const got = await analyzeFullTextVars(fullText, cfg, st.schema, st, token);
		if (token !== st._varsSeq) return;
		st.vars = normalizeReadVars(got, st.schema);
		st.varsText = fullText;
		const hasFullContent = (st.vars.ivs && st.vars.ivs.length) || (st.vars.dvs && st.vars.dvs.length) || (st.vars.cvs && st.vars.cvs.length)
			|| (st.vars.design && st.vars.design !== '无')
			|| (Array.isArray(st.vars.items) && st.vars.items.some(x => x && String(x.content || '').trim() && String(x.content || '').trim() !== '未提及'));
		try { flash(st, hasFullContent ? '已根据全文提取完成' : '全文提取完成，未抽取到可填写内容'); } catch (e) {}
	} catch (e) {
		if (token !== st._varsSeq) return;
		logErr('vars-fulltext', e);
		st.vars = { error: String((e && e.message) || e) };
	} finally {
		if (token === st._varsSeq) { st.varsBusy = false; st.varsBusyText = ''; }
	}
	if (token === st._varsSeq) renderReadPane(st);
}
function varRow(st, kind, idx, v, sec, onDel) {
	const doc = st.doc;
	const taggable = kind === 'iv' || kind === 'dv';
	const tag = (kind === 'iv' ? '自变量：' : '因变量：') + (v.name || '');
	const ed = (cls, text, fn) => {
		const el = elOf(doc, 'span', cls, text || '');
		el.contentEditable = 'true';
		el.spellcheck = false;
		el.title = '可直接修改';
		el.addEventListener('input', () => fn((el.textContent || '').trim()));
		return el;
	};
	if (sec._alt === undefined) sec._alt = 0;
	const addRow = (labParts, valText, onVal, isSub, extraLab) => {
		const row = elOf(doc, 'div', 'tpz-rrow');
		if (sec._alt % 2) row.classList.add('is-alt');
		if (isSub) row.classList.add('is-sub');
		if (labParts.some(x => x && x.classList && x.classList.contains('tpz-vname'))) row.classList.add('is-var');
		sec._alt++;
		if (taggable && st.addedTags && st.addedTags.has(tag)) row.classList.add('is-added');
		const lab = elOf(doc, 'div', 'tpz-rlab');
		labParts.forEach(x => x && lab.appendChild(x));
		if (extraLab) lab.appendChild(extraLab);
		row.appendChild(lab);
		const val = elOf(doc, 'div', 'tpz-rval');
		val.appendChild(ed('tpz-fv', valText, onVal));
		row.appendChild(val);
		sec.appendChild(row);
		return row;
	};
	const mkTagBtn = () => {
		const b = elOf(doc, 'button', 'tpz-vbtn');
		b.type = 'button';
		b.title = (kind === 'iv' ? '把该自变量' : '把该因变量') + '加入 Zotero 标签';
		const svg = svgEl(doc, 'svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3', 'shape-rendering': 'geometricPrecision', 'stroke-linejoin': 'round' });
		svg.appendChild(svgEl(doc, 'path', { d: 'M2.6 3.1h4.2l6.2 6.2-4.1 4.1-6.3-6.3V3.1Z' }));
		svg.appendChild(svgEl(doc, 'circle', { cx: '5.3', cy: '5.8', r: '.85' }));
		b.replaceChildren(svg);
		b.addEventListener('click', (e) => { e.stopPropagation(); addVarTags(st, { kind, idx }); });
		return b;
	};
	const nameEl = ed('tpz-vname', v.name, (t) => { v.name = t; sizeReadLabels(sec.closest('.tpz-card')); });
	const badge = (kind === 'iv' && v.type) ? elOf(doc, 'span', 'tpz-badge ' + (v.type === 'within' ? 'within' : 'between'), v.type === 'within' ? '被试内' : '被试间') : null;
	const nameRow = addRow([nameEl, taggable ? mkTagBtn() : null], v.definition, (t) => { v.definition = t; }, false, onDel ? readDelBtn(doc, onDel) : null);
	if (badge) {
		const badgeLine = elOf(doc, 'div', 'tpz-rbadgeline');
		badgeLine.appendChild(badge);
		nameRow.insertBefore(badgeLine, nameRow.firstChild);
	}
	if (kind === 'dv') addRow([elOf(doc, 'b', 'tpz-flabel', '测量')], v.measure, (t) => { v.measure = t; });
	if (kind === 'cv') addRow([elOf(doc, 'b', 'tpz-flabel', '控制')], v.control, (t) => { v.control = t; });
	if (kind === 'iv' && Array.isArray(v.levels) && v.levels.length) {
		v.levels.forEach((x, i) => {
			const o = (x && typeof x === 'object') ? x : { name: String(x == null ? '' : x), definition: '' };
			v.levels[i] = o;
			addRow([ed('tpz-lvname', o.name, (t) => { o.name = t; sizeReadLabels(sec.closest('.tpz-card')); })], o.definition, (t) => { o.definition = t; }, true);
		});
	}
	return null;
}

function sizeReadLabels(box) {
	if (!box) return;
	const labs = [...box.querySelectorAll('.tpz-rlab')];
	if (!labs.length) return;
	labs.forEach(l => { l.style.width = 'auto'; });
	let w = 0;
	labs.forEach(l => { w = Math.max(w, Math.ceil(l.getBoundingClientRect().width)); });
	labs.forEach(l => { l.style.width = ''; });
	const cap = Math.max(110, Math.round(box.clientWidth / 3));
	const use = Math.min(w + 2, cap);
	const wrap = (w + 2) > cap;
	box.style.setProperty('--labw', use + 'px');
	labs.forEach(l => { l.classList.toggle('is-wrap', wrap); });
}

function syncReadScrollbar(st) {
	try {
		const card = st && st.rcardEl;
		if (!card || !card.parentElement || !card.parentElement.classList.contains('tpz-sideview')) return;
		const w = Math.max(0, card.offsetWidth - card.clientWidth);
		card.parentElement.style.setProperty('--tpz-read-sbw', w + 'px');
	} catch (e) {}
}

function readSchemaFor(st) {
	try {
		if (!st.schema) st.schema = readSchema(loadSettings());
	} catch (e) { st.schema = { keys: READ_DEFAULT_FIELDS.slice(), customs: [] }; }
	return st.schema;
}
function readDelBtn(doc, fn, title) {
	const b = elOf(doc, 'button', 'tpz-rdel');
	b.type = 'button';
	b.title = title || '删除这一项';
	const svg = svgEl(doc, 'svg', { class: 'tpz-delico', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'shape-rendering': 'geometricPrecision', 'aria-hidden': 'true' });
	svg.appendChild(svgEl(doc, 'path', { d: 'M3.2 8h9.6' }));
	b.replaceChildren(svg);
	b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
	return b;
}
function fillAddButton(b, text) {
	const doc = b.ownerDocument;
	const svg = svgEl(doc, 'svg', { class: 'tpz-addico', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3', 'stroke-linecap': 'round', 'shape-rendering': 'geometricPrecision', 'aria-hidden': 'true' });
	svg.appendChild(svgEl(doc, 'path', { d: 'M8 3.4v9.2M3.4 8h9.2' }));
	b.replaceChildren(svg);
	b.title = text;
	b.setAttribute('aria-label', text);
}
function renderReadPane(st) {
	const box = st.rcardEl;
	if (!box) return;
	const doc = st.doc;
	box.replaceChildren();
	const v = st.vars;
	const readText = String(st.readText || st.lastText || '');
	if (st.fullBtn) {
		st.fullBtn.disabled = !st.itemId;
		st.fullBtn.title = st.itemId ? '全文提取：根据整篇文献全文提取字段' : '全文提取：当前没有打开的文献';
	}
	if (!readText && !v && !st.varsBusy) return;
	const noCopy = () => { if (st.copyNoteBtn) st.copyNoteBtn.disabled = true; };
	if (st.varsBusy && !v) { box.appendChild(elOf(doc, 'div', 'tpz-empty', st.varsBusyText || '正在分析…')); if (st.tagAllBtn) st.tagAllBtn.disabled = true; noCopy(); return; }
	if (!v) { noCopy(); ensureVars(st); return; }
	if (v.error) { box.appendChild(elOf(doc, 'div', 'tpz-empty', '未能抽取：' + v.error)); if (st.tagAllBtn) st.tagAllBtn.disabled = true; noCopy(); return; }

	const schema = readSchemaFor(st);
	normalizeReadVars(v, schema);
	const keys = schema.keys.slice();
	const ivs = Array.isArray(v.ivs) ? v.ivs : (v.ivs = []);
	const dvs = Array.isArray(v.dvs) ? v.dvs : (v.dvs = []);
	const cvs = Array.isArray(v.cvs) ? v.cvs : (v.cvs = []);
	v.items = Array.isArray(v.items) ? v.items : [];

	const saveSchema = () => {
		try {
			const cfg = loadSettings();
			cfg.read = cfg.read || {};
			cfg.read.fields = schema.keys.slice();
			cfg.read.extras = (schema.allCustoms || schema.customs || []).join('\n');
			cfg.read.extrasSelected = (schema.customs || []).slice();
			saveSettings(cfg);
		} catch (e) { logErr('read-schema', e); }
	};
	const dropField = (key) => {
		const i = schema.keys.indexOf(key);
		if (i >= 0) schema.keys.splice(i, 1);
		saveSchema();
		renderReadPane(st);
	};
	const dropCustom = (name) => {
		schema.customs = schema.customs.filter(x => x !== name);
		schema.allCustoms = (schema.allCustoms || []).filter(x => x !== name);
		saveSchema();
		renderReadPane(st);
	};

	let fieldNo = 0;
	const mkSection = (label, dot) => {
		const sec = elOf(doc, 'div', 'tpz-csec');
		const lb = elOf(doc, 'div', 'tpz-clabel');
		const tx = elOf(doc, 'span', 'tpz-clabel-text');
		tx.appendChild(elOf(doc, 'i', 'tpz-dot ' + (dot || '')));
		tx.appendChild(elOf(doc, 'span', 'tpz-field-no', '#' + (++fieldNo)));
		tx.appendChild(elOf(doc, 'span', 'tpz-field-name', label));
		lb.appendChild(tx);
		sec.appendChild(lb);
		box.appendChild(sec);
		return sec;
	};
	const mkEd = (text, fn, onBlur) => {
		const el = elOf(doc, 'span', 'tpz-fv', text || '');
		el.contentEditable = 'true';
		el.spellcheck = false;
		el.title = '可直接修改';
		el.addEventListener('input', () => fn((el.textContent || '').trim()));
		if (onBlur) el.addEventListener('blur', () => onBlur(el));
		return el;
	};
	const mkRow = (sec, labNodes, valEl, onDel) => {
		if (sec._alt === undefined) sec._alt = 0;
		const row = elOf(doc, 'div', 'tpz-rrow');
		if (sec._alt % 2) row.classList.add('is-alt');
		sec._alt++;
		const labs = (labNodes || []).filter(Boolean);
		if (labs.length || onDel) {
			const lab = elOf(doc, 'div', 'tpz-rlab');
			labs.forEach(x => lab.appendChild(x));
			if (onDel) lab.appendChild(readDelBtn(doc, onDel));
			row.appendChild(lab);
		}
		const val = elOf(doc, 'div', 'tpz-rval');
		val.appendChild(valEl);
		row.appendChild(val);
		sec.appendChild(row);
		return row;
	};
	const mkAdd = (sec, text, fn) => {
		const b = elOf(doc, 'button', 'tpz-radd');
		b.type = 'button';
		fillAddButton(b, text);
		b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
		const head = sec.querySelector('.tpz-clabel');
		(head || sec).appendChild(b);
	};
	const renderDesign = () => {
		const sec = mkSection('实验设计', '');
		const titleRow = sec.querySelector('.tpz-clabel');
		if (titleRow) titleRow.appendChild(readDelBtn(doc, () => { v.design = ''; dropField('design'); }));
		const designEd = mkEd(v.design, t => { v.design = t; }, (el) => {
			const t = String(el.textContent || '').trim();
			if (!t || t === '未提及') { v.design = '无'; el.textContent = '无'; }
		});
		mkRow(sec, [], designEd);
	};
	const renderVars = (kind, label, dot, items, addText, makeNew) => {
		const sec = mkSection(label, dot);
		items.forEach((x, i) => varRow(st, kind, i, x, sec, () => { items.splice(i, 1); renderReadPane(st); }));
		mkAdd(sec, addText, () => { items.push(makeNew()); renderReadPane(st); });
	};
	const genericAll = keys.filter(k => ['design', 'iv', 'dv', 'cv'].indexOf(k) < 0).map(k => ({ key: k, label: READ_LABELS[k], custom: false }))
		.concat(schema.customs.map(n => ({ key: 'x:' + n, label: n, custom: true })));
	const genericByKey = new Map(genericAll.map(g => [g.key, g]));
	const renderGeneric = (g, sec) => {
		let it = v.items.find(x => x && x.key === g.key);
		if (!it) { it = { key: g.key, label: g.label, content: '' }; v.items.push(it); }
		const lab = elOf(doc, 'b', 'tpz-flabel tpz-ftitle');
		lab.appendChild(elOf(doc, 'span', 'tpz-field-no', '#' + (++fieldNo)));
		lab.appendChild(elOf(doc, 'span', 'tpz-field-name', g.label));
		mkRow(sec, [lab], mkEd(it.content, t => { it.content = t; }),
			() => { v.items = v.items.filter(x => x !== it); if (g.custom) dropCustom(g.label); else dropField(g.key); });
	};
	let order = Array.isArray(schema.order) ? schema.order.slice() : [];
	if (!order.length) {
		['design', 'iv', 'dv', 'cv'].forEach(k => { if (keys.indexOf(k) >= 0) order.push(k); });
		keys.forEach(k => { if (['design', 'iv', 'dv', 'cv'].indexOf(k) < 0 && order.indexOf(k) < 0) order.push(k); });
		schema.customs.forEach(n => order.push('x:' + n));
	}
	let genericSec = null;
	for (const id of order) {
		if (id === 'design') {
			genericSec = null;
			renderDesign();
		} else if (id === 'iv') {
			genericSec = null;
			renderVars('iv', '自变量', '', ivs, '添加自变量', () => ({ name: '新自变量', type: '', definition: '', levels: [] }));
		} else if (id === 'dv') {
			genericSec = null;
			renderVars('dv', '因变量', 'dv', dvs, '添加因变量', () => ({ name: '新因变量', definition: '', measure: '' }));
		} else if (id === 'cv') {
			genericSec = null;
			renderVars('cv', '无关变量', 'cf', cvs, '添加无关变量', () => ({ name: '新变量', definition: '', control: '' }));
		} else {
			const g = genericByKey.get(id);
			if (!g) continue;
			if (!genericSec) { genericSec = elOf(doc, 'div', 'tpz-csec'); box.appendChild(genericSec); }
			renderGeneric(g, genericSec);
		}
	}

	const remaining = READ_PRESETS.filter(([k]) => keys.indexOf(k) < 0).map(([k, l]) => ({ k, l }));
	if (remaining.length) {
		const wrap = elOf(doc, 'div', 'tpz-fpickwrap');
		const head = elOf(doc, 'div', 'tpz-faddhead');
		const title = elOf(doc, 'span', 'tpz-faddtitle', '添加字段');
		const b = elOf(doc, 'button', 'tpz-radd');
		b.type = 'button';
		fillAddButton(b, '添加字段');
		const panel = elOf(doc, 'div', 'tpz-fpick');
		panel.style.display = 'none';
		remaining.forEach(x => {
			const c = elOf(doc, 'button', 'tpz-fchip', x.l);
			c.type = 'button'; c.title = x.l;
			c.addEventListener('click', (ev) => {
				ev.stopPropagation();
				schema.keys.push(x.k);
				saveSchema();
				st.vars = null;
				st.varsText = '';
				renderReadPane(st);
			});
			panel.appendChild(c);
		});
		b.addEventListener('click', (ev) => {
			ev.stopPropagation();
			panel.style.display = panel.style.display === 'none' ? 'flex' : 'none';
		});
		head.appendChild(title);
		head.appendChild(b);
		wrap.appendChild(head);
		wrap.appendChild(panel);
		box.appendChild(wrap);
	}

	const filled = (x) => !!(x && String(x.content || '').trim() && String(x.content || '').trim() !== '未提及');
	const hasAny = ivs.length || dvs.length || cvs.length
		|| !!String(v.design || '').trim()
		|| v.items.some(filled);
	if (!hasAny) box.appendChild(elOf(doc, 'div', 'tpz-empty', '未抽取到内容：可在设置 → 提炼页勾选要分析的字段，再选中文本重试'));
	if (st.tagAllBtn) st.tagAllBtn.disabled = !(ivs.length || dvs.length || cvs.length);
	if (st.copyNoteBtn) st.copyNoteBtn.disabled = !hasAny;
	sizeReadLabels(box);
	syncReadScrollbar(st);
	fitOverlay(st);
}
const NOTE_MARK_START = '<!--zbt-vars-start-->';
const NOTE_MARK_END = '<!--zbt-vars-end-->';

// 把阅读页的「实验设计 + 变量」整理成笔记 HTML（全部转义，避免模型输出里的标签被当成 HTML）
/* 模型可能回 between/within，也可能直接回被试间/被试内 */
function typeLabel(t) {
	const v = String(t || '').trim();
	if (!v) return '';
	if (v === 'within' || v.indexOf('内') >= 0) return '被试内';
	if (v === 'between' || v.indexOf('间') >= 0) return '被试间';
	return v;
}
function lvText(x) {
	if (x && typeof x === 'object') {
		const n = String(x.name || '').trim();
		const d = String(x.definition || '').trim();
		return d ? n + '（' + d + '）' : n;
	}
	return String(x == null ? '' : x);
}
function varsNoteHtml(v) {
	const esc = (x) => mdEsc(String(x == null ? '' : x));
	const ivs = Array.isArray(v.ivs) ? v.ivs.filter(x => x && x.name) : [];
	const dvs = Array.isArray(v.dvs) ? v.dvs.filter(x => x && x.name) : [];
	const cvs = Array.isArray(v.cvs) ? v.cvs.filter(x => x && x.name) : [];
	const items = Array.isArray(v.items) ? v.items.filter(x => x && x.label && String(x.content || '').trim() && String(x.content || '').trim() !== '未提及') : [];
	let h = '<h2>研究设计与变量</h2>';
	if (v.design) h += '<p><b>实验设计：</b>' + esc(v.design) + '</p>';
	if (ivs.length) {
		h += '<p><b>自变量</b></p><ul>';
		ivs.forEach((x) => {
			let li = '<li><b>' + esc(x.name) + '</b>';
			if (x.type) li += '（' + esc(typeLabel(x.type)) + '）';
			if (x.definition) li += '：' + esc(x.definition);
			if (Array.isArray(x.levels) && x.levels.filter(Boolean).length) li += '；水平：' + x.levels.filter(Boolean).map(lvText).map(esc).join('、');
			h += li + '</li>';
		});
		h += '</ul>';
	}
	if (dvs.length) {
		h += '<p><b>因变量</b></p><ul>';
		dvs.forEach((x) => {
			let li = '<li><b>' + esc(x.name) + '</b>' + (x.definition ? '：' + esc(x.definition) : '');
			if (x.measure) li += '；测量：' + esc(x.measure);
			h += li + '</li>';
		});
		h += '</ul>';
	}
	if (cvs.length) {
		h += '<p><b>无关变量</b></p><ul>';
		cvs.forEach((x) => {
			let li = '<li><b>' + esc(x.name) + '</b>' + (x.definition ? '：' + esc(x.definition) : '');
			if (x.control) li += '；控制：' + esc(x.control);
			h += li + '</li>';
		});
		h += '</ul>';
	}
	if (items.length) {
		items.forEach((x) => { h += '<p><b>' + esc(x.label) + '</b>：' + esc(x.content) + '</p>'; });
	}
	return h;
}

function varsNoteText(v) {
	const ivs = Array.isArray(v.ivs) ? v.ivs.filter(x => x && x.name) : [];
	const dvs = Array.isArray(v.dvs) ? v.dvs.filter(x => x && x.name) : [];
	const cvs = Array.isArray(v.cvs) ? v.cvs.filter(x => x && x.name) : [];
	const items = Array.isArray(v.items) ? v.items.filter(x => x && x.label && String(x.content || '').trim() && String(x.content || '').trim() !== '未提及') : [];
	const out = ['研究设计与变量', ''];
	if (v.design) out.push('实验设计：' + v.design, '');
	if (ivs.length) {
		out.push('自变量');
		ivs.forEach((x) => {
			let s = '- ' + x.name + (x.type ? '（' + typeLabel(x.type) + '）' : '') + (x.definition ? '：' + x.definition : '');
			if (Array.isArray(x.levels) && x.levels.filter(Boolean).length) s += '；水平：' + x.levels.filter(Boolean).map(lvText).join('、');
			out.push(s);
		});
		out.push('');
	}
	if (dvs.length) {
		out.push('因变量');
		dvs.forEach((x) => {
			let s = '- ' + x.name + (x.definition ? '：' + x.definition : '');
			if (x.measure) s += '；测量：' + x.measure;
			out.push(s);
		});
		out.push('');
	}
	if (cvs.length) {
		out.push('无关变量');
		cvs.forEach((x) => {
			let s = '- ' + x.name + (x.definition ? '：' + x.definition : '');
			if (x.control) s += '；控制：' + x.control;
			out.push(s);
		});
		out.push('');
	}
	if (items.length) {
		items.forEach((x) => { out.push(x.label + '：' + x.content); });
		out.push('');
	}
	return out.join('\n');
}

// 写入当前条目的子笔记：已有本插件写入的区块就就地替换，避免重复点击堆叠内容
function noteDiag(msg) {
	try { Services.prefs.setCharPref('extensions.zotero.bettertranslate.copy-error', String(msg).slice(0, 220)); } catch (e) {}
}
// 找到可作为「笔记父条目」的普通文献：附件/笔记都往上找，直到 regular item
function regularAncestorOf(item) {
	let cur = item, guard = 0;
	while (cur && guard++ < 6) {
		try { if (cur.isRegularItem && cur.isRegularItem()) return cur; } catch (e) {}
		const pid = cur.parentItemID | 0;
		if (!pid) return null;
		try { cur = Zotero.Items.get(pid); } catch (e) { return null; }
	}
	return null;
}
function writeSectionIntoNote(note, section) {
	const cur = String(note.getNote() || '');
	const a = cur.indexOf(NOTE_MARK_START);
	const b = cur.indexOf(NOTE_MARK_END);
	const next = (a >= 0 && b > a)
		? cur.slice(0, a) + section + cur.slice(b + NOTE_MARK_END.length)
		: cur + (cur ? '<hr/>' : '') + section;
	note.setNote(next);
	return note.saveTx();
}
async function copyVarsToNote(st) {
	const v = st.vars;
	noteDiag('start');
	if (!v || v.error) { noteDiag('no-vars'); flash(st, '还没有可复制的变量'); return; }
	const id = st.itemId | 0;
	if (!id) { noteDiag('no-item'); flash(st, '未关联文献条目，无法写入笔记'); return; }
	let item = null;
	try { item = Zotero.Items.get(id); } catch (e) { item = null; }
	if (!item) { noteDiag('item-missing:' + id); flash(st, '未找到该文献条目'); return; }
	noteDiag('sel=' + item.id + ' type=' + item.itemType + ' pid=' + (item.parentItemID | 0));
	const section = NOTE_MARK_START + varsNoteHtml(v) + NOTE_MARK_END;

	// 附件（PDF）或笔记都不能当父条目：先找到普通文献；没有就写进当前笔记本身
	const target = regularAncestorOf(item);
	if (!target) {
		let note = null;
		try { if (item.isNote && item.isNote()) note = item; } catch (e) {}
		if (note) {
			try { await writeSectionIntoNote(note, section); }
			catch (e) { const msg = String((e && e.message) || e); noteDiag('self-note-fail:' + msg); flash(st, '写入笔记失败：' + msg); return; }
			const ok0 = copyText(st.doc, varsNoteText(v));
			noteDiag('ok self-note=' + note.id + ' clip=' + (ok0 ? 1 : 0));
			flash(st, '已写入当前笔记' + (ok0 ? '并复制到剪贴板' : '（剪贴板未写入）'));
			return;
		}
		// 独立附件等：建一条独立笔记，避免丢内容
		try {
			const n = new Zotero.Item('note');
			n.libraryID = item.libraryID || Zotero.Libraries.userLibraryID;
			n.setNote(section);
			await n.saveTx();
			const ok1 = copyText(st.doc, varsNoteText(v));
			noteDiag('ok standalone note=' + n.id);
			flash(st, '该条目没有上级文献，已创建独立笔记' + (ok1 ? '并复制到剪贴板' : ''));
		} catch (e) {
			const msg = String((e && e.message) || e);
			noteDiag('standalone-fail:' + msg);
			flash(st, '写入笔记失败：' + msg);
		}
		return;
	}

	let note = null;
	try {
		const ids = target.getNotes ? target.getNotes() : [];
		for (const nid of ids) {
			const n = Zotero.Items.get(nid);
			const c = n && n.getNote ? String(n.getNote() || '') : '';
			if (c.indexOf(NOTE_MARK_START) >= 0) { note = n; break; }
		}
	} catch (e) {}
	try {
		if (note) {
			await writeSectionIntoNote(note, section);
		} else {
			const n = new Zotero.Item('note');
			n.libraryID = target.libraryID || Zotero.Libraries.userLibraryID;
			n.parentItemID = target.id;
			n.setNote(section);
			await n.saveTx();
			note = n;
		}
	} catch (e) {
		const msg = String((e && e.message) || e);
		noteDiag('save-fail:' + msg);
		flash(st, '写入笔记失败：' + msg);
		return;
	}
	noteDiag('note-ok:' + (note && note.id) + ' parent=' + target.id);
	const ok = copyText(st.doc, varsNoteText(v));
	noteDiag('ok note=' + (note && note.id) + ' clip=' + (ok ? 1 : 0));
	flash(st, '已写入笔记' + (ok ? '并复制到剪贴板' : '（剪贴板未写入）'));
}

async function addVarTags(st, which) {
	const v = st.vars;
	if (!v || v.error) { flash(st, '还没有可加入的变量'); return; }
	const ivs = Array.isArray(v.ivs) ? v.ivs : [];
	const dvs = Array.isArray(v.dvs) ? v.dvs : [];
	const cvs = Array.isArray(v.cvs) ? v.cvs : [];
	let tags = [];
	let keys = [];
	if (which === 'all') {
		ivs.forEach(x => { if (x && x.name) { tags.push('自变量：' + x.name); keys.push('iv:' + x.name); } });
		dvs.forEach(x => { if (x && x.name) { tags.push('因变量：' + x.name); keys.push('dv:' + x.name); } });
		cvs.forEach(x => { if (x && x.name) { tags.push('无关变量：' + x.name); keys.push('cv:' + x.name); } });
	} else if (which && which.kind === 'iv') {
		const x = ivs[which.idx]; if (x && x.name) { tags.push('自变量：' + x.name); keys.push('iv:' + x.name); }
	} else if (which && which.kind === 'dv') {
		const x = dvs[which.idx]; if (x && x.name) { tags.push('因变量：' + x.name); keys.push('dv:' + x.name); }
	}
	if (!tags.length) { flash(st, '没有可加入的变量'); return; }
	const id = st.itemId | 0;
	if (!id) { flash(st, '未关联文献条目，无法写入标签'); return; }
	let item = null;
	try { item = Zotero.Items.get(id); } catch (e) { item = null; }
	if (!item) { flash(st, '未找到该文献条目'); return; }
	let added = 0;
	try {
		for (const t of tags) {
			try { item.addTag(t, 0); added++; } catch (e) {}
		}
		await item.saveTx();
	} catch (e) { flash(st, '写入标签失败：' + ((e && e.message) || e)); return; }
	st.addedTags = st.addedTags || new Set();
	tags.forEach(t => st.addedTags.add(t));
	flash(st, '已加入 ' + added + ' 个标签');
	renderReadPane(st);
}

function setNote(st, msg) {
	st.note = msg;
	if (msg) flash(st, msg);
}
function copyText(doc, txt) {
	try {
		const helper = Cc['@mozilla.org/widget/clipboardhelper;1'].getService(Ci.nsIClipboardHelper);
		if (helper && txt) { helper.copyString(txt); return true; }
	} catch (e) {}
	try {
		const ta = doc.createElement('textarea');
		ta.value = txt;
		ta.style.cssText = 'position:fixed;opacity:0;top:-999px';
		doc.body.appendChild(ta);
		ta.focus(); ta.select();
		const ok = doc.execCommand('copy');
		ta.remove();
		return ok;
	} catch (e) {}
	return false;
}
/* ---------------- 轻量 Markdown 渲染（安全子集，用于译文/释义框） ---------------- */
// 先整体做 HTML 转义再解析 Markdown，因此模型或词典返回的任何标签都只会当作纯文本显示。
function mdEsc(s) {
	return String(s == null ? '' : s)
		.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function mdInline(escaped) {
	return String(escaped)
		.replace(/`([^`\n]+)`/g, '<code>$1</code>')
		.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
		.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
		.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
		.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>');
}
function mdToHtml(src) {
	const text = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
	if (!text.trim()) return '';
	const lines = text.split('\n');
	const out = [];
	const para = [];
	const quote = [];
	let list = '';
	const flushPara = () => { if (para.length) { out.push('<p>' + para.join('<br>') + '</p>'); para.length = 0; } };
	const flushList = () => { if (list) { out.push('</' + list + '>'); list = ''; } };
	const flushQuote = () => { if (quote.length) { out.push('<blockquote>' + quote.join('<br>') + '</blockquote>'); quote.length = 0; } };
	const flushAll = () => { flushPara(); flushList(); flushQuote(); };
	const openList = (kind) => { if (list !== kind) { flushPara(); flushList(); out.push('<' + kind + '>'); list = kind; } };
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].replace(/\s+$/, '');
		const t = line.trim();
		if (!t) { flushAll(); continue; }
		if (/^```/.test(t)) { // 围栏代码块
			flushAll();
			const buf = [];
			for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) buf.push(lines[i]);
			out.push('<pre><code>' + mdEsc(buf.join('\n')) + '</code></pre>');
			continue;
		}
		if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { flushAll(); out.push('<hr>'); continue; }
		const h = t.match(/^(#{1,6})\s+(.*)$/);
		if (h) {
			flushAll();
			out.push('<div class="md-h' + Math.min(h[1].length, 4) + '">' + mdInline(mdEsc(h[2])) + '</div>');
			continue;
		}
		const sec = t.match(/^【([^】]{1,16})】\s*(.*)$/); // 【释义】这类小节标签
		if (sec) {
			flushAll();
			out.push('<div class="md-sec">' + mdInline(mdEsc(sec[1])) + '</div>');
			if (sec[2]) para.push(mdInline(mdEsc(sec[2])));
			continue;
		}
		const q = t.match(/^>\s?(.*)$/);
		if (q) { flushPara(); flushList(); quote.push(mdInline(mdEsc(q[1]))); continue; }
		flushQuote();
		const ul = t.match(/^[-*+]\s+(.*)$/);
		if (ul) { openList('ul'); out.push('<li>' + mdInline(mdEsc(ul[1])) + '</li>'); continue; }
		const ol = t.match(/^\d{1,3}[.)]\s+(.*)$/);
		if (ol) { openList('ol'); out.push('<li>' + mdInline(mdEsc(ol[1])) + '</li>'); continue; }
		flushList();
		para.push(mdInline(mdEsc(t)));
	}
	flushAll();
	return out.join('');
}
/* 把原文/译文切成句子，逐句配成「原/译」两行；句数对不上时退回整段一组。 */
function splitSentences(text) {
	let s = String(text || '').replace(/\s+/g, ' ').trim();
	if (!s) return [];
	const guards = [];
	const protect = (m) => { guards.push(m); return '\u0001' + (guards.length - 1) + '\u0002'; };
	// 保护常见缩写、姓名首字母与小数，避免被句号误切
	s = s.replace(/\b(?:e\.g|i\.e|etc|vs|Fig|Eq|No|pp|cf|Dr|Mr|Mrs|Ms|Prof|St|Inc|Ltd|approx|ca|resp|al|Ph\.D|U\.S|U\.K)\./gi, protect);
	s = s.replace(/\b[A-Z]\./g, protect);
	s = s.replace(/(\d)\.(\d)/g, (m, a, b) => a + '\u0000' + b);
	const out = [];
	let buf = '';
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		buf += c;
		if (!/[.!?。！？]/.test(c)) continue;
		let j = i + 1;
		while (j < s.length && /["'”’）)\]]/.test(s[j])) { buf += s[j]; j++; }
		if (j >= s.length || /\s/.test(s[j]) || /[\u3400-\u9fff]/.test(s[j]) || /[A-Z]/.test(s[j])) {
			const t = buf.trim();
			if (t) out.push(t);
			buf = '';
			i = j - 1;
		}
	}
	if (buf.trim()) out.push(buf.trim());
	// 控制字符是 splitSentences 内部的占位符（保护句点/编号），不是用户内容。
	// eslint-disable-next-line no-control-regex
	return out.map((x) => x.replace(/\u0001(\d+)\u0002/g, (_, n) => guards[+n] || '').replace(/\u0000/g, '.'));
}
function buildLinePairs(srcText, transText, isWord) {
	const src = String(srcText || '').trim();
	const trans = String(transText || '').trim();
	if (!src) return [];
	if (isWord) return [{ src, trans, word: true }];
	const srcUnits = splitSentences(src);
	const transLines = trans.split(/\n+/).map((x) => x.trim()).filter(Boolean);
	let transUnits = null;
	// 模型按“每句译文一行”输出时，优先按行配；否则按句切
	if (transLines.length > 1 && transLines.length === srcUnits.length) transUnits = transLines;
	if (!transUnits) {
		const ts = splitSentences(trans);
		if (ts.length === srcUnits.length) transUnits = ts;
	}
	if (transUnits && srcUnits.length && transUnits.length === srcUnits.length) {
		return srcUnits.map((s, i) => ({ src: s, trans: transUnits[i] }));
	}
	return [{ src, trans }];
}
/* 译文区里夹着只读原文行；复制/编辑只取「译」行，避免把原文当成译文 */
function outTranslationText(st) {
	if (!st || !st.outEl) return '';
	const lines = st.outEl.querySelectorAll('.tpz-lp-trans');
	if (lines.length) return Array.from(lines).map((el) => el.textContent || '').join('\n');
	return st.outEl.textContent || '';
}
function renderOut(st) {
	if (!st.outEl) return;
	const txt = String(st.resultText || '');
	const bilingual = displayMode(st.display) === 'bilingual';
	if (bilingual && String(st.lastText || '').trim()) {
		const pairs = buildLinePairs(st.lastText, txt, !!st.wordText);
		if (pairs.length) {
			st.outEl.innerHTML = pairs.map((p) => {
				const cls = 'tpz-lp' + (p.word ? ' is-word' : '');
				const body = st.err ? mdEsc(p.trans) : mdToHtml(p.trans);
				return '<div class="' + cls + '">'
					+ '<div class="tpz-lp-src" contenteditable="false">' + mdEsc(p.src) + '</div>'
					+ '<div class="tpz-lp-trans">' + body + '</div>'
					+ '</div>';
			}).join('');
			st.outRendered = txt;
			st.outDisplay = 'bilingual';
			return;
		}
	}
	if (st.err || !txt) st.outEl.textContent = st.err ? txt : '';
	else st.outEl.innerHTML = mdToHtml(txt);
	st.outRendered = txt;
	st.outDisplay = displayMode(st.display);
}
function renderUI(st) {
	if (!st.ovEl || !st.ovEl.isConnected) return;
	const focused = st.doc.activeElement === st.outEl;
	if (st.forceOut || !(focused && st.outDirty)) {
		if (st.outRendered !== st.resultText || st.outDisplay !== st.display) renderOut(st);
		st.outDirty = false;
	}
	st.forceOut = false;
	st.outEl.classList.toggle('tpz-err', !!st.err);
	if (st.wordHintEl) {
		const showHint = displayMode(st.display) === 'bilingual' && st.wordLink && !st.wordText && !st.err && !!String(st.lastText || '').trim();
		st.wordHintEl.hidden = !showHint;
	}
	const p = st.phonEl;
	if (p) {
		p.replaceChildren();
		if (st.wordText && /[A-Za-z]/.test(st.wordText)) {
			const ph = st.wordPhon || {};
			const add = (lab, val, region) => {
				const b = st.doc.createElement('button');
				b.className = 'tpz-btn';
				b.textContent = lab + (val ? ' [' + val + ']' : '') + ' 🔊';
				b.title = '朗读' + lab;
				b.addEventListener('click', (ev) => { ev.stopPropagation(); speakWord(st, region); });
				p.appendChild(b);
			};
			add('美音', ph.us || '', 'us');
			add('英音', ph.uk || '', 'uk');
		}
	}
	if (st.tab === 'read' && st.ovVisible && !st.busy) renderReadPane(st);
	fitOverlay(st);
}
function speakWord(st, region) {
	try {
		const w = st.doc.defaultView;
		if (!w || !w.speechSynthesis || !st.wordText) return;
		const synth = w.speechSynthesis;
		synth.cancel();
		const word = st.wordText;
		const good = /samantha|alex|ava|allison|susan|joanna|zoe|ivy|victoria|aria|daniel|fiona|moira|tessa|karen|serena|sonia|katya|kanya|melina|sara|moira|karen/i;
		const bad = /junior|ralph|fred|nicky|aaron|siri|compact|alloy|nova|echo|shimmer|maya|zarvox|ellie|rocko|shelley|grandma|grandpa|eddy|reed|jester|organ/i;
		const want = region === 'uk' ? 'en-gb' : 'en-us';
		const speak = () => {
			try {
				let voices = synth.getVoices() || [];
				if (!voices.length) return; // voiceschanged 后再试
				const u = new w.SpeechSynthesisUtterance(word);
				u.rate = 0.85; u.pitch = 1; u.volume = 1;
				const byLang = voices.filter(v => v && v.lang && v.lang.toLowerCase().indexOf(want) === 0);
				let best = byLang.find(v => !bad.test(v.name) && good.test(v.name))
					|| byLang.find(v => !bad.test(v.name))
					|| byLang[0];
				if (!best) { // en-US 没有好音色：用任何非坏 en-GB
					const gb = voices.filter(v => v && v.lang && v.lang.toLowerCase().indexOf('en-gb') === 0);
					best = gb.find(v => !bad.test(v.name)) || gb[0];
				}
				if (best) { u.voice = best; u.lang = best.lang; }
				else { u.lang = want === 'en-gb' ? 'en-GB' : 'en-US'; }
				w.setTimeout(() => { try { synth.speak(u); } catch (e) {} }, 40);
			} catch (e) {}
		};
		if ((synth.getVoices() || []).length) speak();
		else {
			const onV = () => { synth.removeEventListener('voiceschanged', onV); speak(); };
			synth.addEventListener('voiceschanged', onV);
			w.setTimeout(() => { synth.removeEventListener('voiceschanged', onV); if (!synth.speaking) { try { const u = new w.SpeechSynthesisUtterance(word); u.lang = want === 'en-gb' ? 'en-GB' : 'en-US'; u.rate = 0.85; synth.speak(u); } catch (e) {} } }, 600);
		}
	} catch (e) {}
}
function containOverlay(st) {
	try {
		if (!st.ovEl) return;
		const vw = st.doc.defaultView.innerWidth, vh = st.doc.defaultView.innerHeight;
		const r = st.ovEl.getBoundingClientRect();
		const curL = parseFloat(st.ovEl.style.left) || 0;
		const curT = parseFloat(st.ovEl.style.top) || 0;
		let L = curL, T = curT;
		if (L + r.width > vw - 6) L = Math.max(4, vw - 6 - r.width);
		if (T + r.height > vh - 6) T = Math.max(4, vh - 6 - r.height);
		if (L !== curL || T !== curT) { st.ovEl.style.left = L + 'px'; st.ovEl.style.top = T + 'px'; }
	} catch (e) {}
}
function fitOverlay(st) {
	try {
		if (!st.ovEl) return;
		if (st.maxed) { try { pdfPositionNativeReaders(st); } catch (e) {} return; }
		const vw = st.doc.defaultView.innerWidth;
		// 固定宽度不可由用户缩放：约为阅读窗口 40%（原 50% 缩短 20%）
		const w = Math.max(280, Math.round(vw * 0.4));
		st.ovEl.style.width = Math.min(w, Math.max(280, vw - 16)) + 'px';
		const maxH = st.doc.defaultView.innerHeight - 30;
		const h = st.ovEl.getBoundingClientRect().height;
		const scrollEl = st.scrollEl || st.outEl;
		if (scrollEl) {
			if (h > maxH) scrollEl.style.maxHeight = Math.max(120, maxH - 150) + 'px';
			else scrollEl.style.maxHeight = '40vh';
			scrollEl.style.overflow = 'auto';
		}
		// 滚动交给外层 pair，译文框自身不再单独出现滚动条
		if (st.outEl) { st.outEl.style.maxHeight = 'none'; st.outEl.style.overflow = 'visible'; }
		containOverlay(st);
		try { pdfPositionNativeReaders(st); } catch (e) {}
		refreshReadMetrics(st);
		// 内容渲染后再校准一次边界
		st.doc.defaultView.setTimeout(() => {
			containOverlay(st); refreshReadMetrics(st);
			try { pdfPositionNativeReaders(st); } catch (e) {}
		}, 120);
	} catch (e) {}
}

async function runTranslate(st, text) {
	if (st.busy) return;
	const cfg = loadSettings();
	st.display = displayMode(cfg.ui && cfg.ui.display);
	st.wordLink = !(cfg.ui && cfg.ui.wordLink === false);
	st._wordSeq++;
	resetHover(st);
	clearWordHighlights(st);
	// 单词 → 单词模式（词典优先，词典关闭/失败时用 AI 单词讲解）；短语/句子/段落 → AI 翻译
	const word = extractWord(text);
	const isWord = !!word;
	const ask = isWord ? word : text;
	const wantDict = isWord && cfg.dict.provider !== 'off';
	st.engineLabel = wantDict ? '词典' : isWord ? '单词' : 'AI';
	st.wordText = isWord ? word : '';
	st.wordPhon = null;
	st.resultText = '正在' + (wantDict ? '查询词典…' : isWord ? '生成单词讲解…' : '翻译…');
	st.err = false; st.note = '';
	st.forceOut = true;
	renderUI(st);
	st.busy = true;
	const seq = ++st.seq;
	const t0 = Date.now();
	// 新的翻译开始时取消上一次仍在流式输出的请求
	try { if (st.aiAbort) st.aiAbort.abort(); } catch (e) {}
	const aborter = typeof AbortController === 'function' ? new AbortController() : null;
	st.aiAbort = aborter;
	let streamed = false;
	let cachedHit = false;
	let lastPaint = 0;
	let lastLen = 0;
	const onDelta = (acc) => {
		if (seq !== st.seq) return;
		streamed = true;
		const now = Date.now();
		// 节流：至少 90ms 或新增 24 字才重绘，避免流式时抖动
		if (now - lastPaint < 90 && String(acc).length - lastLen < 24) return;
		lastPaint = now;
		lastLen = String(acc).length;
		st.resultText = acc;
		st.forceOut = true;
		renderUI(st);
	};
	const aiOpts = {
		onDelta,
		signal: aborter ? aborter.signal : undefined,
		onCached: () => { cachedHit = true; }
	};
	try {
		let out = '';
		if (wantDict) {
			try {
				const d = await dictLookup(ask, cfg);
				if (d && typeof d === 'object') { out = d.text || ''; st.wordPhon = d.phon || null; }
				else out = String(d || '');
			} catch (e) {
				st.wordPhon = null;
				st.engineLabel = '单词';
				st.note = '词典不可用，已改用 AI 讲解：' + e.message;
				out = await aiTranslate(ask, true, cfg, aiOpts);
			}
		} else {
			if (isWord) st.note = '词典已关闭，单词改走 AI 讲解';
			out = await aiTranslate(ask, isWord, cfg, aiOpts);
		}
		if (seq !== st.seq) return;
		st.resultText = out;
		st.err = false;
		st.forceOut = true;
		const ms = Date.now() - t0;
		const parts = [];
		if (st.note) parts.push(st.note);
		parts.push(cachedHit ? '缓存命中' : ('耗时 ' + (ms / 1000).toFixed(1) + 's' + (streamed ? ' · 流式' : '')));
		st.note = parts.join(' · ');
		renderUI(st);
	} catch (e) {
		if (seq !== st.seq) return;
		logErr('translate', e);
		st.resultText = '翻译失败：' + String((e && e.message) || e);
		st.err = true;
		st.forceOut = true;
		renderUI(st);
	} finally { st.busy = false; }
}

/* ---------------- 选区与条目 ---------------- */
function selectionFromFrames(doc) {
	const found = [];
	const ok = (t) => { const x = String(t || '').trim(); return x.length > 0 && /[A-Za-z\u4e00-\u9fff]/u.test(x); };
	(function walk(w, depth) {
		try {
			if (!w || depth > 3) return;
			if (w.getSelection) { const t = String(w.getSelection() || '').trim(); if (ok(t)) found.push(t); }
			for (let i = 0; i < (w.frames ? w.frames.length : 0); i++) { try { walk(w.frames[i], depth + 1); } catch (e) {} }
		} catch (e) {}
	})(doc.defaultView, 0);
	found.sort((a, b) => b.length - a.length);
	return found[0] || '';
}
function getReaderItemTitle(reader) {
	try {
		const it = reader && reader._item;
		if (!it || typeof it.getField !== 'function') return '';
		const isAtt = (typeof it.isAttachment === 'function' && it.isAttachment()) || it.itemTypeID === 14;
		if (isAtt) {
			const pid = it.parentItemID || (it.parentItem ? it.parentItem.id : null);
			const p = pid ? Zotero.Items.get(pid) : null;
			if (p && typeof p.getField === 'function') { const t = p.getField('title') || ''; if (t) return t; }
		}
		return it.getField('title') || '';
	} catch (e) { return ''; }
}
function anchorRectOf(event) {
	try {
		const params = event.params || {};
		const r = params.rect || (params.params && params.params.rect);
		if (r && (r.x != null || r.left != null)) {
			return { x: r.x != null ? r.x : r.left, y: r.y != null ? r.y : r.top, width: r.width || 0, height: r.height || 0 };
		}
	} catch (e) {}
	return null;
}


function selectionAnchorRect(doc) {
	try {
		const root = doc.defaultView;
		if (!root) return null;
		let best = null;
		(function walk(w, depth) {
			try {
				if (!w || depth > 5) return;
				let sel = null;
				try { sel = w.getSelection && w.getSelection(); } catch (e) {}
				if (sel && !sel.isCollapsed && sel.rangeCount) {
					const r = sel.getRangeAt(0);
					const rect = r.getBoundingClientRect();
					if (rect && rect.width > 0 && rect.height > 0) {
						// 换算到 root 文档视口坐标：逐层累加 iframe 偏移
						let offL = rect.left, offT = rect.top;
						try {
							let n = w;
							while (n && n !== root && n.parent) {
								const fe = n.frameElement;
								if (fe && fe.getBoundingClientRect) {
									const fr = fe.getBoundingClientRect();
									offL += fr.left;
									offT += fr.top;
								}
								n = n.parent;
							}
						} catch (e) {}
						const cand = { left: offL, top: offT, width: rect.width, height: rect.height, depth };
						if (!best || cand.depth > best.depth) best = cand;
					}
				}
				for (let i = 0; i < (w.frames ? w.frames.length : 0); i++) { try { walk(w.frames[i], depth + 1); } catch (e) {} }
			} catch (e) {}
		})(root, 0);
		return best;
	} catch (e) { return null; }
}
/* 关闭 Zotero 自带的文本选择弹窗（高亮/下划线/添加注释），只保留本插件的面板。
   该弹窗由 reader 内部的 React 组件渲染为 .selection-popup，注入样式即可隐藏。 */
const ZBT_HIDE_POPUP_ID = 'zbt-hide-selection-popup';
function hideZoteroSelectionPopup(doc) {
	const a = adapter();
	if (a) { try { a.hideSelectionPopup(doc); return; } catch (e) {} }
	try {
		if (!doc || typeof doc.createElement !== 'function') return;
		const css = '.selection-popup{display:none !important;}';
		const inject = (root) => {
			try {
				if (!root) return;
				const found = root.getElementById ? root.getElementById(ZBT_HIDE_POPUP_ID) : (root.querySelector && root.querySelector('#' + ZBT_HIDE_POPUP_ID));
				if (found) return;
				const st = doc.createElement('style');
				st.id = ZBT_HIDE_POPUP_ID;
				st.textContent = css;
				(root.head || root.documentElement || root).appendChild(st);
			} catch (e) {}
		};
		inject(doc);
		// Zotero 把选区弹窗渲染在 #annotation-overlay 的 shadow root 里，文档级样式进不去
		const ov = doc.getElementById && doc.getElementById('annotation-overlay');
		if (ov && ov.shadowRoot) inject(ov.shadowRoot);
	} catch (e) {}
}
function hideAllReaderSelectionPopups() {
	const a = adapter();
	if (a) { try { a.hidePopupInAllReaders(); return; } catch (e) {} }
	try {
		if (!Zotero.Reader || !Zotero.Reader._readers) return;
		for (const r of Zotero.Reader._readers) {
			try { if (r && r._iframeWindow && r._iframeWindow.document) hideZoteroSelectionPopup(r._iframeWindow.document); } catch (e) {}
		}
	} catch (e) {}
}
function onTextSelectionPopup(event) {
	try {
		const { reader, doc, params } = event;
		if (!doc || !doc.defaultView) return;
		if (reader && reader._tpzCompareEmbedded) return;
		hideZoteroSelectionPopup(doc);
		try { if (reader && reader._iframeWindow && reader._iframeWindow.document) hideZoteroSelectionPopup(reader._iframeWindow.document); } catch (e) {}
		const ann = (params && params.annotation) || (params && params.params && params.params.annotation) || {};
		let text = selectionFromFrames(doc);
		const looks = (s) => { const t = String(s || '').trim(); return t.length > 0 && /[A-Za-z\u4e00-\u9fff]/u.test(t); };
		if (!looks(text)) { for (const k of ['text', 'annotationText', 'selectedText', 'quote']) { try { if (looks(ann[k])) { text = ann[k]; break; } } catch (e) {} } }
		try { Services.prefs.setCharPref('extensions.zotero.bettertranslate.popup', String(Date.now())); } catch (e) {}
		text = cleanText(text);
		if (!text) { try { Services.prefs.setCharPref('extensions.zotero.bettertranslate.emptytext', String(Date.now())); } catch (e) {} return; }
		try { Services.prefs.setCharPref('extensions.zotero.bettertranslate.gottext', String(Date.now())); } catch (e) {}
		const win = reader && reader._iframeWindow ? reader._iframeWindow : null;
		const st = getState(doc, win);
		lastPopupState = st;
		try {
			st.itemId = (reader && typeof reader.itemID === 'number') ? reader.itemID : 0;
			st.itemTitle = getReaderItemTitle(reader);
		} catch (e) {}
		ensureOverlay(st);
		try {
			const visibleTabs = applyPopupTabVisibility(st);
			if (visibleTabs.indexOf(st.tab) < 0) setTab(st, 'trans');
		} catch (e) {}
		try {
			const dark = (st.doc.defaultView.matchMedia && st.doc.defaultView.matchMedia('(prefers-color-scheme: dark)').matches);
			if (dark !== st.dark) { st.dark = dark; st.ovEl.classList.toggle('tpz-dark', !!dark); }
		} catch (e) {}
		st.forceOut = true;
		const same = text === st.lastText;
		if (!same) {
			st.vars = null; st.varsText = ''; st.varsBusy = false; st.varsBusyText = ''; st._varsSeq = (st._varsSeq || 0) + 1;
			st.readText = ''; st._readMode = ''; st._fullItemId = 0; st._fullSelText = ''; st._lastSelText = '';
		}
		const hasRes = st.resultText && !st.resultText.startsWith('正在');
		if (same && (st.busy || hasRes) && st.ovVisible) return;
		let pos = null;
		try { pos = selectionAnchorRect(doc); } catch (e) {}
		if (!pos) {
			const ar = anchorRectOf(event);
			if (ar) pos = { left: ar.x, top: ar.y, width: ar.width || 0, height: ar.height || 0 };
		}
		const vw = doc.defaultView.innerWidth, vh = doc.defaultView.innerHeight;
		let x = 60, y = 80;
		if (pos) {
			x = Math.max(4, Math.min(pos.left, Math.max(4, vw - 320)));
			y = pos.top + pos.height + 10;
			if (y + 140 > vh) y = Math.max(4, pos.top - 140);
		}
		st.ovEl.style.left = x + 'px';
		st.ovEl.style.top = Math.max(4, Math.min(y, Math.max(4, vh - 40))) + 'px';
		try { Services.prefs.setCharPref('extensions.zotero.bettertranslate.shown', String(Date.now())); } catch (e) {}
		if (st.maxed) { st.maxed = false; st.ovEl.classList.remove('tpz-max'); if (st.maxBtn) st.maxBtn.title = '最大化'; }
		st.ovEl.classList.add('tpz-show');
		st.ovEl.style.opacity = '1';
		st.ovEl.style.pointerEvents = 'auto';
		st.ovVisible = true;
		addOutsideClosers(st);
		doc.defaultView.setTimeout(() => {
			try {
				const r = st.ovEl.getBoundingClientRect();
				const cs = doc.defaultView.getComputedStyle(st.ovEl);
				const info = JSON.stringify({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), opacity: cs.opacity, display: cs.display, z: cs.zIndex, vis: doc.visibilityState, vw: doc.defaultView.innerWidth, connected: st.ovEl.isConnected, parent: st.ovEl.parentNode ? st.ovEl.parentNode.nodeName : 'none' });
				Services.prefs.setCharPref('extensions.zotero.bettertranslate.vis', info);
			} catch (e) {}
		}, 400);
		if (same && (st.busy || hasRes)) return;
		if (st.tab !== 'trans') setTab(st, 'trans');
		st.lastText = text;
		runTranslate(st, text);
	} catch (e) {
		_log('onTextSelectionPopup: ' + e);
		try { Services.prefs.setCharPref('extensions.zotero.bettertranslate.err', String((e && e.message) || e)); } catch (e2) {}
	}
}

/* 在 Zotero 阅读页顶部工具栏添加译读笔记入口。Zotero 的 renderToolbar 自定义区域
   位于工具栏 .end 内、Aa 外观按钮（#appearance）左侧，因此直接使用官方扩展点即可。 */
function openReaderPopupMaximized(reader, doc) {
	if (!reader || !doc) return false;
	if (reader._tpzCompareEmbedded) return false;
	try { installTabsCloseGuard(reader._window); } catch (e) {}
	let win = doc.defaultView;
	try {
		if (reader._iframeWindow && reader._iframeWindow.document === doc) win = reader._iframeWindow;
	} catch (e) {}
	const st = getState(doc, win || doc.defaultView);
	lastPopupState = st;
	try {
		st.itemId = (typeof reader.itemID === 'number') ? reader.itemID : 0;
		st.itemTitle = getReaderItemTitle(reader);
	} catch (e) {}
	ensureOverlay(st);
	try { applyPopupTabVisibility(st); } catch (e) {}
	if (st.tab !== 'trans') { try { setTab(st, 'trans'); } catch (e) { st.tab = 'trans'; } }
	try {
		const dark = !!(doc.defaultView.matchMedia && doc.defaultView.matchMedia('(prefers-color-scheme: dark)').matches);
		if (dark !== st.dark) { st.dark = dark; st.ovEl.classList.toggle('tpz-dark', !!dark); }
	} catch (e) {}
	if (!st.ovEl.style.left) st.ovEl.style.left = '60px';
	if (!st.ovEl.style.top) st.ovEl.style.top = '80px';
	st.maxed = true;
	st._maxT = Date.now();
	st.ovEl.classList.add('tpz-max');
	st.ovEl.classList.add('tpz-show');
	st.ovEl.style.opacity = '1';
	st.ovEl.style.pointerEvents = 'auto';
	st.ovVisible = true;
	if (st.maxBtn) st.maxBtn.title = '还原';
	addOutsideClosers(st);
	fitOverlay(st);
	try { refreshReadMetrics(st); } catch (e) {}
	return true;
}
function createReaderToolbarButton(reader, doc) {
	if (!reader || !doc || reader._tpzCompareEmbedded) return null;
	try { if (typeof reader._isTransient === 'function' && reader._isTransient()) return null; } catch (e) {}
	if (typeof doc.getElementById === 'function' && doc.getElementById('zbt-reader-toolbar-open')) return null;
	const btn = doc.createElement('button');
	btn.id = 'zbt-reader-toolbar-open';
	btn.type = 'button';
	btn.className = 'toolbar-button zbt-reader-open';
	btn.title = '打开译读笔记';
	btn.setAttribute('aria-label', '打开译读笔记');
	btn.tabIndex = -1;
	btn.innerHTML = READER_TOOLBAR_ICON;
	btn.addEventListener('click', (e) => {
		try { e.preventDefault(); e.stopPropagation(); } catch (e2) {}
		try { openReaderPopupMaximized(reader, doc); } catch (err) { _log('onReaderToolbar: ' + err); }
	});
	return btn;
}
function onReaderToolbar(event) {
	try {
		const { reader, doc, append } = event || {};
		if (!reader || !doc || typeof append !== 'function') return;
		const btn = createReaderToolbarButton(reader, doc);
		if (btn) append(btn);
	} catch (e) { _log('onReaderToolbar: ' + e); }
}
function ensureReaderToolbarButtons() {
	try {
		const readers = (Zotero && Zotero.Reader && Array.isArray(Zotero.Reader._readers)) ? Zotero.Reader._readers : [];
		for (const reader of readers) {
			if (!reader || reader._tpzCompareEmbedded) continue;
			try { installTabsCloseGuard(reader._window); } catch (e) {}
			let doc = null;
			try { if (reader._iframeWindow && reader._iframeWindow.document) doc = reader._iframeWindow.document; } catch (e) {}
			if (!doc || (doc.getElementById && doc.getElementById('zbt-reader-toolbar-open'))) continue;
			const end = doc.querySelector('.toolbar .end');
			if (!end) continue;
			const btn = createReaderToolbarButton(reader, doc);
			if (!btn) continue;
			const slot = end.querySelector('.custom-sections');
			const appearance = end.querySelector('#appearance');
			if (slot) slot.appendChild(btn);
			else if (appearance && appearance.parentNode) appearance.parentNode.insertBefore(btn, appearance);
			else end.appendChild(btn);
		}
	} catch (e) {}
}

/* ---------------- 收藏（CSV 3 列 + meta） ---------------- */
/* 默认收藏文件路径（用户指定） */
const DEFAULT_FAV_FILE = '/Users/zrb/Zotero/zotero-better-translate-favorites.csv';
function favFilePath() {
	try {
		const cfg = loadSettings();
		const d = (cfg.fav && cfg.fav.dir && String(cfg.fav.dir).trim()) || '';
		if (d) return PathUtils.join(d, 'zotero-better-translate-favorites.csv');
		return DEFAULT_FAV_FILE;
	} catch (e) { return null; }
}
/* 确保收藏文件所在目录存在（默认目录可能尚未创建） */
async function ensureFavDir() {
	try {
		const f = favFilePath();
		if (!f) return;
		const i = Math.max(f.lastIndexOf('/'), f.lastIndexOf('\\'));
		if (i <= 0) return;
		const d = f.slice(0, i);
		if (!(await IOUtils.exists(d))) await IOUtils.makeDirectory(d, { recursive: true });
	} catch (e) {}
}
function favMetaPath() {
	const f = favFilePath();
	return f ? f.replace(/\.csv$/i, '-meta.json') : null;
}
function csvField(v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""').replace(/[\r\n]+/g, ' ') + '"'; }
function splitCsv(l) {
	return l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(x => String(x || '').replace(/^"|"$/g, '').replace(/""/g, '"'));
}
async function readMeta() {
	const m = favMetaPath();
	if (!m || !(await IOUtils.exists(m))) return [];
	try { const o = JSON.parse(await IOUtils.readUTF8(m)); return Array.isArray(o) ? o : []; } catch (e) { return []; }
}
async function writeMeta(arr) {
	const m = favMetaPath();
	if (!m) return;
	try { await IOUtils.writeUTF8(m, JSON.stringify(arr)); } catch (e) {}
}
/* ---------------- 收藏 → Zotero 笔记（CSV 降级为导出/恢复） ---------------- */
let favsBackupPath = '';
/* 每个文件路径第一次写收藏前，留一份 .backup.csv；文件尚不存在或复制失败时下次再试 */
async function backupFavsOnce() {
	try {
		const f = favFilePath();
		if (!f || f === favsBackupPath) return;
		if (!(await IOUtils.exists(f))) return;
		await IOUtils.copy(f, f.replace(/\.csv$/i, '.backup.csv'), { noOverwrite: false });
		favsBackupPath = f;
	} catch (e) { logErr('backupFavs', e); }
}

const FAVS_PREF = 'extensions.zotero.bettertranslate.favNoteId';
function favsEncode(rows) {
	const slim = rows.map(r => ({ d: r.doc || '', s: r.source || '', t: r.time || '', r: r.trans || '', p: r.rating || 0 }));
	return encodeURIComponent(JSON.stringify(slim)).replace(/-/g, '%2D');
}
function favsDecode(enc) {
	try { return JSON.parse(decodeURIComponent(String(enc || ''))); } catch (e) { return null; }
}
function favsNoteBody(rows) {
	const items = rows.map(r => '<li>' + mdEsc(r.source || '')
		+ (r.trans ? ' — ' + mdEsc(r.trans) : '')
		+ (r.doc ? ' · ' + mdEsc(r.doc) : '')
		+ (r.rating ? ' · ' + favStars(r.rating) : '') + '</li>').join('');
	return '<!--zbt-favs-start--><h2>翻译收藏（' + rows.length + ' 条）</h2><ul>' + items + '</ul>'
		+ '<!--zbt-favs-data:' + favsEncode(rows) + '--><!--zbt-favs-end-->';
}
function favsNote() {
	try {
		const id = parseInt(Services.prefs.getCharPref(FAVS_PREF), 10) || 0;
		if (!id) return null;
		const n = Zotero.Items.get(id);
		return (n && typeof n.isNote === 'function' && n.isNote()) ? n : null;
	} catch (e) { return null; }
}
async function syncFavsNote() {
	try {
		const rows = await parseFavorites();
		const body = favsNoteBody(rows);
		const note = favsNote();
		if (note) {
			if (note.getNote() === body) return;
			note.setNote(body);
			await note.saveTx();
			return;
		}
		if (!rows.length) return;
		const n = new Zotero.Item('note');
		n.libraryID = Zotero.Libraries.userLibraryID;
		n.setNote(body);
		await n.saveTx();
		Services.prefs.setCharPref(FAVS_PREF, String(n.id));
		logEvent('favs-note', 'created id=' + n.id + ' rows=' + rows.length);
	} catch (e) { logErr('syncFavsNote', e); }
}
async function importFavsFromNote() {
	try {
		const note = favsNote();
		if (!note) return 0;
		const m = String(note.getNote() || '').match(/<!--zbt-favs-data:([\s\S]*?)-->/);
		if (!m) return 0;
		const data = favsDecode(m[1]);
		if (!Array.isArray(data) || !data.length) return 0;
		const cur = await parseFavorites();
		if (cur.length) return 0;
		const f = favFilePath();
		if (!f) return 0;
		try { await ensureFavDir(); } catch (e) {}
		const lines = [FAV_HEADER];
		for (const r of data) {
			lines.push([r.d || '', r.s || '', r.t || '', r.r || '', String(r.p || 0)].map(csvField).join(','));
		}
		await IOUtils.writeUTF8(f, lines.join('\n') + '\n');
		logEvent('favs-import', 'imported ' + data.length);
		return data.length;
	} catch (e) { logErr('importFavsFromNote', e); return 0; }
}
let favsSyncTimer = 0;
function scheduleFavsSync() {
	try { clearTimeout(favsSyncTimer); } catch (e) {}
	favsSyncTimer = setTimeout(() => { syncFavsNote().catch(e => logErr('favsSync', e)); }, 1200);
}

async function parseFavorites() {
	const f = favFilePath();
	if (!f || !(await IOUtils.exists(f))) return [];
	const text = await IOUtils.readUTF8(f);
	const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
	if (!lines.length) return [];
	const head = splitCsv(lines[0]).map(x => x.trim());
	const meta = await readMeta();
	const isNew = head[0] === '文献';
	const out = [];
	for (let n = 1; n < lines.length; n++) {
		const p = splitCsv(lines[n]);
		const mm = meta[n - 1] || {};
		let doc = '', source = '', time = '', trans = '', rating = 0;
		if (isNew) { doc = p[0] || ''; source = p[1] || ''; time = p[2] || ''; trans = p[3] || ''; rating = parseInt(p[4], 10) || 0; }
		else {
			const idx = (nm) => head.indexOf(nm);
			doc = idx('文献') >= 0 ? p[idx('文献')] : '';
			source = idx('原文') >= 0 ? p[idx('原文')] : (p.length > 2 ? p[2] : '');
			time = idx('时间') >= 0 ? p[idx('时间')] : (p[0] || '');
			trans = idx('译文') >= 0 ? p[idx('译文')] : '';
			rating = idx('评级') >= 0 ? (parseInt(p[idx('评级')], 10) || 0) : (parseInt(p[4], 10) || 0);
		}
		out.push({ li: n - 1, time, doc, source, trans, rating: Math.max(0, Math.min(5, rating)), itemId: parseInt(mm.itemId, 10) || 0, page: parseInt(mm.page, 10) || 0 });
	}
	return out;
}
async function ensureFavV2(f) {
	try {
		if (!(await IOUtils.exists(f))) { await IOUtils.writeUTF8(f, FAV_HEADER + '\n'); return; }
		const raw = await IOUtils.readUTF8(f);
		const lines = raw.split(/\r?\n/);
		const first = (lines[0] || '').trim();
		if (first === FAV_HEADER) return;
		const oldHead = splitCsv(first).map(x => x.trim());
		const names = ['文献', '原文', '时间', '译文', '评级'];
		const named = oldHead.includes('文献') || oldHead.includes('原文');
		const out = [FAV_HEADER];
		for (let i = 1; i < lines.length; i++) {
			const l = lines[i];
			if (!l.trim()) continue;
			const p = splitCsv(l);
			let cells;
			if (named) {
				cells = names.map((nm) => { const k = oldHead.indexOf(nm); return k >= 0 ? (p[k] || '') : ''; });
			} else {
				cells = names.map((_, k) => p[k] || '');
			}
			out.push(cells.map(csvField).join(','));
		}
		await IOUtils.writeUTF8(f, out.join('\n') + '\n');
	} catch (e) {}
}
async function appendFavorite(st, useLastOnly) {
	try { await backupFavsOnce(); } catch (e) {}
	try {
		// 优先实时读取当前选中文本（点击时选区仍有效）；否则回退到最近一次记录
		let src = '';
		if (!useLastOnly) { try { const live = selectionFromFrames(st.doc); if (live) src = cleanText(live); } catch (e) {} }
		if (!src) src = cleanText(st.lastText);
		if (!src) { setNote(st, '没有可收藏的原文，请先选中文字'); return; }
		let trans = '';
		try {
			const rt = String(st.resultText || '');
			if (rt && !st.err && !/^(正在|翻译失败)/.test(rt)) trans = cleanText(rt);
		} catch (e) {}
		const norm = (s) => String(s || '').replace(/\s+/g, '').trim();
		const exists = await parseFavorites();
		const dup = exists.find(e => norm(e.source) === norm(src));
		if (dup) {
			if (!dup.trans && trans) {
				await setFavoriteTrans(st, dup.li, trans);
				dup.trans = trans;
				setNote(st, '✓ 已补上该条的译文');
				if (st.tab === 'fav') renderFavPane(st);
				try { if (FAV.refresh) FAV.refresh(); } catch (e) {}
			} else setNote(st, '已存在相同的原文，未重复收藏');
			return;
		}
		const f = favFilePath();
		if (!f) { setNote(st, '无法定位目录'); return; }
		try { await ensureFavDir(); } catch (e) {}
		const time = new Date().toLocaleString();
		await ensureFavV2(f);
		const line = [csvField(st.itemTitle || ''), csvField(src), csvField(time), csvField(trans), ''].join(',') + '\n';
		const meta = await readMeta();
		meta.push({ itemId: st.itemId || 0, page: 0 });
		try {
			if (!(await IOUtils.exists(f))) await IOUtils.writeUTF8(f, FAV_HEADER + '\n' + line);
			else await IOUtils.writeUTF8(f, line, { mode: 'append' });
			await writeMeta(meta);
		} catch (e) {
			const old = await IOUtils.readUTF8(f);
			await IOUtils.writeUTF8(f, old + (old && !old.endsWith('\n') ? '\n' : '') + line);
			await writeMeta(meta);
		}
		scheduleFavsSync();
		setNote(st, '✓ 已收藏所选原文');
		if (st.tab === 'fav') renderFavPane(st);
		const doRefresh = () => { try { if (FAV.refresh) FAV.refresh(); } catch (e) {} };
		doRefresh();
		setTimeout(doRefresh, 300);
		setTimeout(doRefresh, 900);
	} catch (e) { setNote(st, '收藏失败：' + ((e && e.message) || e)); }
}
async function readFavRaw() {
	const f = favFilePath();
	if (!f || !(await IOUtils.exists(f))) return { header: FAV_HEADER, lines: [] };
	const text = await IOUtils.readUTF8(f);
	const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
	return { header: lines.length ? lines[0] : FAV_HEADER, lines: lines.slice(1) };
}
async function fixAllFavTrans(st, btn) {
	if (st._fixingTrans) return;
	st._fixingTrans = true;
	const rows = (st.favRows || []).filter(r => !r.trans);
	const total = rows.length;
	let done = 0;
	try {
		if (btn) { btn.disabled = true; }
		const cfg = loadSettings();
		for (const r of rows) {
			try {
				const out = await aiTranslate(r.source, false, cfg);
				r.trans = out;
				await setFavoriteTrans(st, r.li, out);
				done++;
				if (btn) btn.textContent = '正在补译 ' + done + '/' + total;
			} catch (e) {
				if (btn) btn.textContent = '补译中断（' + done + '/' + total + '）';
				flash(st, '补译失败：' + ((e && e.message) || e));
				break;
			}
		}
		if (done === total) flash(st, '已补全 ' + done + ' 条译文');
		renderFavList(st);
	} finally {
		st._fixingTrans = false;
		if (btn) btn.disabled = false;
	}
}

async function setFavoriteTrans(st, li, text) {
	try { await backupFavsOnce(); } catch (e) {}
	const f = favFilePath();
	if (!f) return;
	try { await ensureFavV2(f); } catch (e) {}
	try {
		const { header, lines } = await readFavRaw();
		if (li < 0 || li >= lines.length) return;
		const p = splitCsv(lines[li]);
		while (p.length < 5) p.push('');
		p[3] = String(text || '');
		lines[li] = p.map(csvField).join(',');
		await IOUtils.writeUTF8(f, header + '\n' + (lines.length ? lines.join('\n') + '\n' : ''));
		scheduleFavsSync();
	} catch (e) { flash(st, '写入译文失败：' + ((e && e.message) || e)); }
}

async function setFavoriteRating(st, li, value) {
	try { await backupFavsOnce(); } catch (e) {}
	const f = favFilePath();
	if (!f) return;
	try { await ensureFavV2(f); } catch (e) {}
	try {
		const { header, lines } = await readFavRaw();
		if (li < 0 || li >= lines.length) return;
		const p = splitCsv(lines[li]);
		while (p.length < 5) p.push('');
		p[4] = value ? String(value) : '';
		lines[li] = p.map(csvField).join(',');
		await IOUtils.writeUTF8(f, header + '\n' + (lines.length ? lines.join('\n') + '\n' : ''));
		scheduleFavsSync();
	} catch (e) { flash(st, '写入评级失败：' + ((e && e.message) || e)); }
}

function refreshVisibleFavPopups() {
	for (const doc of docList) {
		try {
			const st = docStates.get(doc);
			if (!st || !st.ovVisible || st.tab !== 'fav') continue;
			try { if (st.favExitDel) st.favExitDel(); } catch (e) {}
			renderFavPane(st).catch(() => {});
		} catch (e) {}
	}
}
async function deleteFavoriteIndices(idxs) {
	try { await backupFavsOnce(); } catch (e) {}
	const f = favFilePath();
	if (!f) return;
	const { header, lines } = await readFavRaw();
	const keep = lines.filter((l, i) => !idxs.includes(i));
	await IOUtils.writeUTF8(f, header + '\n' + (keep.length ? keep.join('\n') + '\n' : ''));
	scheduleFavsSync();
	try {
		const meta = await readMeta();
		await writeMeta(meta.filter((m, i) => !idxs.includes(i)));
	} catch (e) {}
}
function revealFavFile() {
	const f = favFilePath();
	try {
		if (!f) return '无法定位文件';
		if (Zotero.File && typeof Zotero.File.reveal === 'function') Zotero.File.reveal(f);
		else if (Zotero.Utilities && Zotero.Utilities.Internal && typeof Zotero.Utilities.Internal.reveal === 'function') Zotero.Utilities.Internal.reveal(f);
		return f;
	} catch (e) { return '打开失败：' + e.message; }
}

/* ---------------- 右侧信息栏区块 ---------------- */
function hostDocs(doc) {
	const out = [doc];
	try { const t = doc.defaultView && doc.defaultView.top; if (t && t.document && t.document !== doc) out.push(t.document); } catch (e) {}
	return out;
}
function topDocOf(doc) {
	try { const t = doc.defaultView && doc.defaultView.top; if (t && t.document) return t.document; } catch (e) {}
	return doc;
}

/* 查找右侧“收藏列表”入口（原生侧边按钮优先，标题文本兜底） */
function findFavEntry(topDoc) {
	try {
		if (!topDoc) { dbgFav('entry', 'NONE(topDoc empty)'); return null; }
		// 1) 原生侧边按钮：paneID 带 CSS 转义，遍历后用 getAttribute 精确比较
		for (const btn of topDoc.querySelectorAll('item-pane-sidenav .btn[data-pane], .btn[data-pane]')) {
			if (isPluginUI(btn)) continue;
			if (btn.getAttribute('data-pane') !== favDomId()) continue;
			try { if (btn.getBoundingClientRect().width > 0) { dbgFav('entry', describeEntry(btn)); return btn; } } catch (e) {}
		}
		// 2) 仅在右侧窗格真实控件里按文本匹配（排除 .tpz-* 本插件 UI）
		for (const el of topDoc.querySelectorAll('item-pane-sidenav .btn, collapsible-section .head, [role="tab"], .btn, button')) {
			if (isPluginUI(el)) continue;
			if (!el.closest('item-pane-sidenav, collapsible-section, #zotero-context-pane-inner, #zotero-item-pane, #zotero-context-pane')) continue;
			const t = (((el.textContent || '') + ' ' + (el.title || '') + ' ' + ((el.getAttribute && el.getAttribute('aria-label')) || '')).trim());
			if (t.indexOf('译读笔记') >= 0 || t.indexOf('TransRead Notebook') >= 0 || t.indexOf('翻译单词本') >= 0 || t.indexOf('收藏列表') >= 0 || t.indexOf('收藏原文') >= 0 || t.indexOf('金句收藏') >= 0) {
				dbgFav('entry', describeEntry(el));
				return el;
			}
		}
		dbgFav('entry', 'NONE');
	} catch (e) { dbgFav('entry', 'ERR ' + (e && e.message)); }
	return null;
}

/* 幂等展开右侧内容窗格：只把 collapsed 改为展开，绝不误关；优先原生 API */
function ensurePanesOpen(doc) {
	const acted = [];
	try {
		const topDoc = topDocOf(doc);
		for (const d of [topDoc, doc]) {
			for (const id of ['zotero-item-pane', 'zotero-context-pane', 'zotero-context-pane-inner']) {
				try {
					const el = d.getElementById(id);
					if (el && (el.hasAttribute('collapsed') || el.collapsed === true)) {
						try { el.collapsed = false; } catch (e) {}
						try { el.removeAttribute('collapsed'); } catch (e) {}
						acted.push('attr:' + id);
					}
				} catch (e) {}
			}
		}
		const w = topDoc && topDoc.defaultView;
		try { if (w && w.ZoteroPane && w.ZoteroPane.itemPane && w.ZoteroPane.itemPane.collapsed) { w.ZoteroPane.itemPane.collapsed = false; acted.push('api:itemPane'); } } catch (e) {}
		try { if (w && w.ZoteroContextPane && w.ZoteroContextPane.collapsed) { w.ZoteroContextPane.collapsed = false; acted.push('api:ctxPane'); } } catch (e) {}
		// 上下文窗格切到“条目”视图：信息/摘要/收藏列表等分区只在该视图显示
		try { if (w && w.ZoteroContextPane && w.ZoteroContextPane.mode && w.ZoteroContextPane.mode !== 'item') { w.ZoteroContextPane.mode = 'item'; acted.push('mode:item'); } } catch (e) {}
		// 仍未找到任何入口时，才点一次原生切换按钮（折叠时才可能走到这里）
		if (!findFavEntry(topDoc)) {
			for (const d of [topDoc, doc]) {
				try {
					const b = d.querySelector('[data-action="toggle-pane"], #zotero-tb-toggle-item-pane-stacked, [data-l10n-id="toggle-item-pane"], #toggle-item-pane');
					if (b) { try { if (b.getBoundingClientRect().width > 0) { b.click(); acted.push('click:toggle'); } } catch (e) {} }
				} catch (e) {}
			}
		}
	} catch (e) { acted.push('ERR:' + (e && e.message)); }
	dbgFav('open', (acted.length ? acted.join(',') : 'noop') + ' @' + Date.now());
}

/* 模拟点击右侧「收藏列表」：滚动到分区并展开，内容由守望器兜底补入 */
/* 官方注册分区（Zotero 自定义 item-pane-custom-section） */
function favOfficialSec(doc) {
	try {
		if (!doc) return null;
		// paneID 带 CSS 转义（\@、\.），必须用 getAttribute 精确比较
		for (const el of doc.querySelectorAll('item-pane-custom-section[data-pane]')) {
			if (el.getAttribute('data-pane') === favDomId()) return el;
		}
	} catch (e) {}
	return null;
}
/* 收集候选文档：当前 doc、其顶层、所有主窗口文档及逐层 iframe */
function collectDocs(doc) {
	const out = [];
	const seen = new Set();
	const push = (d) => { try { if (d && d.nodeType === 9 && !seen.has(d)) { seen.add(d); out.push(d); } } catch (e) {} };
	push(doc);
	try { const t = doc.defaultView && doc.defaultView.top; push(t && t.document); } catch (e) {}
	const stack = [];
	try {
		for (const w of getMainWindows()) stack.push(w);
		const t = doc.defaultView && doc.defaultView.top;
		if (t) stack.push(t);
	} catch (e) {}
	let guard = 0;
	while (stack.length && guard++ < 80) {
		const w = stack.pop();
		try { push(w.document); } catch (e) {}
		try { for (let i = 0; i < w.frames.length; i++) stack.push(w.frames[i]); } catch (e) {}
	}
	return out;
}
/* 任意文档中的官方「收藏列表」分区 */
function favCsAnywhere(doc) {
	for (const d of collectDocs(doc)) {
		try {
			const o = favOfficialSec(d);
			if (!o) continue;
			const cs = o.querySelector('collapsible-section');
			if (cs) return { doc: d, cs };
		} catch (e) {}
	}
	return null;
}
/* 跨文档找入口（侧边按钮优先，分区标题兜底） */
function findFavEntryAnywhere(doc) {
	for (const d of collectDocs(doc)) {
		try {
			const e = findFavEntry(d);
			if (e) return { doc: d, el: e };
		} catch (e) {}
	}
	return null;
}
/* 分区正文为空则填入收藏列表 UI；返回是否已有内容 */
function fillSectionIfEmpty(topDoc, cs) {
	try {
		if (!cs) return false;
		const body = cs.querySelector('[data-type="body"]');
		if (!body) return false;
		if (body.querySelector('.tpz-sec')) return true;
		ensureFavCSS(topDoc);
		renderFavSection(body, null);
		return true;
	} catch (e) { _log('fillSectionIfEmpty: ' + e); return false; }
}
/* 清理旧版本实验留下的自建分区（官方分区已存在，不再自建，避免重复/拉伸布局） */
function removeManualAnywhere(doc) {
	for (const d of collectDocs(doc)) {
		try {
			const m = d.querySelector('collapsible-section.zbt-native');
			if (m && m.parentNode) { m.remove(); dbgFav('watch', 'cleanup-manual@' + Date.now()); }
		} catch (e) {}
	}
}

/* 设置分区展开/折叠：写属性 + 原生 property setter + 同步偏好，防止 Zotero 重渲染按旧状态回弹 */
function setSectionOpen(cs, open) {
	try {
		if (!cs) return false;
		try {
			const key = 'panes.' + (cs.getAttribute('data-pane') || '') + '.open';
			Zotero.Prefs.set(key, !!open);
		} catch (e) {}
		try { if (open) cs.setAttribute('open', ''); else cs.removeAttribute('open'); } catch (e) {}
		try { cs.open = !!open; } catch (e) {}
		return true;
	} catch (e) { return false; }
}

function clickFavRailAndExpand(doc) {
	try {
		const hit = findFavEntryAnywhere(doc);
		let entry = hit && hit.el;
		dbgFav('rail', Date.now() + ' entry=' + describeEntry(entry) + ' in=' + (hit ? (hit.doc === doc ? 'same' : (hit.doc === topDocOf(doc) ? 'top' : 'other')) : 'none'));
		if (entry && isPluginUI(entry)) { entry = null; dbgFav('rail', 'SKIP-plugin-UI'); }
		const o = favCsAnywhere(doc);
		const cs = o && o.cs;
		dbgFav('sec', cs ? ('open=' + cs.hasAttribute('open')) : 'NO-SECTION');
		if (cs) {
			// 先展开并持久化，避免 Zotero 重渲染时按旧偏好回弹
			if (!cs.hasAttribute('open')) setSectionOpen(cs, true);
		}
		// 仅真正“侧边按钮”（data-pane）才 .click()（点击=滚动到分区）；分区标题只展开、绝不点击折叠
		if (entry && entry.getAttribute && entry.getAttribute('data-pane') === favDomId()) {
			try { entry.click(); } catch (e) {}
		}
		if (cs) {
			// 滚动/重渲染可能重置状态：再按目标状态补一次
			if (!cs.hasAttribute('open')) setSectionOpen(cs, true);
			if (entry && entry.closest && entry.closest('collapsible-section')) {
				try { cs.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {}
			}
			fillSectionIfEmpty(o.doc, cs);
		}
	} catch (e) { dbgFav('railErr', (e && e.message) || e); }
}

async function toggleFavPane(st, forceOpen) {
	try {
		const doc = st.doc;
		if (!doc || !doc.defaultView) return;
		dbgFav('toggle', Date.now());
		// 令牌：作废上一次点击遗留的定时重试，避免“刚折叠又被自动展开/反之”
		const token = (st._favToken = (st._favToken || 0) + 1);
		for (const d of hostDocs(doc)) {
			for (const id of ['tpz-fav-dock', 'tpz-pane-fav', 'tpz-pfx']) {
				try { const x = d.getElementById(id); if (x) x.remove(); } catch (e) {}
			}
		}
		const o = favCsAnywhere(doc);
		const cs = o && o.cs;
		const visible = (() => { try { return !!cs && cs.getBoundingClientRect().width > 0; } catch (e) { return false; } })();
		dbgFav('state', 'sec=' + (cs ? 'yes' : 'no') + ' open=' + (cs ? cs.hasAttribute('open') : '-') + ' visible=' + visible);
		// 分区已展开且可见 -> 本次点击折叠（与点击标题同效果）；强制打开模式不折叠
		if (!forceOpen && visible && cs && cs.hasAttribute('open')) {
			setSectionOpen(cs, false);
			dbgFav('result', 'fold');
			doc.defaultView.setTimeout(() => { try { setNote(st, '已折叠「译读笔记」'); } catch (e) {} }, 60);
			return;
		}
		// 展开：先幂等打开窗格，再“模拟点击右侧收藏列表”，找不到则持续重试
		ensurePanesOpen(doc);
		const run = () => { try { if (token === st._favToken) clickFavRailAndExpand(doc); } catch (e) {} };
		run();
		doc.defaultView.setTimeout(run, 300);
		doc.defaultView.setTimeout(run, 800);
		doc.defaultView.setTimeout(() => {
			try {
				let tried = 0;
				const poll = () => {
					try {
						if (token !== st._favToken) return;
						if (findFavEntryAnywhere(doc)) {
							clickFavRailAndExpand(doc);
							dbgFav('result', 'opened');
							try { setNote(st, '已打开右侧「译读笔记」'); } catch (e) {}
							return;
						}
						tried++;
						if (tried < 12) doc.defaultView.setTimeout(poll, 1000);
						else {
							dbgFav('result', 'not-found');
							try { setNote(st, '仍未找到右侧「译读笔记」，请把 prefs.js 中 bettertranslate.fav. 行发我'); } catch (e) {}
						}
					} catch (e) {}
				};
				poll();
			} catch (e) {}
		}, 1200);
	} catch (e) { dbgFav('err', (e && e.message) || e); }
}
function registerFavSection(win, Z) {
	try {
		// 注入 FTL（标题 .label 与侧边栏 .tooltiptext 均为仅属性消息，与 Zotero 内置写法一致）
		try { if (Z.ftl && typeof Z.ftl.addResourceIds === 'function') Z.ftl.addResourceIds(['zotero-better-translate.ftl']); } catch (e) {}
		try { if (win.MozXULElement && typeof win.MozXULElement.insertFTLIfNeeded === 'function') win.MozXULElement.insertFTLIfNeeded('zotero-better-translate.ftl'); } catch (e) {}
		if (!Z.ItemPaneManager || typeof Z.ItemPaneManager.registerSection !== 'function') { dbgFav('api', 'ItemPaneManager-missing'); return; }
		// Zotero 11 的 ItemPaneManager 是全局注册；同一插件只需注册一次，随后在每个窗口启动守望。
		if (!favSectionRegistered) {
			dbgFav('api', 'ok');
			const box = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="geometricPrecision"><path d="M8 2.5 13.5 5.5 8 8.5 2.5 5.5z" fill="none" stroke="#7E9FBF" stroke-width="0.75" stroke-linejoin="round" stroke-linecap="round"/><path d="M2.5 5.5V11L8 14l5.5-3V5.5" fill="none" stroke="#7E9FBF" stroke-width="0.75" stroke-linejoin="round" stroke-linecap="round"/><path d="M2.5 5.5 8 8.5l5.5-3M8 8.5V14" fill="none" stroke="#7E9FBF" stroke-width="0.75" stroke-linejoin="round" stroke-linecap="round"/></svg>';
			const icon = 'data:image/svg+xml;base64,' + btoa(box);
			const paneID = Z.ItemPaneManager.registerSection({
				paneID: FAV_PANE_ID,
				pluginID: PLUGIN_ID,
				header: { l10nID: FAV_HEADER_L10N, icon },
				sidenav: { l10nID: FAV_SIDENAV_L10N, icon },
				onRender: ({ body, item }) => {
					try { ensureFavCSS(body.ownerDocument); renderFavSection(body, item || null); }
					catch (e) { _log('收藏区块 onRender: ' + e); }
				}
			});
			if (paneID === false) { dbgFav('registered', 'FALSE @' + Date.now()); _log('registerSection 未注册成功（返回 false）'); return; }
			favSectionRegistered = true;
			FAV_DOM_PANE_ID = String(paneID || FAV_PANE_ID);
			dbgFav('registered', FAV_DOM_PANE_ID + ' @' + Date.now());
			_log('ItemPaneManager 收藏区块已注册：' + paneID);
		}
		win.__zbtFavSection = true;
		startFavPaneWatcher(win.document);
		startFavRailCleaner(win.document);
	} catch (e) { _log('registerFavSection 失败: ' + e); }
}

function startFavRailCleaner(topDoc) {
	try {
		if (!topDoc || topDoc.__zbtRailClean) return;
		topDoc.__zbtRailClean = true;
		const apply = () => {
			try {
				for (const btn of topDoc.querySelectorAll('.btn[data-pane]')) {
					if (btn.getAttribute('data-pane') !== favDomId()) continue;
					if (btn.getAttribute('custom') !== 'true') continue;
					if (btn.textContent && btn.textContent.trim()) btn.textContent = '';
					if (!btn.title) btn.title = '译读笔记';
				}
			} catch (e) {}
		};
		apply();
		const iv = topDoc.defaultView.setInterval(apply, 1500);
		topDoc.defaultView.addEventListener('unload', () => { try { topDoc.defaultView.clearInterval(iv); } catch (e) {} }, { once: true });
	} catch (e) {}
}

function startFavPaneWatcher(topDoc) {
	try {
		if (!topDoc || topDoc.__zbtFavWatcher) return;
		topDoc.__zbtFavWatcher = true;
		let foundLogged = false;
		const iv = topDoc.defaultView.setInterval(() => {
			try {
				// 不再自动自建分区：清理旧实验残留，并跨文档给官方分区补内容
				removeManualAnywhere(topDoc);
				const hit = favCsAnywhere(topDoc);
				if (!hit) return;
				if (!foundLogged) { foundLogged = true; dbgFav('watch', 'official@' + Date.now()); }
				fillSectionIfEmpty(hit.doc, hit.cs);
			} catch (e) {}
		}, 900);
		topDoc.defaultView.addEventListener('unload', () => { try { topDoc.defaultView.clearInterval(iv); } catch (e) {} }, { once: true });
	} catch (e) {}
}
function readerDocsForItem(itemId) {
	const a = adapter();
	if (a) { try { return a.docsForItem(itemId); } catch (e) {} }
	const out = [];
	try {
		if (Zotero.Reader && Zotero.Reader._readers) {
			for (const r of Zotero.Reader._readers) {
				if (r.itemID === itemId && r._iframeWindow && r._iframeWindow.document) out.push(r._iframeWindow.document);
			}
		}
	} catch (e) {}
	return out;
}
function locateSourceInDoc(doc, source) {
	try {
		const needle = String(source || '').slice(0, 40).trim();
		if (!needle) return false;
		const walker = doc.createTreeWalker(doc.body || doc.documentElement, 128);
		let node;
		while ((node = walker.nextNode())) {
			const d = node.data || '';
			const idx = d.indexOf(needle);
			if (idx >= 0) {
				const range = doc.createRange();
				range.setStart(node, idx);
				range.setEnd(node, idx + needle.length);
				const sel = doc.defaultView.getSelection();
				sel.removeAllRanges();
				sel.addRange(range);
				if (node.parentElement) node.parentElement.scrollIntoView({ block: 'center' });
				return true;
			}
		}
	} catch (e) {}
	return false;
}
async function revealItemInLibrary(itemId) {
	try {
		let ZP = null;
		try { ZP = Zotero.getActiveZoteroPane(); } catch (e) {}
		if (!ZP) { try { const win = Zotero.getMainWindow(); ZP = win && win.ZoteroPane; } catch (e) {} }
		const item = Zotero.Items.get(itemId);
		if (!ZP || !item) return '未找到该条目';
		ZP.selectItem(itemId);
		try {
			const cols = await item.getCollections();
			if (cols && cols.length && typeof ZP.selectCollection === 'function') {
				ZP.selectCollection(cols[0].id);
				ZP.selectItem(itemId);
			}
		} catch (e) {}
		return '已在文献库定位到该条目';
	} catch (e) { return '定位失败：' + e.message; }
}
function ensureFavCSS(doc) {
	try {
		if (!doc || doc.getElementById('tpz-fav-style')) return;
		const s = doc.createElement('style');
		s.id = 'tpz-fav-style';
		s.textContent = POPUP_CSS;
		(doc.head || doc.documentElement).appendChild(s);
	} catch (e) {}
}
function renderFavSection(body, item) {
	try {
		const doc = body.ownerDocument;
		const X = 'http://www.w3.org/1999/xhtml';
		ensureFavCSS(doc);
		const el = (tag, cls) => { const n = doc.createElementNS(X, tag); if (cls) n.setAttribute('class', cls); return n; };
		const root = el('div', 'tpz-sec');
		const frame = el('div', 'tpz-sec-frame');
		try {
			let e = body, bg = '';
			const win = doc.defaultView;
			while (e) {
				const c = win.getComputedStyle(e).backgroundColor;
				if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; }
				e = e.parentElement;
			}
			if (bg) root.style.setProperty('--tpz-sec-bg', bg);
		} catch (e) {}
		const tools = el('div', 'tpz-sec-tools');
		const toolNames = { search: '搜索', sort: '排序', del: '删除', local: '本地' };
		const mk = (txt, id) => { const b = el('button', 'tpz-sec-tool'); b.setAttribute('data-t', id); b.textContent = txt; b.title = toolNames[id] || txt; return b; };
		const bSearch = mk('🔍 搜索', 'search');
		const bSort = mk('⇅ 排序', 'sort');
		const bDel = mk('🗑 删除', 'del');
		const bLocal = mk('★ 本地', 'local');
		tools.appendChild(bSearch); tools.appendChild(bSort); tools.appendChild(bDel); tools.appendChild(bLocal);
		const sortMenu = el('div', 'tpz-sortmenu'); sortMenu.style.display = 'none';
		const searchRow = el('div', 'tpz-sec-searchrow'); searchRow.style.display = 'none';
		const filter = el('input', 'tpz-sec-input'); filter.setAttribute('type', 'text'); filter.setAttribute('placeholder', '检索原文/文献');
		searchRow.appendChild(filter);
		const list = el('div', 'tpz-sec-list'); list.textContent = '加载中…';
		const note = el('div', 'tpz-sec-note'); note.hidden = true;
		// ===== 收藏列表顶部：翻译 / 收藏 / 阅读三页签（可在设置中配置显示） =====
		const initialSidePages = currentSidePages();
		let activeTab = initialSidePages.indexOf(sideTab) >= 0 ? sideTab : (initialSidePages.indexOf('trans') >= 0 ? 'trans' : initialSidePages[0]);
		const tabs = el('div', 'tpz-sec-tabs'); tabs.setAttribute('role', 'tablist');
		const tabBtns = {};
		for (const [k, label] of [['trans', '翻译'], ['read', '提炼'], ['fav', '收藏']]) {
			const b = el('button', 'tpz-sec-tab' + (k === activeTab ? ' is-on' : ''));
			b.type = 'button'; b.textContent = label; b.title = label; b.setAttribute('role', 'tab');
			b.setAttribute('aria-selected', k === activeTab ? 'true' : 'false');
			tabBtns[k] = b; tabs.appendChild(b);
		}
		const favPane = el('div', 'tpz-sec-pane tpz-sec-pane-fav');
		const transPane = el('div', 'tpz-sec-pane tpz-sec-pane-trans'); transPane.hidden = activeTab !== 'trans';
		const readPane = el('div', 'tpz-sec-pane tpz-sec-pane-read'); readPane.hidden = activeTab !== 'read';
		const panes = { trans: transPane, fav: favPane, read: readPane };
		const transEmpty = el('div', 'tpz-sec-empty');
		transEmpty.textContent = '在阅读区选中文字开始翻译后，这里会同步显示。';
		const transView = el('div', 'tpz-ov tpz-sideview tpz-transview');
		const tPhon = el('div', 'tpz-phon');
		const tPair = el('div', 'tpz-pair');
		const tOut = el('div', 'tpz-out'); tOut.setAttribute('contenteditable', 'false');
		tPair.appendChild(tPhon); tPair.appendChild(tOut);
		const tActions = el('div', 'tpz-actions');
		const tCopy = el('button', 'tpz-action'); tCopy.type = 'button'; setActionBtn(tCopy, 'copy', '复制译文');
		const tFav = el('button', 'tpz-action'); tFav.type = 'button'; setActionBtn(tFav, 'bookmark', '收藏原文');
		const tOpen = el('button', 'tpz-action'); tOpen.type = 'button'; setActionBtn(tOpen, 'dir', '打开收藏');
		tActions.appendChild(tCopy); tActions.appendChild(tFav); tActions.appendChild(tOpen);
		transView.appendChild(tPair); transView.appendChild(tActions);
		transView.hidden = true; transEmpty.hidden = true;
		transPane.appendChild(transEmpty); transPane.appendChild(transView);
		const readEmpty = el('div', 'tpz-sec-empty');
		readEmpty.textContent = '打开 PDF 文献后自动定位摘要、方法与结果并提取；也可选中文本只分析选区。';
		const readView = el('div', 'tpz-ov tpz-sideview');
		const rCard = el('div', 'tpz-card');
		const rBar = el('div', 'tpz-readbar');
		const mkReadBtn = (label, title) => {
			const b = el('button', 'tpz-tagbtn'); b.type = 'button'; b.title = title || label; b.textContent = label;
			return b;
		};
		const rFull = mkReadBtn('全文提取', '全文提取：当前没有打开的文献'); rFull.classList.add('tpz-fullbtn'); rFull.disabled = true;
		const rTag = mkReadBtn('变量转标签');
		const rNote = mkReadBtn('复制到笔记');
		rBar.appendChild(rFull); rBar.appendChild(rTag); rBar.appendChild(rNote);
		readView.appendChild(rCard); readView.appendChild(rBar);
		readView.hidden = true; readEmpty.hidden = true;
		readPane.appendChild(readEmpty); readPane.appendChild(readView);
		const sideToast = el('div', 'tpz-sec-toast');
		// 底部筛选：单词 / 其他 / 全部（其他 = 短语/句子/段落等非单词）
		const fbar = el('div', 'tpz-filters');
		let kind = 'all';
		const kindOfSrc = (s) => {
			let t = String(s || '').trim();
			if (!t) return 'phrase';
			t = t.replace(/^[\s“”‘’"'【《]+|[\s””‘’"'】》]+$/g, '');
			const norm = t.replace(/\r\n/g, '\n');
			const lines = norm.split('\n').map(l => l.trim()).filter(Boolean);
			const terms = (t.match(/[.!?。！？]/g) || []).length;
			const hasSpace = /\s/.test(t);
			// --- 单词：只要是“单个词”（不含空格），无论是否带标点，都判为单词 ---
			if (!hasSpace) return 'word';
			// --- 段落：≥2 个句末标点（多句选择块）；或多行（≥2 非空行）且非“短句+单换行” ---
			if (terms >= 2) return 'paragraph';
			if (lines.length >= 2) {
				// 排除：两个短句拆行但各自独立仍算段落？若 ≥2 行含 ≥2 个句末标点已在上一条；此处只有 1 个句末标点的多行
				if (lines.length >= 3 || norm.length > 50) return 'paragraph';
				// “短句 + 换行”归句子：用去掉换行后的文本继续判定
				t = lines.join(' ');
			}
			// --- 以逗号/分号/冒号结尾 => 未完结短语 ---
			if (/[,;:，；：]$/.test(t)) return 'phrase';
			// --- 句子：以句末标点结尾，且具备“主谓结构”线索 ---
			if (/[.!?。！？][”"’')\]]*\s*$/u.test(t)) {
				const low = ' ' + t.toLowerCase() + ' ';
				const hasVerb = /\b(am|is|are|was|were|be|been|being|do|does|did|have|has|had|will|would|shall|should|can|could|may|might|must|ought|'re|'ve|'ll|'d|'s)\b/.test(low)
					|| /\b\w+(?:ed|ing)\b/.test(low)
					|| /[。！？]/.test(t);
				const startsPrepConj = /^(to|in|on|at|of|for|with|by|from|about|as|that|which|who|if|when|while|because|although|but|and|or)\b/i.test(t);
				const words = t.split(/\s+/).length;
				if (hasVerb || (!startsPrepConj && words >= 3)) return 'sentence';
				return 'phrase';
			}
			// --- 其余：多词、无句末标点 => 短语 ---
			return 'phrase';
		};
		const mkF = (label, k) => {
			const b = el('button', 'tpz-fbtn');
			b.textContent = label;
			b.title = label;
			b.setAttribute('data-k', k);
			if (k === 'all') b.classList.add('on');
			b.addEventListener('click', () => {
				if (kind === k) return;
				kind = k;
				for (const x of fbar.querySelectorAll('.tpz-fbtn')) x.classList.toggle('on', x.getAttribute('data-k') === k);
				render();
			});
			return b;
		};
		// 分类筛选：单词 / 其他 / 全部
		fbar.appendChild(mkF('单词', 'word'));
		fbar.appendChild(mkF('其他', 'other'));
		fbar.appendChild(mkF('全部', 'all'));
		favPane.appendChild(tools); favPane.appendChild(sortMenu); favPane.appendChild(searchRow); favPane.appendChild(list); favPane.appendChild(note); favPane.appendChild(fbar);
		frame.appendChild(tabs); frame.appendChild(favPane); frame.appendChild(transPane); frame.appendChild(readPane);
		root.appendChild(frame); root.appendChild(sideToast);
		try { body.replaceChildren(root); } catch (e) { _log('renderFavSection replaceChildren: ' + e); }
		try {
			if (root.parentElement) root.parentElement.classList.add('tpz-sec-body');
			const coll = root.closest('collapsible-section'); if (coll) coll.classList.add('tpz-sec-coll');
			const slot = root.closest('item-pane-custom-section'); if (slot) slot.classList.add('tpz-sec-slot');
		} catch (e) {}

		const currentId = item && typeof item.id === 'number' ? item.id : 0;
		let allRows = [];
		let entries = [];
		let delMode = false;
		let sortMode = 'new';
		let active = null;
		let curOpen = null;
		const setNote = (m) => { note.textContent = m; note.hidden = !m; };

		const render = () => {
			const kw = (filter.value || '').trim().toLowerCase();
			let rows = allRows;
			if (kw) rows = rows.filter(r => (r.doc + ' ' + r.source + ' ' + r.time).toLowerCase().includes(kw));
			if (kind === 'word') rows = rows.filter(r => kindOfSrc(r.source) === 'word');
			else if (kind === 'other') rows = rows.filter(r => kindOfSrc(r.source) !== 'word');
			rows = rows.slice().sort((a, b) => {
				if (sortMode === 'doc') return (a.doc || '').localeCompare(b.doc || '') || (b.time || '').localeCompare(a.time || '');
				return sortMode === 'new' ? String(b.time).localeCompare(String(a.time)) : String(a.time).localeCompare(String(b.time));
			});
			entries = rows;
			list.replaceChildren();
			if (!rows.length) { list.textContent = (kw || kind !== 'all') ? '无匹配' : '暂无收藏'; return; }
			rows.forEach((r, i) => {
				const it = el('div', 'tpz-sec-item');
				if (delMode) { const cb = el('input', null); cb.setAttribute('type', 'checkbox'); cb.setAttribute('data-idx', String(i)); it.appendChild(cb); }
				const s1 = el('div', 'tpz-sec-src'); s1.textContent = r.source || '';
				const d1 = el('div', 'tpz-sec-doc'); d1.textContent = '来源：' + (r.doc || '');
				const t1 = el('div', 'tpz-sec-time'); t1.textContent = r.time || '';
				const acts = el('div', 'tpz-sec-acts');
				const bC = el('button', 'tpz-actbtn'); bC.textContent = '复制'; bC.setAttribute('data-idx', String(i)); bC.setAttribute('data-a', 'copy');
				const bL = el('button', 'tpz-actbtn'); bL.textContent = '定位'; bL.setAttribute('data-idx', String(i)); bL.setAttribute('data-a', 'loc');
				const bD = el('button', 'tpz-actbtn'); bD.textContent = '删除'; bD.setAttribute('data-idx', String(i)); bD.setAttribute('data-a', 'del');
				bC.title = '复制原文'; bL.title = '定位原文'; bD.title = '删除收藏';
				acts.appendChild(bC); acts.appendChild(bL); acts.appendChild(bD);
				s1.addEventListener('click', (e) => { e.stopPropagation(); if (curOpen && curOpen !== s1) curOpen.classList.remove('tpz-exp'); const on = s1.classList.toggle('tpz-exp'); curOpen = on ? s1 : null; });
				it.appendChild(s1); it.appendChild(d1); it.appendChild(t1); it.appendChild(acts);
				list.appendChild(it);
			});
		};
		const reload = async () => {
			try {
				allRows = await parseFavorites();
				setNote('');
			} catch (e) { allRows = []; setNote('读取收藏失败：' + ((e && e.message) || e)); }
			render();
		};
		const doDelete = async (idxs) => {
			await deleteFavoriteIndices(idxs);
			await reload();
			refreshVisibleFavPopups();
			setNote('已删除 ' + idxs.length + ' 条');
		};
		const clear = () => { active = null; searchRow.style.display = 'none'; sortMenu.style.display = 'none'; if (delMode) { delMode = false; render(); } };
		bSearch.addEventListener('click', () => {
			if (active === 'search') { clear(); return; }
			clear(); active = 'search'; searchRow.style.display = '';
			setTimeout(() => { try { filter.focus(); } catch (e) {} }, 20);
		});
		filter.addEventListener('input', render);
		bSort.addEventListener('click', () => {
			if (active === 'sort') { clear(); return; }
			clear(); active = 'sort'; sortMenu.style.display = '';
		});
		bDel.addEventListener('click', async () => {
			if (active === 'del' && delMode) {
				const idxs = [...list.querySelectorAll('input[type=checkbox]:checked')].map(c => {
					const row = entries[parseInt(c.getAttribute('data-idx'), 10)];
					return row ? row.li : -1;
				}).filter(i => i >= 0);
				delMode = false; clear();
				if (idxs.length) { await doDelete(idxs); return; }
				render();
				return;
			}
			clear(); active = 'del'; delMode = true; render();
			setNote('勾选后再点一次「删除」，或逐条删除');
		});
		bLocal.addEventListener('click', () => {
			clear();
			const r = revealFavFile();
			setNote(r && r === favFilePath() ? '已定位本地收藏' : r);
		});
		list.addEventListener('click', async (e) => {
			const btn = e.target.closest('button[data-a]');
			if (!btn) return;
			const row = entries[parseInt(btn.getAttribute('data-idx'), 10)];
			if (!row) return;
			const a = btn.getAttribute('data-a');
			if (a === 'copy') { copyText(doc, row.source); setNote('已复制'); return; }
			if (a === 'del') {
				const li = (row && row.li != null) ? row.li : parseInt(btn.getAttribute('data-idx'), 10);
				await doDelete([li]);
				return;
			}
			setNote('定位中…');
			try {
				let docs = readerDocsForItem(row.itemId || currentId);
				if (!docs.length && Zotero.Reader && Zotero.Reader._readers) {
					for (const r of Zotero.Reader._readers) { try { if (r._iframeWindow && r._iframeWindow.document) docs.push(r._iframeWindow.document); } catch (e) {} }
				}
				let ok = false;
				for (const d of docs) { if (locateSourceInDoc(d, row.source)) { ok = true; break; } }
				if (ok) setNote('已定位原文');
				else if (row.itemId) setNote(await revealItemInLibrary(row.itemId));
				else setNote('未找到，请先打开对应文献');
			} catch (err) { setNote('定位失败：' + err.message); }
		});
		[['new', '时间 新→旧'], ['old', '时间 旧→新'], ['doc', '按文献']].forEach(([v, t]) => {
			const ob = el('button', 'tpz-sortopt');
			ob.textContent = t;
			ob.title = t;
			ob.addEventListener('click', () => { sortMode = v; sortMenu.style.display = 'none'; active = null; render(); });
			sortMenu.appendChild(ob);
		});
		/* ===== 侧栏三页签：同步翻译弹窗内容 ===== */
		const sideTrans = makeSideState(doc, 'trans');
		sideTrans.ovEl = transView; sideTrans.outEl = tOut; sideTrans.pairEl = tPair; sideTrans.scrollEl = tPair;
		sideTrans.phonEl = tPhon; sideTrans.wordHintEl = null; sideTrans.toastEl = sideToast;
		sideTrans.tab = 'trans'; sideTrans.ovVisible = true; sideTrans.maxed = true;
		transView.style.setProperty('--tpz-fs', sideTrans.fontSize + 'px');
		const sideRead = makeSideState(doc, 'read');
		sideRead.rcardEl = rCard; sideRead.fullBtn = rFull; sideRead.tagAllBtn = rTag; sideRead.copyNoteBtn = rNote; sideRead.toastEl = sideToast;
		sideRead.tab = 'read'; sideRead.ovVisible = true; sideRead.maxed = true;
		readView.style.setProperty('--tpz-fs', sideRead.fontSize + 'px');
		root.style.setProperty('--tpz-fs', (sideTrans.fontSize || DEFAULT_FONT_SIZE) + 'px');
		const syncSideTheme = (src) => {
			const dark = !!(src && src.dark);
			transView.classList.toggle('tpz-dark', dark);
			readView.classList.toggle('tpz-dark', dark);
			sideTrans.dark = sideRead.dark = dark;
			const fs = Number(src && src.fontSize) || sideTrans.fontSize;
			if (fs && sideTrans.fontSize !== fs) { sideTrans.fontSize = fs; transView.style.setProperty('--tpz-fs', fs + 'px'); }
			if (fs && sideRead.fontSize !== fs) { sideRead.fontSize = fs; readView.style.setProperty('--tpz-fs', fs + 'px'); }
			if (fs) root.style.setProperty('--tpz-fs', fs + 'px');
		};
		let lastTransSig = '';
		const syncTrans = (force) => {
			const src = lastPopupState;
			if (!src || !src.lastText) { lastTransSig = ''; transView.hidden = true; transEmpty.hidden = false; return; }
			transView.hidden = false; transEmpty.hidden = true;
			syncSideTheme(src);
			const sig = [src.lastText, src.resultText || '', src.display || '', src.wordText || '', JSON.stringify(src.wordPhon || null), src.err ? 1 : 0, src.wordLink ? 1 : 0, src.itemId || 0].join('\u001f');
			if (!force && sig === lastTransSig) return;
			lastTransSig = sig;
			sideTrans.lastText = src.lastText;
			sideTrans.resultText = src.resultText || '';
			sideTrans.display = src.display || 'translation';
			sideTrans.wordText = src.wordText || '';
			sideTrans.wordPhon = src.wordPhon || null;
			sideTrans.wordLink = src.wordLink !== false;
			sideTrans.err = !!src.err;
			sideTrans.itemId = src.itemId || 0;
			sideTrans.itemTitle = src.itemTitle || '';
			sideTrans.forceOut = true;
			renderUI(sideTrans);
		};
		const cloneSide = (o) => { try { return o == null ? o : JSON.parse(JSON.stringify(o)); } catch (e) { return o; } };
		sideRead._autoKey = '';
		sideRead._autoAppliedKey = '';
		sideRead._autoWaitKey = '';
		sideRead._autoToken = 0;
		sideRead._autoEntryRef = null;
		const syncAutoRead = (reader) => {
			try {
				if (!reader || !reader.itemID) {
					readEmpty.textContent = '打开 PDF 文献后自动定位摘要、方法与结果并提取；也可选中文本只分析选区。';
					readEmpty.hidden = false;
					readView.hidden = true;
					return;
				}
				if (sideRead._readMode === 'full' && sideRead._fullItemId === reader.itemID) return;
				if (sideRead._readMode === 'full' && sideRead._fullItemId !== reader.itemID) sideRead._readMode = '';
				const schema = readSchema(loadSettings());
				const entry = readingAutoEntry(reader.itemID, schema);
				const key = entry.key;
				if (sideRead._autoEntryRef !== entry) {
					sideRead._autoEntryRef = entry;
					sideRead._autoAppliedKey = '';
				}
				if (sideRead._autoKey !== key) {
					sideRead._autoKey = key;
					sideRead._autoAppliedKey = '';
					sideRead._autoWaitKey = '';
					sideRead._autoToken = (sideRead._autoToken || 0) + 1;
					sideRead._varsSeq = (sideRead._varsSeq || 0) + 1;
					sideRead.lastText = '';
					sideRead.readText = '';
					sideRead.varsBusyText = '';
					sideRead._readMode = '';
					sideRead._fullItemId = 0;
					sideRead._fullSelText = '';
					sideRead._lastSelText = '';
					sideRead.itemId = reader.itemID;
					sideRead.itemTitle = getReaderItemTitle(reader) || '';
					sideRead.vars = null;
					sideRead.varsText = '';
					sideRead.varsBusy = false;
					sideRead.addedTags = null;
					sideRead.schema = schema;
				}
				const token = sideRead._autoToken;
				if (!entry.done) {
					const secs = entry.excerpt && entry.excerpt.sections ? entry.excerpt.sections : [];
					const busyText = secs.length
						? ('正在分析已定位章节：' + secs.slice(0, 3).map(s => s.title).filter(Boolean).join('、') + (secs.length > 3 ? ' 等' : '') + '…')
						: '正在按文献结构定位摘要、方法与结果…';
					sideRead.itemId = reader.itemID;
					if (!sideRead.varsBusy || sideRead.varsBusyText !== busyText || readView.hidden) {
						sideRead.varsBusy = true;
						sideRead.varsBusyText = busyText;
						readView.hidden = false;
						readEmpty.hidden = true;
						renderReadPane(sideRead);
					}
					if (sideRead._autoWaitKey !== key) {
						sideRead._autoWaitKey = key;
						entry.loading.then(() => {
							if (sideRead._autoToken !== token) return;
							sideRead._autoWaitKey = '';
							syncAutoRead(reader);
						});
					}
					return;
				}
				if (sideRead._autoAppliedKey === key) return;
				const text = entry.excerpt && entry.excerpt.text ? entry.excerpt.text : '';
				sideRead.lastText = text || '（文献正文读取失败）';
				sideRead.readText = '';
				sideRead.itemId = reader.itemID;
				sideRead.itemTitle = getReaderItemTitle(reader) || sideRead.itemTitle;
				sideRead.varsText = text;
				sideRead.vars = entry.error ? { error: entry.error } : (entry.vars || { error: '未能得到分析结果' });
				sideRead.varsBusy = false;
				sideRead.schema = schema;
				sideRead._autoAppliedKey = key;
				sideRead._autoWaitKey = '';
				sideRead._varsSeq = (sideRead._varsSeq || 0) + 1;
				try {
					const w = readView.ownerDocument.defaultView;
					const dark = !!(w && w.matchMedia && w.matchMedia('(prefers-color-scheme: dark)').matches);
					syncSideTheme({ dark, fontSize: sideRead.fontSize || DEFAULT_FONT_SIZE });
				} catch (e) {}
				readEmpty.hidden = true;
				readView.hidden = false;
				renderReadPane(sideRead);
				syncReadScrollbar(sideRead);
			} catch (e) { _log('syncAutoRead: ' + e); }
		};
		const syncReadOnOpen = () => {
			try {
				if (currentSidePages().indexOf('read') < 0) return;
				const reader = readingOpenReaderForItem(currentId);
				if (!reader) return;
				if (readingSelectionForReader(reader)) return;
				syncAutoRead(reader);
			} catch (e) {}
		};
		const syncRead = () => {
			const reader = readingOpenReaderForItem(currentId);
			const src = readingSelectionForReader(reader);
			if (!src || !src.lastText) { syncAutoRead(reader); return; }
			readView.hidden = false; readEmpty.hidden = true;
			sideRead._autoToken = (sideRead._autoToken || 0) + 1;
			sideRead._autoWaitKey = '';
			sideRead._autoAppliedKey = '';
			syncSideTheme(src);
			if (src._readMode === 'full' && src.readText && !src.varsBusy && src.vars && !src.vars.error) {
				const item = src.itemId || 0;
				const sameFull = sideRead._readMode === 'full' && sideRead._fullItemId === item
					&& sideRead._fullSelText === src.lastText && sideRead.readText === src.readText
					&& sideRead.varsText === src.varsText;
				sideRead.lastText = src.lastText;
				sideRead._lastSelText = src.lastText;
				sideRead.itemId = item;
				sideRead.itemTitle = src.itemTitle || '';
				if (!sameFull) {
					sideRead._readMode = 'full';
					sideRead._fullItemId = item;
					sideRead._fullSelText = src.lastText;
					sideRead.readText = src.readText;
					sideRead.vars = cloneSide(src.vars);
					sideRead.varsText = src.varsText || src.readText;
					sideRead.schema = cloneSide(src.schema);
					sideRead.varsBusy = false;
					sideRead.varsBusyText = '';
					sideRead._varsSeq = (sideRead._varsSeq || 0) + 1;
					sideRead.addedTags = null;
					renderReadPane(sideRead);
				}
				syncReadScrollbar(sideRead);
				return;
			}
			if (sideRead._readMode === 'full' && sideRead._fullItemId === (src.itemId || (reader && reader.itemID) || 0)) {
				if (src.lastText === sideRead._fullSelText) { syncReadScrollbar(sideRead); return; }
				sideRead._readMode = '';
				sideRead._fullItemId = 0;
				sideRead._fullSelText = '';
				sideRead.readText = '';
			}
			const needText = sideRead._lastSelText !== src.lastText;
			let needRender = false;
			if (needText) {
				sideRead.lastText = src.lastText;
				sideRead._lastSelText = src.lastText;
				sideRead.readText = '';
				sideRead.varsBusyText = '';
				sideRead.itemId = src.itemId || 0;
				sideRead.itemTitle = src.itemTitle || '';
				sideRead.vars = null;
				sideRead.varsText = '';
				sideRead.varsBusy = false;
				sideRead._varsSeq = (sideRead._varsSeq || 0) + 1;
				sideRead.addedTags = null;
				sideRead.schema = null;
				try { Services.prefs.setCharPref('extensions.zotero.bettertranslate.readsource', 'selection'); } catch (e) {}
				needRender = true;
			} else if (sideRead.itemId !== (src.itemId || 0)) {
				sideRead.itemId = src.itemId || 0;
				sideRead.itemTitle = src.itemTitle || '';
			}
			if (!sideRead.varsBusy && (!sideRead.vars || sideRead.vars.error) && src.vars && src.varsText === src.lastText) {
				sideRead.vars = cloneSide(src.vars);
				sideRead.varsText = src.lastText;
				sideRead.schema = cloneSide(src.schema);
				needRender = true;
			}
			if (needRender) renderReadPane(sideRead);
			else if (!sideRead.vars && !sideRead.varsBusy) renderReadPane(sideRead);
			syncReadScrollbar(sideRead);
		};
		const switchSideTab = (k, force) => {
			if (!panes[k]) k = 'fav';
			if (activeTab === 'fav' && k !== 'fav') { try { clear(); } catch (e) {} }
			activeTab = k;
			sideTab = k;
			for (const key of ['trans', 'fav', 'read']) {
				const on = key === k;
				if (tabBtns[key]) { tabBtns[key].classList.toggle('is-on', on); tabBtns[key].setAttribute('aria-selected', on ? 'true' : 'false'); }
				if (panes[key]) panes[key].hidden = !on;
			}
			if (k === 'trans') syncTrans(force);
			else if (k === 'read') syncRead();
		};
		let sidePagesSig = '';
		const applySidePages = () => {
			const pages = currentSidePages();
			const sig = pages.join(',');
			if (sig === sidePagesSig) return;
			sidePagesSig = sig;
			for (const key of SIDE_PAGE_ORDER) {
				const b = tabBtns[key];
				if (!b) continue;
				const on = pages.indexOf(key) >= 0;
				b.hidden = !on;
				b.classList.toggle('is-last-visible', on && key === pages[pages.length - 1]);
			}
			// 「打开收藏」按钮依赖侧栏收藏页；侧栏隐藏收藏页时一起隐藏，并让剩余按钮等分铺满。
			try { if (tOpen) tOpen.hidden = pages.indexOf('fav') < 0; } catch (e) {}
			try { if (tActions) tActions.style.gridTemplateColumns = 'repeat(' + (pages.indexOf('fav') >= 0 ? 3 : 2) + ', minmax(0,1fr))'; } catch (e) {}
			if (pages.indexOf(activeTab) < 0) {
				const fallback = pages.indexOf('trans') >= 0 ? 'trans' : pages[0];
				switchSideTab(fallback, true);
			}
		};
		for (const [k, b] of Object.entries(tabBtns)) b.addEventListener('click', () => switchSideTab(k, true));
		tCopy.addEventListener('click', () => {
			const t = outTranslationText(sideTrans).trim() || sideTrans.lastText;
			if (!t) { flash(sideTrans, '还没有可复制的译文'); return; }
			copyText(doc, t); flash(sideTrans, '已复制译文');
		});
		tFav.addEventListener('click', () => {
			if (!sideTrans.lastText) { flash(sideTrans, '还没有可收藏的原文'); return; }
			appendFavorite(sideTrans, true).catch((e) => flash(sideTrans, '收藏失败：' + ((e && e.message) || e)));
		});
		tOpen.addEventListener('click', () => switchSideTab('fav', true));
		rFull.addEventListener('click', () => { extractFullTextVars(sideRead).catch((e) => flash(sideRead, '全文提取失败：' + ((e && e.message) || e))); });
		rTag.addEventListener('click', () => { addVarTags(sideRead, 'all').catch((e) => flash(sideRead, '加入标签失败：' + ((e && e.message) || e))); });
		rNote.addEventListener('click', () => { copyVarsToNote(sideRead).catch((e) => flash(sideRead, '复制到笔记失败：' + ((e && e.message) || e))); });
		applySidePages();
		switchSideTab(activeTab, true);
		const sidePoll = setInterval(() => {
			try {
				if (!root.isConnected) { clearInterval(sidePoll); return; }
				if (!root.getBoundingClientRect().width) return;
				applySidePages();
				if (activeTab === 'trans') syncTrans(false);
				if (activeTab === 'read') syncRead();
				else syncReadOnOpen();
			} catch (e) {}
		}, 500);
		FAV.refresh = reload;
		reload();
	} catch (e) {
		_log('renderFavSection: ' + e);
		try {
			const d = body.ownerDocument;
			const X = 'http://www.w3.org/1999/xhtml';
			const msg = d.createElementNS(X, 'div');
			msg.textContent = '译读笔记加载失败：' + ((e && e.message) || e);
			body.replaceChildren(msg);
		} catch (e2) {}
	}
}

/* ---------------- 生命周期 ---------------- */
function install() {}
function startup({ id, version, rootURI }, reason) {
	ROOT_URI = rootURI || '';
	try { if (version) ZBT_VERSION = String(version); } catch (e) {}
	try {
		const url = ROOT_URI + 'adapter.js';
		const loader = Services.scriptloader;
		if (typeof loader.loadSubScriptWithOptions === 'function') {
			loader.loadSubScriptWithOptions(url, { target: this, allowUnsafeURL: true });
		} else {
			loader.loadSubScript(url, this);
		}
		const a = adapter();
		Services.prefs.setCharPref('extensions.zotero.bettertranslate.adapter', a ? ('ok v' + a.version) : 'missing');
	} catch (e) {
		_log('adapter 载入失败（降级运行）：' + e);
		logErr('adapter', e);
	}
	try {
		Zotero.__zbtDiag = buildDiagnostics;
		try { Zotero.__zbtReadPresets = READ_PRESETS; } catch (e) {}
		logEvent('startup', 'v' + ZBT_VERSION + ' reason=' + reason + ' adapter=' + (adapter() ? 'ok' : 'none'));
		registerPreferencePane();
		for (const win of getMainWindows()) registerForWindow(win);
		ensureGlobalReaderHook();
		try {
			if (settingsObserver) { try { Services.prefs.removeObserver(PREF_SETTINGS, settingsObserver); } catch (e) {} }
			settingsObserver = { observe: () => { refreshOpenPopupTabs(); } };
			Services.prefs.addObserver(PREF_SETTINGS, settingsObserver);
		} catch (e) { logErr('settings-observer', e); }
		try {
			Zotero.uiReadyPromise.then(() => setTimeout(() => { syncFavsNote().catch(() => {}); }, 4000));
		} catch (e) { logErr('startup-favs-sync', e); }
	} catch (e) { _log('startup: ' + e); logErr('startup', e); }
}
function onMainWindowLoad({ window }) {
	try {
		registerPreferencePane();
		registerForWindow(window);
		ensureGlobalReaderHook();
		hideAllReaderSelectionPopups();
	} catch (e) { _log('onMainWindowLoad: ' + e); logErr('onMainWindowLoad', e); }
}
function onLibraryViewLoad({ window }) {
	try {
		registerForWindow(window);
		ensureGlobalReaderHook();
	} catch (e) { _log('onLibraryViewLoad: ' + e); logErr('onLibraryViewLoad', e); }
}
function onMainWindowUnload({ window }) {
	unregisterForWindow(window);
	cleanupDocStates();
}
function shutdown(data, reason) {
	unregisterAll();
	releaseGlobalReaderHook();
	try { if (settingsObserver) Services.prefs.removeObserver(PREF_SETTINGS, settingsObserver); } catch (e) {}
	settingsObserver = null;
	paneRegistered = false;
	favSectionRegistered = false;
	cleanupDocStates();
}
function uninstall() {
	try { Services.prefs.deleteBranch('extensions.zotero.bettertranslate.'); } catch (e) {}
}
function ensureGlobalReaderHook() {
	try {
		if (globalHooked) return;
		if (!Zotero || !Zotero.Reader || typeof Zotero.Reader.registerEventListener !== 'function') return;
		Zotero.Reader.registerEventListener('renderTextSelectionPopup', onTextSelectionPopup, PLUGIN_ID);
		Zotero.Reader.registerEventListener('renderToolbar', onReaderToolbar, PLUGIN_ID);
		globalHooked = true;
		try { ensureReaderToolbarButtons(); } catch (e) {}
		if (!readerToolbarTimer) {
			readerToolbarTimer = setInterval(() => { try { ensureReaderToolbarButtons(); } catch (e) {} }, 2500);
		}
		try { Services.prefs.setCharPref('extensions.zotero.bettertranslate.hooked', String(Date.now())); } catch (e) {}
		_log('Reader 监听已注册（全局兜底）');
	} catch (e) { _log('ensureGlobalReaderHook: ' + e); logErr('ensureGlobalReaderHook', e); }
}
function releaseGlobalReaderHook() {
	try { if (readerToolbarTimer) clearInterval(readerToolbarTimer); } catch (e) {}
	readerToolbarTimer = null;
	try {
		if (globalHooked && Zotero && Zotero.Reader && typeof Zotero.Reader.unregisterEventListener === 'function') {
			Zotero.Reader.unregisterEventListener('renderTextSelectionPopup', onTextSelectionPopup);
			Zotero.Reader.unregisterEventListener('renderToolbar', onReaderToolbar);
		}
	} catch (e) {}
	globalHooked = false;
}
function registerForWindow(win) {
	if (!win || windowHandlers.has(win)) return;
	try {
		const Z = win.Zotero;
		if (!Z) return;
		try { installTabsCloseGuard(win); } catch (e) {}
		windowHandlers.set(win, onTextSelectionPopup);
		setupConfigBridge(Z);
		try { installButtonTooltips(win.document); } catch (e) {}
		try { Z.__zbtDiag = buildDiagnostics; } catch (e) {}
		try { Z.__zbtReadPresets = READ_PRESETS; } catch (e) {}
		registerFavSection(win, Z);
		_log('窗口已接入');
	} catch (e) { _log('registerForWindow: ' + e); }
}
function unregisterForWindow(win) {
	try {
		windowHandlers.delete(win);
	} catch (e) {}
	try { uninstallTabsCloseGuard(win); } catch (e) {}
}
function unregisterAll() {
	for (const win of [...windowHandlers.keys()]) unregisterForWindow(win);
}
function cleanupDocStates() {
	const docs = docList.splice(0);
	for (const doc of docs) {
		try {
			const st = docStates.get(doc);
			if (st) {
				closeOverlay(st);
				if (st.ovEl && st.ovEl.parentNode) st.ovEl.remove();
				if (st.styleEl && st.styleEl.parentNode) st.styleEl.remove();
				docStates.delete(doc);
			}
		} catch (e) {}
	}
}

/* 显式暴露生命周期钩子（Zotero 从 sandbox 属性查找） */
try {
	if (typeof globalThis !== 'undefined') {
		globalThis.install = install;
		globalThis.startup = startup;
		globalThis.onMainWindowLoad = onMainWindowLoad;
		globalThis.onMainWindowUnload = onMainWindowUnload;
		globalThis.onLibraryViewLoad = onLibraryViewLoad;
		globalThis.shutdown = shutdown;
		globalThis.uninstall = uninstall;
	}
} catch (e) {}
