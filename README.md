# Wow 画质提升

选一张图，把分辨率放大 2 倍或 4 倍。模型用 Real-CUGAN 和 Real-ESRGAN，推理靠 onnxruntime-web 跑在 WASM 里，全程在本机完成，图片不出设备，断网也能用。

Android 版和桌面版加载的是同一份页面，外面各套一层壳。

Android 用 WebView，壳里带一层 JS 桥，负责存图、通知栏进度、应用内更新、导出崩溃日志。桌面用 Electron，启动时在回环地址上起一个 http 服务，把页面从里面喂给窗口。

## 目录

```
appbundle.js                     生成独立应用包：从站点产物里抽出「画质提升」页
android-app/
  app/src/main/assets/           生成好的包（index.html + tools.js + wasm + 模型）
  app/src/main/java/.../MainActivity.java    WebView 宿主与 JS 桥
  app/src/main/res/              图标、字符串、FileProvider 路径
  sync-assets.js                 把应用包拷进 assets
  build.gradle  settings.gradle
desktop/
  main.js                        Electron 主进程
  build.js                       同步应用包 + 打免安装目录
```

## 构建

要 Node 18+、JDK 17、Android SDK（platform 34、build-tools 34）、Gradle 8.7。仓库里没放 Gradle wrapper，用本机的 `gradle`。

### 1. 生成应用包

样式和结构不在这个仓库里另写一份。`appbundle.js` 从站点仓库的构建产物里拿：工具页的样式是 `site.css` 末尾那段，结构取 `layouts/_shortcodes/tools.html` 里的 `.tool-root`，再配上 `tools.js`、`upscalejs.es.js`、onnxruntime 的 wasm 和两个 ONNX 模型。

所以它要求旁边有个站点目录：

```
<workspace>/
  repo/            站点（Hugo）源码 + public/ 构建产物
  appbundle.js
```

```bash
cd repo && hugo            # 先出 repo/public
cd .. && node appbundle.js # 出 _appbundle/，约 19 MB
```

### 2. 同步到两端

```bash
node android-app/sync-assets.js          # -> android-app/app/src/main/assets/
cd desktop && node build.js --sync       # -> desktop/web/，需要的话顺带打包
```

### 3. 打包 Android

```bash
cd android-app
gradle assembleRelease
# 产物在 app/build/outputs/apk/release/app-release.apk
```

Release 要签名，密钥没进仓库。自己放一份 `android-app/keystore.properties`：

```properties
storeFile=keystore.jks
storePassword=...
keyAlias=...
keyPassword=...
```

`build.gradle` 看到这个文件才启用签名，没有就只出未签名的包。keystore 换一次，旧版本就再也覆盖装不上了，记得备份。

## 版本与更新

`versionCode` 每版必须加一。应用内更新就比这个数字，版本号不动、内容改了，它认不出来是新版。

打开应用会静默拉一次清单（JSON，字段是 `versionCode`、`versionName`、`size`、`sha256`、`url`、`notes`），有更高版本才弹窗。选「立刻安装」后下载、校验、交给系统安装器。

下载的包放 `cache/update/`，文件名带版本号。下之前先清空这个目录。交出去之前用 `getPackageArchiveInfo()` 读包里的 `versionCode`，对不上就删掉，宁可报错也不装错版本。

确认已经是最新的版本之后，页面调原生 `cleanUpdate()` 清掉下载目录，不把十几 MB 的旧包留在手机里。

## 说明

解码、缩放、推理、编码都在页面里跑，原生只管文件和系统集成。

第一次用要准备 WASM 运行环境和大约 7 MB 的模型，之后离线可用。

模型来自上游开源超分项目，各按各的许可；页面代码和原生壳是这个仓库里的。
