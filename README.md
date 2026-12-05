# 画质提升（Wow Upscale）

本地超分辨率小工具：选一张图，用 Real-CUGAN / Real-ESRGAN 在设备上把分辨率放大 2 倍。
推理全部在前端（onnxruntime-web + WASM）完成，图片不上传、不经过任何服务器，断网也能用。

仓库里放的是两个端共用的同一套页面：

- **Android 版**：WebView 壳 + 原生桥（保存到指定目录、通知栏进度、应用内更新、崩溃日志导出）。
- **桌面版**：Electron 壳，直接加载同一份页面，免安装目录形式分发。

## 目录

```
appbundle.js                      页面生成器：从站点产物里抽出「画质提升」这一页，拼成独立应用包
android-app/
  app/src/main/assets/            生成好的应用包（index.html + tools.js + wasm + 模型）
  app/src/main/java/.../MainActivity.java    WebView 宿主与 JS 桥
  app/src/main/res/               图标、字符串、FileProvider 路径
  sync-assets.js                  把应用包同步进 assets
  build.gradle  settings.gradle
desktop/
  main.js                         Electron 主进程
  build.js                        同步应用包 + 打免安装目录
```

## 构建

需要 Node 18+、JDK 17、Android SDK（platform 34 / build-tools 34）、Gradle 8.7。
仓库里没有提交 Gradle wrapper，直接用本机的 `gradle` 命令即可。

### 1. 生成应用包

`appbundle.js` 不重复写样式和结构，而是从站点仓库的构建产物里取：工具页样式截取 `site.css` 末尾的
工具块，结构取 `layouts/_shortcodes/tools.html` 里的 `.tool-root`，外加 `tools.js`、`upscalejs.es.js`、
onnxruntime 的 wasm 与两个 ONNX 模型。所以它需要一个并列的站点目录：

```
<workspace>/
  repo/            站点（Hugo）源码 + public/ 构建产物
  appbundle.js
```

```bash
cd repo && hugo            # 先产出 repo/public
cd .. && node appbundle.js # 产出 _appbundle/（约 19 MB）
```

### 2. 同步到两端

```bash
node android-app/sync-assets.js          # -> android-app/app/src/main/assets/
cd desktop && node build.js --sync       # -> desktop/web/，并可顺带打包
```

### 3. 打包 Android

```bash
cd android-app
gradle assembleRelease
# 产物：app/build/outputs/apk/release/app-release.apk
```

Release 需要签名，仓库里没有放密钥。自建一份 `android-app/keystore.properties`：

```properties
storeFile=keystore.jks
storePassword=...
keyAlias=...
keyPassword=...
```

`build.gradle` 检测到这份文件才会启用签名配置；没有它就只能出未签名的包。
换了签名就再也覆盖安装不上旧版本，务必把 keystore 备份好。

## 版本与更新

- `versionCode` 每发一版必须 +1：应用内更新靠它比对，同版本号改内容不会被识别为新版。
- 应用启动后会静默拉一次更新清单（JSON：`versionCode` / `versionName` / `size` / `sha256` / `url` / `notes`），
  发现更高版本就弹窗，用户选「立刻安装」后下载、校验、交给系统安装器。
- 下载的包放在 `cache/update/`，文件名带版本号；下载前清空该目录，交给安装器前用
  `getPackageArchiveInfo()` 核对包内 `versionCode`，不符直接删包，避免装错版本。
- 检查更新确认「已经是最新版」后，脚本会调用原生 `cleanUpdate()` 把下载目录清掉，不留下十几 MB 的旧包。

## 说明

- 图片解码、缩放、推理、编码全在页面里跑，原生只负责文件存取与系统集成。
- 首次使用要把 WASM 运行环境和约 7 MB 模型下载到本地缓存，之后离线可用。
- 模型文件来自上游开源超分项目，遵循各自许可；页面代码与原生壳为本仓库所有。
