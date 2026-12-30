# 发布 译读笔记（TransRead Notebook）1.6.92

## 产物

- `translation-notebook-1.6.92.xpi`：正式安装包
- `translation-notebook.xpi`：稳定下载名（内容同最新版）
- `updates.json`：Zotero 自动更新清单
- `snap.png`：README / Release 截图

## 发布

推送 `main` 与 `v1.6.92` 标签后，GitHub Actions 的 `release` workflow 会自动创建 Release 并上传 XPI 与截图。
也可以使用 `publish.sh v1.6.92`（需要已登录 `gh`）。

## 手动发布

```bash
# 从可读源码构建压缩发布包并确认版本与 hash
node build-xpi.js
shasum -a 256 translation-notebook-1.6.92.xpi
# f2fe9eedae8031a2e52c6e46620b895f8917c027ac6873ce06cfdd27584296f0

git add -A
git commit -m "release: TransRead Notebook 1.6.92 (preserve metadata and references in PDF translation)"
git push origin main

# 标签 + Release（附件名必须与 updates.json 的 update_link 一致）
git tag -f v1.6.92
git push -f origin v1.6.92
gh release create v1.6.92 translation-notebook-1.6.92.xpi snap.png \
  --title "译读笔记（TransRead Notebook）1.6.92" \
  --notes "源码、测试与 1.6.92 安装包；PDF 译文自动保留期刊、作者、参考文献等原文并提升版式一致性，详见 README / CHANGELOG。"
```

## 更新清单

`updates.json` 当前指向：

- 版本：`1.6.92`
- 下载：`https://github.com/zhongrubo/translation-notebook/releases/download/v1.6.92/translation-notebook-1.6.92.xpi`
- hash：`sha256:f2fe9eedae8031a2e52c6e46620b895f8917c027ac6873ce06cfdd27584296f0`
- 兼容：`7.0` ~ `11.*`

换包后务必重算 hash 并回写 `updates.json`。
