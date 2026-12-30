#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""打安装包：dist/PS-MingAI-v<版本>.zip
内容：com.mingai.ps.bridge/ 全部扩展文件 + 安装.bat + README.md + LICENSE
用法：python tools/package.py
版本号取自 com.mingai.ps.bridge/CSXS/manifest.xml 的 ExtensionBundleVersion。
"""
import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, 'dist')
EXT = 'com.mingai.ps.bridge'
SKIP_DIRS = {'__pycache__', '.git', 'node_modules'}
SKIP_EXT = {'.pyc', '.zip', '.log', '.tmp'}


def version():
    with open(os.path.join(ROOT, EXT, 'CSXS', 'manifest.xml'), encoding='utf-8') as f:
        m = re.search(r'ExtensionBundleVersion="([^"]+)"', f.read())
    if not m:
        raise SystemExit('manifest.xml 里找不到 ExtensionBundleVersion')
    return m.group(1)


def add_tree(zf, src_dir, arc_prefix):
    n = 0
    for dirpath, dirnames, filenames in os.walk(src_dir):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for name in sorted(filenames):
            if os.path.splitext(name)[1].lower() in SKIP_EXT:
                continue
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, src_dir)
            arc = arc_prefix + '/' + rel.replace(os.sep, '/')
            zf.write(full, arc)
            n += 1
    return n


def main():
    ver = version()
    os.makedirs(DIST, exist_ok=True)
    out = os.path.join(DIST, 'PS-MingAI-v%s.zip' % ver)
    count = 0
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as zf:
        count += add_tree(zf, os.path.join(ROOT, EXT), EXT)
        for f in ('安装.bat', 'README.md', 'LICENSE'):
            p = os.path.join(ROOT, f)
            if os.path.exists(p):
                zf.write(p, f)
                count += 1
    size = os.path.getsize(out)
    print('v%s -> %s' % (ver, out))
    print('files: %d, size: %.1f KB' % (count, size / 1024.0))
    return 0


if __name__ == '__main__':
    sys.exit(main())
