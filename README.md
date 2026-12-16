# SantyStudio

AI-friendly 屏幕录制与视频剪辑工作室，对标 Oil Studio / Screen Studio，原生跨平台（macOS / Windows / Linux），在 Apple Silicon 上原生 arm64 运行。

> 一句话：录屏 → 自动字幕 → AI 章节 → 一键剪辑 → 导出成片，全流程本地化。

---

## ✨ 功能特性

- **屏幕录制**：全屏 / 区域录制，支持摄像头画中画（圆形/圆角/方形、四象限定位）、麦克风与系统音频。
- **键鼠轨迹**：全局记录鼠标移动、点击、双击与按键，隐私模式可选（默认只记录修饰键组合，不落盘明文输入）。
- **自动剪辑**：基于语音字幕的自动剪辑，移除停顿/语气词，生成成片。
- **AI 字幕**：本地 [whisper.cpp](https://github.com/ggerganov/whisper.cpp) 转写，支持中英文，逐词时间戳。
- **AI 章节**：调用 OpenAI 兼容接口根据字幕自动切分章节（无网络时回退启发式切分）。
- **画面效果**：自动缩放跟随光标、光标聚光灯、光标拖尾、运动模糊、按键显示、自定义光标。
- **后期编辑**：时间线剪辑、马赛克/模糊/黑块遮罩、标注（框/箭头/文字）、背景替换与画幅比例（16:9 / 9:16 / 1:1 / 4:3）、美颜、淡入淡出、转场、倍速。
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

> ⚠️ **打包前请确认图标存在**：`electron-builder.yml` 引用了 `build/icon.icns`（mac）和 `build/icon.ico`（win），但当前 `build/` 目录只有 `entitlements.mac.plist`。缺失图标会导致打包失败。请自行准备：
> - `build/icon.icns`：macOS 图标（建议 1024×1024 源图生成）。
> - `build/icon.ico`：Windows 图标。
>
> 临时不提供图标时可注释掉 `electron-builder.yml` 中的 `icon` 字段，使用 Electron 默认图标。

### macOS 权限与签名

应用启用了 **Hardened Runtime** 并声明了以下权限（见 `build/entitlements.mac.plist` 与 `electron-builder.yml` 的 `extendInfo`）：

| 权限 | 用途 |
| --- | --- |
| 摄像头（`NSCameraUsageDescription`） | 录制画中画视频 |
| 麦克风（`NSMicrophoneUsageDescription`） | 录制讲解语音 |
| 屏幕录制（`NSScreenCaptureUsageDescription`） | 捕获屏幕内容 |
| 辅助功能 / AppleEvents（`NSAppleEventsUsageDescription`） | 记录鼠标轨迹与点击 |

首次使用录制功能时，系统会弹窗请求权限，请在「系统设置 → 隐私与安全性」中允许。未授权时对应功能不可用。

默认 `gatekeeperAssess: false`，即未签名的本地构建可直接运行；若要分发给其他用户，需用 Apple Developer ID 签名并公证：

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
npx electron-builder --win --x64
# 或在 package.json 中补充脚本后：npm run dist:win
```

产物：`release/SantyStudio Setup 0.1.0.exe`（NSIS 安装包）。

### Linux

```bash
npx electron-builder --linux --x64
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
| `npm run preview` / `npm start` | 预览构建产物 |
| `npm run typecheck` | Node + Web 端类型检查 |
| `npm run test` | 运行单元测试 |
| `npm run lint` | ESLint 检查 |
| `npm run pack` | 编译并生成未打包的应用目录（`--dir`） |
| `npm run dist:mac` | 编译并打包 macOS arm64 dmg |
| `npm run dist:mac:universal` | 编译并打包 macOS 通用 dmg |
| `npx electron-builder --win` | 打包 Windows（见上） |
| `npx electron-builder --linux` | 打包 Linux（见上） |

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

**Q：打包报 `icon.icns` 找不到？**
A：见上方「打包分发」说明，补充 `build/icon.icns` / `build/icon.ico` 或临时注释 `electron-builder.yml` 中的 `icon` 字段。

**Q：字幕生成提示「未配置本地 Whisper」？**
A：确认 `whisper-cpp` 在 PATH 中，且 `userData/models/` 下存在对应型号的 `ggml-{model}.bin`，详见「AI 能力配置」。

**Q：国外网络 `npm install` 很慢或失败？**
A：删除或注释 `.npmrc` 中的镜像配置行，使用官方源。

**Q：LLM 章节不生成？**
A：检查「设置」中的 API Key / Base URL / 模型，或确认环境变量；未配置时会回退启发式切分（无网络也能用）。

---

## 📄 License

MIT