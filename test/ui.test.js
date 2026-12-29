#!/usr/bin/env node
/**
 * 译读笔记（TransRead Notebook） 「翻译 / 收藏 / 阅读」三页 UI 与收藏分类回归测试
 *
 *   node test/ui.test.js
 *
 * 覆盖：kindOfSrc 分类、parseJsonLoose 容错、收藏表头格式、
 * 以及模板里必须存在的三页结构与按钮（防止改样式时把结构改坏）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src', 'bootstrap.js');
const code = fs.readFileSync(SRC, 'utf8');

function load() {
	const sandbox = {
		Services: { prefs: { setCharPref() {}, getCharPref: () => '' } },
		Zotero: { debug() {}, HTTP: null },
		console,
		XMLHttpRequest: function () {},
		PathUtils: {},
		IOUtils: {},
		Components: {},
	};
	sandbox.globalThis = sandbox;
	return vm.runInNewContext(code + '\n;({ kindOfSrc, parseJsonLoose, FAV_HEADER, resolveAiEndpoint, buildVarBody, normalizeReadVars, extractAiText, varsNoteHtml, varsNoteText, readExtras, favStars, favsNoteBody, favsDecode, favsEncode, hideZoteroSelectionPopup, displayMode, splitSentences, buildLinePairs, outTranslationText, renderOut, parseAlignMatch, wordAtOffset })', sandbox, { filename: 'bootstrap.js' });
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

/* ---------- 收藏分类 ---------- */
check('单词', M.kindOfSrc('hallucination'), 'word');
check('单词带逗号仍判为单词', M.kindOfSrc('hallucination,'), 'word');
check('短语', M.kindOfSrc('peer review'), 'phrase');
check('句子', M.kindOfSrc('This is a sentence.'), 'sentence');
check('中文句子', M.kindOfSrc('这是一句中文。'), 'sentence');
check('中文词', M.kindOfSrc('警觉性'), 'word');
check('中文短语', M.kindOfSrc('工作记忆广度'), 'phrase');
check('段落', M.kindOfSrc('First sentence. Second sentence here.'), 'paragraph');
check('空串', M.kindOfSrc('   '), 'phrase');

/* ---------- JSON 容错 ---------- */
check('纯 JSON', M.parseJsonLoose('{"a":1}').a, 1);
check('带围栏', M.parseJsonLoose('```json\n{"a":2}\n```').a, 2);
check('前后废话', M.parseJsonLoose('好的：\n{"a":3}\n以上。').a, 3);

/* ---------- 收藏表头 ---------- */
check('收藏表头含译文与评级列', M.FAV_HEADER, '文献,原文,时间,译文,评级');

/* ---------- 变量请求体 ---------- */
const bodyR = M.buildVarBody('responses', 'm', '段落', 'off');
ok('responses 关闭思考', bodyR.thinking && bodyR.thinking.type === 'disabled');
ok('responses 用 instructions', typeof bodyR.instructions === 'string' && String(bodyR.input).endsWith('段落'));
const bodyC = M.buildVarBody('chat', 'm', '段落', 'on');
ok('chat 用 messages', Array.isArray(bodyC.messages) && bodyC.messages.length === 2);
ok('chat 开启思考', bodyC.thinking && bodyC.thinking.type === 'enabled');
const bodyA = M.buildVarBody('chat', 'm', '段落', 'auto');
ok('auto 不带 thinking', !bodyA.thinking);

/* ---------- 模板结构 ---------- */
const tpl = code.slice(code.indexOf('function ensureOverlay'), code.indexOf('function setTab(st, name)'));
for (const cls of ['tpz-tabs', 'tpz-tab', 'data-e="tab-trans"', 'data-e="tab-fav"', 'data-e="tab-read"']) {
	ok('模板含 ' + cls, tpl.includes(cls));
}
for (const pane of ['pane-trans', 'pane-fav', 'pane-read']) ok('模板含 ' + pane, tpl.includes('data-e="' + pane + '"'));
for (const btn of ['data-e="copy"', 'data-e="fav"', 'data-e="favopen"', 'data-e="max"', 'data-e="close"']) {
	ok('模板含 ' + btn, tpl.includes(btn));
}
ok('收藏页有打开本地收藏按钮', tpl.includes('data-e="openfav"') && tpl.includes('打开本地收藏'));
const popupBtnTags = [...tpl.matchAll(/<button\b[^>]*>/g)].map(m => m[0]);
ok('弹窗模板中所有按钮都有悬停名称', popupBtnTags.length >= 20 && popupBtnTags.every(tag => /\btitle="[^"]+"/.test(tag)));
const prefHtml = fs.readFileSync(path.join(__dirname, '..', 'src', 'preferences.xhtml'), 'utf8');
const prefBtnTags = [...prefHtml.matchAll(/<html:button\b[^>]*>/g)].map(m => m[0]);
ok('设置页所有按钮都有悬停名称', prefBtnTags.length > 0 && prefBtnTags.every(tag => /\btitle="[^"]+"/.test(tag)));
ok('动态按钮与全局悬停兜底均提供名称',
	/function ensureButtonTooltip\(btn\)/.test(code)
	&& /function installButtonTooltips\(doc\)/.test(code)
	&& /installButtonTooltips\(doc\)/.test(code) && /installButtonTooltips\(win\.document\)/.test(code)
	&& /btn\.title = label;/.test(code)
	&& /opt\.title = label;/.test(code)
	&& /b\.title = '评分 ' \+ k \+ ' 星/.test(code)
	&& /btn\.title = '打开历史译文：' \+ title\.textContent;/.test(code)
	&& /b\.title = toolNames\[id\] \|\| txt;/.test(code)
	&& /bC\.title = '复制原文'; bL\.title = '定位原文'; bD\.title = '删除收藏';/.test(code));
ok('弹窗阅读页按钮改为变量转标签', tpl.includes('data-e="tagall"') && tpl.includes('变量转标签') && !/加入全部标签/.test(code) && !tpl.includes('全部变量加入标签'));
ok('右侧阅读页按钮改为变量转标签', /const mkReadBtn = \(label, title\) => \{[\s\S]{0,260}b\.title = title \|\| label; b\.textContent = label;[\s\S]{0,420}const rTag = mkReadBtn\('变量转标签'\);/.test(code));
ok('变量转标签同时包含无关变量', /async function addVarTags[\s\S]{0,500}const cvs = Array\.isArray\(v\.cvs\) \? v\.cvs : \[\];/.test(code) && code.includes("cvs.forEach(x => { if (x && x.name) { tags.push('无关变量：' + x.name); keys.push('cv:' + x.name); } });") && /st\.tagAllBtn\.disabled = !\(ivs\.length \|\| dvs\.length \|\| cvs\.length\)/.test(code));
ok('翻译/收藏/阅读三页都有字号按钮', (tpl.match(/\$\{zoom\}/g) || []).length === 3);
ok('收藏页有字号按钮', /data-e="fcount"><\/span>[^]*?\$\{zoom\}/.test(tpl));
ok('阅读页有字号按钮', /data-e="tagall"[^]*?\$\{zoom\}/.test(tpl));

/* ---------- 逐句对照 ---------- */
ok('弹窗有逐句对照容器', tpl.includes('data-e="pair"') && tpl.includes('data-e="out"'));
ok('弹窗有点词对照提示', tpl.includes('data-e="wordhint"'));
check('显示模式默认普通', M.displayMode(undefined), 'translation');
check('显示模式对照', M.displayMode('bilingual'), 'bilingual');
check('非法显示模式回落普通', M.displayMode('whatever'), 'translation');
check('英文分句', M.splitSentences('First one. Second one!'), ['First one.', 'Second one!']);
check('常见缩写不误切', M.splitSentences('Use e.g. this one. Next sentence.'), ['Use e.g. this one.', 'Next sentence.']);
check('小数不误切', M.splitSentences('Pi is 3.14. Done.'), ['Pi is 3.14.', 'Done.']);
check('PDF 缺空格也能分句', M.splitSentences('First.Second.'), ['First.', 'Second.']);
check('中文分句', M.splitSentences('第一句。第二句！'), ['第一句。', '第二句！']);
check('逐句配对', M.buildLinePairs('First. Second.', '第一句。第二句。'), [
	{ src: 'First.', trans: '第一句。' },
	{ src: 'Second.', trans: '第二句。' },
]);
check('句数不一致回退整段', M.buildLinePairs('First. Second.', '一整句译文。'), [
	{ src: 'First. Second.', trans: '一整句译文。' },
]);
check('单词模式一组', M.buildLinePairs('corroborate', '**v.** 证实', true), [
	{ src: 'corroborate', trans: '**v.** 证实', word: true },
]);
check('复制/编辑只取译文行', M.outTranslationText({
	outEl: { querySelectorAll: () => [{ textContent: '第一句。' }, { textContent: '第二句。' }], textContent: 'First.First.第二句。' },
}), '第一句。\n第二句。');
check('普通模式取整段译文', M.outTranslationText({ outEl: { querySelectorAll: () => [], textContent: '译文' } }), '译文');
const biOut = { innerHTML: '' };
M.renderOut({ outEl: biOut, display: 'bilingual', lastText: 'First. Second.', resultText: '第一句。第二句。', wordText: '', err: false });
ok('对照模式渲染两组原/译行', (biOut.innerHTML.match(/class="tpz-lp"/g) || []).length === 2 && /contenteditable="false"/.test(biOut.innerHTML) && biOut.innerHTML.includes('第一句。'));
const normalOut = { innerHTML: '' };
M.renderOut({ outEl: normalOut, display: 'translation', lastText: 'x', resultText: '**加粗**', wordText: '', err: false });
ok('普通模式仍渲染 Markdown 译文', /<strong>加粗<\/strong>/.test(normalOut.innerHTML));
const wordOut = { innerHTML: '' };
M.renderOut({ outEl: wordOut, display: 'bilingual', lastText: 'corroborate', resultText: '**v.** 证实', wordText: 'corroborate', err: false });
ok('单词模式渲染词/释一组', /is-word/.test(wordOut.innerHTML) && wordOut.innerHTML.includes('证实'));

/* ---------- 点词对照 ---------- */
check('解析对齐 JSON', M.parseAlignMatch('{"match":"敏捷的狐狸"}', '敏捷的狐狸跑'), '敏捷的狐狸');
check('解析围栏 JSON', M.parseAlignMatch('```json\n{"match":"狐狸"}\n```', '敏捷的狐狸跑'), '狐狸');
check('对齐空匹配', M.parseAlignMatch('{"match":""}', '敏捷的狐狸跑'), '');
check('解析纯文本匹配', M.parseAlignMatch('敏捷的狐狸', '敏捷的狐狸跑'), '敏捷的狐狸');
check('悬停取词：词中间', M.wordAtOffset('The quick brown fox', 10), 'brown');
check('悬停取词：词尾空格', M.wordAtOffset('The quick brown fox', 15), 'brown');
check('悬停取词：标点旁', M.wordAtOffset('Hello, world!', 2), 'Hello');
check('悬停取词：第二词', M.wordAtOffset('Hello, world!', 7), 'world');
check('悬停取词：空白', M.wordAtOffset('   ', 1), '');
ok('悬停取词：中文非空', /^[\u4e00-\u9fff]+$/.test(M.wordAtOffset('敏捷的棕色狐狸', 2)));
ok('逐句对照含只读原文行', /contenteditable="false"/.test(code) && /tpz-lp-src/.test(code));
ok('弹窗渲染走逐句配对', /buildLinePairs\(st\.lastText, txt/.test(code));
ok('原文行渲染在译文区内、随译文一起滚动', /st\.outEl\.innerHTML = pairs\.map/.test(code));

/* ---------- CSS 状态类 ---------- */
const css = code.slice(code.indexOf('const POPUP_CSS = `'), code.indexOf('`;', code.indexOf('const POPUP_CSS = `')));
ok('A−/A+ 与操作按钮同色（浅色）', /\.tpz-ov \.tpz-action,\s*\.tpz-ov \.tpz-zbtn \{ color:#737373; \}/.test(css));
ok('A−/A+ 与操作按钮同色（深色）', /\.tpz-ov\.tpz-dark \.tpz-action,\s*\.tpz-ov\.tpz-dark \.tpz-zbtn \{ color:#9a9a9a; \}/.test(css));
ok('最大化：译文容器填满剩余高度', /\.tpz-ov\.tpz-max \.tpz-pair\s*\{[^}]*flex:1 1 auto/.test(css));
ok('最大化：底部操作栏贴底', /\.tpz-ov\.tpz-max \.tpz-actions,[\s\S]*?margin-top:auto/.test(css));
ok('最大化：收藏/阅读内容填满', /\.tpz-ov\.tpz-max \.tpz-flist,[\s\S]*?flex:1 1 auto/.test(css));
ok('弹窗外框改为外置 ring，标题栏与页面同宽', /box-shadow:0 0 0 1px var\(--z-border\)/.test(css) && /\.tpz-ov \.tpz-head\s*\{[^}]*margin:calc\(var\(--r-win-pad, 8px\) \* -1\) calc\(var\(--r-win-pad, 8px\) \* -1\) 0/.test(css));
ok('标题栏采用 Zotero 灰色', /--z-header:#f2f2f2/.test(css));
ok('弹窗采用 Zotero 浅色/深色底色', /--z-bg:#fff/.test(css) && /--z-bg:#1e1e1e/.test(css));
ok('弹窗边框采用 Zotero 边框色', /--z-border:rgba\(0,0,0,\.149\)/.test(css) && /--z-border:rgba\(255,255,255,\.18\)/.test(css));
ok('译文内容区不再额外描边（只留弹窗外框）', /\.tpz-pair\s*\{[^}]*border:none/.test(css));

/* ---------- 右侧侧边栏整体圆角框 ---------- */
ok('右侧侧栏用同一圆角框包住页签和页面', /const frame = el\('div', 'tpz-sec-frame'\);/.test(code) && /frame\.appendChild\(tabs\); frame\.appendChild\(favPane\); frame\.appendChild\(transPane\); frame\.appendChild\(readPane\);\s*root\.appendChild\(frame\);/.test(code));
ok('侧栏整体框圆角与页签圆角一致，并由外框裁出顶部圆角', /\.tpz-sec-frame \{[\s\S]{0,280}border:1px solid rgba\(128,128,128,\.24\); border-radius:var\(--r-ctl, 6px\);[\s\S]{0,100}overflow:hidden;/.test(css));
ok('翻译左下角与阅读右下角改为直角，页签本身不再出现圆角', /\.tpz-sec-tabs \{[\s\S]{0,260}border:none; border-bottom:1px solid rgba\(128,128,128,\.24\); border-radius:0;/.test(css) && /\.tpz-sec-tab \{[\s\S]{0,520}border-radius:0;/.test(css));
ok('整体框内页面继续撑满剩余高度', /\.tpz-sec-frame > \.tpz-sec-pane \{ flex:1 1 0; min-height:0; display:flex; flex-direction:column; \}/.test(css));
ok('右侧翻译页使用独立无间隙布局，译文框铺满外框左右与底部', /const transPane = el\('div', 'tpz-sec-pane tpz-sec-pane-trans'\);/.test(code) && /const transView = el\('div', 'tpz-ov tpz-sideview tpz-transview'\);/.test(code) && /\.tpz-sec-frame > \.tpz-sec-pane-trans \{ padding:0; gap:0; \}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview\.tpz-transview \{\s*--tpz-trans-action-inset:8px;\s*position:relative !important; padding:0 !important; gap:0 !important;\s*\}/.test(css));
ok('右侧翻译页译文框延伸至外框底部，底边两角与外框同心圆角', /\.tpz-sec \.tpz-ov\.tpz-sideview\.tpz-transview > \.tpz-pair \{\s*border-radius:0 0 calc\(var\(--r-ctl, 6px\) - 1px\) calc\(var\(--r-ctl, 6px\) - 1px\);\s*padding-bottom:calc\(var\(--tpz-fs, 13\.5px\) \* 1\.63 \+ 24px\);\s*\}/.test(css));
ok('右侧翻译与收藏底部按钮尺寸、位置统一', /--tpz-trans-action-inset:8px;/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview\.tpz-transview > \.tpz-actions > \.tpz-action \{\s*border-radius:var\(--r-ctl, 6px\);\s*\}/.test(css) && !/\.tpz-action:first-child/.test(css) && !/\.tpz-action:last-child/.test(css) && /\.tpz-sec-frame > \.tpz-sec-pane-fav \{ padding:8px; \}/.test(css) && /\.tpz-sec \.tpz-filters \{ gap:8px; margin-top:0; \}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-actions \{ gap:8px; \}/.test(css) && /\.tpz-sec button \{\s*height:var\(--tpz-sec-btn-h\) !important;/.test(css));
ok('右侧翻译页底部按钮区域有底板遮挡滚动文字', /\.tpz-sec \.tpz-ov\.tpz-sideview\.tpz-transview > \.tpz-actions \{\s*position:absolute;\s*left:0; right:0; bottom:0;\s*width:auto;\s*margin-top:0 !important; padding:var\(--tpz-trans-action-inset\);\s*background:var\(--tpz-sec-bg, #f2f2f2\); box-sizing:border-box;\s*\}/.test(css) && /--tpz-trans-action-inset:8px;/.test(css));
ok('右侧栏外框与顶部页签向两侧铺满，与其它侧边栏菜单左右对齐', /\.tpz-sec \{ padding-left:0; padding-right:0; \}/.test(css) && /\.tpz-sec-frame \{[\s\S]{0,220}width:100%;/.test(css) && /\.tpz-sec-tabs \{[\s\S]{0,160}width:100%;/.test(css));
ok('右侧翻译、收藏、阅读三页内容区与文本框统一白色背景', /\.tpz-sec \{ --tpz-page-bg:#fff; \}/.test(css) && /\.tpz-sec-frame,\s*\.tpz-sec-frame > \.tpz-sec-pane,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-pair,[\s\S]{0,420}background:var\(--tpz-page-bg, #fff\);/.test(css) && /@media \(prefers-color-scheme: dark\) \{\s*\.tpz-sec \{ --tpz-page-bg:var\(--tpz-sec-bg, #1e1e1e\); \}\s*\}/.test(css));
ok('右侧翻译页与阅读页无内容时不显示虚线空状态框', /\.tpz-sec-frame > \.tpz-sec-pane-trans > \.tpz-sec-empty,\s*\.tpz-sec-frame > \.tpz-sec-pane-read > \.tpz-sec-empty \{ border:none; background:transparent; \}/.test(css));
ok('右侧阅读页底部按钮高度与翻译按钮一致，距外框左、右、底边均为 8px', /\.tpz-sec-frame > \.tpz-sec-pane-read \{ padding:8px; \}/.test(css) && /\.tpz-sec-frame > \.tpz-sec-pane-read > \.tpz-ov\.tpz-sideview \{ padding:0 !important; gap:8px !important; \}/.test(css) && /\.tpz-sec-frame > \.tpz-sec-pane-read > \.tpz-ov\.tpz-sideview > \.tpz-readbar \{\s*width:100%; margin-left:0; margin-right:0; margin-top:0 !important;\s*\}/.test(css) && /\.tpz-sec button \{\s*height:var\(--tpz-sec-btn-h\) !important;/.test(css));
ok('翻译、收藏、阅读三页底部操作区均距外框左、右、底边 8px', /--tpz-trans-action-inset:8px;/.test(css) && /\.tpz-sec-frame > \.tpz-sec-pane-fav \{ padding:8px; \}/.test(css) && /\.tpz-sec-frame > \.tpz-sec-pane-read \{ padding:8px; \}/.test(css));
ok('右侧收藏页内容和按钮距整体外框四周均为 8px', /\.tpz-sec-frame > \.tpz-sec-pane-fav \{ padding:8px; \}/.test(css) && /\.tpz-sec-frame > \.tpz-sec-pane-fav > \.tpz-filters \{ margin:0; padding:0; \}/.test(css) && /\.tpz-sec-tools \{ gap:8px; margin:0; \}/.test(css));
ok('右侧收藏页底部筛选栏上方不再显示水平分隔线', /\.tpz-sec \.tpz-filters \{[\s\S]{0,240}border-top:none;/.test(css));
ok('右侧收藏页不显示收藏数量与文件地址，状态行空缺时自动隐藏', /const note = el\('div', 'tpz-sec-note'\); note\.hidden = true;/.test(code) && /const setNote = \(m\) => \{ note\.textContent = m; note\.hidden = !m; \};/.test(code) && /\.tpz-sec-note\[hidden\], \.tpz-sec-note:empty \{ display:none !important; \}/.test(css) && !/条收藏 · 文件/.test(code) && !/note\.textContent = '文件：'/.test(code));
ok('右侧阅读页标题在上、文本框在下', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rrow \{\s*flex-direction:column; align-items:stretch; gap:4px; padding:0;\s*\}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \{\s*flex:0 0 auto; width:100%; max-width:none;\s*display:flex; align-items:center; gap:8px; min-width:0;\s*\}/.test(css));
ok('右侧阅读页去掉文本框外层圆角框，边框和圆角移到文本框本身', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rval \{\s*flex:0 0 auto; width:100%; min-width:0; min-height:0; padding:0;\s*border:none; border-radius:0; background:transparent;\s*\}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rval > \.tpz-fv \{\s*display:block; width:100%; min-height:32px; padding:4px 8px; box-sizing:border-box;\s*border:1px solid rgba\(128,128,128,\.22\); border-radius:var\(--r-ctl, 6px\);\s*\}/.test(css));
ok('右侧阅读页分区标题去掉项目符号并加粗', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-clabel \{\s*padding-left:0; font-weight:600;\s*\}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-clabel \.tpz-dot \{ display:none; \}/.test(css));
ok('右侧阅读页标题、文本框与按钮左边缘统一对齐', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-csec \{ padding-left:0; padding-right:0; \}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rrow\.is-sub > \.tpz-rlab \{ padding-left:0; \}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-radd \{ margin-left:0; \}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-fpickwrap \{ margin-left:0; \}/.test(css));
ok('右侧阅读页变量行横跨整页，变量名文本框占据剩余宽度', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vname \{\s*display:block; flex:1 1 auto; width:auto; min-width:0; box-sizing:border-box;/.test(css));
ok('变量名称使用简洁的圆角矩形文本框', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vname \{\s*display:block; flex:1 1 auto; width:auto; min-width:0; box-sizing:border-box;\s*height:32px; min-height:32px; padding:5px 8px;\s*border:1px solid rgba\(128,128,128,\.22\); border-radius:var\(--r-ctl, 6px\);\s*background:var\(--tpz-page-bg, #fff\); color:inherit;\s*line-height:20px;/.test(css));
ok('变量行加入标签与删除按钮同为 32px 圆角正方形', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vbtn,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-rdel \{\s*flex:0 0 32px; width:32px; min-width:32px;\s*height:32px !important; min-height:32px !important;\s*padding:0; box-sizing:border-box;\s*border:1px solid rgba\(128,128,128,\.22\); border-radius:var\(--r-ctl, 6px\);\s*background:var\(--tpz-page-bg, #fff\); opacity:1;\s*\}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab > \.tpz-rdel \{\s*margin-left:auto;/.test(css));
ok('添加变量按钮使用重绘的加号图标', /function fillAddButton\(b, text\) \{[\s\S]{0,400}class: 'tpz-addico'[\s\S]{0,300}M8 3\.4v9\.2M3\.4 8h9\.2/.test(code) && /svgEl\(doc, 'svg'/.test(code) && /\.tpz-ov \.tpz-addico \{ width:12px; height:12px;/.test(css) && !/＋ 添加/.test(code));
ok('变量标签按钮图标以 SVG 命名空间创建', /function svgEl\(doc, tag, attrs\) \{\s*const n = doc\.createElementNS\('http:\/\/www\.w3\.org\/2000\/svg', tag\);/.test(code) && /M2\.6 3\.1h4\.2l6\.2 6\.2-4\.1 4\.1-6\.3-6\.3V3\.1Z/.test(code) && /b\.replaceChildren\(svg\);/.test(code));
ok('阅读页所有文本框统一为 32px 基础高度', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vname \{\s*display:block; flex:1 1 auto; width:auto; min-width:0; box-sizing:border-box;\s*height:32px; min-height:32px; padding:5px 8px;/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rval > \.tpz-fv \{\s*min-height:32px; padding:5px 8px; line-height:20px;\s*\}/.test(css));
ok('阅读页删除按钮与标签按钮同尺寸并改为减号图标', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab > \.tpz-rdel \{\s*flex:0 0 32px; width:32px; min-width:32px;\s*height:32px !important; min-height:32px !important;\s*margin-left:auto; padding:0; box-sizing:border-box;\s*border:1px solid var\(--line\); border-radius:var\(--r-ctl, 6px\);\s*background:var\(--tpz-page-bg, #fff\); color:var\(--sub\); opacity:1;\s*font-size:calc\(var\(--tpz-fs, 13\.5px\) \* 0\.963\); line-height:1;\s*\}/.test(css) && /function readDelBtn[\s\S]{0,500}class: 'tpz-delico'[\s\S]{0,400}M3\.2 8h9\.6/.test(code) && !/b\.textContent = '✕'/.test(code) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab > \.tpz-rdel:hover \{\s*background:var\(--hover\); border-color:var\(--line-strong\); color:inherit; opacity:1;\s*\}/.test(css));
ok('阅读页文本框重新横跨整页', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vname \{\s*flex:1 1 auto; width:100%; max-width:100%;\s*padding-right:48px;\s*\}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rval,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rrow\.is-var > \.tpz-rval \{\s*position:relative;\s*align-self:stretch;\s*flex:0 0 auto;\s*width:100%;\s*max-width:100%;\s*\}/.test(css));
ok('阅读页变量定义框使用可换行多行文本', /\.tpz-rrow\.is-var > \.tpz-rval > \.tpz-fv \{\s*min-height:64px;\s*white-space:pre-wrap; overflow-wrap:anywhere; word-break:break-word;\s*\}/.test(css));
ok('阅读页标签与删除按钮高度均与文本框一致', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vbtn,[\s\S]{0,220}height:32px !important; min-height:32px !important;/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rval > \.tpz-fv \{\s*min-height:32px;/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vname \{[\s\S]{0,200}height:32px; min-height:32px;/.test(css));
ok('阅读页变量名称框与下方文本框统一 8px 间距', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rrow\.is-var \{ gap:8px; \}/.test(css) && /row\.classList\.add\('is-var'\)/.test(code));
ok('阅读页分区标题、正文与添加按钮统一 8px 上下间距', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-csec \{ padding:0; \}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-clabel \{\s*margin:0 0 8px; padding:0;\s*font-size:var\(--tpz-read-fs\); line-height:20px; font-weight:600;\s*\}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-radd \{\s*margin:8px 0 0; padding:0 8px; height:26px;/.test(css));
ok('阅读页所有正文、标签与按钮共用同一字级', /--tpz-read-fs: calc\(var\(--tpz-fs, 13\.5px\) \* 0\.963\)/.test(css) && /\.tpz-card \.tpz-rval > \.tpz-fv,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vname,/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-radd \{\s*margin:8px 0 0; padding:0 8px; height:26px;[\s\S]{0,200}font-size:var\(--tpz-read-fs\);/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-readbar \.tpz-tagbtn \{\s*border-color:rgba\(128,128,128,\.22\); border-radius:var\(--r-ctl, 6px\);\s*background:var\(--tpz-page-bg, #fff\); font-size:var\(--tpz-read-fs\);/.test(css));
ok('阅读页内容右边缘与底部按钮对齐，滚动条不挤占内容宽度', /\.tpz-sec \.tpz-ov\.tpz-sideview > \.tpz-card \{\s*margin-right:calc\(var\(--tpz-read-sbw, 0px\) \* -1\);\s*scrollbar-width:thin; scrollbar-color:rgba\(0,0,0,\.18\) transparent;\s*\}/.test(css) && /function syncReadScrollbar\(st\)/.test(code) && /card\.offsetWidth - card\.clientWidth/.test(code) && /syncReadScrollbar\(st\);/.test(code) && /syncReadScrollbar\(sideRead\);/.test(code));
ok('阅读页文本框聚焦只改变边框，不再出现外层焦点圆角框', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rval > \.tpz-fv:focus \{\s*background:var\(--tpz-page-bg, #fff\) !important;\s*outline:none !important; box-shadow:none !important;\s*border-color:rgba\(128,128,128,\.4\) !important;\s*\}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vname:focus \{[\s\S]{0,200}box-shadow:none !important; outline:none !important;/.test(css));
ok('弹窗阅读页去掉文本框外层分组圆角框', /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-csec \{\s*border:none; border-radius:0; background:transparent;\s*\}/.test(css));
ok('右侧侧栏所有按钮高度统一为 26px', /\.tpz-sec \{ --tpz-sec-btn-h: 26px; \}/.test(css) && /\.tpz-sec button \{\s*height:var\(--tpz-sec-btn-h\) !important;\s*min-height:var\(--tpz-sec-btn-h\) !important;\s*max-height:none !important;\s*\}/.test(css));

/* ---------- 页签 / 字号控件 ---------- */
ok('选中页签没有额外内框', /\.tpz-tab\.is-on\s*\{[^}]*box-shadow:none/.test(css));
ok('首尾页签自己做圆角', /\.tpz-tabs \.tpz-tab:first-child/.test(css) && /\.tpz-tabs \.tpz-tab:last-child/.test(css));
ok('A−/A+ 与页签共用分段样式', /\.tpz-ov \.tpz-tabs,\s*\n\s*\.tpz-ov \.tpz-zoom\s*\{/.test(css));
ok('A−/A+ 首尾也有圆角', /\.tpz-zoom \.tpz-zbtn:first-child/.test(css) && /\.tpz-zoom \.tpz-zbtn:last-child/.test(css));
ok('页签/缩放点击无焦点框', /\.tpz-tab:focus, \.tpz-ov \.tpz-tab:focus-visible/.test(css) && /\.tpz-zbtn:focus, \.tpz-ov \.tpz-zbtn:focus-visible/.test(css));
ok('A−/A+ 不加粗', /\.tpz-ov \.tpz-zbtn \{[^}]*font-weight:400/.test(css));

for (const c of ['.tpz-ov.tpz-max', '.tpz-ov.tpz-show', '.tpz-frow.is-even', '.tpz-tagbtn', '.tpz-linkbtn', '.tpz-toast', '.tpz-lp-src', '.tpz-lp-trans', '.tpz-wordhint']) {
	ok('CSS 含 ' + c, css.includes(c));
}
ok('CSS 有斑马纹浅灰', /\.tpz-frow\.is-even[^{]*\{[^}]*background/.test(css));
ok('每句原文/译文有「原/译」行首标记', /\.tpz-lp-src::before \{ content:'原'/.test(css) && /\.tpz-lp-trans::before \{ content:'译'/.test(css));
ok('单词模式行首标记为「词/释」', /\.tpz-lp\.is-word \.tpz-lp-src::before \{ content:'词'/.test(css) && /\.tpz-lp\.is-word \.tpz-lp-trans::before \{ content:'释'/.test(css));
ok('点词高亮使用荧光笔 mark', /mark\.tpz-hl/.test(css) && /className = 'tpz-hl'/.test(code));
ok('点词高亮改为蓝色', /mark\.tpz-hl[^}]*rgba\(64,132,255/.test(css) && !/255,209,102/.test(css));
ok('悬停触发对照', /addEventListener\('mousemove'/.test(code) && /function onHoverMove/.test(code) && /caretPositionFromPoint/.test(code));
ok('点词对照有 AI 对齐调用', /async function aiAlignWord/.test(code) && /AI_ALIGN_SYSTEM_PROMPT/.test(code));

/* ---------- 旧元素引用彻底移除 ---------- */
ok('无 st.titleEl 引用', !code.includes('st.titleEl'));
ok('无 st.noteEl 引用', !code.includes('st.noteEl'));

/* ---------- 标题栏双击最大化 / 图形 ---------- */
ok('双击标题栏最大化/还原', /headEl\.addEventListener\('dblclick'/.test(code) && /toggleMax\(st\)/.test(code));
ok('双击页签/按钮不触发最大化', /closest\('button, \.tpz-tab, \.tpz-ibtn, \.tpz-headtools, input, a'\)/.test(code));
ok('侧栏图标不再使用 0.8px 细线', !code.includes('stroke-width="0.8"'));
ok('SVG 使用几何精度渲染', (code.match(/shape-rendering="geometricPrecision"/g) || []).length >= 4);
const iconSizes = { 'icon-32.png': 32, 'icon.png': 48, 'icon@2x.png': 96, 'icon-128.png': 128 };
for (const [f, size] of Object.entries(iconSizes)) {
	const buf = fs.readFileSync(path.join(__dirname, '..', 'src', f));
	const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
	ok('图标 ' + f + ' 尺寸正确', w === size && h === size);
	ok('图标 ' + f + ' 为高质量重绘（非旧版小文件）', buf.length > 1000);
}

/* ---------- 全屏定位 ---------- */
const fit = code.slice(code.indexOf('function fitOverlay(st) {'), code.indexOf('async function runTranslate'));
ok('最大化时不改写宽度', fit.includes('if (st.maxed) {') && !/if \(st\.maxed\)[\s\S]{0,160}st\.ovEl\.style\.width/.test(fit)
	&& /if \(st\.maxed\) \{ try \{ pdfPositionNativeReaders\(st\); \} catch \(e\) \{\} return; \}/.test(fit));
ok('不再有全屏按钮', !/data-e="full"/.test(code));

/* ---------- 1.6.84 阅读页工具栏入口 ---------- */
const toolbarHook = code.slice(code.indexOf('function ensureGlobalReaderHook() {'), code.indexOf('function registerForWindow(win) {'));
const toolbarHandler = code.slice(code.indexOf('function createReaderToolbarButton(reader, doc) {'), code.indexOf('/* ---------------- 收藏（CSV 3 列 + meta）'));
const toolbarOpen = code.slice(code.indexOf('function openReaderPopupMaximized(reader, doc) {'), code.indexOf('function onReaderToolbar(event) {'));
ok('阅读页顶部工具栏注册译读笔记入口',
	/registerEventListener\('renderToolbar', onReaderToolbar, PLUGIN_ID\)/.test(toolbarHook)
	&& /unregisterEventListener\('renderToolbar', onReaderToolbar\)/.test(toolbarHook));
ok('仅普通阅读器显示工具栏入口，避免预览与对照内嵌阅读器重复',
	/reader\._tpzCompareEmbedded/.test(toolbarHandler) && /reader\._isTransient\(\)/.test(toolbarHandler));
ok('工具栏入口使用图标按钮并悬停显示名称',
	/btn\.innerHTML = READER_TOOLBAR_ICON;/.test(toolbarHandler)
	&& /btn\.title = '打开译读笔记';/.test(toolbarHandler)
	&& /btn\.setAttribute\('aria-label', '打开译读笔记'\)/.test(toolbarHandler)
	&& !/btn\.textContent =/.test(toolbarHandler));
ok('工具栏入口由 Zotero renderToolbar 插槽追加在 Aa 左侧',
	/append\(btn\);/.test(toolbarHandler)
	&& /位于工具栏 \.end 内、Aa 外观按钮（#appearance）左侧/.test(code));
ok('点击工具栏入口直接打开最大化译读笔记弹窗',
	/ensureOverlay\(st\)/.test(toolbarOpen) && /setTab\(st, 'trans'\)/.test(toolbarOpen)
	&& /st\.maxed = true;/.test(toolbarOpen)
	&& /st\.ovEl\.classList\.add\('tpz-max'\)/.test(toolbarOpen)
	&& /st\.ovEl\.classList\.add\('tpz-show'\)/.test(toolbarOpen)
	&& /st\.ovVisible = true;/.test(toolbarOpen));
ok('恢复会话时补齐阅读页工具栏入口，避免按钮丢失',
	/function createReaderToolbarButton/.test(code)
	&& /function ensureReaderToolbarButtons/.test(code)
	&& /const slot = end\.querySelector\('\.custom-sections'\);/.test(code)
	&& /readerToolbarTimer = setInterval/.test(code));


/* ---------- 阅读页：复制到笔记 ---------- */
check('收藏表头含评级列', M.FAV_HEADER, '文献,原文,时间,译文,评级');
ok('列名与列内文字同边距', /\.tpz-fhead?\b|\.tpz-fh \{/.test(code));
ok('类型列左对齐到列宽', /\.tpz-fkind \{/.test(code));
ok('星级固定在评级列', /\.tpz-fstars \{/.test(code) && /grid-template-columns:[^;]*minmax\(0,1fr\)[^;]*minmax\(0,1fr\)/.test(code));
ok('重复收藏会补上译文', /if \(!dup\.trans && trans\)/.test(code));
ok('空译文显示补译入口', /r\.trans \|\| '补译'/.test(code));
ok('可一键补全译文', /fixAllFavTrans/.test(code) && /补全译文（/.test(code));
ok('不再使用 IV/DV 缩写徽标', !/tpz-vidx/.test(code));
ok('实验设计可直接编辑', /mkEd\(v\.design/.test(code) && /v\.design = t/.test(code));
ok('阅读行左列对齐且斑马纹', /\.tpz-rrow \{[^}]*align-items:center/.test(code) && /\.tpz-rlab \{[^}]*width:var\(--labw/.test(code) && /\.tpz-rrow\.is-alt/.test(code));
ok('分区标题与圆点同一行', /\.tpz-clabel \{[^}]*display:flex/.test(code) && /\.tpz-dot \{ width:5px/.test(code));
ok('超长名称超过上限时换行', /\.tpz-rlab\.is-wrap \.tpz-vname/.test(code) && /classList\.toggle\('is-wrap'/.test(code));
ok('窗口尺寸变化时重算列宽', /bindOverlayResize/.test(code) && /refreshReadMetrics/.test(code));
ok('左列宽度自适应且上限三分之一', /function sizeReadLabels/.test(code) && /box\.clientWidth \/ 3/.test(code) && /--labw/.test(code));
ok('水平行只缩进标签、值列不偏移', /is-sub[^{]*\.tpz-rlab[^}]*padding-left/.test(code));
ok('变量名不换行', /white-space:nowrap/.test(code));
ok('自变量名强调、水平为次级文字', /\.tpz-vname \{/.test(code) && /\.tpz-lvname \{/.test(code));
ok('变量字段可直接编辑', /const ed = \(cls, text, fn\) =>/.test(code) && /el\.contentEditable = 'true'/.test(code));
ok('自变量水平带定义', /levels":\[\{"name":"水平名","definition"/.test(code) && /\.tpz-lvname/.test(code));
ok('标签按钮换成标签图标', /M2\.6 3\.1h4\.2l6\.2 6\.2/.test(code));
ok('无关变量进入提示词', /cvs：数组/.test(code) && /无关变量/.test(code));
ok('阅读页分区独立成框', /\.tpz-csec \{/.test(code));
ok('阅读页正文行距放大', /line-height:1\.[6-9]/.test(code));
ok('笔记含无关变量小节', M.varsNoteHtml({ cvs: [{ name: '昼夜节律', definition: 'd', control: 'c' }] }).indexOf('无关变量') > 0);
ok('收藏文本可换行', /overflow-wrap:anywhere/.test(code) && !/tpz-ftext \{[^}]*line-clamp/.test(code));
ok('列宽与表头逐列对齐', [/\.tpz-fhead \{[^}]*grid-template-columns/.test(code), /\.tpz-frow \{[^}]*grid-template-columns/.test(code)].every(Boolean));
ok('收藏搜索框占位符为搜索', /placeholder = '搜索'/.test(code));
ok('阅读值列可换行不裁切', /\.tpz-fv \{[^}]*white-space:pre-wrap/.test(code) && /\.tpz-csec \{[^}]*flex:0 0 auto/.test(code) && /\.tpz-card \{[^}]*overflow:auto/.test(code));
ok('收藏行分成原文/出处/时间三行', /tpz-fsrc/.test(code) && /tpz-ftime/.test(code) && /locateSource/.test(code));
ok('行列之间有细线', /\.tpz-frow \{[^}]*border-bottom:1px solid/.test(code) && /\.tpz-fcell \{[^}]*border-(left|right):1px solid/.test(code));
ok('空译文可点击补译', /setFavoriteTrans/.test(code) && /点击补译并写入收藏文件/.test(code));
ok('变量按目标语言输出', JSON.stringify(M.buildVarBody('responses','m','text','off','English')).indexOf('输出语言：English') > 0);
ok('新选区默认回到翻译页', /if \(st\.tab !== 'trans'\) setTab\(st, 'trans'\)/.test(code));
ok('未识别变量时禁用复制到笔记', /copyNoteBtn\.disabled = !hasAny/.test(code));
ok('禁用态有独立样式', /\.tpz-ov button:disabled \{ opacity:\.4/.test(code));
ok('收藏列表有四列表头', /'类型', '原文', '译文', '评级'/.test(code));
ok('表头在列表内、粘性置顶', /list\.appendChild\(head\)/.test(code));
ok('译文为空显示占位', /is-empty/.test(code));
ok('收藏行渲染星级', /tpz-fstars/.test(code) && /setFavoriteRating/.test(code));
ok('打开收藏按钮改为强制展开右侧收藏列表', /toggleFavPane\(st, true\)/.test(code));
ok('强制展开不折叠', /!forceOpen && visible/.test(code));
ok('收藏页没有复制到笔记按钮', !/data-e="favnote"/.test(code));
ok('新建笔记时带上库 ID（否则 saveTx 失败）', /n\.libraryID = item\.libraryID \|\| Zotero\.Libraries\.userLibraryID/.test(code));
ok('复制到笔记失败会写诊断偏好', /bettertranslate\.copy-error/.test(code));
ok('复制到笔记只由阅读页按钮触发', /data-e="copynote"/.test(code) && !/copyFavToNote/.test(code));
check('星级字符串', M.favStars(3), '★★★☆☆');
check('星级空值', M.favStars(0), '☆☆☆☆☆');
ok('模板里有复制到笔记按钮', /data-e="copynote"[^>]*>复制到笔记</.test(code));
{
	const h = M.varsNoteHtml({
		design: '2（睡眠条件：24h 剥夺、正常睡眠）× 2（任务类型）',
		ivs: [{ name: '睡眠条件', type: '被试内', definition: '夜间睡眠时长', levels: ['24h 剥夺', '正常睡眠'] }],
		dvs: [{ name: '警觉性', definition: '持续注意水平', measure: 'PVT 反应时' }],
		note: '未提及无关变量控制方式',
	});
	ok('笔记含标题', h.indexOf('<h2>研究设计与变量</h2>') === 0);
	ok('笔记含设计行', h.indexOf('实验设计：</b>2（睡眠条件') > 0);
	ok('笔记含自变量与水平', h.indexOf('<b>睡眠条件</b>（被试内）：夜间睡眠时长；水平：24h 剥夺') > 0);
	ok('笔记含因变量与测量', h.indexOf('<b>警觉性</b>：持续注意水平；测量：PVT 反应时') > 0);
	ok('笔记不再写入设计说明', h.indexOf('未提及无关变量控制方式') < 0 && h.indexOf('其他抽取字段') < 0);
	const inj = M.varsNoteHtml({ design: '<img src=x onerror=alert(1)>', ivs: [], dvs: [] });
	ok('笔记内容做 HTML 转义', inj.indexOf('<img') < 0 && inj.indexOf('&lt;img') > 0, inj);
}

// ===== 阅读页自定义抽取项 =====
check('readExtras 按行拆分并去空', M.readExtras('样本量\n\n 实验材料 \n统计方法'), ['样本量', '实验材料', '统计方法']);
check('readExtras 最多 12 项', M.readExtras(Array.from({ length: 20 }, (_, i) => 'x' + i).join('\n')).length, 12);
const schema = { keys: ['design', 'iv', 'question'], customs: ['样本量'] };
const vb = M.buildVarBody('responses', 'm', 'TEXT', 'off', '中文', schema);
check('提示词带上选中字段名', vb.input.indexOf('「科学问题」') >= 0 && vb.input.indexOf('- design：') >= 0, true);
check('提示词要求 items 数组', vb.input.indexOf('items：数组') >= 0, true);
check('提示词带上自定义字段名', vb.input.indexOf('「样本量」') >= 0, true);
const vb2 = M.buildVarBody('responses', 'm', 'TEXT', 'off', '中文', { keys: ['design'], customs: [] });
check('未选其他字段时不出现 items 要求', vb2.input.indexOf('items：数组') < 0, true);
const vNote = M.varsNoteHtml({ ivs: [{ name: 'A' }], items: [{ key: 'question', label: '科学问题', content: '是否会影响结果' }] });
check('笔记 HTML 含其他字段', vNote.indexOf('<b>科学问题</b>') > 0 && vNote.indexOf('是否会影响结果') > 0, true);
check('笔记纯文本含其他字段', M.varsNoteText({ items: [{ key: 'question', label: '科学问题', content: '是否会影响结果' }] }).indexOf('科学问题：是否会影响结果') >= 0, true);
check('未提及不进笔记', M.varsNoteHtml({ items: [{ key: 'q', label: '科学问题', content: '未提及' }] }).indexOf('科学问题') < 0, true);

// ===== 1.6.47 阅读页：无设计写无、移除说明、标题行加号按钮与统一宽度 =====
check('没有实验设计时设计文本写无', M.normalizeReadVars({ design: '', ivs: [] }, { keys: ['design'], customs: [] }).design, '无');
check('未提及实验设计时写无', M.normalizeReadVars({ design: '未提及' }, { keys: ['design'], customs: [] }).design, '无');
check('已有实验设计保持不变', M.normalizeReadVars({ design: '2（组别：实验、对照）' }, { keys: ['design'], customs: [] }).design, '2（组别：实验、对照）');
check('归一化移除旧说明字段', ('note' in M.normalizeReadVars({ design: '', note: '旧说明' }, { keys: ['design'], customs: [] })), false);
check('实验设计为空时提示词要求写无', vb2.input.indexOf('如果没有实验设计，直接写 "无"') >= 0, true);
ok('提示词不再要求 note 说明字段', !/- note：字符串/.test(code) && !/items 的 content、note 都必须/.test(code));
ok('笔记与阅读页都不再出现「其他抽取字段」标题', !/其他抽取字段/.test(code) && vNote.indexOf('其他抽取字段') < 0);
ok('阅读页不再渲染设计说明行', !/elOf\(doc, 'b', 'tpz-flabel', '说明'\)/.test(code));
ok('其他字段分组不再创建标题但继续渲染', /if \(!genericSec\) \{ genericSec = elOf\(doc, 'div', 'tpz-csec'\); box\.appendChild\(genericSec\); \}/.test(code) && !/mkSection\('其他抽取字段'/.test(code));
ok('变量添加按钮移入分组标题行且只显示加号', /const mkAdd = \(sec, text, fn\) => \{[\s\S]{0,400}const head = sec\.querySelector\('\.tpz-clabel'\);[\s\S]{0,80}\(head \|\| sec\)\.appendChild\(b\);/.test(code) && /function fillAddButton\(b, text\) \{[\s\S]{0,400}b\.replaceChildren\(svg\);\s*b\.title = text;\s*b\.setAttribute\('aria-label', text\);/.test(code));
ok('标题行添加按钮改为 16px 圆形并居中加号', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-clabel > \.tpz-radd \{\s*flex:0 0 16px; width:16px; min-width:16px;\s*height:16px !important; min-height:16px !important;[\s\S]{0,220}border-radius:50%;/.test(css) && /function fillAddButton[\s\S]{0,500}M8 3\.4v9\.2M3\.4 8h9\.2/.test(code));
ok('渲染时对空设计做无兜底并移除说明依赖', /normalizeReadVars\(v, schema\);/.test(code) && /if \(!t \|\| t === '未提及'\) \{ v\.design = '无'; el\.textContent = '无'; \}/.test(code) && !/String\(v\.note/.test(code) && !/mkEd\(v\.note/.test(code));

// ===== 1.6.48 阅读页：全宽文本框、16px 圆形按钮叠在文本框右上角 =====
ok('变量标签与删除按钮叠放在名称框右上角', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \{ position:relative; \}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vbtn \{ right:26px; \}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vbtn,[\s\S]{0,320}position:absolute; top:-8px; right:6px;/.test(css));
ok('操作按钮按一半尺寸缩为 16px 圆形', /width:16px; min-width:16px;\s*height:16px !important; min-height:16px !important;[\s\S]{0,340}border-radius:50%;/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-radd \{\s*width:16px; min-width:16px;\s*height:16px !important; min-height:16px !important;/.test(css));
ok('圆形按钮以细边、阴影、过渡和悬停色美化', /box-shadow:0 1px 2px rgba\(0,0,0,\.08\)/.test(css) && /transition:background-color \.14s ease, border-color \.14s ease, color \.14s ease, box-shadow \.14s ease, transform \.14s ease;/.test(css) && /rgba\(64,114,229,\.55\)/.test(css) && /rgba\(178,59,52,\.55\)/.test(css));
ok('设计/结论等字段的删除按钮放在对应标题行右侧', /if \(onDel\) lab\.appendChild\(readDelBtn\(doc, onDel\)\);/.test(code) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rrow:not\(\.is-var\) \.tpz-rlab > \.tpz-rdel \{\s*position:static; top:auto; right:auto;\s*margin:0 0 0 auto;\s*flex:0 0 16px;\s*\}/.test(css) && !/val\.appendChild\(del\)/.test(code));
ok('圆形按钮图标随 16px 尺寸缩小保持清晰', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vbtn svg \{ width:9px; height:9px; stroke-width:1\.7; \}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rdel \{ font-size:9px; line-height:1; \}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-radd \.tpz-addico,[\s\S]{0,180}width:8px; height:8px; stroke-width:1\.7;/.test(css));
ok('所有删除按钮的叉叉统一字号与字体', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rdel \{\s*font-family:inherit; font-size:9px !important; font-weight:400; line-height:1 !important;\s*\}/.test(css));
ok('变量名称右侧按钮与第一行内容垂直居中', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rrow\.is-var \.tpz-rlab \.tpz-vbtn,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rrow\.is-var \.tpz-rlab > \.tpz-rdel \{\s*top:7px;\s*\}/.test(css));
ok('实验设计下不再显示设计子标题，删除按钮移到实验设计标题行', /const titleRow = sec\.querySelector\('\.tpz-clabel'\);\s*if \(titleRow\) titleRow\.appendChild\(readDelBtn\(doc, \(\) => \{ v\.design = ''; dropField\('design'\); \}\)\);/.test(code) && /mkRow\(sec, \[\], designEd\);/.test(code) && !/elOf\(doc, 'b', 'tpz-flabel', '设计'\)/.test(code));
ok('mkRow 在没有标签时不渲染空标题行', /const labs = \(labNodes \|\| \[\]\)\.filter\(Boolean\);\s*if \(labs\.length \|\| onDel\) \{/.test(code));
ok('阅读页字段标题统一加粗', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-clabel,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-flabel \{ font-weight:600; \}/.test(css));
ok('实验设计标题行删除按钮为 16px 圆形并右对齐', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-clabel > \.tpz-rdel \{\s*position:static; top:auto; right:auto;\s*flex:0 0 16px; width:16px; min-width:16px;\s*height:16px !important; min-height:16px !important;\s*margin:0 0 0 auto;/.test(css));
ok('圆形按钮降低阴影并加入浅灰纹理', /--tpz-act-bg: linear-gradient\(180deg, #f7f7f8 0%, #ededf0 100%\);/.test(css) && /--tpz-act-tex: rgba\(120,120,130,\.06\);/.test(css) && /--tpz-act-shadow: 0 1px 1px rgba\(0,0,0,\.04\);/.test(css) && /background-image: repeating-linear-gradient\(135deg, var\(--tpz-act-tex\) 0 1px, transparent 1px 3px\), var\(--tpz-act-bg\);/.test(css) && /box-shadow: var\(--tpz-act-shadow\);/.test(css));
ok('圆形按钮悬停阴影同步降低', /box-shadow: 0 1px 2px rgba\(64,114,229,\.10\);/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rdel:hover \{[\s\S]{0,260}box-shadow: 0 1px 2px rgba\(178,59,52,\.10\);/.test(css));
ok('阅读页字段序号改为独立小标签', /let fieldNo = 0;\s*const mkSection = \(label, dot\) => \{[\s\S]{0,420}elOf\(doc, 'span', 'tpz-field-no', '#' \+ \(\+\+fieldNo\)\)/.test(code) && /elOf\(doc, 'span', 'tpz-field-name', label\)/.test(code) && /const lab = elOf\(doc, 'b', 'tpz-flabel tpz-ftitle'\);[\s\S]{0,160}elOf\(doc, 'span', 'tpz-field-no', '#' \+ \(\+\+fieldNo\)\)/.test(code) && /\.tpz-ov \.tpz-field-no \{[\s\S]{0,320}border-radius:5px;/.test(css));
ok('字段标题与序号取消加粗', /\.tpz-ov \.tpz-clabel,\s*\.tpz-ov \.tpz-flabel,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-clabel,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-flabel \{ font-weight:400; \}/.test(css));
ok('底部添加字段按钮左侧增加添加字段标题', /const head = elOf\(doc, 'div', 'tpz-faddhead'\);\s*const title = elOf\(doc, 'span', 'tpz-faddtitle', '添加字段'\);/.test(code) && /head\.appendChild\(title\);\s*head\.appendChild\(b\);\s*wrap\.appendChild\(head\);/.test(code));
ok('添加字段标题按标题行排版', /\.tpz-ov \.tpz-faddhead \{ display:flex; align-items:center; justify-content:space-between; gap:8px; \}/.test(css) && /\.tpz-ov \.tpz-faddtitle \{ font-weight:400; \}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-fpickwrap \{ align-items:stretch; \}/.test(css));
ok('按钮阴影更白且纹理更细', /--tpz-act-bg: linear-gradient\(180deg, #f9f9fa 0%, #f0f0f2 100%\);/.test(css) && /--tpz-act-tex: rgba\(120,120,130,\.045\);/.test(css) && /--tpz-act-shadow: inset 0 1px 0 rgba\(255,255,255,\.92\), 0 1px 1px rgba\(0,0,0,\.025\);/.test(css) && /repeating-linear-gradient\(135deg, var\(--tpz-act-tex\) 0 \.5px, transparent \.5px 2px\)/.test(css) && /box-shadow: inset 0 1px 0 rgba\(255,255,255,\.98\), 0 1px 2px rgba\(64,114,229,\.06\);/.test(css));
ok('右侧阅读页按钮底色更白、细纹更淡', /--tpz-act-bg: linear-gradient\(180deg, #ffffff 0%, #f6f6f8 100%\);/.test(css) && /--tpz-act-tex: rgba\(120,120,130,\.03\);/.test(css) && /--tpz-act-shadow: inset 0 1px 0 rgba\(255,255,255,\.98\), 0 1px 1px rgba\(0,0,0,\.015\);/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-clabel > \.tpz-radd,/.test(css) && /border-color:rgba\(128,128,128,\.22\);/.test(css));
ok('右侧阅读页圆形按钮整体更浅、存在感更低', /--tpz-act-bg: linear-gradient\(180deg, #ffffff 0%, #fafafb 100%\);/.test(css) && /--tpz-act-tex: rgba\(120,120,130,\.018\);/.test(css) && /--tpz-act-shadow: inset 0 1px 0 rgba\(255,255,255,\.90\), 0 1px 1px rgba\(0,0,0,\.008\);/.test(css) && /border-color:rgba\(128,128,128,\.14\);/.test(css) && /color:rgba\(99,99,106,\.68\);/.test(css));
ok('右侧阅读页文本框去边框并使用极浅灰背景', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vname,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rval > \.tpz-fv \{\s*border-color:transparent !important;\s*background:var\(--tpz-read-field-bg\);/.test(css) && /--tpz-read-field-bg: #f9f9fa;/.test(css) && /--tpz-read-field-bg: rgba\(255,255,255,\.035\);/.test(css) && /--tpz-read-field-focus: #f0f0f3;/.test(css));
ok('变量名称框为叠放的圆形按钮预留文字空间', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab:not\(:has\(\.tpz-vbtn\)\) \.tpz-vname \{\s*padding-right:28px;\s*\}/.test(css));
ok('变量名称框内按钮仅悬停或聚焦时显示', /@media \(hover:hover\) \{[\s\S]{0,520}\.tpz-rrow\.is-var \.tpz-rlab \.tpz-vbtn,[\s\S]{0,200}opacity:0;[\s\S]{0,200}pointer-events:none;/.test(css) && css.includes('.tpz-rrow.is-var .tpz-rlab:hover .tpz-vbtn') && css.includes('.tpz-rrow.is-var .tpz-rlab:focus-within .tpz-vbtn') && /opacity:1;\s*pointer-events:auto;/.test(css));
ok('圆形添加与删除按钮保持相同 16px 长宽并统一减号图标', /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-radd,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rlab \.tpz-vbtn,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rdel \{\s*width:16px; min-width:16px;\s*height:16px !important; min-height:16px !important;\s*\}/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-card \.tpz-rdel \.tpz-delico \{\s*width:8px; height:8px; stroke-width:1\.7; display:block;\s*\}/.test(css));
ok('弹窗阅读页拥有独立现代阅读区作用域', /<div class="tpz-pane tpz-readpane" data-e="pane-read" hidden>/.test(code) && /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-card \{ gap:8px; \}/.test(css) && /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-card \.tpz-clabel \.tpz-dot \{ display:none; \}/.test(css));
ok('弹窗阅读页移植全宽无边框浅灰文本框', /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-card \.tpz-rlab \{\s*flex:0 0 auto; width:100%; max-width:none;\s*display:flex; align-items:center; gap:8px; min-width:0;\s*\}/.test(css) && /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-card \.tpz-rlab \.tpz-vname,\s*\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-card \.tpz-rval > \.tpz-fv \{\s*border-color:transparent !important;\s*background:var\(--tpz-read-field-bg\);/.test(css) && /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \{\s*--tpz-read-field-bg: #f9f9fa;/.test(css) && /\.tpz-ov\.tpz-dark:not\(\.tpz-sideview\) \.tpz-readpane \{\s*--tpz-read-field-bg: rgba\(255,255,255,\.035\);/.test(css));
ok('弹窗阅读页移植 16px 圆形按钮并悬停显示', /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-radd,\s*\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-card \.tpz-rlab \.tpz-vbtn,\s*\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-card \.tpz-rdel \{\s*width:16px; min-width:16px;\s*height:16px !important; min-height:16px !important;\s*\}/.test(css) && /@media \(hover:hover\) \{\s*\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-card \.tpz-rrow\.is-var \.tpz-rlab \.tpz-vbtn,[\s\S]{0,220}opacity:0;\s*pointer-events:none;/.test(css) && /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-card \.tpz-rrow\.is-var \.tpz-rlab:hover \.tpz-vbtn,[\s\S]{0,650}opacity:1;\s*pointer-events:auto;/.test(css));
ok('弹窗阅读页底部按钮与字号控件并排布局', /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-readbar \{\s*display:grid; grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\) auto; align-items:center;\s*gap:8px; width:100%;\s*\}/.test(css) && /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-readbar \.tpz-zoom \{ margin-left:0; justify-self:end; \}/.test(css));
ok('弹窗阅读页底部按钮与字号控件同高同字色', /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-readbar \.tpz-tagbtn \{\s*height:auto !important;\s*min-height:max\(22px, calc\(var\(--tpz-fs, 13\.5px\) \* 1\.63\)\) !important;\s*font-family:inherit;\s*font-size:calc\(var\(--tpz-fs, 13\.5px\) \* 0\.889\);\s*font-weight:400;\s*line-height:1;\s*color:var\(--tpz-action-ink\);\s*\}/.test(css) && css.indexOf('/* ===== 1.6.62 弹窗阅读页') > css.indexOf('height:26px !important; min-height:26px !important;'));
ok('侧栏顶部页签与工具按钮、底部操作按钮统一为弹窗底部按钮样式', /\.tpz-sec \.tpz-sec-tab,\s*\.tpz-sec \.tpz-sec-tool,\s*\.tpz-sec \.tpz-filters \.tpz-fbtn,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-actions \.tpz-action,\s*\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-readbar \.tpz-tagbtn \{\s*height:max\(22px, calc\(var\(--tpz-fs, 13\.5px\) \* 1\.63\)\) !important;\s*min-height:max\(22px, calc\(var\(--tpz-fs, 13\.5px\) \* 1\.63\)\) !important;\s*font-family:inherit;\s*font-size:calc\(var\(--tpz-fs, 13\.5px\) \* 0\.889\);\s*font-weight:400;\s*line-height:1;\s*letter-spacing:normal;\s*color:var\(--tpz-action-ink\);\s*\}/.test(css) && css.indexOf('/* ===== 1.6.63 右侧侧边栏') > css.indexOf('/* ===== 1.6.33 右侧侧栏：所有按钮高度统一为 26px'));
ok('侧栏根节点同步字号并补齐按钮文字颜色变量', /root\.style\.setProperty\('--tpz-fs', \(sideTrans\.fontSize \|\| DEFAULT_FONT_SIZE\) \+ 'px'\)/.test(code) && /if \(fs\) root\.style\.setProperty\('--tpz-fs', fs \+ 'px'\)/.test(code) && /\.tpz-sec \{ --tpz-action-ink:#737373; \}/.test(css) && /@media \(prefers-color-scheme: dark\) \{\s*\.tpz-sec \{ --tpz-action-ink:#9a9a9a; \}/.test(css));
ok('侧栏翻译/收藏/阅读三页签文字颜色加深', /\/\* ===== 1\.6\.65 右侧侧边栏：翻译\/收藏\/阅读三页签文字颜色加深 ===== \*\/\s*\.tpz-sec \.tpz-sec-tab \{ color:#5a5a63; \}\s*@media \(prefers-color-scheme: dark\) \{\s*\.tpz-sec \.tpz-sec-tab \{ color:#c4c4cd; \}/.test(css));
ok('阅读页底部新增全文提取按钮', /<button type="button" class="tpz-tagbtn tpz-fullbtn" data-e="fulltext"[^>]*>全文提取<\/button>/.test(code) && /const rFull = mkReadBtn\('全文提取', '全文提取：当前没有打开的文献'\); rFull\.classList\.add\('tpz-fullbtn'\); rFull\.disabled = true;/.test(code) && /st\.rcardEl = q\('rcard'\); st\.fullBtn = q\('fulltext'\)/.test(code) && /sideRead\.fullBtn = rFull/.test(code) && /extractFullTextVars\(st\)/.test(code) && /extractFullTextVars\(sideRead\)/.test(code));
ok('全文提取按钮采用三列等宽布局并保留字号控件', /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-readbar \{\s*grid-template-columns:repeat\(3,minmax\(0,1fr\)\) auto;/.test(css) && /\.tpz-sec \.tpz-ov\.tpz-sideview \.tpz-readbar \{\s*grid-template-columns:repeat\(3,minmax\(0,1fr\)\);/.test(css) && /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-readpane \.tpz-readbar \.tpz-tagbtn \{[\s\S]{0,160}width:100%;/.test(css) && /<button[^>]*data-e="fulltext"[^>]*>全文提取<\/button>[\s\S]{0,320}\$\{zoom\}/.test(code));
ok('全文提取使用完整文献文本而非选区或相关章节', /st\.readText = fullText;/.test(code) && /readingFullTextFromSource\(source\)/.test(code) && /st\.vars = normalizeReadVars\(got, st\.schema\)/.test(code) && /mode: 'fulltext'/.test(code) && /readsource', 'fulltext'/.test(code) && /const readText = String\(st\.readText \|\| st\.lastText \|\| ''\);/.test(code));
ok('全文提取完成或为空时给出明确提示', /analyzeFullTextVars\(fullText, cfg, st\.schema, st, token\)/.test(code) && /已根据全文提取完成/.test(code) && /全文提取完成，未抽取到可填写内容/.test(code));
ok('阅读页底部按钮文字过长时省略并悬停显示全文', /\.tpz-ov \.tpz-readbar \.tpz-tagbtn \{\s*display:block !important; min-width:0; overflow:hidden; text-align:center;\s*white-space:nowrap; text-overflow:ellipsis;/.test(css) && /title="变量转标签">变量转标签</.test(code) && /title="复制到笔记">复制到笔记</.test(code) && /const mkReadBtn = \(label, title\) => \{[\s\S]{0,180}b\.title = title \|\| label; b\.textContent = label;/.test(code));
ok('添加字段标签文字过长时省略并悬停显示全文', /\.tpz-ov \.tpz-fpick \.tpz-fchip \{\s*display:block !important; max-width:100%; min-width:0; text-align:center;\s*white-space:nowrap; overflow:hidden; text-overflow:ellipsis;/.test(css) && /const c = elOf\(doc, 'button', 'tpz-fchip', x\.l\);\s*c\.type = 'button'; c\.title = x\.l;/.test(code));
ok('全文提取可在自动分析或选区分析进行时直接触发', /async function extractFullTextVars\(st\) \{\s*if \(!st\) return;/.test(code) && /st\.fullBtn\.disabled = !st\.itemId;/.test(code) && /sideRead\.varsBusy = true;\s*sideRead\.varsBusyText = busyText;\s*readView\.hidden = false;\s*readEmpty\.hidden = true;\s*renderReadPane\(sideRead\);/.test(code));
const px = require('fs').readFileSync(__dirname + '/../src/preferences.xhtml', 'utf8');
check('设置页有字段选择容器', /id="zbt-read-fields"/.test(px), true);
check('设置页有自定义字段输入框', /id="zbt-read-extras"/.test(px), true);

/* Zotero 自带选择弹窗须被隐藏 */
const fakeDoc = (function () {
	const mk = () => ({ children: [], appendChild(el) { this.children.push(el); }, getElementById(id) { return this.children.find(x => x.id === id) || null; } });
	const head = mk();
	const shadow = mk();
	const doc = {
		head,
		createElement(tag) { return { tag, id: '', textContent: '' }; },
		getElementById(id) { if (id === 'annotation-overlay') return { shadowRoot: shadow }; return head.children.find(x => x.id === id) || null; }
	};
	return { doc, head, shadow };
})();
M.hideZoteroSelectionPopup(fakeDoc.doc);
M.hideZoteroSelectionPopup(fakeDoc.doc);
ok('选择弹窗隐藏样式已注入文档', fakeDoc.head.children.length === 1);
ok('隐藏样式含 .selection-popup', fakeDoc.head.children[0] && fakeDoc.head.children[0].textContent.indexOf('.selection-popup{display:none') === 0);
ok('shadow root 内也注入了隐藏样式', fakeDoc.shadow.children.length === 1);


/* ---- 适配层：无 Zotero 环境下必须全部安全降级 ---- */
const adapCode = fs.readFileSync(path.join(__dirname, '..', 'src', 'adapter.js'), 'utf8');
const adap = vm.runInNewContext(adapCode + '\n;ZBTAdapter', {}, { filename: 'adapter.js' });
ok('适配层暴露 readers()', typeof adap.readers === 'function');
check('无 Zotero 时 readers 返回空数组', adap.readers(), []);
check('无 Zotero 时 docsForItem 返回空数组', adap.docsForItem(1), []);
ok('无 Zotero 时 hideSelectionPopup 返回 false', adap.hideSelectionPopup(null) === false);
ok('无 Zotero 时 hidePopupInAllReaders 返回 0', adap.hidePopupInAllReaders() === 0);

const boot = fs.readFileSync(SRC, 'utf8');
ok('startup 中载入 adapter.js（Zotero 11 allowUnsafeURL）', /loadSubScriptWithOptions\(url, \{ target: this, allowUnsafeURL: true \}\)/.test(boot) && /loader\.loadSubScript\(url, this\)/.test(boot));
ok('提供诊断入口', /Zotero\.__zbtDiag = buildDiagnostics/.test(boot));
ok('错误写入环形日志', /function logErr\(/.test(boot) && /function buildDiagnostics\(/.test(boot));

/* ---- 收藏笔记：数据块可往返，且不会破坏 HTML 注释 ---- */
const rows = [{ source: 'a--b <x>', trans: '译文', doc: 'D', time: '2026-01-01', rating: 3 }];
const body = M.favsNoteBody(rows);
ok('收藏笔记含起止标记', body.indexOf('<!--zbt-favs-start-->') === 0 && body.indexOf('<!--zbt-favs-end-->') > 0);
const enc = body.match(/<!--zbt-favs-data:([\s\S]*?)-->/)[1];
ok('数据块不含裸 --', enc.indexOf('--') < 0);
const back = M.favsDecode(enc);
check('收藏数据往返一致', back && back[0], { d: 'D', s: 'a--b <x>', t: '2026-01-01', r: '译文', p: 3 });
ok('收藏笔记转义原文', body.indexOf('&lt;x&gt;') > 0);

/* ---- 设置页：恢复常显 + 阅读字段备选 ---- */
const xhtml = fs.readFileSync(path.join(__dirname, '..', 'src', 'preferences.xhtml'), 'utf8');
ok('设置页无高级折叠残留', xhtml.indexOf('zbt-adv-want') < 0 && xhtml.indexOf('zbt-adv-wrap') < 0);
ok('设置页无测试连接按钮', xhtml.indexOf('id="zbt-test"') < 0);
ok('设置页无诊断按钮', xhtml.indexOf('id="zbt-diag"') < 0);
ok('Base URL 行常显', !/id="zbt-row-base"[^>]*hidden/.test(xhtml));
const pjs = fs.readFileSync(path.join(__dirname, '..', 'src', 'preferences.js'), 'utf8');
ok('preferences.js 构建字段复选', /function buildFieldChoices\(/.test(pjs));
ok('preferences.js 不再有高级折叠', !/function applyAdvanced\(/.test(pjs));
ok('preferences.js 收集 read.fields', /read\.fields\s*=/.test(pjs));

/* ---------- 设置页：翻译显示 ---------- */
const prefX = fs.readFileSync(path.join(__dirname, '..', 'src', 'preferences.xhtml'), 'utf8');
const prefJ = fs.readFileSync(path.join(__dirname, '..', 'src', 'preferences.js'), 'utf8');
ok('设置页含翻译显示两个弹出式选项', /id="zbt-ui-display"/.test(prefX) && /value="translation">普通模式/.test(prefX) && /value="bilingual">对照模式/.test(prefX));
ok('设置页保存 ui.display', /cfg\.ui\.display = displayValue\(\)/.test(prefJ) && /setDisplayValue\(cfg\.ui\.display/.test(prefJ));
ok('设置页有点词对照开关', /id="zbt-ui-wordlink"/.test(prefX));
ok('点词对照保存到 ui.wordLink', /cfg\.ui\.wordLink = !!wlBox\.checked/.test(prefJ));
ok('设置项改为悬停对照', /悬停对照/.test(prefX) && /悬停原文单词/.test(prefX));

console.log(`\n三页 UI 测试：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
