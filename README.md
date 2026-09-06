# Translation-Notebook（Zotero 7 ~ 10 插件）

在 Zotero 阅读器中**选中文字即翻译**，结果直接显示在 **Zotero 自带的“文本选中”弹窗内**，不另生成任何窗口：
- 选中**单个英文单词** → 自动查**词典**；
- 选中**短语 / 句子** → 自动走 **AI 翻译**（OpenAI 兼容接口）。

译文显示区是原生可编辑区：**撤销/重做、复制粘贴、右键菜单、拼写检查**等完整文本编辑能力均由 Zotero/浏览器原生提供，可直接修改译文。弹窗按选中内容**自动**切换词典/AI（无需模式按钮）。弹窗宽度固定（约为阅读区 40%，不可手动缩放），可整体拖动；右上角有 A−/A＋ 可随时**放大/缩小译文字体**（记忆上次字号），左下角为「⧉ 复制译文」「🔖 收藏原文」「📦 打开收藏（打开/折叠右侧「收藏列表」分区）」三个圆角按钮（顺序从左到右）。

设置项（AI 服务商、双语选择、词典 Key 等）位于 **Zotero 原生设置面板**中，使用 Zotero 原生控件与样式。

## 界面预览

![Translation-Notebook 截图](snap.png)

> 截图文件 `snap.png` 已随发布包提供，仓库中请放在根目录。

## 安装

1. 打开 Zotero 7 / 8 / 9 / 10 → 菜单 **工具 → 插件**（或 编辑 → 设置 → 插件）；
2. 右上角齿轮 → **Install Plugin From File…**；
3. 选择 `translation-notebook.xpi`，重启或直接启用；
4. 打开任意 PDF / 文献阅读器，**选中文本**即可看到翻译结果。

> 本插件兼容 **Zotero 7.0 ~ 10.0.x**（manifest：`7.0` ~ `10.0.*`）。

## 设置（Zotero 原生设置面板）

打开 Zotero → **编辑 → 设置**（macOS：**Zotero → 设置**）→ 左侧选择 **“Translation-Notebook”**：

| 项目 | 说明 |
| --- | --- |
| AI 服务商 | 内置主流 OpenAI 兼容服务：OpenAI、DeepSeek、Kimi、智谱 GLM、通义千问、豆包(火山方舟)、百度文心(千帆)、腾讯混元、讯飞星火、Groq、xAI、Mistral、Google Gemini、OpenRouter、硅基流动、Ollama(本机)、自定义 —— 切换自动填官方 URL 与示例模型 |
| AI 接口地址 | Base URL（自动拼接 `/chat/completions`） |
| AI API Key | **每个服务商分别记忆**，重复输入自动覆盖该服务商旧值（Ollama 本机可留空） |
| 模型 | 跟随服务商预设，可自行修改 |
| 原文语言 | 下拉列表 + 「自动检测（推荐）」 |
| 目标语言 | 下拉列表（60+ 主流语言），默认中文 |
| 词典服务 | 有道（免费默认）/ Free Dictionary API / Wordnik / Merriam-Webster / 自定义 HTTP JSON / 关闭 |
| 词典 URL | GET 地址模板，`{word}`=单词、`{key}`=该词典 Key |
| 词典 API Key | **各词典分别记忆**，重复输入自动覆盖 |
| 释义路径/语言 | 释义 JSON 点路径（数组自动展开）与释义语言（中/英） |

> 词典接口限定为 GET + JSON 类（有道免费、Free Dictionary、Wordnik、Merriam-Webster 均为公开 JSON 接口）；官方 POST+签名类（如有道智云、百度翻译开放平台等）可自建网关后经「自定义」接入。
> 词典无结果或失效时自动改用 AI 翻译，并在弹窗内提示。

## 交互说明

- 选中文字后，翻译块出现在 Zotero 原生选中弹窗内（随选中文字定位、随滚动更新，由 Zotero 管理）；
- 译文区可直接编辑（原生撤销/复制/粘贴/右键菜单完整可用），编辑内容在弹窗重渲染时自动保留；
- 「复制译文」一键复制当前译文；选中单词自动走词典、短语/句子自动走 AI；
- 弹窗右上角 A−/A＋ 调节译文字号（11–26px，自动记忆）；左下角「复制译文 / 收藏原文 / 打开收藏」；弹窗宽度固定不可手动缩放；
- 点「打开收藏」：右侧内容窗格打开并展开「收藏列表」分区；再点一次即折叠该分区（分区标题本身也可点击折叠）；
- 再次选中其它文字自动更新翻译。

## 数据与隐私

- API Key 保存在 Zotero 本地偏好（`extensions.zotero.bettertranslate.settings`），不会上传；
- 翻译请求直连你配置的服务商（AI 为 `/chat/completions`；词典为其所选服务的公开接口），插件不经过任何第三方服务器。

## 开发者

- 源码文件：`manifest.json`、`bootstrap.js`（根目录），`preferences.xhtml / preferences.js / preferences.css（根目录）`（原生设置面板），根目录 `prefs.js`（默认偏好）
- 原理：Zotero 官方 Reader API `Zotero.Reader.registerEventListener('renderTextSelectionPopup', …)` + 官方 `Zotero.PreferencePanes.register(...)`（详见 [Zotero 7 for Developers](https://www.zotero.org/support/dev/zotero_7_for_developers#custom_reader_event_handlers)）
- 重新打包：`zip -r -X zotero-better-translate.xpi manifest.json bootstrap.js prefs.js preferences.xhtml preferences.js preferences.css`

## 常见问题

- **翻译内容“用一会就消失”**：Zotero 原生“选中文本弹窗”在点击别处、切换工具或创建标注后会自动关闭，这是 Zotero 原生行为（本插件内容始终只存在于该原生弹窗内，不另开窗口）。
- **插件安装后隔一阵从列表消失 / 设置项不见了**：这是 Zotero 7.0.5+ 已知的静默安装失败现象，常见于“一次拖入多个插件”或“退出 Zotero 时正停留在阅读器页”。处理：先回到**条目列表页再退出**，一次只安装一个插件，装完重启；必要时先在插件列表卸载残留再重装。
- **弹窗里出现多块翻译**：说明同时启用了多个往选中弹窗注入内容的插件（如 Awesome GPT、Translate for Zotero 等），或在用本插件的旧版本残留——请只保留一个本插件最新版，并逐个禁用其它翻译类插件排查。
