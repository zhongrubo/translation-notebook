# 发布 Translation-Notebook 1.0.90

## 产物

- `translation-notebook-1.0.90.xpi`：正式安装包
- `translation-notebook.xpi`：稳定下载名（内容同最新版）
- `updates.json`：Zotero 自动更新清单
- `snap.png`：README 截图

## 手动发布

```bash
# 确认版本与 hash
shasum -a 256 translation-notebook-1.0.90.xpi
# ceb7f739e8031b23c861dbeb8bae839ddc75d682c4b4d66279b388e403457d30

git add -A
git commit -m "release: Translation-Notebook 1.0.90"
git push origin main

# 标签 + Release（附件名必须与 updates.json 的 update_link 一致）
git tag -f v1.0.90
git push -f origin v1.0.90
gh release create v1.0.90 translation-notebook-1.0.90.xpi snap.png \
  --title "Translation-Notebook 1.0.90" \
  --notes "源码、测试与 1.0.90 安装包；详见 README / CHANGELOG。"
```

## 更新清单

`updates.json` 当前指向：

- 版本：`1.0.90`
- 下载：`https://github.com/zhongrubo/translation-notebook/releases/download/v1.0.90/translation-notebook-1.0.90.xpi`
- hash：`sha256:ceb7f739e8031b23c861dbeb8bae839ddc75d682c4b4d66279b388e403457d30`

换包后务必重算 hash 并回写 `updates.json`。
