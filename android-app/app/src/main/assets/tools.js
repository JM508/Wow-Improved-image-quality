/* ══════════════════════════════════════════════════════════════
   工具页 · 画质提升（2026-11-07 上线，2026-11-08 改版，2026-11-21 改名）
   ──────────────────────────────────────────────────────────────
   库：upscalejs v2.1.0（ONNX Runtime Web 1.24 内核，MIT）
       → /tools/upscale/upscalejs.es.js（ESM，仅在点开始时动态 import）
   模型：/tools/upscale/models/RealCUGAN/realcugan_2x_nodenoise.onnx（2×，动漫，Real-CUGAN Pro no-denoise）
        /tools/upscale/models/RealESRGAN/animevideov3_x2_256.onnx（2×，通用，Real-ESRGAN animevideov3）
   取值依据：与 Pixiv-Shaft 的 upscale 模块一致（Real-CUGAN -n 0 / Real-ESRGAN v3-anime x2）
   运行环境：/tools/upscale/js/ort-wasm-simd-threaded.wasm

   硬约束（按站点预算与稳定性定的，不要随手改）：
     · 单线程：numThreads = 1，workerCount = 1。多线程要 COOP+COEP，
       本站没开（开了会孤立整个站点，影响其它页面）。
     · 一次只算一张：state.busy 互斥，按钮直接禁用，避免并发把内存打爆。
     · 算完调用 release() + terminate()，并 close() 掉所有 ImageBitmap，
       下次再建新实例。wasm 线性内存只增不缩，这块内存不会立刻还给系统，
       会留在页面里给下一张复用，进程退出时才收回。
       模型文件走浏览器 HTTP 缓存，重建不重新下载。
     · 入口不设长边上限（分块推理，峰值内存只跟单块尺寸有关），
       代价是超大图输出尺寸大、耗时线性上涨，仍可能吃满设备内存。

   CSP：script-src 需 'wasm-unsafe-eval'，worker-src 需 blob:
       （库用 Blob URL 起 worker）。见 static/_headers。
   动态文案（进度 / 尺寸 / 报错）走中文，与各游戏内的动态提示同一口径。
   ══════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  var LIB_PATH = "/tools/upscale/upscalejs.es.js";
  /* 必须是「绝对 URL」而不是 /tools/... 这种站内路径：
     库在 Blob worker 里用 import() 加载 ort-wasm-simd-threaded.mjs，
     blob: 上下文里解析不了以 / 开头的模块说明符。 */
  var BASE = new URL("/tools/upscale/", window.location.href).href;
  /* 入口不设长边上限：模型是分块推理的，峰值内存只跟单块尺寸有关，跟整图多大无关，
     所以原图多大就按多大算。代价是块数变多、耗时线性上涨，故只按块数如实报耗时。 */
  var FACTOR = { RealESRGAN: 2, RealCUGAN: 2 };       // 两个 ONNX 都是原生 x2（animevideov3 256→512），不再叠两遍做 4×
  var TILE = { RealESRGAN: 256, RealCUGAN: 384 };     // 模型分块边长，用于估时（CUGAN 整图一块，避免接缝）
  var MAX_FILE_MB = 20;
  var SPEED_KEY = "wow-tool-speed-v1";         // { "6B": 每块毫秒, "RealCUGAN": 每块毫秒 }
  var PRE_PCT = 22;                            // 进度条前 22% 给「下载运行环境与模型」，剩下给计算

  var root = document.getElementById("tool-upscale");
  if (!root) return;

  var drop = document.getElementById("tol-drop");
  var fileInput = document.getElementById("tol-file");
  var fileInfo = document.getElementById("tol-fileinfo");
  var runBtn = document.getElementById("tol-run");
  var progWrap = document.getElementById("tol-prog");
  var bar = document.getElementById("tol-bar");
  var ringFill = document.getElementById("tol-ring-fill");
  var ringNum = document.getElementById("tol-ring-num");
  var cancelBtn = document.getElementById("tol-cancel");
  var progSay = document.getElementById("tol-prog-say");
  var statusEl = document.getElementById("tol-status");
  var tipEl = document.getElementById("tol-tip");
  var outCard = document.getElementById("tol-outcard");
  var canvas = document.getElementById("tol-canvas");
  var dimsEl = document.getElementById("tol-dims");
  var dlLink = document.getElementById("tol-dl");
  var previewEl = document.getElementById("tol-preview");

  /* 版本号：跟着 tools.js 的 ?v= 走，库改动后不会吃一年强缓存 */
  var ver = "";
  try {
    var self0 = document.currentScript;
    var src = self0 ? self0.src : "";
    var m = /[?&]v=([^&]+)/.exec(src);
    if (m) ver = m[1];
  } catch (e) { /* 拿不到就退回无版本 URL */ }

  var state = {
    bitmap: null,      // 当前选中的原图（ImageBitmap）
    name: "image",
    model: "RealCUGAN",
    busy: false,
    upscaler: null,
    upModel: "",
    outUrl: "",
    inW: 0,
    inH: 0,
    lastMs: 0,         // 最近一次真实耗时（毫秒），导出日志里带上
    lastTiles: 0,
    lastSize: "",
    lastModel: "",
    cancelled: false,  // 本轮是否被用户取消（原生与 wasm 共用）
    pickSeq: 0         // 选图序号：连续选图时，先解码完的旧图不能覆盖后选的
  };

  function say(text) { if (statusEl) statusEl.textContent = text; }
  function tip(text) {
    if (!tipEl) return;
    tipEl.textContent = text || "";
    tipEl.hidden = !text;
  }
  /* 圆形进度环 + 平滑逼近。
     原生 ncnn 推理只要几秒，stdout 常常只吐 1%、2% 就结束，照实画就是
     「1% → 2% → 满」。这里让显示值朝目标缓动，原生模式下再按经过时间
     慢慢爬到 90%，done 才补满；wasm 有真实分块进度，不做时间爬升。
     爬升的时间基准必须跟 rAF 时间戳同源。以前拿 Date.now() 存起点，
     又拿 rAF 的 performance 时间戳去减，差值是极大负数，exp 溢出，
     爬升等于没生效——表现就是只有 1%、2%，然后一下跳到 100%。 */
  var RING_C = 2 * Math.PI * 52;   // 与 CSS stroke-dasharray 一致
  var prog = { shown: 0, target: 0, raf: 0, auto: false, t0: 0, last: 0 };
  function paintProg(p) {
    p = Math.max(0, Math.min(100, p));
    if (ringFill) {
      ringFill.style.strokeDashoffset = String(RING_C * (1 - p / 100));
    }
    if (ringNum) ringNum.textContent = Math.round(p) + "%";
    if (bar) bar.style.width = p + "%";   // 兼容旧横条（若有别处还留着）
    var sp = document.getElementById("tol-status");
    /* 数字不写进 status：状态行由调用方用 i18n 文案控制，避免覆盖 */
  }
  function progLoop(now) {
    var d = prog;
    var dt = d.last ? Math.min(200, now - d.last) : 16;
    d.last = now;
    /* 起点在循环里取，跟 now 用的是同一个时钟 */
    if (!d.t0) d.t0 = now;
    var goal = d.target;
    if (d.auto && goal < 90) {
      /* 原生模式：按时间从 0 平滑爬向 90%，遇到真实锚点取较大者 */
      var elapsed = Math.max(0, (now - d.t0) / 1000);
      var byTime = 90 * (1 - Math.exp(-elapsed / 6));   // 约 6 秒时间常数
      goal = Math.max(goal, byTime);
    }
    if (d.shown < goal) {
      /* 每帧最多走 0.8%，从 90 补到 100 大约 0.2 秒，不再是一帧闪到满 */
      var step = Math.min(0.8, Math.max(0.35, (goal - d.shown) * 0.10));
      d.shown = Math.min(goal, d.shown + step);
    } else if (d.shown > goal) {
      d.shown = Math.max(goal, d.shown - (d.shown - goal) * 0.3);
    }
    paintProg(d.shown);
    notifyShown(d.shown);
    if (d.shown < 99.5 || Math.abs(d.shown - d.target) > 0.5) {
      d.raf = requestAnimationFrame(progLoop);
    } else {
      d.raf = 0;
    }
  }
  function progress(pct, show) {
    if (!progWrap) return;
    progWrap.hidden = !show;
    if (!show) {
      if (prog.raf) cancelAnimationFrame(prog.raf);
      prog.raf = 0; prog.shown = 0; prog.target = 0; prog.t0 = 0; prog.last = 0;
      lastShownPct = -2;
      paintProg(0);
      return;
    }
    pct = Math.max(0, Math.min(100, pct || 0));
    if (pct > prog.target) prog.target = pct;
    if (!prog.raf) {
      prog.t0 = 0; prog.last = 0;
      prog.raf = requestAnimationFrame(progLoop);
    }
  }
  function progressMode(autoClimb) {
    prog.auto = !!autoClimb;
  }
  function setCancelVisible(on) {
    if (cancelBtn) cancelBtn.hidden = !on;
  }
  function modelLabel() {
    return pickModel() === "RealESRGAN" ? "Real-ESRGAN" : "Real-CUGAN";
  }
  /* 增强中的界面态（对齐参考稿）：
     进度浮层压在选图那块区域正中，环下方一行「Real-CUGAN 增强中，请稍候」；
     占位图标、占位文案与「选择图片」按钮一并收起，期间不再响应换图。 */
  function setRunning(on) {
    if (drop) drop.classList.toggle("is-busy", !!on);
    if (runBtn) {
      runBtn.classList.toggle("is-busy", !!on);
      runBtn.disabled = !!on || !state.bitmap;
    }
    if (!on) return;
    /* 跑起来后「点开始提升画质」这类引导话就撤掉，说明交给环下那行 */
    say("");
    var name = modelLabel();
    if (progSay) {
      progSay.textContent = window.__wowI18n
        ? window.__wowI18n.t("t_enhancing", { m: name })
        : name + " 增强中，请稍候";
    }
  }
  /* 取消本轮推理。原生走 ncnnCancel（杀子进程，原生会回 error:"cancelled"），
     wasm 路径无法真正中断计算线程，靠 state.cancelled 让进度回调抛错退出。 */
  function cancelRun() {
    if (!state.busy || state.cancelled) return;
    state.cancelled = true;
    setCancelVisible(false);
    if (window.WowNative && typeof window.WowNative.ncnnCancel === "function") {
      try { window.WowNative.ncnnCancel(); } catch (e) {}
    }
    say(window.__wowI18n ? window.__wowI18n.t("cancelled") : "已取消");
    notify(-1);
  }
  if (cancelBtn) cancelBtn.addEventListener("click", cancelRun);
  /* 计算期间别让屏幕熄灭：一旦熄屏，系统会把后台的页面冻住，
     进度条就像卡死一样，实测同一个模型能多等好几倍时间。 */
  function busy(on) {
    if (window.WowNative && typeof window.WowNative.setBusy === "function") {
      try { window.WowNative.setBusy(!!on); } catch (e) {}
    }
  }
  function stopTimer() {
    if (state.timer) { clearInterval(state.timer); state.timer = 0; }
    state.progress = 0;
  }
  /* 离开页面时把计时器和常亮一起收掉，免得后台还挂着 */
  window.addEventListener("pagehide", function () { stopTimer(); busy(false); });

  /* 通知栏进度（安卓版，设置里可关）：节流到最多 1 秒一次，
     百分比为 -1 时表示「收掉通知」。没有原生接口的环境直接忽略。 */
  var lastNotify = 0;
  var lastShownPct = -2;
  function notify(pct) {
    if (window.WowNative && typeof window.WowNative.notifyProgress === "function") {
      var t = Date.now();
      if (pct >= 0 && pct < 100 && t - lastNotify < 1000) return;
      lastNotify = t;
      try { window.WowNative.notifyProgress(pct, window.__wowI18n.t("t_notif_title")); } catch (e) {}
      return;
    }
    if (window.__wowNotify && typeof window.__wowNotify === "function") {
      try { window.__wowNotify(pct); } catch (e) {}
    }
  }
  /* 通知栏推的是环上正在显示的数字，不是原生回报的原始进度。
     原来直接推原生值：ncnn 只吐 1%、2%，wasm 那条还少算了前面 22% 的
     预处理权重，于是通知栏 2%、环上已经爬到 30%，两边对不上。 */
  function notifyShown(p) {
    var v = Math.max(0, Math.min(100, Math.round(p)));
    if (v === lastShownPct) return;
    lastShownPct = v;
    notify(v);
  }
  function humanSize(bytes) {
    if (bytes >= 1048576) return (Math.round(bytes / 104857.6) / 10) + " MB";
    return Math.round(bytes / 1024) + " KB";
  }
  /* 出图收尾：页面上写「完成」，应用里再弹一条系统通知。
     进度那条走到 100% 只是把进度条填满，人切到别的应用就看不见了，
     所以完成要单独提示一次。站点版没有这个桥，直接跳过。 */
  function finishDone() {
    say(window.__wowI18n.t("t_done"));
    if (window.WowNative && typeof window.WowNative.notifyDone === "function") {
      try { window.WowNative.notifyDone(); } catch (e) {}
    }
  }

  /* ── 运行环境预热（2026-11-21）────────────────────────────
     两个老问题：模型下载慢、进度条一格一格地跳（25% 一跳）。
     模型走 CDN 且带一年强缓存，首访那十几 MB 省不掉；能做的是
       ① 选好图就在后台开始下，把「看说明的时间」用来下载；
       ② 自己用流式 fetch 读字节，进度按真实字节连续走，
          不再等库在 worker 里下完才从 0 直接跳到下一档。
     库随后仍会 fetch 同一批 URL，命中 HTTP 缓存不再走网络。 */
  var WARM = {
    RealESRGAN: [
      "upscalejs.es.js",
      "js/ort-wasm-simd-threaded.mjs",
      "js/ort-wasm-simd-threaded.wasm",
      "models/RealESRGAN/animevideov3_x2_256.onnx"
    ],
    RealCUGAN: [
      "upscalejs.es.js",
      "js/ort-wasm-simd-threaded.mjs",
      "js/ort-wasm-simd-threaded.wasm",
      "models/RealCUGAN/realcugan_2x_nodenoise.onnx"
    ]
  };
  var warmed = {};                    // model -> Promise（同一模型只下一次）

  /* 读一个文件并按字节回调；拿不到 content-length 就按「读完算 1」处理 */
  function bytesDone(url, onBytes) {
    return fetch(url, { cache: "force-cache" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      var total = Number(r.headers.get("content-length") || 0);
      if (!r.body || typeof r.body.getReader !== "function") {
        return r.arrayBuffer().then(function () { onBytes(1, 1); });
      }
      var reader = r.body.getReader();
      var got = 0;
      function pump() {
        return reader.read().then(function (x) {
          if (x.done) return;
          got += x.value.length;
          onBytes(got, total || 1);
          return pump();
        });
      }
      return pump();
    });
  }

  function warmModel(model, onPct) {
    if (warmed[model]) return warmed[model];
    var files = WARM[model] || [];
    var Q = ver ? "?v=" + ver : "";
    var parts = [];
    for (var i = 0; i < files.length; i++) parts.push(0);
    /* 并行下：每个文件一条连接，总时长按最慢的那个算，比串行快一倍多 */
    var report = function () {
      if (!onPct) return;
      var s = 0;
      for (var k = 0; k < parts.length; k++) s += parts[k];
      onPct(files.length ? Math.min(1, s / files.length) : 1);
    };
    var jobs = files.map(function (rel, idx) {
      return bytesDone(BASE + rel + Q, function (got, total) {
        parts[idx] = Math.min(1, got / (total || 1));
        report();
      }).then(function () { parts[idx] = 1; report(); },
              function () { parts[idx] = 1; report(); });  // 单个失败不阻断，事后库自己还会再试
    });
    warmed[model] = Promise.all(jobs);
    return warmed[model];
  }

  /* ── 选图预览（2026-11-21）────────────────────────────────
     以前选完图只多出一行「1920 × 1080 · 2 MB」，占位区还是那三个字，
     看不出到底选中了哪张。现在占位区直接换成缩略图，点一下就能重选。 */
  function clearPreview() {
    if (!previewEl) return;
    var old = previewEl.getAttribute("data-url") || "";
    if (old) { try { URL.revokeObjectURL(old); } catch (e) {} previewEl.removeAttribute("data-url"); }
    previewEl.removeAttribute("src");
    previewEl.hidden = true;
    if (drop) drop.classList.remove("has-img");
  }

  /* 尺寸标签写成「原图 → 目标」：选完图就能看到会放大到多大，
     换了模型倍数会变，所以放在函数里随时重算。 */
  function updateDims() {
    if (!fileInfo || !state.inW || !state.inH) return;
    var f = FACTOR[pickModel()] || 2;
    fileInfo.textContent = state.inW + " × " + state.inH + " → "
      + (state.inW * f) + " × " + (state.inH * f);
  }

  function showPreview(file) {
    if (!previewEl) return;
    clearPreview();
    var url = URL.createObjectURL(file);
    previewEl.setAttribute("data-url", url);
    previewEl.src = url;
    previewEl.hidden = false;
    if (drop) drop.classList.add("has-img");
  }

  /* ── 耗时估算：按上次实测的「每块耗时」换算 ──
     模型是分块算的（6B 每块 256px，Swin2SR 每块 64px），
     所以耗时随「块数」增长而不是随像素线性增长，估时按块数算才准。 */
  function loadSpeed() {
    try { return JSON.parse(localStorage.getItem(SPEED_KEY) || "{}") || {}; } catch (e) { return {}; }
  }
  function saveSpeed(model, ms, tiles) {
    if (!tiles || !isFinite(ms) || ms <= 0) return;
    var o = loadSpeed();
    var per = ms / tiles;
    o[model] = o[model] ? Math.round(o[model] * 0.6 + per * 0.4) : Math.round(per);
    try { localStorage.setItem(SPEED_KEY, JSON.stringify(o)); } catch (e) {}
  }
  function tilesFor(model, w, h) {
    var t = TILE[model] || 256;
    return Math.ceil(w / t) * Math.ceil(h / t);
  }
  function estimateText(model, w, h) {
    var per = loadSpeed()[model];
    if (!per) return w * h > 4000000 ? window.__wowI18n.t("t_est_big") : "";
    var s = Math.round(tilesFor(model, w, h) * per / 1000);
    if (s < 4) return window.__wowI18n.t("t_est_secs");
    if (s >= 60) return window.__wowI18n.t("t_est_min", { n: Math.round(s / 6) / 10 });
    return window.__wowI18n.t("t_est_s", { n: s });
  }

  function pickModel() {
    var el = root.querySelector('input[name="tol-model"]:checked');
    return el ? el.value : "RealCUGAN";
  }

  function syncModelUI() {
    var labels = root.querySelectorAll(".tool-model");
    for (var i = 0; i < labels.length; i++) {
      var input = labels[i].querySelector("input");
      labels[i].classList.toggle("is-on", !!(input && input.checked));
    }
    state.model = pickModel();
    if (state.bitmap) updateDims();
    if (state.bitmap && !state.busy) {
      say(window.__wowI18n.t("t_ready_pick") + estimateText(state.model, state.inW, state.inH));
      /* 换了模型就顺手预取对应的运行环境与模型文件 */
      warmModel(state.model);
    }
  }

  /* ── 释放 ─────────────────────────────────────────────── */
  function freeBitmap() {
    /* 序号自增：在途的 createImageBitmap 结果就此作废。否则用户连点两次，
       先解码完的那张会盖掉后选的，出现「预览是 B、尺寸和要算的是 A」 */
    state.pickSeq++;
    if (state.bitmap) { try { state.bitmap.close(); } catch (e) {} state.bitmap = null; }
  }
  function freeCanvas() {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
    if (state.outUrl) { try { URL.revokeObjectURL(state.outUrl); } catch (e) {} state.outUrl = ""; }
    /* 没有 href 比 href="#" 安全：theme.js 会给所有 a[href^="#"] 挂「页内平滑滚动」
       监听并 preventDefault，那会把下载拦掉。这里干脆不写 href，等 blob 好了再挂。 */
    if (dlLink) {
      dlLink.removeAttribute("href");
      dlLink.setAttribute("aria-disabled", "true");
    }
  }
  function destroyUpscaler() {
    var u = state.upscaler;
    state.upscaler = null;
    state.upModel = "";
    if (!u) return Promise.resolve();
    var released;
    try { released = u.release(); } catch (e) { released = Promise.resolve(); }
    return Promise.resolve(released).catch(function () {}).then(function () {
      try { u.terminate(); } catch (e) {}
    });
  }

  /* ── 线程数 ───────────────────────────────────────────
     2026-12-05 实测过 ORT 的 wasm 多线程：它要 SharedArrayBuffer，得先让页面
     跨域隔离（COOP + COEP）；隔离一开，线程 worker 的脚本加载被浏览器按
     ·ERR_BLOCKED_BY_RESPONSE· 拦掉，推理直接卡死（单线程反而正常）。
     也试过 workerCount=2 并行分块：1024px 只从 97.7s 变到 95.2s，等于没提速，
     所以这里老实保持单线程，把提速寄托在「别让系统把计算冻住」上。 */
  var WORKERS = 1;

  /* 供设置页「导出日志」读取最近一次的真实耗时 */
  window.__wowPerf = function () {
    return JSON.stringify({
      crossOriginIsolated: !!window.crossOriginIsolated,
      threads: WORKERS,
      cores: (navigator.hardwareConcurrency || 0) | 0,
      model: state.lastModel || state.upModel || "",
      lastMs: state.lastMs || 0,
      lastTiles: state.lastTiles || 0,
      lastSize: state.lastSize || ""
    });
  };

  /* ── 实例（一次一个，模型变了就重建）────────────────── */
  function getUpscaler(model) {
    if (state.upscaler && state.upModel === model) return Promise.resolve(state.upscaler);
    return destroyUpscaler().then(function () {
      return import(LIB_PATH + (ver ? "?v=" + ver : ""));
    }).then(function (mod) {
      var Upscaler = mod.Upscaler || (mod.default && mod.default.Upscaler);
      if (!Upscaler) throw new Error(window.__wowI18n.t("t_lib_fail"));
      state.upscaler = new Upscaler({
        base: BASE,
        model: model,
        workerCount: WORKERS,
        numThreads: WORKERS,
        forceUpscale: true
      });
      state.upModel = model;
      return state.upscaler;
    });
  }

  /* ── 选图 ─────────────────────────────────────────────── */
  function accept(file) {
    if (!file || state.busy) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      say(window.__wowI18n.t("t_only_img"));
      return;
    }
    if (file.size > MAX_FILE_MB * 1048576) {
      say(window.__wowI18n.t("t_too_big", { n: MAX_FILE_MB }));
      return;
    }
    if (typeof createImageBitmap !== "function") {
      say(window.__wowI18n.t("t_no_browser"));
      return;
    }
    tip("");
    freeCanvas();
    clearPreview();
    if (outCard) outCard.hidden = true;
    freeBitmap();
    state.name = (file.name || "image").replace(/\.[^.]+$/, "");

    /* 不再按尺寸拒绝：原图多大就按多大算。超大图会在解码或计算阶段失败，
       失败信息照常显示在状态行，不会静默卡住。 */
    var seq = state.pickSeq;
    createImageBitmap(file).then(function (bmp) {
      /* 期间又选了一张：这张是旧的，直接还回去，别覆盖新的预览与尺寸 */
      if (seq !== state.pickSeq) { try { bmp.close(); } catch (e) {} return; }
      /* 超大图内存保护：长边超过阈值时先问一句，避免直接 OOM 崩溃 */
      var p = perfCfg();
      var maxSide = Math.max(bmp.width, bmp.height);
      if (p && p.memGuard && maxSide > p.memLimit) {
        var msg = "图片长边 " + maxSide + " 像素，超过内存保护阈值 " + p.memLimit
          + "，继续可能导致应用闪退。仍要处理吗？";
        var ok = true;
        try { ok = window.confirm(msg); } catch (e) { ok = false; }
        if (!ok) {
          try { bmp.close(); } catch (e) {}
          say("已跳过这张超大图，可在「性能与内存保护」里调整阈值");
          return;
        }
      }
      state.bitmap = bmp;
      state.inW = bmp.width;
      state.inH = bmp.height;
      showPreview(file);
      /* 选好图就开始后台下运行环境与模型：等读说明、调模型的时间一并下完，
         点「开始提升画质」时就不用再干等十几 MB。失败无妨，run() 里还会再要一次。
         原生通道不走 wasm 运行时，模型在 APK 里，不用下载。 */
      if (!nativeReady()) warmModel(pickModel());
      updateDims();
      if (runBtn) runBtn.disabled = false;
      say(window.__wowI18n.t("t_ready_pick") + estimateText(pickModel(), bmp.width, bmp.height));
    }).catch(function () {
      say(window.__wowI18n.t("t_read_fail"));
    });
  }

  /* ── 固定输入尺寸的模型要补边 ────────────────────────────
     animevideov3 的 ONNX 图输入写死 256×256，图不是 256 整数倍时最后一行/列
     必须凑满。以前靠库读到透明黑，模型把黑边当真实像素，输出右边、下边会发白
     （实测 256px 输入右下角 255,255,251，背景本应 244,239,230）。
     这里用「拉伸最后一列/行」补齐，算完再裁掉，模型看不到黑边。 */
  var FIXED_TILE = { RealESRGAN: 256 };

  function padForModel(model, bmp) {
    var t = FIXED_TILE[model];
    if (!t) return Promise.resolve({ bmp: bmp, w: bmp.width, h: bmp.height });
    var W = Math.ceil(bmp.width / t) * t, H = Math.ceil(bmp.height / t) * t;
    /* canvas 有尺寸与面积上限，超了不会抛错、只会画不出东西，
       最后被报成「这张图读不出来」。这种尺寸直接跳过补边，推理照常跑 */
    var MAX_SIDE = 16384, MAX_AREA = 64 * 1024 * 1024;
    if (W > MAX_SIDE || H > MAX_SIDE || W * H > MAX_AREA) {
      return Promise.resolve({ bmp: bmp, w: bmp.width, h: bmp.height });
    }
    if (W === bmp.width && H === bmp.height) {
      return Promise.resolve({ bmp: bmp, w: bmp.width, h: bmp.height });
    }
    var c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    var g = c.getContext("2d");
    if (!g) return Promise.resolve({ bmp: bmp, w: bmp.width, h: bmp.height });
    g.drawImage(bmp, 0, 0);
    if (W > bmp.width) {
      g.drawImage(bmp, bmp.width - 1, 0, 1, bmp.height, bmp.width, 0, W - bmp.width, bmp.height);
      if (H > bmp.height) {
        g.drawImage(bmp, bmp.width - 1, bmp.height - 1, 1, 1,
                    bmp.width, bmp.height, W - bmp.width, H - bmp.height);
      }
    }
    if (H > bmp.height) {
      g.drawImage(bmp, 0, bmp.height - 1, bmp.width, 1, 0, bmp.height, bmp.width, H - bmp.height);
    }
    return createImageBitmap(c).then(function (nb) {
      return { bmp: nb, w: bmp.width, h: bmp.height };
    });
  }

  /* ── 原生通道（安卓版）──────────────────────────────────
     安卓壳里有原生 ncnn 推理（Vulkan GPU，参考 Pixiv-Shaft 的实现），
     比 wasm 单线程 CPU 快一个量级。检测到原生桥就整条走原生，
     检测不到（网页版 / 老安装包）原样走下面的 wasm 链路。 */
  function perfCfg() {
    return window.__wowPerf || null;
  }
  function nativeReady() {
    /* 用户在「性能与内存保护」里选了 WASM 回退，就放弃原生 GPU 通道 */
    var p = perfCfg();
    if (p && p.backend === "wasm") return false;
    return !!(window.WowNative
      && typeof window.WowNative.ncnnStart === "function"
      && typeof window.WowNative.ncnnResult === "function");
  }

  /* 输入位图编码成 PNG data URL 交给原生进程 */
  function bitmapToPngDataUrl(bmp) {
    var c = document.createElement("canvas");
    c.width = bmp.width;
    c.height = bmp.height;
    c.getContext("2d").drawImage(bmp, 0, 0);
    return new Promise(function (resolve, reject) {
      if (c.toBlob) {
        c.toBlob(function (b) {
          if (!b) { reject(new Error("t_input_enc")); return; }
          var fr = new FileReader();
          fr.onload = function () { resolve(String(fr.result)); };
          fr.onerror = function () { reject(new Error("t_input_read")); };
          fr.readAsDataURL(b);
        }, "image/png");
      } else {
        resolve(c.toDataURL("image/png"));
      }
    });
  }

  /* 原生推理：进度经 window.__wowNcnnProgress 推回，完成取 ncnnResult */
  function runNative() {
    var model = pickModel();
    var f = FACTOR[model];
    state.busy = true;
    state.cancelled = false;
    setRunning(true);
    progress(0, true);
    progressMode(true);       // 原生进度稀疏，按时间平滑爬升
    setCancelVisible(true);
    tip("");

    var out = null;
    var tStart = 0;

    Promise.resolve(state.bitmap)
      .then(function (input) {
        /* 运行中的说明统一交给环下那行，状态行留空，不再重复报百分比 */
        say("");
        return bitmapToPngDataUrl(input);
      })
      .then(function (dataUrl) {
        tStart = Date.now();
        notify(0);
        busy(true);
        var timer = setInterval(function () {
          if (!tStart) return;
          var spent = Math.round((Date.now() - tStart) / 1000);
          var p = state.progress || 0;
          var left = p > 3 ? Math.round(spent * (100 - p) / p) : 0;
          say("");
        }, 1000);
        state.timer = timer;
        return new Promise(function (resolve, reject) {
          window.__wowNcnnProgress = function (pct) {
            var p = Math.max(0, Math.min(100, Math.round(pct || 0)));
            state.progress = p;
            progress(p, true);
            say("");
          };
          window.__wowNcnnDone = function () {
            var r = null;
            try { r = JSON.parse(window.WowNative.ncnnResult()); } catch (e) { }
            if (!r || !r.ok) {
              var em = (r && r.error) || "native fail";
              if (state.cancelled || em === "cancelled") {
                var ce = new Error("cancelled"); ce.cancelled = true; reject(ce);
              } else {
                reject(new Error(em));
              }
              return;
            }
            fetch(r.data).then(function (res) { return res.blob(); })
              .then(function (b) { return createImageBitmap(b); })
              .then(resolve, reject);
          };
          var p = perfCfg();
          var tile = p ? p.tile : 64;
          /* 优先用带 tile 参数的扩展入口，老包没有就回退原始 3 参方法 */
          var st;
          if (typeof window.WowNative.ncnnStartEx === "function") {
            st = window.WowNative.ncnnStartEx(dataUrl, model, f, tile);
          } else {
            st = window.WowNative.ncnnStart(dataUrl, model, f);
          }
          if (st !== "started") reject(new Error("native " + st));
        });
      })
      .then(function (result) {
        out = result;
        stopTimer();
        busy(false);
        var cw = Math.max(1, Math.round(state.inW * f));
        var ch = Math.max(1, Math.round(state.inH * f));
        if (tStart) {
          state.lastMs = Date.now() - tStart;
          state.lastTiles = 0;
          state.lastModel = model;
          state.lastSize = state.inW + "x" + state.inH;
          /* 安卓版可以在通知栏挂进度，算完把通知收掉 */
          if (window.WowNative && typeof window.WowNative.notifyProgress === "function") {
            try { window.WowNative.notifyProgress(-1, ""); } catch (e) { }
          }
        }
        draw(result, cw, ch);
        if (dimsEl) {
          /* 只有安卓包会走到这里（网页版没有原生桥），但 i18n 对象仍按可选处理：
             缺了就当没有，别为一行文案把整轮结果判成失败 */
          dimsEl.textContent = state.inW + " × " + state.inH + " → " + cw + " × " + ch
            + (window.__wowI18n
              ? window.__wowI18n.t("t_times", { n: f })
              : " (" + f + "x)");
        }
        progress(100, true);
        state.busy = false;
        state.cancelled = false;
        setCancelVisible(false);
        setRunning(false);
        /* 环停在 100% 稍作停留再收掉浮层，露出原图与下方结果卡 */
        setTimeout(function () { if (!state.busy) progress(0, false); }, 700);
        try { if (out) out.close(); } catch (e) { }
        out = null;
      })
      .catch(function (err) {
        stopTimer();
        busy(false);
        notify(-1);
        setCancelVisible(false);
        if (err && err.cancelled) {
          say(window.__wowI18n ? window.__wowI18n.t("cancelled") : "已取消");
        } else {
          say(window.__wowI18n.t("t_failed", { msg: (err && err.message) || String(err) }));
        }
        progress(0, false);
        state.busy = false;
        state.cancelled = false;
        setRunning(false);
        try { if (out) out.close(); } catch (e) { }
      });
  }

  /* ── 主流程 ───────────────────────────────────────────── */
  function run() {
    if (state.busy || !state.bitmap) return;
    /* localhost 也算安全上下文，所以这里只拦真正的 http:// 局域网/域名访问 */
    if (!window.isSecureContext) {
      say(window.__wowI18n.t("t_no_https"));
      return;
    }
    /* 原生桥可用时整条走 GPU 通道，不进下面的 wasm 链路 */
    if (nativeReady()) {
      runNative();
      return;
    }
    var model = pickModel();
    state.busy = true;
    state.cancelled = false;
    setRunning(true);
    say(window.__wowI18n.t("t_preparing"));
    progress(0, true);
    progressMode(false);      // wasm 有真实分块进度，不做时间爬升
    setCancelVisible(true);
    tip("");

    var capped = null;
    var out = null;
    var tStart = 0;
    var visW = 0, visH = 0;      // 去掉补边后真正对外的尺寸（capped 坐标系）

    Promise.resolve(state.bitmap)
      .then(function (input) {
        capped = input;
        return padForModel(model, input).then(function (p) {
          /* 补边会产生新位图，中间那张要还回去 */
          if (p.bmp !== input && input !== state.bitmap) { try { input.close(); } catch (e) {} }
          capped = p.bmp;
          visW = p.w;
          visH = p.h;
          /* 先报下载进度（真实字节），再进计算阶段；两段共用一条进度条，
             所以不会再出现「停在 25% 好几秒」那种一格一格的观感。 */
          say("");
          return warmModel(model, function (pct) {
            /* 下载模型也走同一条环，文字留给环下那行，避免百分比出现两遍 */
            progress(pct * PRE_PCT, true);
          });
        }).then(function () {
          return getUpscaler(model);
        });
      })
      .then(function (up) {
        tStart = Date.now();
        notify(0);
        busy(true);
        var timer = setInterval(function () {
          if (!tStart) return;
          var spent = Math.round((Date.now() - tStart) / 1000);
          var p = state.progress || 0;
          var left = p > 3 ? Math.round(spent * (100 - p) / p) : 0;
          say("");
        }, 1000);
        state.timer = timer;
        return up.upscale(capped, {
          onProgress: function (pct) {
            if (state.cancelled) {
              var ce = new Error("cancelled"); ce.cancelled = true; throw ce;
            }
            var p = Math.max(0, Math.min(100, Math.round(pct || 0)));
            state.progress = p;
            progress(PRE_PCT + p * (100 - PRE_PCT) / 100, true);
            say("");
          }
        });
      })
      .then(function (result) {
        out = result;
        stopTimer();
        busy(false);
        var f = FACTOR[model];
        var cw = Math.max(1, Math.round(visW * f));
        var ch = Math.max(1, Math.round(visH * f));
        if (tStart) {
          var spent = Date.now() - tStart;
          var tiles = tilesFor(model, capped.width, capped.height);
          saveSpeed(model, spent, tiles);
          state.lastMs = spent;
          state.lastTiles = tiles;
          state.lastModel = model;
          state.lastSize = capped.width + "x" + capped.height;
          /* 安卓版可以在通知栏挂进度，算完把通知收掉 */
          if (window.WowNative && typeof window.WowNative.notifyProgress === "function") {
            try { window.WowNative.notifyProgress(-1, ""); } catch (e) {}
          }
        }
        draw(result, cw, ch);
        var from = visW + " × " + visH;
        if (dimsEl) {
          dimsEl.textContent = from + " → " + cw + " × " + ch + window.__wowI18n.t("t_times", { n: f });
        }
        progress(100, true);
        /* 完成后的话术由 draw() 的打包回调负责（「正在打包图片…」→「完成，可以保存了」），
           这里不再写，否则会把「正在打包」覆盖成「完成」，点下去还是空链接。 */
        state.busy = false;
        state.cancelled = false;
        setCancelVisible(false);
        setRunning(false);
        /* 环停在 100% 稍作停留再收掉浮层，露出原图与下方结果卡 */
        setTimeout(function () { if (!state.busy) progress(0, false); }, 700);
        /* 结果已画进 canvas，位图立刻还给浏览器 */
        try { if (out) out.close(); } catch (e) {}
        out = null;
        if (capped && capped !== state.bitmap) { try { capped.close(); } catch (e) {} }
        capped = null;
        return destroyUpscaler();     // 算完就销毁，别让 wasm 堆常驻
      })
      .catch(function (err) {
        stopTimer();
        busy(false);
        notify(-1);
        setCancelVisible(false);
        if (err && err.cancelled) {
          say(window.__wowI18n ? window.__wowI18n.t("cancelled") : "已取消");
        } else {
          say(window.__wowI18n.t("t_failed", { msg: (err && err.message) || String(err) }));
        }
        progress(0, false);
        state.busy = false;
        state.cancelled = false;
        setRunning(false);
        try { if (out) out.close(); } catch (e) {}
        if (capped && capped !== state.bitmap) { try { capped.close(); } catch (e) {} }
        capped = null;
        return destroyUpscaler();
      });
  }

  function draw(bitmap, cropW, cropH) {
    if (!canvas) return;
    freeCanvas();
    var w = cropW || bitmap.width, h = cropH || bitmap.height;
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(window.__wowI18n.t("t_no_canvas"));
    /* 固定输入尺寸的模型要先补边（见 padForModel），这里只画真正的可见区 */
    ctx.drawImage(bitmap, 0, 0, w, h, 0, 0, w, h);
    if (outCard) outCard.hidden = false;
    /* 打包状态要如实说：canvastoBlob 是异步的，大图要一两秒。
       以前这里先写「完成，可以保存了」再异步转码，在这段时间点保存只会跳回页首。 */
    if (dlLink) {
      dlLink.setAttribute("download", state.name + "-upscaled.png");
      say(window.__wowI18n.t("t_packing"));
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          if (!blob) { say(window.__wowI18n.t("t_pack_fail")); return; }
          state.outUrl = URL.createObjectURL(blob);
          dlLink.setAttribute("href", state.outUrl);
          dlLink.setAttribute("aria-disabled", "false");
          finishDone();
          /* 应用版在这里留一份历史（页面注入了 __wowHistoryAdd）；
             站点版没有这个钩子，什么也不做。延后一拍，别挡住「完成」的提示。 */
          if (window.__wowHistoryAdd) {
            var hc = canvas, hm = pickModel();
            setTimeout(function () {
              if (!hc || !hc.width) return;
              try {
                window.__wowHistoryAdd(hc, {
                  model: hm, scale: FACTOR[hm] || 2, name: state.name,
                  ow: state.inW, oh: state.inH, w: hc.width, h: hc.height
                });
              } catch (e) {}
            }, 0);
          }
        }, "image/png");
      } else {
        /* 极老的浏览器没有 toBlob，退回同步 toDataURL（会卡一下，但至少点得动） */
        try {
          dlLink.setAttribute("href", canvas.toDataURL("image/png"));
          dlLink.setAttribute("aria-disabled", "false");
          finishDone();
        } catch (e) { say(window.__wowI18n.t("t_pack_fail")); }
      }
    } else {
      finishDone();
    }
    try {
      canvas.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } catch (e) {}
  }

  /* ── 事件 ─────────────────────────────────────────────── */
  /* 增强中不响应换图：点到这里直接返回，免得把位图换掉把正在跑的这轮搞乱 */
  function openPicker() { if (state.busy || !fileInput) return; fileInput.click(); }

  if (drop) {
    drop.addEventListener("click", openPicker);
    drop.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPicker(); }
    });
    ["dragenter", "dragover"].forEach(function (t) {
      drop.addEventListener(t, function (e) {
        e.preventDefault();
        drop.classList.add("is-over");
      });
    });
    ["dragleave", "dragend"].forEach(function (t) {
      drop.addEventListener(t, function () { drop.classList.remove("is-over"); });
    });
    drop.addEventListener("drop", function (e) {
      e.preventDefault();
      drop.classList.remove("is-over");
      var dt = e.dataTransfer;
      if (dt && dt.files && dt.files[0]) accept(dt.files[0]);
    });
  }
  if (fileInput) {
    fileInput.addEventListener("change", function () {
      accept(fileInput.files && fileInput.files[0]);
      fileInput.value = "";             // 允许重复选同一张
    });
  }

  var radios = root.querySelectorAll('input[name="tol-model"]');
  for (var i = 0; i < radios.length; i++) {
    radios[i].addEventListener("change", syncModelUI);
  }

  if (runBtn) runBtn.addEventListener("click", run);

  /* 离开页面把 worker 与画布一起收掉 */
  window.addEventListener("pagehide", function () {
    freeCanvas();
    freeBitmap();
    clearPreview();
    destroyUpscaler();
  });

  syncModelUI();

  /* 供探针读取状态（不参与业务逻辑） */
  window.__toolState = function () {
    return {
      model: pickModel(),
      busy: state.busy,
      hasImage: !!state.bitmap,
      inW: state.inW,
      inH: state.inH,
      outW: canvas ? canvas.width : 0,
      outH: canvas ? canvas.height : 0,
      upscaler: !!state.upscaler,
      status: statusEl ? statusEl.textContent : "",
      tip: tipEl ? tipEl.textContent : ""
    };
  };
})();
