# 发布 Translation-Notebook 1.0.89

## 产物

- `translation-notebook-1.0.89.xpi`：正式安装包
- `translation-notebook.xpi`：稳定下载名（内容同最新版）
- `updates.json`：Zotero 自动更新清单
- `snap.png`：README 截图

## 手动发布

```bash
# 确认版本与 hash
shasum -a 256 translation-notebook-1.0.89.xpi
# e8d7d31a3da8d6bba662b99d60e61e000bcb708e4bb90c2237f3261624d8d82d

git add -A
git commit -m "release: Translation-Notebook 1.0.89"
git push origin main

# 标签 + Release（附件名必须与 updates.json 的 update_link 一致）
git tag -f v1.0.89
git push -f origin v1.0.89
gh release create v1.0.89 translation-notebook-1.0.89.xpi snap.png \
  --title "Translation-Notebook 1.0.89" \
  --notes "源码、测试与 1.0.89 安装包；详见 README / CHANGELOG。"
```

## 更新清单

`updates.json` 当前指向：

- 版本：`1.0.89`
- 下载：`https://github.com/zhongrubo/translation-notebook/releases/download/v1.0.89/translation-notebook-1.0.89.xpi`
- hash：`sha256:e8d7d31a3da8d6bba662b99d60e61e000bcb708e4bb90c2237f3261624d8d82d`

换包后务必重算 hash 并回写 `updates.json`。
