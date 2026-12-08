// Electron 主进程：在本进程内起 Express 服务，再用窗口加载本地页面。
// 这样打包后只有一个 App，不需要用户另外开终端跑 npm。
const { app, BrowserWindow, dialog, shell } = require("electron");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

/** 读取 KEY=VALUE 形式的 .env；已存在的变量优先，避免打包配置被文件覆盖 */
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return false;
  const text = fs.readFileSync(file, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return true;
}

/** 让系统分配一个空闲端口：用户机器上可能已经有 dev server 占着 3000 */
function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => (port ? resolve(port) : reject(new Error("无法分配本地端口"))));
    });
  });
}

function showErrorPage(win, message) {
  const safe = String(message)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<body style="font-family:-apple-system,'PingFang SC',sans-serif;padding:48px;background:#faf7f2;color:#2b2622">
<h2 style="font-weight:600">奇迹行者启动失败</h2>
<p style="line-height:1.7">${safe}</p>
<p style="color:#8a7f74">常见原因：配置里缺少 AMAP_KEY、模型接口不可用、或本地端口被占用。</p>
</body></html>`;
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

async function startServer() {
  const appRoot = app.getAppPath();
  const configPath = path.join(appRoot, "dist", "config.js");
  const serverPath = path.join(appRoot, "dist", "server", "index.js");
  if (!fs.existsSync(configPath) || !fs.existsSync(serverPath)) {
    throw new Error("找不到编译产物 dist/，请先执行 npm run build。");
  }

  const { loadAppConfig } = await import(pathToFileURL(configPath).href);
  const { createWebApp } = await import(pathToFileURL(serverPath).href);

  const config = loadAppConfig();
  const port = await findFreePort();
  config.web.port = port;
  config.web.host = "127.0.0.1";

  const { app: expressApp, manager } = createWebApp({ config });
  await new Promise((resolve, reject) => {
    const server = expressApp.listen(port, "127.0.0.1", resolve);
    server.on("error", reject);
  });

  return { port, manager };
}

function guardNavigation(win, baseUrl) {
  // 站内页面留在窗口里，外部链接交给系统浏览器，避免 App 变成浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(baseUrl)) {
      event.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    }
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  let managerRef = null;

  app.on("second-instance", () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    const envFile = app.isPackaged
      ? path.join(process.resourcesPath, ".env")
      : path.join(app.getAppPath(), ".env");
    loadEnvFile(envFile);
    // 打包后 App 目录只读，静态地图等运行期产物落到用户数据目录
    process.env.DATA_DIR = path.join(app.getPath("userData"), "data");

    const win = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 1024,
      minHeight: 700,
      backgroundColor: "#faf7f2",
      title: "奇迹行者",
      show: false,
    });

    try {
      const { port, manager } = await startServer();
      managerRef = manager;
      const baseUrl = `http://127.0.0.1:${port}`;
      guardNavigation(win, baseUrl);
      win.once("ready-to-show", () => win.show());
      await win.loadURL(baseUrl);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      dialog.showErrorBox("奇迹行者启动失败", message);
      showErrorPage(win, message);
      win.show();
    }
  });

  app.on("window-all-closed", () => {
    if (managerRef) {
      try {
        managerRef.disposeAll();
      } catch {
        // 退出阶段尽力清理，异常不应阻止关闭
      }
    }
    app.quit();
  });
}