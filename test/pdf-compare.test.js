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
	return vm.runInNewContext(code + '\n;({ pdfLangCode, pdfEngineBaseUrl, pdfSourceLang, pdfSafeFilename, pdfTextModelFromData, pdfLocateMatch, pdfLocalAlignSelection, pdfNativeClearCompareSelection })', sandbox, { filename: 'bootstrap.js' });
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
function makeLineModel(lines) {
	let text = '', chars = [];
	for (const l of lines) {
		const h = l.h || 0.013, cw = l.cw || 0.01, x = l.x == null ? 0.05 : l.x;
		for (let i = 0; i < l.t.length; i++) {
			chars.push({ ch: l.t[i], box: { x: x + i * cw, y: l.y, w: cw, h } });
			text += l.t[i];
		}
		chars.push({ ch: '\n', box: null });
		text += '\n';
	}
	return { text, chars };
}
const alignSrc = makeLineModel([
	{ t: 'Review', y: 0.10, h: 0.018 },
	{ t: 'A dual-process perspective', y: 0.135, h: 0.022 },
	{ t: 'First sentence here. Second sentence follows.', y: 0.20 },
	{ t: 'Another paragraph has one sentence.', y: 0.26 }
]);
const alignDst = makeLineModel([
	{ t: '综述', y: 0.10, h: 0.018 },
	{ t: '双过程视角', y: 0.135, h: 0.022 },
	{ t: '第一句话。第二句话在这里。', y: 0.20 },
	{ t: '另一段只有一句话。', y: 0.26 }
]);
const alignSrcTitle = M.pdfLocateMatch(alignSrc.text, 'A dual-process perspective');
const alignDstTitle = M.pdfLocateMatch(alignDst.text, '双过程视角');
const alignSrcSecond = M.pdfLocateMatch(alignSrc.text, 'Second sentence follows.');
const alignSrcPara = M.pdfLocateMatch(alignSrc.text, 'First sentence here. Second sentence follows.');
const alignDstRange = (s, e) => alignDst.text.slice(s, e + 1).replace(/\s+/g, '');
check('本地对齐：选择原文标题映射到译文标题',
	alignDstRange(...M.pdfLocalAlignSelection(alignSrc, alignSrcTitle[0], alignSrcTitle[1], alignDst)), '双过程视角');
check('本地对齐：选择译文标题映射回原文标题',
	(() => { const r = M.pdfLocalAlignSelection(alignDst, alignDstTitle[0], alignDstTitle[1], alignSrc); return alignSrc.text.slice(r[0], r[1] + 1).replace(/\s+/g, ''); })(), 'Adual-processperspective');
check('本地对齐：同段落按句序映射到对应译文句',
	alignDstRange(...M.pdfLocalAlignSelection(alignSrc, alignSrcSecond[0], alignSrcSecond[1], alignDst)), '第二句话在这里。');
check('本地对齐：整段选择映射整段译文',
	alignDstRange(...M.pdfLocalAlignSelection(alignSrc, alignSrcPara[0], alignSrcPara[1], alignDst)), '第一句话。第二句话在这里。');
const perfStart = process.hrtime.bigint();
for (let i = 0; i < 500; i++) M.pdfLocalAlignSelection(alignSrc, alignSrcTitle[0], alignSrcTitle[1], alignDst);
const perfMs = Number(process.hrtime.bigint() - perfStart) / 1e6 / 500;
ok('本地选区对齐平均耗时低于 8.7ms（旧版 AI 路径实测 870ms）', perfMs < 8.7, 'avg=' + perfMs.toFixed(3) + 'ms');
ok('原文选区使用本地即时对齐并在译文显示蓝色强调',
	/pdfNativeHandleSelection/.test(code) && /pdfLocalAlignSelection/.test(code)
	&& /pdfNativeReadyPageTextModel/.test(code) && /pdfPrefetchNativePage/.test(code)
	&& !/aiAlignSelection/.test(code)
	&& /doc\.addEventListener\('mouseup', schedule, true\)/.test(code)
	&& /pdfNativeDrawHighlights/.test(code) && /page\.getTextContent\(\)/.test(code)
	&& /\.tpz-native-hlrect \{[^}]*background:rgba\(64,114,229,\.26\)/.test(code)
	&& /\.tpz-native-hlrect\.is-target \{[^}]*background:rgba\(64,114,229,\.4\)/.test(code));

/* ---------- 弹窗界面与链路 ---------- */
ok('弹窗包含「对照」页签与左右对照面板',
	/class="tpz-tab" data-e="tab-compare"[^>]*>对照<\/button>/.test(code)
	&& /data-e="pane-compare"/.test(code)
	&& /data-e="cmpleft"/.test(code) && /data-e="cmpright"/.test(code)
	&& /data-e="cmpgen"/.test(code) && /data-e="cmpattach"/.test(code) && /data-e="cmphistory"/.test(code));
ok('对照操作按钮移到弹窗顶部工具栏，PDF 标题行与原生工具栏合并',
	/<div class="tpz-headtools">[\s\S]{0,900}data-e="cmpheadacts"[\s\S]{0,500}data-e="cmpgen"[\s\S]{0,400}data-e="cmpattach"[\s\S]{0,400}data-e="cmphistory"/.test(code)
	&& /if \(st\.cmpHeadActs\) st\.cmpHeadActs\.hidden = name !== 'compare';/.test(code)
	&& !/data-e="cmpinfo"/.test(code) && !/class="tpz-cmpbar"/.test(code)
	&& !/\.tpz-cmpcolh/.test(code) && !/data-e="cmpcloseL"/.test(code)
	&& !/<span>原文 PDF<\/span>/.test(code) && !/<span>译文 PDF<\/span>/.test(code));
ok('重新生成、已保存为附件、历史译文三个按钮尺寸一致',
	/\.tpz-ov \.tpz-cmpheadacts \.tpz-cmpbtn \{[^}]*width:calc\(var\(--tpz-fs, 13\.5px\) \* 6\.25 - 0\.375px\); flex:0 0 auto;/.test(code));
ok('对照面板保留生成、保存附件与历史译文按钮，已移除翻页和独立保存按钮',
	['cmpgen', 'cmpattach', 'cmphistory', 'cmpwrapL', 'cmpwrapR', 'cmpleft', 'cmpright'].every(k => code.includes('data-e="' + k + '"'))
	&& /data-e="cmpattach"[^>]*>保存为附件<\/button>/.test(code)
	&& /data-e="cmphistory"[^>]*>历史译文<\/button>/.test(code)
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
ok('对照页原生阅读器启用 Zotero 阅读模式（SDT）',
	/if \(baseProto && typeof baseProto\._createGetSDTPack === 'function'\)/.test(code)
	&& /this\._isTransient = \(\) => false;/.test(code)
	&& /baseProto\._createGetSDTPack\.call\(this, targetWindow\)/.test(code)
	&& /this\._isTransient = oldTransient;/.test(code));
ok('左右原生阅读器同步翻页',
	/pdfNativeOnPageChange/.test(code) && /updateviewarea/.test(code) && /pdfNativeGoToPage/.test(code)
	&& /pdfNativeEnsurePage/.test(code));
ok('对照页不再限制 PDF 绘制像素比', !/Math\.min\(1\.5, window\.devicePixelRatio/.test(code) && /page\.getTextContent\(\)/.test(code));
ok('原生阅读器恢复独立批注按钮，仅保留 70% 工具栏尺寸',
	/function pdfNativeCompactToolbar/.test(code)
	&& !/pdfNativeSetupToolGroup/.test(code)
	&& !/tpz-anno-group/.test(code)
	&& /\.toolbar \{ position:relative; height:28\.7px !important; min-height:28\.7px !important; padding-inline:5\.6px 52px; \}/.test(code)
	&& /\.toolbar \.start, \.toolbar \.center, \.toolbar \.end \{ zoom:0\.7; \}/.test(code)
	&& /#split-view, \.split-view \{ top:28\.7px !important; \}/.test(code)
	&& /pdfNativeCompactToolbar\(reader\)/.test(code)
	&& /pdfNativeInjectCompareControls\(st, side, reader\)/.test(code));
ok('关闭/最小化按钮直接注入原生工具栏右侧，与阅读器菜单共用一行',
	/function pdfNativeInjectCompareControls/.test(code)
	&& /const uiWin = reader && reader\._iframeWindow;/.test(code)
	&& /const doc = uiWin && uiWin\.document;/.test(code)
	&& /const toolbar = doc && doc\.querySelector\('\.toolbar'\);/.test(code)
	&& /pdfNativeInjectCompareControls\(st, side, reader, \(attempt \|\| 0\) \+ 1\)/.test(code)
	&& /toolbar\.appendChild\(box\)/.test(code)
	&& /\.tpz-cmp-native-btns \{ position:absolute; right:5px; top:50%;/.test(code)
	&& /\.tpz-cmp-native-btn \{[^}]*width:19\.6px; height:19\.6px;/.test(code)
	&& /\.tpz-cmp-native-btn \{[^}]*border-radius:3\.5px/.test(code)
	&& /box\.appendChild\(minBtn\);[\s\S]{0,80}box\.appendChild\(closeBtn\);/.test(code));
ok('点击 Zotero 主窗口中的其它页面时关闭翻译弹窗',
	/function addOutsideClosers/.test(code)
	&& /const chromeCloser = \(e\) =>/.test(code)
	&& /readerForDocument\(st\.doc\)/.test(code)
	&& /const readerTabId = \(reader\._tabContainer && reader\._tabContainer\.id\) \|\| reader\.tabID;/.test(code)
	&& /const readerHost = readerTabId \? mainDoc\.getElementById\(readerTabId\) : null;/.test(code)
	&& /mainDoc\.addEventListener\('mousedown', chromeCloser, true\)/.test(code)
	&& /mainDoc\.addEventListener\('pointerdown', chromeCloser, true\)/.test(code)
	&& /if \(readerHost && path\.indexOf\(readerHost\) >= 0\) return;/.test(code)
	&& /frame\.setAttribute\('data-tpz-compare', side === 'L' \? 'orig' : 'trans'\)/.test(code)
	&& /node\.getAttribute\('data-tpz-compare'\)/.test(code)
	&& !/target\.contentWindow/.test(code));
ok('原文和译文 PDF 默认按页面宽度显示',
	/reader\._open\(\{ state: \{ pageIndex: 0, scale: 'page-width'/.test(code)
	&& /viewer\.currentScaleValue = 'page-width'/.test(code)
	&& !/currentScaleValue = 'page-height'/.test(code));
ok('「历史译文」按钮位于「已保存为附件」右侧，可列出并打开已有译文',
	/data-e="cmpattach"[\s\S]{0,600}data-e="cmphistory"/.test(code)
	&& /pdfFindTranslationAttachments/.test(code)
	&& /pdfOpenHistoryMenu/.test(code) && /pdfSwitchTranslation/.test(code)
	&& /tpz-histmenu/.test(code) && /最新/.test(code));
ok('历史译文按修改时间倒序排列，默认读取最新有效译文',
	/dateModified/.test(code) && /list\.sort\(/.test(code)
	&& /for \(const candidate of cmp\.translations\)/.test(code));
ok('原文和译文页面左上角提供圆角关闭与最小化按钮',
	/const closeBtn = make\('close', side === 'L' \? '关闭原文页面' : '关闭译文页面', '✕'\)/.test(code)
	&& /const minBtn = make\('min', side === 'L' \? '最小化原文页面' : '最小化译文页面', '－'\)/.test(code)
	&& /closeBtn\.addEventListener\('click', stop\(\(\) => pdfCloseCompareSide\(st, side\)\)\)/.test(code)
	&& /minBtn\.addEventListener\('click', stop\(\(\) => pdfMinimizeCompareSide\(st, side\)\)\)/.test(code)
	&& /\.tpz-ov \.tpz-cmpcol\[hidden\] \{ display:none !important; \}/.test(code)
	&& /pdfCloseCompareSide/.test(code) && /pdfMinimizeCompareSide/.test(code));
ok('顶部新增恢复按钮，可恢复最小化或关闭的页面',
	/data-e="tab-fav"[^>]*>收藏<\/button>[\s\S]{0,400}data-e="cmprestore"[^>]*disabled hidden title="打开已最小化的对照窗口"[\s\S]{0,900}data-e="max"/.test(code)
	&& /\.tpz-ov \.tpz-ibtn\[hidden\] \{ display:none !important; \}/.test(code)
	&& /if \(st\.cmpRestoreBtn\) st\.cmpRestoreBtn\.hidden = name !== 'compare';/.test(code)
	&& /pdfRestoreCompareSides/.test(code)
	&& /cmp\.minL = false; cmp\.minR = false; cmp\.closedL = false; cmp\.closedR = false;/.test(code));
ok('恢复按钮图标重绘为左右并排的两个页面',
	/const svgRestore = '<svg[^']*<path d="M2\.1 2\.9h3\.4l1\.7 1\.7v8\.5H2\.1z"\/>[^']*<path d="M8\.8 2\.9h3\.4l1\.7 1\.7v8\.5H8\.8z"\/>/.test(code)
	&& !/M8 11\.1V1\.9/.test(code) && !code.includes('M4.2 7.2 8 3.4l3.8 3.8'));
ok('译文选区经原生阅读器触发本地即时对齐并在原文显示蓝色强调',
	!/if \(side === 'L'\) \{\n\t\tconst checkSelection/.test(code)
	&& /const otherReader = side === 'L' \? cmp\.transReader : cmp\.origReader;/.test(code)
	&& /const otherSide = side === 'L' \? 'R' : 'L';/.test(code)
	&& /pdfNativeHandleSelection\(st, side, pageNo, text\)/.test(code)
	&& /pdfNativeDrawHighlights\(st, otherSide, pageNo, otherModel, range\[0\], range\[1\], 'is-target'\);/.test(code));
ok('双向选区对齐使用本地算法、预加载页面并移除 80ms 延迟',
	/function pdfLocalAlignSelection/.test(code)
	&& /if \(selectedReady && otherReady\)/.test(code)
	&& /checkSelection\(\);/.test(code)
	&& !/setTimeout\(checkSelection, 80\)/.test(code)
	&& !/aiAlignSelection/.test(code) && !/__selection__:/.test(code));
let clearedRanges = 0, clearedVisuals = 0;
const mkFakeReader = () => {
	const sel = {
		rangeCount: 1,
		isCollapsed: false,
		removeAllRanges() { clearedRanges++; this.rangeCount = 0; this.isCollapsed = true; }
	};
	const doc = { querySelectorAll() { return { forEach() { clearedVisuals++; } }; } };
	return { _internalReader: { _primaryView: { _iframeWindow: { document: doc, getSelection: () => sel } } } };
};
const selCmp = {
	origReader: mkFakeReader(), transReader: mkFakeReader(), hlL: {}, hlR: {},
	selSeq: 4, _lastSelText: 'selected', _lastSelAt: 99, _selTimerL: 0, _selTimerR: 0
};
const hadSelection = M.pdfNativeClearCompareSelection({ _cmp: selCmp });
check('清除选区时同步清除双向高亮、选择范围与在途对齐序号',
	[hadSelection, selCmp.selSeq, selCmp.hlL, selCmp.hlR, selCmp._lastSelText, clearedRanges, clearedVisuals],
	[true, 5, null, null, '', 2, 2]);
ok('点击对照页其他区域立即取消两侧选区与高亮',
	/pdfNativeClearCompareSelection/.test(code)
	&& /doc\.addEventListener\('pointerdown', cancelSelection, true\)/.test(code)
	&& /doc\.removeEventListener\('pointerdown', cancelSelection, true\)/.test(code)
	&& /ov\.addEventListener\('pointerdown', \(ev\) => \{/.test(code)
	&& /if \(name !== 'compare'\) \{ try \{ pdfNativeClearCompareSelection\(st\); \} catch \(e\) \{\} \}/.test(code));
ok('对照页移除常驻提示性文字',
	!/点击「生成译文」按原版式翻译整篇 PDF/.test(code) && !/尚未生成译文/.test(code)
	&& !/译文已生成，可保存或添加为附件/.test(code) && !/正在加载原文 PDF…/.test(code) && !/译文已生成 · 已添加附件/.test(code));
ok('左右两栏为等宽并排布局', /\.tpz-ov \.tpz-cmpview \{[^}]*display:grid; grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)/.test(code));
ok('进入对照页自动最大化并加载 PDF', /if \(name === 'compare'\) \{[\s\S]{0,300}pdfEnsureCompareView\(st\)/.test(code));
ok('已生成译文自动挂载为 Zotero 附件并打开原生阅读器', /pdfFindTranslationAttachments\(it, cmp\.title\)/.test(code) && /cmp\.transAttachmentID = candidate\.id/.test(code));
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
ok('生成译文请求启用智能保留原文区域', /smartKeep:\s*true/.test(code) && /keptNote/.test(code));
ok('引擎预解析版式并清理、回贴无需翻译的区域',
	/def classify_protected_paragraphs/.test(helper)
	&& /def build_region_plan/.test(helper)
	&& /def remove_protected_text/.test(helper)
	&& /def overlay_original_content/.test(helper)
	&& /--skip-translation/.test(helper)
	&& /--capture-stages/.test(helper)
	&& /--debug/.test(helper)
	&& /show_pdf_page/.test(helper));
ok('预解析优先使用 zstd 压缩阶段产物并在不可用时降级',
	/def find_zstd/.test(helper)
	&& /def read_paragraph_pages_capture/.test(helper)
	&& /def read_paragraph_pages_debug/.test(helper)
	&& /using normal translation/.test(helper)
	&& /\[zstd_bin, "-dc"/.test(helper));
ok('保护规则覆盖作者、期刊、参考文献、页眉页脚与图表',
	/def is_metadata_text/.test(helper)
	&& /def is_author_line/.test(helper)
	&& /def is_affiliation/.test(helper)
	&& /REFERENCES_HEADINGS/.test(helper)
	&& /table\/figure/.test(helper)
	&& /JOURNAL_LINE/.test(helper)
	&& /figure_rects/.test(helper));
ok('回贴失败时不输出不完整译文', /无法恢复作者、期刊、参考文献与表格原文/.test(helper) && /已停止输出不完整译文/.test(helper));
ok('PDF 对照页提示智能保留期刊、作者、参考文献与表格原文',
	/自动保留作者、期刊、参考文献与表格原文并保持原版式/.test(code)
	&& /已保留作者、期刊、参考文献与表格原文/.test(code));

/* ---------- 打包 ---------- */
ok('发布包包含 PDF 对照引擎脚本', /'pdf_compare_engine\.py'/.test(build) && /STATIC_FILES/.test(build) && /ZIP_FILES/.test(build));

console.log(`\nPDF 译文对照测试：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
