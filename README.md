# SantyStudio

AI-friendly 屏幕录制与视频剪辑工作室，原生跨平台（macOS / Windows / Linux），在 Apple Silicon 上原生 arm64 运行。

> 一句话：本地录屏与字幕转写，配合本地规则或自选 LLM 辅助剪辑，导出成片。

---

## ✨ 功能特性

- **屏幕录制**：全屏 / 区域录制，支持摄像头画中画（圆形/圆角/方形、四象限定位）、麦克风与系统音频。
- **键鼠轨迹**：全局记录鼠标移动、点击、双击与按键，隐私模式可选（默认只记录修饰键组合，不落盘明文输入）。
- **自动剪辑**：基于语音字幕的自动剪辑，移除停顿/语气词，生成成片。
- **AI 字幕**：本地 [whisper.cpp](https://github.com/ggerganov/whisper.cpp) 转写，支持中英文，逐词时间戳。
- **AI 章节**：调用 OpenAI 兼容接口根据字幕自动切分章节（无网络时回退启发式切分）。
- **画面效果**：自动缩放跟随光标、光标聚光灯、光标拖尾、运动模糊、按键显示、自定义光标。
- **后期编辑**：时间线剪辑、马赛克/模糊/黑块遮罩、标注（框/箭头/文字）、背景替换与画幅比例（16:9 / 9:16 / 1:1 / 4:3）、美颜、淡入淡出、转场、倍速。
- **轻量美颜**：中心渐变区域内进行保边平滑和柔和提亮，无需模型或网络；不识别人脸或皮肤，背景可能受到影响。预览与导出使用不同的高斯模糊实现，效果可能略有差异。
- **音频处理**：音量标准化、降噪、背景音乐 + 人声闪避。
- **导出**：硬件编码（VideoToolbox / NVENC 等）、可调分辨率与帧率，烧录字幕。
- **健壮性**：录制会话写盘标记，崩溃/强制退出后下次启动自动恢复未完成的录制。

---

## 🧰 技术栈

| 层 | 技术 |
| --- | --- |
| 桌面框架 | Electron 33 |
| 构建工具 | electron-vite（Vite + React 插件） |
| 前端 | React 18 + TypeScript + Zustand |
| 打包分发 | electron-builder（mac dmg / win nsis / linux AppImage） |
| 视频处理 | ffmpeg-static（内置 ffmpeg） |
| 全局键鼠钩子 | uiohook-napi（原生模块，需按平台重建） |
| 本地语音转写 | whisper.cpp（外部二进制 + ggml 模型） |
| AI 章节 | OpenAI 兼容 Chat Completions API |

---

## 📋 环境要求

- **Node.js** ≥ 20（CI 使用 Node 24，推荐 22 LTS 或 24）
- **npm** ≥ 9
- **操作系统**：
  - macOS 12+（Apple Silicon 原生 arm64，也支持 Intel x64 / Universal）
  - Windows 10/11
  - Linux（主流发行版，AppImage）
- 打包 macOS 应用时建议在 macOS 上进行（跨平台交叉构建 dmg 不可靠）。

---

## 🚀 快速开始（以 macOS 为例）

### 1. 克隆与安装

```bash
git clone <your-repo-url> santystudio
cd santystudio
npm install
```

> 项目根目录的 `.npmrc` 配置了 npmmirror 镜像（electron / electron-builder / ffmpeg-static）。
> - 在国内网络环境下保留即可加速下载。
> - 在国外或无法访问 npmmirror 的网络中，请将 `.npmrc` 中的三行镜像注释或删除，使用官方源。

### 2. 开发模式运行

```bash
npm run dev
```

首次启动会编译 main / preload / renderer 三端并打开应用窗口（1440×900）。修改源码会热更新。

> 若启动后全局键鼠钩子失效（鼠标轨迹 / 按键不记录），通常是原生模块未对当前 Electron 版本重建，执行：
> ```bash
> npx electron-rebuild
> ```

### 3. 生产构建

```bash
npm run build
```

产物输出到 `out/`（main / preload / renderer）。

### 4. 预览构建产物

```bash
npm run preview
# 或
npm start
```

---

## ⚙️ 环境一键准备（推荐）

普通录屏不需要 Whisper。生成字幕或对无字幕素材一键出片需要 whisper 可执行文件和 ggml 模型；macOS 录系统声音还需安装 BlackHole，并在「音频 MIDI 设置」中配置多输出设备，将系统输出切换至该设备，在录制页选择 BlackHole 输入。只录麦克风不需要 BlackHole。项目提供零依赖脚本一键准备（无需先 `npm install`）：

```bash
npm run setup
# 等价于 node scripts/setup.mjs
```

脚本会自动完成：

- **下载模型**：把 `ggml-base.bin` 下载到应用的 `models/` 目录（`huggingface.co` 失败时自动回退 `hf-mirror.com`，国内网络无需手动换源）。
- **配置 whisper 二进制**：macOS 上检测到 Homebrew 会自动 `brew install whisper-cpp`，并把**绝对路径**写入 `settings.json`（避免从 Finder 启动时 GUI 应用 PATH 找不到 `/opt/homebrew/bin`）。
- **BlackHole 引导**：检测是否已安装，未装时给出 `brew install blackhole-2ch` 命令与「音频 MIDI 设置」配置步骤；加 `--install-blackhole` 可自动安装。
- **图标检测**：确认 `build/icon.icns` / `build/icon.ico` 存在（仓库已内置白底纸飞机图标，缺失不影响功能仅美观）；可用 `node scripts/build-icon.mjs` 重新生成。

脚本**幂等**，可反复运行；已就绪的依赖会跳过。常用选项：

```bash
npm run setup -- --model small              # 指定模型（tiny/base/small/medium/large-v3）
npm run setup -- --install-blackhole        # 自动装 BlackHole
npm run setup -- --model-mirror https://hf-mirror.com   # 手动指定镜像
npm run setup -- --app-name santystudio     # dev 模式（npm run dev）的目录名是小写
```

> 打包后应用的 userData 目录名为 `SantyStudio`，`npm run dev` 时是小写 `santystudio`；脚本会检测两个目录并同步模型与配置，两边都能用。

---

## 📦 打包分发

打包配置见 [`electron-builder.yml`](./electron-builder.yml)。

### macOS（在 Mac 上执行）

```bash
# Apple Silicon 原生 arm64 dmg
npm run dist:mac

# 同时包含 arm64 + x64 的通用包（体积更大，兼容 Intel Mac）
npm run dist:mac:universal
```

产物位于 `release/` 目录，例如 `release/SantyStudio-0.1.0-arm64.dmg`。

> **应用图标**：仓库已在 `build/` 内置白底纸飞机图标（`icon.icns` / `icon.ico` / `icon.png`），`electron-builder.yml` 会自动引用，打包直接使用，无需手动准备。
> 如需重新生成或更换自定义图案，运行零依赖脚本（仅用 Node 内置模块，无需网络、无需 ImageMagick / iconutil）：
> ```bash
> node scripts/build-icon.mjs
> ```
> 图案与颜色在 `scripts/build-icon.mjs` 顶部的几何定义里修改后重跑即可；图标缺失**不会导致打包失败**，electron-builder 会回退到默认 Electron 图标并打印一条 `default Electron icon is used` 警告。

### macOS 权限与签名

应用启用了 **Hardened Runtime** 并声明了以下权限（见 `build/entitlements.mac.plist` 与 `electron-builder.yml` 的 `extendInfo`）：

| 权限 | 用途 |
| --- | --- |
| 摄像头（`NSCameraUsageDescription`） | 录制画中画视频 |
| 麦克风（`NSMicrophoneUsageDescription`） | 录制讲解语音 |
| 屏幕录制（`NSScreenCaptureUsageDescription`） | 捕获屏幕内容 |
| 辅助功能 / AppleEvents（`NSAppleEventsUsageDescription`） | 记录鼠标轨迹与点击 |

首次使用录制功能时，系统会弹窗请求权限，请在「系统设置 → 隐私与安全性」中允许。未授权时对应功能不可用。

`gatekeeperAssess: false` 只关闭构建过程中的 Gatekeeper 检查，并不保证未签名应用能在其他 Mac 上直接打开。向其他用户分发通常需要 Apple Developer ID 签名并公证：

```bash
# 设置签名身份后打包
export CSC_LINK=<你的 .p12 证书路径>
export CSC_KEY_PASSWORD=<证书密码>
export APPLE_ID=<你的 Apple ID>
export APPLE_APP_SPECIFIC_PASSWORD=<应用专用密码>
export APPLE_TEAM_ID=<Team ID>
npm run dist:mac   # electron-builder 会自动签名 + 公证
```

### Windows

```bash
npm run dist:win
```

产物：`release/SantyStudio Setup 0.1.0.exe`（NSIS 安装包）。

> **Windows 打包缓存自动修复**：electron-builder 首次打包会下载 `winCodeSign` 等工具到 `%LOCALAPPDATA%\electron-builder\Cache\`。该工具包内含 macOS 的 dylib 符号链接，在**非管理员 / 未开启「开发者模式」**的 Windows 上，7-Zip 无法创建符号链接，会导致解压失败、打包中止（报错 `Cannot create symbolic link : 客户端没有所需的特权`）。
>
> 项目已在打包脚本前接入 [`scripts/prepare-builder-cache.cjs`](./scripts/prepare-builder-cache.cjs)：它会预解压缓存并把符号链接失败留下的 0 字节占位文件用同目录真实文件填充，使 electron-builder 命中缓存、跳过下载。直接 `npm run dist:win` 即可，无需手动干预。
>
> 若仍遇到同类问题，可任选其一：
> 1. 以管理员身份运行终端，或在「设置 → 隐私和安全性 → 开发者选项」中开启**开发者模式**（允许创建符号链接），然后删除 `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign` 重新打包；
> 2. 设置环境变量 `ELECTRON_BUILDER_CACHE` 指向一个已有完整缓存的目录。

### Linux

```bash
npm run dist:linux
```

产物：`release/SantyStudio-0.1.0.AppImage`。赋予执行权限后双击运行：

```bash
chmod +x release/SantyStudio-0.1.0.AppImage
./release/SantyStudio-0.1.0.AppImage
```

> Linux 上 `safeStorage` 加密依赖系统 keyring；无头环境下 LLM API Key 会以明文存储，设置页会给出提示。

---

## 🤖 AI 能力配置

### 本地字幕：whisper.cpp

应用通过外部 `whisper-cpp` 二进制进行本地语音转写，**不会上传音频到云端**。

1. 安装 whisper.cpp（macOS 推荐 Homebrew 或自行编译）：

   ```bash
   brew install whisper-cpp      # 若可用；否则从源码编译 main 得到 whisper-cli
   which whisper-cpp            # 确认在 PATH 中
   ```

2. 下载 ggml 模型，放入应用的模型目录：

   | 操作系统 | 模型目录 |
   | --- | --- |
   | macOS | `~/Library/Application Support/SantyStudio/models/` |
   | Windows | `%APPDATA%\SantyStudio\models\` |
   | Linux | `~/.config/SantyStudio/models/` |

   模型文件名必须为 `ggml-{型号}.bin`，支持 `tiny` / `base` / `small` / `medium` / `large-v3`。默认使用 `base`：

   ```bash
   # macOS 示例
   mkdir -p ~/Library/Application\ Support/SantyStudio/models
   cd ~/Library/Application\ Support/SantyStudio/models
   curl -L -o ggml-base.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin
   ```

3. 在应用「设置」中：
   - **Whisper 可执行文件**：留空则使用 PATH 中的 `whisper-cpp`；也可填绝对路径（环境变量 `SANTY_WHISPER_BIN` 可覆盖）。
   - **Whisper 模型**：选择已下载的型号。

模型下载地址：https://huggingface.co/ggerganov/whisper.cpp

### AI 章节：LLM 接口

支持任意 OpenAI 兼容接口（OpenAI / DeepSeek / 通义千问 / 本地 vLLM 等）。两种配置方式任选：

**方式一：应用内「设置」**（推荐，API Key 经系统安全存储加密保存）

- API Key
- Base URL（默认 `https://api.openai.com/v1`）
- 模型名（默认 `gpt-4o-mini`）

**方式二：环境变量**（适合 CI / 脚本启动）

```bash
export SANTY_LLM_API_KEY=sk-xxxx
export SANTY_LLM_BASE_URL=https://api.openai.com/v1   # 可选
export SANTY_LLM_MODEL=gpt-4o-mini                    # 可选
```

> 环境变量优先级高于设置；`OPENAI_API_KEY` 也可作为 `SANTY_LLM_API_KEY` 的回退。未配置 LLM 时，章节生成会回退到基于字幕停顿的启发式切分，不影响其它功能。
>
> **隐私与费用**：Whisper 在本机处理录音，但使用 LLM 生成章节、语气词或剪辑方案时，会把字幕文本、时间信息及相关剪辑偏好发送到配置的 API 地址。远程服务的数据处理和费用由服务商决定；选择本机兼容服务可避免发送到远程服务器。不配置 LLM 或请求失败时使用本地规则。一键出片会自动应用建议，导出后仍需人工检查成片。

---

## 📁 数据目录

所有录制、工程、模型与设置均存储在 Electron 的 `userData` 目录：

| 操作系统 | 路径 |
| --- | --- |
| macOS | `~/Library/Application Support/SantyStudio/` |
| Windows | `%APPDATA%\SantyStudio\` |
| Linux | `~/.config/SantyStudio/` |

| 子目录/文件 | 内容 |
| --- | --- |
| `recordings/` | 原始录制文件（webm / 摄像头 / 音频） |
| `projects/` | 工程元数据与剪辑结果，每个工程一个子目录 |
| `models/` | whisper ggml 模型 |
| `settings.json` | 应用设置（LLM Key 加密存储） |

清理时可直接删除对应目录，不影响应用本身。

---

## 🔧 脚本说明

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 启动开发模式（热更新） |
| `npm run build` | 编译三端到 `out/` |
| `npm run setup` | 一键准备运行环境（下载模型、配置 whisper、引导 BlackHole、检测图标） |
| `node scripts/build-icon.mjs` | 生成应用图标（白底纸飞机，零依赖，输出到 `build/`） |
| `npm run preview` / `npm start` | 预览构建产物 |
| `npm run typecheck` | Node + Web 端类型检查 |
| `npm run test` | 运行单元测试 |
| `npm run lint` | ESLint 检查 |
| `npm run pack` | 编译并生成未打包的应用目录（`--dir`） |
| `npm run dist:mac` | 编译并打包 macOS arm64 dmg |
| `npm run dist:mac:universal` | 编译并打包 macOS 通用 dmg |
| `npm run dist:win` | 编译并打包 Windows NSIS 安装包（自动修复 winCodeSign 缓存） |
| `npm run dist:linux` | 编译并打包 Linux AppImage |
| `npm run release` | 编译并打包，同时发布到 GitHub Releases（需设置 `GH_TOKEN`） |

---

## 🏗️ 项目结构

```
santystudio/
├── src/
│   ├── main/            # Electron 主进程（录制、ffmpeg、钩子、IPC、whisper、LLM）
│   │   ├── index.ts     # 入口：窗口、生命周期、崩溃恢复
│   │   ├── recorder.ts  # 录制会话管理与崩溃恢复
│   │   ├── ffmpeg.ts    # 转码 / 探测 / 音频抽取
│   │   ├── whisper.ts   # 本地语音转写
│   │   ├── llm.ts       # AI 章节生成
│   │   └── ...
│   ├── preload/         # 预加载脚本，暴露受控 API
│   ├── renderer/        # React 渲染进程（UI / 编辑器 / 时间线）
│   │   └── src/
│   │       ├── pages/   # Home / Recorder / Editor / Settings
│   │       └── store/   # Zustand 状态
│   └── shared/          # 主进程与渲染进程共享的类型与纯函数
├── build/               # 打包资源（图标、entitlements）
├── out/                 # 编译产物（gitignore）
├── release/             # 打包产物（gitignore）
├── electron-builder.yml # 打包配置
└── electron.vite.config.ts
```

---

## 🧪 持续集成

CI（`.github/workflows/ci.yml`）在 `ubuntu-latest` / `macos-14` / `windows-latest` 三个平台上并行执行：

1. `npm ci --ignore-scripts`（原生模块脚本延迟到构建阶段）
2. `npm run lint`
3. `npm run test`
4. `npm run typecheck`
5. `npm run build`

确保提交前本地通过以上检查。

---

## ❓ 常见问题

**Q：macOS 上录制没有画面/没有鼠标轨迹？**
A：首次录制需在「系统设置 → 隐私与安全性」中授予「屏幕录制」与「辅助功能」权限，授权后**重启应用**生效。

**Q：启动报错 `Cannot find module 'uiohook-napi'` 或钩子不工作？**
A：原生模块需匹配当前 Electron 的 ABI，执行 `npx electron-rebuild` 后重试。

**Q：打包提示 `default Electron icon is used`？**
A：这只是警告，不会导致打包失败。仓库已在 `build/` 内置图标；若文件缺失，运行 `node scripts/build-icon.mjs` 重新生成白底纸飞机图标（零依赖），或将自定义 `icon.icns`（mac）/ `icon.ico`（win）放到 `build/` 即可消除。

**Q：Windows 打包报 `Cannot create symbolic link : 客户端没有所需的特权`？**
A：这是 electron-builder 下载的 `winCodeSign` 缓存解压失败（其内含 macOS dylib 符号链接，普通 Windows 权限无法创建）。`npm run dist:win` 已内置 `scripts/prepare-builder-cache.cjs` 自动修复，通常无需处理；若仍失败，以管理员身份运行终端或开启 Windows「开发者模式」后，删除 `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign` 重新打包即可。

**Q：字幕生成提示「未配置本地 Whisper」？**
A：确认 `whisper-cpp` 在 PATH 中，且 `userData/models/` 下存在对应型号的 `ggml-{model}.bin`，详见「AI 能力配置」。

**Q：国外网络 `npm install` 很慢或失败？**
A：删除或注释 `.npmrc` 中的镜像配置行，使用官方源。

**Q：LLM 章节不生成？**
A：检查「设置」中的 API Key / Base URL / 模型，或确认环境变量；未配置时会回退启发式切分（无网络也能用）。

---

## 📄 License

本项目源码基于 [MIT](./LICENSE) 协议开源。

### 随附的第三方二进制（重要）

发行包内 `Contents/Resources/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg` 是一个**独立的 FFmpeg 8.0 可执行文件**，按 **GPL-3.0-or-later** 授权。本项目仅通过 `src/main/ffmpeg.ts` 的 `resolveFfmpeg()` 以独立子进程 `spawn` 调用它（命令行参数 + stdout/stderr），不与之编译链接，属于 GPL 意义上的「mere aggregation」，其许可不传染本项目 MIT 源码；但分发该 GPL 二进制本身须按 GPLv3 §4/§6 随附许可文本与对应源码获取方式。完整声明见 [`licenses/THIRD-PARTY-NOTICES.md`](./licenses/THIRD-PARTY-NOTICES.md)。

| 项 | 值 |
| --- | --- |
| 来源 | `https://github.com/ncryptedV1/ffmpeg-static/releases/download/b8.0.1/ffmpeg-darwin-arm64`（arm64）/ `…-darwin-x64`（x64），由 `scripts/ensure-ffmpeg.cjs` 的 `afterPack` 钩子按架构下载并做 sha256 校验后注入；**不是** npm 包 `ffmpeg-static` 自带的二进制 |
| sha256（arm64） | `77d2c853f431318d55ec02676d9b2f185ebfdddb9f7677a251fbe453affe025a` |
| sha256（x64） | `430d60fbf419dab28daee9b679e7929a31ee9bae53f6e42e8ae26b725584290f` |
| 构建配置 | `--enable-gpl --enable-libx264 --enable-libx265 --enable-libvmaf --enable-libass …`（`ffmpeg -version` 可复核） |
| 随包许可文本 | 二进制同目录的 `COPYING.GPLv3`、上游 `darwin-*.LICENSE` / `darwin-*.README`；`Contents/Resources/licenses/` 下有 GPLv3 全文与第三方声明副本 |

因启用 `--enable-gpl` 与 `libx264`（GPL v2+），并组合需 `--enable-version3` 的 `libvmaf`（Apache-2.0），该二进制整体为 GPLv3。

**对应源码（GPLv3 §6）**：FFmpeg 8.0 及其依赖库源码见 <https://ffmpeg.org/download.html> / <https://git.ffmpeg.org/ffmpeg.git>；本二进制的构建配置与上游许可材料见上述 release 页面及包内 `.LICENSE` / `.README`。自本版本发布起至少三年内，可通过本仓库 Issues 索取用于重建该二进制的完整构建脚本与配置（written offer，GPLv3 §6(b)）。

MIT 许可证不适用于该 FFmpeg 二进制；本发行物不对其附加任何额外限制。