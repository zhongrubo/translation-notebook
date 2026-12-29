#!/usr/bin/env node
/**
 * 译读笔记（TransRead Notebook） 「单词 / 短语」判定回归测试
 *
 *   node test/word.test.js
 *
 * 直接从 src/bootstrap.js 抽出 extractWord 执行，
 * 保证选单词一定走单词通道，选短语/句子/段落一定走 AI 翻译。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src', 'bootstrap.js');

function loadBootstrap() {
	const code = fs.readFileSync(SRC, 'utf8') + '\n;({ extractWord })';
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
	return vm.runInNewContext(code, sandbox, { filename: 'bootstrap.js' });
}

let pass = 0, fail = 0;
function check(name, actual, expected) {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	if (ok) { pass++; return; }
	fail++;
	console.log(`✗ ${name}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
}

const { extractWord } = loadBootstrap();
const isSingleWord = (t) => !!extractWord(t);

/* ---------- 1. 单词：应识别 ---------- */
const words = [
	['calm', 'calm'],
	['Calm', 'Calm'],
	['calm,', 'calm'],
	['calm.', 'calm'],
	['calm;', 'calm'],
	['calm!', 'calm'],
	['"calm"', 'calm'],
	['“calm”', 'calm'],
	['(calm)', 'calm'],
	['[calm]', 'calm'],
	['calm’', 'calm'],
	['  calm  ', 'calm'],
	['well-known', 'well-known'],
	["student's", "student's"],
	['students’', 'students'],
	['U.S.A', 'U.S.A'],
	['e.g', 'e.g'],
	['COVID-19', 'COVID-19'],
	['3D', '3D'],
	['naïve', 'naïve'],
	['Straße', 'Straße'],
	['trans- lation', 'trans-lation'],
];
for (const [input, expected] of words) {
	check(`单词「${input}」`, extractWord(input), expected);
	if (isSingleWord(input) !== true) { fail++; console.log(`✗ isSingleWord('${input}') 应为 true`); } else pass++;
}

/* ---------- 2. 短语 / 句子 / 段落 / 篇章：应走 AI 翻译 ---------- */
const texts = [
	'calm down',
	'machine learning',
	'The quick brown fox jumps over the lazy dog.',
	'This study shows that attention works.',
	'本研究表明，注意力机制效果更好。',
	'冷静',
	'锻炼',
	'第一段。\n\n第二段。',
	'a b',
	'calm - down',
	'2024',
	'---',
	'',
	'   ',
	'calm\ndown',
];
for (const input of texts) {
	check(`非单词「${JSON.stringify(input)}」`, extractWord(input), '');
	if (isSingleWord(input) !== false) { fail++; console.log(`✗ isSingleWord(${JSON.stringify(input)}) 应为 false`); } else pass++;
}

/* ---------- 3. 边界 ---------- */
check('超长单 token 不算单词', extractWord('a'.repeat(46)), '');
check('45 字符单 token 算单词', extractWord('a'.repeat(45)), 'a'.repeat(45));
check('纯数字不算单词', extractWord('12345'), '');
check('下划线词不算单词', extractWord('snake_case'), '');
check('含空格的不算单词', extractWord('two words'), '');
check('单词中间的点保留', extractWord('Mr. Smith'), '');

/* ---------- 4. 单词 / 短语 分流（runTranslate） ---------- */
function loadRunner() {
	const code = fs.readFileSync(SRC, 'utf8') + '\n;({ runTranslate })';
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
	const api = vm.runInNewContext(code, sandbox, { filename: 'bootstrap.js' });
	sandbox.__api = api;
	return sandbox;
}
function fakeState() {
	return {
		busy: false, seq: 0, resultText: '', outRendered: '', err: false, note: '',
		forceOut: false, outDirty: false, outEl: null, phonEl: null, noteEl: null,
		titleEl: null, ovEl: null, engineLabel: '', wordText: '', wordPhon: null, doc: { activeElement: null },
	};
}

(async () => {
	const box = loadRunner();
	const calls = [];
	box.renderUI = () => {};
	box.dictLookup = async (w) => { calls.push('dict:' + w); return { text: '- **n.** 冷静', phon: null }; };
	box.aiTranslate = async (t, w) => { calls.push('ai:' + t + '|word=' + w); return '译文'; };

	box.loadSettings = () => ({ dict: { provider: 'youdao' }, ai: {} });
	let st = fakeState();
	await box.__api.runTranslate(st, 'calm');
	check('单词走词典通道', calls.splice(0), ['dict:calm']);
	check('单词标题为词典', st.engineLabel, '词典');

	st = fakeState();
	await box.__api.runTranslate(st, '“calm,”');
	check('带引号逗号的单词走词典（去除标点）', calls.splice(0), ['dict:calm']);

	st = fakeState();
	await box.__api.runTranslate(st, 'calm down');
	check('短语走 AI 翻译', calls.splice(0), ['ai:calm down|word=false']);

	st = fakeState();
	await box.__api.runTranslate(st, 'This is a full sentence.');
	check('句子走 AI 翻译', calls.splice(0), ['ai:This is a full sentence.|word=false']);

	st = fakeState();
	await box.__api.runTranslate(st, '本研究表明，注意力机制效果更好。');
	check('中文句子走 AI 翻译', calls.splice(0), ['ai:本研究表明，注意力机制效果更好。|word=false']);

	// 词典失败 → 回退到 AI 单词讲解（仍用单词提示词）
	box.dictLookup = async (w) => { calls.push('dict:' + w); throw new Error('HTTP 403'); };
	st = fakeState();
	await box.__api.runTranslate(st, 'calm');
	check('词典失败改用 AI 单词讲解', calls.splice(0), ['dict:calm', 'ai:calm|word=true']);
	check('失败后标题切到单词模式', st.engineLabel, '单词');

	// 词典关闭 → 直接 AI 单词讲解
	box.loadSettings = () => ({ dict: { provider: 'off' }, ai: {} });
	st = fakeState();
	await box.__api.runTranslate(st, 'calm');
	check('词典关闭时单词仍走单词讲解', calls.splice(0), ['ai:calm|word=true']);
	check('词典关闭时的提示', st.note.indexOf('词典已关闭，单词改走 AI 讲解') === 0, true);

	console.log(`\n单词判定测试：${pass} 通过，${fail} 失败`);
	process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
