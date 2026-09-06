# Translation-Notebook 1.0.0 — GitHub 发布说明（简明版）

账号：**zhongrubo**｜仓库（建议）：**zhongrubo/translation-notebook**（公开仓库）
更新清单：仓库根目录的 `updates.json`（插件 manifest 的 update_url 已指向：
`https://raw.githubusercontent.com/zhongrubo/translation-notebook/main/updates.json`）

## 一、把本文件夹内容推到仓库根目录

本文件夹内应位于仓库根目录：

- `translation-notebook-1.0.0.xpi` —— 正式安装包（也放一份 `translation-notebook.xpi` 方便手动下载）
- `updates.json` —— Zotero 更新清单（版本/下载链接/hash）
- `publish.sh`、`workflow-release.yml` —— 发布脚本与可选自动发布（见下）
- `snap.png` —— 功能截图（发布到 Release 附件；仓库 README 可写 `![Translation-Notebook 截图](snap.png)` 引用）
- README.md / REQUIREMENTS.md —— 说明文档（随仓库一起放根目录更佳）

## 二、手动发布（最简单，一条命令一个 Release）

```bash
# 1) 创建仓库并推送（首次）
cd <仓库目录>            # 即上面文件所在目录
git init && git add -A && git commit -m "Translation-Notebook 1.0.0"
git branch -M main
git remote add origin https://github.com/zhongrubo/translation-notebook.git
gh auth login            # 用 zhongrubo 登录
gh repo create zhongrubo/translation-notebook --public --source . --push

# 2) 打标签并发布 Release（后续每次发版重复这两步）
git tag v1.0.0 && git push origin v1.0.0
gh release create v1.0.0 translation-notebook-1.0.0.xpi snap.png --title "Translation-Notebook 1.0.0" --notes "见仓库 README"
```

发布后校验：
- Release 附件 URL 必须与 updates.json 的 update_link 完全一致：
  `https://github.com/zhongrubo/translation-notebook/releases/download/v1.0.0/translation-notebook-1.0.0.xpi`
- updates.json 的 update_hash 必须等于包 sha256（v1.0.0：`32d0f5f0b519a69480ce00db64c66f32a7548d4d00a7705499423ddc0cce94ac`），换包后请重新生成。

## 三、（可选）自动发布：GitHub Actions

把 `workflow-release.yml` 放到仓库 `.github/workflows/release.yml`，
在任意 `v*` 标签推送时自动把 `translation-notebook-1.0.0.xpi` 传为 Release 附件（脚本会从仓库根目录同名文件读取）。

## 四、同步到 Zotero 插件市场

1. 插件自带 `update_url` 指向本仓库 `updates.json` —— Zotero 会自动检查更新；
2. 多数插件聚合站（含 Zotero 插件市场等）会自动抓取：
   - 仓库公开且根目录存在 `updates.json`；
   - 存在 `v*` Release 且附件为 .xpi。
   给仓库加 Topics：`gh repo edit zhongrubo/translation-notebook --add-topic zotero,zotero-plugin,translation`
3. 需要人工登记的聚合站，把 `zhongrubo/translation-notebook`（+ README 简述）按该站收录流程提交即可。
4. 小贴士：换电脑/换仓库后，只需同步修改三处——插件 `manifest.json` 的 update_url、
   根目录 `updates.json`、以及每次 Release 的附件名与 hash。

## 五、常见错误
- Release 附件名大小写或路径与 update_link 不一致 → Zotero 提示“更新失败”；
- update_hash 过期 → 换包后务必重算：`shasum -a 256 translation-notebook-1.0.0.xpi`

## 常见错误
1. **在错误目录执行**：先 `cd "/Users/zrb/Downloads/翻译收藏插件/translation-notebook-github"` 再看 `git status`；
   若误在 `~` 建了空仓库：`cd ~ && rm -rf ~/.git`（仅限刚误建、无提交时）。
2. **zsh 不认注释**：粘贴含 `#` 的命令前先执行 `setopt interactivecomments`。
3. **Release 附件缺失 snap.png**：用 `gh release create v1.0.0 translation-notebook-1.0.0.xpi snap.png …`。
