package com.wow.upscale;

import android.app.ActivityManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.DisplayMetrics;
import android.webkit.WebView;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.lang.reflect.Method;
import java.net.URLEncoder;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/* 本地诊断日志

   目的只有一个：出问题时能拿到「当时发生了什么」，而不是让反馈只剩一句
   「用不了」。设计照着 ColorOS 图标工坊那套做，去掉它跟 ROOT、图标包相关
   的部分，只留通用的四件事：

   1. 滚动日志：filesDir/diagnostics 下两份文件，单份 128 KB，写满就把当前
      份改名成上一份，旧上一份直接丢掉。总量恒定，不会越用越大。
   2. 自动脱敏：Bearer、sk-、AIza、URL 里的 key/token、JSON 里的密钥字段，
      以及运行时登记的动态密钥，落盘前全部换成 ***。
   3. 崩溃兜底：未捕获异常在交给系统之前先同步写一条 CRASH，带前 36 行堆栈。
   4. 环境摘要：版本、机型、系统、ColorOS 版本、WebView、屏幕、内存、当前
      设置项，拼在报告最前面，反馈时不用再问一遍。

   日志只在设备本地，不联网上传。写盘走单线程队列，调用方不会被 IO 卡住。
   崩溃那条是例外：进程马上要没了，必须同步写完再交给系统。 */
public final class Diag {

  private static final String DIR_NAME = "diagnostics";
  private static final String CUR_FILE = "diag_current.log";
  private static final String PREV_FILE = "diag_prev.log";
  private static final long MAX_FILE_BYTES = 128 * 1024L;

  private static final String REPO_URL = "https://github.com/JM508/Wow-Improved-image-quality";
  private static final String PREF = "wow_settings";
  private static final String K_AUTO = "auto_check_update";
  private static final String K_CLEAN_APK = "auto_clean_apk";

  private static final Object FILE_LOCK = new Object();
  private static final ExecutorService IO = Executors.newSingleThreadExecutor(r -> {
    Thread t = new Thread(r, "Wow-Diag");
    t.setDaemon(true);
    return t;
  });
  private static final Set<String> SECRETS = ConcurrentHashMap.newKeySet();

  private static volatile Context appContext;
  private static volatile boolean crashHooked;

  private static final Pattern SK_KEY = Pattern.compile("\\bsk-[A-Za-z0-9_\\-]{8,}");
  private static final Pattern AIZA_KEY = Pattern.compile("\\bAIza[A-Za-z0-9_\\-]{10,}");
  private static final Pattern BEARER = Pattern.compile("(?i)(\\bBearer\\s+)[A-Za-z0-9._\\-+/=:~]{8,}");
  private static final Pattern QUERY_KEY = Pattern.compile("(?i)([?&](?:key|api_key|apikey|token|access_token)=)[^&\\s\"']+");
  private static final Pattern JSON_KEY = Pattern.compile("(?i)(\"(?:apiKey|api_key|authorization|x-api-key)\"\\s*:\\s*\")[^\"]+(\")");
  private static final Pattern ENTRY = Pattern.compile(
      "^(\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}\\.\\d{3}) \\[(\\w+)\\] ([^:]+): (.*)$");

  private Diag() {
  }

  /* 安装崩溃兜底。重复调用无副作用，onCreate 里直接调即可。 */
  public static void install(Context context) {
    appContext = context.getApplicationContext();
    if (crashHooked) return;
    synchronized (Diag.class) {
      if (crashHooked) return;
      final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
      Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
        try {
          String head = "Thread=" + t.getName() + ": " + e.getClass().getName()
              + ": " + String.valueOf(e.getMessage());
          writeSync(appContext, "CRASH", "UncaughtException", head, e, null);
        } catch (Throwable ignore) {
        }
        if (prev != null) prev.uncaughtException(t, e);
      });
      crashHooked = true;
    }
    info("App", "进程启动");
  }

  public static void registerSecrets(Iterable<String> values) {
    for (String raw : values) {
      if (raw == null) continue;
      String s = raw.trim();
      if (s.length() >= 6) SECRETS.add(s);
    }
  }

  public static void info(String tag, String message) {
    enqueue("INFO", tag, message, null);
  }

  public static void warn(String tag, String message, Throwable t) {
    enqueue("WARN", tag, message, t);
  }

  public static void error(String tag, String message, Throwable t) {
    enqueue("ERROR", tag, message, t);
  }

  private static void enqueue(String level, String tag, String message, Throwable t) {
    Context ctx = appContext;
    if (ctx == null) return;
    final String ts = stampMs();
    try {
      IO.execute(() -> writeSync(ctx, level, tag, message, t, ts));
    } catch (Throwable ignore) {
    }
  }

  /* 单条落盘。时间戳由调用方先取，异步排队时顺序才不会乱。 */
  private static void writeSync(Context ctx, String level, String tag, String message,
                                Throwable t, String fixedTs) {
    if (ctx == null) return;
    String ts = fixedTs == null ? stampMs() : fixedTs;
    /* tag 里带冒号或换行会把「时间 [级别] tag: 内容」的格式撑坏，
       解析正则认不出来，条目就从列表里消失了，先洗一遍 */
    String safeTag = tag == null ? "-" : tag.trim().replace(':', '.').replace('\n', ' ').replace('\r', ' ');
    if (safeTag.isEmpty()) safeTag = "-";
    StringBuilder sb = new StringBuilder(256);
    sb.append(ts).append(" [").append(level).append("] ")
        .append(safeTag).append(": ")
        .append(redact(message == null ? "" : message.trim()))
        .append('\n');
    if (t != null) {
      StringWriter sw = new StringWriter();
      t.printStackTrace(new PrintWriter(sw));
      String[] lines = redact(sw.toString()).split("\n");
      int n = Math.min(lines.length, 36);
      for (int i = 0; i < n; i++) {
        if (lines[i].trim().isEmpty()) continue;
        sb.append("  ").append(lines[i]).append('\n');
      }
    }
    byte[] bytes = sb.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
    synchronized (FILE_LOCK) {
      try {
        File dir = logDir(ctx);
        File cur = new File(dir, CUR_FILE);
        File prev = new File(dir, PREV_FILE);
        if (cur.isFile() && cur.length() + bytes.length > MAX_FILE_BYTES) {
          if (prev.exists()) prev.delete();
          cur.renameTo(prev);
        }
        FileOutputStream fo = new FileOutputStream(new File(dir, CUR_FILE), true);
        fo.write(bytes);
        fo.close();
      } catch (Throwable ignore) {
      }
    }
  }

  private static File logDir(Context ctx) {
    File dir = new File(ctx.getFilesDir(), DIR_NAME);
    if (!dir.exists()) dir.mkdirs();
    return dir;
  }

  private static String stampMs() {
    return new SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(new Date());
  }

  private static String stampSec() {
    return new SimpleDateFormat("yyyy-MM-dd HH:mm:ss Z", Locale.US).format(new Date());
  }

  public static String redact(String raw) {
    if (raw == null || raw.isEmpty()) return "";
    String out = raw;
    List<String> known = new ArrayList<>(SECRETS);
    known.sort((a, b) -> Integer.compare(b.length(), a.length()));
    for (String s : known) {
      if (s.length() >= 6 && out.contains(s)) out = out.replace(s, "***");
    }
    out = SK_KEY.matcher(out).replaceAll("sk-***");
    out = AIZA_KEY.matcher(out).replaceAll("AIza***");
    out = BEARER.matcher(out).replaceAll("$1***");
    out = QUERY_KEY.matcher(out).replaceAll("$1***");
    out = JSON_KEY.matcher(out).replaceAll("$1***$2");
    return out;
  }

  public static String readRaw(Context ctx) {
    synchronized (FILE_LOCK) {
      File dir = new File(ctx.getFilesDir(), DIR_NAME);
      if (!dir.isDirectory()) return "";
      String prev = readIfExists(new File(dir, PREV_FILE));
      String cur = readIfExists(new File(dir, CUR_FILE));
      return redact((prev + cur).trim());
    }
  }

  public static void clear(Context ctx) {
    synchronized (FILE_LOCK) {
      File dir = new File(ctx.getFilesDir(), DIR_NAME);
      new File(dir, PREV_FILE).delete();
      new File(dir, CUR_FILE).delete();
    }
  }

  public static int countErrors(Context ctx) {
    String raw = readRaw(ctx);
    if (raw.isEmpty()) return 0;
    int n = 0;
    for (String line : raw.split("\n")) {
      if (line.contains(" [ERROR] ") || line.contains(" [CRASH] ")) n++;
    }
    return n;
  }

  /* 最新在前，最多 150 条。堆栈行不单独成条，省得列表被刷屏。 */
  public static String entriesJson(Context ctx, int limit) {
    String raw = readRaw(ctx);
    JSONArray arr = new JSONArray();
    if (raw.isEmpty()) return arr.toString();
    List<JSONObject> items = new ArrayList<>();
    for (String line : raw.split("\n")) {
      Matcher m = ENTRY.matcher(line);
      if (!m.matches()) continue;
      try {
        JSONObject o = new JSONObject();
        o.put("t", m.group(1).substring(11, 19));
        o.put("d", m.group(1).substring(0, 10));
        o.put("lv", m.group(2));
        o.put("tag", m.group(3).trim());
        o.put("msg", m.group(4));
        items.add(o);
      } catch (Exception ignore) {
      }
    }
    int from = Math.max(0, items.size() - Math.max(1, limit));
    for (int i = items.size() - 1; i >= from; i--) arr.put(items.get(i));
    return arr.toString();
  }

  /* 反馈用的环境摘要。字段顺序固定，贴进 Issue 里好读。 */
  public static String envHeader(Context ctx) {
    StringBuilder sb = new StringBuilder();
    sb.append("=== Wow 画质提升 诊断信息 ===\n");
    sb.append("导出时间: ").append(stampSec()).append('\n');
    sb.append("应用版本: ").append(versionName(ctx)).append(" (").append(versionCode(ctx)).append(")\n");
    sb.append("包名: ").append(ctx.getPackageName()).append('\n');
    try {
      PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
      SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US);
      sb.append("安装时间: ").append(f.format(new Date(pi.firstInstallTime))).append('\n');
      sb.append("更新时间: ").append(f.format(new Date(pi.lastUpdateTime))).append('\n');
    } catch (Exception ignore) {
    }
    sb.append("设备型号: ").append(Build.MANUFACTURER).append(' ').append(Build.MODEL)
        .append(" (").append(Build.DEVICE).append(")\n");
    sb.append("系统版本: Android ").append(Build.VERSION.RELEASE)
        .append(" (SDK ").append(Build.VERSION.SDK_INT).append(")\n");
    String cos = colorOsVersion();
    if (!cos.isEmpty()) sb.append("ColorOS: ").append(cos).append('\n');
    sb.append("ABI: ").append(Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "?").append('\n');
    try {
      DisplayMetrics dm = ctx.getResources().getDisplayMetrics();
      sb.append("屏幕: ").append(dm.widthPixels).append('x').append(dm.heightPixels)
          .append(" @").append(dm.density).append('\n');
    } catch (Throwable ignore) {
    }
    try {
      ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
      ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
      if (am != null) {
        am.getMemoryInfo(mi);
        sb.append("内存: 总 ").append(mi.totalMem / 1048576).append(" MB / 可用 ")
            .append(mi.availMem / 1048576).append(" MB\n");
      }
    } catch (Throwable ignore) {
    }
    try {
      PackageInfo wv = WebView.getCurrentWebViewPackage();
      if (wv != null) sb.append("WebView: ").append(wv.packageName).append(' ')
          .append(wv.versionName).append('\n');
    } catch (Throwable ignore) {
    }
    SharedPreferences p = ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE);
    boolean dark = (ctx.getResources().getConfiguration().uiMode
        & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
        == android.content.res.Configuration.UI_MODE_NIGHT_YES;
    sb.append("设置: 深色=").append(dark ? "开" : "关")
        .append(" / 通知栏进度=").append(p.getBoolean("notify_progress", false) ? "开" : "关")
        .append(" / 锁屏保活=").append(p.getBoolean("keep_awake", false) ? "开" : "关")
        .append(" / 自动检查更新=").append(p.getBoolean(K_AUTO, true) ? "开" : "关")
        .append(" / 清除旧版安装包=").append(p.getBoolean(K_CLEAN_APK, true) ? "开" : "关")
        .append('\n');
    String dir = p.getString("save_dir", "");
    sb.append("保存目录: ").append(dir == null || dir.isEmpty() ? "下载/Wow画质提升" : "自定义目录").append('\n');
    sb.append("================================");
    return sb.toString();
  }

  /* 完整报告 = 环境摘要 + 日志正文。extra 是页面传来的性能参数，附在最后。 */
  public static String buildReport(Context ctx, String extra) {
    String header = envHeader(ctx);
    String raw = readRaw(ctx);
    StringBuilder sb = new StringBuilder();
    sb.append(header).append("\n\n");
    sb.append(raw.isEmpty() ? "（当前暂无错误或运行日志记录）" : raw).append('\n');
    if (extra != null && !extra.trim().isEmpty()) {
      sb.append("\n[运行参数]\n").append(redact(extra.trim())).append('\n');
    }
    return sb.toString();
  }

  /* GitHub Issue 预填：问题描述 / 复现步骤 / 环境信息 / 最近异常摘要。
     最近异常只取最后 12 条非堆栈行，避免 URL 太长被浏览器截断。 */
  public static String feedbackUrl(Context ctx, String extra) {
    String raw = readRaw(ctx);
    List<String> alerts = new ArrayList<>();
    for (String line : raw.split("\n")) {
      if (line.startsWith("  ")) continue;
      if (line.contains("[ERROR]") || line.contains("[CRASH]") || line.contains("[WARN]")) {
        alerts.add(line);
      }
    }
    int from = Math.max(0, alerts.size() - 12);
    StringBuilder tail = new StringBuilder();
    for (int i = from; i < alerts.size(); i++) tail.append(alerts.get(i)).append('\n');
    String env = envHeader(ctx);
    if (extra != null && !extra.trim().isEmpty()) env += "\n运行参数: " + redact(extra.trim());

    String body = "### 问题描述\n"
        + "（请在此简要描述遇到的问题或异常现象）\n\n"
        + "### 复现步骤\n"
        + "1. \n"
        + "2. \n\n"
        + "### 环境信息\n"
        + "```text\n" + env + "\n```\n";
    if (tail.length() > 0) {
      String t = tail.toString();
      if (t.length() > 1800) t = t.substring(t.length() - 1800);
      body += "\n### 最近异常摘要（已自动脱敏）\n```text\n" + t + "```\n";
    }
    try {
      return REPO_URL + "/issues/new?body=" + URLEncoder.encode(body, "UTF-8");
    } catch (Exception e) {
      return REPO_URL + "/issues/new";
    }
  }

  /* 保存到系统「下载」。API 29 起走 MediaStore，更早的版本落到应用外部下载目录。 */
  public static String saveReport(Context ctx, String text) throws IOException {
    String name = "WowUpscale-diag-"
        + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date()) + ".txt";
    byte[] bytes = text.getBytes(java.nio.charset.StandardCharsets.UTF_8);
    if (Build.VERSION.SDK_INT >= 29) {
      ContentValues cv = new ContentValues();
      cv.put(MediaStore.Downloads.DISPLAY_NAME, name);
      cv.put(MediaStore.Downloads.MIME_TYPE, "text/plain");
      cv.put(MediaStore.Downloads.IS_PENDING, 1);
      Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
      if (uri == null) throw new IOException("系统没有给下载目录写权限");
      OutputStream os = null;
      try {
        os = ctx.getContentResolver().openOutputStream(uri);
        if (os == null) throw new IOException("无法写入下载目录");
        os.write(bytes);
      } catch (IOException e) {
        try { ctx.getContentResolver().delete(uri, null, null); } catch (Throwable ignore) {}
        throw e;
      } finally {
        if (os != null) try { os.close(); } catch (IOException ignore) {}
      }
      cv.clear();
      cv.put(MediaStore.Downloads.IS_PENDING, 0);
      ctx.getContentResolver().update(uri, cv, null, null);
      return "已保存到「下载」：" + name;
    }
    File dir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
    if (dir == null) throw new IOException("找不到可写目录");
    if (!dir.exists() && !dir.mkdirs()) throw new IOException("无法创建下载目录");
    FileOutputStream fo = new FileOutputStream(new File(dir, name));
    fo.write(bytes);
    fo.close();
    return "已保存到「下载」：" + name;
  }

  /* 分享用：报告写到 cache/shared_logs，经 FileProvider 换成 content://。
     每次先清空目录，避免旧报告越堆越多。 */
  public static Intent shareIntent(Context ctx, String text) throws IOException {
    File dir = new File(ctx.getCacheDir(), "shared_logs");
    if (!dir.exists() && !dir.mkdirs()) throw new IOException("无法创建分享目录");
    File[] old = dir.listFiles();
    if (old != null) for (File f : old) f.delete();
    String name = "WowUpscale-diag-"
        + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date()) + ".txt";
    File file = new File(dir, name);
    FileOutputStream fo = new FileOutputStream(file);
    fo.write(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    fo.close();
    Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
    Intent send = new Intent(Intent.ACTION_SEND);
    send.setType("text/plain");
    send.putExtra(Intent.EXTRA_STREAM, uri);
    send.putExtra(Intent.EXTRA_SUBJECT, "Wow 画质提升 诊断日志");
    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    /* 只给 EXTRA_STREAM 不够：部分接收方（微信等）读的是 ClipData，
       拿不到 uri 就发出去一个空文件 */
    send.setClipData(new android.content.ClipData("diag", new String[]{"text/plain"}, new android.content.ClipData.Item(uri)));
    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    Intent chooser = Intent.createChooser(send, "分享诊断日志");
    chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    return chooser;
  }

  public static boolean autoCheck(Context ctx) {
    return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getBoolean(K_AUTO, true);
  }

  public static void setAutoCheck(Context ctx, boolean on) {
    ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().putBoolean(K_AUTO, on).apply();
  }

  /* 装完新版后是否自动清掉 cache 里旧的安装包。默认开 */
  public static boolean autoCleanApk(Context ctx) {
    return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getBoolean(K_CLEAN_APK, true);
  }

  public static void setAutoCleanApk(Context ctx, boolean on) {
    ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().putBoolean(K_CLEAN_APK, on).apply();
  }

  private static String readIfExists(File f) {
    if (!f.isFile()) return "";
    try {
      FileInputStream in = new FileInputStream(f);
      ByteArrayOutputStream bo = new ByteArrayOutputStream();
      byte[] buf = new byte[8192];
      int n;
      while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
      in.close();
      return new String(bo.toByteArray(), java.nio.charset.StandardCharsets.UTF_8);
    } catch (Throwable e) {
      return "";
    }
  }

  private static String versionName(Context ctx) {
    try {
      return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName;
    } catch (Exception e) {
      return "?";
    }
  }

  private static long versionCode(Context ctx) {
    try {
      PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
      return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
    } catch (Exception e) {
      return 0;
    }
  }

  /* ColorOS 版本各代属性名不一样，按新到旧挨个试，取第一个有值的。 */
  private static String colorOsVersion() {
    String[] keys = {
        "ro.build.version.oplusrom.display",
        "ro.build.version.oplusrom",
        "ro.build.version.opporom",
        "ro.oppo.version"
    };
    for (String k : keys) {
      String v = prop(k);
      if (v != null && !v.isEmpty()) return v;
    }
    return "";
  }

  private static String prop(String key) {
    try {
      Class<?> c = Class.forName("android.os.SystemProperties");
      Method get = c.getMethod("get", String.class);
      Object v = get.invoke(null, key);
      return v == null ? "" : String.valueOf(v);
    } catch (Throwable e) {
      return "";
    }
  }
}
