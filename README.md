# Wow 画质提升

选一张图，把分辨率放大 2 倍。推理全在本机完成，图片不出设备，断网也能用。

模型用 Real-CUGAN 和 Real-ESRGAN。安卓版优先走原生 ncnn + Vulkan 在 GPU 上跑，关掉 GPU 加速或环境不支持时退回 onnxruntime-web。

- 下载：<https://github.com/JM508/Wow-Improved-image-quality/releases>
- 网页版（不装也能用）：<https://wow-d9s.pages.dev/tools/upscale/>
- 工具列表：<https://wow-d9s.pages.dev/tools/>

要求 Android 8.0（API 26）及以上，arm64-v8a。

## 功能

- 2× 放大。Real-CUGAN 偏二次元插画，Real-ESRGAN 偏实拍与动画。
- 原生 GPU 推理。800×800 的图，CUGAN 2× 约 5 秒，ESRGAN 2× 约 6 秒；同一张图走 WASM 要一到两分钟。
- 圆形进度环 + 平滑进度。原生只吐稀疏的百分比，前端拿真实值当锚点做缓动爬升，不会 1%、2% 之后直接跳满。
- 推理期间可取消，取消后立刻回到选图状态。
- 性能与内存保护：GPU 加速开关（关掉回退 WASM）、自动分块与 tile 大小、最大并发数、超大图内存保护阈值。大图容易 OOM 的机器可以自己调低。
- 结果存相册，也可以另存到自选目录。
- 历史记录：算过的图留在应用内，可查看、保存、多选删除。
- 配色跟随系统主题色，支持浅色 / 深色 / 跟随系统。
- 应用内检查更新：下载后校验 sha256 与包内 versionCode，对不上就不装。启动时自动检查默认开启，可在设置—版本里关闭。
- 问题反馈与诊断日志：一键带上机型、ColorOS 版本、WebView 版本和最近异常摘要去 GitHub 提 Issue；日志只存本机，写盘前自动脱敏。
- 界面简中 / 繁中 / 英 / 日四语，跟随系统。

## 结构

```
_appsrc/                          应用自包含源码，构建只读这里
  page-tool.json                  工具页 DOM
  page-tool.css                   工具页样式
  tools.js                        交互逻辑
  tools/upscale/                  库、onnxruntime wasm、两个 ONNX 模型
  support/                        收款码等杂项资源
appbundle.js                      生成 _appbundle/：单页 HTML + 上面这些资源
_appbundle/                       生成物，约 20 MB
android-app/
  app/src/main/assets/            生成物拷进来的位置
  app/src/main/jniLibs/arm64-v8a/ 5 个 ncnn 预编译库
  app/src/main/java/.../MainActivity.java   WebView 宿主与 JS 桥
  app/src/main/java/.../Diag.java           滚动诊断日志、脱敏、环境摘要
  app/src/main/res/               图标、字符串、FileProvider 路径
  sync-assets.js                  把 _appbundle 拷进 assets
  build.gradle  settings.gradle
desktop/                          Electron 壳，回环地址起 http 服务喂页面
i18n-data.js  i18n-runtime.js     四语词条与运行时
localize-tools.js                 打包时把中文串替换成目标语言的规则
```

## 构建

要 Node 18+、JDK 17、Android SDK（platform 34、build-tools 34）、Gradle 8.7。仓库里没放 Gradle wrapper，用本机的 `gradle`。

### 1. 生成应用包

```bash
node appbundle.js     # 出 _appbundle/，约 20 MB
```

只读 `_appsrc/`，不碰站点仓库，单独 clone 这个仓库就能构建。样式和结构是站点工具页固化下来的副本：站点那边改了工具页样式或 DOM，需要重新固化一次 `_appsrc/`，再跑这个脚本。

### 2. 拷进安卓工程

```bash
node android-app/sync-assets.js     # 等价于 cp -r _appbundle/. android-app/app/src/main/assets/
```

`assets/` 里只放生成物，别手改，下次打包会被覆盖。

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

### 桌面版

```bash
cd desktop && node build.js --sync    # 先同步应用包，再用 electron-packager 打免安装目录
```

## 原生推理通道

`jniLibs/arm64-v8a/` 下 5 个文件实际是 ELF 共享库（`libncnn`、`libncnn_anime`、`librealcugan_ncnn`、`librealsr_ncnn`、`libomp`），文件名带 `.so` 是为了绕过打包器的库过滤。

`build.gradle` 里 `useLegacyPackaging true` 让它们以文件形式解到 `nativeLibraryDir`，再由 `ProcessBuilder` 直接执行，参数 `-g 0` 走 Vulkan，tile 默认 64。两个模型都只放大 2 倍，不再叠两遍做 4×。

页面侧只认 `window.WowNative.ncnnStartEx`，检测不到、或者设置里关掉 GPU 加速，就自动走 onnxruntime-web，两条路结果一致。

## 版本与更新

`versionCode` 每版必须加一。应用内更新比的就是这个数字，版本号不动、内容改了它认不出来是新版。

打开应用会静默拉一次清单（JSON，字段 `versionCode`、`versionName`、`size`、`sha256`、`url`、`notes`），有更高版本才弹窗。选「立刻安装」后下载、校验、交给系统安装器。设置—版本里的「启动时自动检查更新」默认开启，关掉后只有手动点「检查更新」才会联网。

下载的包放 `cache/update/`，文件名带版本号，下之前先清空这个目录。交出去之前用 `getPackageArchiveInfo()` 读包里的 `versionCode`，对不上就删掉，宁可报错也不装错版本。

确认已经是最新版之后，页面调原生 `cleanUpdate()` 清掉下载目录，不把十几 MB 的旧包留在手机里。

发版顺序：改 `build.gradle` 的版本号 → 重新打包 → 更新站点上的 `dl/upscale.json`（`versionCode`、`versionName`、`size`、`sha256`）→ 传 GitHub Releases，附件用英文名。

## 说明

解码、缩放、推理、编码都在页面里跑，原生只管文件和系统集成：存图、通知栏进度、保持屏幕常亮、应用内更新、诊断日志（查看 / 复制 / 分享 / 导出）与问题反馈。

诊断日志放在应用私有目录，单份 128 KB、最多两份滚动覆盖；写盘前会把 Bearer、sk-、AIza、URL 里的 key/token 等替换成 `***`，不联网上传。反馈入口会把环境摘要和最近 12 条异常拼进 GitHub Issue 正文。

第一次用要准备 WASM 运行环境和约 7 MB 的模型，之后离线可用。走原生通道时模型已经打进包里，不需要另外下载。

模型来自上游开源超分项目，各按各的许可；页面代码和原生壳是这个仓库里的。
