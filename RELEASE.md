# 发布 Translation-Notebook 1.6.53

## 产物

- `translation-notebook-1.6.53.xpi`：正式安装包
- `translation-notebook.xpi`：稳定下载名（内容同最新版）
- `updates.json`：Zotero 自动更新清单
- `snap.png`：README / Release 截图

## 发布

推送 `main` 与 `v1.6.53` 标签后，GitHub Actions 的 `release` workflow 会自动创建 Release 并上传 XPI 与截图。
也可以使用 `publish.sh v1.6.53`（需要已登录 `gh`）。

## 手动发布

```bash
# 确认版本与 hash
shasum -a 256 translation-notebook-1.6.53.xpi
# d5db2d8c4de9dd17081ec86115c938fabe044bdf23afb5e0fc3de45f157ff26d

git add -A
git commit -m "release: Translation-Notebook 1.6.53"
git push origin main

# 标签 + Release（附件名必须与 updates.json 的 update_link 一致）
git tag -f v1.6.53
git push -f origin v1.6.53
gh release create v1.6.53 translation-notebook-1.6.53.xpi snap.png \
  --title "Translation-Notebook 1.6.53" \
  --notes "源码、测试与 1.6.53 安装包；详见 README / CHANGELOG。"
```

## 更新清单

`updates.json` 当前指向：

- 版本：`1.6.53`
- 下载：`https://github.com/zhongrubo/translation-notebook/releases/download/v1.6.53/translation-notebook-1.6.53.xpi`
- hash：`sha256:d5db2d8c4de9dd17081ec86115c938fabe044bdf23afb5e0fc3de45f157ff26d`
- 兼容：`7.0` ~ `11.*`

换包后务必重算 hash 并回写 `updates.json`。
