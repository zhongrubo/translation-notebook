#!/usr/bin/env node
/**
 * 译读笔记（TransRead Notebook） 「流式 / 思考开关 / 缓存」回归测试
 *
 *   node test/stream.test.js
 *
 * 直接从 src/bootstrap.js 抽出真实函数执行，用假的 fetch 模拟 SSE 流，
 * 不需要联网、不需要 Zotero。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src', 'bootstrap.js');

let pass = 0, fail = 0;
function check(name, actual, expected) {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	if (ok) { pass++; return; }
	fail++;
	console.log(`✗ ${name}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
}

function load(sandboxExtra = {}) {
	const code = fs.readFileSync(SRC, 'utf8') +
		'\n;({ buildAiBody, sseDelta, aiCacheKey, aiCacheGet, aiCacheSet, aiTranslate, aiNoThinking })';
	const sandbox = Object.assign({
		Services: { prefs: { setCharPref() {}, getCharPref: () => '' } },
		Zotero: { debug() {}, HTTP: null },
		console, XMLHttpRequest: function () {}, PathUtils: {}, IOUtils: {}, Components: {},
		TextDecoder, TextEncoder,
	}, sandboxExtra);
	sandbox.globalThis = sandbox;
	const api = vm.runInNewContext(code, sandbox, { filename: 'bootstrap.js' });
	return { sandbox, api };
}

const CFG = {
	ai: {
		base: 'https://ark.cn-beijing.volces.com/api/v3/responses',
		model: 'deepseek-v4-1-flash', key: 'k', target: '中文', source: 'auto',
		thinking: 'off', prompt: '译成{target}：{text}', wordPrompt: '讲{word}'
	}
};

const CFG_CHAT = Object.assign({}, CFG, { ai: Object.assign({}, CFG.ai, { base: 'https://api.deepseek.com/v1' }) });

/* ---------- 1. 请求体：thinking 开关 ---------- */
{
	const { api } = load();
	check('thinking=off 发 disabled', api.buildAiBody('responses', 'm', 'p', 'off').thinking, { type: 'disabled' });
	check('thinking=on 发 enabled', api.buildAiBody('responses', 'm', 'p', 'on').thinking, { type: 'enabled' });
	check('thinking=auto 不发该字段', 'thinking' in api.buildAiBody('responses', 'm', 'p', 'auto'), false);
	check('thinking 缺省不发该字段', 'thinking' in api.buildAiBody('chat', 'm', 'p'), false);
	check('chat 仍带 messages', Array.isArray(api.buildAiBody('chat', 'm', 'p', 'off').messages), true);
	check('responses 不带 messages', 'messages' in api.buildAiBody('responses', 'm', 'p', 'off'), false);
	check('responses 保留 instructions', api.buildAiBody('responses', 'm', 'p', 'off').instructions.indexOf('translator') >= 0, true);
}

/* ---------- 2. SSE 增量解析 ---------- */
{
	const { api } = load();
	check('responses 文本增量', api.sseDelta('responses', { type: 'response.output_text.delta', delta: '你' }), '你');
	check('responses 忽略 reasoning', api.sseDelta('responses', { type: 'response.reasoning_text.delta', delta: '想…' }), '');
	check('responses 忽略 completed', api.sseDelta('responses', { type: 'response.completed' }), '');
	check('chat 文本增量', api.sseDelta('chat', { choices: [{ delta: { content: '好' } }] }), '好');
	check('chat 数组式增量', api.sseDelta('chat', { choices: [{ delta: { content: [{ text: 'a' }, { text: 'b' }] } }] }), 'ab');
	check('chat 空 delta', api.sseDelta('chat', { choices: [{ delta: {} }] }), '');
	check('非法输入', api.sseDelta('chat', null), '');
}

/* ---------- 3. 缓存：命中 / 上限 ---------- */
{
	const { api } = load();
	check('缓存未命中返回空串', api.aiCacheGet(api.aiCacheKey('u', 'm', 'p')), '');
	api.aiCacheSet(api.aiCacheKey('u', 'm', 'p'), '译文');
	check('缓存命中', api.aiCacheGet(api.aiCacheKey('u', 'm', 'p')), '译文');
	for (let i = 0; i < 200; i++) api.aiCacheSet(api.aiCacheKey('u', 'm', 'p' + i), 't' + i);
	check('最新一条仍在缓存', api.aiCacheGet(api.aiCacheKey('u', 'm', 'p199')), 't199');
	check('超过 80 条时丢弃最旧', api.aiCacheGet(api.aiCacheKey('u', 'm', 'p0')), '');
}

/* ---------- 4. 流式全链路（假 fetch） ---------- */
function mkFetch(chunks, captured) {
	return async (url, init) => {
		if (captured) captured.push({ url, body: JSON.parse(init.body) });
		let i = 0;
		const enc = new TextEncoder();
		return {
			ok: true,
			status: 200,
			body: {
				getReader: () => ({
					read: async () => (i < chunks.length ? { done: false, value: enc.encode(chunks[i++]) } : { done: true, value: undefined })
				})
			},
			text: async () => ''
		};
	};
}

(async () => {
	/* Responses 流式 */
	{
		const captured = [];
		const chunks = [
			'data: {"type":"response.created"}\n\n',
			'data: {"type":"response.output_text.delta","delta":"敏捷的"}\n\n',
			'data: {"type":"response.output_text.delta","delta":"棕色狐狸。"}\n\n',
			'data: {"type":"response.completed"}\n\n'
		];
		const { api } = load({ fetch: mkFetch(chunks, captured) });
		const seen = [];
		const out = await api.aiTranslate('The quick brown fox.', false, CFG, { onDelta: (acc) => seen.push(acc) });
		check('responses 流式拼接结果', out, '敏捷的棕色狐狸。');
		check('responses 流式增量回调', seen, ['敏捷的', '敏捷的棕色狐狸。']);
		check('流式请求带 stream:true', captured[0].body.stream, true);
		check('流式请求带 thinking disabled', captured[0].body.thinking, { type: 'disabled' });
	}

	/* Chat 流式 + 分包（一行被拆到两个 chunk） */
	{
		const chunks = [
			'data: {"choices":[{"delta":{"content":"你"}}]}\n\ndata: {"choices":[{"delta":{"con',
			'tent":"好"}}]}\n\ndata: [DONE]\n\n'
		];
		const { api } = load({ fetch: mkFetch(chunks) });
		check('chat 流式跨包解析', await api.aiTranslate('hi', false, CFG_CHAT, { onDelta: () => {} }), '你好');
	}

	/* 第二次调用命中缓存，不再发请求 */
	{
		let calls = 0;
		const { api } = load({ fetch: async (u, i) => { calls++; return mkFetch(['data: {"choices":[{"delta":{"content":"嗯"}}]}\n\n'])(u, i); } });
		const a = await api.aiTranslate('cache me', false, CFG_CHAT, { onDelta: () => {} });
		const b = await api.aiTranslate('cache me', false, CFG_CHAT, { onDelta: () => {} });
		check('缓存命中结果一致', [a, b], ['嗯', '嗯']);
		check('缓存命中只发一次请求', calls, 1);
	}

	/* 服务商不认识 thinking → 自动去掉后重试 */
	{
		const bodies = [];
		const enc = new TextEncoder();
		const fetchStub = async (url, init) => {
			const body = JSON.parse(init.body);
			bodies.push(body);
			if (body.thinking && bodies.length === 1) {
				return { ok: false, status: 400, text: async () => '{"error":{"message":"json: unknown field \\"thinking\\""}}', body: null };
			}
			let i = 0;
			return {
				ok: true, status: 200,
				body: { getReader: () => ({ read: async () => (i === 0 ? (i++, { done: false, value: enc.encode('data: {"type":"response.output_text.delta","delta":"好"}\n\n') }) : { done: true, value: undefined }) }) },
				text: async () => ''
			};
		};
		const { api } = load({ fetch: fetchStub });
		const out = await api.aiTranslate('retry me', false, CFG, { onDelta: () => {} });
		check('thinking 被拒后重试成功', out, '好');
		check('重试时不再带 thinking', 'thinking' in bodies[1], false);
		check('该端点被记住不再发 thinking', api.aiNoThinking.has(CFG.ai.base), true);
	}

	/* 没有 fetch（老环境）→ 退回一次性请求 */
	{
		const captured = [];
		const { api, sandbox } = load({ fetch: undefined });
		sandbox.httpRequest = async (method, url, opts) => {
			captured.push(JSON.parse(opts.body));
			return { status: 200, text: JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: '一次性结果' }] }] }) };
		};
		check('无 fetch 时退回非流式', await api.aiTranslate('no fetch', false, CFG), '一次性结果');
		check('非流式请求 stream:false', captured[0].stream, false);
	}

	console.log(`\n流式与缓存测试：${pass} 通过，${fail} 失败`);
	process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
