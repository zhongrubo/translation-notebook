# 发布 译读笔记（TransRead Notebook）1.6.88

## 产物

- `translation-notebook-1.6.88.xpi`：正式安装包
- `translation-notebook.xpi`：稳定下载名（内容同最新版）
- `updates.json`：Zotero 自动更新清单
- `snap.png`：README / Release 截图

## 发布

推送 `main` 与 `v1.6.88` 标签后，GitHub Actions 的 `release` workflow 会自动创建 Release 并上传 XPI 与截图。
也可以使用 `publish.sh v1.6.88`（需要已登录 `gh`）。

## 手动发布

```bash
# 从可读源码构建压缩发布包并确认版本与 hash
node build-xpi.js
shasum -a 256 translation-notebook-1.6.88.xpi
# e90f559c15066ff8e174cfb69cfdf6def97d3eaa609acab849cf85d6c36416c6

git add -A
git commit -m "release: TransRead Notebook 1.6.88 (two-page restore icon)"
git push origin main

# 标签 + Release（附件名必须与 updates.json 的 update_link 一致）
git tag -f v1.6.88
git push -f origin v1.6.88
gh release create v1.6.88 translation-notebook-1.6.88.xpi snap.png \
  --title "译读笔记（TransRead Notebook）1.6.88" \
  --notes "源码、测试与 1.6.88 安装包；恢复对照窗口按钮改用左右并排的两个页面图标，详见 README / CHANGELOG。"
```

## 更新清单

`updates.json` 当前指向：

- 版本：`1.6.88`
- 下载：`https://github.com/zhongrubo/translation-notebook/releases/download/v1.6.88/translation-notebook-1.6.88.xpi`
- hash：`sha256:e90f559c15066ff8e174cfb69cfdf6def97d3eaa609acab849cf85d6c36416c6`
- 兼容：`7.0` ~ `11.*`

换包后务必重算 hash 并回写 `updates.json`。
