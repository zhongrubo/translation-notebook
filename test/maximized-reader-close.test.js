#!/usr/bin/env node
/**
 * 译读笔记（TransRead Notebook） 最大化弹窗跟随阅读标签保活回归测试
 *
 *   node test/maximized-reader-close.test.js
 *
 * 覆盖：关闭当前阅读标签前先迁移阅读器页面；后台标签、未最大化弹窗不迁移；
 * 迁移失败不阻塞标签关闭；关闭弹窗后释放宿主及监听。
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
	return vm.runInNewContext(code + '\n;({ docStates, docList, installTabsCloseGuard, uninstallTabsCloseGuard, preserveMaximizedOverlaysForTabClose, detachMaximizedOverlayFromReader, releaseDetachedReader, closeOverlay })', sandbox, { filename: 'bootstrap.js' });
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
		this._attrs = new Map();
		this._id = '';
		this._connected = false;
		this._rect = { left: 0, top: 0, width: 0, height: 0 };
		this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
	}
	get id() { return this._id; }
	set id(v) { this._id = String(v); this._attrs.set('id', this._id); }
	get isConnected() { return this._connected; }
	setAttribute(k, v) { this._attrs.set(k, String(v)); if (k === 'id') this._id = String(v); }
	getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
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
	getBoundingClientRect() { return this._rect; }
}

class FakeBrowser extends FakeElement {
	constructor(doc, contentDocument) {
		super(doc, 'browser');
		this.contentWindow = contentDocument ? { document: contentDocument } : null;
		this.docShellIsActive = false;
	}
	swapFrameLoaders(other) {
		if (this.ownerDocument.failSwap) throw new Error('swap failed');
		const tmp = this.contentWindow;
		this.contentWindow = other.contentWindow;
		other.contentWindow = tmp;
		this.ownerDocument.swaps.push({ from: other, to: this });
	}
}

class FakeDocument {
	constructor() {
		this.failSwap = false;
		this.swaps = [];
		this.documentElement = new FakeElement(this, 'window');
		this.body = new FakeElement(this, 'body');
		this.documentElement.appendChild(this.body);
		this.documentElement._setConnected(true);
	}
	createXULElement(tag) {
		const name = String(tag).toLowerCase();
		return name === 'browser' ? new FakeBrowser(this) : new FakeElement(this, name);
	}
	getElementById(id) {
		const visit = (el) => {
			if (!el.isConnected) return null;
			if (el.id === id) return el;
			for (const child of el.children) {
				const found = visit(child);
				if (found) return found;
			}
			return null;
		};
		return visit(this.documentElement);
	}
}

function makeWindow(doc) {
	const win = {
		document: doc,
		closed: false,
		listeners: new Map(),
		closeCalls: [],
		closeSawHost: false,
	};
	win.addEventListener = (type, fn) => {
		if (!win.listeners.has(type)) win.listeners.set(type, new Set());
		win.listeners.get(type).add(fn);
	};
	win.removeEventListener = (type, fn) => {
		const set = win.listeners.get(type);
		if (set) set.delete(fn);
	};
	win.listenerCount = (type) => (win.listeners.get(type) ? win.listeners.get(type).size : 0);
	win.Zotero_Tabs = {
		selectedID: 'tab-reader',
		close(ids) {
			win.closeCalls.push(ids);
			win.closeSawHost = !!doc.getElementById('zbt-detached-reader-host');
		},
	};
	return win;
}

function makeEnv(wrapped) {
	const zotero = {
		debug() {}, HTTP: null,
		Reader: {
			_readers: [],
			getByTabID(id) { return this._readers.find(r => r.tabID === id) || null; },
		},
	};
	const M = load(zotero);
	const mainDoc = new FakeDocument();
	const deck = new FakeElement(mainDoc, 'deck');
	deck.id = 'tabs-deck';
	deck._rect = { left: 10, top: 80, width: 1200, height: 800 };
	mainDoc.documentElement.appendChild(deck);
	const tabContainer = new FakeElement(mainDoc, 'tab-content');
	tabContainer._rect = { left: 10, top: 80, width: 1200, height: 800 };
	deck.appendChild(tabContainer);
	const underlying = {};
	const readerDoc = wrapped ? { wrappedJSObject: underlying } : {};
	const topDoc = wrapped ? { wrappedJSObject: underlying } : readerDoc;
	const oldBrowser = new FakeBrowser(mainDoc, topDoc);
	tabContainer.appendChild(oldBrowser);
	const win = makeWindow(mainDoc);
	win.Zotero_Tabs.selectedID = 'tab-reader';
	const reader = {
		tabID: 'tab-reader',
		_window: win,
		_iframe: oldBrowser,
		_iframeWindow: { document: topDoc },
		_tabContainer: tabContainer,
	};
	zotero.Reader._readers.push(reader);
	const overlay = new FakeElement(mainDoc, 'div');
	mainDoc.documentElement.appendChild(overlay);
	const st = {
		doc: readerDoc, win, ovEl: overlay, ovVisible: true, maxed: true,
		_detachHost: null, _detachBrowser: null, _detachReader: null, _detachCleanup: null,
	};
	M.docStates.set(readerDoc, st);
	M.docList.push(readerDoc);
	return { M, zotero, mainDoc, deck, tabContainer, readerDoc, oldBrowser, win, reader, overlay, st };
}

/* ---------- 关闭钩子 ---------- */
{
	const { M, win } = makeEnv();
	const orig = win.Zotero_Tabs.close;
	M.installTabsCloseGuard(win);
	const wrapped = win.Zotero_Tabs.close;
	ok('安装关闭钩子会包装 Zotero_Tabs.close', wrapped !== orig && typeof wrapped === 'function');
	M.installTabsCloseGuard(win);
	ok('重复安装不会重复包装关闭钩子', win.Zotero_Tabs.close === wrapped);
	M.uninstallTabsCloseGuard(win);
	ok('卸载时恢复原始关闭方法', win.Zotero_Tabs.close === orig);
}

/* ---------- 当前最大化阅读标签关闭：先迁移再执行原关闭流程 ---------- */
{
	const env = makeEnv();
	const { M, zotero, mainDoc, deck, readerDoc, oldBrowser, win, reader, st } = env;
	M.installTabsCloseGuard(win);
	win.Zotero_Tabs.close(['tab-reader']);
	const host = mainDoc.getElementById('zbt-detached-reader-host');
	ok('关闭当前阅读标签前已创建持久宿主', !!host && host.parentNode === mainDoc.documentElement);
	ok('宿主按阅读区定位并保持在主窗口之上', host && host.style.position === 'fixed' && host.style.left === '10px' && host.style.top === '80px' && host.style.width === '1200px' && host.style.height === '800px' && host.style.zIndex === '2147483000');
	ok('阅读器页面通过 swapFrameLoaders 迁移到新浏览器', mainDoc.swaps.length === 1 && mainDoc.swaps[0].from === oldBrowser && mainDoc.swaps[0].to === st._detachBrowser);
	ok('迁移后浏览器仍持有原阅读器文档', st._detachBrowser && st._detachBrowser.contentWindow.document === readerDoc && oldBrowser.contentWindow !== st._detachBrowser.contentWindow);
	ok('原关闭流程在迁移完成之后才执行', win.closeCalls.length === 1 && win.closeSawHost === true && win.closeCalls[0][0] === 'tab-reader');
	ok('宿主浏览器处于活动状态并铺满宿主', st._detachBrowser.docShellIsActive === true && st._detachBrowser.style.width === '100%' && st._detachBrowser.style.height === '100%');
	M.detachMaximizedOverlayFromReader(reader);
	ok('重复关闭不会再次迁移或创建第二个宿主', mainDoc.swaps.length === 1 && mainDoc.documentElement.children.filter(x => x.id === 'zbt-detached-reader-host').length === 1);
	ok('主窗口窗口尺寸变化监听已登记', win.listenerCount('resize') === 1);

	/* ---------- 关闭弹窗时释放宿主与监听 ---------- */
	M.closeOverlay(st);
	ok('关闭弹窗后释放宿主元素', !mainDoc.getElementById('zbt-detached-reader-host') && host.parentNode === null);
	ok('关闭弹窗后清除迁移引用与窗口监听', !st._detachHost && !st._detachBrowser && !st._detachCleanup && win.listenerCount('resize') === 0);
	ok('关闭弹窗后恢复不可见状态', st.ovVisible === false);
}

/* ---------- 后台阅读标签 ---------- */
{
	const env = makeEnv();
	const { M, mainDoc, win } = env;
	win.Zotero_Tabs.selectedID = 'tab-library';
	win.Zotero_Tabs.close(['tab-reader']);
	ok('关闭后台阅读标签不会弹出后台的旧最大化弹窗', !mainDoc.getElementById('zbt-detached-reader-host') && env.M.docStates.get(env.readerDoc)._detachHost == null && win.closeCalls.length === 1);
}

/* ---------- 未最大化的弹窗 ---------- */
{
	const env = makeEnv();
	const { M, mainDoc, win, st } = env;
	st.maxed = false;
	win.Zotero_Tabs.close(['tab-reader']);
	ok('未最大化的弹窗不迁移阅读器页面', !mainDoc.getElementById('zbt-detached-reader-host') && st._detachHost == null && win.closeCalls.length === 1);
}

/* ---------- 页面迁移失败时不能阻塞标签关闭 ---------- */
{
	const env = makeEnv();
	const { M, mainDoc, win, st } = env;
	mainDoc.failSwap = true;
	win.Zotero_Tabs.close(['tab-reader']);
	ok('迁移失败时清理半成品宿主且继续执行原关闭流程', !mainDoc.getElementById('zbt-detached-reader-host') && st._detachHost == null && win.closeCalls.length === 1 && mainDoc.documentElement.children.every(x => x.id !== 'zbt-detached-reader-host'));
}

/* ---------- 事件文档与 reader._iframeWindow.document 包装对象不同 ---------- */
{
	const env = makeEnv(true);
	const { M, mainDoc, win, st } = env;
	M.installTabsCloseGuard(win);
	win.Zotero_Tabs.close(['tab-reader']);
	const host = mainDoc.getElementById('zbt-detached-reader-host');
	ok('事件文档与阅读器文档是不同包装对象时仍能匹配并保留弹窗', !!host && st._detachHost === host && st._detachBrowser && st._detachBrowser.contentWindow.document.wrappedJSObject === env.readerDoc.wrappedJSObject && win.closeSawHost === true);
}

console.log(`最大化弹窗跨阅读标签保活测试：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
