# 发布 译读笔记（TransRead Notebook）1.6.90

## 产物

- `translation-notebook-1.6.90.xpi`：正式安装包
- `translation-notebook.xpi`：稳定下载名（内容同最新版）
- `updates.json`：Zotero 自动更新清单
- `snap.png`：README / Release 截图

## 发布

推送 `main` 与 `v1.6.90` 标签后，GitHub Actions 的 `release` workflow 会自动创建 Release 并上传 XPI 与截图。
也可以使用 `publish.sh v1.6.90`（需要已登录 `gh`）。

## 手动发布

```bash
# 从可读源码构建压缩发布包并确认版本与 hash
node build-xpi.js
shasum -a 256 translation-notebook-1.6.90.xpi
# 4467267cd78cc6e55b8343e45cc344692410694b68e4bc7aeb33edc9cfdffca5

git add -A
git commit -m "release: TransRead Notebook 1.6.90 (keep maximized popup after closing reader tab)"
git push origin main

# 标签 + Release（附件名必须与 updates.json 的 update_link 一致）
git tag -f v1.6.90
git push -f origin v1.6.90
gh release create v1.6.90 translation-notebook-1.6.90.xpi snap.png \
  --title "译读笔记（TransRead Notebook）1.6.90" \
  --notes "源码、测试与 1.6.90 安装包；关闭当前阅读标签后保留最大化弹窗，详见 README / CHANGELOG。"
```

## 更新清单

`updates.json` 当前指向：

- 版本：`1.6.90`
- 下载：`https://github.com/zhongrubo/translation-notebook/releases/download/v1.6.90/translation-notebook-1.6.90.xpi`
- hash：`sha256:4467267cd78cc6e55b8343e45cc344692410694b68e4bc7aeb33edc9cfdffca5`
- 兼容：`7.0` ~ `11.*`

换包后务必重算 hash 并回写 `updates.json`。
