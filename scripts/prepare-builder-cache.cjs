#!/usr/bin/env node
'use strict';

// Windows 下 electron-builder 下载的 winCodeSign 工具包内含 darwin(dylib) 符号链接。
// 非管理员 / 未开启「开发者模式」时，7-Zip 无法创建符号链接，解压返回非零退出码，
// 导致 electron-builder 判定缓存无效、反复重新下载，最终打包中止。
//
// 本脚本在打包前预解压该缓存，并把符号链接失败留下的 0 字节占位文件用同目录的
// 真实文件填充，使 electron-builder 命中缓存、跳过下载解压。
// 非 win32 平台不存在此问题，直接退出。

if (process.platform !== 'win32') process.exit(0);

const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const http = require('http');
const { spawnSync } = require('child_process');
const { createRequire } = require('module');

// 7zip-bin 是 builder-util 的嵌套依赖，从 builder-util 位置解析。
const requireFromBuilder = createRequire(require.resolve('builder-util/package.json'));
const sevenZip = requireFromBuilder('7zip-bin').path7za;

const localAppData =
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const cacheRoot =
  process.env.ELECTRON_BUILDER_CACHE || path.join(localAppData, 'electron-builder', 'Cache');

// winCodeSign 版本由 app-builder 二进制内置；electron-builder 25.x 对应 2.6.0。
const version = process.env.SANTY_WINCODESIGN_VERSION || '2.6.0';
const pkgDir = path.join(cacheRoot, 'winCodeSign');
const finalDir = path.join(pkgDir, `winCodeSign-${version}`);
const archive = path.join(pkgDir, `winCodeSign-${version}.7z`);

function exists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function sizeOf(p) {
  try {
    return fs.statSync(p).size;
  } catch {
    return -1;
  }
}

// 判定缓存是否可用：Windows 打包真正需要 signtool；darwin 的 libcrypto.dylib
// 是符号链接失败点，必须非 0 字节（说明占位文件已被修复）。
function isReady(dir) {
  const signtool = path.join(dir, 'windows-10', process.arch, 'signtool.exe');
  const dylib = path.join(dir, 'darwin', '10.12', 'lib', 'libcrypto.dylib');
  return exists(signtool) && sizeOf(dylib) > 0;
}

function mirrorBase() {
  return (
    process.env.NPM_CONFIG_ELECTRON_BUILDER_BINARIES_MIRROR ||
    process.env.npm_config_electron_builder_binaries_mirror ||
    process.env.ELECTRON_BUILDER_BINARIES_MIRROR ||
    'https://npmmirror.com/mirrors/electron-builder-binaries/'
  );
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const file = fs.createWriteStream(dest);
    const req = lib.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close();
        try {
          fs.unlinkSync(dest);
        } catch {
          /* ignore */
        }
        return resolve(download(res.headers.location, dest));
      }
      if (res.statusCode !== 200) {
        file.close();
        try {
          fs.unlinkSync(dest);
        } catch {
          /* ignore */
        }
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve()));
    });
    req.on('error', (e) => {
      try {
        file.close();
        fs.unlinkSync(dest);
      } catch {
        /* ignore */
      }
      reject(e);
    });
  });
}

function runSevenZip(args) {
  const r = spawnSync(sevenZip, args, { stdio: 'pipe' });
  // 7za 遇到符号链接创建失败返回 2，但其余文件已解压；允许 0 和 2。
  if (r.status !== 0 && r.status !== 2) {
    const tail = (r.stderr || r.stdout || Buffer.alloc(0)).toString().slice(-600);
    throw new Error(`7za exited ${r.status}: ${tail}`);
  }
}

// 扫描目录，把 0 字节的符号链接占位文件用同目录下真实版本文件填充。
// 例：libcrypto.dylib(0B) <- libcrypto.1.0.0.dylib(1.9MB)
function repairSymlinkPlaceholders(root) {
  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
        continue;
      }
      if (!ent.isFile() || sizeOf(full) !== 0) continue;
      const base = ent.name.replace(/\.[^.]+$/, '');
      let siblings;
      try {
        siblings = fs.readdirSync(dir);
      } catch {
        continue;
      }
      const real = siblings.find(
        (s) => s !== ent.name && s.startsWith(base + '.') && sizeOf(path.join(dir, s)) > 0
      );
      if (real) fs.copyFileSync(path.join(dir, real), full);
    }
  }
  walk(root);
}

(async () => {
  if (isReady(finalDir)) {
    console.log('[prepare-cache] winCodeSign cache ready, skip.');
    process.exit(0);
  }

  fs.mkdirSync(pkgDir, { recursive: true });

  if (!exists(archive)) {
    const base = mirrorBase().replace(/\/$/, '') + '/';
    const url = `${base}winCodeSign-${version}/winCodeSign-${version}.7z`;
    console.log(`[prepare-cache] downloading ${url}`);
    await download(url, archive);
  }

  if (exists(finalDir)) fs.rmSync(finalDir, { recursive: true, force: true });
  console.log('[prepare-cache] extracting (symlink errors are expected and will be repaired)');
  runSevenZip(['x', archive, `-o${finalDir}`, '-bd', '-y']);
  repairSymlinkPlaceholders(finalDir);

  if (!isReady(finalDir)) {
    console.error('[prepare-cache] cache still not ready after repair');
    process.exit(1);
  }
  console.log('[prepare-cache] winCodeSign cache prepared.');
})().catch((e) => {
  console.error('[prepare-cache] failed:', e.message);
  process.exit(1);
});