# 发布 Translation-Notebook 1.0.88

## 产物

- `translation-notebook-1.0.88.xpi`：正式安装包
- `translation-notebook.xpi`：稳定下载名（内容同最新版）
- `updates.json`：Zotero 自动更新清单
- `snap.png`：README 截图

## 手动发布

```bash
# 确认版本与 hash
shasum -a 256 translation-notebook-1.0.88.xpi
# 0fd7da8dbb78d25fee9c2662ea909459925ec7375fc48623cdba1a709dca23cb

git add -A
git commit -m "release: Translation-Notebook 1.0.88"
git push origin main

# 标签 + Release（附件名必须与 updates.json 的 update_link 一致）
git tag -f v1.0.88
git push -f origin v1.0.88
gh release create v1.0.88 translation-notebook-1.0.88.xpi snap.png \
  --title "Translation-Notebook 1.0.88" \
  --notes "源码、测试与 1.0.88 安装包；详见 README / CHANGELOG。"
```

## 更新清单

`updates.json` 当前指向：

- 版本：`1.0.88`
- 下载：`https://github.com/zhongrubo/translation-notebook/releases/download/v1.0.88/translation-notebook-1.0.88.xpi`
- hash：`sha256:0fd7da8dbb78d25fee9c2662ea909459925ec7375fc48623cdba1a709dca23cb`

换包后务必重算 hash 并回写 `updates.json`。
