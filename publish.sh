#!/usr/bin/env bash
# 译读笔记（TransRead Notebook）一键发布
# 用法：bash publish.sh [版本号，默认 v1.6.83]   （先 cd 到该文件所在目录再执行）
set -euo pipefail
REPO="${REPO:-zhongrubo/translation-notebook}"
VERSION="${1:-v1.6.83}"
XPI="${XPI:-translation-notebook-${VERSION#v}.xpi}"

# 0) 从可读源码构建压缩发布包
node build-xpi.js

# 1) 重算包 hash
HASH=$(shasum -a 256 "$XPI" | awk '{print $1}')
echo "hash: $HASH"

# 2) 用 hash 回写根目录 updates.json（保持与 Release 附件一致）
node - "$VERSION" "$HASH" "$REPO" "$XPI" <<'NODE'
const fs = require('fs');
const [V, H, REPO, XPI] = process.argv.slice(2);
const p = 'updates.json';
const u = JSON.parse(fs.readFileSync(p, 'utf8'));
const id = 'zotero-better-translate@zrb.local';
u.addons[id].updates[0].version = V.replace(/^v/, '');
u.addons[id].updates[0].update_link = 'https://github.com/' + REPO + '/releases/download/' + V + '/' + XPI;
u.addons[id].updates[0].update_hash = 'sha256:' + H;
fs.writeFileSync(p, JSON.stringify(u, null, 2) + '\n');
NODE

# 3) 提交并发布
cp "$XPI" translation-notebook.xpi
git add updates.json translation-notebook.xpi && git commit -m "chore: bump to $VERSION" && git push || true
git tag -f "$VERSION" && git push -f origin "$VERSION" || true
gh release create "$VERSION" "$XPI" snap.png --title "译读笔记（TransRead Notebook）${VERSION#v}" --notes "见仓库 README" --repo "$REPO" \
  || gh release upload "$VERSION" "$XPI" snap.png --repo "$REPO" --clobber || true
echo "OK -> https://github.com/$REPO/releases/tag/$VERSION"
