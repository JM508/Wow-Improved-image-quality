# Wow 画质提升

挑一张图，放大两倍。整个推理过程在手机本地跑完，图不上传，飞行模式也能用。

模型是 Real-CUGAN 和 Real-ESRGAN：前者对插画、二次元的线条更友好，后者偏实拍和动画。安卓版优先用 ncnn + Vulkan 走 GPU，GPU 关掉或者机器不支持，就退回 onnxruntime-web。

- 下载：<https://github.com/JM508/Wow-Improved-image-quality/releases>
- 网页版（不用装）：<https://wow-d9s.pages.dev/tools/upscale/>
- 工具列表：<https://wow-d9s.pages.dev/tools/>

系统要 Android 8.0（API 26）以上，arm64-v8a。

## 功能

- 2× 放大，两个模型都只放大两倍，不叠第二遍。
- 原生 GPU 推理。800×800 的图，CUGAN 2× 约 5 秒，ESRGAN 2× 约 6 秒；同样一张图交给 WASM 要一到两分钟。
- 圆形进度环。原生只吐几个稀疏的百分比，前端拿真实值当锚点做缓动，数字一格一格往上走，不会卡在 2% 然后突然满。
- 推理中途可以取消，取消后立刻回到选图状态。
- 性能与内存保护：GPU 加速开关、自动分块与 tile 大小、最大并发数、超大图内存阈值。机器容易 OOM 就把阈值调低。
- 结果存相册，也能另存到自己挑的目录。
- 历史记录：算过的图留在应用里，可以看大图、保存、多选删除。
- 配色跟着系统主题色走，浅色、深色、跟随系统都支持。
- 应用内检查更新：下完先核 sha256 和包里的 versionCode，对不上不装。启动时自动检查默认开着，在设置—版本里能关。
- 问题反馈与诊断日志。反馈会带上机型、ColorOS 版本、WebView 版本和最近几条异常，直接跳到 GitHub 新建 Issue；日志只写本机，落盘前先把令牌和密钥替换掉。
- 界面简中 / 繁中 / 英 / 日，跟随系统语言。

## 构建

需要 Node 18+、JDK 17、Android SDK（platform 34、build-tools 34）、Gradle 8.7。仓库里没放 wrapper，用本机的 `gradle`。

### 1. 生成应用包

```bash
node appbundle.js     # 出 _appbundle/，约 20 MB
```

脚本只读 `_appsrc/`，不碰站点仓库，单独 clone 这个仓库就能构建。`_appsrc/` 里的样式和 DOM 是站点工具页固化下来的副本，站点那边改了工具页，得重新固化一次再跑这个脚本。

### 2. 拷进安卓工程

```bash
node android-app/sync-assets.js     # 等价于 cp -r _appbundle/. android-app/app/src/main/assets/
```

`assets/` 只放生成物，手改会被下次打包覆盖。

### 3. 打包 Android

```bash
cd android-app
gradle assembleRelease
# 产物在 app/build/outputs/apk/release/app-release.apk
```

Release 必须签名，密钥没进仓库。自己在 `android-app/keystore.properties` 放一份：

```properties
storeFile=keystore.jks
storePassword=...
keyAlias=...
keyPassword=...
```

`build.gradle` 看到这个文件才启用签名；没有的话请求 release 任务会直接报错，不会再悄悄给你一个装不上的未签名包。keystore 换一次，旧版本就再也覆盖不上了，记得备份。

### 桌面版

```bash
cd desktop && node build.js --sync    # 先同步应用包，再用 electron-packager 打免安装目录
```

## 原生推理通道

`jniLibs/arm64-v8a/` 下那 5 个文件其实是 ELF 共享库（`libncnn`、`libncnn_anime`、`librealcugan_ncnn`、`librealsr_ncnn`、`libomp`），扩展名写成 `.so` 是为了绕过打包器的库过滤。

`build.gradle` 里的 `useLegacyPackaging true` 让它们以文件形式解到 `nativeLibraryDir`，再由 `ProcessBuilder` 直接执行，参数 `-g 0` 走 Vulkan，tile 默认 64。

页面只认 `window.WowNative.ncnnStartEx`。检测不到，或者设置里把 GPU 加速关了，就走 onnxruntime-web，两条路出来的结果一致。

## 版本与更新

`versionCode` 每版必须加一。应用内更新比的就是这个数字，内容改了而数字没动，它认不出是新版。

打开应用会静默拉一次清单（JSON，字段 `versionCode`、`versionName`、`size`、`sha256`、`url`、`notes`、`changelog`），有更高版本才弹窗。点「立刻安装」后下载、校验、交给系统安装器。设置—版本里的「启动时自动检查更新」默认开，关掉之后只有手动点「检查更新」才联网。

`changelog` 是更新日志，内容就是 GitHub Release 的正文（Markdown）。弹窗里按 `###` 小标题、`-` 列表分条渲染，代码块整段跳过，太长的在卡片里滚动。发版时先写正文，再原样贴进 `changelog`，两边就不会出现「发布页写的和弹窗里写的不是一回事」；旧版本清单没有这个字段时退回显示 `notes`。

包放在 `cache/update/`，文件名带版本号。下载前先看这个目录里有没有同一个版本、sha 又对得上的包——有就直接装，不再重下十几 MB（安装器被取消过一次的情况很常见）。交给安装器之前用 `getPackageArchiveInfo()` 读包里的 `versionCode`，对不上就删掉，宁可报错也不装错版本。

装完新版第一次启动时，比当前版本旧（或同版本）的安装包会被自动清掉。设置—版本里的「清除旧版安装包」是个开关，关掉就保留旧包，重新打开会立刻清一次；只删版本号不高于当前已装版本的包，正等着装的新包不会动。

发版顺序：改 `build.gradle` 的版本号 → 重新打包 → 更新站点上的 `dl/upscale.json`（`versionCode`、`versionName`、`size`、`sha256`）→ 传 GitHub Releases，附件用英文名。

## 说明

解码、缩放、推理、编码都在页面里跑。原生只管文件和系统集成：存图、通知栏进度、保持屏幕常亮、应用内更新、诊断日志和问题反馈。

通知分两条渠道：跑的时候是进度条，走静音渠道，免得每秒响一次；出图之后另弹一条「画质提升完成」，走独立的高优先级渠道，带提示音和震动，横幅会直接弹出来，点开回到应用。进度那条在完成时收掉。

诊断日志放在应用私有目录，单份 128 KB，两份滚动覆盖。写盘前会把 Bearer、`sk-`、`AIza`、URL 里的 key 和 token 换成 `***`，不联网上传。反馈入口把环境摘要和最近 12 条异常拼进 Issue 正文。

第一次用得先准备 WASM 运行环境和约 7 MB 的模型，之后离线可用。走原生通道时模型已经打进包里，不用另外下。

模型来自上游的开源超分项目，各按各的许可；页面代码和原生壳在这个仓库里。
