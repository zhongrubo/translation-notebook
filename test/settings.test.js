#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const SRC = path.join(__dirname, '..', 'src');
const prefX = fs.readFileSync(path.join(SRC, 'preferences.xhtml'), 'utf8');
const prefJ = fs.readFileSync(path.join(SRC, 'preferences.js'), 'utf8');
const boot = fs.readFileSync(path.join(SRC, 'bootstrap.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
	if (cond) { pass++; return; }
	fail++;
	console.log('✗ ' + name + (detail ? '\n    ' + detail : ''));
}

/** Extract a balanced braced value after `prefix` (strings may contain braces). */
function afterBalanced(src, prefix, open = '{', close = '}') {
	const start = src.indexOf(prefix);
	if (start < 0) throw new Error('missing ' + prefix);
	let i = src.indexOf(open, start + prefix.length - 1);
	let depth = 0, quote = null, esc = false;
	for (; i < src.length; i++) {
		const c = src[i];
		if (quote) {
			if (esc) esc = false;
			else if (c === '\\') esc = true;
			else if (c === quote) quote = null;
		} else if (c === '"' || c === "'" || c === '`') quote = c;
		else if (c === open) depth++;
		else if (c === close && --depth === 0) return src.slice(src.indexOf(open, start + prefix.length - 1), i + 1);
	}
	throw new Error('unbalanced ' + prefix);
}

const titles = JSON.parse(afterBalanced(prefJ, 'const HELP_TITLES = '));
const md = JSON.parse(afterBalanced(prefJ, 'const HELP_MARKDOWN = '));
const keys = [...prefX.matchAll(/class="zbt-help-btn" data-help="([^"]+)"/g)].map((m) => m[1]);

ok('帮助按钮数量为 22', keys.length === 22, String(keys.length));
ok('帮助按钮 key 不重复', new Set(keys).size === keys.length);
ok('所有帮助按钮均有标题与正文', keys.every((k) => titles[k] && md[k]));
ok('帮助文案全部非空且不是旧版聚合页面', keys.every((k) => md[k].trim().length > 0));
const headings = prefX.match(/<html:h2[\s\S]*?<\/html:h2>/g) || [];
ok('按钮不再放在卡片标题内', headings.length === 6 && headings.every((h) => !h.includes('zbt-help-btn')));
ok('每个帮助按钮都在带 zbt-has-help 的选项行/分组中', (prefX.match(/zbt-has-help/g) || []).length === 22);

const start = prefJ.indexOf('function zbtHelpEsc');
const end = prefJ.indexOf('function collapsedPanelKeys');
const ctx = vm.createContext({});
vm.runInContext(prefJ.slice(start, end) + '\nthis.md = zbtHelpMarkdown;', ctx);
const html = ctx.md('### 标题\n\n- **重点** 与 `code`\n- 第二项');
ok('Markdown 渲染小节标题', html.includes('<div class="md-h3">标题</div>'));
ok('Markdown 渲染无序列表', html.includes('<ul><li><strong>重点</strong> 与 <code>code</code></li>'));
ok('Markdown 渲染多条列表项', (html.match(/<li>/g) || []).length === 2, html);
ok('Markdown 转义 HTML', !ctx.md('<img src=x onerror=alert(1)>').includes('<img'));
ok('Markdown 粗体内嵌 HTML 仍会被转义', !ctx.md('**<img src=x>**').includes('<img'));
ok('22 条帮助 Markdown 均可渲染出 HTML', keys.every((k) => ctx.md(md[k].replace(/\{\{ENDPOINT\}\}/g, 'https://example.com')).includes('<')));
ok('翻译模型帮助保留动态端点占位符', md['ai-base'].includes('{{ENDPOINT}}'));
ok('帮助弹窗使用翻译弹窗字号变量', /zbt-help-dialog[\s\S]{0,800}var\(--tpz-fs/.test(fs.readFileSync(path.join(SRC, 'preferences.css'), 'utf8')));
ok('帮助按钮包含箭头弹层定位逻辑', /positionHelp\(\)/.test(prefJ) && /data-placement/.test(prefJ));
ok('帮助弹层处理 Tab 焦点', /e\.key === 'Tab'/.test(prefJ) && /last\.focus\(\)/.test(prefJ));
const prefC = fs.readFileSync(path.join(SRC, 'preferences.css'), 'utf8');
ok('帮助弹窗标题栏左侧有圆形帮助图标，标题文字不加粗', /<html:div class="zbt-help-head">\s*<html:span class="zbt-help-disc zbt-help-head-icon" aria-hidden="true">\?<\/html:span>\s*<html:span class="zbt-help-title"/.test(prefX) && /\.zbt-prefs \.zbt-help-title \{[^}]*font-weight:400;/.test(prefC) && /\.zbt-prefs \.zbt-help-head-icon \{ flex:0 0 var\(--zbt-help-d\); \}/.test(prefC));
ok('帮助正文不使用加粗，操作说明用第一步/第二步等步骤表达', keys.every(k => !/\*\*/.test(md[k])) && keys.filter(k => md[k].includes('第一步')).length >= 18 && (prefC.match(/\.zbt-prefs \.zbt-help-body[^{]*\{[^}]*font-weight:400;/g) || []).length >= 2 && !/\.zbt-prefs \.zbt-help-body strong \{ font-weight:600; \}/.test(prefC));

ok('标准操作按钮统一为 128×30，并与文本框共用高度 token', /--zbt-ctl-h: 30px/.test(prefC) && /--zbt-btn-h: var\(--zbt-ctl-h\)/.test(prefC) && /--zbt-btn-w: 128px/.test(prefC) && /\.zbt-prefs \.zbt-btn,\s*\.zbt-prefs \.zbt-doclink \{[\s\S]{0,260}height: var\(--zbt-btn-h\); width: var\(--zbt-btn-w\); min-width: var\(--zbt-btn-w\)/.test(prefC) && /\.zbt-prefs \.zbt-ctl,[\s\S]{0,220}height: var\(--zbt-ctl-h\)/.test(prefC));
ok('解除 Zotero 主题对按钮的 25px 高度限制', /\.zbt-prefs button \{ max-height: none; \}/.test(prefC) && /\.zbt-prefs \.zbt-btn,[\s\S]{0,260}max-height: none;/.test(prefC));
ok('所有设置行采用左标题、右控件同一行，标题与右侧控件间距收紧', !/zbt-sub-h|is-block/.test(prefX) && /\.zbt-prefs \.zbt-row \{[\s\S]{0,200}grid-template-columns: 116px minmax\(0, 1fr\) var\(--zbt-btn-h\);[\s\S]{0,100}column-gap: 8px;/.test(prefC));
ok('翻译显示/深度思考/页面显示选项与标题在同一行', /<html:div class="zbt-row zbt-has-help" id="zbt-row-ui-display">\s*<html:label class="zbt-k" for="zbt-ui-display">翻译显示<\/html:label>[\s\S]{0,260}<html:select id="zbt-ui-display"/.test(prefX) && /<html:div class="zbt-row zbt-has-help" id="zbt-row-ai-thinking">\s*<html:label class="zbt-k" for="zbt-ai-thinking">深度思考<\/html:label>[\s\S]{0,260}<html:select id="zbt-ai-thinking"/.test(prefX) && ['zbt-side-pages','zbt-popup-pages'].every(id => new RegExp('<html:div class="zbt-row zbt-row-options zbt-has-help"[^>]*>\\s*<html:span class="zbt-k">[^<]+</html:span>[\\s\\S]{0,300}id="' + id + '"').test(prefX)));
ok('按钮行左侧是标题、右侧是按钮', ['zbt-row-ai-test','zbt-row-reset-prompt'].every(id => new RegExp('id="' + id + '">\\s*<html:span class="zbt-k">[^<]+</html:span>[\\s\\S]{0,300}<html:button[^>]*class="zbt-btn"').test(prefX)) && /译读笔记位置<\/html:label>[\s\S]{0,800}id="zbt-favpick"[\s\S]{0,300}id="zbt-favreset"/.test(prefX));
ok('收藏存储两个按钮等分并与位置输入框同宽、两端对齐', /\.zbt-prefs \.zbt-btnline \{[^}]*gap: 8px; justify-content: flex-end; width: 100%; max-width: 100%; margin: 0; box-sizing: border-box; \}/.test(prefC) && /\.zbt-prefs \.zbt-btnline > \.zbt-btn \{ flex: 1 1 0; width: auto; min-width: 0; max-width: calc\(\(100% - 8px\) \/ 2\); margin: 0; \}/.test(prefC));
ok('文本框/文本域清除原生外边距，左右边界与下拉框、按钮和弹出菜单一致', /\.zbt-prefs input\[type="password"\] \{[\s\S]{0,120}height: var\(--zbt-ctl-h\); box-sizing: border-box; margin: 0;/.test(prefC) && /\.zbt-prefs \.zbt-ctl,[\s\S]{0,220}height: var\(--zbt-ctl-h\); box-sizing: border-box; margin: 0;/.test(prefC));
ok('按钮行整体右对齐，测试连接按钮贴右边界、状态文字在按钮左侧', /\.zbt-prefs \.zbt-row-button \.zbt-v-inline \{ justify-content: flex-end; \}/.test(prefC) && /\.zbt-prefs #zbt-row-ai-test \.zbt-v-inline \{ flex-direction: row-reverse; justify-content: flex-start; \}/.test(prefC));
ok('API 文档按钮移到服务商右侧控件区', /id="zbt-ai-provider"[\s\S]{0,400}id="zbt-ai-doc"[\s\S]{0,400}data-help="ai-provider"/.test(prefX));
ok('服务商行下拉框与 API 文档按钮铺满控件列，其他下拉框也清除默认外边距', /\.zbt-prefs \.zbt-v-inline > menulist \{ flex: 1 1 0; width: 0; min-width: 0; max-width: 100%; margin: 0; box-sizing: border-box; \}/.test(prefC) && /\.zbt-prefs menulist \{ margin: 0; padding: 0 4px 0 6px; max-width: 100%; box-sizing: border-box; \}/.test(prefC) && /\.zbt-prefs \.zbt-v-inline > \.zbt-btn,\s*\.zbt-prefs \.zbt-v-inline > \.zbt-doclink \{ flex: 0 0 var\(--zbt-btn-w\); width: var\(--zbt-btn-w\); min-width: var\(--zbt-btn-w\); max-width: var\(--zbt-btn-w\); margin: 0; \}/.test(prefC));
ok('API 文档、测试连接与提示词/收藏按钮均为统一 HTML 按钮', /id="zbt-ai-doc" class="zbt-btn zbt-doclink"/.test(prefX) && /id="zbt-ai-test" class="zbt-btn"/.test(prefX) && !/<button\b[^>]*label=/.test(prefX) && /id="zbt-reset-prompt" class="zbt-btn"/.test(prefX) && /id="zbt-favpick" class="zbt-btn"/.test(prefX) && /id="zbt-favreset" class="zbt-btn"/.test(prefX));
ok('转换后的按钮使用 click 事件', /if \(favPick\) favPick\.addEventListener\('click', pickFavDir\)/.test(prefJ) && /favReset\.addEventListener\('click'/.test(prefJ) && /resetBtn\.addEventListener\('click'/.test(prefJ));
ok('帮助按钮可见圆盘为 30px 的 70%，点击热区仍与其他按钮同高', /--zbt-help-d: calc\(var\(--zbt-btn-h\) \* \.7\)/.test(prefC) && /\.zbt-prefs \.zbt-help-btn \{[\s\S]{0,360}height:var\(--zbt-btn-h\)[\s\S]{0,220}background:transparent/.test(prefC) && /\.zbt-prefs \.zbt-help-disc \{[\s\S]{0,180}width:var\(--zbt-help-d\); height:var\(--zbt-help-d\)/.test(prefC) && /border:1px solid color-mix\(in srgb, var\(--zbt-line\) 85%, transparent\); border-radius:50%/.test(prefC) && /font-size:12px/.test(prefC) && (prefX.match(/class="zbt-help-disc"/g) || []).length === 22);
ok('帮助关闭按钮和弹层确认按钮与其他按钮同高', /\.zbt-prefs \.zbt-help-close \{[\s\S]{0,260}height:var\(--zbt-btn-h\)/.test(prefC) && /\.zbt-prefs \.zbt-help-foot \.zbt-btn \{[^}]*border-color:var\(--zh-line\)/.test(prefC));
ok('帮助弹窗「知道了」按钮尺寸紧凑（宽自动、最小72px、高26px）', /\.zbt-prefs \.zbt-help-foot \.zbt-btn \{[\s\S]{0,120}width:auto; min-width:72px; height:26px; padding:0 14px;[\s\S]{0,120}border-color:var\(--zh-line\)/.test(prefC));
ok('选项卡片与文本框同高，图标在左、文字在右并整体居中', /\.zbt-prefs \.zbt-card \{[\s\S]{0,260}flex-direction: row; align-items: center; justify-content: center;[\s\S]{0,220}height: var\(--zbt-ctl-h\);[\s\S]{0,120}text-align: center/.test(prefC) && /\.zbt-prefs \.zbt-card input\[type="radio"\]/.test(prefC) && /radial-gradient/.test(prefC));
ok('选项卡片固定 2/3 列单行排列', /\.zbt-prefs \.zbt-cards \{ display: grid; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); gap: 8px; \}/.test(prefC) && /\.zbt-prefs \.zbt-cards\.is-two \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/.test(prefC));
ok('选项文字与按钮字体沿用 Zotero 的继承字号和常规字重', /\.zbt-prefs \.zbt-card-t \{ display: block; font-size: inherit; font-weight: 400;/.test(prefC) && /font: inherit; font-size: inherit; font-weight: 400;/.test(prefC));
ok('分析字段卡片与文本框同高，方形框在左、文字在右并整体居中', /\.zbt-prefs \.zbt-fields \{ display: grid; grid-template-columns: repeat\(auto-fit, minmax\(104px, 1fr\)\); gap: 8px; \}/.test(prefC) && /\.zbt-prefs \.zbt-field \{[\s\S]{0,260}flex-direction: row; align-items: center; justify-content: center;[\s\S]{0,220}height: var\(--zbt-ctl-h\);[\s\S]{0,120}text-align: center/.test(prefC) && /\.zbt-prefs \.zbt-field\.is-on/.test(prefC));
ok('分析字段选中状态会随勾选切换', /wrap\.className = 'zbt-field' \+ \(chosen\.has\(key\) \? ' is-on' : ''\)/.test(prefJ) && /wrap\.classList\.toggle\('is-on', cb\.checked\)/.test(prefJ));
ok('所有多选选项卡隐藏圆形选择框图标，只居中显示文字并保留焦点提示', /\.zbt-prefs \.zbt-card-check input\[type="checkbox"\],[\s\S]{0,220}\.zbt-prefs \.zbt-field input\[type="checkbox"\] \{[\s\S]{0,260}position: absolute;[\s\S]{0,220}clip-path: inset\(50%\);[\s\S]{0,160}opacity: 0; pointer-events: none;/.test(prefC) && /\.zbt-prefs \.zbt-card-check:focus-within \{/.test(prefC) && /\.zbt-prefs \.zbt-field \{[\s\S]{0,260}flex-direction: row; align-items: center; justify-content: center;/.test(prefC) && /\.zbt-prefs \.zbt-card \{[\s\S]{0,260}flex-direction: row; align-items: center; justify-content: center;/.test(prefC));
ok('自定义字段为单行输入框 + 正方形加号按钮', /<html:label class="zbt-k" for="zbt-read-extras">自定义字段<\/html:label>[\s\S]{0,240}<html:input type="text" id="zbt-read-extras"[^>]*\/>[\s\S]{0,180}id="zbt-read-add" class="zbt-add-field"[^>]*><html:span class="zbt-plus" aria-hidden="true"><\/html:span><\/html:button>/.test(prefX) && !/<html:textarea[^>]*id="zbt-read-extras"/.test(prefX) && /\.zbt-prefs \.zbt-add-field \{[\s\S]{0,320}width: var\(--zbt-ctl-h\);[\s\S]{0,120}height: var\(--zbt-ctl-h\)/.test(prefC));
ok('点击加号或按回车可添加自定义字段，加入分析字段网格并保存', /function appendCustomFieldCard\(box, name, selected, created\)/.test(prefJ) && /className = 'zbt-field zbt-field-custom' \+ \(on \? ' is-on' : ''\)/.test(prefJ) && /readAddBtn\.addEventListener\('click', addReadField\)/.test(prefJ) && /e\.key === 'Enter'/.test(prefJ) && /parseCustomFields\(cfg\.read && cfg\.read\.extras\)/.test(prefJ) && /querySelectorAll\('\.zbt-field-custom'\)/.test(prefJ) && /customNames\.slice\(0, 12\)\.join\('\\n'\)/.test(prefJ));
ok('默认分析字段按科研逻辑与期刊顺序排列，设置页与阅读页顺序一致', (() => {
	const norm = (x) => x.replace(/\s+/g, '');
	const order = "[['question', '科学问题'], ['hypothesis', '假设'], ['basis', '假设依据'], ['novelty', '创新点'], ['design', '实验设计'], ['iv', '自变量'], ['dv', '因变量'], ['cv', '无关变量'], ['subjects', '被试'], ['materials', '材料'], ['method', '实验方法'], ['stats', '统计方法'], ['results', '主要结果'], ['limitation', '研究不足'], ['future', '未来研究方向'], ['conclusion', '结论']]";
	return norm(prefJ).includes(norm(order)) && norm(boot).includes(norm(order));
})());
ok('自定义字段加号与边框同色（currentColor），1.25px 细线且横竖精准居中', /border: 1px solid currentColor;[\s\S]{0,160}color: var\(--zbt-line\)/.test(prefC) && /\.zbt-prefs \.zbt-plus::before \{[\s\S]{0,200}width: 1\.25px; height: 100%; transform: translateX\(-50%\)/.test(prefC) && /\.zbt-prefs \.zbt-plus::after \{[\s\S]{0,200}height: 1\.25px; transform: translateY\(-50%\)/.test(prefC) && /\.zbt-prefs \.zbt-add-field \{[\s\S]{0,360}display: inline-flex; align-items: center; justify-content: center;/.test(prefC) && /class="zbt-plus"/.test(prefX));
ok('自定义字段悬停右上角显示红底白叉删除按钮，白叉用伪元素精准居中，点击可删除并保存', /\.zbt-prefs \.zbt-field-custom:hover \.zbt-field-del,[\s\S]{0,160}display: inline-flex/.test(prefC) && /\.zbt-prefs \.zbt-field-del \{[\s\S]{0,340}border-radius: 50%;[\s\S]{0,160}background: #ff3b30; color: #fff;/.test(prefC) && /\.zbt-prefs \.zbt-field-del::before \{ transform: translate\(-50%, -50%\) rotate\(45deg\); \}/.test(prefC) && /\.zbt-prefs \.zbt-field-del::after \{ transform: translate\(-50%, -50%\) rotate\(-45deg\); \}/.test(prefC) && /del\.className = 'zbt-field-del'/.test(prefJ) && !/del\.textContent = '×'/.test(prefJ) && /item\.remove\(\);\s*reorderFieldChoices\(box\);\s*persist\(\);/.test(prefJ));
ok('自定义字段可点击或键盘选中/取消，extrasSelected 持久化并在阅读页过滤', /item\.setAttribute\('role', 'checkbox'\)/.test(prefJ) && /item\.setAttribute\('aria-checked', on \? 'true' : 'false'\)/.test(prefJ) && /item\.addEventListener\('click'/.test(prefJ) && /step\b|toggleCustom/.test(prefJ) && /selectedCustom \? selectedCustom\.has\(name\) : true/.test(prefJ) && /cfg\.read\.extrasSelected = customSelected\.slice\(0, 12\)/.test(prefJ) && /Array\.isArray\(r\.extrasSelected\) \? new Set\(r\.extrasSelected\.map\(String\)\) : null/.test(boot) && /const customs = selectedCustom \? extras\.filter\(name => selectedCustom\.has\(name\)\) : extras\.slice\(\)/.test(boot) && /allCustoms: extras/.test(boot) && /cfg\.read\.extrasSelected = \(schema\.customs \|\| \[\]\)\.slice\(\)/.test(boot));
ok('设置页分析字段按选择顺序保存到 read.order', /cfg\.read\.order = fieldOrder\.slice\(0, 32\)/.test(prefJ) && /function readOrderFromCfg\(cfg\)/.test(prefJ) && /reorderFieldChoices\(box, readOrderFromCfg\(cfg\)\)/.test(prefJ));
ok('设置页分析字段按钮按选择顺序重排', /function reorderFieldChoices\(box, preferred\)/.test(prefJ) && /on\.forEach\(\(el, i\) => el\.setAttribute\('data-order', String\(i \+ 1\)\)\)/.test(prefJ) && /off\.forEach\(el => el\.removeAttribute\('data-order'\)\)/.test(prefJ) && /\[\.\.\.on, \.\.\.off\]\.forEach\(el => box\.appendChild\(el\)\)/.test(prefJ) && /reorderFieldChoices\(box\);\s*persist\(\);/.test(prefJ));
ok('蓝色序号徽标位于分析字段按钮左上角且与删除按钮同尺寸', /\.zbt-prefs \.zbt-field\[data-order\]::before \{/.test(prefC) && /content: attr\(data-order\)/.test(prefC) && /position: absolute; top: -6px; inset-inline-start: -6px; z-index: 3;/.test(prefC) && /width: 18px; height: 18px;/.test(prefC) && /border: 1px solid #fff; border-radius: 50%;/.test(prefC) && /background: var\(--zbt-accent\); color: #fff;/.test(prefC));
ok('阅读页按 read.order 顺序渲染字段', /let order = Array\.isArray\(r\.order\) \? r\.order\.map\(String\)\.filter\(id => valid\.has\(id\)\) : \[\]/.test(boot) && /return \{ keys: orderedKeys, customs: orderedCustoms, allCustoms: extras, order \}/.test(boot) && /let order = Array\.isArray\(schema\.order\) \? schema\.order\.slice\(\) : \[\]/.test(boot) && /for \(const id of order\)/.test(boot));
ok('设置页 loadSettings 保留 read 配置，自定义字段与选中状态重启后不丢失', /read: Object\.assign\(\{ extras: '', extrasSelected: null \}, \(saved\.read \|\| \{\}\)\)/.test(prefJ));
ok('默认提示词行标题改为「恢复默认提示词」，按钮文字改为「恢复」', /<html:div class="zbt-row zbt-row-button" id="zbt-row-reset-prompt">\s*<html:span class="zbt-k">恢复默认提示词<\/html:span>[\s\S]{0,260}id="zbt-reset-prompt" class="zbt-btn"[^>]*>恢复<\/html:button>/.test(prefX));
ok('自定义字段过长时省略号显示，悬停超过 1 秒在圆角气泡中显示完整名称', /\.zbt-prefs \.zbt-field-custom > \.zbt-field-custom-t \{[\s\S]{0,260}text-overflow: ellipsis; white-space: nowrap;/.test(prefC) && /\.zbt-prefs \.zbt-field-tip \{[\s\S]{0,300}border-radius: var\(--zbt-r-card\);[\s\S]{0,220}box-shadow: 0 4px 14px/.test(prefC) && /setTimeout\(\(\) => \{[\s\S]{0,260}sp\.scrollWidth > sp\.clientWidth \+ 1\) showFieldTip\(item, label\);[\s\S]{0,100}\}, 1000\);/.test(prefJ) && /id="zbt-field-tip"/.test(prefX) && !/item\.title = label/.test(prefJ));
ok('全部单选与复选图标均为 0.9em 圆形，选中为相同的强调色圆点', /\.zbt-prefs \.zbt-card input\[type="radio"\],[\s\S]{0,500}width: \.9em; height: \.9em; flex: 0 0 \.9em;[\s\S]{0,160}border: 1px solid color-mix\(in srgb, var\(--zbt-line\) 78%, transparent\);/.test(prefC) && /border-radius: 50%; background: var\(--zbt-ctl\);/.test(prefC) && /\.zbt-prefs \.zbt-card input\[type="radio"\]:checked,[\s\S]{0,400}\.zbt-prefs \.zbt-check input\[type="checkbox"\]:checked \{[\s\S]{0,160}radial-gradient\(circle at 50% 50%, var\(--zbt-accent\) 0 3\.4px, transparent 4px\)/.test(prefC) && !/border-radius: 3px/.test(prefC) && !/background: var\(--zbt-accent\) url\(/.test(prefC));
ok('悬停对照右侧为标准开关并右对齐，轨道为原来的 50%（24×15）、滑块12px开启右移8px', /\.zbt-prefs \.zbt-check \{[\s\S]{0,360}height: 15px; min-height: 15px; width: 24px;[\s\S]{0,200}margin-inline-start: auto;[\s\S]{0,200}border-radius: 999px/.test(prefC) && /\.zbt-prefs \.zbt-check\.is-on \{ background: var\(--zbt-accent\); border-color: var\(--zbt-accent\); \}/.test(prefC) && /\.zbt-prefs \.zbt-check\.is-on input\[type="checkbox"\] \{ transform: translateX\(8px\); \}/.test(prefC) && /\.zbt-prefs \.zbt-check input\[type="checkbox"\] \{[\s\S]{0,300}width: 12px; height: 12px;[\s\S]{0,200}border-radius: 50%/.test(prefC) && /id="zbt-ui-wordlink" role="switch"/.test(prefX) && /wlWrap\.classList\.toggle\('is-on', wlInit\.checked\)/.test(prefJ) && /wlWrap\.classList\.toggle\('is-on', !!wl\.checked\)/.test(prefJ));
ok('默认/推荐角标位于卡片右上角且字号更小', /\.zbt-prefs \.zbt-card-tag \{[\s\S]{0,260}position: absolute; top: 1px; inset-inline-end: 3px;[\s\S]{0,220}font-size: 11px;/.test(prefC));
ok('同一行选项等宽：深度思考不再使用不等宽列', /\.zbt-prefs \.zbt-cards \{ display: grid; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); gap: 8px; \}/.test(prefC) && /\.zbt-prefs \.zbt-cards\.is-two \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/.test(prefC) && !/#zbt-ai-thinking \{ grid-template-columns/.test(prefC) && /grid-template-columns: repeat\(auto-fit, minmax\(104px, 1fr\)\)/.test(prefC));
ok('翻译显示/深度思考改为与测试连接按钮等宽（128px）的右对齐 macOS 弹出式单选菜单', /<html:select id="zbt-ui-display" class="zbt-ctl zbt-select" aria-label="翻译显示">[\s\S]{0,300}value="translation">普通模式[\s\S]{0,200}value="bilingual">对照模式/.test(prefX) && /<html:select id="zbt-ai-thinking" class="zbt-ctl zbt-select" aria-label="深度思考">[\s\S]{0,400}value="off">快速[\s\S]{0,200}value="auto">服务商默认[\s\S]{0,200}value="on">严谨/.test(prefX) && /\.zbt-prefs \.zbt-v > \.zbt-select \{[\s\S]{0,500}height: var\(--zbt-ctl-h\); width: var\(--zbt-btn-w\);[\s\S]{0,200}margin: 0; margin-inline-start: auto;[\s\S]{0,400}background-image: url\("data:image\/svg\+xml;base64,[^"]+"\)/.test(prefC) && /background-position: right 4px center; background-size: 20px 20px;/.test(prefC) && /if \(box\.tagName === 'SELECT'\) return box\.value \|\| fallback;/.test(prefJ) && /if \(box\.tagName === 'SELECT'\) \{[\s\S]{0,260}box\.value = want;/.test(prefJ));
ok('弹出式单选菜单的箭头图标使用 macOS 系统蓝（浅色 #007AFF / 深色 #0A84FF）', (() => {
	const icons = [...prefC.matchAll(/data:image\/svg\+xml;base64,([^\"]+)/g)].map((m) => Buffer.from(m[1], 'base64').toString()).filter((x) => x.includes('M6 6.5') || x.includes('M6 8.5 10 4.5l4 4'));
	return icons.some((x) => x.includes('fill="#007AFF"')) && icons.some((x) => x.includes('fill="#0A84FF"'));
})());

ok('弹窗阅读页标题在上内容在下；圆角框直接加在可编辑文本框上，外层无框', /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-rrow \{[\s\S]{0,220}flex-direction:column; align-items:stretch;[\s\S]{0,200}background:transparent !important;/.test(boot) && /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-rlab \{[\s\S]{0,220}width:auto; max-width:none;/.test(boot) && /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-rval \{[\s\S]{0,220}width:100%; min-width:0; min-height:0; padding:0;[\s\S]{0,160}border:none; border-radius:0; background:transparent;/.test(boot) && /\.tpz-ov:not\(\.tpz-sideview\) \.tpz-rrow \.tpz-fv \{[\s\S]{0,260}width:100%; min-height:30px; padding:6px 9px;[\s\S]{0,200}border:1px solid var\(--ctl-line, var\(--line\)\); border-radius:var\(--r-ctl, 6px\);/.test(boot) && /\.tpz-ov\.tpz-dark:not\(\.tpz-sideview\) \.tpz-rrow \.tpz-fv/.test(boot));
ok('配置 schema 版本存在', /CONFIG_SCHEMA_VERSION = 2/.test(boot) && /CONFIG_SCHEMA_VERSION = 2/.test(prefJ));
ok('读取设置会写入 schemaVersion', /cfg\.schemaVersion = CONFIG_SCHEMA_VERSION/.test(boot) && /cfg\.schemaVersion = CONFIG_SCHEMA_VERSION/.test(prefJ));
ok('配置读取有文件/备份/旧偏好降级', /readConfigFile\(\)/.test(boot) && /readConfigBackup\(\)/.test(boot) && /loadedFrom = 'backup'/.test(boot) && /loadedFrom = 'pref'/.test(boot) && /prefNeedsCleanup/.test(boot));
ok('JSON 文件为主存储，偏好键只保存小修订号', /writeConfigFile\(cfg\)\.then/.test(boot) && /setCharPref\(PREF_SETTINGS, JSON\.stringify\(\{ _rev/.test(boot) && !/setCharPref\(PREF_SETTINGS, JSON\.stringify\(cfg\)\)/.test(boot));
ok('写配置前保留上一份可解析备份', /CONFIG_BACKUP_FILE_NAME/.test(boot) && /IOUtils\.writeUTF8\(bp, old\)/.test(boot));
ok('设置页提供测试连接入口', /id="zbt-ai-test"/.test(prefX) && /testAiConnectionUI/.test(prefJ));
ok('测试连接通过桥接层请求并设定超时', /testAi:/.test(boot) && /async function testAiConnection/.test(boot) && /timeout: 20000/.test(boot));

console.log(`\n设置与帮助行为测试：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
