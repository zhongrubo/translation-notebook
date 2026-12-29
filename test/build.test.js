#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'build-xpi.js'), 'utf8');
let pass = 0;
let fail = 0;
function check(name, cond) {
	if (cond) { pass++; console.log('✓ ' + name); }
	else { fail++; console.error('✗ ' + name); }
}

check('构建脚本保留 src 可读源码，仅压缩发布暂存副本',
	/const SRC = path\.join\(ROOT, 'src'\)/.test(src)
	&& /const stageSrc = path\.join\(stage, 'xpi'\)/.test(src)
	&& /minifyJs\(expandedPath, path\.join\(stageSrc, 'bootstrap\.js'\), true\)/.test(src));
check('发布构建压缩 JS、CSS 与弹窗内嵌 CSS',
	/const TERSER = 'terser@5\.51\.4'/.test(src)
	&& /const CSSO = 'csso-cli@4\.0\.2'/.test(src)
	&& /function minifyCss/.test(src)
	&& /bootstrap\.slice\(cssStart, cssEnd\)/.test(src));
check('发布包内代码总量限制为源码的 70%',
	/ratio > 0\.70/.test(src)
	&& /源码的 70%/.test(src)
	&& /const CODE_FILES = \[/.test(src)
	&& /'preferences\.js', 'preferences\.css', 'adapter\.js'/.test(src));
check('压缩后保持适配层全局名与语法校验',
	/startsWith\('var ZBTAdapter='\)/.test(src)
	&& /'--check'/.test(src));

check('发布包包含 _locales 本地化清单',
	/fs\.cpSync\(path\.join\(SRC, '_locales'\)/.test(src)
	&& /'locale', '_locales'/.test(src));

console.log(`\n发布构建测试：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
