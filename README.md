# Translation-Notebook（Zotero 7 ~ 11 插件）

**最新版本：1.4.1** · [下载 XPI](https://github.com/zhongrubo/translation-notebook/releases/download/v1.4.1/translation-notebook-1.4.1.xpi) · [更新日志](CHANGELOG.md) · [源码](src/)

在 Zotero 阅读器中**选中文字即翻译**，结果直接显示在 **Zotero 自带的“文本选中”弹窗内**，不另生成任何窗口：
- 选中**单个英文单词**（带引号、括号、逗号句号、连字符、所有格、缩写点均可）→ **单词模式**：先用**词典**，词典关闭或取词失败时改用 **AI 单词讲解**（释义/理解/用法/辨析）；
- 选中**短语 / 句子 / 段落 / 整段篇章** → 自动走 **AI 翻译**（OpenAI 兼容接口）。

译文与释义会按 **Markdown** 排版渲染（小节标题、加粗词性、项目符号、行内代码、引用与分隔线），紧凑清爽；正文保持可编辑，复制出去仍是纯文本。

译文显示区是原生可编辑区：**撤销/重做、复制粘贴、右键菜单、拼写检查**等完整文本编辑能力均由 Zotero/浏览器原生提供，可直接修改译文。弹窗按选中内容**自动**切换词典/AI（无需模式按钮）。弹窗宽度固定（约为阅读区 40%，不可手动缩放），可整体拖动；右下角有 A−/A+ 及重置按钮可随时**放大/缩小/重置译文字体**（记忆上次字号），左下角为「⧉ 复制译文」「🔖 收藏原文」「📦 打开收藏（打开/折叠右侧「翻译单词本」分区）」三个圆角按钮（顺序从左到右）。

设置项（AI 服务商、双语选择、词典 Key 等）位于 **Zotero 原生设置面板**中，使用 Zotero 原生控件与样式。

## 界面预览

![Translation-Notebook 截图](snap.png)

> 截图文件 `snap.png` 已随发布包提供，仓库中请放在根目录。

更多截图：[浅色 / 深色 Zotero 配色](docs/theme-light-dark.png) · [标题栏与页面布局](docs/header-layout.png) · [最大化三页布局](docs/maximize-layout.png) · [字号按钮同色](docs/color-unify.png) · [图标重绘前后](docs/icon-redraw.png)

## 安装

1. 打开 Zotero 7 / 8 / 9 / 10 / 11 → 菜单 **工具 → 插件**（或 编辑 → 设置 → 插件）；
2. 右上角齿轮 → **Install Plugin From File…**；
3. 选择 `translation-notebook.xpi`，重启或直接启用；
4. 打开任意 PDF / 文献阅读器，**选中文本**即可看到翻译结果。

> 本插件兼容 **Zotero 7.0 ~ 11.x**（manifest：`7.0` ~ `11.*`）。

## 设置（Zotero 原生设置面板）

打开 Zotero → **编辑 → 设置**（macOS：**Zotero → 设置**）→ 左侧选择 **“Translation-Notebook”**：

| 项目 | 说明 |
| --- | --- |
| AI 服务商 | 内置主流 OpenAI 兼容服务：OpenAI、DeepSeek、Kimi、智谱 GLM、通义千问、豆包(火山方舟)、百度文心(千帆)、腾讯混元(TokenHub)、讯飞星火、Groq、xAI、Mistral、Google Gemini、OpenRouter、硅基流动、Ollama(本机)、自定义 —— 切换自动填官方 URL 与示例模型 |
| AI 接口地址 | Base URL（自动拼接 `/chat/completions`） |
| AI API Key | **每个服务商分别记忆**，重复输入自动覆盖该服务商旧值（Ollama 本机可留空） |
| 模型 | 跟随服务商预设，可自行修改 |
| 原文语言 | 下拉列表 + 「自动检测（推荐）」 |
| 目标语言 | 下拉列表（60+ 主流语言），默认中文 |
| 翻译显示 | 普通模式（只显示译文，默认）/ 对照模式（原文一行、译文一行，逐句对照） |
| 悬停对照 | 对照模式下鼠标悬停原文单词时，高亮译文中的对应片段（默认开；悬停约 0.4 秒额外一次 AI 请求，30 分钟缓存） |
| 深度思考 | 关闭（最快，默认）/ 服务商默认 / 开启（更准，较慢）——关闭后实测提速约 2–3 倍 |
| 词典服务 | 有道（免费默认）/ Free Dictionary API / Wordnik / Merriam-Webster / 自定义 HTTP JSON / 关闭 |
| 词典 URL | GET 地址模板，`{word}`=单词、`{key}`=该词典 Key |
| 词典 API Key | **各词典分别记忆**，重复输入自动覆盖 |
| 释义路径/语言 | 释义 JSON 点路径（数组自动展开）与释义语言（中/英） |

> 词典接口限定为 GET + JSON 类（有道免费、Free Dictionary、Wordnik、Merriam-Webster 均为公开 JSON 接口）；官方 POST+签名类（如有道智云、百度翻译开放平台等）可自建网关后经「自定义」接入。
> 词典无结果或失效时自动改用 AI 翻译，并在弹窗内提示。

## 交互说明

- 选中文字后，弹窗出现在选区附近（随选中文字定位、随滚动/窗口变化校准边界）；
- 弹窗分三页，共用一条底栏（左侧按钮、中间计数、最右字号）：
  - **翻译**：译文区可直接编辑；左下依次是「复制译文 / 收藏原文 / 打开收藏」；
  - **收藏**：类型筛选（全部 / 单词 / 短语 / 句子 / 段落，带条数）、关键词筛选、斑马纹列表；每行显示原文与译文（有译文时）、来源与时间；点一行复制原文，按住 ⌥ 点行复制译文；搜索框右侧依次为「排序 / 删除 / 本地」三个工具按钮；「排序」弹出带箭头的排序菜单直接选择「原顺序 / 时间 新→旧 / 时间 旧→新 / 按文献」；「删除」进入勾选模式，评级列每行居中显示圆形多选框，勾选后点击删除可单个或批量删除，未勾选时点击删除退出该模式；「本地」在 Finder 中定位 CSV；底部「打开本地收藏」同样可定位 CSV；
  - **右侧翻译单词本三页签**：右侧信息栏「翻译单词本」分区顶部增加「翻译 / 收藏 / 阅读」三个页签，按左 / 中 / 右三列铺满；「收藏」保留原有右侧收藏列表与搜索/排序/删除/本地工具；「翻译」「阅读」跟随最近一次选区同步弹窗内容（翻译可复制译文/收藏原文，阅读可加入全部标签/复制到笔记），无选区时显示提示；阅读区弹窗保持不变。
  - **阅读**：抽取方法段落里的自变量、因变量与实验设计；点任意变量（或右上 ＋）单独加入 Zotero 标签，右上 ✎ 可就地编辑名称与定义，卡片外「加入全部标签」批量写入；标签格式「自变量：X」「因变量：Y」；
- 选单词自动走词典、短语/句子/段落走 AI 翻译；词典不可用时提示并改走 AI 单词讲解；
- 弹窗头部：最大化（`⌈⌉`，左右留 40px、上下 6vh）、全屏（铺满阅读器区域）、关闭；Esc 依次退出全屏 / 最大化 / 关闭；
- 每个页面右下角 A−/A＋ 调节正文字号（11–26px，自动记忆），右侧紧邻一个环形箭头重置按钮，点击恢复默认字号 13.5px；
- 翻译页可在设置里切换「普通 / 对照」显示：对照模式按句交替，一行原文、紧跟一行译文（原文只读可选中，译文仍可编辑）；复制按钮只复制译文。
- 对照模式下鼠标悬停原文中的单词，会以蓝色高亮译文中对应片段（悬停对照）；移开鼠标自动清除，高亮只影响显示，复制/收藏/编辑不变。
- 再次选中其它文字自动更新翻译，并清空上一段文字已抽取的变量。

## 速度

- **深度思考默认关闭**：新版推理模型默认会先“想一遍”再输出，实测同样内容从 2.0s 降到 1.0s，译文质量基本无差别；需要更严谨的术语推理时可在设置里切到「开启」或「服务商默认」；
- **流式输出**：译文按段落边生成边显示，第一段通常 0.4–0.6s 就出现，不必等整段返回；
- **结果缓存**：同一段文字在 30 分钟内再次选中直接出结果（最多缓存 80 条，弹窗提示「缓存命中」）；
- 弹窗底部会显示本次「耗时 x.xs」，便于判断是网络慢还是模型慢。

## 数据与隐私

- API Key 保存在 Zotero 本地偏好（`extensions.zotero.bettertranslate.settings`），不会上传；
- 翻译请求直连你配置的服务商（AI 为 `/chat/completions`；词典为其所选服务的公开接口），插件不经过任何第三方服务器。

## 源码、测试与打包

- 源码：`src/`（`manifest.json`、`bootstrap.js`、`prefs.js`、`preferences.*`、`adapter.js`、图标与 locale）
- 测试：`test/`（Node 原生测试，无额外依赖）
- 打包：
  ```bash
  cd src
  zip -r -X ../translation-notebook-1.4.1.xpi \
    manifest.json bootstrap.js prefs.js preferences.xhtml preferences.js preferences.css adapter.js \
    icon.png icon@2x.png icon-32.png icon-128.png locale README.md REQUIREMENTS.md
  ```
- 测试：
  ```bash
  for t in test/*.test.js; do node "$t"; done
  ```
- 自动更新清单：根目录 `updates.json`，插件 `manifest.json` 的 `update_url` 指向它。
- 原理：Zotero 官方 Reader API `Zotero.Reader.registerEventListener('renderTextSelectionPopup', …)` + 官方 `Zotero.PreferencePanes.register(...)`（详见 [Zotero 7 for Developers](https://www.zotero.org/support/dev/zotero_7_for_developers#custom_reader_event_handlers)）。

## 常见问题

- **翻译内容“用一会就消失”**：Zotero 原生“选中文本弹窗”在点击别处、切换工具或创建标注后会自动关闭，这是 Zotero 原生行为（本插件内容始终只存在于该原生弹窗内，不另开窗口）。
- **插件安装后隔一阵从列表消失 / 设置项不见了**：这是 Zotero 7.0.5+ 已知的静默安装失败现象，常见于“一次拖入多个插件”或“退出 Zotero 时正停留在阅读器页”。处理：先回到**条目列表页再退出**，一次只安装一个插件，装完重启；必要时先在插件列表卸载残留再重装。
- **弹窗里出现多块翻译**：说明同时启用了多个往选中弹窗注入内容的插件（如 Awesome GPT、Translate for Zotero 等），或在用本插件的旧版本残留——请只保留一个本插件最新版，并逐个禁用其它翻译类插件排查。

## 故障排查：设置里找不到 / 打不开插件页

1. **先确认插件本身在加载**：帮助 → 调试输出日志 → 查看输出，搜索 `Translation-Notebook`，应能看到 `设置面板已注册`。
2. 若看到 `registerPreferencePane 失败：…`，说明面板注册被 Zotero 拒绝，错误文本同时写入了偏好 `extensions.zotero.bettertranslate.pane-error`。
3. 若日志出现 `Error opening input stream (invalid filename?) … !/preferences.js`，说明 Zotero 读不到已安装 XPI 里的面板脚本——通常是**旧版本残留 / 安装包被覆盖**导致。处理：插件管理器里卸载本插件 → 完全退出 Zotero（⌘Q）→ 重新打开 → 工具 → 插件 → 齿轮 → Install Plugin From File… 重新安装。
4. 面板脚本自身异常会在面板底部显示「⚠ 面板初始化异常：…」，把该行发回即可定位。

---

更新日志见 [CHANGELOG.md](CHANGELOG.md)。
