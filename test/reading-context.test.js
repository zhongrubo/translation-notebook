#!/usr/bin/env node
/**
 * 译读笔记（TransRead Notebook） 阅读页结构化定位回归测试
 *
 *   node test/reading-context.test.js
 *
 * 覆盖：按论文章节定位摘要/方法/结果、字段到章节映射、预算裁剪、
 * 缺失章节回退，以及打开文献后自动触发的代码链路。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src', 'bootstrap.js');
const code = fs.readFileSync(SRC, 'utf8');

function load(zotero) {
	const sandbox = {
		Services: { prefs: { setCharPref() {}, getCharPref: () => '' } },
		Zotero: zotero || { debug() {}, HTTP: null },
		console,
		XMLHttpRequest: function () {},
		PathUtils: {},
		IOUtils: {},
		Components: {},
	};
	sandbox.globalThis = sandbox;
	return vm.runInNewContext(code + '\n;({ readingSectionCats, readingMajorTitle, readingBuildSections, readingNeededCategories, readingPickSections, readingExcerptFromStructure, readingExcerptFromPlainText, readingFullTextFromStructure, readingFullTextFromSource, readingOpenReaderForItem, buildVarBody })', sandbox, { filename: 'bootstrap.js' });
}

const M = load();
let pass = 0, fail = 0;
function ok(name, cond, hint) {
	if (cond) { pass++; return; }
	fail++;
	console.log('✗ ' + name + (hint ? ' — ' + hint : ''));
}

function block(type, text, page) {
	return { type, anchor: { pageRects: [[page == null ? 0 : page, 0, 0, 10, 10]] }, content: [{ text }] };
}
function structure() {
	const content = [
		block('heading', 'Demo paper'),
		block('paragraph', 'Abstract This study tested a design with two conditions.'),
		block('heading', 'Introduction'),
		block('paragraph', 'INTRODUCTION_ONLY: background and rationale.'),
		block('heading', 'Methods'),
		block('paragraph', 'METHODS_BODY: participants and procedure.'),
		block('heading', 'Participants'),
		block('paragraph', 'PARTICIPANTS_BODY: sixty children took part.'),
		block('heading', 'Results'),
		block('paragraph', 'RESULTS_BODY: the main outcome was observed.'),
		block('heading', 'Discussion'),
		block('paragraph', 'DISCUSSION_ONLY: interpretation of the findings.'),
		block('heading', 'References'),
		block('paragraph', 'REFERENCES_ONLY: Smith, J. (2020).')
	];
	return {
		metadata: { source: { properties: { Title: 'Demo paper' } } },
		catalog: {
			outline: [
				{ title: 'Introduction', ref: [2] },
				{ title: 'Methods', ref: [4], children: [{ title: 'Participants', ref: [6] }] },
				{ title: 'Results', ref: [8] },
				{ title: 'Discussion', ref: [10] },
				{ title: 'References', ref: [12] }
			]
		},
		content
	};
}

/* ---------- 章节识别 ---------- */
const cats = M.readingSectionCats('Results and discussion');
ok('结果与讨论合并标题同时归入 results 和 discussion', cats.has('results') && cats.has('discussion'));
ok('参考文献归入 ignore', M.readingSectionCats('References').has('ignore'));
ok('方法章节带编号时仍能识别并剥去编号', M.readingMajorTitle('2.1. Methods') && M.readingSectionCats('2.1. Methods').has('methods'));

const secs = M.readingBuildSections(structure());
const methods = secs.find(s => s.title === 'Methods');
const abstract = secs.find(s => s.title === 'Abstract');
ok('无标题 Abstract 能从正文段首定位', !!abstract && /Abstract/.test(abstract.text));
ok('Methods 的章节范围包含子标题 Participants', !!methods && /PARTICIPANTS_BODY/.test(methods.text));
ok('Abstract 不吞掉 Introduction', !!abstract && !/INTRODUCTION_ONLY/.test(abstract.text));
ok('Methods 在 Results 前结束', !!methods && !/RESULTS_BODY/.test(methods.text));

/* ---------- 字段映射与裁剪 ---------- */
const designNeed = M.readingNeededCategories(['design', 'iv', 'dv', 'cv'], []);
ok('实验设计类字段只需摘要、方法、结果', designNeed.has('abstract') && designNeed.has('methods') && designNeed.has('results') && !designNeed.has('intro') && !designNeed.has('discussion'));
const qNeed = M.readingNeededCategories(['question', 'hypothesis'], []);
ok('问题/假设字段只定位摘要与引言', qNeed.has('intro') && !qNeed.has('methods') && !qNeed.has('results'));

const ex = M.readingExcerptFromStructure(structure(), { keys: ['design', 'iv', 'dv', 'cv'], customs: [] });
const titles = ex.sections.map(s => s.title);
ok('默认阅读字段只发送 Abstract/Methods/Results 章节', titles.indexOf('Abstract') >= 0 && titles.indexOf('Methods') >= 0 && titles.indexOf('Results') >= 0 && titles.indexOf('Introduction') < 0 && titles.indexOf('Discussion') < 0 && titles.indexOf('References') < 0);
ok('发送文本不含引言、讨论与参考文献正文', ex.text.indexOf('INTRODUCTION_ONLY') < 0 && ex.text.indexOf('DISCUSSION_ONLY') < 0 && ex.text.indexOf('REFERENCES_ONLY') < 0);
ok('发送文本保留选中章节正文', ex.text.indexOf('METHODS_BODY') >= 0 && ex.text.indexOf('RESULTS_BODY') >= 0 && ex.text.indexOf('PARTICIPANTS_BODY') >= 0);

const qEx = M.readingExcerptFromStructure(structure(), { keys: ['question'], customs: [] });
ok('问题字段只读取摘要与引言', qEx.text.indexOf('INTRODUCTION_ONLY') >= 0 && qEx.text.indexOf('METHODS_BODY') < 0 && qEx.text.indexOf('RESULTS_BODY') < 0);

/* ---------- 字符预算 ---------- */
function longStructure() {
	const a = 'A'.repeat(4200), m = 'M'.repeat(22000), r = 'R'.repeat(22000);
	return {
		metadata: { source: { properties: { Title: 'Long paper' } } },
		catalog: { outline: [{ title: 'Methods', ref: [2] }, { title: 'Results', ref: [4] }] },
		content: [
			block('paragraph', 'Abstract ' + a),
			block('heading', 'Methods'),
			block('paragraph', m),
			block('heading', 'Results'),
			block('paragraph', r)
		]
	};
}
const budgeted = M.readingExcerptFromStructure(longStructure(), { keys: ['design', 'iv', 'dv', 'cv'], customs: [] });
const sent = budgeted.sections.reduce((n, s) => n + s.sentChars, 0);
ok('发送正文总量受 16000 字符预算限制', sent <= 16000 && sent > 0, 'sent=' + sent);
ok('超长章节被裁剪并标记', budgeted.sections.some(s => s.truncated) && /按字符预算截断/.test(budgeted.text));
ok('超长文献仍保留摘要、方法和结果定位', budgeted.sections.some(s => s.title === 'Abstract') && budgeted.sections.some(s => s.title === 'Methods') && budgeted.sections.some(s => s.title === 'Results'));

/* ---------- 结构不完整时的回退 ---------- */
const fallbackStruct = {
	metadata: { source: { properties: { Title: 'No Results heading' } } },
	catalog: { outline: [{ title: 'Methods', ref: [0] }, { title: 'Outcome patterns', ref: [2] }] },
	content: [
		block('heading', 'Methods'),
		block('paragraph', 'METHODS_BODY: design and procedure.'),
		block('heading', 'Outcome patterns'),
		block('paragraph', 'OUTCOME_BODY: measured after the task.')
	]
};
const fb = M.readingExcerptFromStructure(fallbackStruct, { keys: ['design'], customs: [] });
ok('缺失 Results 标题时回退读取相关正文', fb.fallback && fb.text.indexOf('OUTCOME_BODY') >= 0);
const fbBudget = M.readingExcerptFromStructure(fallbackStruct, { keys: ['design'], customs: [] }, { maxChars: 100 });
ok('回退正文也受字符预算限制', fbBudget.fallback && fbBudget.sections.reduce((n, s) => n + s.sentChars, 0) <= 100 && /按字符预算截断/.test(fbBudget.text));

/* ---------- 不支持 SDT 时的纯文本回退 ---------- */
const plain = [
	'Abstract', 'PLAIN_ABSTRACT: this paper tested two conditions.', '',
	'Methods', 'PLAIN_METHODS: participants and materials.', '',
	'Results', 'PLAIN_RESULTS: outcome was higher.', '',
	'References', 'PLAIN_REFERENCES: Smith 2020.'
].join('\n');
const plainEx = M.readingExcerptFromPlainText(plain, { keys: ['design'], customs: [] });
ok('纯文本回退仍按标题选择摘要、方法、结果', plainEx.text.indexOf('PLAIN_ABSTRACT') >= 0 && plainEx.text.indexOf('PLAIN_METHODS') >= 0 && plainEx.text.indexOf('PLAIN_RESULTS') >= 0 && plainEx.text.indexOf('PLAIN_REFERENCES') < 0);

/* ---------- 全文提取 ---------- */
const fullStruct = M.readingFullTextFromStructure(structure());
ok('全文提取包含引言、讨论与参考文献全文', fullStruct.indexOf('INTRODUCTION_ONLY') >= 0 && fullStruct.indexOf('DISCUSSION_ONLY') >= 0 && fullStruct.indexOf('REFERENCES_ONLY') >= 0);
const fullPlain = M.readingFullTextFromSource({ mode: 'text', text: plain });
ok('纯文本全文提取保留整篇正文', fullPlain.indexOf('PLAIN_ABSTRACT') >= 0 && fullPlain.indexOf('PLAIN_METHODS') >= 0 && fullPlain.indexOf('PLAIN_RESULTS') >= 0 && fullPlain.indexOf('PLAIN_REFERENCES') >= 0);
ok('全文提取不受 16000 字符预算限制', M.readingFullTextFromStructure(longStructure()).length > 40000);
const fullBody = M.buildVarBody('chat', 'm', 'FULL_TEXT', 'off', '中文', { keys: ['design'], customs: [] }, true);
const normalBody = M.buildVarBody('chat', 'm', 'EXCERPT', 'off', '中文', { keys: ['design'], customs: [] });
const fullPrompt = fullBody.messages[1].content;
const normalPrompt = normalBody.messages[1].content;
ok('全文提取提示词明确要求综合全文各章节', fullPrompt.indexOf('文献全文') >= 0 && fullPrompt.indexOf('综合全文抽取') >= 0 && fullPrompt.indexOf('综合全文各章节的信息') >= 0);
ok('普通自动提取仍使用相关章节提示词', normalPrompt.indexOf('可能只包含与当前字段相关的摘要、方法、结果等章节') >= 0 && normalPrompt.indexOf('未提供的章节或内容不要推测') >= 0);
ok('阅读页底部全文提取按钮与整篇读取链路', /class="tpz-tagbtn tpz-fullbtn" data-e="fulltext"[^>]*>全文提取/.test(code) && /const rFull = mkReadBtn\('全文提取', '全文提取：当前没有打开的文献'\); rFull\.classList\.add\('tpz-fullbtn'\); rFull\.disabled = true;/.test(code) && /function readingFullTextFromStructure/.test(code) && /function readingFullTextFromSource/.test(code) && /async function extractFullTextVars/.test(code) && /readingFullTextFromSource\(source\)/.test(code) && /aiVars\(fullText, cfg, st\.schema, true\)/.test(code));

/* ---------- 自动触发链路 ---------- */
ok('打开文献后自动读取并跳过选区依赖', /function readingOpenReaderForItem/.test(code) && /function readingAutoEntry/.test(code) && /if \(!src \|\| !src\.lastText\) \{ syncAutoRead\(reader\); return; \}/.test(code) && /if \(!reader\) return;/.test(code));
ok('后台同步会在非阅读页签启动文献级提取', /else syncReadOnOpen\(\);/.test(code) && /function syncReadOnOpen|const syncReadOnOpen/.test(code) && /readingAutoEntry\(reader\.itemID, schema\)/.test(code));
ok('优先使用 Zotero 结构化文档文本并提供全文回退', /Zotero\.SDT\.getReader\(itemID/.test(code) && /Zotero\.PDFWorker\.getFullText\(itemID/.test(code));
ok('阅读页提示已改为打开文献自动提取', /打开 PDF 文献后自动定位摘要、方法与结果并提取/.test(code));
ok('阅读提示词限定为已提供的相关章节', /可能只包含与当前字段相关的摘要、方法、结果等章节/.test(code) && /未提供的章节或内容不要推测/.test(code));


/* ---------- 打开阅读器解析 ---------- */
const fakeDoc = { visibilityState: 'visible', hasFocus: () => true };
const fakeReader = { itemID: 24419, _isTabClosed: false, _iframeWindow: { document: fakeDoc } };
const otherReader = { itemID: 99999, _isTabClosed: false, _iframeWindow: { document: { visibilityState: 'hidden', hasFocus: () => false } } };
const M2 = load({
	debug() {}, HTTP: null,
	Reader: { _readers: [otherReader, fakeReader] },
	Items: { get(id) { return id === 3548 ? { getAttachments: () => [24419] } : null; } }
});
ok('父条目可定位到打开的子附件 PDF', M2.readingOpenReaderForItem(3548) === fakeReader);
ok('附件条目可直接定位打开的阅读器', M2.readingOpenReaderForItem(24419) === fakeReader);
ok('没有打开阅读器的条目返回空', M2.readingOpenReaderForItem(777) === null);
ok('当前条目为空时选择可见的已打开阅读器', M2.readingOpenReaderForItem(0) === fakeReader);

if (fail) {
	console.log('\n阅读页结构化定位测试：' + pass + ' 通过，' + fail + ' 失败');
	process.exit(1);
}
console.log('阅读页结构化定位测试：' + pass + ' 通过，0 失败');
