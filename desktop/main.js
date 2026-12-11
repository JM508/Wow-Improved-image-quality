/* Wow 画质提升 · 桌面版主进程

   起一个本地 HTTP 服务，而不是直接 file:// 打开页面，原因就一个：
   页面要在 Blob worker 里 import() 运行环境，还要 fetch 模型和 wasm，
   这些在 file:// 下全被 CORS 拦死。换成 127.0.0.1 之后浏览器行为和线上
   一样，只差一个不发 CSP 头，wasm 反倒省了放行。

   服务只绑回环地址，端口随机，进程退出就关。 */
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
  let rel;
  try {
    rel = decodeURIComponent(urlPath.split("?")[0].split("#")[0]);
  } catch (e) {
    return null;
  }
  if (rel.endsWith("/")) rel += "index.html";
  const full = path.join(ROOT, path.normalize(rel).replace(/^([/\\])+/, ""));
  /* 防穿越：必须正好是 ROOT，或 ROOT 加分隔符开头的子路径。
     只比 startsWith(ROOT) 会被 web-evil 这类同前缀目录蒙过去 */
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) return null;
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

  /* 站内链接留窗口里，站外的丢给系统浏览器 */
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !url.startsWith(`http://127.0.0.1:${port}`)) {
      shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  /* 下载落到系统下载目录，完了告诉一声存在哪 */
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
