/* 为安卓版准备资源：只放「画质提升」这一个工具（工作区根的 _appbundle）。
   应用里没有站点头尾、壁纸、其它页面，assets 根对应应用内虚拟站点的根：
     assets/tools/upscale/index.html  ← 独立页（appbundle.js 生成）
     assets/tools.js
     assets/tools/upscale/{upscalejs.es.js, js/, models/}
   用法：先在根目录跑 node appbundle.js，再跑 node sync-assets.js */
const fs = require("fs");
const path = require("path");

const HERE = __dirname;
const SRC = path.join(HERE, "..", "_appbundle");
const DEST = path.join(HERE, "app", "src", "main", "assets");

const page = path.join(SRC, "tools", "upscale", "index.html");
if (!fs.existsSync(page)) {
  console.error("缺少应用包：" + SRC + "，先在根目录跑 node appbundle.js");
  process.exit(1);
}

fs.rmSync(DEST, { recursive: true, force: true });
fs.mkdirSync(DEST, { recursive: true });
fs.cpSync(SRC, DEST, { recursive: true });

let bytes = 0;
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else bytes += fs.statSync(p).size;
  }
})(DEST);

console.log("assets 已同步：" + (bytes / 1048576).toFixed(1) + " MB → " + DEST);
