#!/usr/bin/env node
/**
 * 译读笔记（TransRead Notebook） 地址解析 / 协议适配回归测试
 *
 *   node test/endpoint.test.js          单元测试（离线）
 *   node test/endpoint.test.js --live   额外跑真实请求（读取本机 Zotero 里已保存的 Key）
 *
 * 直接从 src/bootstrap.js 里抽出待测函数执行，保证测的是打包进去的那份代码。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const https = require('https');

const SRC = path.join(__dirname, '..', 'src', 'bootstrap.js');

function loadBootstrap() {
	const code = fs.readFileSync(SRC, 'utf8') + '\n;({ resolveAiEndpoint, buildAiBody, extractAiText, aiHttpError, httpRequest, aiTranslate })';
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
	return { api, sandbox };
}

let pass = 0, fail = 0;
function check(name, actual, expected) {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	if (ok) { pass++; return; }
	fail++;
	console.log(`✗ ${name}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
}
function throws(name, fn, re) {
	try { fn(); } catch (e) {
		if (re.test(String(e.message))) { pass++; return; }
		fail++; console.log(`✗ ${name}\n    错误信息不匹配：${e.message}`);
		return;
	}
	fail++; console.log(`✗ ${name}\n    预期抛错，但没有抛`);
}

const { api, sandbox } = loadBootstrap();

/* ---------- 1. 地址解析 ---------- */
const urlCases = [
	// [输入, 期望 url, 期望 mode]
	['https://api.deepseek.com/v1', 'https://api.deepseek.com/v1/chat/completions', 'chat'],
	['https://api.deepseek.com/v1/', 'https://api.deepseek.com/v1/chat/completions', 'chat'],
	['  https://api.deepseek.com/v1  ', 'https://api.deepseek.com/v1/chat/completions', 'chat'],
	['https://api.deepseek.com/v1/chat/completions', 'https://api.deepseek.com/v1/chat/completions', 'chat'],
	['https://api.deepseek.com/v1/chat/completions/', 'https://api.deepseek.com/v1/chat/completions', 'chat'],
	// 用户实际配置：火山方舟 Responses 接口
	['https://ark.cn-beijing.volces.com/api/v3/responses', 'https://ark.cn-beijing.volces.com/api/v3/responses', 'responses'],
	['https://ark.cn-beijing.volces.com/api/v3/responses/', 'https://ark.cn-beijing.volces.com/api/v3/responses', 'responses'],
	['https://ark.cn-beijing.volces.com/api/v3', 'https://ark.cn-beijing.volces.com/api/v3/chat/completions', 'chat'],
	['http://localhost:11434/v1', 'http://localhost:11434/v1/chat/completions', 'chat'],
	['https://generativelanguage.googleapis.com/v1beta/openai', 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', 'chat'],
];
for (const [input, url, mode] of urlCases) {
	check('resolve ' + JSON.stringify(input), api.resolveAiEndpoint(input), { url, mode });
}
throws('空地址应报错', () => api.resolveAiEndpoint('   '), /接口地址无效/);
throws('缺协议应报错', () => api.resolveAiEndpoint('api.deepseek.com/v1'), /接口地址无效/);

/* ---------- 2. 请求体：两种协议 ---------- */
check('chat 请求体', api.buildAiBody('chat', 'gpt-4o-mini', 'hi'), {
	model: 'gpt-4o-mini',
	messages: [
		{ role: 'system', content: 'You are a precise academic translator. Output only the translation.' },
		{ role: 'user', content: 'hi' },
	],
	temperature: 0.2, stream: false,
});
check('responses 请求体（不得含 messages）', api.buildAiBody('responses', 'm', 'hi'), {
	model: 'm', instructions: 'You are a precise academic translator. Output only the translation.',
	input: 'hi', temperature: 0.2, stream: false,
});
check('可覆盖 system prompt（逐句对照）', api.buildAiBody('chat', 'm', 'hi', undefined, 'SYS').messages[0], {
	role: 'system', content: 'SYS',
});
check('responses 也可覆盖 instructions', api.buildAiBody('responses', 'm', 'hi', undefined, 'SYS').instructions, 'SYS');

/* ---------- 3. 返回解析 ---------- */
const chatResp = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'chat.json'), 'utf8'));
const respResp = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'responses.json'), 'utf8'));
check('chat 解析', api.extractAiText('chat', chatResp), '你好，世界。');
check('responses 解析（跳过 reasoning 条目）', api.extractAiText('responses', respResp), '敏捷的棕色狐狸跳过了那只懒狗。');
check('responses 带 output_text 简写', api.extractAiText('responses', { output_text: '直接文本' }), '直接文本');
check('chat 数组式 content', api.extractAiText('chat', { choices: [{ message: { content: [{ text: 'a' }, { text: 'b' }] } }] }), 'ab');
check('空返回', api.extractAiText('chat', {}), '');

/* ---------- 4. 错误信息可读性 ---------- */
const e404 = api.aiHttpError({ status: 404, text: JSON.stringify({ error: { code: 'InvalidAction', message: 'The specified action is invalid' } }) }, 'https://x/api/v3/responses/chat/completions');
check('404 带状态码与服务商原文', /^HTTP 404：The specified action is invalid\n（.*responses\/chat\/completions.*）$/.test(e404.message), true);
const e401 = api.aiHttpError({ status: 401, text: JSON.stringify({ error: { message: 'The API key format is incorrect.' } }) }, 'https://x/v1/chat/completions');
check('401 提示 Key 问题', /HTTP 401：The API key format is incorrect\.\n（API Key 无效.*）/.test(e401.message), true);
const e400 = api.aiHttpError({ status: 400, text: JSON.stringify({ error: { message: 'json: unknown field "messages"' } }) }, 'https://x/responses');
check('400 带原文与协议提示', /unknown field "messages"[\s\S]*（常见原因：模型名不对/.test(e400.message), true);
const eHtml = api.aiHttpError({ status: 502, text: '<html>bad gateway</html>' }, 'https://x');
check('非 JSON 错误体也能显示', /HTTP 502：<html>bad gateway<\/html>/.test(eHtml.message), true);

/* ---------- 5. Zotero.HTTP 拒绝（非 2xx）时能否还原成可读错误 ---------- */
const cfgFor = (base, display) => ({ ai: { provider: 'custom', base, model: 'm', key: 'k', source: 'auto', target: '中文', prompt: 'Translate into {target}: {text}', wordPrompt: 'word: {word}' }, ui: { display: display || 'translation' } });
function mockTransport(impl) { sandbox.Zotero.HTTP = { request: impl }; }

async function transportTests() {
	// Zotero 对 404 会 reject 一个 UnexpectedStatusException，带有 .status 与 .xmlhttp
	mockTransport(() => Promise.reject(Object.assign(new Error('HTTP 404 Not Found'), {
		status: 404,
		xmlhttp: { status: 404, responseText: '{"error":{"code":"InvalidAction","message":"The specified action is invalid"}}' },
	})));
	const r404 = await api.httpRequest('POST', 'https://x/api/v3/responses/chat/completions', { headers: {}, body: '{}' });
	check('reject 被还原成响应', r404.status, 404);
	check('响应体被保留', /InvalidAction/.test(r404.text), true);
	let msg = '';
	try { await api.aiTranslate('Hello world.', false, cfgFor('https://x/api/v3/responses')); } catch (e) { msg = e.message; }
	check('aiTranslate 报出 HTTP 404 而非“网络错误”', /^HTTP 404：The specified action is invalid/.test(msg), true);
	check('错误里带上真实请求端点', /https:\/\/x\/api\/v3\/responses/.test(msg), true);

	// 真·网络异常（无状态码）仍应报网络错误
	mockTransport(() => Promise.reject(new Error('connection refused')));
	let netMsg = '';
	try { await api.httpRequest('POST', 'https://127.0.0.1:1/v1/chat/completions', {}); } catch (e) { netMsg = e.message; }
	check('无状态码仍报网络错误', /^网络错误：/.test(netMsg), true);
}

/* ---------- 6. aiTranslate 全链路（模拟传输层）---------- */
async function translateTests() {
	mockTransport(() => Promise.resolve({ status: 200, responseText: fs.readFileSync(path.join(__dirname, 'fixtures', 'chat.json'), 'utf8') }));
	check('chat 模式译文', await api.aiTranslate('Hello world.', false, cfgFor('https://api.deepseek.com/v1')), '你好，世界。');

	mockTransport(() => Promise.resolve({ status: 200, responseText: fs.readFileSync(path.join(__dirname, 'fixtures', 'responses.json'), 'utf8') }));
	check('responses 模式译文', await api.aiTranslate('The quick brown fox.', false, cfgFor('https://ark.cn-beijing.volces.com/api/v3/responses')), '敏捷的棕色狐狸跳过了那只懒狗。');

	// 校验真正发出去的 URL 与请求体
	let seen = null;
	mockTransport((method, url, opts) => { seen = { method, url, body: JSON.parse(opts.body) }; return Promise.resolve({ status: 200, responseText: JSON.stringify(chatResp) }); });
	await api.aiTranslate('Hello world.', false, cfgFor('https://ark.cn-beijing.volces.com/api/v3/responses/'));
	check('responses 端点原样发送（无重复后缀）', seen.url, 'https://ark.cn-beijing.volces.com/api/v3/responses');
	check('responses 不带 messages 字段', 'messages' in seen.body, false);
	check('responses 带 input', typeof seen.body.input, 'string');

	await api.aiTranslate('Hello there.', false, cfgFor('https://api.deepseek.com/v1'));
	check('Base URL 自动补 /chat/completions', seen.url, 'https://api.deepseek.com/v1/chat/completions');
	check('chat 带 messages', Array.isArray(seen.body.messages), true);

	// 逐句对照：system prompt 要求每句译文一行；与普通模式缓存分开
	let biSeen = null;
	mockTransport((method, url, opts) => { biSeen = { url, body: JSON.parse(opts.body) }; return Promise.resolve({ status: 200, responseText: JSON.stringify(chatResp) }); });
	await api.aiTranslate('First. Second.', false, cfgFor('https://api.deepseek.com/v1', 'bilingual'));
	check('逐句模式 system 带单行指令', /one translated sentence per line/i.test(biSeen.body.messages[0].content), true);
	await api.aiTranslate('First. Second.', false, cfgFor('https://api.deepseek.com/v1', 'translation'));
	check('普通模式不带逐句指令', /one translated sentence per line/i.test(biSeen.body.messages[0].content), false);

	let calls = 0;
	mockTransport((method, url, opts) => { calls++; return Promise.resolve({ status: 200, responseText: JSON.stringify(chatResp) }); });
	await api.aiTranslate('Cache split.', false, cfgFor('https://api.deepseek.com/v1', 'bilingual'));
	const afterBi = calls;
	await api.aiTranslate('Cache split.', false, cfgFor('https://api.deepseek.com/v1', 'translation'));
	check('两种显示模式的缓存互不串用', calls, afterBi + 1);
}

/* ---------- 7. （可选）真实请求 ---------- */
async function live() {
	const cfgPath = path.join(process.env.HOME, 'Library/Application Support/Zotero/Profiles/2j81zg9r.default/zotero-better-translate.json');
	const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')).ai;
	const post = (url, body) => new Promise((resolve, reject) => {
		const req = https.request(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key },
			timeout: 60000,
		}, (res) => {
			let t = '';
			res.setEncoding('utf8');
			res.on('data', (d) => (t += d));
			res.on('end', () => resolve({ status: res.statusCode, text: t }));
		});
		req.on('error', reject);
		req.on('timeout', () => req.destroy(new Error('timeout')));
		req.end(JSON.stringify(body));
	});

	// 旧逻辑：无条件补 /chat/completions
	const oldUrl = String(cfg.base).replace(/\/+$/, '') + '/chat/completions';
	const oldRes = await post(oldUrl, api.buildAiBody('chat', cfg.model, 'Translate to Chinese: Hello world.'));
	check('旧逻辑复现故障（404）', oldRes.status, 404);
	console.log(`  旧 URL: ${oldUrl}\n  旧 返回: HTTP ${oldRes.status} ${oldRes.text.slice(0, 120)}`);

	// 新逻辑
	const { url, mode } = api.resolveAiEndpoint(cfg.base);
	const newRes = await post(url, api.buildAiBody(mode, cfg.model, 'Translate to Chinese: The quick brown fox jumps over the lazy dog.'));
	const text = api.extractAiText(mode, JSON.parse(newRes.text));
	check('新逻辑请求成功（200）', newRes.status, 200);
	check('新逻辑拿到中文译文', /[\u4e00-\u9fff]/.test(text), true);
	console.log(`  新 URL: ${url}（${mode}）\n  新 译文: ${text}`);
}

/* ---------- run ---------- */
(async () => {
	await transportTests();
	await translateTests();
	if (process.argv.includes('--live')) await live();
	console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
	process.exit(fail ? 1 : 0);
})();
