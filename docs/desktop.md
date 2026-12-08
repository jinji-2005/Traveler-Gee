# 桌面版（Electron）

把 Web 端原样装进一个桌面窗口，用户双击图标即可使用，不需要开终端、也不需要自己装 Node。

## 结构

```
electron/main.cjs        主进程：读 .env → 起本地 Express → 开窗口加载 http://127.0.0.1:<空闲端口>
electron-builder.yml     打包配置：mac dmg(arm64) / win nsis(x64)
scripts/build-icon.mjs   用 public/brand/icon.svg 生成 1024×1024 的 build/icon.png
```

窗口里跑的不是另一个进程，而是主进程内 `import()` 编译产物 `dist/server/index.js` 后调用
`createWebApp()`。对外仍然是一个普通的 HTTP 服务，只监听 `127.0.0.1`，端口由系统分配，避免和本地
dev server 抢 3000。

## 配置从哪来

- 开发态：读仓库根 `.env`。
- 打包态：读 `<App>/Contents/Resources/.env`（Windows 为 `resources\.env`），该文件由
  `extraResources` 从仓库 `.env` 复制，不进 git。
- 运行期产物（静态地图等）写到 `app.getPath("userData")/data`，因为 App 自身目录是只读的。

## 构建

```bash
npm run app:dev          # 编译 + 起 Electron 窗口（开发调试）
npm run app:build:mac    # → release/奇迹行者-<version>-arm64.dmg
npm run app:build:win    # → release/奇迹行者 Setup <version>.exe
npm run app:build:all    # 两个都出
```

首次构建会下载 Electron 运行时（约 100 MB）与 NSIS 工具链；国内网络不通时给命令加上代理环境变量，
例如 `HTTPS_PROXY=http://127.0.0.1:7897`。

## 已知限制

- **没有代码签名**：macOS 首次打开需右键「打开」，Windows 会弹 SmartScreen 提示。对外分发前应购买证书并
  走 notarization，否则安装体验会被拦。
- **Windows 包在 macOS 上构建**，无法在本机运行验证；产物结构已检查（`resources/.env`、`app/electron/main.cjs`、
  `app/src/skills` 均存在），但真实安装与启动仍需在 Windows 上跑一次。
- **未启用 asar**：Pi SDK 运行时会读自身包内文件，先保持普通目录最稳；后续可改成 asar + `asarUnpack`
  减小文件数。
- **内置 `.env`**：当前产物把用户的 Key 打进包里，只适合自己使用；对外分发必须改成首次启动填写或读外部配置。
- macOS 产物体积约 140 MB，主要来自 Electron 运行时与 Chromium。