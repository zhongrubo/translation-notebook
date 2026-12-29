# 发布 Translation-Notebook 1.6.65

## 产物

- `translation-notebook-1.6.65.xpi`：正式安装包
- `translation-notebook.xpi`：稳定下载名（内容同最新版）
- `updates.json`：Zotero 自动更新清单
- `snap.png`：README / Release 截图

## 发布

推送 `main` 与 `v1.6.65` 标签后，GitHub Actions 的 `release` workflow 会自动创建 Release 并上传 XPI 与截图。
也可以使用 `publish.sh v1.6.65`（需要已登录 `gh`）。

## 手动发布

```bash
# 确认版本与 hash
shasum -a 256 translation-notebook-1.6.65.xpi
# c66adf551fb3d6d17a80edac0862b98299534757f58d2ab73ca1dfb76b3b471b

git add -A
git commit -m "release: Translation-Notebook 1.6.65"
git push origin main

# 标签 + Release（附件名必须与 updates.json 的 update_link 一致）
git tag -f v1.6.65
git push -f origin v1.6.65
gh release create v1.6.65 translation-notebook-1.6.65.xpi snap.png \
  --title "Translation-Notebook 1.6.65" \
  --notes "源码、测试与 1.6.65 安装包；详见 README / CHANGELOG。"
```

## 更新清单

`updates.json` 当前指向：

- 版本：`1.6.65`
- 下载：`https://github.com/zhongrubo/translation-notebook/releases/download/v1.6.65/translation-notebook-1.6.65.xpi`
- hash：`sha256:c66adf551fb3d6d17a80edac0862b98299534757f58d2ab73ca1dfb76b3b471b`
- 兼容：`7.0` ~ `11.*`

换包后务必重算 hash 并回写 `updates.json`。
