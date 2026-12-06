/* 把工作区根的 _appbundle 拷进安卓 assets。只有「画质提升」这一个工具，
   assets 根就是应用内那个虚拟站点的根：

     assets/tools/upscale/index.html   独立页，appbundle.js 生成
     assets/tools.js
     assets/tools/upscale/{upscalejs.es.js, js/, models/}

   用法：先在根目录跑 node appbundle.js，再跑这个。 */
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

/* 原生 ncnn 通道的模型源（realsr x2 / cugan up2x-no-denoise）。
   页面包里没有，单独从 native-models 拷进去，避免每次同步 assets 都丢。 */
const NATIVE_MODELS = path.join(HERE, "native-models");
if (fs.existsSync(NATIVE_MODELS)) {
  fs.cpSync(NATIVE_MODELS, path.join(DEST, "models", "upscale"), { recursive: true });
  console.log("原生模型已并入 assets/models/upscale");
}

let bytes = 0;
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else bytes += fs.statSync(p).size;
  }
})(DEST);

console.log("assets 已同步：" + (bytes / 1048576).toFixed(1) + " MB → " + DEST);
