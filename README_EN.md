# Image Upscaler [简体中文](README.md) | English

Pick an image and double its resolution. Inference runs entirely on the phone: nothing is uploaded, and it works in airplane mode.

The models are Real-CUGAN and Real-ESRGAN. The former is friendlier to illustration and anime line art; the latter leans toward photos and animation. Android prefers ncnn + Vulkan for GPU inference, and falls back to onnxruntime-web if the GPU is switched off or unavailable.

- Download: <https://github.com/JM508/Improvedimagequality/releases>
- Web app: <https://wow-d9s.pages.dev/tools/upscale/>
- Tools index: <https://wow-d9s.pages.dev/tools/>

Requires Android 8.0 (API 26) or later, arm64-v8a.

## Features

- 2× upscaling. Both models double the size only; no second pass is stacked.
- Native GPU inference. On an 800×800 image, CUGAN 2× takes about 5 s and ESRGAN 2× about 6 s; the same image through WASM takes one to two minutes.
- Circular progress ring. Native code only emits a few sparse percentages, so the front end eases between the real values as anchors: the number climbs step by step instead of sitting at 2% and then jumping to full.
- Cancel mid-inference and return straight to the image picker.
- Performance and memory protection: GPU toggle, automatic tiling and tile size, maximum concurrency, and a large-image memory threshold. Lower the threshold if the device runs out of memory easily.
- Results go to the gallery, or to a directory you choose.
- History: processed images stay in the app, with full-screen view, saving, and multi-select deletion.
- Colors follow the system palette. Light, dark, and system-following are all supported.
- In-app update check. After downloading, the app verifies sha256 and the package's versionCode before installing. Startup auto-check is on by default and can be turned off under Settings — Version.
- Feedback and diagnostic logs. Feedback carries the device model, ColorOS version, WebView version, and the latest exceptions, then opens a new GitHub Issue. Logs stay on the device, with tokens and secrets replaced before anything is written.
- UI in Simplified Chinese, Traditional Chinese, English, Japanese, Spanish, and Hindi, following the system language.

## Native inference channel

The five files under `jniLibs/arm64-v8a/` are actually ELF shared libraries (`libncnn`, `libncnn_anime`, `librealcugan_ncnn`, `librealsr_ncnn`, `libomp`). Their `.so` extension is only there to get past the packager's library filtering.

`useLegacyPackaging true` in `build.gradle` unpacks them as files into `nativeLibraryDir`. `ProcessBuilder` then runs them directly with `-g 0` for Vulkan and a default tile of 64.

The page only looks for `window.WowNative.ncnnStartEx`. If it is absent, or GPU acceleration is disabled in settings, it uses onnxruntime-web instead. Both paths produce the same result.

## Versions and updates

`versionCode` must increase with every release. In-app updates compare this number: if the content changes but the number does not, it will not be recognized as a new version.

On startup the app silently fetches the manifest (JSON with `versionCode`, `versionName`, `size`, `sha256`, `url`, `notes`, and `changelog`) and only shows a dialog when a higher version exists. Tapping Install downloads the package, verifies it, and hands it to the system installer. "Check for updates on startup" under Settings — Version is on by default; when it is off, only a manual "Check for updates" goes online.

`changelog` is the release notes: the body of the GitHub Release in Markdown. The dialog renders `###` headings and `-` list items, skips code blocks, and scrolls long text inside the card. Write the release body first and paste it verbatim into `changelog`, so the release page and the dialog never disagree. Older manifests without the field fall back to `notes`.

Packages are stored in `cache/update/` with the version in the filename. Before downloading, the app checks that directory for a package of the same version with a matching sha; if one is there, it installs directly instead of downloading tens of megabytes again (canceling the installer once is common). Before handing a package to the installer, `getPackageArchiveInfo()` reads its `versionCode`; on a mismatch the package is deleted rather than installing the wrong version.

On the first launch after an update, installers older than or equal to the current version are removed automatically. "Remove old installers" under Settings — Version is a toggle: turning it off keeps old packages, and turning it back on triggers one immediate cleanup. Only packages whose version code is not higher than the installed one are removed, so a new package waiting to be installed is left alone.

Release order: bump the version in `build.gradle` → rebuild → update `dl/upscale.json` on the site (`versionCode`, `versionName`, `size`, `sha256`) → publish the GitHub Release with an English-named asset.

## Notes

Decoding, scaling, inference, and encoding all run inside the page. Native code handles files and system integration only: saving images, progress notifications, keeping the screen awake, in-app updates, diagnostic logs, and feedback.

Notifications use two channels. A silent one carries the progress bar so it does not sound every second; a separate high-priority one carries the "Upscale complete" message with sound and vibration, showing as a banner that opens the app when tapped. The progress notification is dismissed on completion.

Diagnostic logs live in the app's private directory, 128 KB per file with two rotating files. Before anything is written, Bearer tokens, `sk-`, `AIza`, and keys or tokens in URLs are replaced with `***`. Nothing is uploaded. The feedback entry puts an environment summary and the last 12 exceptions into the Issue body.

On first use the WASM runtime and about 7 MB of models are prepared; after that, everything works offline. On the native path the models are bundled in the APK, so nothing extra is downloaded.

The models come from upstream open-source super-resolution projects under their respective licenses. The page code and the native shell are in this repository.
