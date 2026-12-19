#!/usr/bin/env node
'use strict';

// electron-builder 的 @electron/rebuild 会重新执行 ffmpeg-static 的 install.js，
// 把手工替换进去的完整 ffmpeg 冲掉（npm 包自带的 darwin-arm64 二进制不完整，
// 缺 libass/x264，导出会失败）。这个 afterPack 钩子在依赖重建完成之后、asar
// 打包结束之前，把带 libass/x264/aac 的完整 ffmpeg 放进 app.asar.unpacked。

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const BINARIES = {
  'darwin-arm64': {
    url: 'https://github.com/ncryptedV1/ffmpeg-static/releases/download/b8.0.1/ffmpeg-darwin-arm64',
    sha256: '77d2c853f431318d55ec02676d9b2f185ebfdddb9f7677a251fbe453affe025a'
  },
  'darwin-x64': {
    url: 'https://github.com/ncryptedV1/ffmpeg-static/releases/download/b8.0.1/ffmpeg-darwin-x64',
    sha256: '430d60fbf419dab28daee9b679e7929a31ee9bae53f6e42e8ae26b725584290f'
  }
};

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function cacheDir() {
  return path.join(os.homedir(), '.cache', 'santystudio');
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

  const dest = path.join(
    context.appOutDir,
    'resources',
    'app.asar.unpacked',
    'node_modules',
    'ffmpeg-static',
    'ffmpeg'
  );
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  fs.chmodSync(dest, 0o755);
  console.log(`[ensure-ffmpeg] installed ${key} (${fs.statSync(dest).size} bytes) -> ${dest}`);
};
