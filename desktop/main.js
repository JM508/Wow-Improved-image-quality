/* Wow 画质提升 · 桌面版主进程
   ────────────────────────────────────────────────────────────
   为什么要起本地 HTTP 服务而不是直接 file:// 打开：
   页面要在 Blob worker 里 import() 运行环境、要 fetch 模型与 wasm，
   file:// 下这些都被 CORS 拦死；本地 127.0.0.1 起服务后，浏览器行为
   与线上完全一致（唯一差别是不发 CSP 头，wasm 不再需要额外放行）。
   服务只绑定回环地址，随机端口，进程退出即关。 */
const { app, BrowserWindow, shell, Menu, dialog } = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");

const ROOT = path.join(__dirname, "web");
const ENTRY = "/tools/upscale/";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".onnx": "application/octet-stream",
  ".ort": "application/octet-stream",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mp4": "video/mp4"
};

function resolvePath(urlPath) {
  let rel = decodeURIComponent(urlPath.split("?")[0].split("#")[0]);
  if (rel.endsWith("/")) rel += "index.html";
  const full = path.join(ROOT, path.normalize(rel).replace(/^([/\\])+/, ""));
  /* 防穿越：解析后必须仍在 ROOT 之下 */
  if (!full.startsWith(ROOT)) return null;
  return full;
}

function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const file = resolvePath(req.url || "/");
      if (!file) { res.writeHead(403).end("forbidden"); return; }
      fs.stat(file, (err, st) => {
        if (err || !st.isFile()) { res.writeHead(404).end("not found"); return; }
        const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
        res.writeHead(200, {
          "Content-Type": type,
          "Content-Length": st.size,
          "Cache-Control": "no-cache"
        });
        fs.createReadStream(file).pipe(res);
      });
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

let win = null;
let server = null;

function createWindow(port) {
  win = new BrowserWindow({
    width: 1180,
    height: 900,
    minWidth: 900,
    minHeight: 640,
    title: "Wow 画质提升",
    backgroundColor: "#12121a",
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      spellcheck: false
    }
  });

  /* 站内链接留在窗口里，站外链接交给系统浏览器 */
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !url.startsWith(`http://127.0.0.1:${port}`)) {
      shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  /* 下载：保存到系统下载目录，完成后提示路径 */
  win.webContents.session.on("will-download", (event, item) => {
    item.once("done", (e, state) => {
      if (state === "completed") {
        dialog.showMessageBox(win, {
          type: "info",
          title: "已保存",
          message: "图片已保存",
          detail: item.getSavePath()
        });
      }
    });
  });

  win.loadURL(`http://127.0.0.1:${port}${ENTRY}`);
  win.on("closed", () => { win = null; });
}

app.whenReady().then(async () => {
  if (!fs.existsSync(path.join(ROOT, "tools", "upscale", "index.html"))) {
    dialog.showErrorBox("安装不完整", "找不到 web/tools/upscale/index.html，请重新解压整个文件夹。");
    app.quit();
    return;
  }
  Menu.setApplicationMenu(null);
  try {
    server = await startServer();
    createWindow(server.address().port);
  } catch (e) {
    dialog.showErrorBox("启动失败", String((e && e.message) || e));
    app.quit();
  }
});

app.on("window-all-closed", () => {
  if (server) server.close();
  app.quit();
});
