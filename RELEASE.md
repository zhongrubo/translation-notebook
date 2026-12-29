# 发布 译读笔记（TransRead Notebook）1.6.87

## 产物

- `translation-notebook-1.6.87.xpi`：正式安装包
- `translation-notebook.xpi`：稳定下载名（内容同最新版）
- `updates.json`：Zotero 自动更新清单
- `snap.png`：README / Release 截图

## 发布

推送 `main` 与 `v1.6.87` 标签后，GitHub Actions 的 `release` workflow 会自动创建 Release 并上传 XPI 与截图。
也可以使用 `publish.sh v1.6.87`（需要已登录 `gh`）。

## 手动发布

```bash
# 从可读源码构建压缩发布包并确认版本与 hash
node build-xpi.js
shasum -a 256 translation-notebook-1.6.87.xpi
# 24853a2f22d40a8fcfddc5c809dcb6dcb9eef158203b8c0db1acdc74b2e00d6d

git add -A
git commit -m "release: TransRead Notebook 1.6.87 (click-away clears selection)"
git push origin main

# 标签 + Release（附件名必须与 updates.json 的 update_link 一致）
git tag -f v1.6.87
git push -f origin v1.6.87
gh release create v1.6.87 translation-notebook-1.6.87.xpi snap.png \
  --title "译读笔记（TransRead Notebook）1.6.87" \
  --notes "源码、测试与 1.6.87 安装包；对照页选中内容后点击其他区域立即取消选区与双向高亮，详见 README / CHANGELOG。"
```

## 更新清单

`updates.json` 当前指向：

- 版本：`1.6.87`
- 下载：`https://github.com/zhongrubo/translation-notebook/releases/download/v1.6.87/translation-notebook-1.6.87.xpi`
- hash：`sha256:24853a2f22d40a8fcfddc5c809dcb6dcb9eef158203b8c0db1acdc74b2e00d6d`
- 兼容：`7.0` ~ `11.*`

换包后务必重算 hash 并回写 `updates.json`。
