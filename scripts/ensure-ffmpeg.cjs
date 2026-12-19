#!/usr/bin/env node
'use strict';

// electron-builder 的 @electron/rebuild 会重新执行 ffmpeg-static 的 install.js，
// 把手工替换进去的完整 ffmpeg 冲掉（npm 包自带的 darwin-arm64 二进制不完整，
// 缺 libass/x264，导出会失败）。这个 afterPack 钩子在依赖重建完成之后、asar
// 打包结束之前，把带 libass/x264/aac 的完整 ffmpeg 放进 app.asar.unpacked。
//
// 该二进制是 --enable-gpl --enable-libx264 的 GPLv3 构建。本项目源码为 MIT，
// 通过独立子进程调用该二进制（mere aggregation），但分发 GPL 二进制本身仍须
// 按 GPLv3 §4/§6 随附许可全文、上游许可说明与对应源码获取方式。

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const BINARIES = {
  'darwin-arm64': {
    url: 'https://github.com/ncryptedV1/ffmpeg-static/releases/download/b8.0.1/ffmpeg-darwin-arm64',
    sha256: '77d2c853f431318d55ec02676d9b2f185ebfdddb9f7677a251fbe453affe025a',
    license: 'darwin-arm64.LICENSE',
    readme: 'darwin-arm64.README'
  },
  'darwin-x64': {
    url: 'https://github.com/ncryptedV1/ffmpeg-static/releases/download/b8.0.1/ffmpeg-darwin-x64',
    sha256: '430d60fbf419dab28daee9b679e7929a31ee9bae53f6e42e8ae26b725584290f',
    license: 'darwin-x64.LICENSE',
    readme: 'darwin-x64.README'
  }
};

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function cacheDir() {
  return path.join(os.homedir(), '.cache', 'santystudio');
}

// electron-builder 在 mac 上给的 context.appOutDir 是「包含 .app 的目录」
// （例如 release/mac-arm64），不是 app bundle 的 Contents/Resources。
// 直接写 appOutDir/resources/... 只会生成一个游离目录，不会进入 .app，
// 也就不会进入 dmg。这里解析出真正的 Resources 目录。
function resolveResourcesDir(appOutDir) {
  const direct = path.join(appOutDir, 'Contents', 'Resources');
  if (fs.existsSync(direct)) return direct;
  const app = fs.readdirSync(appOutDir).find((name) => name.endsWith('.app'));
  if (!app) throw new Error(`cannot locate .app under ${appOutDir}`);
  return path.join(appOutDir, app, 'Contents', 'Resources');
}

function ensureBinary(key) {
  const spec = BINARIES[key];
  const cached = path.join(cacheDir(), `ffmpeg-${key}`);
  fs.mkdirSync(cacheDir(), { recursive: true });

  if (!fs.existsSync(cached) || sha256(cached) !== spec.sha256) {
    console.log(`[ensure-ffmpeg] downloading ${key}`);
    const r = spawnSync('curl', ['-sSL', '--fail', '--retry', '3', '--max-time', '300', '-o', cached, spec.url], {
      stdio: 'inherit'
    });
    if (r.status !== 0) throw new Error(`curl failed with ${r.status}`);
  }
  if (sha256(cached) !== spec.sha256) throw new Error(`sha256 mismatch for ${key}`);
  return cached;
}

// Upstream release ships a LICENSE (FFmpeg license overview) and a README with
// build notes for each architecture. GPLv3 §4 requires conveying a copy of the
// license with the binary, so always place these next to it.
function ensureDoc(filename) {
  const cached = path.join(cacheDir(), filename);
  fs.mkdirSync(cacheDir(), { recursive: true });
  if (!fs.existsSync(cached) || fs.statSync(cached).size === 0) {
    console.log(`[ensure-ffmpeg] downloading ${filename}`);
    const url = `https://github.com/ncryptedV1/ffmpeg-static/releases/download/b8.0.1/${filename}`;
    const r = spawnSync('curl', ['-sSL', '--fail', '--retry', '3', '--max-time', '120', '-o', cached, url], {
      stdio: 'inherit'
    });
    if (r.status !== 0) throw new Error(`curl failed for ${filename}: ${r.status}`);
  }
  if (fs.statSync(cached).size === 0) throw new Error(`empty license document: ${filename}`);
  return cached;
}

exports.default = async function ensureFfmpeg(context) {
  // electron-builder 的 context.arch 是 Arch 数字枚举（arm64=3, x64=1）。
  const archNames = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' };
  const arch = String(archNames[context.arch] || context.arch || '').toLowerCase();
  const key = `${process.platform}-${arch.includes('arm') ? 'arm64' : 'x64'}`;
  const spec = BINARIES[key];
  if (!spec) return; // 其他平台沿用 ffmpeg-static 自带安装流程

  const src = ensureBinary(key);

  // 同时修复本地 node_modules，使 npm test 与 dev 模式也用同一个完整二进制。
  // 注意 dist:mac 会连续打 arm64 / x64 两个包，不能让交叉架构包覆盖本机二进制。
  const hostKey = `${process.platform}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
  if (key === hostKey) {
    const local = path.join(process.cwd(), 'node_modules', 'ffmpeg-static', 'ffmpeg');
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.copyFileSync(src, local);
    fs.chmodSync(local, 0o755);
  }

  const destDir = path.join(
    resolveResourcesDir(context.appOutDir),
    'app.asar.unpacked',
    'node_modules',
    'ffmpeg-static'
  );
  const dest = path.join(destDir, 'ffmpeg');
  fs.mkdirSync(destDir, { recursive: true });
  fs.copyFileSync(src, dest);
  fs.chmodSync(dest, 0o755);
  console.log(`[ensure-ffmpeg] installed ${key} (${fs.statSync(dest).size} bytes) -> ${dest}`);

  // GPLv3 §4/§6: license text, upstream notes and the full GPLv3 text must be
  // conveyed alongside the binary in every architecture's package.
  for (const doc of [spec.license, spec.readme]) {
    fs.copyFileSync(ensureDoc(doc), path.join(destDir, doc));
    console.log(`[ensure-ffmpeg] license doc -> ${path.join(destDir, doc)}`);
  }
  const gpl = path.join(process.cwd(), 'licenses', 'GPL-3.0.txt');
  if (!fs.existsSync(gpl)) throw new Error('licenses/GPL-3.0.txt (GPLv3 full text) missing');
  fs.copyFileSync(gpl, path.join(destDir, 'COPYING.GPLv3'));
  const notices = path.join(process.cwd(), 'licenses', 'THIRD-PARTY-NOTICES.md');
  if (fs.existsSync(notices)) fs.copyFileSync(notices, path.join(destDir, 'THIRD-PARTY-NOTICES.md'));
};
