#!/usr/bin/env node
/**
 * 译读笔记（TransRead Notebook） PDF 译文对照回归测试
 *
 *   node test/pdf-compare.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const code = fs.readFileSync(path.join(SRC, 'bootstrap.js'), 'utf8');
const helper = fs.readFileSync(path.join(SRC, 'pdf_compare_engine.py'), 'utf8');
const build = fs.readFileSync(path.join(ROOT, 'build-xpi.js'), 'utf8');

function load() {
	const sandbox = {
		Services: { prefs: { setCharPref() {}, getCharPref: () => '' } },
		Zotero: { debug() {}, HTTP: null },
		console, XMLHttpRequest: function () {}, PathUtils: {}, IOUtils: {}, Components: {}
	};
	sandbox.globalThis = sandbox;
	return vm.runInNewContext(code + '\n;({ pdfLangCode, pdfEngineBaseUrl, pdfSourceLang, pdfSafeFilename, pdfTextModelFromData, pdfLocateMatch })', sandbox, { filename: 'bootstrap.js' });
}
let pass = 0, fail = 0;
function check(name, actual, expected) {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	if (ok) { pass++; return; }
	fail++;
	console.log(`✗ ${name}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
}
function ok(name, cond, hint) {
	if (cond) { pass++; return; }
	fail++;
	console.log(`✗ ${name}${hint ? '\n    ' + hint : ''}`);
}

const M = load();

/* ---------- 纯函数 ---------- */
check('目标语言中文映射', M.pdfLangCode('中文'), 'zh-CN');
check('目标语言繁体中文映射', M.pdfLangCode('中文(繁体)'), 'zh-TW');
check('目标语言英文映射', M.pdfLangCode('English'), 'en');
check('目标语言代码直通', M.pdfLangCode('de-DE'), 'de-DE');
check('未知语言回退英文', M.pdfLangCode('未知语言'), 'en');
check('完整 chat 端点转换为 OpenAI Base URL', M.pdfEngineBaseUrl('https://api.deepseek.com/chat/completions'), 'https://api.deepseek.com');
check('保留 /v1 前缀', M.pdfEngineBaseUrl('https://api.example.com/v1/'), 'https://api.example.com/v1');
ok('Responses 端点给出明确错误', /Responses/.test((() => { try { M.pdfEngineBaseUrl('https://api.example.com/responses'); return ''; } catch (e) { return e.message; } })()));
check('自动识别中文原文', M.pdfSourceLang('这是一篇关于儿童模仿行为的中文论文。'.repeat(10), 'auto'), 'zh-CN');
check('自动识别英文原文', M.pdfSourceLang('Children imitate irrelevant actions in social contexts. '.repeat(10), 'auto'), 'en');
check('配置的原语言优先', M.pdfSourceLang('English text only here. '.repeat(10), '日本語'), 'ja');
check('文件名过滤非法字符', M.pdfSafeFilename('A/B: C?｜译文.pdf'), 'A_B_ C_｜译文.pdf');

/* ---------- 原文选区与译文对齐 ---------- */
const textModel = M.pdfTextModelFromData({ items: [
	{ t: 'Hello', x: 0.1, y: 0.2, w: 0.2, h: 0.02, eol: true },
	{ t: '世界', x: 0.1, y: 0.25, w: 0.1, h: 0.02, eol: false }
] });
check('文本模型保留换行与字符坐标', [textModel.text, textModel.chars.filter(c => c.box).length], ['Hello\n世界', 7]);
check('对齐片段定位忽略换行与空格差异', JSON.stringify(M.pdfLocateMatch('Hello\n世界 peace', 'Hello世界')), JSON.stringify([0, 7]));
ok('原文选区经原生阅读器触发 AI 对齐并在译文显示蓝色强调',
	/pdfNativeHandleSelection/.test(code) && /aiAlignSelection/.test(code)
	&& /doc\.addEventListener\('mouseup', schedule, true\)/.test(code)
	&& /pdfNativeDrawHighlights/.test(code) && /page\.getTextContent\(\)/.test(code)
	&& /\.tpz-native-hlrect \{[^}]*background:rgba\(64,114,229,\.26\)/.test(code)
	&& /\.tpz-native-hlrect\.is-target \{[^}]*background:rgba\(64,114,229,\.4\)/.test(code));

/* ---------- 弹窗界面与链路 ---------- */
ok('弹窗包含「对照」页签与左右对照面板',
	/class="tpz-tab" data-e="tab-compare"[^>]*>对照<\/button>/.test(code)
	&& /data-e="pane-compare"/.test(code)
	&& /data-e="cmpleft"/.test(code) && /data-e="cmpright"/.test(code)
	&& /原文 PDF/.test(code) && /译文 PDF/.test(code));
ok('对照操作按钮位于「译文 PDF」标题行右侧，对照页不显示篇章名称',
	/<div class="tpz-cmpcolh">\s*<span>译文 PDF<\/span>[\s\S]{0,500}data-e="cmpheadacts"[\s\S]{0,500}data-e="cmpgen"[\s\S]{0,400}data-e="cmpattach"/.test(code)
	&& /\.tpz-ov \.tpz-cmpcolh \{[^}]*display:flex; align-items:center; justify-content:space-between;/.test(code)
	&& !/cmpHeadActs/.test(code)
	&& !/data-e="cmpinfo"/.test(code) && !/class="tpz-cmpbar"/.test(code));
ok('对照面板只保留生成与保存为附件按钮，已移除翻页和独立保存按钮',
	['cmpgen', 'cmpattach', 'cmpwrapL', 'cmpwrapR', 'cmpleft', 'cmpright'].every(k => code.includes('data-e="' + k + '"'))
	&& /data-e="cmpattach"[^>]*>保存为附件<\/button>/.test(code)
	&& !/data-e="(?:cmpsave|cmpprev|cmpnext|cmppage|cmpstatus|cmpleftempty|cmprightempty)"/.test(code)
	&& !/pdfSaveCompareLocal/.test(code) && !/保存译文</.test(code));
ok('对照页直接内嵌完整的 Zotero 原生阅读器',
	/Zotero\.Reader\.openPreview\(itemID, frame\)/.test(code)
	&& /mw\.document\.createXULElement\('browser'\)/.test(code)
	&& /reader\._isReadOnly = \(\) => false/.test(code)
	&& /preview: false/.test(code)
	&& /reader\._sidebarOpen = false/.test(code)
	&& /toggleSidebar\(false\)/.test(code)
	&& /_tpzCompareEmbedded/.test(code));
ok('左右原生阅读器同步翻页',
	/pdfNativeOnPageChange/.test(code) && /updateviewarea/.test(code) && /pdfNativeGoToPage/.test(code)
	&& /pdfNativeEnsurePage/.test(code));
ok('对照页不再限制 PDF 绘制像素比', !/Math\.min\(1\.5, window\.devicePixelRatio/.test(code) && /page\.getTextContent\(\)/.test(code));
ok('原生阅读器把批注工具收拢为一个图标按钮并通过列表调用',
	/function pdfNativeSetupToolGroup/.test(code)
	&& /\.center\.tools \.toolbar-button\.highlight,/.test(code)
	&& /display:none !important/.test(code)
	&& /trigger\.setAttribute\('title', '批注工具'\)/.test(code)
	&& /trigger\.setAttribute\('aria-haspopup', 'menu'\)/.test(code)
	&& /menu\.setAttribute\('role', 'menu'\)/.test(code)
	&& /TOOLS = \[[\s\S]{0,400}\['highlight', '高亮'\][\s\S]{0,500}\['ink', '手写绘图'\]/.test(code)
	&& /const native = nativeBtn\(key\);\n\s*if \(native\) native\.click\(\);/.test(code)
	&& /trigger\.innerHTML = defaultIcon;/.test(code)
	&& /\.toolbar \{ height:28\.7px !important; min-height:28\.7px !important; padding-inline:5\.6px 2\.8px; \}/.test(code)
	&& /\.toolbar \.start, \.toolbar \.center, \.toolbar \.end \{ zoom:0\.7; \}/.test(code)
	&& /#split-view, \.split-view \{ top:28\.7px !important; \}/.test(code)
	&& /viewerDoc\.addEventListener\('pointerdown', onViewerInteract, true\)/.test(code)
	&& /pdfNativeSetupToolGroup\(st, side, reader\)/.test(code));
ok('对照页移除常驻提示性文字',
	!/点击「生成译文」按原版式翻译整篇 PDF/.test(code) && !/尚未生成译文/.test(code)
	&& !/译文已生成，可保存或添加为附件/.test(code) && !/正在加载原文 PDF…/.test(code) && !/译文已生成 · 已添加附件/.test(code));
ok('左右两栏为等宽并排布局', /\.tpz-ov \.tpz-cmpview \{[^}]*display:grid; grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)/.test(code));
ok('进入对照页自动最大化并加载 PDF', /if \(name === 'compare'\) \{[\s\S]{0,300}pdfEnsureCompareView\(st\)/.test(code));
ok('已生成译文自动挂载为 Zotero 附件并打开原生阅读器', /pdfFindTranslationAttachment\(it, cmp\.title\)/.test(code) && /cmp\.transAttachmentID = trans\.id/.test(code));
ok('调用本地 BabelDOC 排版引擎', /pdf_compare_engine\.py/.test(code) && /Zotero\.Utilities\.Internal\.exec\(python, \[helperPath, '--request', reqPath\]\)/.test(code));
ok('「生成/重新生成」将译文导入 Zotero 存储并挂到当前文献', /Zotero\.Attachments\.importFromFile\(opts\)/.test(code) && /parentItemID/.test(code) && /pdfImportTranslationAttachment\(st, status\.result\)/.test(code) && /译文已自动保存为 Zotero 附件/.test(code) && !/pdfSaveCompareLocal/.test(code));
ok('重新生成只替换无批注的旧译文，保留有批注的版本', /oldHadAnnotations/.test(code) && /oldItem\.eraseTx\(\)/.test(code) && /oldHadAnnotations \? '译文已生成；旧译文有批注，已保留'/.test(code));
ok('API Key 通过受限临时请求与配置文件传递', /IOUtils\.setPermissions\(reqPath, 0o600\)/.test(code) && !/--openai-api-key/.test(code) && /openai-api-key = /.test(helper) && /str\(cfg_path\)/.test(helper));
ok('对照页状态按当前文献重置', /pdfDisposeCompare\(st\._cmp\)/.test(code) && /st\._cmp = pdfNewCompareState\(st\)/.test(code));

/* ---------- 引擎脚本 ---------- */
ok('引擎脚本以 OpenAI 兼容接口调用 BabelDOC',
	/"-m", "babeldoc\.main"/.test(helper) && /--openai/.test(helper) && /openai-base-url = /.test(helper) && /--openai-model/.test(helper));
ok('引擎只生成单语译文并跳过词表抽取',
	/--no-dual/.test(helper) && /--no-auto-extract-glossary/.test(helper) && /openai-base-url = /.test(helper) && /--openai-model/.test(helper) && /--lang-out/.test(helper));
ok('引擎读取后删除含密钥的请求文件', /req_path\.unlink\(\)/.test(helper) && /req\.get\("apiKey"\)/.test(helper) && !/"state": "running", "stage": "[^"]*apiKey/.test(helper));
ok('引擎脚本写入进度与最终文件路径', /write_status\(status_path/.test(helper) && /"state": "done"/.test(helper) && /"state": "error"/.test(helper));

/* ---------- 打包 ---------- */
ok('发布包包含 PDF 对照引擎脚本', /'pdf_compare_engine\.py'/.test(build) && /STATIC_FILES/.test(build) && /ZIP_FILES/.test(build));

console.log(`\nPDF 译文对照测试：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
