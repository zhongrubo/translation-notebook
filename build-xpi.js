#!/usr/bin/env node
'use strict';

/*
 * 构建发布用 XPI：src/ 保留可读源码，发布包内对 JS/CSS 做压缩，
 * 并将包内代码总字节数控制在源码的 70% 以内。
 *
 * 用法：node build-xpi.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const SRC = path.join(ROOT, 'src');
const TERSER = 'terser@5.51.4';
const CSSO = 'csso-cli@4.0.2';
const CODE_FILES = [
	'manifest.json', 'bootstrap.js', 'prefs.js', 'preferences.xhtml',
	'preferences.js', 'preferences.css', 'adapter.js', 'pdf_compare_engine.py',
	'locale/zh-CN/zotero-better-translate.ftl',
	'locale/en-US/zotero-better-translate.ftl'
];
const STATIC_FILES = [
	'manifest.json', 'prefs.js', 'preferences.xhtml',
	'icon.png', 'icon@2x.png', 'icon-32.png', 'icon-128.png',
	'README.md', 'REQUIREMENTS.md', 'pdf_compare_engine.py'
];
const ZIP_FILES = [
	'manifest.json', 'bootstrap.js', 'prefs.js', 'preferences.xhtml',
	'preferences.js', 'preferences.css', 'adapter.js',
	'icon.png', 'icon@2x.png', 'icon-32.png', 'icon-128.png',
	'locale', '_locales', 'README.md', 'REQUIREMENTS.md', 'pdf_compare_engine.py'
];

function run(cmd, args, opts) {
	return execFileSync(cmd, args, Object.assign({
		cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
		stdio: ['ignore', 'pipe', 'pipe']
	}, opts || {}));
}

function npx(args, opts) {
	try {
		return run('npx', ['--yes'].concat(args), opts);
	} catch (e) {
		if (e && e.stderr) process.stderr.write(String(e.stderr));
		throw e;
	}
}

function minifyJs(srcPath, destPath, toplevel) {
	const args = [TERSER, srcPath, '--compress', 'passes=3', '--mangle'];
	if (toplevel) args.push('toplevel');
	args.push('--output', destPath);
	npx(args);
}

function minifyCss(srcPath, destPath) {
	npx([CSSO, srcPath, '-o', destPath]);
}

function codeBytes(dir) {
	let total = 0;
	for (const f of CODE_FILES) total += fs.statSync(path.join(dir, f)).size;
	return total;
}

function main() {
	const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
	const version = manifest.version;
	const outXpi = path.join(ROOT, 'translation-notebook-' + version + '.xpi');
	const aliasXpi = path.join(ROOT, 'translation-notebook.xpi');
	const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-xpi-'));
	const stageSrc = path.join(stage, 'xpi');
	const tmp = path.join(stage, 'tmp');
	try {
		fs.mkdirSync(stageSrc, { recursive: true });
		fs.mkdirSync(tmp, { recursive: true });

		for (const f of STATIC_FILES) {
			fs.copyFileSync(path.join(SRC, f), path.join(stageSrc, f));
		}
		fs.cpSync(path.join(SRC, 'locale'), path.join(stageSrc, 'locale'), { recursive: true });
		fs.cpSync(path.join(SRC, '_locales'), path.join(stageSrc, '_locales'), { recursive: true });

		const bootstrap = fs.readFileSync(path.join(SRC, 'bootstrap.js'), 'utf8');
		const start = bootstrap.indexOf('const POPUP_CSS = `');
		const cssStart = bootstrap.indexOf('`', start) + 1;
		const cssEnd = bootstrap.indexOf('`;', cssStart);
		if (start < 0 || cssStart <= 0 || cssEnd < 0) throw new Error('无法定位 POPUP_CSS');

		const rawCss = path.join(tmp, 'popup.css');
		const minCss = path.join(tmp, 'popup.min.css');
		fs.writeFileSync(rawCss, bootstrap.slice(cssStart, cssEnd));
		minifyCss(rawCss, minCss);
		const cssText = fs.readFileSync(minCss, 'utf8');
		if (cssText.includes('`') || cssText.includes('${')) throw new Error('压缩后的 CSS 不能安全放入模板字符串');
		const expanded = bootstrap.slice(0, cssStart) + cssText + bootstrap.slice(cssEnd);
		const expandedPath = path.join(tmp, 'bootstrap.expanded.js');
		fs.writeFileSync(expandedPath, expanded);
		minifyJs(expandedPath, path.join(stageSrc, 'bootstrap.js'), true);

		minifyJs(path.join(SRC, 'preferences.js'), path.join(stageSrc, 'preferences.js'), false);
		minifyJs(path.join(SRC, 'adapter.js'), path.join(stageSrc, 'adapter.js'), false);
		minifyCss(path.join(SRC, 'preferences.css'), path.join(stageSrc, 'preferences.css'));
		if (!fs.readFileSync(path.join(stageSrc, 'adapter.js'), 'utf8').startsWith('var ZBTAdapter=')) {
			throw new Error('adapter.js 必须保留全局 ZBTAdapter');
		}

		for (const f of ['bootstrap.js', 'preferences.js', 'adapter.js']) {
			run(process.execPath, ['--check', path.join(stageSrc, f)]);
		}

		const srcBytes = codeBytes(SRC);
		const outBytes = codeBytes(stageSrc);
		const ratio = outBytes / srcBytes;
		const pct = (ratio * 100).toFixed(2);
		console.log('源码代码字节：' + srcBytes);
		console.log('发布代码字节：' + outBytes + '（' + pct + '%）');
		if (ratio > 0.70) throw new Error('发布代码超过源码的 70%：' + pct + '%');

		for (const f of [outXpi, aliasXpi]) {
			try { fs.unlinkSync(f); } catch (e) {}
		}
		run('zip', ['-qrX', outXpi].concat(ZIP_FILES), { cwd: stageSrc, stdio: 'inherit' });
		fs.copyFileSync(outXpi, aliasXpi);
		const hash = crypto.createHash('sha256').update(fs.readFileSync(outXpi)).digest('hex');
		const size = fs.statSync(outXpi).size;
		console.log('XPI：' + path.basename(outXpi) + '（' + size + ' bytes）');
		console.log('SHA-256：' + hash);
	} finally {
		fs.rmSync(stage, { recursive: true, force: true });
	}
}

main();
