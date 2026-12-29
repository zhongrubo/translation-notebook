#!/usr/bin/env node
/**
 * 译读笔记（TransRead Notebook） 译文/释义 Markdown 渲染回归测试
 *
 *   node test/markdown.test.js
 *
 * 直接从 src/bootstrap.js 抽出 mdToHtml / mdEsc / mdInline / dictLinesToMd 执行，
 * 保证测的是打包进 xpi 的那份代码。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src', 'bootstrap.js');

function loadBootstrap() {
	const code = fs.readFileSync(SRC, 'utf8') + '\n;({ mdEsc, mdInline, mdToHtml, dictLinesToMd })';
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
function has(name, html, needle) {
	const ok = String(html).indexOf(needle) >= 0;
	if (ok) { pass++; return; }
	fail++;
	console.log(`✗ ${name}\n    期望包含: ${needle}\n    实际:     ${html}`);
}
function notHas(name, html, needle) {
	const ok = String(html).indexOf(needle) < 0;
	if (ok) { pass++; return; }
	fail++;
	console.log(`✗ ${name}\n    期望不包含: ${needle}\n    实际:       ${html}`);
}

const { mdEsc, mdInline, mdToHtml, dictLinesToMd } = loadBootstrap();

/* ---------- 1. 转义与安全性 ---------- */
check('空串→空 HTML', mdToHtml(''), '');
check('纯空白→空 HTML', mdToHtml('   \n\n  '), '');
check('普通文本包段落', mdToHtml('你好，世界'), '<p>你好，世界</p>');
check('尖括号被转义', mdEsc('<b>'), '&lt;b&gt;');
notHas('HTML 标签不会执行', mdToHtml('<img src=x onerror=alert(1)>'), '<img');
has('HTML 标签以实体显示', mdToHtml('<img src=x>'), '&lt;img src=x&gt;');
notHas('javascript: 链接不被渲染', mdToHtml('[x](javascript:alert(1))'), '<a href');
check('引号转义', mdEsc('a"b'), 'a&quot;b');

/* ---------- 2. 行内样式 ---------- */
check('粗体', mdInline(mdEsc('**n.** 名词')), '<strong>n.</strong> 名词');
check('行内代码', mdInline(mdEsc('`keep calm` —— 保持冷静')), '<code>keep calm</code> —— 保持冷静');
check('删除线', mdInline(mdEsc('~~弃用~~')), '<del>弃用</del>');
check('斜体', mdInline(mdEsc('*emphasis*')), '<em>emphasis</em>');
check('http 链接', mdInline(mdEsc('[原文](https://example.com/a?b=1&c=2)')),
	'<a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noreferrer noopener">原文</a>');
check('粗体里含代码', mdInline(mdEsc('**`x`**')), '<strong><code>x</code></strong>');

/* ---------- 3. 块级结构 ---------- */
check('三级标题', mdToHtml('### 释义'), '<div class="md-h3">释义</div>');
check('一级标题不会超过 h4', mdToHtml('###### 深'), '<div class="md-h4">深</div>');
check('无序列表', mdToHtml('- 第一\n- 第二'), '<ul><li>第一</li><li>第二</li></ul>');
check('有序列表', mdToHtml('1. 第一\n2. 第二'), '<ol><li>第一</li><li>第二</li></ol>');
check('中文小节标签', mdToHtml('【释义】n. 冷静'), '<div class="md-sec">释义</div><p>n. 冷静</p>');
check('分隔线', mdToHtml('---'), '<hr>');
check('引用', mdToHtml('> 引用一句'), '<blockquote>引用一句</blockquote>');
check('围栏代码块', mdToHtml('```\nconst a = 1 < 2;\n```'),
	'<pre><code>const a = 1 &lt; 2;</code></pre>');
check('段落内换行保留', mdToHtml('第一行\n第二行'), '<p>第一行<br>第二行</p>');
check('列表结束后接段落', mdToHtml('- a\n\n正文'), '<ul><li>a</li></ul><p>正文</p>');
check('列表类型切换', mdToHtml('- a\n1. b'), '<ul><li>a</li></ul><ol><li>b</li></ol>');

/* ---------- 4. 真实形态：Markdown 单词释义 ---------- */
const wordMd = [
	'### 释义',
	'1. **n.** 冷静；镇静 —— 不受情绪左右的状态',
	'2. **v.** 使冷静；平息',
	'',
	'### 理解',
	'核心是“从激动回到平静”，由外部状态也可指人。',
	'',
	'### 用法',
	'- `keep calm` —— Keep calm and carry on.（保持冷静，继续前行。）',
	'- `calm down` —— She calmed down after a while.（她过了一会儿平静下来。）',
].join('\n');
const wordHtml = mdToHtml(wordMd);
has('单词释义：小节标题', wordHtml, '<div class="md-h3">释义</div>');
has('单词释义：有序列表', wordHtml, '<ol>');
has('单词释义：词性加粗', wordHtml, '<strong>n.</strong>');
has('单词释义：搭配代码', wordHtml, '<code>keep calm</code>');
has('单词释义：理解段落', wordHtml, '<p>核心是“从激动回到平静”，由外部状态也可指人。</p>');
notHas('单词释义：不残留星号', wordHtml, '**');
notHas('单词释义：不残留井号', wordHtml, '###');
notHas('单词释义：不残留反引号', wordHtml, '`');

/* ---------- 5. 词典条目转 Markdown ---------- */
check('词典词性条目', dictLinesToMd(['n. 冷静；镇静', 'v. 使平静']),
	'- **n.** 冷静；镇静\n- **v.** 使平静');
check('词典普通条目', dictLinesToMd(['柯林斯高阶', 'adj. 平静的']),
	'- 柯林斯高阶\n- **adj.** 平静的');
check('词典空行过滤', dictLinesToMd(['', '  ', 'n. x']), '- **n.** x');
has('词典条目渲染成列表', mdToHtml(dictLinesToMd(['n. 冷静', 'v. 使平静'])),
	'<ul><li><strong>n.</strong> 冷静</li><li><strong>v.</strong> 使平静</li></ul>');

/* ---------- 6. 纯译文（无 Markdown 语法）不受影响 ---------- */
check('纯译文原样呈现', mdToHtml('The quick brown fox jumps over the lazy dog. 敏捷的棕色狐狸跳过了懒狗。'),
	'<p>The quick brown fox jumps over the lazy dog. 敏捷的棕色狐狸跳过了懒狗。</p>');
check('译文多段', mdToHtml('第一段。\n\n第二段。'), '<p>第一段。</p><p>第二段。</p>');

console.log(`\nMarkdown 渲染测试：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
