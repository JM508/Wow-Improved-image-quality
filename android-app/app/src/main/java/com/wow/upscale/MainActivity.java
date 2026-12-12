package com.wow.upscale;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Insets;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.annotation.Nullable;
import androidx.core.content.FileProvider;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewClientCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/* Wow 画质提升 · 安卓版

   assets 里只有一个页面：tools/upscale/index.html，再加 tools.js、wasm 运行时
   和两个 ONNX 模型，一共约 19MB。没有站点头尾、壁纸、别的页面，也没有站内
   跳转，打开就能用，断网照常。

   页面用 WebViewAssetLoader 映射到 https://appassets.androidplatform.net/。
   不走 file://：那不是安全上下文，fetch 模型、Blob worker、
   WebAssembly.instantiateStreaming 全都会被拦下来。映射成 https 之后，行为和
   线上一致。

   资源没走官方的 AssetsPathHandler。它内部就是裸的 AssetManager.open(path)，
   有三个坑：
   1. 路径以 / 结尾时（本站一堆目录式链接，入口就是 /tools/upscale/），打开目录
      抛 IOException，它返回 null，WebView 就真去解析 appassets.androidplatform.net，
      国内 DNS 劫持把这名字指到广告页，最后 net::ERR_INVALID_RESPONSE，白屏。
      这边自己补 index.html。
   2. 它按扩展名猜 MIME，.mjs / .wasm / .webmanifest 都猜不准，ES module 加载和
      流式 wasm 编译会失败。这边显式给全。
   3. 顺带把 /sw.js 挡成 404。资源跟着 APK 走，Service Worker 只会把上一版页面
      缓存住，装了新版反而看到旧界面。

   保存图片是另一条路：页面给的是 blob: 链接，WebView 自己不下，靠注入的脚本转成
   data URL 交给 Java 写盘。
 */
public class MainActivity extends Activity {

  private static final String HOST_AUTHORITY = "appassets.androidplatform.net";
  private static final String HOST = "https://" + HOST_AUTHORITY;
  private static final int REQ_PICK = 1001;
  private static final int REQ_DIR = 1002;
  private static final int REQ_NOTIF = 1003;

  /* 设置项落盘：保存目录的 tree URI，和通知开关状态 */
  private static final String PREF = "wow_settings";
  private static final String K_DIR = "save_dir";
  private static final String K_NOTIF = "notify_progress";
  private static final String K_KEEP = "keep_awake";
  private static final String K_TONE = "dynamic_color";
  private static final String K_AUTO = "auto_check_update";
  private static final String CH_PROGRESS = "upscale_progress";
  /* 渠道建好之后属性就锁死，改代码也不会生效，只能换 id。
     1.85 的 upscale_done 建成了 DEFAULT，不弹横幅也不震动，等于没提醒，
     这里换成 v2 并按 HIGH 建，旧的那个建完就删掉。 */
  private static final String CH_DONE = "upscale_done_v2";
  private static final String CH_DONE_OLD = "upscale_done";
  private static final int NID_PROGRESS = 7101;
  private static final int NID_DONE = 7102;

  /* 默认落在「下载」下这个专属文件夹：设置里显示的就是这一层，
     跟文件管理里看到的目录对得上，图片也不会摊在下载根目录。 */
  private static final String SAVE_SUB = "Wow画质提升";
  private static final String SAVE_LABEL = "下载/" + SAVE_SUB;

  /* 动态色彩取不到时的兜底颜色，跟页面 CSS 里的 --accent 一致 */
  private static final String DEFAULT_ACCENT = "#0a84ff";

  /* 更新清单只放站点 /dl/ 下这一份，镜像和 GitHub 各有一条出口。
     镜像域走国内节点，实测 3.3MB/s，默认从它拉；镜像从 2026-11-15 起加了
     分享码门禁，连静态资源也要带 sharecode。
     不再经主站（wow-d9s.pages.dev）：那台在境外 CF 的共享域名上，国内时通时断，
     超时只是白等一次；同一份清单放在站点仓库里，直连和代理各取一次更快也更稳。
     整个应用只有这一处联网。断网时别的都照旧，点检查更新只会提示检查失败。 */
  private static final String SHARE_CODE = "K5FOLVJHQR";
  private static final String MIRROR_BASE = "https://wow-blog.app.workbuddy.host";
  private static final String UPDATE_MANIFEST = MIRROR_BASE + "/dl/upscale.json?sharecode=" + SHARE_CODE;
  /* 后备两条：站点仓库里的同一份清单。内容跟镜像清单一致，里面同样带着 ghUrl，
     读它也能拿到 Release 下载地址；直连被污染时换成代理前缀，取同一份文件。 */
  private static final String UPDATE_MANIFEST_GH =
      "https://raw.githubusercontent.com/JM508/wow/main/static/dl/upscale.json";
  /* 清单 20 秒够用，移动网络下 DNS 和握手会抖。下载放到 60 秒，免得慢速时
     读超时把连接掐了 */
  private static final int NET_TIMEOUT_MS = 20000;
  /* 清单只有一两 KB，8 秒足够：三源各等 20 秒的话最坏一分钟页面毫无反馈，
     期间再点检查更新会被静默忽略 */
  private static final int MANIFEST_TIMEOUT_MS = 8000;
  private static final int DOWNLOAD_TIMEOUT_MS = 60000;
  /* 线路测速：只取开头一小段（默认 256KB）计时，不把整包拉下来。
     并发跑三条，谁先拿到这一段谁排前面；超时或失败的排后面但不删，
     正式下载仍会依次兜底。探测本身有独立短超时，不跟整包下载混用。 */
  private static final int PROBE_BYTES = 256 * 1024;
  private static final int PROBE_TIMEOUT_MS = 8000;

  /* GitHub 代理加速前缀：直连 Release 资产在部分地区会被拦，走同一份资产的代理副本。
     地址由清单里的 ghUrl 拼出，不额外占清单字段；几个前缀算同一条线路，页面只显示
     一个名字，测速并发跑、取快的那个。下完照样过 sha256，代理改包会被校验拒掉。 */
  private static final String[] GH_PROXIES = {
      "https://ghfast.top/",
      "https://ghproxy.net/"
  };

  /* 清单的第三备：拿第一条代理前缀拼 raw 直链，和下载线路共用同一组前缀 */
  private static final String UPDATE_MANIFEST_GH_PROXY = GH_PROXIES[0] + UPDATE_MANIFEST_GH;

  /* 系统弹出「允许安装未知应用」时，先把包记在这儿，回到前台再接着装。
     路径同时落 SharedPreferences：去开关页那段时间进程可能被系统回收，
     只存字段的话回来就断了，表现为「下载完没下文」。 */
  private static final String K_PENDING_APK = "pending_install_apk";
  private File pendingInstall;

  private WebView web;
  private WebViewAssetLoader loader;
  /* 桥实例留一份：清缓存时要先问它有没有推理正在跑（见 wipeCacheDirs） */
  private Bridge bridge;
  /* 「锁屏后保持画质提升」用的两个锁：CPU 不睡、WiFi 不降速。
     屏幕点亮时也能开着，代价是多耗一点电，设置里由用户自己决定。 */
  private PowerManager.WakeLock wakeLock;
  private WifiManager.WifiLock wifiLock;
  /* 点了开关会跳去系统「忽略电池优化」页，回来时才知道给没给。
     keepAwaiting=正在等结果，keepLeft=确实离开过应用（透明页不会触发
     onPause，光看 onResume 会把刚弹出的那一刻误判成「用户已返回」）。 */
  private boolean keepAwaiting;
  private boolean keepLeft;
  /* 页面画在自己的底色上，系统栏那一条由这层背景补色，WebView 只占安全区：
     Android 15+ 强制沉浸式，setStatusBarColor 会被系统忽略、页面会顶到状态栏底下，
     滚动时内容从图标后面穿过去，看起来就是「状态栏透明」。 */
  private FrameLayout root;
  private int barColor;
  private boolean nightMode;
  /* 页面的 <input type="file"> 要经这里回填：WebView 自己不会弹系统选择器，
     不实现 onShowFileChooser 的话点「选择图片」完全没反应。 */
  private ValueCallback<Uri[]> filePathCallback;
  /* 页面控制台日志的记账，每次启动最多收 60 条 */
  private int consoleLogs;
  /* 渲染进程回收后的重建节流。必须 static：recreate() 会造一个新 Activity，
     实例字段随旧实例一起丢，拦不住连续崩溃。5 秒窗口既挡崩溃循环，
     又让用户过一阵再遇到偶发崩溃时还能重建一次。 */
  private static long lastRebuildMs;
  /* 更新检查防重入：JS 侧有 phase 保护，原生桥本身也要挡住并发调用 */
  private final java.util.concurrent.atomic.AtomicBoolean updateChecking =
      new java.util.concurrent.atomic.AtomicBoolean(false);
  /* 测速排序出的下载线路 URL（快->慢）。只在本次清单版本内有效，
     版本变了就清掉。用户点下载时优先按这个顺序试，失败仍依次兜底。 */
  private volatile String[] rankedSources;
  private volatile int rankedCode = -1;

  @SuppressLint("SetJavaScriptEnabled")
  @Override
  protected void onCreate(@Nullable Bundle state) {
    super.onCreate(state);

    /* 诊断日志：滚动记录 + 崩溃兜底，只落本机 filesDir */
    Diag.install(this);

    /* 装完新版第一次启动时，把 cache 里旧的安装包清掉（设置里可以关）。
       放后台线程，别耽误页面起来 */
    if (Diag.autoCleanApk(this)) {
      new Thread(new Runnable() {
        @Override
        public void run() {
          pruneOldApks();
        }
      }).start();
    }

    /* 调试通道只在可调试构建里认这个开关：正式包谁都能用 am start 传
       --ez wowdebug true，等于把 JS 桥敞开，不能只凭 extra 决定 */
    boolean debuggable = (getApplicationInfo().flags
        & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    if (debuggable && getIntent().getBooleanExtra("wowdebug", false)) {
      WebView.setWebContentsDebuggingEnabled(true);
    }

    loader = new WebViewAssetLoader.Builder()
        .addPathHandler("/", new AssetHandler())
        .build();

    /* 页面跟随系统深/浅色切换，状态栏与 WebView 底色必须同步，
       否则深色页面顶上会压一条白条、重绘时还会闪白 */
    nightMode = (getResources().getConfiguration().uiMode
        & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    barColor = barColorFor(nightMode);

    web = new WebView(this);
    web.setBackgroundColor(barColor);
    web.setOverScrollMode(View.OVER_SCROLL_NEVER);

    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setAllowFileAccess(false);
    /* 选中的图片是 content:// 形式，必须允许，否则 WebView 读不到所选的图 */
    s.setAllowContentAccess(true);
    s.setMediaPlaybackRequiresUserGesture(true);
    s.setCacheMode(WebSettings.LOAD_DEFAULT);
    s.setUseWideViewPort(true);
    s.setLoadWithOverviewMode(false);
    /* 页面深浅完全由页面的 CSS 决定，关掉 WebView 自带的「算法暗化」：
       开着时它会把浅色页面按算法反色，还会让 prefers-color-scheme 跟着
       App 主题报 dark，出现「系统没开深色、页面却变深色」。 */
    if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
      WebSettingsCompat.setAlgorithmicDarkeningAllowed(s, false);
    }

    web.setWebViewClient(new WebViewClientCompat() {
      @Override
      public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
        return loader.shouldInterceptRequest(req.getUrl());
      }

      /* 页面只该停在自带的 assets 域。JS 桥是全量注入的，一旦导航到外站，
         那边就能直接调到本地文件与安装接口；这里把导航拦在门口。 */
      @Override
      public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
        Uri u = (req == null) ? null : req.getUrl();
        if (u == null) return true;
        if (HOST_AUTHORITY.equalsIgnoreCase(u.getHost())) return false;
        String scheme = u.getScheme();
        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
          try {
            Intent i = new Intent(Intent.ACTION_VIEW, u);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
          } catch (Exception e) {
            Diag.warn("WebView", "外链打不开：" + u, null);
          }
        }
        return true;
      }

      @Override
      public void onPageFinished(WebView view, String url) {
        hookDownload(view);
        resendSafeArea();
      }

      @Override
      public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        Diag.error("WebView", "渲染进程退出 didCrash="
            + (detail == null ? "?" : detail.didCrash())
            + " exitStatus=" + (detail == null ? "?" : detail.rendererPriorityAtExit()), null);
        /* 返回 false 会让整个应用跟着退出。这里重建 Activity 换一份全新 WebView，
           设置项存在 SharedPreferences 里不会丢，页面回到首页。节流标记用 static
           时间戳，recreate 造的新实例也能读到；5 秒内不再重建，挡住崩溃循环。 */
        long now = System.currentTimeMillis();
        if (now - lastRebuildMs > 5000) {
          lastRebuildMs = now;
          runOnUiThread(new Runnable() {
            @Override
            public void run() {
              try { recreate(); } catch (Throwable ignore) {}
            }
          });
        }
        return true;
      }
    });

    web.setWebChromeClient(new WebChromeClient() {
      @Override
      public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb,
                                       FileChooserParams params) {
        if (filePathCallback != null) filePathCallback.onReceiveValue(null);
        filePathCallback = cb;
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("image/*");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
          startActivityForResult(Intent.createChooser(i, "选择图片"), REQ_PICK);
          return true;
        } catch (Exception e) {
          filePathCallback = null;
          Toast.makeText(MainActivity.this, "打不开相册：" + e.getMessage(), Toast.LENGTH_LONG).show();
          return false;
        }
      }

      /* 页面里的 warn / error 也进诊断日志。只记这两级，且每次启动最多 60 条：
         推理库偶尔会连续吐警告，全量落盘会把真正的崩溃信息挤掉。 */
      @Override
      public boolean onConsoleMessage(android.webkit.ConsoleMessage msg) {
        if (msg == null) return false;
        android.webkit.ConsoleMessage.MessageLevel lv = msg.messageLevel();
        boolean bad = lv == android.webkit.ConsoleMessage.MessageLevel.ERROR
            || lv == android.webkit.ConsoleMessage.MessageLevel.WARNING;
        if (bad && consoleLogs < 60) {
          consoleLogs++;
          String where = msg.sourceId() == null ? "" : msg.sourceId() + ":" + msg.lineNumber();
          if (lv == android.webkit.ConsoleMessage.MessageLevel.ERROR) {
            Diag.error("Web", msg.message() + " (" + where + ")", null);
          } else {
            Diag.warn("Web", msg.message() + " (" + where + ")", null);
          }
        }
        return false;
      }
    });

    bridge = new Bridge();
    web.addJavascriptInterface(bridge, "WowNative");

    /* 根布局只做两件事：铺底色、按系统栏内边距让出安全区 */
    root = new FrameLayout(this);
    root.setBackgroundColor(barColor);
    root.addView(web, new FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    setContentView(root);
    applyBars(nightMode);
    installInsets();
    /* 明确落到 index.html，而不是目录 /tools/upscale/ */
    web.loadUrl(HOST + "/tools/upscale/index.html");
  }

  /* 系统栏 */

  private SharedPreferences prefs() {
    return getSharedPreferences(PREF, Context.MODE_PRIVATE);
  }

  /* 把 tree URI 翻成文件管理里看到的那一段：primary:Download/图 → 下载/图。
     只留存储根以下的部分，设置项那一行放得下；常见目录用系统的中文名。 */
  private String treeLabel(Uri tree) {
    try {
      String id = DocumentsContract.getTreeDocumentId(tree);
      int c = id.indexOf(':');
      String vol = c >= 0 ? id.substring(0, c) : id;
      String rel = c >= 0 ? id.substring(c + 1) : "";
      if (rel.isEmpty()) return "primary".equalsIgnoreCase(vol) ? "内部存储" : vol;
      String[] seg = rel.split("/");
      seg[0] = cnDir(seg[0]);
      StringBuilder sb = new StringBuilder(seg[0]);
      for (int i = 1; i < seg.length; i++) sb.append('/').append(seg[i]);
      return sb.toString();
    } catch (Exception e) {
      return tree == null ? SAVE_LABEL : tree.toString();
    }
  }

  private static String cnDir(String name) {
    if ("Download".equalsIgnoreCase(name)) return "下载";
    if ("Pictures".equalsIgnoreCase(name)) return "图片";
    if ("DCIM".equalsIgnoreCase(name)) return "相机";
    if ("Documents".equalsIgnoreCase(name)) return "文档";
    if ("Movies".equalsIgnoreCase(name)) return "视频";
    if ("Music".equalsIgnoreCase(name)) return "音乐";
    return name;
  }

  /* 与页面 --page 保持同一个值：栏透明后，状态栏那一条显示的就是页面底色，
     两处一旦不一致，顶上就会浮出一条颜色不同的带子（看着「能看出状态栏」）。 */
  private static int barColorFor(boolean night) {
    return night ? 0xFF0F1116 : 0xFFF3F4F6;
  }

  /* targetSdk 35 之后 Android 15 强制沉浸式，setStatusBarColor 直接失效：
     栏透明了，网页顶到图标底下。所谓「状态栏变透明」就是这么来的。
     这里的做法是自己开沉浸式，栏色拿根布局的背景补，WebView 只占安全区。
     Android 10 及以下还走系统上色那套，免得老机型上面多出一条白带。 */
  private void applyBars(boolean night) {
    nightMode = night;
    barColor = barColorFor(night);
    if (root != null) root.setBackgroundColor(barColor);
    if (web != null) web.setBackgroundColor(barColor);

    Window w = getWindow();
    View decor = w.getDecorView();

    if (Build.VERSION.SDK_INT >= 30) {
      w.setDecorFitsSystemWindows(false);
      w.setStatusBarColor(Color.TRANSPARENT);
      w.setNavigationBarColor(Color.TRANSPARENT);
      /* 图标明暗跟着页面走：浅色页面用深色图标，否则状态栏图标看不见 */
      if (w.getInsetsController() != null) {
        int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        w.getInsetsController().setSystemBarsAppearance(night ? 0 : mask, mask);
      }
    } else {
      w.setStatusBarColor(barColor);
      w.setNavigationBarColor(barColor);
      decor.setSystemUiVisibility(night ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
    }
    if (root != null) root.requestApplyInsets();
  }

  /* 安全区：不再给根布局留 padding，而是把系统栏高度以 CSS 变量推给页面
     （--sat / --sab）。页面自己用这段留白把内容让开，状态栏那一条显示的就是
     页面底色，跟内容连成一片 —— 这才真的看不出状态栏。
     以前给根布局加 padding 时，栏区只能填一个固定色，页面顶部稍有渐变或换色，
     顶上就浮出一条明显不同的带子。 */
  private void installInsets() {
    if (root == null) return;
    root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
      @Override
      public WindowInsets onApplyWindowInsets(View v, WindowInsets ins) {
        int t, b, l, r;
        if (Build.VERSION.SDK_INT >= 30) {
          Insets i = ins.getInsets(WindowInsets.Type.systemBars()
              | WindowInsets.Type.displayCutout());
          t = i.top; b = i.bottom; l = i.left; r = i.right;
        } else {
          t = ins.getSystemWindowInsetTop();
          b = ins.getSystemWindowInsetBottom();
          l = ins.getSystemWindowInsetLeft();
          r = ins.getSystemWindowInsetRight();
        }
        pushSafeArea(t, b);
        return ins;
      }
    });
    root.requestApplyInsets();
  }

  private int safeTop = -1;
  private int safeBottom = -1;

  /* 系统栏高度按 CSS 像素写进页面；页面重载后变量会丢，所以 onPageFinished 还要再推一次 */
  private void pushSafeArea(int topPx, int bottomPx) {
    if (topPx == safeTop && bottomPx == safeBottom) return;
    safeTop = topPx;
    safeBottom = bottomPx;
    float d = getResources().getDisplayMetrics().density;
    if (d <= 0) d = 1f;
    /* 注入可能发生在页面还没解析出 documentElement 的时候（Activity 布局早于
       页面加载完），裸访问 .style 会抛 TypeError。这里先判空再写；onPageFinished
       的 resendSafeArea 会补推一次，所以这一次失败不影响最终结果。 */
    String js = "(function(){var el=document.documentElement;if(!el||!el.style)return;"
        + "el.style.setProperty('--sat','" + (topPx / d) + "px');"
        + "el.style.setProperty('--sab','" + (bottomPx / d) + "px');})()";
    if (web != null) web.evaluateJavascript(js, null);
  }

  /* 页面刚加载完补推一次：去重逻辑会挡住「值没变」的重复调用，这里先清掉再推。
     insets 还没到（都是 -1）就什么都不做，等系统回调来推，免得先把 0 写进页面。 */
  private void resendSafeArea() {
    if (safeTop < 0 && safeBottom < 0) return;
    int t = Math.max(0, safeTop), b = Math.max(0, safeBottom);
    safeTop = -1;
    safeBottom = -1;
    pushSafeArea(t, b);
  }

  /* assets 读取 */

  private final class AssetHandler implements WebViewAssetLoader.PathHandler {
    @Override
    public WebResourceResponse handle(String path) {
      String p = normalize(path);
      if (p.isEmpty() || p.endsWith("/")) p = p + "index.html";

      /* 不让 Service Worker 接管：资源随包走，缓存只会带来「装了新版还是旧页面」 */
      if (p.equals("sw.js")) return plain(404, "Not Found");

      try {
        return serve(p, 200, "OK");
      } catch (IOException e) {
        /* 应用里没有站内跳转，正常情况不会缺文件；真缺了也别回落到网络 */
        return plain(404, "Not Found");
      }
    }
  }

  private static String normalize(String path) {
    String p = path == null ? "" : path.replaceAll("[/\\\\]{1,}", "/").trim();
    while (p.startsWith("/")) p = p.substring(1);
    return p;
  }

  private WebResourceResponse serve(String assetPath, int code, String reason) throws IOException {
    InputStream in = getAssets().open(assetPath);
    String mime = mimeOf(assetPath);
    Map<String, String> headers = new HashMap<>();
    /* 本地资源，禁掉 HTTP 缓存层，避免升级 APK 后 WebView 还拿旧文件 */
    headers.put("Cache-Control", "no-store");
    String encoding = isText(mime) ? "utf-8" : null;
    return new WebResourceResponse(mime, encoding, code, reason, headers, in);
  }

  private WebResourceResponse plain(int code, String reason) {
    ByteArrayInputStream empty = new ByteArrayInputStream(new byte[0]);
    return new WebResourceResponse("text/plain", "utf-8", code, reason,
        new HashMap<String, String>(), empty);
  }

  private static boolean isText(String mime) {
    return mime.startsWith("text/")
        || mime.equals("application/json")
        || mime.equals("application/javascript")
        || mime.equals("application/manifest+json")
        || mime.equals("image/svg+xml")
        || mime.equals("application/xml");
  }

  private static String mimeOf(String p) {
    int dot = p.lastIndexOf('.');
    String ext = dot < 0 ? "" : p.substring(dot + 1).toLowerCase();
    switch (ext) {
      case "html":
      case "htm":
        return "text/html";
      case "css":
        return "text/css";
      case "js":
      case "mjs":
        return "application/javascript";
      case "json":
        return "application/json";
      case "webmanifest":
        return "application/manifest+json";
      case "wasm":
        return "application/wasm";
      case "onnx":
      case "ort":
      case "bin":
        return "application/octet-stream";
      case "svg":
        return "image/svg+xml";
      case "png":
        return "image/png";
      case "jpg":
      case "jpeg":
        return "image/jpeg";
      case "webp":
        return "image/webp";
      case "avif":
        return "image/avif";
      case "gif":
        return "image/gif";
      case "ico":
        return "image/x-icon";
      case "wav":
        return "audio/wav";
      case "mp3":
        return "audio/mpeg";
      case "mp4":
        return "video/mp4";
      case "woff":
        return "font/woff";
      case "woff2":
        return "font/woff2";
      case "ttf":
        return "font/ttf";
      case "otf":
        return "font/otf";
      case "xml":
        return "application/xml";
      case "txt":
      case "md":
        return "text/plain";
      case "pdf":
        return "application/pdf";
      default:
        return "application/octet-stream";
    }
  }

  /* 保存图片 */

  /* 把页面的 blob 下载接管过来：点「保存图片」后读 blob → data URL → 交给原生写盘 */
  private void hookDownload(WebView view) {
    final String js =
        "(function(){"
      + "  if (window.__wowDlHooked) return;"
      + "  window.__wowDlHooked = 1;"
      + "  document.addEventListener('click', function(e){"
      + "    var a = e.target && e.target.closest ? e.target.closest('#tol-dl') : null;"
      + "    if (!a || !window.WowNative) return;"
      + "    var href = a.getAttribute('href') || '';"
      + "    if (href.indexOf('blob:') !== 0) return;"
      + "    fetch(href).then(function(r){ return r.blob(); }).then(function(b){"
      + "      var fr = new FileReader();"
      + "      fr.onload = function(){"
      + "        window.WowNative.saveDataUrl(String(fr.result),"
      + "          a.getAttribute('download') || 'upscaled.png');"
      + "      };"
      + "      fr.readAsDataURL(b);"
      + "    }).catch(function(){});"
      + "  }, true);"
      + "})();";
    view.evaluateJavascript(js, null);
  }

  class Bridge {
    /* ── 原生 ncnn 超分通道 ───────────────────────────────
       WebView 里的 wasm 推理是单线程 CPU，太慢。这里照 Pixiv-Shaft 的做法：
       jniLibs 里的 realsr/realcugan 可执行文件（实为 ELF 程序，Vulkan GPU 跑
       ncnn）用 ProcessBuilder 起进程，stdout 解析进度，结果 PNG 以 data URL
       回传。页面检测不到这两个方法时走原 wasm 路径，网页版不受影响。
       Android 10+ 禁止执行 data 目录文件，所以可执行文件必须走 jniLibs
       （useLegacyPackaging true）解包到 nativeLibraryDir，那边不受限。 */

    private volatile boolean ncnnBusy = false;
    private volatile boolean ncnnCancelled = false;
    private volatile Process ncnnProc = null;
    private volatile int ncnnTile = 64;
    /* 线程是否还在跑。busy 只在页面取走结果时才复位，页面重载或回调丢失时
       会一直停在 true，所以需要一个「真的还在算」的独立标志来区分 */
    private volatile boolean ncnnRunning = false;
    private volatile String ncnnResultJson = null;

    /* 异步启动：立刻返回，进度走 window.__wowNcnnProgress，完成走 __wowNcnnDone。
       完成后页面调 ncnnResult() 取一次结果（取走即复位）。 */
    @JavascriptInterface
    public String ncnnStart(final String dataUrl, final String model, final int scale) {
      return ncnnStartEx(dataUrl, model, scale, 64);
    }

    /* 带分块大小的入口：tile 由「性能与内存保护」页传入，越小越省内存。 */
    @JavascriptInterface
    public String ncnnStartEx(final String dataUrl, final String model,
                              final int scale, final int tile) {
      if (ncnnBusy) {
        /* 上一轮已经算完、但页面没来取结果（页面重载、回调丢失）时，
           busy 会永久停在 true，之后每次点「开始」都只回 busy。这里把残留
           结果丢掉继续跑，别让用户只能杀进程 */
        if (!ncnnRunning) {
          Diag.warn("Infer", "上一轮结果未被取走，丢弃后继续", null);
          ncnnResultJson = null;
          ncnnBusy = false;
        } else {
          Diag.warn("Infer", "上一次还没结束，拒绝新的请求", null);
          return "busy";
        }
      }
      if (dataUrl == null || dataUrl.length() < 32
          || (!"RealESRGAN".equals(model) && !"RealCUGAN".equals(model))
          || scale < 2 || scale > 4) {
        Diag.warn("Infer", "参数不合法 model=" + model + " scale=" + scale
            + " len=" + (dataUrl == null ? 0 : dataUrl.length()), null);
        return "bad_args";
      }
      ncnnBusy = true;
      ncnnRunning = true;
      ncnnCancelled = false;
      ncnnTile = (tile >= 16 && tile <= 256) ? tile : 64;
      Diag.info("Infer", "开始 " + model + " " + scale + "x tile=" + ncnnTile);
      final String du = dataUrl;
      new Thread(new Runnable() {
        @Override
        public void run() {
          runNcnn(du, model, scale);
        }
      }).start();
      return "started";
    }

    /* 取消正在进行的推理：杀掉当前子进程并置取消标志。
       runNcnn 读到进程结束、或结果封装时会按 ncnnCancelled 返回 error:"cancelled"。 */
    @JavascriptInterface
    public synchronized String ncnnCancel() {
      if (!ncnnBusy) return "idle";
      ncnnCancelled = true;
      Diag.warn("Infer", "收到取消请求，结束子进程", null);
      /* 结果可能已经封装好、页面还没来取。这里一并改写成取消结果，
         否则用户点了取消，页面反而拿到上一轮算好的图。 */
      if (ncnnResultJson != null) {
        try {
          JSONObject o = new JSONObject();
          o.put("ok", false);
          o.put("error", "cancelled");
          ncnnResultJson = o.toString();
        } catch (Throwable ignore) {
          ncnnResultJson = "{\"ok\":false,\"error\":\"cancelled\"}";
        }
      }
      Process p = ncnnProc;
      if (p != null) {
        try { p.destroy(); } catch (Throwable ignore) {}
        try { p.destroyForcibly(); } catch (Throwable ignore) {}
      }
      return "ok";
    }

    @JavascriptInterface
    public synchronized String ncnnResult() {
      String s = ncnnResultJson;
      ncnnResultJson = null;
      ncnnBusy = false;
      return s;
    }

    private void ncnnPush(final String jsExpr) {
      runOnUiThread(new Runnable() {
        @Override
        public void run() {
          if (web != null) web.evaluateJavascript(jsExpr, null);
        }
      });
    }

    private void runNcnn(String dataUrl, String model, int scale) {
      File inFile = null, outFile = null;
      Process ownProc = null;
      try {
        boolean realsr = "RealESRGAN".equals(model);

        /* 1. 输入 PNG 落盘（页面传 data URL） */
        String b64 = dataUrl;
        int comma = b64.indexOf(',');
        if (comma >= 0) b64 = b64.substring(comma + 1);
        File dir = new File(getCacheDir(), "ncnn");
        dir.mkdirs();
        inFile = new File(dir, "in.png");
        FileOutputStream fo = new FileOutputStream(inFile);
        fo.write(Base64.decode(b64, Base64.DEFAULT));
        fo.close();
        b64 = null;

        /* 2. 模型从 assets 解到 filesDir（只解一次）。目录名有讲究：
           realcugan 二进制要求路径含 "models-pro"（据此定 prepadding），
           realsr（shaft 定制版）认 "models-Real-ESRGANv3-anime"，
           与 Pixiv-Shaft 的 extractDir 命名一致，否则报 unknown model dir type。
           realsr 只带 x2：4× = x2 连跑两遍，省一份 x4 模型。 */
        File modelDir = new File(getFilesDir(),
            "ncnn-models/" + (realsr ? "models-Real-ESRGANv3-anime" : "models-pro"));
        String[] names = realsr
            ? new String[]{"x2.bin", "x2.param"}
            : new String[]{"up2x-no-denoise.bin", "up2x-no-denoise.param"};
        boolean missing = false;
        for (String n : names) {
          File f = new File(modelDir, n);
          if (!f.exists() || f.length() == 0) missing = true;
        }
        if (missing) {
          modelDir.mkdirs();
          for (String n : names) {
            InputStream is = getAssets().open("models/upscale/" + n);
            FileOutputStream mo = new FileOutputStream(new File(modelDir, n));
            byte[] buf = new byte[16 * 1024];
            int n2;
            while ((n2 = is.read(buf)) > 0) mo.write(buf, 0, n2);
            mo.close();
            is.close();
          }
        }

        /* 3. 起进程。tile 64 与 Pixiv-Shaft 一致（省内存、缓存友好）；
           -g 0 自动选 GPU，设备无 Vulkan 时 ncnn 自己回落 CPU。
           realsr 每遍固定 -s 2，scale=4 就连跑两遍（中转盘临时文件）。 */
        String nativeDir = getApplicationInfo().nativeLibraryDir;
        File exe = new File(nativeDir, realsr ? "librealsr_ncnn.so" : "librealcugan_ncnn.so");
        outFile = new File(dir, "out.png");
        if (outFile.exists()) outFile.delete();

        /* 4. 进度：realsr 逐块打百分比，realcugan 打 TILE n。
           总块数按输入尺寸估算（CUGAN -c 1 是 5 遍 stage0+stage2）。 */
        int passes = realsr ? scale / 2 : 1;
        android.graphics.BitmapFactory.Options opt = new android.graphics.BitmapFactory.Options();
        opt.inJustDecodeBounds = true;
        android.graphics.BitmapFactory.decodeFile(inFile.getAbsolutePath(), opt);
        int total = 0;
        int tileN = ncnnTile > 0 ? ncnnTile : 64;
        if (opt.outWidth > 0 && opt.outHeight > 0) {
          int tw = (opt.outWidth + tileN - 1) / tileN;
          int th = (opt.outHeight + tileN - 1) / tileN;
          total = tw * th * (realsr ? passes : passes * 5);
        }
        BufferedReader br = null;
        int exit = -1;
        File curIn = inFile;
        int tiles = 0;
        /* 非 progress 行存进错误缓冲，失败时能拿到真实报错 */
        java.util.ArrayDeque<String> errLines = new java.util.ArrayDeque<>();
        for (int pass = 0; pass < passes; pass++) {
          boolean last = pass == passes - 1;
          File stepOut = last ? outFile : new File(dir, "mid" + pass + ".png");
          if (stepOut.exists()) stepOut.delete();

          ArrayList<String> args = new ArrayList<>();
          args.add(exe.getAbsolutePath());
          args.add("-i"); args.add(curIn.getAbsolutePath());
          args.add("-o"); args.add(stepOut.getAbsolutePath());
          args.add("-m"); args.add(modelDir.getAbsolutePath());
          args.add("-t"); args.add(String.valueOf(tileN));
          args.add("-g"); args.add("0");
          if (realsr) {
            args.add("-s"); args.add("2");
          } else {
            args.add("-s"); args.add("2");
            args.add("-n"); args.add("0");
          }

          ProcessBuilder pb = new ProcessBuilder(args);
          pb.environment().put("LD_LIBRARY_PATH", nativeDir);
          pb.redirectErrorStream(true);
          Process proc = pb.start();
          ownProc = proc;
          ncnnProc = proc;
          if (ncnnCancelled) { proc.destroyForcibly(); }
          int lastPct = -1;
          if (br != null) br.close();
          br = new BufferedReader(new InputStreamReader(proc.getInputStream()));
          String line;
          /* 取消时子进程被 destroy，stdout 管道随之关闭，阻塞中的 readLine
             会抛 InterruptedIOException（read interrupted by close() on
             another thread）。这是取消的正常结果，不是故障：取消标志已置就
             安静退出循环，别让它冒到外层 catch 里记成异常。 */
          while (true) {
            try {
              line = br.readLine();
            } catch (java.io.IOException ie) {
              if (ncnnCancelled) line = null;
              else throw ie;
            }
            if (line == null) break;
            int pct = -1;
            int ti = line.indexOf("TILE ");
            if (ti >= 0 && total > 0) {              tiles++;
              pct = Math.min(99, tiles * 100 / total);
            } else {
              int pi = line.indexOf('%');
              if (pi > 0) {
                tiles++;
                int s2 = pi - 1;
                while (s2 >= 0 && (Character.isDigit(line.charAt(s2)) || line.charAt(s2) == '.')) s2--;
                String num = line.substring(s2 + 1, pi).trim();
                try {
                  int lp = (int) Math.min(99, Math.max(0, Float.parseFloat(num)));
                  pct = Math.min(99, tiles * 100 / Math.max(1, total));
                  if (pct < lp) pct = lp;
                } catch (NumberFormatException ignore) { }
              }
            }
            if (pct < 0) {
              if (errLines.size() >= 20) errLines.pollFirst();
              errLines.addLast(line);
            }
            if (pct >= 0 && pct != lastPct) {
              lastPct = pct;
              ncnnPush("window.__wowNcnnProgress&&window.__wowNcnnProgress(" + pct + ")");
            }
          }
          exit = proc.waitFor();
          if (exit != 0) break;
          curIn = stepOut;
        }

        /* 5. 结果：PNG → data URL 交回页面（页面调 ncnnResult 取） */
        ncnnProc = null;
        JSONObject o = new JSONObject();
        if (ncnnCancelled) {
          o.put("ok", false);
          o.put("error", "cancelled");
        } else if (exit == 0 && outFile.exists() && outFile.length() > 0) {
          ByteArrayOutputStream bos = new ByteArrayOutputStream();
          FileInputStream fi = new FileInputStream(outFile);
          byte[] buf = new byte[16 * 1024];
          int n3;
          while ((n3 = fi.read(buf)) > 0) bos.write(buf, 0, n3);
          fi.close();
          o.put("ok", true);
          o.put("data", "data:image/png;base64,"
              + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP));
        } else {
          StringBuilder eb = new StringBuilder("ncnn exit=" + exit);
          for (String el : errLines) eb.append(" | ").append(el);
          o.put("ok", false);
          o.put("error", eb.toString().substring(0, Math.min(eb.length(), 600)));
        }
        ncnnResultJson = o.toString();
        if (o.optBoolean("ok", false)) {
          Diag.info("Infer", "完成 " + model + " " + scale + "x");
        } else if (ncnnCancelled) {
          Diag.info("Infer", "已取消 " + model + " " + scale + "x");
        } else {
          Diag.error("Infer", "失败 " + model + " " + scale + "x: "
              + o.optString("error", "?"), null);
        }
        ncnnPush("window.__wowNcnnDone&&window.__wowNcnnDone()");
      } catch (Throwable e) {
        /* 取消触发的 IO 中断不算故障，记一行 INFO 就够，不打堆栈 */
        if (ncnnCancelled) {
          Diag.info("Infer", "已取消 " + model + " " + scale + "x");
        } else {
          Diag.error("Infer", "异常 " + model + " " + scale + "x: " + e.getMessage(), e);
        }
        try {
          JSONObject o = new JSONObject();
          o.put("ok", false);
          o.put("error", ncnnCancelled ? "cancelled"
              : (e.getMessage() == null ? "ncnn throw" : e.getMessage()));
          ncnnResultJson = o.toString();
        } catch (Throwable ignore) {
          ncnnResultJson = ncnnCancelled
              ? "{\"ok\":false,\"error\":\"cancelled\"}"
              : "{\"ok\":false,\"error\":\"ncnn throw\"}";
        }
        ncnnPush("window.__wowNcnnDone&&window.__wowNcnnDone()");
      } finally {
        /* 结果被取走后 busy 可能已经放行下一轮。旧线程收尾时不能直接把
           ncnnProc 清成 null（会让新任务取消失效），也不能在清临时文件期间
           就放开 running（新任务会撞上同一批 mid*.png）。都放到最后。 */
        if (ncnnProc == ownProc) ncnnProc = null;
        if (inFile != null) inFile.delete();
        if (outFile != null) outFile.delete();
        File d2 = (inFile != null) ? inFile.getParentFile() : null;
        File[] leftovers = (d2 != null) ? d2.listFiles() : null;
        if (leftovers != null) {
          for (File f : leftovers) {
            if (f.getName().startsWith("mid")) f.delete();
          }
        }
        ncnnRunning = false;
      }
    }

    /* ── 历史记录 ─────────────────────────────────────────
       每张算完的图存进应用私有目录：全图一份 + 300px 缩略图一份，
       索引写在 index.json。条数与总字节都封顶，超出按时间删最旧的，
       免得算了几十张大图把手机塞满。缩略图随列表一起回传（data URL），
       页面拿到就能铺网格，不用一张一张再问原生要。 */

    private static final int HIST_MAX = 30;
    private static final long HIST_MAX_BYTES = 200L * 1024 * 1024;

    private File histDir() {
      File d = new File(getFilesDir(), "history");
      if (!d.isDirectory()) d.mkdirs();
      return d;
    }

    private synchronized org.json.JSONArray histIndex() {
      try {
        File f = new File(histDir(), "index.json");
        if (!f.exists()) return new org.json.JSONArray();
        return new org.json.JSONArray(readText(f));
      } catch (Throwable e) {
        return new org.json.JSONArray();
      }
    }

    private synchronized void histWrite(org.json.JSONArray a) {
      FileOutputStream fo = null;
      try {
        fo = new FileOutputStream(new File(histDir(), "index.json"));
        fo.write(a.toString().getBytes("UTF-8"));
      } catch (Throwable ignore) {
      } finally {
        if (fo != null) try { fo.close(); } catch (IOException ignore) {}
      }
    }

    /* 空 id 会让 startsWith 恒真，把 index.json 一起删掉，必须挡住 */
    private void histDropFiles(String id) {
      if (id == null || id.isEmpty()) return;
      File dir = histDir();
      File[] fs = dir.listFiles();
      if (fs == null) return;
      String a = id + ".";
      String b = id + "-t.";
      for (File f : fs) {
        String n = f.getName();
        if (n.startsWith(a) || n.startsWith(b)) f.delete();
      }
    }

    /* 一次 read 不保证读满，大图会截断成坏图，这里读到 EOF 为止 */
    private byte[] readAll(File f) {
      FileInputStream fi = null;
      try {
        fi = new FileInputStream(f);
        long len = f.length();
        if (len <= 0 || len > 512L * 1024 * 1024) return null;
        byte[] out = new byte[(int) len];
        int off = 0;
        while (off < out.length) {
          int n = fi.read(out, off, out.length - off);
          if (n <= 0) break;
          off += n;
        }
        if (off == out.length) return out;
        byte[] cut = new byte[off];
        System.arraycopy(out, 0, cut, 0, off);
        return cut;
      } catch (Throwable e) {
        return null;
      } finally {
        if (fi != null) try { fi.close(); } catch (IOException ignore) {}
      }
    }

    /* 按条数与总字节裁剪，从末尾（最旧）开始删 */
    private void histTrim(org.json.JSONArray a) {
      long total = 0;
      for (int i = 0; i < a.length(); i++) total += a.optJSONObject(i) == null ? 0 : a.optJSONObject(i).optLong("bytes", 0);
      int i = a.length() - 1;
      while (i >= 0 && (a.length() > HIST_MAX || total > HIST_MAX_BYTES)) {
        org.json.JSONObject o = a.optJSONObject(i);
        if (o != null) {
          total -= o.optLong("bytes", 0);
          histDropFiles(o.optString("id", ""));
        }
        a.remove(i);
        i--;
      }
    }

    private void makeThumb(byte[] src, File out) {
      Bitmap bm = null, small = null;
      FileOutputStream fo = null;
      try {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(src, 0, src.length, o);
        int w = o.outWidth, h = o.outHeight;
        if (w <= 0 || h <= 0) return;
        int sample = 1;
        while (w / (sample * 2) >= 300 && h / (sample * 2) >= 300) sample *= 2;
        o.inJustDecodeBounds = false;
        o.inSampleSize = sample;
        bm = BitmapFactory.decodeByteArray(src, 0, src.length, o);
        if (bm == null) return;
        int tw = 300, th = Math.max(1, Math.round(bm.getHeight() * 300f / bm.getWidth()));
        if (bm.getWidth() <= 300) { tw = bm.getWidth(); th = bm.getHeight(); }
        small = Bitmap.createScaledBitmap(bm, tw, th, true);
        fo = new FileOutputStream(out);
        small.compress(Bitmap.CompressFormat.WEBP, 72, fo);
      } catch (Throwable ignore) {
      } finally {
        if (fo != null) try { fo.close(); } catch (IOException ignore) {}
        if (small != null && small != bm) small.recycle();
        if (bm != null) bm.recycle();
      }
    }

    @JavascriptInterface
    public String historySave(String dataUrl, String metaJson) {
      try {
        int comma = dataUrl == null ? -1 : dataUrl.indexOf(',');
        if (comma < 0) return "";
        String head = dataUrl.substring(0, comma);
        boolean webp = head.indexOf("image/webp") >= 0;
        String mime = webp ? "image/webp" : "image/png";
        String ext = webp ? "webp" : "png";
        byte[] bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
        if (bytes.length < 64) return "";

        File dir = histDir();
        String base = "h" + System.currentTimeMillis();
        String id = base;
        for (int k = 2; new File(dir, id + "." + ext).exists(); k++) id = base + "-" + k;
        FileOutputStream fo = new FileOutputStream(new File(dir, id + "." + ext));
        fo.write(bytes);
        fo.close();
        makeThumb(bytes, new File(dir, id + "-t.webp"));

        JSONObject m = new JSONObject(metaJson == null || metaJson.isEmpty() ? "{}" : metaJson);
        JSONObject item = new JSONObject();
        item.put("id", id);
        item.put("ts", System.currentTimeMillis());
        item.put("model", m.optString("model", ""));
        item.put("scale", m.optInt("scale", 2));
        item.put("w", m.optInt("w", 0));
        item.put("h", m.optInt("h", 0));
        item.put("ow", m.optInt("ow", 0));
        item.put("oh", m.optInt("oh", 0));
        item.put("name", m.optString("name", "upscaled"));
        item.put("bytes", bytes.length);
        item.put("mime", mime);
        item.put("ext", ext);

        org.json.JSONArray a = histIndex();
        org.json.JSONArray b = new org.json.JSONArray();
        b.put(item);
        for (int i = 0; i < a.length(); i++) b.put(a.get(i));
        histTrim(b);
        histWrite(b);
        return id;
      } catch (Throwable e) {
        return "";
      }
    }

    /* 列表：元数据 + 缩略图 data URL，按时间新到旧 */
    @JavascriptInterface
    public String historyList() {
      org.json.JSONArray out = new org.json.JSONArray();
      org.json.JSONArray a = histIndex();
      File dir = histDir();
      for (int i = 0; i < a.length(); i++) {
        JSONObject o = a.optJSONObject(i);
        if (o == null) continue;
        try {
          JSONObject c = new JSONObject(o.toString());
          File t = new File(dir, o.optString("id") + "-t.webp");
          if (t.exists()) {
            byte[] tb = readAll(t);
            if (tb != null && tb.length > 0) {
              c.put("thumb", "data:image/webp;base64,"
                  + Base64.encodeToString(tb, Base64.NO_WRAP));
            }
          }
          out.put(c);
        } catch (Throwable ignore) {
        }
      }
      return out.toString();
    }

    /* 全图：点开大图时才取，避免列表一次搬几十兆 */
    @JavascriptInterface
    public String historyLoad(String id) {
      try {
        org.json.JSONArray a = histIndex();
        for (int i = 0; i < a.length(); i++) {
          JSONObject o = a.optJSONObject(i);
          if (o == null || !id.equals(o.optString("id"))) continue;
          File f = new File(histDir(), id + "." + o.optString("ext", "png"));
          if (!f.exists()) return "";
          byte[] b = readAll(f);
          if (b == null || b.length == 0) return "";
          return "data:" + o.optString("mime", "image/png") + ";base64,"
              + Base64.encodeToString(b, Base64.NO_WRAP);
        }
      } catch (Throwable ignore) {
      }
      return "";
    }

    @JavascriptInterface
    public boolean historyDelete(String id) {
      try {
        org.json.JSONArray a = histIndex();
        org.json.JSONArray b = new org.json.JSONArray();
        for (int i = 0; i < a.length(); i++) {
          JSONObject o = a.optJSONObject(i);
          if (o == null || id.equals(o.optString("id"))) continue;
          b.put(o);
        }
        histWrite(b);
        histDropFiles(id);
        return true;
      } catch (Throwable e) {
        return false;
      }
    }

    @JavascriptInterface
    public int historyClear() {
      try {
        org.json.JSONArray a = histIndex();
        int n = a.length();
        for (int i = 0; i < n; i++) {
          JSONObject o = a.optJSONObject(i);
          if (o != null) histDropFiles(o.optString("id", ""));
        }
        histWrite(new org.json.JSONArray());
        File[] fs = histDir().listFiles();
        if (fs != null) for (File f : fs) if (!"index.json".equals(f.getName())) f.delete();
        return n;
      } catch (Throwable e) {
        return 0;
      }
    }

    @JavascriptInterface
    public void saveDataUrl(final String dataUrl, final String name) {
      new Thread(new Runnable() {
        @Override
        public void run() {
          final String msg = save(dataUrl, name);
          if (msg != null && msg.contains("失败")) {
            Diag.error("Save", msg, null);
          } else {
            Diag.info("Save", String.valueOf(msg));
          }
          runOnUiThread(new Runnable() {
            @Override
            public void run() {
              Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show();
            }
          });
        }
      }).start();
    }

    /* 设置里切深/浅色时调用：状态栏、导航栏、WebView 底色跟页面一起变。
       跟随系统时页面也会调这里，所以不依赖 Activity 重建。 */
    @JavascriptInterface
    public void setNight(final boolean night) {
      runOnUiThread(new Runnable() {
        @Override
        public void run() {
          applyBars(night);
        }
      });
    }

    /* 保存目录
       默认写「下载/Wow画质提升」；可以用 SAF 指定一个目录，权限持久化，
       重启后仍然有效。设置页的小字显示的就是文件管理里那一层目录。 */

    @JavascriptInterface
    public String getSaveDir() {
      JSONObject o = new JSONObject();
      try {
        String uri = prefs().getString(K_DIR, "");
        boolean custom = uri != null && !uri.isEmpty();
        o.put("custom", custom);
        o.put("label", custom ? treeLabel(Uri.parse(uri)) : SAVE_LABEL);
      } catch (Exception ignore) {
      }
      return o.toString();
    }

    @JavascriptInterface
    public String pickSaveDir() {
      try {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
            | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(i, REQ_DIR);
        return "opened";
      } catch (Exception e) {
        return "打不开目录选择器：" + e.getMessage();
      }
    }

    @JavascriptInterface
    public void resetSaveDir() {
      String old = prefs().getString(K_DIR, "");
      if (old != null && !old.isEmpty()) {
        try {
          getContentResolver().releasePersistableUriPermission(Uri.parse(old),
              Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (Exception ignore) {
        }
      }
      prefs().edit().remove(K_DIR).apply();
    }

    /* 设置里「GitHub 仓库」：交给系统浏览器打开，不在 WebView 里跳走。
       只放行 https，避免把 file:// 或 intent:// 这类地址递进浏览器。 */

    @JavascriptInterface
    public String openUrl(String url) {
      try {
        Uri u = Uri.parse(url == null ? "" : url.trim());
        if (!"https".equalsIgnoreCase(u.getScheme())) return "只支持 https 链接";
        Intent i = new Intent(Intent.ACTION_VIEW, u);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(i);
        return "ok";
      } catch (Exception e) {
        return "打不开浏览器：" + e.getMessage();
      }
    }

    /* 支持开发的收款码
       随包放在 assets/support/wechat.png。这里直接读那份资源写进相册，不经过页面：
       省一次 base64 编解码，也避免重新压缩把码糊掉。
       Android 10 起写 MediaStore 的 Pictures 集合，目录由系统建；
       26-28 没有免权限的公共图片目录，落到应用自己的外部图片目录。 */
    @JavascriptInterface
    public String saveSupportQr() {
      InputStream in = null;
      try {
        in = getAssets().open("support/wechat.png");
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[16 * 1024];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        byte[] bytes = bos.toByteArray();

        String fileName = "wow-wechat-qr-" + System.currentTimeMillis() + ".png";
        if (Build.VERSION.SDK_INT >= 29) {
          ContentValues cv = new ContentValues();
          cv.put(MediaStore.Images.Media.DISPLAY_NAME, fileName);
          cv.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
          cv.put(MediaStore.Images.Media.RELATIVE_PATH,
              Environment.DIRECTORY_PICTURES + "/" + SAVE_SUB);
          Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
          if (uri == null) return "保存失败：系统没有给相册写权限";
          OutputStream os = getContentResolver().openOutputStream(uri);
          if (os == null) return "保存失败：无法写入相册";
          os.write(bytes);
          os.close();
          return "已保存到相册：图片/" + SAVE_SUB;
        }

        File base = getExternalFilesDir(Environment.DIRECTORY_PICTURES);
        if (base == null) return "保存失败：找不到可写目录";
        File dir = new File(base, SAVE_SUB);
        if (!dir.exists() && !dir.mkdirs()) return "保存失败：建不了目录";
        File f = new File(dir, fileName);
        FileOutputStream fo = new FileOutputStream(f);
        fo.write(bytes);
        fo.close();
        return "已保存：" + f.getAbsolutePath();
      } catch (Exception e) {
        return "保存失败：" + e.getMessage();
      } finally {
        try {
          if (in != null) in.close();
        } catch (Exception ignore) {
        }
      }
    }

    /* 通知栏进度
       返回值给页面判断：on / off / denied / unsupported。
       Android 13 起要先拿到 POST_NOTIFICATIONS，没给就弹系统授权框。 */

    private boolean canNotify() {
      if (Build.VERSION.SDK_INT < 33) return true;
      return checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
          == PackageManager.PERMISSION_GRANTED;
    }

    private void ensureChannel() {
      if (Build.VERSION.SDK_INT < 26) return;
      NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
      if (nm == null) return;
      /* 两条通知分渠道：进度这条必须安静（每秒刷一次，响了没法用），
         完成那条要能出声、能弹横幅，所以走 HIGH 并把声音和震动显式写上 */
      if (nm.getNotificationChannel(CH_PROGRESS) == null) {
        NotificationChannel ch = new NotificationChannel(CH_PROGRESS, "增强进度",
            NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        ch.enableVibration(false);
        ch.setSound(null, null);
        nm.createNotificationChannel(ch);
      }
      if (nm.getNotificationChannel(CH_DONE) == null) {
        NotificationChannel ch = new NotificationChannel(CH_DONE, "增强完成",
            NotificationManager.IMPORTANCE_HIGH);
        ch.setShowBadge(true);
        ch.enableVibration(true);
        ch.setVibrationPattern(new long[] { 0, 180, 120, 180 });
        AudioAttributes attrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        ch.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION), attrs);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ch);
      }
      /* 旧渠道留着会在系统设置里多出一个同样的「增强完成」，顺手清掉 */
      if (nm.getNotificationChannel(CH_DONE_OLD) != null) {
        nm.deleteNotificationChannel(CH_DONE_OLD);
      }
    }

    @JavascriptInterface
    public boolean getNotify() {
      return prefs().getBoolean(K_NOTIF, false);
    }

    @JavascriptInterface
    public String setNotify(boolean on) {
      if (!on) {
        prefs().edit().putBoolean(K_NOTIF, false).apply();
        cancelNotif();
        return "off";
      }
      prefs().edit().putBoolean(K_NOTIF, true).apply();
      if (!canNotify()) {
        if (Build.VERSION.SDK_INT >= 33) {
          runOnUiThread(new Runnable() {
            @Override
            public void run() {
              requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIF);
            }
          });
        }
        return "denied";
      }
      return "on";
    }

    private void cancelNotif() {
      try {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        /* 进度与完成两条一起收：关掉开关后，通知栏不该还留着「画质提升完成」 */
        if (nm != null) {
          nm.cancel(NID_PROGRESS);
          nm.cancel(NID_DONE);
        }
      } catch (Throwable ignore) {
      }
    }

    /* 锁屏保活：开关存本机，锁由 Activity 持有，关掉时立刻还回去。
       开启时如果还没有「忽略电池优化」豁免，跳系统页让用户点允许；
       点了不允许直接返回，onResume 会把开关和锁一起撤销（见 checkKeepExempt）。 */
    @JavascriptInterface
    public boolean getKeepAwake() {
      return prefs().getBoolean(K_KEEP, false);
    }

    @JavascriptInterface
    public String setKeepAwake(boolean on) {
      prefs().edit().putBoolean(K_KEEP, on).apply();
      applyKeepAwake();
      if (on) {
        askBatteryExempt();
      } else {
        keepAwaiting = false;
        keepLeft = false;
      }
      return on ? "on" : "off";
    }

    /* 主题色：动态色彩走系统从壁纸生成的那整套色板（Android 12 起），
       关掉回默认蓝。12 以下没有这套调色板，直接告诉页面不支持，页面把开关置灰。 */
    @JavascriptInterface
    public String getThemeColor() {
      JSONObject o = new JSONObject();
      try {
        boolean supported = Build.VERSION.SDK_INT >= 31;
        boolean on = supported && prefs().getBoolean(K_TONE, true);
        o.put("supported", supported);
        o.put("dynamic", on);
        o.put("accent", on ? systemAccent() : DEFAULT_ACCENT);
        /* 深浅两套一起给：页面切外观时直接从缓存里换，不用再问一次原生 */
        if (on) {
          o.put("light", palette(false));
          o.put("dark", palette(true));
        }
      } catch (Exception ignore) {
      }
      return o.toString();
    }

    @JavascriptInterface
    public String setDynamicColor(boolean on) {
      if (Build.VERSION.SDK_INT < 31) return "unsupported";
      prefs().edit().putBoolean(K_TONE, on).apply();
      return on ? systemAccent() : DEFAULT_ACCENT;
    }

    /* 整套 Material 配色
       照 YunX 的 dynamicLightColorScheme / dynamicDarkColorScheme：读系统按壁纸
       生成的色板（system_accent1/2/3、system_neutral1/2），按 Material 3 的
       tone 档位取色 —— primary 浅色 tone40 / 深色 tone80，容器 90/30，描边 50/60。

       档位后缀各机型不统一：AOSP 里 system_accent1_100 是 tone10（深）、
       _1000 是 tone100（白），部分 ROM 正好反过来（实测 ColorOS 上 _100 是浅、
       _1000 是黑）。所以不按名字拼档位，而是把该色族读得到的档全取出来，
       按实际亮度挑最接近目标 tone 的那一档。换机型、换壁纸都只跟颜色本身有关。 */
    private JSONObject palette(boolean dark) throws Exception {
      JSONObject p = new JSONObject();
      p.put("primary", tone("system_accent1", dark ? 80 : 40, DEFAULT_ACCENT));
      p.put("onPrimary", tone("system_accent1", dark ? 20 : 100, dark ? "#201A00" : "#FFFFFF"));
      p.put("primaryContainer", tone("system_accent1", dark ? 30 : 90, "#DCE3FF"));
      p.put("onPrimaryContainer", tone("system_accent1", dark ? 90 : 10, "#00174B"));
      p.put("secondary", tone("system_accent2", dark ? 80 : 40, "#5A5D72"));
      p.put("onSecondary", tone("system_accent2", dark ? 20 : 100, "#FFFFFF"));
      p.put("tertiary", tone("system_accent3", dark ? 80 : 40, "#75546E"));
      p.put("background", tone("system_neutral1", dark ? 6 : 98, dark ? "#111318" : "#FDFBFF"));
      p.put("onBackground", tone("system_neutral1", dark ? 90 : 10, dark ? "#E2E2E9" : "#1A1C1F"));
      p.put("surfaceVariant", tone("system_neutral2", dark ? 30 : 90, dark ? "#44474F" : "#E2E2EC"));
      p.put("onSurfaceVariant", tone("system_neutral2", dark ? 80 : 30, dark ? "#C4C6D0" : "#45464F"));
      p.put("outline", tone("system_neutral2", dark ? 60 : 50, dark ? "#8E9099" : "#75777F"));
      p.put("outlineVariant", tone("system_neutral2", dark ? 30 : 80, dark ? "#44474F" : "#C5C6D0"));
      p.put("error", dark ? "#F2B8B5" : "#B3261E");
      return p;
    }

    /* 系统色板的档位后缀，机型之间存在的档位不完全一样，读不到的跳过 */
    private static final int[] TONES = {0, 10, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000};

    /* 在某个色族里挑亮度最接近 targetTone 的一档 */
    private String tone(String family, int targetTone, String fallback) {
      int best = -1;
      double bestDiff = Double.MAX_VALUE;
      for (int t : TONES) {
        int c = sys(family + "_" + t);
        if (c == -1) continue;
        double d = Math.abs(lum(c) * 100 - targetTone);
        if (d < bestDiff) {
          bestDiff = d;
          best = c;
        }
      }
      return best == -1 ? fallback : String.format("#%06X", 0xFFFFFF & best);
    }

    /* 感知亮度 0..1，只用来看这一档偏深还是偏浅 */
    private static double lum(int c) {
      int r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
      return (0.299 * r + 0.587 * g + 0.114 * b) / 255.0;
    }

    /* 读一档系统色，没有这一档返回 -1（黑色是 0xFF000000，不能用 0 判空） */
    private int sys(String name) {
      try {
        int id = getResources().getIdentifier(name, "color", "android");
        if (id == 0) return -1;
        return getResources().getColor(id, getTheme());
      } catch (Throwable e) {
        return -1;
      }
    }

    /* pct < 0 表示收掉通知；0 表示开始（不确定进度），1..99 是百分比 */
    @JavascriptInterface
    public void notifyProgress(final int pct, final String title) {
      if (!prefs().getBoolean(K_NOTIF, false)) return;
      if (pct < 0) { cancelNotif(); return; }
      if (!canNotify()) return;
      runOnUiThread(new Runnable() {
        @Override
        public void run() {
          try {
            ensureChannel();
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            Intent open = new Intent(MainActivity.this, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent pi = PendingIntent.getActivity(MainActivity.this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(MainActivity.this, CH_PROGRESS)
                : new Notification.Builder(MainActivity.this);
            b.setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle(title == null || title.isEmpty() ? "画质提升" : title)
                .setContentIntent(pi)
                .setOngoing(pct < 100)
                .setOnlyAlertOnce(true);
            if (pct <= 0) {
              b.setContentText("正在计算…").setProgress(0, 0, true);
            } else {
              b.setContentText("已完成 " + pct + "%").setProgress(100, pct, false);
            }
            nm.notify(NID_PROGRESS, b.build());
          } catch (Throwable ignore) {
          }
        }
      });
    }

    /* 出图之后单独弹一条完成通知：进度那条停在 100% 只是收尾，
       真正「好了」要让用户在别的界面也收到。换新 id 才能重新提示一次。 */
    @JavascriptInterface
    public void notifyDone() {
      if (!prefs().getBoolean(K_NOTIF, false)) return;
      if (!canNotify()) return;
      runOnUiThread(new Runnable() {
        @Override
        public void run() {
          try {
            ensureChannel();
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            nm.cancel(NID_PROGRESS);
            Intent open = new Intent(MainActivity.this, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent pi = PendingIntent.getActivity(MainActivity.this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(MainActivity.this, CH_DONE)
                : new Notification.Builder(MainActivity.this);
            b.setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("画质提升完成")
                .setContentText("点击查看结果")
                .setContentIntent(pi)
                .setAutoCancel(true)
                .setOnlyAlertOnce(false)
                .setWhen(System.currentTimeMillis());
            if (Build.VERSION.SDK_INT < 26) {
              /* 8.0 以下没有渠道，声音和震动只能挂在通知上 */
              b.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION));
              b.setVibrate(new long[] { 0, 180, 120, 180 });
            }
            /* 同一个 id 连发两次，系统会当成内容更新静默处理，先收掉再发才能再提示一次 */
            nm.cancel(NID_DONE);
            nm.notify(NID_DONE, b.build());
          } catch (Throwable ignore) {
          }
        }
      });
    }

    /* 计算期间给窗口加 FLAG_KEEP_SCREEN_ON：
       熄屏后系统会把页面冻住，推理停摆，表现就是「进度条不动、特别慢」。 */
    @JavascriptInterface
    public void setBusy(final boolean on) {
      runOnUiThread(new Runnable() {
        @Override
        public void run() {
          if (on) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
          } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
          }
        }
      });
    }

    @JavascriptInterface
    public long cacheSize() {
      return measureCache();
    }

    /* 检查更新确认「已经是最新版」之后，把下载过的安装包删掉：
       安装器已经用完，留在 cache/update 里只是白占十几 MB（这里在界面上看不到，
       只有「清除缓存」才清得到）。下载失败留下的残包也一并清掉。
       返回本次释放的字节数，没有文件就是 0。 */
    @JavascriptInterface
    public long cleanUpdate() {
      File dir = new File(getCacheDir(), "update");
      if (!dir.isDirectory()) return 0;
      long before = dirSize(dir);
      clearDir(dir);
      return Math.max(0, before - dirSize(dir));
    }

    /* 设置里「清除旧版安装包」用的：只删版本号不高于当前已装版本的包。
       比当前版本新的包可能还等着装，不能碰。 */
    @JavascriptInterface
    public String clearOldApks() {
      return pruneOldApks().toString();
    }

    /* 页面右侧那行小字要显示还剩多少，返回字节数 */
    @JavascriptInterface
    public long apkLeftover() {
      long n = 0;
      File dir = new File(getCacheDir(), "update");
      File[] fs = dir.listFiles();
      if (fs == null) return 0;
      int local = localVersionCode();
      for (File f : fs) {
        if (!f.isFile()) continue;
        if (!f.getName().toLowerCase().endsWith(".apk")) continue;
        if (apkCodeOf(f) <= local) n += f.length();
      }
      return n;
    }

    /* 系统当前是不是深色。页面的「跟随系统」必须问这里，不能靠
       prefers-color-scheme：WebView 的媒体查询受 App 主题影响，
       系统明明没开深色也可能报 dark（上一版就是这么误判的）。 */
    @JavascriptInterface
    public boolean isSystemDark() {
      return (getResources().getConfiguration().uiMode
          & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    /* 系统语言标签（zh-CN / zh-TW / en / ja …），给设置里的「跟随系统」用。
       Locale 在 API 17+ 都有 toLanguageTag；老设备退回 language + country 拼。 */
    @JavascriptInterface
    public String getSystemLang() {
      try {
        java.util.Locale loc = getResources().getConfiguration().locale;
        if (loc == null) loc = java.util.Locale.getDefault();
        String tag = loc.toLanguageTag();
        return tag == null ? "zh-CN" : tag;
      } catch (Throwable e) {
        return "zh-CN";
      }
    }

    /* 返回本次清掉的字节数。WebView.clearCache 只能在 UI 线程调，
       所以下派到主线程再等它一下；JS 跑在 WebView 的脚本线程，不会卡界面。
       只清缓存目录和 HTTP/代码缓存，localStorage 里的设置项与页面历史都留下。 */
    @JavascriptInterface
    public long clearCache() {
      final long before = measureCache();
      final WebView wv = web;
      final CountDownLatch lock = new CountDownLatch(1);
      runOnUiThread(new Runnable() {
        @Override
        public void run() {
          try {
            if (wv != null) wv.clearCache(true);
          } catch (Throwable ignore) {
            /* WebView 已经销毁也无所谓，下面照删目录 */
          } finally {
            lock.countDown();
          }
        }
      });
      try {
        lock.await(1500, TimeUnit.MILLISECONDS);
      } catch (InterruptedException ignore) {
      }
      wipeCacheDirs();
      return Math.max(0, before - measureCache());
    }

    /* 当前版本，设置页先拿它填右侧文字 */
    @JavascriptInterface
    public String appInfo() {
      JSONObject o = new JSONObject();
      try {
        o.put("versionName", localVersionName());
        o.put("versionCode", localVersionCode());
      } catch (Exception ignore) {
      }
      return o.toString();
    }

    /* 诊断日志
       页面只负责展示与点击，报告的拼装、脱敏、落盘、分享都在原生做：
       环境信息只有原生拿得到，日志文件也只有原生能读。 */
    @JavascriptInterface
    public String diagReport(String extra) {
      return Diag.buildReport(MainActivity.this, extra);
    }

    @JavascriptInterface
    public String diagEntries(int limit) {
      return Diag.entriesJson(MainActivity.this, limit);
    }

    @JavascriptInterface
    public int diagCount() {
      return Diag.countErrors(MainActivity.this);
    }

    @JavascriptInterface
    public String feedbackUrl(String extra) {
      return Diag.feedbackUrl(MainActivity.this, extra);
    }

    @JavascriptInterface
    public void diagCopy(final String extra) {
      final String text = Diag.buildReport(MainActivity.this, extra);
      runOnUiThread(new Runnable() {
        @Override
        public void run() {
          android.content.ClipboardManager cm = (android.content.ClipboardManager)
              MainActivity.this.getSystemService(CLIPBOARD_SERVICE);
          if (cm == null) {
            Toast.makeText(MainActivity.this, "当前系统不支持剪贴板", Toast.LENGTH_SHORT).show();
            return;
          }
          cm.setPrimaryClip(android.content.ClipData.newPlainText("Wow 诊断日志", text));
          Toast.makeText(MainActivity.this, "已复制完整诊断报告", Toast.LENGTH_SHORT).show();
        }
      });
    }

    @JavascriptInterface
    public void diagExport(final String extra) {
      new Thread(new Runnable() {
        @Override
        public void run() {
          String msg;
          try {
            msg = Diag.saveReport(MainActivity.this,
                Diag.buildReport(MainActivity.this, extra));
          } catch (Throwable e) {
            msg = "导出失败：" + e.getMessage();
          }
          final String out = msg;
          runOnUiThread(new Runnable() {
            @Override
            public void run() {
              Toast.makeText(MainActivity.this, out, Toast.LENGTH_LONG).show();
            }
          });
        }
      }).start();
    }

    @JavascriptInterface
    public void diagShare(final String extra) {
      try {
        startActivity(Diag.shareIntent(MainActivity.this,
            Diag.buildReport(MainActivity.this, extra)));
      } catch (Throwable e) {
        Toast.makeText(MainActivity.this, "分享失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
      }
    }

    @JavascriptInterface
    public void diagClear() {
      Diag.clear(MainActivity.this);
    }

    @JavascriptInterface
    public boolean getAutoUpdate() {
      return Diag.autoCheck(MainActivity.this);
    }

    @JavascriptInterface
    public void setAutoUpdate(boolean on) {
      Diag.setAutoCheck(MainActivity.this, on);
      Diag.info("Update", "启动时自动检查更新=" + (on ? "开" : "关"));
    }

    /* 装完新版是否自动清旧安装包。默认开 */
    @JavascriptInterface
    public boolean getAutoCleanApk() {
      return Diag.autoCleanApk(MainActivity.this);
    }

    @JavascriptInterface
    public void setAutoCleanApk(boolean on) {
      Diag.setAutoCleanApk(MainActivity.this, on);
      Diag.info("Update", "清除旧版安装包=" + (on ? "开" : "关"));
    }

    /* 应用级通知级别被系统设成「默认」时，渠道里写的 HIGH 会被压回 DEFAULT，
       横幅和提示音都没了。这个值只有系统设置能改，页面那边摆个入口跳过去。 */
    @JavascriptInterface
    public void openNotifySettings() {
      runOnUiThread(new Runnable() {
        @Override
        public void run() {
          try {
            Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            i.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
            startActivity(i);
          } catch (Throwable e) {
            try {
              Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
              i.setData(Uri.parse("package:" + getPackageName()));
              startActivity(i);
            } catch (Throwable ignore) {
            }
          }
        }
      });
    }

    /* 拉清单比版本号；结果统一走 window.__wowUpdate(type, data) 回页面 */
    @JavascriptInterface
    public void checkUpdate() {
      checkUpdate(false);
    }

    /* 页面把来源（启动自动 / 手动点击）传进来，回传时原样带回。
       前端据此决定是否提示「已是最新」——来源跟着请求走，不会因页面里的
       可变标志被别的事件提前清掉而误判。无参版本留给旧页面调用。 */
    @JavascriptInterface
    public void checkUpdate(final boolean auto) {
      /* 快速双击会起两个网络线程、两次 emit("check")；拿不到标志就直接丢掉。
         拿到的一方在 finally 里释放，失败路径也不会把标志永久卡住。 */
      if (!updateChecking.compareAndSet(false, true)) {
        Diag.warn("Update", "已有检查在进行，忽略重复调用", null);
        return;
      }
      new Thread(new Runnable() {
        @Override
        public void run() {
          try {
            Diag.info("Update", "开始检查更新");
            JSONObject m = fetchJson(UPDATE_MANIFEST);
            int remote = m.optInt("versionCode", 0);
            int local = localVersionCode();
            JSONObject d = new JSONObject();
            d.put("auto", auto);
            d.put("hasUpdate", remote > local);
            d.put("versionName", m.optString("versionName", ""));
            d.put("versionCode", remote);
            d.put("size", m.optLong("size", 0));
            d.put("sha256", m.optString("sha256", ""));
            d.put("url", m.optString("url", ""));
            /* GitHub Release 的 APK 地址，两个镜像源都下不动时的第三备 */
            d.put("ghUrl", m.optString("ghUrl", ""));
            d.put("notes", m.optString("notes", ""));
            /* 更新日志正文（Release body 原文 Markdown）。前端优先渲染这个字段，
               漏传就会退回 notes 那句一行摘要，弹窗看起来和发行说明对不上 */
            d.put("changelog", m.optString("changelog", ""));
            d.put("currentName", localVersionName());
            d.put("currentCode", local);
            Diag.info("Update", "远端 " + m.optString("versionName", "?") + " (" + remote
                + ")，本地 " + localVersionName() + " (" + local
                + ")，hasUpdate=" + (remote > local));
            emit("check", d);
            /* 有新版就顺手测一下三条下载线路，挑最快的排到前面。
               测速在后台并发跑，结果 emit("speed") 回页面；这条检查线程
               等它跑完才释放 updateChecking，期间重复点击会被挡掉。 */
            if (remote > local) {
              probeSources(m.optString("url", ""), m.optString("ghUrl", ""), remote);
            }
          } catch (Exception e) {
            Diag.error("Update", "检查更新失败: " + e.getMessage(), e);
            JSONObject ed = errOf("check", e);
            try { ed.put("auto", auto); } catch (Exception ignore) {}
            emit("error", ed);
          } finally {
            updateChecking.set(false);
          }
        }
      }).start();
    }

    /* 下载 → 校验 sha256 + 包内版本号 → 交给系统安装器。
       文件名带版本号、下载前清空目录：绝不让上一次留下的旧包被安装器捡走。
       （曾出现「提示 1.8 装完却是 1.5」，多半就是固定文件名 + 安装器复用旧文件） */
    @JavascriptInterface
    public void downloadUpdate(final String url, final String sha256, final long size,
                               final int expectCode, final String ghUrl) {
      new Thread(new Runnable() {
        @Override
        public void run() {
          File out = null;
          try {
            File dir = new File(getCacheDir(), "update");
            if (!dir.exists() && !dir.mkdirs()) throw new IOException("无法创建下载目录");
            File target = new File(dir, "wow-upscale-v" + expectCode + ".apk");
            /* 上次下好的包还在（安装器被取消、或者中途退出），校验通过就直接装，
               不要再清目录重下十几 MB */
            if (reusableApk(target, sha256, expectCode)) {
              Diag.info("Update", "复用已下载的 v" + expectCode + " 安装包");
              out = target;
              JSONObject d = new JSONObject();
              d.put("bytes", target.length());
              d.put("sha256", sha256Of(target));
              d.put("versionCode", expectCode);
              d.put("versionName", "");
              emit("downloaded", d);
              final File keep = target;
              runOnUiThread(new Runnable() {
                @Override
                public void run() {
                  installApk(keep);
                }
              });
              return;
            }
            Diag.info("Update", "开始下载 v" + expectCode + "，预期 " + size + "B");
            clearDir(dir);
            out = target;
            /* 三条下载地址依次试：先按测速排序，没测速结果就退回
               镜像 → GitHub Release → 代理加速。每条失败都清掉半截包再试下一条，
               全失败才把最后一个异常抛出去。测速只影响先后顺序，不删线路。 */
            ArrayList<String> sources = rankedSources(expectCode, url, ghUrl);
            long got = -1;
            Exception last = null;
            for (String u : sources) {
              try {
                got = download(resolveUrl(u), out, size);
                Diag.info("Update", "下载成功，来源: " + u);
                break;
              } catch (Exception e) {
                last = e;
                Diag.warn("Update", "下载源失败，换下一个: " + u + " -> " + e.getMessage(), null);
                if (out.exists() && !out.delete()) Diag.warn("Update", "半截包删除失败", null);
              }
            }
            if (got < 0) throw (last != null) ? last : new IOException("没有可用的下载地址");
            String actual = sha256Of(out);
            if (sha256 != null && sha256.length() >= 32
                && !sha256.equalsIgnoreCase(actual)) {
              out.delete();
              throw new IOException("安装包校验不通过，已删除");
            }
            /* 落盘的是哪个版本，就绝不让别的版本进安装器 */
            PackageInfo ap = getPackageManager().getPackageArchiveInfo(out.getAbsolutePath(), 0);
            if (ap == null) {
              out.delete();
              throw new IOException("安装包无法解析，已删除");
            }
            int apCode = Build.VERSION.SDK_INT >= 28
                ? (int) ap.getLongVersionCode() : ap.versionCode;
            if (!getPackageName().equals(ap.packageName) || (expectCode > 0 && apCode != expectCode)) {
              out.delete();
              throw new IOException("下载到的是 v" + ap.versionName + "（" + apCode
                  + "），不是要装的 v" + expectCode + "，已删除");
            }
            JSONObject d = new JSONObject();
            d.put("bytes", got);
            d.put("sha256", actual);
            d.put("versionCode", apCode);
            d.put("versionName", ap.versionName == null ? "" : ap.versionName);
            Diag.info("Update", "下载完成 " + got + "B，sha256=" + actual
                + "，包内版本 " + ap.versionName + " (" + apCode + ")");
            emit("downloaded", d);
            final File apk = out;
            runOnUiThread(new Runnable() {
              @Override
              public void run() {
                installApk(apk);
              }
            });
          } catch (Exception e) {
            if (out != null && out.exists()) out.delete();
            Diag.error("Update", "下载或安装失败: " + e.getMessage(), e);
            emit("error", errOf("download", e));
          }
        }
      }).start();
    }
  }

  /* 检查更新：网络 / 校验 / 安装 */

  /* 并发测速三条下载线路（镜像 / GitHub / GitHub 代理）：各取开头一小段，按吞吐排顺序。
     结果缓存给 downloadUpdate 用（只在同一版本号内有效），同时 emit("speed")
     把每条线路的情况回给页面。测速失败不挡下载：没有结果就退回清单原顺序。 */
  private void probeSources(String url, String ghUrl, int expectCode) {
    final String mirror = url;
    final String gh = (ghUrl == null || ghUrl.trim().isEmpty()) ? null : ghUrl.trim();

    final ArrayList<String> urls = new ArrayList<String>();
    final ArrayList<String> keys = new ArrayList<String>();
    if (mirror != null && !mirror.trim().isEmpty()) { urls.add(mirror); keys.add("mirror"); }
    if (gh != null) { urls.add(gh); keys.add("github"); }
    /* GitHub 代理加速：同一份 Release 资产换个入口，几个前缀同名同线。 */
    if (gh != null) {
      for (String p : GH_PROXIES) {
        String px = p + gh;
        if (!urls.contains(px)) { urls.add(px); keys.add("ghproxy"); }
      }
    }
    final int n = urls.size();
    if (n == 0) return;

    JSONObject testing = new JSONObject();
    try {
      testing.put("state", "testing");
      testing.put("versionCode", expectCode);
    } catch (Exception ignore) {}
    emit("speed", testing);

    final long[] bytes = new long[n];
    final long[] spent = new long[n];
    final boolean[] ok = new boolean[n];
    final CountDownLatch latch = new CountDownLatch(n);
    for (int i = 0; i < n; i++) {
      final int idx = i;
      final String target = urls.get(i);
      new Thread(new Runnable() {
        @Override
        public void run() {
          try {
            long[] r = probeOne(target);
            bytes[idx] = r[0];
            spent[idx] = r[1];
            ok[idx] = r[0] > 0 && r[1] > 0;
          } catch (Exception e) {
            ok[idx] = false;
            Diag.warn("Update", "测速失败 " + keys.get(idx) + ": " + e.getMessage(), null);
          } finally {
            latch.countDown();
          }
        }
      }).start();
    }
    try {
      latch.await(PROBE_TIMEOUT_MS + 2000, TimeUnit.MILLISECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }

    final long[] bps = new long[n];
    for (int i = 0; i < n; i++) {
      bps[i] = ok[i] ? Math.round(bytes[i] * 1000.0 / spent[i]) : 0;
    }
    Integer[] order = new Integer[n];
    for (int i = 0; i < n; i++) order[i] = i;
    Arrays.sort(order, new Comparator<Integer>() {
      @Override
      public int compare(Integer a, Integer b) {
        if (ok[a] != ok[b]) return ok[a] ? -1 : 1;
        if (bps[a] > bps[b]) return -1;
        if (bps[a] < bps[b]) return 1;
        return a - b;
      }
    });

    ArrayList<String> ranked = new ArrayList<String>();
    JSONArray lines = new JSONArray();
    for (int i = 0; i < n; i++) {
      int idx = order[i];
      ranked.add(urls.get(idx));
      JSONObject one = new JSONObject();
      try {
        one.put("key", keys.get(idx));
        one.put("ok", ok[idx]);
        one.put("bps", bps[idx]);
      } catch (Exception ignore) {
      }
      lines.put(one);
    }
    rankedSources = ranked.toArray(new String[n]);
    rankedCode = expectCode;

    JSONObject done = new JSONObject();
    try {
      done.put("state", "done");
      done.put("versionCode", expectCode);
      done.put("best", ok[order[0]] ? keys.get(order[0]) : "");
      done.put("lines", lines);
    } catch (Exception ignore) {
    }
    emit("speed", done);
    Diag.info("Update", "测速完成，最快线路: " + done.optString("best", "无"));
  }

  /* 取一个 URL 开头的一小段计时，返回 {拿到的字节数, 耗时毫秒}。
     服务器不认 Range 时会回 200 整包，这里读够一段就断开，不把整包拉下来。 */
  private long[] probeOne(String raw) throws IOException {
    URL u = resolveUrl(raw);
    HttpURLConnection c = (HttpURLConnection) u.openConnection();
    c.setConnectTimeout(PROBE_TIMEOUT_MS);
    c.setReadTimeout(PROBE_TIMEOUT_MS);
    c.setInstanceFollowRedirects(true);
    c.setRequestProperty("Range", "bytes=0-" + (PROBE_BYTES - 1));
    c.setRequestProperty("Accept-Encoding", "identity");
    c.setRequestProperty("Cache-Control", "no-cache");
    InputStream in = null;
    long t0 = System.currentTimeMillis();
    try {
      int code = c.getResponseCode();
      if (code != 200 && code != 206) throw new IOException("探测返回 HTTP " + code);
      in = new BufferedInputStream(c.getInputStream(), 32 * 1024);
      byte[] buf = new byte[32 * 1024];
      long got = 0;
      int r;
      while (got < PROBE_BYTES && (r = in.read(buf)) > 0) got += r;
      return new long[] { got, Math.max(1, System.currentTimeMillis() - t0) };
    } finally {
      if (in != null) try { in.close(); } catch (IOException ignore) {}
      c.disconnect();
    }
  }

  /* 下载线路顺序：优先用本次版本测速排好的结果；版本对不上或没测过，
     就退回清单原顺序（镜像 → GitHub Release → 代理加速）。 */
  private ArrayList<String> rankedSources(int expectCode, String url, String ghUrl) {
    ArrayList<String> fallback = new ArrayList<String>();
    if (url != null && !url.trim().isEmpty()) fallback.add(url);
    if (ghUrl != null && !ghUrl.trim().isEmpty() && !fallback.contains(ghUrl.trim())) {
      fallback.add(ghUrl.trim());
      for (String p : GH_PROXIES) {
        String px = p + ghUrl.trim();
        if (!fallback.contains(px)) fallback.add(px);
      }
    }
    if (rankedCode == expectCode && rankedSources != null && rankedSources.length > 0) {
      return new ArrayList<String>(Arrays.asList(rankedSources));
    }
    return fallback;
  }

  private void emit(String type, JSONObject data) {
    JSONObject o = new JSONObject();
    try {
      o.put("type", type);
      o.put("data", data);
    } catch (Exception ignore) {
    }
    /* JSON 本身就是合法的 JS 字面量，直接内联，不用再拼引号 */
    final String js = "window.__wowUpdate&&window.__wowUpdate(" + o + ");";
    runOnUiThread(new Runnable() {
      @Override
      public void run() {
        if (web != null) web.evaluateJavascript(js, null);
      }
    });
  }

  private static JSONObject errOf(String where, Exception e) {
    JSONObject o = new JSONObject();
    try {
      o.put("where", where);
      String m = e.getMessage();
      o.put("message", m == null || m.isEmpty() ? e.getClass().getSimpleName() : m);
    } catch (Exception ignore) {
    }
    return o;
  }

  private JSONObject fetchJson(String url) throws Exception {
    Exception last = null;
    /* 三条清单源依次试：镜像 → 代理上的 raw → raw 直连。任何一条读到就用，
       全挂了才把最后一个异常抛给界面。
       代理排在直连前面：境内 raw 直连常年被污染或整条不通，先试它等于每次
       都白等一个超时；代理前缀取 GH_PROXIES[0]，走的还是同一份文件。 */
    String[] sources = { url, UPDATE_MANIFEST_GH_PROXY, UPDATE_MANIFEST_GH };
    for (String u : sources) {
      if (u == null || u.trim().isEmpty()) continue;
      try {
        return fetchJsonOnce(u);
      } catch (Exception e) {
        last = e;
        Diag.warn("Update", "清单源失败，换下一个: " + u + " -> " + e.getMessage(), null);
      }
    }
    throw (last != null) ? last : new IOException("没有可用的更新清单源");
  }

  private JSONObject fetchJsonOnce(String url) throws Exception {
    URL u = new URL(url + (url.indexOf('?') >= 0 ? "&" : "?") + "v=" + System.currentTimeMillis());
    HttpURLConnection c = (HttpURLConnection) u.openConnection();
    c.setConnectTimeout(MANIFEST_TIMEOUT_MS);
    c.setReadTimeout(MANIFEST_TIMEOUT_MS);
    c.setInstanceFollowRedirects(true);
    c.setRequestProperty("Accept", "application/json");
    c.setRequestProperty("Cache-Control", "no-cache");
    InputStream in = null;
    try {
      int code = c.getResponseCode();
      if (code != 200) throw new IOException("清单返回 HTTP " + code);
      in = c.getInputStream();
      ByteArrayOutputStream bo = new ByteArrayOutputStream();
      byte[] buf = new byte[8192];
      int n;
      while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
      return new JSONObject(new String(bo.toByteArray(), "UTF-8"));
    } finally {
      if (in != null) try { in.close(); } catch (IOException ignore) {}
      c.disconnect();
    }
  }

  /* 相对路径按站点根解析，清单里写 /dl/xxx.apk 即可 */
  private static URL resolveUrl(String rel) throws IOException {
    if (rel == null || rel.trim().isEmpty()) throw new IOException("清单里没有下载地址");
    try {
      return new URL(rel.trim());
    } catch (Exception ignore) {
      try {
        return new URL(new URL(MIRROR_BASE), rel.trim());
      } catch (Exception e) {
        throw new IOException("下载地址无效");
      }
    }
  }

  private long download(URL u, File out, long expect) throws IOException {
    HttpURLConnection c = (HttpURLConnection) u.openConnection();
    c.setConnectTimeout(NET_TIMEOUT_MS);
    c.setReadTimeout(DOWNLOAD_TIMEOUT_MS);
    c.setInstanceFollowRedirects(true);
    /* 别让服务器回 gzip：APK 已经压缩过，压了反而要再解一遍，进度也对不上 */
    c.setRequestProperty("Accept-Encoding", "identity");
    InputStream in = null;
    FileOutputStream fo = null;
    try {
      int code = c.getResponseCode();
      if (code != 200) throw new IOException("下载返回 HTTP " + code);
      long total = c.getContentLengthLong();
      if (total <= 0) total = expect;

      in = new BufferedInputStream(c.getInputStream(), 64 * 1024);
      fo = new FileOutputStream(out);
      byte[] buf = new byte[64 * 1024];
      long got = 0;
      long last = 0;
      int n;
      while ((n = in.read(buf)) > 0) {
        fo.write(buf, 0, n);
        got += n;
        long now = System.currentTimeMillis();
        if (now - last > 250) {
          last = now;
          JSONObject d = new JSONObject();
          try {
            d.put("got", got);
            d.put("total", total);
          } catch (Exception ignore) {
          }
          emit("progress", d);
        }
      }
      if (total > 0 && got != total) throw new IOException("下载不完整（" + got + "/" + total + "）");
      fo.flush();
      /* 立刻落盘：安装器读的是磁盘上的文件，别让缓冲还没写完就交给系统 */
      try { fo.getFD().sync(); } catch (IOException ignore) {}
      return got;
    } finally {
      if (fo != null) try { fo.close(); } catch (IOException ignore) {}
      if (in != null) try { in.close(); } catch (IOException ignore) {}
      c.disconnect();
    }
  }

  /* 清空我们自己的下载目录（只动 cache/update） */
  private static void clearDir(File dir) {
    File[] fs = dir.listFiles();
    if (fs == null) return;
    for (File f : fs) {
      if (f.isDirectory()) clearDir(f);
      f.delete();
    }
  }

  private static String sha256Of(File f) throws Exception {
    MessageDigest md = MessageDigest.getInstance("SHA-256");
    FileInputStream in = new FileInputStream(f);
    try {
      byte[] buf = new byte[8192];
      int n;
      while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
    } finally {
      in.close();
    }
    StringBuilder sb = new StringBuilder(64);
    for (byte b : md.digest()) {
      int v = b & 0xFF;
      if (v < 16) sb.append('0');
      sb.append(Integer.toHexString(v));
    }
    return sb.toString();
  }

  private int localVersionCode() {
    try {
      PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
      return Build.VERSION.SDK_INT >= 28 ? (int) pi.getLongVersionCode() : pi.versionCode;
    } catch (Exception e) {
      return 0;
    }
  }

  /* 读包里的 versionCode；读不出来给 -1，调用方按「旧包」处理 */
  private int apkCodeOf(File f) {
    try {
      PackageInfo pi = getPackageManager().getPackageArchiveInfo(f.getAbsolutePath(), 0);
      if (pi == null) return -1;
      return Build.VERSION.SDK_INT >= 28 ? (int) pi.getLongVersionCode() : pi.versionCode;
    } catch (Throwable e) {
      return -1;
    }
  }

  /* 删掉 cache/update 里已经不用的安装包。
     判定用版本号：不高于当前已装版本的都算旧包；比当前版本新的可能正等着装，
     留着。装完新版第一次启动时，当前版本已经追平，旧包自然被清掉。 */
  private JSONObject pruneOldApks() {
    JSONObject r = new JSONObject();
    int n = 0;
    long bytes = 0;
    try {
      int local = localVersionCode();
      File dir = new File(getCacheDir(), "update");
      File[] fs = dir.listFiles();
      if (fs != null) {
        for (File f : fs) {
          if (!f.isFile()) continue;
          if (!f.getName().toLowerCase().endsWith(".apk")) continue;
          if (apkCodeOf(f) > local) continue;
          long len = f.length();
          if (f.delete()) {
            n++;
            bytes += len;
          }
        }
      }
      r.put("count", n);
      r.put("bytes", bytes);
    } catch (Throwable e) {
      Diag.warn("Update", "清理旧安装包失败: " + e.getMessage(), null);
    }
    return r;
  }

  /* 上次下好的包还在、sha 与版本号都对得上，就直接装，别再清目录重下 */
  private boolean reusableApk(File f, String sha, int code) {
    if (f == null || !f.isFile() || f.length() <= 0) return false;
    if (code > 0 && apkCodeOf(f) != code) return false;
    if (sha != null && sha.length() >= 32) {
      try {
        if (!sha.equalsIgnoreCase(sha256Of(f))) return false;
      } catch (Exception e) {
        return false;
      }
    }
    return true;
  }

  private String localVersionName() {
    try {
      String v = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
      return v == null ? "?" : v;
    } catch (Exception e) {
      return "?";
    }
  }

  /* Android 8 起装 APK 要先有「安装未知应用」授权；没有就先跳系统开关页 */
  private void installApk(File apk) {
    try {
      if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
        pendingInstall = apk;
        prefs().edit().putString(K_PENDING_APK, apk.getAbsolutePath()).apply();
        Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:" + getPackageName()));
        startActivity(i);
        return;
      }
      Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", apk);
      Intent i = new Intent(Intent.ACTION_VIEW);
      i.setDataAndType(uri, "application/vnd.android.package-archive");
      i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
      startActivity(i);
    } catch (Exception e) {
      emit("error", errOf("install", e));
    }
  }

  /* 缓存统计与清理 */

  private long measureCache() {
    long n = dirSize(getCacheDir());
    File ext = getExternalCacheDir();
    if (ext != null) n += dirSize(ext);
    File aw = new File(getApplicationInfo().dataDir, "app_webview");
    if (aw.isDirectory()) {
      n += dirSize(new File(aw, "Default/HTTP Cache"));
      n += dirSize(new File(aw, "Default/Code Cache"));
      n += dirSize(new File(aw, "Default/Service Worker"));
      n += dirSize(new File(aw, "GPUCache"));
      n += dirSize(new File(aw, "ShaderCache"));
    }
    return n;
  }

  private void wipeCacheDirs() {
    /* cache/update 里可能躺着已经下好、还没交给安装器的包，清缓存不能顺手删掉。
       cache/ncnn 是正在跑的那一轮的输入/中间/结果文件：子进程写的是已经被 unlink
       的 inode，收尾时 out.png 找不到，这一轮就被判成失败。推理在跑时一并跳过。 */
    if (bridge != null && bridge.ncnnRunning) {
      deleteChildrenExcept(getCacheDir(), "update", "ncnn");
    } else {
      deleteChildrenExcept(getCacheDir(), "update");
    }
    File ext = getExternalCacheDir();
    if (ext != null) deleteChildrenExcept(ext, "update");
    File aw = new File(getApplicationInfo().dataDir, "app_webview");
    if (aw.isDirectory()) {
      /* 只动缓存类子目录：Local Storage、IndexedDB 里存着主题设置，不能碰 */
      deleteChildren(new File(aw, "Default/HTTP Cache"));
      deleteChildren(new File(aw, "Default/Code Cache"));
      deleteChildren(new File(aw, "Default/Service Worker"));
      deleteChildren(new File(aw, "GPUCache"));
      deleteChildren(new File(aw, "ShaderCache"));
    }
  }

  private static long dirSize(File f) {
    if (f == null || !f.exists()) return 0;
    if (f.isFile()) return f.length();
    File[] kids = f.listFiles();
    if (kids == null) return 0;
    long n = 0;
    for (File k : kids) n += dirSize(k);
    return n;
  }

  private static void deleteChildren(File dir) {
    File[] kids = dir == null ? null : dir.listFiles();
    if (kids == null) return;
    for (File k : kids) deleteTree(k);
  }

  /* 同名子项跳过，其余照删（可同时保住多个子目录） */
  private static void deleteChildrenExcept(File dir, String... keep) {
    File[] kids = dir == null ? null : dir.listFiles();
    if (kids == null) return;
    for (File k : kids) {
      boolean skip = false;
      for (String n : keep) {
        if (n != null && n.equals(k.getName())) { skip = true; break; }
      }
      if (skip) continue;
      deleteTree(k);
    }
  }

  private static void deleteTree(File f) {
    if (f == null) return;
    if (f.isDirectory()) {
      File[] kids = f.listFiles();
      if (kids != null) for (File k : kids) deleteTree(k);
    }
    f.delete();
  }

  /* 写进 SAF 选中的目录；失败返回 null（调用方退回「下载」） */
  private String saveToTree(Uri tree, String fileName, byte[] bytes) {
    OutputStream os = null;
    try {
      Uri dir = DocumentsContract.buildDocumentUriUsingTree(tree,
          DocumentsContract.getTreeDocumentId(tree));
      Uri file = DocumentsContract.createDocument(getContentResolver(), dir, "image/png", fileName);
      if (file == null) return null;
      os = getContentResolver().openOutputStream(file);
      if (os == null) return null;
      os.write(bytes);
      os.flush();
      return "已保存到「" + treeLabel(tree) + "」：" + fileName;
    } catch (Exception e) {
      return null;
    } finally {
      if (os != null) try { os.close(); } catch (IOException ignore) {}
    }
  }

  /* 崩溃记录统一走 Diag，这里只留一个读文本的小工具给索引和诊断用 */

  private static String readText(File f) throws IOException {
    FileInputStream in = new FileInputStream(f);
    ByteArrayOutputStream bo = new ByteArrayOutputStream();
    byte[] buf = new byte[8192];
    int n;
    while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
    in.close();
    return new String(bo.toByteArray(), "UTF-8");
  }

  private String save(String dataUrl, String name) {
    try {
      int comma = dataUrl == null ? -1 : dataUrl.indexOf(',');
      if (comma < 0) return "图片数据不完整，请重新生成";
      byte[] bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
      String fileName = (name == null || name.trim().isEmpty()) ? "upscaled.png" : name.trim();

      /* 指定过目录就走目录：SAF 建文件，同名由系统自动改名 */
      String tree = prefs().getString(K_DIR, "");
      if (tree != null && !tree.isEmpty()) {
        String msg = saveToTree(Uri.parse(tree), fileName, bytes);
        if (msg != null) return msg;
        /* 目录失效（被删 / 权限被回收）就退到下载，别白等一场 */
      }

      if (Build.VERSION.SDK_INT >= 29) {
        ContentValues cv = new ContentValues();
        cv.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
        cv.put(MediaStore.Downloads.MIME_TYPE, "image/png");
        /* 目录写在下载下的专属文件夹里，系统会按需建好 */
        cv.put(MediaStore.MediaColumns.RELATIVE_PATH,
            Environment.DIRECTORY_DOWNLOADS + "/" + SAVE_SUB);
        Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
        if (uri == null) return "保存失败：系统没有给下载目录写权限";
        OutputStream os = getContentResolver().openOutputStream(uri);
        if (os == null) return "保存失败：无法写入下载目录";
        os.write(bytes);
        os.close();
        return "已保存到「" + SAVE_LABEL + "」：" + fileName;
      }

      File base = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
      if (base == null) return "保存失败：找不到可写目录";
      File dir = new File(base, SAVE_SUB);
      if (!dir.exists()) dir.mkdirs();
      File f = new File(dir, fileName);
      FileOutputStream fo = new FileOutputStream(f);
      fo.write(bytes);
      fo.close();
      return "已保存：" + f.getAbsolutePath();
    } catch (Exception e) {
      return "保存失败：" + e.getMessage();
    }
  }

  /* 选图回填 */

  @Override
  protected void onActivityResult(int req, int res, @Nullable Intent data) {
    if (req == REQ_DIR) {
      if (res == RESULT_OK && data != null && data.getData() != null) {
        Uri tree = data.getData();
        try {
          getContentResolver().takePersistableUriPermission(tree,
              Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (Exception ignore) {
        }
        prefs().edit().putString(K_DIR, tree.toString()).apply();
        String label = treeLabel(tree);
        if (web != null) {
          web.evaluateJavascript("window.__wowDirChanged&&window.__wowDirChanged()", null);
        }
        Toast.makeText(this, "保存目录已改为：" + label, Toast.LENGTH_LONG).show();
      }
      return;
    }
    if (req == REQ_PICK) {
      if (filePathCallback == null) return;
      Uri[] out = null;
      if (res == RESULT_OK && data != null) {
        if (data.getClipData() != null) {
          int n = data.getClipData().getItemCount();
          out = new Uri[n];
          for (int i = 0; i < n; i++) out[i] = data.getClipData().getItemAt(i).getUri();
        } else if (data.getData() != null) {
          out = new Uri[] { data.getData() };
        }
      }
      filePathCallback.onReceiveValue(out);
      filePathCallback = null;
      return;
    }
    super.onActivityResult(req, res, data);
  }

  /* 系统弹窗里给了通知权限：把开关状态再同步一次，页面上的小字也跟着变 */
  @Override
  public void onRequestPermissionsResult(int req, String[] perms, int[] grants) {
    super.onRequestPermissionsResult(req, perms, grants);
    if (req != REQ_NOTIF) return;
    boolean ok = grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED;
    prefs().edit().putBoolean(K_NOTIF, ok).apply();
    if (web != null) {
      web.evaluateJavascript("window.__wowNotifChanged&&window.__wowNotifChanged()", null);
    }
    if (!ok) Toast.makeText(this, "没有通知权限，增强时不会显示进度", Toast.LENGTH_LONG).show();
  }

  @Override
  public boolean onKeyDown(int code, KeyEvent e) {
    if (code == KeyEvent.KEYCODE_BACK && web != null && web.canGoBack()) {
      web.goBack();
      return true;
    }
    return super.onKeyDown(code, e);
  }

  /* manifest 里声明了 uiMode，系统切深/浅色时 Activity 不重建，
     状态栏颜色交给页面重新算（手动模式下可能和系统不一致） */
  @Override
  public void onConfigurationChanged(Configuration cfg) {
    super.onConfigurationChanged(cfg);
    /* 先按新配置更新深浅色，再算栏色；沿用旧值会有一瞬间的错色 */
    nightMode = (cfg.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    applyBars(nightMode);
    if (web != null) {
      web.evaluateJavascript("window.__wowSyncNight&&window.__wowSyncNight()", null);
    }
  }

  /* 开关开着就一直持锁：屏幕熄灭后 CPU 照转、WiFi 不降频，推理和下载都不会
     被系统掐断；关掉或应用退出时立刻还回去，不在后台白耗电。 */
  private void applyKeepAwake() {
    if (!prefs().getBoolean(K_KEEP, false)) {
      releaseKeepAwake();
      return;
    }
    try {
      if (wakeLock == null) {
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (pm != null) {
          wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "wow:upscale:keep");
          wakeLock.setReferenceCounted(false);
        }
      }
      if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire();
    } catch (Throwable ignore) {
    }
    try {
      if (wifiLock == null) {
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
        if (wm != null) {
          wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "wow:upscale:wifi");
          wifiLock.setReferenceCounted(false);
        }
      }
      if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire();
    } catch (Throwable ignore) {
    }
  }

  private void releaseKeepAwake() {
    try {
      if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
    } catch (Throwable ignore) {
    }
    try {
      if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
    } catch (Throwable ignore) {
    }
  }

  /* 平台从壁纸取到的强调色，Android 12 起才有这套调色板。
     YunX 走 dynamicLightColorScheme/dynamicDarkColorScheme 从系统色板取 primary，
     这里照同一条路：把 Context 包进 values-v31 那两个只用于取色的轻量主题，
     colorPrimary 指向 system_accent1_600（浅）/ 200（深）。
     不引整个 Material 库 —— 包多 4MB 只为拿一个颜色不划算。 */
  private String systemAccent() {
    if (Build.VERSION.SDK_INT < 31) return DEFAULT_ACCENT;
    try {
      int style = nightMode ? R.style.DynamicAccentDark : R.style.DynamicAccentLight;
      android.view.ContextThemeWrapper ctx =
          new android.view.ContextThemeWrapper(this, style);
      android.util.TypedValue tv = new android.util.TypedValue();
      if (ctx.getTheme().resolveAttribute(android.R.attr.colorPrimary, tv, true)
          && tv.type >= android.util.TypedValue.TYPE_INT_COLOR_ARGB8
          && tv.type <= android.util.TypedValue.TYPE_INT_COLOR_RGB4) {
        return String.format("#%06X", 0xFFFFFF & tv.data);
      }
      int c = ctx.getResources().getColor(android.R.color.system_accent1_500, ctx.getTheme());
      return String.format("#%06X", 0xFFFFFF & c);
    } catch (Throwable e) {
      return DEFAULT_ACCENT;
    }
  }

  /* 部分机型的省电策略会顺手清掉后台进程，进白名单能少一层打扰 */
  private boolean batteryExempt() {
    if (Build.VERSION.SDK_INT < 23) return true;
    PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
    return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
  }

  private void askBatteryExempt() {
    if (batteryExempt()) return;
    keepAwaiting = true;
    keepLeft = false;
    runOnUiThread(new Runnable() {
      @Override
      public void run() {
        try {
          startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
              Uri.parse("package:" + getPackageName())));
        } catch (Throwable e) {
          /* 个别 ROM 不认这个弹窗，退到列表页自己勾 */
          try {
            startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
          } catch (Throwable ignore) {
            /* 两种入口都打不开：豁免这条路走不通，开关别停在开着的状态 */
            checkKeepExempt(true);
          }
        }
      }
    });
  }

  /* 从「忽略电池优化」页回来，核对豁免结果：没给就把开关和锁一起撤掉，
     并把页面上的开关拨回去。force=true 用于系统页压根没打开的情况。 */
  private void checkKeepExempt(boolean force) {
    if (!keepAwaiting && !force) return;
    if (!force && !keepLeft) return;
    keepAwaiting = false;
    keepLeft = false;
    if (batteryExempt()) return;
    prefs().edit().putBoolean(K_KEEP, false).apply();
    releaseKeepAwake();
    if (web != null) {
      web.evaluateJavascript("window.__wowKeepChanged&&window.__wowKeepChanged(false)", null);
    }
  }

  /* 跳系统页时会先 onPause：记下「确实离开过」，onResume 才敢按结果判定 */
  @Override
  protected void onPause() {
    super.onPause();
    if (keepAwaiting) keepLeft = true;
  }

  /* 从「安装未知应用」开关页回来：刚才下好的包直接接着装 */
  @Override
  protected void onResume() {
    super.onResume();
    /* 刚从「忽略电池优化」页回来：先按豁免结果定开关，再按最终状态拿锁 */
    checkKeepExempt(false);
    /* 进程被回收后重建，接着按设置把锁拿回来 */
    applyKeepAwake();
    /* 进程被回收过的话字段是空的，从磁盘把待装的包捞回来 */
    if (pendingInstall == null) {
      String p = prefs().getString(K_PENDING_APK, "");
      if (!p.isEmpty()) {
        File f = new File(p);
        if (f.exists()) {
          pendingInstall = f;
        } else {
          prefs().edit().remove(K_PENDING_APK).apply();
        }
      }
    }
    if (pendingInstall == null) return;
    File apk = pendingInstall;
    pendingInstall = null;
    prefs().edit().remove(K_PENDING_APK).apply();
    boolean allowed = Build.VERSION.SDK_INT < 26
        || getPackageManager().canRequestPackageInstalls();
    if (allowed) {
      installApk(apk);
    } else {
      emit("error", errOf("install", new IOException("还没有允许安装未知来源应用")));
    }
  }

  @Override
  protected void onDestroy() {
    releaseKeepAwake();
    if (web != null) {
      web.loadUrl("about:blank");
      web.destroy();
      web = null;
    }
    super.onDestroy();
  }
}
