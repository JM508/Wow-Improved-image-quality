/* 一键重建桌面版。两件事：把工作区根目录的 _appbundle 同步到 web/，再用
   electron-packager 打免安装目录。桌面版只有「画质提升」这一个工具，站点
   头尾、壁纸、别的页面一概没有。

   用法：node build.js        只打包，用现有的 web/
        node build.js --sync  先同步应用包再打包（包由根目录 appbundle.js 生成）
*/
const fs = require("fs");
const path = require("path");

const HERE = __dirname;
const SRC = path.join(HERE, "..", "_appbundle");
const WEB = path.join(HERE, "web");
/* 输出目录能拿环境变量改。本机有 safe-delete 护栏，覆盖一个三百多个文件的目录会
   一直超时，重建时干脆换个新目录（WOW_OUT=dist-web-2），旧的不动 */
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
