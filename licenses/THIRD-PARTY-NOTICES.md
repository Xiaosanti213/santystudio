# Third-Party Notices

本项目源码采用 MIT License（见根目录 `LICENSE`）。发行包内随附一个独立的 FFmpeg 可执行文件，其许可与本项目不同，说明如下。

## FFmpeg 8.0（独立可执行文件）

- **分发位置**：`Contents/Resources/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg`
- **调用方式**：由 `src/main/ffmpeg.ts` 的 `resolveFfmpeg()` 通过 `spawn` 以独立子进程调用，仅传递命令行参数并读取 stdout/stderr；不与本项目编译链接，属于 GPL 意义上的 aggregate（mere aggregation），其许可不传染本项目 MIT 源码。
- **来源**：`https://github.com/ncryptedV1/ffmpeg-static/releases/download/b8.0.1/ffmpeg-darwin-arm64`（arm64）/ `…/ffmpeg-darwin-x64`（x64），由 `scripts/ensure-ffmpeg.cjs` 的 `afterPack` 钩子按架构下载并做 sha256 校验后注入。
- **sha256（arm64）**：`77d2c853f431318d55ec02676d9b2f185ebfdddb9f7677a251fbe453affe025a`
- **sha256（x64）**：`430d60fbf419dab28daee9b679e7929a31ee9bae53f6e42e8ae26b725584290f`
- **构建配置**（`ffmpeg -version` 可复核）：`--enable-gpl --enable-libx264 --enable-libx265 --enable-libvmaf --enable-libass …`
- **许可**：因启用 `--enable-gpl` 与 `libx264`（GPL v2+），并组合需 `--enable-version3` 的 `libvmaf`（Apache-2.0），该二进制整体按 **GPL-3.0-or-later** 授权。

### 随附的许可文本

以下文件与二进制放在同一目录，同时也在 `Contents/Resources/licenses/` 提供副本：

| 文件 | 内容 |
| --- | --- |
| `COPYING.GPLv3` / `licenses/GPL-3.0.txt` | GNU GPL v3 全文（35,149 字节） |
| `darwin-arm64.LICENSE`、`darwin-x64.LICENSE` | 上游 release 附带的 FFmpeg 许可概览 |
| `darwin-arm64.README`、`darwin-x64.README` | 上游 release 附带的构建说明 |

### 对应源码（GPLv3 §6）

FFmpeg 8.0 及其依赖库的源码可从 <https://ffmpeg.org/download.html> / <https://git.ffmpeg.org/ffmpeg.git> 获取；本二进制的完整构建配置、上游许可材料与构建说明见上述 release 页面及包内 `.LICENSE` / `.README` 文件。

自本版本发布起至少三年内，可通过本仓库 Issues 索取用于重建该二进制的完整构建脚本与配置（written offer，GPLv3 §6(b)）。

MIT 许可证不适用于该 FFmpeg 二进制；本发行物不对其附加任何额外限制。
