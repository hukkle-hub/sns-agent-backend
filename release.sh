#!/bin/sh
# 올리기: 검사가 모두 통과해야만 main 으로 간다.  sh release.sh "설명"
set -e
cd "$(dirname "$0")"
for f in server.js paper.js stock*.js studio-*.js render/*.mjs; do node --check "$f"; done
for t in story crew mind room grow stock voice; do timeout 400 node test-$t.mjs > /tmp/t_$t.log 2>&1 || { tail -20 /tmp/t_$t.log; echo "막음: test-$t 실패"; exit 1; }; tail -1 /tmp/t_$t.log; done
git add -u && git add server.js stock*.js render studio-*.js test-*.mjs release.sh && { [ -z "$(git status --porcelain | grep -v "^[AMDR]  ")" ] || { git status --short; echo "막음: 빠진 파일이 있음"; exit 1; }; } && git commit -qm "$1" && git push -q origin HEAD:story-video HEAD:main && git log --oneline -1
