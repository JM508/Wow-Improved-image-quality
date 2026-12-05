/* 一键重建桌面版：
     1. 把「画质提升」独立应用包（工作区根的 _appbundle）同步到 app/ ——
        桌面版只有这一个工具，没有站点头尾、壁纸或其它页面。
     2. 用 electron-packager 打成免安装目录（dist/Wow画质提升-win32-x64/）。
   用法：node build.js        （只打包，用现有 app/）
        node build.js --sync （先同步应用包再打包；应用包由根目录 appbundle.js 生成）
*/
const fs = require("fs");
const path = require("path");

const HERE = __dirname;
const SRC = path.join(HERE, "..", "_appbundle");
const WEB = path.join(HERE, "web");
/* 输出目录可用环境变量覆盖：本机有 safe-delete 护栏，覆盖已有 300+ 文件的目录会超时，
   重建时改成新目录（如 WOW_OUT=dist-web-2）即可绕开，不必删旧目录 */
const OUT = path.join(HERE, process.env.WOW_OUT || "dist-web");

function sync() {
  if (!fs.existsSync(path.join(SRC, "tools", "upscale", "index.html"))) {
    throw new Error("缺少应用包 _appbundle，先在根目录跑 node appbundle.js");
  }
  fs.rmSync(WEB, { recursive: true, force: true });
  fs.cpSync(SRC, WEB, { recursive: true });
  let bytes = 0;
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else bytes += fs.statSync(p).size;
    }
  })(WEB);
  console.log("已同步应用包：" + Math.round(bytes / 1048576) + " MB → " + WEB);
}

async function main() {
  if (process.argv.includes("--sync")) sync();
  if (!fs.existsSync(WEB)) throw new Error("web/ 不存在，先加 --sync");

  const packager = require("electron-packager");
  const out = await packager({
    dir: HERE,
    name: "Wow画质提升",
    platform: "win32",
    arch: "x64",
    out: OUT,
    overwrite: true,
    asar: false,
    prune: true,
    ignore: [/^\/dist/, /^\/dist-web/, /^\/app$/, /^\/build\.js$/, /^\/README\.md$/],
    appVersion: "1.0.0",
    win32metadata: {
      CompanyName: "Wow 娱乐小站",
      FileDescription: "Wow 画质提升（离线超分）",
      ProductName: "Wow 画质提升",
      InternalName: "wow-upscale"
    }
  });
  console.log("打包完成：" + out.join(", "));
  console.log("可执行文件：" + path.join(out[0], "Wow画质提升.exe"));
}

main().catch((e) => {
  console.error("打包失败：" + ((e && e.message) || e));
  process.exit(1);
});
