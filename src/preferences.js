'use strict';
/* Zotero 原生设置面板脚本（译读笔记（TransRead Notebook））
 * 与 bootstrap.js 共用同一份 JSON 偏好：extensions.zotero.bettertranslate.settings */

(function () {
	'use strict';

	const PREF_KEY = 'extensions.zotero.bettertranslate.settings';
	const CONFIG_SCHEMA_VERSION = 2;
	const AUTO_LANG = 'auto';

	/* 与 bootstrap.js 保持一致的服务商/词典/语言清单
	 * 2026-12 按各家官方文档重新核对 Base URL 与当前默认模型（详见 bootstrap.js 注释） */
	const AI_PRESETS = {
		openai:       { label: 'OpenAI',                base: 'https://api.openai.com/v1',                          model: 'gpt-6-luna', doc: 'https://platform.openai.com/docs/quickstart' },
		deepseek:     { label: 'DeepSeek',              base: 'https://api.deepseek.com',                           model: 'deepseek-flash', doc: 'https://api-docs.deepseek.com/zh-cn/' },
		moonshot:     { label: 'Kimi / Moonshot',       base: 'https://api.moonshot.cn/v1',                         model: 'kimi-k3.1-pro', doc: 'https://platform.kimi.com/docs/get-api-key' },
		zhipu:        { label: '智谱 GLM',              base: 'https://open.bigmodel.cn/api/paas/v4',               model: 'glm-5.3-flash', doc: 'https://docs.bigmodel.cn/cn/guide/start/quick-start' },
		dashscope:    { label: '通义千问 Qwen',         base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',   model: 'qwen3.8-flash', doc: 'https://www.alibabacloud.com/help/zh/model-studio/get-api-key' },
		ark:          { label: '豆包 / 火山方舟',       base: 'https://ark.cn-beijing.volces.com/api/v3',            model: 'doubao-seed-2-1-lite-260915', doc: 'https://ark.volcengine.com/region:cn-beijing/docs/base-url-and-authentication' },
		qianfan:      { label: '百度文心(千帆)',        base: 'https://qianfan.baidubce.com/v2',                    model: 'ernie-5.1', doc: 'https://cloud.baidu.com/doc/qianfan/s/Hmh4suq26' },
		hunyuan:      { label: '腾讯混元 (TokenHub)',  base: 'https://tokenhub.tencentmaas.com/v1',                model: 'hy4-flash', doc: 'https://cloud.tencent.com/document/product/1823/130078' },
		spark:        { label: '讯飞星火',              base: 'https://spark-api-open.xf-yun.com/x2',               model: 'spark-x', doc: 'https://www.xfyun.cn/doc/spark/X1http.html' },
		groq:         { label: 'Groq',                  base: 'https://api.groq.com/openai/v1',                     model: 'openai/gpt-oss-120b', doc: 'https://console.groq.com/docs/quickstart' },
		xai:          { label: 'xAI Grok',              base: 'https://api.x.ai/v1',                                model: 'grok-4.7', doc: 'https://docs.x.ai/docs/quickstart' },
		mistral:      { label: 'Mistral',               base: 'https://api.mistral.ai/v1',                          model: 'mistral-small-latest', doc: 'https://docs.mistral.ai/getting-started/quickstart/' },
		gemini:       { label: 'Google Gemini',         base: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-flash-latest', doc: 'https://ai.google.dev/gemini-api/docs/openai' },
		openrouter:   { label: 'OpenRouter',            base: 'https://openrouter.ai/api/v1',                       model: '', doc: 'https://openrouter.ai/docs/quickstart' },
		siliconflow:  { label: '硅基流动 SiliconFlow',  base: 'https://api.siliconflow.cn/v1',                      model: 'deepseek-ai/DeepSeek-V4-Flash', doc: 'https://docs.siliconflow.cn/cn/userguide/quickstart' },
		ollama:       { label: 'Ollama（本机免费）',    base: 'http://localhost:11434/v1',                          model: 'llama3', doc: 'https://docs.ollama.com/api/openai-compatibility' },
		custom:       { label: '自定义（OpenAI 兼容）', base: 'https://api.openai.com/v1',                          model: '', doc: '' }
	};
	/* 旧版内置默认值 → 现默认值（仅迁移仍与旧默认值完全相同的字段，用户自定义的不动） */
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
	const DICT_PRESETS = {
		youdao:  { label: '有道词典（免费 · 非官方 JSON）', url: 'https://dict.youdao.com/jsonapi?q={word}', path: '', lang: 'zh', key: false },
		freedict:{ label: 'Free Dictionary API（英文释义·免费）', url: 'https://api.dictionaryapi.dev/api/v2/entries/en/{word}', path: '', lang: 'en', key: false },
		wordnik: { label: 'Wordnik（英文·需 Key）', url: 'https://api.wordnik.com/v4/word.json/{word}/definitions?limit=4&api_key={key}', path: '', lang: 'en', key: true },
		merriam: { label: 'Merriam-Webster（英文·需 Key）', url: 'https://www.dictionaryapi.com/api/v3/references/collegiate/json/{word}?key={key}', path: '', lang: 'en', key: true },
		urban:   { label: 'Urban Dictionary（俚语·英文）', url: 'https://api.urbandictionary.com/v0/define?term={word}', path: 'list', lang: 'en', key: false },
		webster: { label: 'Merriam-Webster Thesaurus（同义·需Key）', url: 'https://www.dictionaryapi.com/api/v3/references/thesaurus/json/{word}?key={key}', path: '', lang: 'en', key: true },
		ecdict:  { label: 'ECDICT 在线词典（需自定义网关）', url: '', path: '', lang: 'zh', key: false },
		custom:  { label: '自定义 HTTP JSON 词典', url: '', path: 'data.translations', lang: 'zh', key: false },
		cambridge: { label: '剑桥在线词典（中英/英中双语释义）', url: '', path: '', lang: 'zh', key: false },
		baiduHan: { label: '百度智能云汉语词典（汉字/词语/成语）', url: '', path: '', lang: 'zh', key: true },
		eudic:    { label: '欧路词典（专业词库 / 自配 Key）', url: '', path: '', lang: 'zh', key: true },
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
	};
	const LANGS = [
		'中文', 'English', '日本語', '한국어', 'Français', 'Deutsch', 'Español', 'Português',
		'Русский', 'Italiano', 'Nederlands', 'Polski', 'Svenska', 'Dansk', 'Norsk', 'Suomi',
		'Ελληνικά', 'Türkçe', 'العربية', 'עברית', 'हिन्दी', 'ไทย', 'Tiếng Việt',
		'Bahasa Indonesia', 'Bahasa Melayu', 'Українська', 'Čeština', 'Magyar', 'Română',
		'Български', 'Српски', 'Hrvatski', 'Slovenčina', 'Slovenščina', 'Lietuvių',
		'Latviešu', 'Eesti', 'Íslenska', 'Gaeilge', 'Català', 'فارسی', 'اردو', 'বাংলা',
		'සිංහල', 'မြန်မာ', 'ខ្មែរ', 'ລາວ', 'Монгол', 'Қазақ', 'Oʻzbek', 'Azərbaycan',
		'ქართული', 'Հայերեն', 'isiZulu', 'Kiswahili', 'Hausa', 'Yorùbá', 'አማርኛ', '中文(繁体)'
	];

	const DEFAULT_PROMPT = '你是一位专业、严谨的翻译引擎，擅长学术论文、技术文档、商业与日常文本的{source}与{target}互译。\n\n翻译要求：\n1. 忠实传译：不增译、不漏译、不擅自改写；术语采用该领域规范译法（人名、机构名首次出现可保留原文并附译名）。\n2. 文体相称：原文正式则用书面语，口语则保持自然口语；技术文档保持术语一致与句式清晰。\n3. 语言自然：{target}表达通顺地道，避免逐字硬译与“翻译腔”。\n4. 格式保留：保留原有分段、编号与换行；列表项各自成行。\n5. 只输出译文本身：不加前缀、注释或解释，不重复原文，不展示思考过程。\n\n待翻译内容：\n{text}';
	const DEFAULT_WORD_PROMPT = '你是资深的英语词汇教学专家，正在讲解英文单词 “{word}”。请全程使用{target}输出，按下面的结构分层讲解，让学习者既懂意思、也会使用：\n\n【释义】按常用度列出词性与核心含义（多条请用 1. 2. 3. 编号），每条简明准确。\n【理解】用一两句话讲清这个词的核心概念或语感（如多义词义项间的联系、与中文直觉的差异），帮助真正理解而非死记硬背。\n【用法】给出最常见的 2–4 条搭配或句型，每行一条：搭配 —— 简短地道的英文例句（例句后附{target}译文）。\n【辨析】若存在易混淆词、常见拼写或发音易错点，用一句话提示；没有则省略本段。\n\n要求：例句短小真实、贴近日常或学术语境；内容精炼、层次清晰，除以上小节外不要输出任何其它内容。';

	/* 页面显示：侧边栏 / 翻译弹窗可配置的页签。与 bootstrap.js 保持一致。 */
	const SIDE_PAGE_KEYS = ['trans', 'read', 'fav'];
	const POPUP_PAGE_KEYS = ['read', 'fav'];
	const ALL_PANEL_KEYS = ['model', 'dict', 'read', 'prompt', 'fav', 'pages'];
	const HELP_TITLES = {"ai-provider": "服务商", "ai-base": "接口地址", "ai-key": "API Key", "ai-model": "模型", "ai-source": "原文语言", "ai-target": "目标语言", "ui-display": "翻译显示", "ui-wordlink": "悬停对照", "ai-thinking": "深度思考", "dict-provider": "词典服务", "dict-url": "请求 URL", "dict-path": "释义 JSON 路径", "dict-lang": "释义语言", "dict-key": "该词典 API Key", "dict-headers": "额外请求头", "read-fields": "分析字段", "read-extras": "自定义字段", "ai-prompt": "句子翻译", "ai-wordprompt": "单词释义", "favdir": "译读笔记位置", "side-pages": "右侧侧边栏显示", "popup-pages": "翻译弹窗显示"};
	const HELP_MARKDOWN = {"ai-provider": "先选好要用的 AI 服务商。\n\n第一步：点开「服务商」下拉框，选择你的服务商；没有的话选「自定义」。\n第二步：接口地址和模型会自动换成这个服务商的预设，不用自己改。\n第三步：切换服务商后，API Key 会分开保存；当前服务商还没填 Key 的话，在下面补上。\n\n想查申请 Key、接口地址和模型名，可以点右边的「API 文档 ↗」。", "ai-base": "这里填 AI 服务商的接口地址。\n\n第一步：确认上面的服务商已经选对。\n第二步：填服务商给的 Base URL，通常以 /v1 结尾，系统会自动补上 /chat/completions；如果你拿到的是完整接口地址，也可以直接粘贴。\n\n当前实际请求的完整地址是：{{ENDPOINT}}\n不知道填什么时，可以点右边「API 文档 ↗」看官方说明。", "ai-key": "这里填当前服务商的 API Key。\n\n第一步：到服务商官网申请 API Key。\n第二步：把 Key 粘贴到上面的输入框。\n第三步：每个服务商的 Key 分开保存；切换到别的服务商时，这里会显示那个服务商自己的 Key。\n\n本机 Ollama 可以留空。", "ai-model": "这里填要使用的模型名称。\n\n第一步：先选服务商，模型会自动填一个默认值。\n第二步：默认模型不能用时，换成服务商支持的模型名，比如 deepseek-flash。\n第三步：改完点下面的「测试连接」，确认能正常返回结果。", "ai-source": "选择原文是哪种语言。\n\n不确定原文语言时，保持「自动检测（推荐）」就行；如果原文语言固定，直接在右侧下拉框里选。", "ai-target": "选择要翻译成的语言。\n\n在右侧下拉框里选目标语言。划词翻译和句子翻译都会用这个语言，改完立即生效。", "ui-display": "这里决定翻译结果怎么显示。\n\n第一步：点右侧的弹出式菜单。\n第二步：选「普通模式」只显示译文；选「对照模式」按句显示原文和译文。\n\n切换在下一次划词或翻译时生效。", "ui-wordlink": "对照模式下用得到的小功能。\n\n第一步：在右侧把开关打开。\n第二步：把鼠标停在原文的单词上，译文里对应的部分会高亮；停留约 0.4 秒，会额外调用一次 AI 做对齐，结果会缓存。\n\n普通模式下这个开关不起作用。", "ai-thinking": "这里决定 AI 要不要花更多时间思考。\n\n第一步：点右侧下拉框。\n第二步：按需要选：「快速」不开启深度思考，通常更快；「服务商默认」跟随服务商和模型自己的设置；「严谨」开启深度思考，更稳但会慢一些。\n\n平时可以先用「快速」，重要内容再换「严谨」。", "dict-provider": "选择查单词时用哪个词典。\n\n第一步：在内置词典里选一个；想用自己的接口就选「自定义词典」；选「关闭（单词也走 AI）」则所有单词都交给 AI。\n第二步：选「自定义词典」时，还要在下面填请求 URL、释义路径、Key 和额外请求头。\n\n查词失败会自动改用 AI。", "dict-url": "只有选「自定义词典」时才需要填。\n\n第一步：填词典接口地址，地址里可以用 {word} 代表要查的单词。\n第二步：接口需要密钥的话，在下面填 API Key。\n\n例如：https://api.example.com?q={word}", "dict-path": "这个选项只用于「自定义词典」。\n\n第一步：一般留空，系统会解析完整返回；返回内容很复杂时，填从哪一层开始取释义，比如 data.translation。\n第二步：填好后换一个单词试试，看能不能取到释义。", "dict-lang": "只用于「自定义词典」。\n\n第一步：点右侧下拉框。\n第二步：选释义显示中文还是英文。", "dict-key": "填当前词典需要的 API Key。\n\n第一步：确认这个词典要不要密钥；不需要就留空。\n第二步：需要的话，把 Key 粘贴到上方输入框。\n\n每个词典的 Key 分开保存。", "dict-headers": "只用于「自定义词典」，用来填接口需要额外携带的请求头。\n\n第一步：每行写一个请求头，格式是「名字: 值」。\n第二步：需要认证时，例如写 Authorization: Bearer xxx。\n\n没有额外要求就留空。", "read-fields": "这里选择「提炼」页要显示哪些分析字段。\n\n第一步：在右侧卡片里点击字段，选中的会变蓝；再点一次可以取消。\n第二步：列表里没有想要的字段时，在下面的「自定义字段」输入框填名字，再点右侧的加号添加。\n\n自定义字段也可以点击选中或取消；只有选中的字段才会出现在提炼页。", "read-extras": "添加自定义字段的步骤：\n\n第一步：在输入框里填字段名，比如「样本量」。\n第二步：点右侧的加号，或者按回车，字段会出现在上面的「分析字段」里。\n第三步：点击字段可以切换选中或取消；选中后才会用于提炼页分析。\n\n字段名太长时，卡片上会显示省略号，鼠标停 1 秒可以看到完整名字。想删掉字段，把鼠标移上去，点右上角的红色 ×。", "ai-prompt": "这里填翻译句子或段落时给 AI 的提示词。\n\n第一步：留空会使用内置默认提示词，也可以直接改写或粘贴自己的版本。\n第二步：可以使用占位符：{text} 原文、{word} 单词、{target} 目标语言、{source} 原文语言。\n第三步：改乱了就点「恢复」，回到默认提示词。\n\n改完立即生效。", "ai-wordprompt": "这里填查不到词典时、或单词交给 AI 讲解时使用的提示词。\n\n第一步：留空会使用内置默认提示词；需要固定讲解格式时，可以自己改写。\n第二步：支持和句子翻译一样的占位符：{word}、{source}、{target} 等。\n\n改乱了可以点上面的「恢复」，把两套默认提示词一起恢复。", "favdir": "这里设置译读笔记保存在电脑的哪个位置。\n\n第一步：可以直接输入文件夹路径，也可以点下面的「选择存储位置」，在文件夹窗口里选。\n第二步：选好后会生成或读取这个文件夹里的 CSV 文件，并同步到 Zotero 笔记。\n第三步：误改了路径，就点「恢复默认位置」回到默认位置。", "side-pages": "选择右侧「译读笔记」里要显示哪些页签。\n\n第一步：在右侧点击「翻译」「提炼」「收藏」卡片，选中的会变蓝；再点一次可以取消。\n第二步：至少要保留一个页签；全部取消时，系统会提醒并自动保留一个。\n\n修改后立即生效。", "popup-pages": "选择划词翻译弹窗里显示哪些页签。\n\n第一步：在右侧点「提炼」或「收藏」卡片，选中会变蓝；再点一次可以取消。\n第二步：「翻译」和「对照」页签始终显示，不能关闭。\n\n修改后立即生效。"};
	const PANEL_DEFAULT_VERSION = 2;
	function normalizePages(value, allowed, requireOne) {
		const src = Array.isArray(value) ? value : allowed;
		const out = allowed.filter(k => src.indexOf(k) >= 0);
		if (requireOne && !out.length) return allowed.slice();
		return out;
	}

	/* ---------- 偏好读写（尽力兼容面板脚本上下文） ---------- */
	let backend = null;
	let backendName = null;
	function getBackend() {
		if (backend) return backend;
		const seen = new Set();
		const candidates = [];
		const addCand = (c, name) => {
			if (c && !seen.has(c)) { seen.add(c); candidates.push({ c, name }); }
		};
		try { if (typeof Services !== 'undefined' && Services.prefs) addCand(Services.prefs, 'Services'); } catch (e) {}
		try { if (typeof Zotero !== 'undefined' && Zotero.Prefs) addCand(Zotero.Prefs, 'Zotero'); } catch (e) {}
		// 依次向上层窗口查找（iframe 面板 -> 父窗口 -> 顶层偏好窗口）
		for (let w of [window, window.parent, window.top]) {
			try {
				if (!w) continue;
				if (w === window && (typeof Services !== 'undefined' && Services.prefs)) continue;
				if (w.Services && w.Services.prefs) addCand(w.Services.prefs, 'Services(top)');
			} catch (e) {}
			try {
				if (w.Zotero && w.Zotero.Prefs) addCand(w.Zotero.Prefs, 'Zotero(top)');
			} catch (e) {}
		}
		for (let { c, name } of candidates) {
			try {
				if (typeof c.getCharPref === 'function' && typeof c.setCharPref === 'function') {
					backend = { get: (k) => c.getCharPref(k, ''), set: (k, v) => c.setCharPref(k, v) };
					backendName = name;
					return backend;
				}
				if (c.get && c.set) {
					// Zotero.Prefs：get/set 自动拼接 'extensions.zotero.'，传 global=true 用完整键名
					backend = {
						get: (k) => { try { return c.get(k, true) || ''; } catch (e) { return ''; } },
						set: (k, v) => c.set(k, v, true)
					};
					backendName = name;
					return backend;
				}
			} catch (e) {}
		}
		return null;
	}
	function getBackendName() { getBackend(); return backendName || '（无可用后端）'; }
	function bridge() {
		for (let w of [window, window.parent, window.top]) {
			try {
				if (w && w.Zotero && w.Zotero.__zbtCfgBridge) return w.Zotero.__zbtCfgBridge;
			} catch (e) {}
		}
		return null;
	}

	function loadSettings() {
		let saved = {};
		// 主存储：配置文件（桥）。偏好键只作旧版迁移来源和变更通知。
		const br = bridge();
		if (br && typeof br.readRaw === 'function') {
			try { const raw = br.readRaw(); if (raw) { const p = JSON.parse(raw) || {}; if (p.ai) saved = p; } } catch (e) {}
		}
		if (!saved.ai) {
			const b = getBackend();
			if (b) {
				try { const raw = b.get(PREF_KEY); if (raw) { const p = JSON.parse(raw) || {}; if (p.ai) saved = p; } } catch (e) {}
			}
		}
		if (!saved.ai) saved = {};
		const cfg = {
			ai: Object.assign({}, {
				provider: 'deepseek', base: AI_PRESETS.deepseek.base, key: '', model: AI_PRESETS.deepseek.model,
				source: AUTO_LANG, target: '中文', keys: {}, prompt: DEFAULT_PROMPT, wordPrompt: DEFAULT_WORD_PROMPT,
				thinking: 'off'
			}, saved.ai || {}),
			dict: Object.assign({}, { provider: 'youdao', url: DICT_PRESETS.youdao.url, path: '', lang: 'zh', headers: '', keys: {} }, saved.dict || {}),
			ui: Object.assign({ mode: 'auto', display: 'translation', wordLink: true, sidePages: SIDE_PAGE_KEYS.slice(), popupPages: POPUP_PAGE_KEYS.slice(), collapsedPanels: ALL_PANEL_KEYS.slice(), panelDefaultVersion: PANEL_DEFAULT_VERSION }, saved.ui || {}),
			read: Object.assign({ extras: '', extrasSelected: null }, (saved.read || {})),
			fav: Object.assign({ dir: '' }, (saved.fav || {})),
			pdf: Object.assign({ enginePython: '' }, (saved.pdf || {}))
		};
		cfg.ui.sidePages = normalizePages(cfg.ui.sidePages, SIDE_PAGE_KEYS, true);
		cfg.ui.popupPages = normalizePages(cfg.ui.popupPages, POPUP_PAGE_KEYS, false);
		// 1.5.3 起：所有卡片默认折叠。旧版保存的展开偏好（没有面板默认版本号）首次升级时按新默认处理。
		if (saved.ui && saved.ui.panelDefaultVersion === PANEL_DEFAULT_VERSION && Array.isArray(saved.ui.collapsedPanels)) {
			cfg.ui.collapsedPanels = saved.ui.collapsedPanels.filter((k) => ALL_PANEL_KEYS.indexOf(k) >= 0);
		} else {
			cfg.ui.collapsedPanels = ALL_PANEL_KEYS.slice();
		}
		cfg.ui.panelDefaultVersion = PANEL_DEFAULT_VERSION;
		cfg.schemaVersion = CONFIG_SCHEMA_VERSION;
		if (!cfg.ai.keys || typeof cfg.ai.keys !== 'object') cfg.ai.keys = {};
		if (saved.ai && saved.ai.key && !cfg.ai.keys[cfg.ai.provider]) cfg.ai.keys[cfg.ai.provider] = saved.ai.key;
		cfg.ai.key = cfg.ai.keys[cfg.ai.provider] || '';
		if (!cfg.dict.keys || typeof cfg.dict.keys !== 'object') cfg.dict.keys = {};
		const dP = DICT_PRESETS[cfg.dict.provider] || DICT_PRESETS.youdao;
		if (!cfg.dict.url) cfg.dict.url = dP.url;
		if (!cfg.dict.lang) cfg.dict.lang = dP.lang;
		const aP = AI_PRESETS[cfg.ai.provider] || AI_PRESETS.openai;
		if (!cfg.ai.base || !cfg.ai.base.startsWith('http')) cfg.ai.base = aP.base;
		if (!cfg.ai.model && aP.model) cfg.ai.model = aP.model;
		// 旧版内置默认地址/模型已被官方停用：仅当配置仍等于旧默认值时迁移到当前默认值
		if (migrateAiPreset(cfg.ai)) { try { saveSettings(cfg); } catch (e) {} }
		if (!cfg.ai.source) cfg.ai.source = AUTO_LANG;
		if (!cfg.ai.target) cfg.ai.target = '中文';
		return cfg;
	}

	function saveSettings(cfg) {
		const br = bridge();
		if (br && typeof br.writeRaw === 'function') {
			try { return br.writeRaw(JSON.stringify(cfg)); } catch (e) {}
		}
		const b = getBackend();
		if (!b) return false;
		try { b.set(PREF_KEY, JSON.stringify(cfg)); return true; } catch (e) { return false; }
	}

	/* ---------- 控件辅助 ---------- */
	function byId(id) { return document.getElementById(id); }
	function menu(id) {
		const m = byId(id);
		return m ? m.value : null;
	}
	function inputVal(id) {
		const el = byId(id);
		return el ? String(el.value || '') : '';
	}
	function setText(el, text) {
		if (!el) return;
		const v = String(text == null ? '' : text);
		if (typeof el.value === 'string') el.value = v;
		else el.textContent = v;
	}
	function setStatus(msg, isError) {
		const st = byId('zbt-status');
		if (!st) return;
		try { setText(st, msg || ''); st.style.color = isError ? '#c00' : ''; } catch (e) {}
	}

	function cardValue(boxId, fallback) {
		const box = byId(boxId);
		if (!box) return fallback;
		if (box.tagName === 'SELECT') return box.value || fallback;
		const r = box.querySelector('input[type=radio]:checked');
		return r ? r.value : fallback;
	}
	function setCardValue(boxId, v) {
		const box = byId(boxId);
		if (!box) return;
		const want = String(v || '');
		if (box.tagName === 'SELECT') {
			const has = Array.from(box.options || []).some((o) => o.value === want);
			if (has) box.value = want;
			else if (box.options && box.options.length) box.selectedIndex = 0;
			return;
		}
		box.querySelectorAll('.zbt-card').forEach((card) => {
			const input = card.querySelector('input[type=radio]');
			const on = !!input && input.value === want;
			if (input) input.checked = on;
			card.classList.toggle('is-on', on);
		});
	}
	function thinkValue() { return cardValue('zbt-ai-thinking', 'off'); }
	function setThinkValue(v) { setCardValue('zbt-ai-thinking', v || 'off'); }
	/* 译文显示：translation=普通（只显示译文）/ bilingual=对照（原文在上、译文在下） */
	function displayValue() { return cardValue('zbt-ui-display', 'translation') === 'bilingual' ? 'bilingual' : 'translation'; }
	function setDisplayValue(v) { setCardValue('zbt-ui-display', v === 'bilingual' ? 'bilingual' : 'translation'); }

	function syncPageCard(input) {
		const card = input && input.closest ? input.closest('.zbt-card') : null;
		if (card) card.classList.toggle('is-on', !!input.checked);
	}
	function pageValues(boxId) {
		const box = byId(boxId);
		if (!box) return null;
		const vals = [];
		box.querySelectorAll('input[type=checkbox]').forEach((el) => { if (el.checked) vals.push(el.value); });
		return vals;
	}
	function setPageValues(boxId, values) {
		const box = byId(boxId);
		if (!box) return;
		const chosen = new Set(Array.isArray(values) ? values : []);
		box.querySelectorAll('input[type=checkbox]').forEach((el) => {
			el.checked = chosen.has(el.value);
			syncPageCard(el);
		});
	}


	/* 使用说明弹窗的轻量 Markdown 渲染（先转义 HTML，再解析安全子集） */
	function zbtHelpEsc(v) {
		return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
	}
	function zbtHelpInline(escaped) {
		return String(escaped)
			.replace(/`([^`\n]+)`/g, '<code>$1</code>')
			.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
			.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
			.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
			.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>');
	}
	function zbtHelpMarkdown(src) {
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
			if (/^```/.test(t)) {
				flushAll();
				const buf = [];
				for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) buf.push(lines[i]);
				out.push('<pre><code>' + zbtHelpEsc(buf.join('\n')) + '</code></pre>');
				continue;
			}
			if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { flushAll(); out.push('<hr>'); continue; }
			const h = t.match(/^(#{1,6})\s+(.*)$/);
			if (h) { flushAll(); out.push('<div class="md-h' + Math.min(h[1].length, 4) + '">' + zbtHelpInline(zbtHelpEsc(h[2])) + '</div>'); continue; }
			const q = t.match(/^>\s?(.*)$/);
			if (q) { flushPara(); flushList(); quote.push(zbtHelpInline(zbtHelpEsc(q[1]))); continue; }
			flushQuote();
			const ul = t.match(/^[-*+]\s+(.*)$/);
			if (ul) { openList('ul'); out.push('<li>' + zbtHelpInline(zbtHelpEsc(ul[1])) + '</li>'); continue; }
			const ol = t.match(/^\d{1,3}[.)]\s+(.*)$/);
			if (ol) { openList('ol'); out.push('<li>' + zbtHelpInline(zbtHelpEsc(ol[1])) + '</li>'); continue; }
			flushList();
			para.push(zbtHelpInline(zbtHelpEsc(t)));
		}
		flushAll();
		return out.join('');
	}

	function collapsedPanelKeys() {
		const out = [];
		document.querySelectorAll('.zbt-panel[data-zbt-panel].is-collapsed').forEach((sec) => {
			const key = sec.getAttribute('data-zbt-panel');
			if (key) out.push(key);
		});
		return out;
	}
	function initCollapsiblePanels() {
		const collapsed = new Set(Array.isArray(cfg.ui && cfg.ui.collapsedPanels) ? cfg.ui.collapsedPanels : []);
		document.querySelectorAll('.zbt-panel[data-zbt-panel]').forEach((sec) => {
			const toggle = sec.querySelector('.zbt-panel-toggle');
			if (!toggle) return;
			const key = sec.getAttribute('data-zbt-panel');
			const setCollapsed = (on, save) => {
				sec.classList.toggle('is-collapsed', !!on);
				toggle.setAttribute('aria-expanded', on ? 'false' : 'true');
				if (save) {
					if (!cfg.ui || typeof cfg.ui !== 'object') cfg.ui = {};
					cfg.ui.collapsedPanels = collapsedPanelKeys();
					persist();
				}
			};
			setCollapsed(collapsed.has(key), false);
			toggle.addEventListener('click', () => setCollapsed(!sec.classList.contains('is-collapsed'), true));
		});
	}

	function initHelpModal() {
		const layer = byId('zbt-help-layer');
		if (!layer) return;
		const dialog = layer.querySelector('.zbt-help-dialog');
		const title = byId('zbt-help-title');
		const body = byId('zbt-help-body');
		const closeBtn = byId('zbt-help-close');
		const okBtn = byId('zbt-help-ok');
		let trigger = null;
		try {
			const fs = Number(cfg && cfg.ui && cfg.ui.fontSize) || 13.5;
			layer.style.setProperty('--tpz-fs', fs + 'px');
		} catch (e) {}

		const positionHelp = () => {
			if (!dialog || !trigger || typeof trigger.getBoundingClientRect !== 'function') return;
			const r = trigger.getBoundingClientRect();
			const vw = window.innerWidth || document.documentElement.clientWidth || 0;
			const vh = window.innerHeight || document.documentElement.clientHeight || 0;
			const edge = 8, gap = 10;
			const w = dialog.offsetWidth, h = dialog.offsetHeight;
			let below = r.bottom + gap + h <= vh - edge;
			if (!below && (r.top - gap - h < edge)) below = (vh - r.bottom) >= r.top;
			let top = below ? r.bottom + gap : r.top - gap - h;
			if (below) top = Math.min(top, vh - h - edge); else top = Math.max(edge, top);
			if (top < edge) top = edge;
			if (top + h > vh - edge) top = Math.max(edge, vh - h - edge);
			let left = r.left + r.width / 2 - w / 2;
			left = Math.max(edge, Math.min(left, vw - w - edge));
			dialog.style.left = Math.max(0, Math.round(left)) + 'px';
			dialog.style.top = Math.max(0, Math.round(top)) + 'px';
			dialog.setAttribute('data-placement', below ? 'below' : 'above');
			let ax = Math.round(r.left + r.width / 2 - left);
			ax = Math.max(16, Math.min(ax, w - 16));
			dialog.style.setProperty('--zbt-help-arrow-x', ax + 'px');
		};

		const closeHelp = () => {
			if (layer.hidden) return;
			layer.hidden = true;
			if (trigger && typeof trigger.focus === 'function') {
				try { trigger.focus(); } catch (e) {}
			}
			trigger = null;
		};

		const setHelpHtml = (target, html) => {
			// This chrome document is XML/XUL. Parse the Markdown fragment as HTML, then import the
			// HTML-namespaced nodes so div/ul/li/p keep their native block layout and list markers.
			const parsed = new DOMParser().parseFromString('<!DOCTYPE html><html><body>' + html + '</body></html>', 'text/html');
			const nodes = Array.from(parsed.body.childNodes).map((node) => document.importNode(node, true));
			target.replaceChildren(...nodes);
		};

		const openHelp = (key, btn) => {
			if (!title || !body) return;
			const name = HELP_TITLES[key];
			const markdown = HELP_MARKDOWN[key];
			if (!name || !markdown) return;
			setHelpHtml(body, zbtHelpMarkdown(markdown.replace(/\{\{ENDPOINT\}\}/g, endpointSummary())));
			title.textContent = name + ' · 使用说明';
			body.scrollTop = 0;
			trigger = btn || document.activeElement;
			layer.hidden = false;
			positionHelp();
			if (closeBtn) {
				try { closeBtn.focus(); } catch (e) {}
			}
		};

		document.querySelectorAll('.zbt-help-btn').forEach((btn) => {
			btn.addEventListener('click', () => openHelp(btn.getAttribute('data-help'), btn));
		});
		if (closeBtn) closeBtn.addEventListener('click', closeHelp);
		if (okBtn) okBtn.addEventListener('click', closeHelp);
		layer.addEventListener('click', (e) => { if (e.target === layer) closeHelp(); });
		document.addEventListener('keydown', (e) => {
			if (layer.hidden) return;
			if (e.key === 'Escape') {
				e.preventDefault();
				closeHelp();
				return;
			}
			if (e.key === 'Tab' && dialog) {
				const items = Array.from(dialog.querySelectorAll('button:not([disabled])')).filter((el) => !el.hidden && el.getClientRects().length);
				if (!items.length) return;
				const first = items[0], last = items[items.length - 1];
				const active = document.activeElement;
				if (e.shiftKey && (active === first || !dialog.contains(active))) {
					e.preventDefault(); last.focus();
				} else if (!e.shiftKey && (active === last || !dialog.contains(active))) {
					e.preventDefault(); first.focus();
				}
			}
		});
		window.addEventListener('resize', () => { if (!layer.hidden) positionHelp(); });
	}


	function fillMenu(id, items, selected, withAuto) {
		const m = byId(id);
		if (!m) return;
		const popup = m.querySelector('menupopup') || m.appendChild(document.createElementNS('http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul', 'menupopup'));
		popup.replaceChildren();
		const add = (value, label) => {
			const it = document.createElementNS('http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul', 'menuitem');
			it.setAttribute('value', value);
			it.setAttribute('label', label);
			popup.appendChild(it);
		};
		if (withAuto) add(AUTO_LANG, '自动检测（推荐）');
		for (const it of items) add(it.value, it.label);
		m.value = selected || '';
	}

	/* ---------- UI 联动 ---------- */
	let cfg = null;
	let initialized = false;
	let retries = 0;

	// 与 bootstrap.js 的 resolveAiEndpoint 保持一致：完整端点原样用，Base URL 才补 /chat/completions
	function resolvedEndpoint(raw) {
		const base = String(raw || '').trim().replace(/\/+$/, '');
		if (!base) return null;
		if (/\/chat\/completions$/i.test(base)) return { url: base, mode: 'chat' };
		if (/\/responses$/i.test(base)) return { url: base, mode: 'responses' };
		return { url: base + '/chat/completions', mode: 'chat' };
	}

	function endpointSummary() {
		const r = resolvedEndpoint(inputVal('zbt-ai-base'));
		if (!r) return '（尚未填写接口地址）';
		return r.url + ' · ' + (r.mode === 'responses' ? 'Responses 接口，原样使用' : 'Chat Completions 接口');
	}

	function updateEndpoint() {
		const el = byId('zbt-ai-endpoint');
		if (!el) return;
		const r = resolvedEndpoint(inputVal('zbt-ai-base'));
		if (!r) { setText(el, '填 Base URL 自动补 /chat/completions，也可直接填完整端点。'); return; }
		const kind = r.mode === 'responses' ? 'Responses 接口，原样使用' : 'Chat Completions 接口';
		setText(el, r.url + ' · ' + kind);
	}

	/* ---------- 官方 API 文档入口 ---------- */
	function currentAiPreset() {
		return (cfg && AI_PRESETS[cfg.ai.provider]) || AI_PRESETS.custom;
	}
	function updateAiDocButton() {
		const btn = byId('zbt-ai-doc');
		if (!btn) return;
		const p = currentAiPreset();
		const url = (p && p.doc) || '';
		btn.hidden = !url;
		if (url) {
			const tip = '打开 ' + (p.label || '该服务商') + ' 官方 API 配置文档\n' + url;
			btn.title = tip;
			btn.setAttribute('aria-label', tip);
		} else {
			btn.removeAttribute('title');
			btn.removeAttribute('aria-label');
		}
	}
	function openAiDoc() {
		const p = currentAiPreset();
		const url = (p && p.doc) || '';
		if (!url) {
			setStatus('「' + (p.label || '自定义') + '」没有内置文档入口，请访问该服务商官网查看 API 配置。', true);
			return;
		}
		try {
			const Z = (typeof Zotero !== 'undefined' && Zotero) || (window && window.Zotero) || null;
			if (Z && typeof Z.launchURL === 'function') {
				Z.launchURL(url);
				setStatus('✓ 已打开 ' + (p.label || '') + ' 官方文档', false);
				return;
			}
		} catch (e) {}
		try {
			window.open(url, '_blank', 'noopener');
			setStatus('✓ 已打开 ' + (p.label || '') + ' 官方文档', false);
		} catch (e) {
			setStatus('打开文档失败，请手动访问：' + url, true);
		}
	}

	async function testAiConnectionUI() {
		const btn = byId('zbt-ai-test');
		const st = byId('zbt-ai-test-state');
		if (!btn || !st) return;
		try { collectFromUI(); } catch (e) {}
		const br = bridge();
		if (!br || typeof br.testAi !== 'function') {
			st.className = 'zbt-teststate is-error';
			st.textContent = '⚠ 当前环境不支持测试连接';
			return;
		}
		const originalLabel = btn.textContent;
		btn.disabled = true;
		btn.textContent = '测试中…';
		st.className = 'zbt-teststate';
		st.textContent = '正在连接…';
		st.title = '';
		try {
			const res = await br.testAi(JSON.parse(JSON.stringify(cfg)));
			if (res && res.ok) {
				st.className = 'zbt-teststate is-ok';
				st.textContent = '✓ 连接成功' + (res.ms ? ' · ' + (res.ms / 1000).toFixed(1) + ' 秒' : '');
				st.title = res.text ? '回复：' + res.text : '';
			} else {
				const msg = String((res && res.error) || '连接失败').replace(/\s+/g, ' ').trim();
				st.className = 'zbt-teststate is-error';
				st.textContent = '✕ ' + (msg.length > 280 ? msg.slice(0, 280) + '…' : msg);
				st.title = msg;
			}
		} catch (e) {
			st.className = 'zbt-teststate is-error';
			st.textContent = '✕ ' + String((e && e.message) || e);
		} finally {
			btn.disabled = false;
			btn.textContent = originalLabel;
		}
	}

	function syncDictProviderUI() {
		const v = cfg.dict.provider;
		const box = byId('zbt-dict-box');
		if (box) { box.hidden = (v === 'off'); box.collapsed = (v === 'off'); }
		const p = DICT_PRESETS[v] || null;
		const setRow = (id, show) => { const el = byId(id); if (el) { el.hidden = !show; el.collapsed = !show; } };
		const needsGateway = !p || !p.url;            // 无内置接口（自定义/剑桥/百度/欧路/ECDICT）
		const builtin = !!(p && p.url);
		if (v === 'off') return;
		// 只有“自定义/需网关”才显示 URL/路径/语言/请求头
		setRow('dict-url-row', !builtin);
		setRow('dict-path-row', v === 'custom');
		setRow('dict-lang-row', v === 'custom');
		setRow('dict-headers-row', v === 'custom');
		// Key：内置接口按需显示；需网关项允许填 Key 与 URL
		setRow('dict-key-row', (p && p.key) || !builtin);
		if (p && !needsGateway) { byId('zbt-dict-url').value = p.url; }
		if (v === 'custom') { byId('zbt-dict-path').value = cfg.dict.path || ''; }
		byId('zbt-dict-lang').value = (p && p.lang) || 'zh';
		byId('zbt-dict-key').value = (cfg.dict.keys || {})[v] || '';
		const hint = byId('zbt-dict-hint');
		if (hint) {
			if (v === 'off') setText(hint, '单词将直接使用 AI 翻译。');
			else if (builtin && p && !p.key) setText(hint, '');
			else if (builtin && p && p.key) setText(hint, '已内置接口：在上方粘贴该平台的 API Key 即可。');
			else setText(hint, '未内置接口：填写接入地址（可自建网关/代理，{word}=单词、{key}=Key），需要 Key 的平台再填 Key。');
		}
	}

	const FIELDS_FALLBACK = [
		['question', '科学问题'], ['hypothesis', '假设'], ['basis', '假设依据'], ['novelty', '创新点'],
		['design', '实验设计'], ['iv', '自变量'], ['dv', '因变量'], ['cv', '无关变量'],
		['subjects', '被试'], ['materials', '材料'], ['method', '实验方法'], ['stats', '统计方法'],
		['results', '主要结果'], ['limitation', '研究不足'], ['future', '未来研究方向'], ['conclusion', '结论']
	];
	const DEFAULT_FIELDS = ['design', 'iv', 'dv', 'cv'];
	function fieldPresets() {
		try {
			if (typeof Zotero !== 'undefined' && Array.isArray(Zotero.__zbtReadPresets) && Zotero.__zbtReadPresets.length) return Zotero.__zbtReadPresets;
		} catch (e) {}
		return FIELDS_FALLBACK;
	}
	function parseCustomFields(raw) {
		const seen = new Set();
		return String(raw || '').split(/\r?\n/).map((x) => x.trim()).filter((x) => {
			if (!x || seen.has(x)) return false;
			seen.add(x);
			return true;
		}).slice(0, 12);
	}
	function hideFieldTip() {
		const tip = byId('zbt-field-tip');
		if (tip) tip.hidden = true;
	}
	function showFieldTip(anchor, text) {
		const tip = byId('zbt-field-tip');
		if (!tip || !anchor) return;
		tip.textContent = text;
		tip.hidden = false;
		try {
			const r = anchor.getBoundingClientRect();
			const vw = window.innerWidth || document.documentElement.clientWidth || 0;
			const vh = window.innerHeight || document.documentElement.clientHeight || 0;
			const tw = tip.offsetWidth || 0;
			const th = tip.offsetHeight || 0;
			let left = r.left + r.width / 2 - tw / 2;
			left = Math.max(8, Math.min(left, Math.max(8, vw - tw - 8)));
			let top = r.bottom + 6;
			if (top + th > vh - 8) top = Math.max(8, r.top - th - 6);
			tip.style.left = left + 'px';
			tip.style.top = top + 'px';
		} catch (e) {}
	}
	function readOrderFromCfg(cfg) {
		const r = (cfg && cfg.read) || {};
		const rawFields = (Array.isArray(r.fields) && r.fields.length) ? r.fields : DEFAULT_FIELDS;
		const fields = [...new Set(rawFields.filter(k => k))];
		const extras = parseCustomFields(r.extras);
		const selectedCustom = Array.isArray(r.extrasSelected) ? new Set(r.extrasSelected.map(String)) : null;
		const customs = selectedCustom ? extras.filter(n => selectedCustom.has(n)) : extras.slice();
		const valid = new Set(fields.concat(customs.map(n => 'x:' + n)));
		let order = Array.isArray(r.order) ? r.order.map(String).filter(id => valid.has(id)) : [];
		order = [...new Set(order)];
		const legacy = [];
		for (const k of ['design', 'iv', 'dv', 'cv']) if (fields.indexOf(k) >= 0) legacy.push(k);
		fields.forEach(k => { if (['design', 'iv', 'dv', 'cv'].indexOf(k) < 0) legacy.push(k); });
		customs.forEach(n => legacy.push('x:' + n));
		legacy.forEach(id => { if (order.indexOf(id) < 0) order.push(id); });
		return order;
	}
	function fieldPresetIndex(id) {
		const list = fieldPresets();
		for (let i = 0; i < list.length; i++) if (list[i][0] === id) return i;
		return 9999;
	}
	function reorderFieldChoices(box, preferred) {
		if (!box) return;
		const cards = Array.from(box.querySelectorAll('.zbt-field'));
		const on = cards.filter(el => el.classList.contains('is-on'));
		const off = cards.filter(el => !el.classList.contains('is-on'));
		if (Array.isArray(preferred) && preferred.length) {
			const pos = new Map(preferred.map((id, i) => [id, i]));
			const rank = (el) => {
				const id = el.getAttribute('data-field-id') || '';
				return pos.has(id) ? pos.get(id) : 9999;
			};
			on.sort((a, b) => rank(a) - rank(b));
		}
		off.sort((a, b) => {
			const ac = a.classList.contains('zbt-field-custom');
			const bc = b.classList.contains('zbt-field-custom');
			if (ac !== bc) return ac ? 1 : -1;
			if (!ac) return fieldPresetIndex(a.getAttribute('data-field-id')) - fieldPresetIndex(b.getAttribute('data-field-id'));
			return (parseInt(a.getAttribute('data-created'), 10) || 0) - (parseInt(b.getAttribute('data-created'), 10) || 0);
		});
		[...on, ...off].forEach(el => box.appendChild(el));
		on.forEach((el, i) => el.setAttribute('data-order', String(i + 1)));
		off.forEach(el => el.removeAttribute('data-order'));
	}
	function appendCustomFieldCard(box, name, selected, created) {
		const label = String(name || '').trim();
		if (!box || !label) return null;
		const item = document.createElementNS('http://www.w3.org/1999/xhtml', 'div');
		const on = selected !== false;
		item.className = 'zbt-field zbt-field-custom' + (on ? ' is-on' : '');
		item.setAttribute('data-name', label);
		item.setAttribute('data-field-id', 'x:' + label);
		item.setAttribute('data-created', String(created == null ? 0 : created));
		item.setAttribute('role', 'checkbox');
		item.setAttribute('aria-checked', on ? 'true' : 'false');
		item.tabIndex = 0;
		const sp = document.createElementNS('http://www.w3.org/1999/xhtml', 'span');
		sp.className = 'zbt-field-custom-t';
		sp.textContent = label;
		const del = document.createElementNS('http://www.w3.org/1999/xhtml', 'button');
		del.type = 'button';
		del.className = 'zbt-field-del';
		del.title = '删除自定义字段';
		del.setAttribute('aria-label', '删除自定义字段：' + label);
		let tipTimer = 0;
		const hideTip = () => { clearTimeout(tipTimer); tipTimer = 0; hideFieldTip(); };
		del.addEventListener('click', (e) => {
			e.preventDefault(); e.stopPropagation();
			hideTip();
			item.remove();
			reorderFieldChoices(box);
			persist();
		});
		const showTipIfTruncated = () => {
			clearTimeout(tipTimer);
			tipTimer = setTimeout(() => {
				if (!item.parentNode) return;
				if (sp.scrollWidth > sp.clientWidth + 1) showFieldTip(item, label);
			}, 1000);
		};
		item.addEventListener('mouseenter', showTipIfTruncated);
		item.addEventListener('mouseleave', hideTip);
		item.addEventListener('focus', (e) => { if (e.target === item) showTipIfTruncated(); });
		item.addEventListener('blur', (e) => { if (e.target === item) hideTip(); });
		const toggleCustom = () => {
			const on2 = !item.classList.contains('is-on');
			item.classList.toggle('is-on', on2);
			item.setAttribute('aria-checked', on2 ? 'true' : 'false');
			reorderFieldChoices(box);
			persist();
		};
		item.addEventListener('click', (e) => {
			if (e.target && e.target.closest && e.target.closest('.zbt-field-del')) return;
			toggleCustom();
		});
		item.addEventListener('keydown', (e) => {
			if (e.target !== item) return;
			if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggleCustom(); }
		});
		item.appendChild(sp);
		item.appendChild(del);
		box.appendChild(item);
		return item;
	}
	function buildFieldChoices(cfg) {
		const box = byId('zbt-read-fields');
		if (!box) return;
		const chosen = new Set((cfg.read && Array.isArray(cfg.read.fields) && cfg.read.fields.length) ? cfg.read.fields : DEFAULT_FIELDS);
		box.replaceChildren();
		for (const [key, label] of fieldPresets()) {
			const wrap = document.createElementNS('http://www.w3.org/1999/xhtml', 'label');
			wrap.className = 'zbt-field' + (chosen.has(key) ? ' is-on' : '');
			wrap.setAttribute('data-field-id', key);
			const cb = document.createElementNS('http://www.w3.org/1999/xhtml', 'input');
			cb.type = 'checkbox';
			cb.setAttribute('data-key', key);
			cb.checked = chosen.has(key);
			cb.addEventListener('change', () => { wrap.classList.toggle('is-on', cb.checked); reorderFieldChoices(box); persist(); });
			const sp = document.createElementNS('http://www.w3.org/1999/xhtml', 'span');
			sp.textContent = label;
			wrap.appendChild(cb);
			wrap.appendChild(sp);
			box.appendChild(wrap);
		}
		const customNames = parseCustomFields(cfg.read && cfg.read.extras);
		const selectedCustom = cfg.read && Array.isArray(cfg.read.extrasSelected) ? new Set(cfg.read.extrasSelected) : null;
		customNames.forEach((name, i) => appendCustomFieldCard(box, name, selectedCustom ? selectedCustom.has(name) : true, i));
		reorderFieldChoices(box, readOrderFromCfg(cfg));
	}

	function collectFromUI() {
		cfg.ai.provider = menu('zbt-ai-provider') || cfg.ai.provider;
		cfg.ai.base = inputVal('zbt-ai-base');
		cfg.ai.model = inputVal('zbt-ai-model');
		cfg.ai.source = menu('zbt-ai-source') || AUTO_LANG;
		cfg.ai.target = menu('zbt-ai-target') || '中文';
		cfg.ai.thinking = thinkValue() || 'off';
		if (byId('zbt-ui-display')) {
			if (!cfg.ui || typeof cfg.ui !== 'object') cfg.ui = {};
			cfg.ui.display = displayValue();
		}
		const wlBox = byId('zbt-ui-wordlink');
		if (wlBox) {
			if (!cfg.ui || typeof cfg.ui !== 'object') cfg.ui = {};
			cfg.ui.wordLink = !!wlBox.checked;
		}
		if (!cfg.ui || typeof cfg.ui !== 'object') cfg.ui = {};
		const sideVals = pageValues('zbt-side-pages');
		if (sideVals && sideVals.length) cfg.ui.sidePages = normalizePages(sideVals, SIDE_PAGE_KEYS, true);
		const popupVals = pageValues('zbt-popup-pages');
		if (popupVals) cfg.ui.popupPages = normalizePages(popupVals, POPUP_PAGE_KEYS, false);
		cfg.ui.collapsedPanels = collapsedPanelKeys();
		cfg.ui.panelDefaultVersion = PANEL_DEFAULT_VERSION;
		cfg.ai.prompt = inputVal('zbt-ai-prompt');
		if (!cfg.read) cfg.read = { extras: '' };
		const fbox = byId('zbt-read-fields');
		const customNames = [];
		const customSelected = [];
		let fieldOrder = [];
		if (fbox) {
			const customCards = [];
			fbox.querySelectorAll('.zbt-field').forEach((el) => {
				const custom = el.classList.contains('zbt-field-custom');
				let id = '';
				if (custom) {
					const n = el.getAttribute('data-name') || '';
					if (n) {
						id = 'x:' + n;
						customCards.push({ name: n, created: parseInt(el.getAttribute('data-created'), 10) || 0 });
					}
				} else {
					const input = el.querySelector('input[type=checkbox]');
					id = input ? (input.getAttribute('data-key') || '') : '';
				}
				if (id && el.classList.contains('is-on')) fieldOrder.push(id);
			});
			customCards.sort((a, b) => a.created - b.created);
			customCards.forEach((x) => customNames.push(x.name));
			fieldOrder = fieldOrder.filter((id, i) => fieldOrder.indexOf(id) === i);
			fieldOrder.forEach((id) => { if (id.indexOf('x:') === 0) customSelected.push(id.slice(2)); });
		}
		cfg.read.extras = customNames.slice(0, 12).join('\n');
		cfg.read.extrasSelected = customSelected.slice(0, 12);
		if (fbox) {
			cfg.read.order = fieldOrder.slice(0, 32);
			cfg.read.fields = fieldOrder.filter(id => id.indexOf('x:') !== 0);
		}
		cfg.ai.wordPrompt = inputVal('zbt-ai-wordprompt');
		if (!cfg.ai.keys) cfg.ai.keys = {};
		cfg.ai.keys[cfg.ai.provider] = inputVal('zbt-ai-key').trim();
		cfg.ai.key = cfg.ai.keys[cfg.ai.provider];

		cfg.dict.provider = menu('zbt-dict-provider') || cfg.dict.provider;
		if (cfg.dict.provider !== 'off') {
			cfg.dict.url = inputVal('zbt-dict-url');
			cfg.dict.path = inputVal('zbt-dict-path');
			cfg.dict.lang = menu('zbt-dict-lang') || 'zh';
			cfg.dict.headers = inputVal('zbt-dict-headers');
			if (!cfg.dict.keys) cfg.dict.keys = {};
			cfg.dict.keys[cfg.dict.provider] = inputVal('zbt-dict-key').trim();
		}
		cfg.fav.dir = favDirOfValue(inputVal('zbt-favdir'));
	}

	async function persist() {
		try {
			collectFromUI();
			const json = JSON.stringify(cfg);
			const via = [];
			let ok = false;
			const br = bridge();
			let filePath = br && br.file ? (br.file() || '') : '';
			// 主写本地配置文件；bridge 写入成功后会更新偏好键中的极小修订号以通知主进程。
			if (br && typeof br.writeRaw === 'function') {
				try { if (await br.writeRaw(json)) { ok = true; via.push('本地文件'); } } catch (e) {}
			}
			if (!ok) {
				const b = getBackend();
				if (b) {
					try { b.set(PREF_KEY, json); ok = true; via.push(getBackendName()); } catch (e) {}
				}
			}
			if (ok) {
				// 读回自检：优先确认主配置文件中的服务商与界面一致
				let readback = '';
				try {
					let raw1 = (br && br.readRaw) ? br.readRaw() : '';
					let o = null;
					try { o = raw1 ? JSON.parse(raw1) : null; } catch (e) {}
					if (!o) {
						const b2 = getBackend();
						const raw0 = b2 ? b2.get(PREF_KEY) : '';
						try { o = raw0 ? JSON.parse(raw0) : null; } catch (e) {}
					}
					readback = (o && o.ai && o.ai.provider) || '';
				} catch (e) {}
				setStatus('✓ 已保存', false);
				try {
					const st = byId('zbt-status');
					if (st) st.title = '写入：' + (via.join(' + ') || '?') + ' · 服务商：' + (readback || cfg.ai.provider) + (filePath ? ' · 文件：' + filePath : '');
				} catch (e) {}
				try { clearTimeout(persist._t); } catch (e) {}
				persist._t = setTimeout(() => {
					const st = byId('zbt-status');
					if (st && st.textContent.indexOf('✓') === 0) { setText(st, ''); st.title = ''; }
				}, 4000);
				return true;
			}
			setStatus('⚠ 保存失败：偏好后端与本地文件桥均不可用（' + getBackendName() + '）', true);
			return false;
		} catch (e) {
			setStatus('⚠ 保存异常：' + (e && e.message ? e.message : e), true);
			return false;
		}
	}


	/* 系统目录选择器（Zotero FilePicker：modeGetFolder + returnOK + fp.file） */
	async function pickFavDir() {
		try {
			let folder = null;
			try {
				const { FilePicker } = ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
				const fp = new FilePicker();
				fp.init(window, '选择「译读笔记」保存文件夹', fp.modeGetFolder);
				const rv = await fp.show();
				if (rv === fp.returnOK || rv === fp.returnReplace) folder = fp.file;
			} catch (e) {}
			if (folder) {
				byId('zbt-favdir').value = favFileLabel(folder); // 文本框直接显示 .csv 完整路径
				persist();
				refreshFavPathHint();
			} else {
				setStatus('未选择文件夹（已取消）', true);
			}
		} catch (e) {
			setStatus('打开目录选择器失败：' + (e && e.message ? e.message : e), true);
		}
	}


		const FAV_FILE_NAME = 'zotero-better-translate-favorites.csv';
	const DEFAULT_FAV_PATH = '/Users/zrb/Zotero/zotero-better-translate-favorites.csv';
	/* 文本框显示“收藏列表 .csv 文件完整路径”；按值推导要存储的目录 */
	function favDirOfValue(v) {
		v = String(v || '').trim();
		if (!v) return '';
		const t = v.replace(/[\\/]+$/g, '');
		if (t.endsWith(FAV_FILE_NAME)) {
			const i = Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\'));
			return i > 0 ? t.slice(0, i) : '';
		}
		return t;
	}
	function favFileLabel(dir) {
		dir = String(dir || '').trim().replace(/[\\/]+$/g, '');
		return dir ? dir + '/' + FAV_FILE_NAME : DEFAULT_FAV_PATH;
	}
function currentFavFilePath() {
		try {
			for (const w of [window, window.top]) {
				try { if (w && w.Zotero && w.Zotero.__zbtCfgBridge && typeof w.Zotero.__zbtCfgBridge.file === 'function') { const p = w.Zotero.__zbtCfgBridge.file(); if (p) return p; } } catch (e) {}
			}
		} catch (e) {}
		return '';
	}
	function refreshFavPathHint() {
		const p = currentFavFilePath() || favFileLabel((cfg && cfg.fav && cfg.fav.dir) || '');
		const inp = byId('zbt-favdir');
		if (inp && document.activeElement !== inp) inp.value = p || '';
	}

	function init() {
		if (initialized) return;
		// 等待片段元素真正挂载（面板脚本可能在 DOM 就绪前执行）
		if (!byId('zbt-ai-provider') || !byId('zbt-dict-provider')) {
			if (retries++ < 25) setTimeout(init, 100);
			return;
		}
		initialized = true;
		try {
			cfg = loadSettings();
			if (!getBackend()) setStatus('⚠ 未检测到偏好存储接口（Zotero/Services）。若控件空白请关闭本窗口重新打开。', true);

			fillMenu('zbt-ai-provider',
				Object.keys(AI_PRESETS).map(k => ({ value: k, label: AI_PRESETS[k].label })),
				cfg.ai.provider, false);
			fillMenu('zbt-ai-source', LANGS.map(l => ({ value: l, label: l })), cfg.ai.source, true);
			fillMenu('zbt-ai-target', LANGS.map(l => ({ value: l, label: l })), cfg.ai.target, false);
			setThinkValue(cfg.ai.thinking || 'off');
			setDisplayValue(cfg.ui.display || 'translation');
			setPageValues('zbt-side-pages', cfg.ui.sidePages);
			setPageValues('zbt-popup-pages', cfg.ui.popupPages);
			const wlInit = byId('zbt-ui-wordlink');
			if (wlInit) {
				wlInit.checked = cfg.ui.wordLink !== false;
				const wlWrap = wlInit.closest ? wlInit.closest('.zbt-check') : null;
				if (wlWrap) wlWrap.classList.toggle('is-on', wlInit.checked);
			}
			fillMenu('zbt-dict-provider',
				Object.keys(DICT_PRESETS).map(k => ({ value: k, label: DICT_PRESETS[k].label }))
					.concat([{ value: 'off', label: '关闭（单词也走 AI）' }]),
				cfg.dict.provider, false);

			byId('zbt-ai-base').value = cfg.ai.base;
			byId('zbt-ai-model').value = cfg.ai.model;
			byId('zbt-ai-key').value = cfg.ai.keys[cfg.ai.provider] || '';
			byId('zbt-ai-prompt').value = cfg.ai.prompt || DEFAULT_PROMPT;
			byId('zbt-ai-wordprompt').value = cfg.ai.wordPrompt || DEFAULT_WORD_PROMPT;
			if (!cfg.read) cfg.read = { extras: '' };
			const rex = byId('zbt-read-extras');
			if (rex) rex.value = '';
			buildFieldChoices(cfg);
			byId('zbt-dict-url').value = cfg.dict.url;
			byId('zbt-dict-path').value = cfg.dict.path;
			byId('zbt-dict-lang').value = cfg.dict.lang;
			byId('zbt-dict-headers').value = cfg.dict.headers;
			byId('zbt-dict-key').value = (cfg.dict.keys || {})[cfg.dict.provider] || '';
			byId('zbt-favdir').value = (cfg.fav && cfg.fav.dir) || '';
			refreshFavPathHint();
			updateEndpoint();
			updateAiDocButton();
			syncDictProviderUI();
			initCollapsiblePanels();
			initHelpModal();

			/* 事件绑定：command/select/input/change 全覆盖，确保选择与输入即存 */
			const bindCmd = (id, fn) => {
				const el = byId(id);
				if (!el) return;
				el.addEventListener('command', fn);
				el.addEventListener('select', fn);
			};
			const bindInput = (id, fn) => {
				const el = byId(id);
				if (!el) return;
				el.addEventListener('input', fn);
				el.addEventListener('change', fn);
			};

			bindCmd('zbt-ai-provider', () => {
				cfg.ai.provider = menu('zbt-ai-provider');
				const p = AI_PRESETS[cfg.ai.provider] || AI_PRESETS.custom;
				// 切换服务商时地址与模型必须一起换成该服务商自己的预设，
				// 否则会把上一家的模型名带到新地址上（表现为“地址不对/模型不存在”）。
				cfg.ai.base = p.base;
				cfg.ai.model = p.model || '';
				byId('zbt-ai-base').value = cfg.ai.base;
				byId('zbt-ai-model').value = cfg.ai.model;
				if (!cfg.ai.keys) cfg.ai.keys = {};
				byId('zbt-ai-key').value = cfg.ai.keys[cfg.ai.provider] || '';
				updateEndpoint();
				updateAiDocButton();
				persist();
			});
			for (const id of ['zbt-ai-base', 'zbt-ai-model', 'zbt-ai-key', 'zbt-ai-prompt', 'zbt-ai-wordprompt']) {
				bindInput(id, () => { if (id === 'zbt-ai-base') updateEndpoint(); persist(); });
			}
			const addReadField = () => {
				const input = byId('zbt-read-extras');
				const box = byId('zbt-read-fields');
				if (!input || !box) return;
				const name = String(input.value || '').trim();
				if (!name) { try { input.focus(); } catch (e) {} return; }
				const existing = new Set();
				box.querySelectorAll('.zbt-field-custom').forEach((el) => {
					const n = el.getAttribute('data-name') || '';
					if (n) existing.add(n);
				});
				if (existing.has(name) || fieldPresets().some(([, label]) => label === name)) {
					setStatus('字段已存在：' + name, true);
					return;
				}
				if (existing.size >= 12) { setStatus('最多添加 12 个自定义字段', true); return; }
				let maxCreated = -1;
				box.querySelectorAll('.zbt-field-custom').forEach((el) => {
					const c = parseInt(el.getAttribute('data-created'), 10) || 0;
					if (c > maxCreated) maxCreated = c;
				});
				appendCustomFieldCard(box, name, true, maxCreated + 1);
				reorderFieldChoices(box);
				input.value = '';
				setStatus('已添加字段：' + name, false);
				persist();
				try { input.focus(); } catch (e) {}
			};
			const readAddBtn = byId('zbt-read-add');
			if (readAddBtn) readAddBtn.addEventListener('click', addReadField);
			const readExtraInput = byId('zbt-read-extras');
			if (readExtraInput) readExtraInput.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') { e.preventDefault(); addReadField(); }
				else if (e.key === 'Escape') { readExtraInput.value = ''; }
			});
			for (const id of ['zbt-ai-source', 'zbt-ai-target', 'zbt-dict-lang']) {
				bindCmd(id, persist);
			}
			const thinkBox = byId('zbt-ai-thinking');
			if (thinkBox) {
				thinkBox.addEventListener('change', () => {
					setThinkValue(thinkValue());
					persist();
				});
				thinkBox.addEventListener('click', (e) => {
					const card = e.target.closest && e.target.closest('.zbt-card');
					if (!card) return;
					setThinkValue(card.getAttribute('data-think'));
					persist();
				});
			}
			bindInput('zbt-ui-wordlink', () => {
				const wl = byId('zbt-ui-wordlink');
				const wlWrap = wl && wl.closest ? wl.closest('.zbt-check') : null;
				if (wlWrap) wlWrap.classList.toggle('is-on', !!wl.checked);
				persist();
			});
			const displayBox = byId('zbt-ui-display');
			if (displayBox) {
				displayBox.addEventListener('change', () => {
					setDisplayValue(displayValue());
					persist();
				});
				displayBox.addEventListener('click', (e) => {
					const card = e.target.closest && e.target.closest('.zbt-card');
					if (!card) return;
					setDisplayValue(card.getAttribute('data-display'));
					persist();
				});
			}
			for (const boxId of ['zbt-side-pages', 'zbt-popup-pages']) {
				const box = byId(boxId);
				if (!box) continue;
				box.addEventListener('change', (e) => {
					const cb = e.target && e.target.closest ? e.target.closest('input[type="checkbox"]') : null;
					if (!cb || !box.contains(cb)) return;
					if (boxId === 'zbt-side-pages' && box.querySelectorAll('input[type="checkbox"]:checked').length === 0) {
						cb.checked = true;
						syncPageCard(cb);
						setStatus('右侧侧边栏至少保留一个页面。', true);
						return;
					}
					syncPageCard(cb);
					persist();
				});
			}
			bindCmd('zbt-dict-provider', () => {
				cfg.dict.provider = menu('zbt-dict-provider');
				syncDictProviderUI();
				persist();
			});
			for (const id of ['zbt-dict-url', 'zbt-dict-path', 'zbt-dict-key', 'zbt-dict-headers', 'zbt-favdir']) {
				bindInput(id, persist);
			}
			const favDirEl = byId('zbt-favdir');
			if (favDirEl) favDirEl.addEventListener('input', refreshFavPathHint);
			const favPick = byId('zbt-favpick');
			if (favPick) favPick.addEventListener('click', pickFavDir);
			const favReset = byId('zbt-favreset');
			if (favReset) favReset.addEventListener('click', () => {
				cfg.fav.dir = '';
				byId('zbt-favdir').value = DEFAULT_FAV_PATH;   // 立即回填默认路径
				persist();                                     // 先保存，刷新才能读到新值
				refreshFavPathHint();
				setStatus('已恢复默认位置：' + DEFAULT_FAV_PATH, false);
			});
			const resetBtn = byId('zbt-reset-prompt');
			if (resetBtn) {
				resetBtn.addEventListener('click', () => {
					byId('zbt-ai-prompt').value = DEFAULT_PROMPT;
					byId('zbt-ai-wordprompt').value = DEFAULT_WORD_PROMPT;
					persist();
				});
			}
			const docBtn = byId('zbt-ai-doc');
			if (docBtn) docBtn.addEventListener('click', openAiDoc);
			const testBtn = byId('zbt-ai-test');
			if (testBtn) testBtn.addEventListener('click', testAiConnectionUI);

			// 兜底：文档级捕获任意 zbt-* 控件的输入/选择变化，确保不会漏存
			const catchEvt = (e) => {
				const t = e && e.target;
				if (!t || !t.id) return;
				if (t.id.indexOf('zbt-') !== 0 || t.id === 'zbt-status' || t.id === 'zbt-ai-endpoint' || t.id === 'zbt-ai-test') return;
				persist();
			};
			document.addEventListener('input', catchEvt, true);
			document.addEventListener('change', catchEvt, true);
			try { document.addEventListener('command', catchEvt, true); } catch (e) {}
		} catch (e) {
			initialized = false;
			setStatus('⚠ 面板初始化异常：' + (e && e.message ? e.message : e) + '（请把该行发回开发者）', true);
		}
	}

	// 尽快执行；若面板文档在脚本后挂载，交由 retry 等待
	init();
	try {
		window.addEventListener('load', init);
		document.addEventListener('DOMContentLoaded', init);
	} catch (e) {}
})();
