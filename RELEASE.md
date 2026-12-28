# 发布 Translation-Notebook 1.6.42

## 产物

- `translation-notebook-1.6.42.xpi`：正式安装包
- `translation-notebook.xpi`：稳定下载名（内容同最新版）
- `updates.json`：Zotero 自动更新清单
- `snap.png`：README / Release 截图

## 发布

推送 `main` 与 `v1.6.42` 标签后，GitHub Actions 的 `release` workflow 会自动创建 Release 并上传 XPI 与截图。
也可以使用 `publish.sh v1.6.42`（需要已登录 `gh`）。

## 手动发布

```bash
# 确认版本与 hash
shasum -a 256 translation-notebook-1.6.42.xpi
# 74369c27e29f815dc05677c1a90c896d094f949bd201f40d24bc26ed1d4969df

git add -A
git commit -m "release: Translation-Notebook 1.6.42"
git push origin main

# 标签 + Release（附件名必须与 updates.json 的 update_link 一致）
git tag -f v1.6.42
git push -f origin v1.6.42
gh release create v1.6.42 translation-notebook-1.6.42.xpi snap.png \
  --title "Translation-Notebook 1.6.42" \
  --notes "源码、测试与 1.6.42 安装包；详见 README / CHANGELOG。"
```

## 更新清单

`updates.json` 当前指向：

- 版本：`1.6.42`
- 下载：`https://github.com/zhongrubo/translation-notebook/releases/download/v1.6.42/translation-notebook-1.6.42.xpi`
- hash：`sha256:74369c27e29f815dc05677c1a90c896d094f949bd201f40d24bc26ed1d4969df`
- 兼容：`7.0` ~ `11.*`

换包后务必重算 hash 并回写 `updates.json`。
