#!/usr/bin/env node
/**
 * 译读笔记（TransRead Notebook） 关闭阅读标签同步关闭翻译弹窗回归测试
 *
 *   node test/reader-close-popup.test.js
 *
 * 覆盖：关闭当前或后台阅读标签时主动关闭其弹窗、关闭文献库等其它标签不影响阅读弹窗、
 * 同一阅读器子文档弹窗一起关闭、包装文档对象兼容，以及关闭钩子可恢复。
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
	return vm.runInNewContext(code + '\n;({ docStates, docList, installTabsCloseGuard, uninstallTabsCloseGuard, closeReaderPopups, closePopupsForTabClose })', sandbox, { filename: 'bootstrap.js' });
}

let pass = 0, fail = 0;
function ok(name, cond, hint) {
	if (cond) { pass++; return; }
	fail++;
	console.log('✗ ' + name + (hint ? ' — ' + hint : ''));
}

class FakeElement {
	constructor(doc, tag) {
		this.ownerDocument = doc;
		this.tagName = String(tag).toLowerCase();
		this.nodeName = this.tagName.toUpperCase();
		this.children = [];
		this.parentNode = null;
		this.style = {};
		this._classes = new Set();
		this.classList = {
			add: (c) => this._classes.add(c),
			remove: (c) => this._classes.delete(c),
			toggle: (c, force) => {
				const on = force === undefined ? !this._classes.has(c) : !!force;
				if (on) this._classes.add(c); else this._classes.delete(c);
				return on;
			},
			contains: (c) => this._classes.has(c),
		};
		this._connected = false;
	}
	get isConnected() { return this._connected; }
	_setConnected(v) {
		this._connected = !!v;
		for (const child of this.children) child._setConnected(v);
	}
	appendChild(child) {
		if (child.parentNode) child.parentNode.removeChild(child);
		this.children.push(child);
		child.parentNode = this;
		child._setConnected(this._connected);
		return child;
	}
	removeChild(child) {
		const i = this.children.indexOf(child);
		if (i < 0) return child;
		this.children.splice(i, 1);
		child.parentNode = null;
		child._setConnected(false);
		return child;
	}
	remove() { if (this.parentNode) this.parentNode.removeChild(this); }
}

class FakeDocument {
	constructor() {
		this.documentElement = new FakeElement(this, 'window');
		this.body = new FakeElement(this, 'body');
		this.documentElement.appendChild(this.body);
		this.documentElement._setConnected(true);
	}
	createElement(tag) { return new FakeElement(this, tag); }
	createXULElement(tag) { return new FakeElement(this, tag); }
}

function makeWindow(doc) {
	const win = {
		document: doc,
		closed: false,
		states: [],
		closeCalls: [],
		closePopupStates: [],
	};
	win.Zotero_Tabs = {
		selectedID: 'tab-reader',
		close(ids) {
			win.closeCalls.push(ids);
			win.closePopupStates.push(win.states.map(st => !!st.ovVisible));
		},
	};
	return win;
}

function makeBase() {
	const zotero = {
		debug() {}, HTTP: null,
		Reader: {
			_readers: [],
			getByTabID(id) { return this._readers.find(r => r.tabID === id) || null; },
		},
	};
	const M = load(zotero);
	const mainDoc = new FakeDocument();
	const win = makeWindow(mainDoc);
	const env = { M, zotero, mainDoc, win, popups: {} };
	env.addPopup = (tabID, options = {}) => {
		const wrapped = !!options.wrapped;
		const underlying = {};
		const stateDoc = wrapped ? { wrappedJSObject: underlying } : {};
		const topDoc = wrapped ? { wrappedJSObject: underlying } : stateDoc;
		const topWin = { document: topDoc };
		const overlay = new FakeElement(mainDoc, 'div');
		mainDoc.documentElement.appendChild(overlay);
		const cleanup = [];
		const st = {
			doc: stateDoc,
			win: wrapped ? { wrappedJSObject: topWin } : topWin,
			ovEl: overlay,
			ovVisible: true,
			maxed: options.maxed !== false,
			ovCleanup: [() => cleanup.push('cleanup')],
		};
		M.docStates.set(stateDoc, st);
		M.docList.push(stateDoc);
		win.states.push(st);
		const reader = {
			tabID,
			itemID: options.itemID || 1,
			_window: win,
			_iframeWindow: topWin,
		};
		zotero.Reader._readers.push(reader);
		const entry = { reader, topWin, topDoc, stateDoc, st, cleanup, overlay };
		env.popups[tabID] = entry;
		return entry;
	};
	return env;
}

/* ---------- 关闭钩子 ---------- */
{
	const env = makeBase();
	const orig = env.win.Zotero_Tabs.close;
	env.M.installTabsCloseGuard(env.win);
	const wrapped = env.win.Zotero_Tabs.close;
	ok('安装关闭钩子会包装 Zotero_Tabs.close', wrapped !== orig && typeof wrapped === 'function');
	env.M.installTabsCloseGuard(env.win);
	ok('重复安装不会重复包装关闭钩子', env.win.Zotero_Tabs.close === wrapped);
	env.M.uninstallTabsCloseGuard(env.win);
	ok('卸载时恢复原始关闭方法', env.win.Zotero_Tabs.close === orig);
}

/* ---------- 关闭当前最大化阅读标签：弹窗同步关闭并清理 ---------- */
{
	const env = makeBase();
	const { M, win, mainDoc } = env;
	const entry = env.addPopup('tab-reader', { maxed: true });
	M.installTabsCloseGuard(win);
	win.Zotero_Tabs.close();
	ok('关闭当前阅读标签时最大化翻译弹窗同步关闭', entry.st.ovVisible === false && entry.overlay.style.opacity === '0' && entry.overlay.style.pointerEvents === 'none');
	ok('关闭弹窗时执行并清空事件清理队列', entry.cleanup.length === 1 && entry.st.ovCleanup.length === 0);
	ok('原关闭流程在弹窗关闭完成后才执行', win.closeCalls.length === 1 && win.closePopupStates.length === 1 && win.closePopupStates[0][0] === false);
	ok('关闭阅读标签不会留下额外的阅读器宿主', !mainDoc.documentElement.children.some(el => el.tagName === 'box'));
}

/* ---------- 非最大化弹窗同样关闭 ---------- */
{
	const env = makeBase();
	const entry = env.addPopup('tab-reader', { maxed: false });
	env.M.installTabsCloseGuard(env.win);
	env.win.Zotero_Tabs.close(['tab-reader']);
	ok('关闭阅读标签时普通未最大化翻译弹窗也关闭', entry.st.ovVisible === false && entry.cleanup.length === 1);
}

/* ---------- 关闭后台阅读标签：其隐藏弹窗也关闭 ---------- */
{
	const env = makeBase();
	const entry = env.addPopup('tab-reader');
	env.win.Zotero_Tabs.selectedID = 'tab-library';
	env.M.installTabsCloseGuard(env.win);
	env.win.Zotero_Tabs.close(['tab-reader']);
	ok('关闭后台阅读标签时其翻译弹窗同步关闭', entry.st.ovVisible === false && entry.cleanup.length === 1);
}

/* ---------- 关闭文献库等其它标签：阅读弹窗保留 ---------- */
{
	const env = makeBase();
	const entry = env.addPopup('tab-reader');
	env.M.installTabsCloseGuard(env.win);
	env.win.Zotero_Tabs.close(['tab-library']);
	ok('关闭非阅读标签不会关闭阅读器翻译弹窗', entry.st.ovVisible === true && entry.cleanup.length === 0 && env.win.closePopupStates.length === 1 && env.win.closePopupStates[0][0] === true);
}

/* ---------- 同一阅读器子文档中的弹窗也一起关闭 ---------- */
{
	const env = makeBase();
	const top = env.addPopup('tab-reader');
	const childWin = { top: top.topWin };
	const childDoc = { defaultView: childWin };
	const childOverlay = new FakeElement(env.mainDoc, 'div');
	env.mainDoc.documentElement.appendChild(childOverlay);
	const childCleanup = [];
	const childSt = {
		doc: childDoc, win: childWin, ovEl: childOverlay, ovVisible: true, maxed: false,
		ovCleanup: [() => childCleanup.push('cleanup')],
	};
	env.M.docStates.set(childDoc, childSt);
	env.M.docList.push(childDoc);
	env.win.states.push(childSt);
	env.M.installTabsCloseGuard(env.win);
	env.win.Zotero_Tabs.close(['tab-reader']);
	ok('关闭阅读标签时同一阅读器子文档中的翻译弹窗也一起关闭', top.st.ovVisible === false && childSt.ovVisible === false && top.cleanup.length === 1 && childCleanup.length === 1);
}

/* ---------- 事件文档与 reader._iframeWindow.document 包装对象不同 ---------- */
{
	const env = makeBase();
	const entry = env.addPopup('tab-reader', { wrapped: true, maxed: true });
	env.M.installTabsCloseGuard(env.win);
	env.win.Zotero_Tabs.close(['tab-reader']);
	ok('文档或窗口为不同包装对象时仍能关闭对应翻译弹窗', entry.st.ovVisible === false && entry.cleanup.length === 1);
}

/* ---------- 多个阅读标签：只关闭正在关闭标签的弹窗 ---------- */
{
	const env = makeBase();
	const a = env.addPopup('tab-reader', { itemID: 10 });
	const b = env.addPopup('tab-reader2', { itemID: 20 });
	env.M.installTabsCloseGuard(env.win);
	env.win.Zotero_Tabs.close(['tab-reader']);
	ok('关闭一个阅读标签只关闭该标签的弹窗', a.st.ovVisible === false && b.st.ovVisible === true && b.cleanup.length === 0);
	env.win.Zotero_Tabs.close(['tab-reader2']);
	ok('关闭另一个阅读标签后其弹窗也关闭', a.st.ovVisible === false && b.st.ovVisible === false && b.cleanup.length === 1);
}

/* ---------- 没有弹窗的阅读标签：关闭流程照常完成 ---------- */
{
	const env = makeBase();
	const reader = { tabID: 'tab-reader', itemID: 1, _window: env.win, _iframeWindow: { document: {} } };
	env.zotero.Reader._readers.push(reader);
	env.M.installTabsCloseGuard(env.win);
	env.win.Zotero_Tabs.close(['tab-reader']);
	ok('关闭没有翻译弹窗的阅读标签不会报错且执行原关闭流程', env.win.closeCalls.length === 1 && env.win.closePopupStates.length === 1);
}

/* ---------- 不再包含跨标签宿主保活逻辑 ---------- */
{
	ok('源码已移除跨标签保活所用页面迁移逻辑', !/swapFrameLoaders|zbt-detached-reader-host|preserveMaximizedOverlaysForTabClose/.test(code));
}

console.log(`关闭阅读标签同步关闭翻译弹窗测试：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
