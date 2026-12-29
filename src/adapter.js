/* exported ZBTAdapter */
/* 译读笔记（TransRead Notebook）— Zotero 适配层
 *
 * 目的：把插件里所有「私有 / 非公开」的 Zotero 内部结构访问集中到这一个文件。
 * - Zotero.Reader._readers / reader._iframeWindow 是内部字段，官方没有稳定契约；
 * - 阅读器选区弹窗渲染在 #annotation-overlay 的 shadow root 里，只能注入样式；
 * - 任何一处 API 形态变化，只改这里，并在缺失时安全降级为 no-op。
 *
 * 全部函数保证不抛异常：拿不到就返回 null / [] / false。
 */
var ZBTAdapter = (function () {
	const HIDE_POPUP_ID = 'zbt-hide-selection-popup';

	function hasReader() {
		try { return !!(typeof Zotero !== 'undefined' && Zotero && Zotero.Reader); } catch (e) { return false; }
	}

	// 当前打开的所有 reader（内部数组，做浅拷贝避免被外部修改）
	function readers() {
		try {
			const list = hasReader() && Zotero.Reader._readers;
			return Array.isArray(list) ? list.slice() : [];
		} catch (e) { return []; }
	}

	function readerDoc(reader) {
		try {
			const w = reader && reader._iframeWindow;
			return (w && w.document) || null;
		} catch (e) { return null; }
	}

	function allReaderDocs() {
		const out = [];
		for (const r of readers()) {
			const d = readerDoc(r);
			if (d) out.push(d);
		}
		return out;
	}

	function docsForItem(itemID) {
		const out = [];
		try {
			for (const r of readers()) {
				try {
					if (r && r.itemID === itemID) {
						const d = readerDoc(r);
						if (d) out.push(d);
					}
				} catch (e) {}
			}
		} catch (e) {}
		return out;
	}

	// 隐藏 Zotero 自带的选区弹窗（文档级 + annotation-overlay 的 shadow root）
	function hideSelectionPopup(doc) {
		try {
			if (!doc || typeof doc.createElement !== 'function') return false;
			const css = '.selection-popup{display:none !important;}';
			const inject = (root) => {
				try {
					if (!root) return;
					const found = root.getElementById
						? root.getElementById(HIDE_POPUP_ID)
						: (root.querySelector && root.querySelector('#' + HIDE_POPUP_ID));
					if (found) return;
					const el = doc.createElement('style');
					el.id = HIDE_POPUP_ID;
					el.textContent = css;
					(root.head || root.documentElement || root).appendChild(el);
				} catch (e) {}
			};
			inject(doc);
			const overlay = doc.getElementById && doc.getElementById('annotation-overlay');
			if (overlay && overlay.shadowRoot) inject(overlay.shadowRoot);
			return true;
		} catch (e) { return false; }
	}

	function hidePopupInAllReaders() {
		let n = 0;
		for (const d of allReaderDocs()) {
			if (hideSelectionPopup(d)) n++;
		}
		return n;
	}

	return {
		hasReader,
		readers,
		readerDoc,
		allReaderDocs,
		docsForItem,
		hideSelectionPopup,
		hidePopupInAllReaders,
		version: 1
	};
})();
