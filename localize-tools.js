/* 把 tools.js 里的中文动态文案替换成多语言 t() 调用。
   只作用于应用包里的副本，站点用的 repo/public/tools.js 不动。 */
function localizeTools(src) {
  let s = src;
  const T = (key, vars) => "window.__wowI18n.t(" + JSON.stringify(key) +
    (vars ? ", " + vars : "") + ")";

  const pairs = [
    /* 估时整段：语序按语言重排，交给 t() 的占位符 */
    ['return w * h > 4000000 ? "，这张图很大，可能要几分钟" : "";',
      'return w * h > 4000000 ? ' + T("t_est_big") + ' : "";'],
    ['if (s < 4) return "，按上次速度几秒就好";',
      'if (s < 4) return ' + T("t_est_secs") + ';'],
    ['if (s >= 60) return "，按上次速度大约 " + (Math.round(s / 6) / 10) + " 分钟";',
      'if (s >= 60) return ' + T("t_est_min", "{ n: Math.round(s / 6) / 10 }") + ';'],
    ['return "，按上次速度大约 " + s + " 秒";',
      'return ' + T("t_est_s", "{ n: s }") + ';'],

    ['say("已选好，点「开始提升画质」即可" + estimateText(state.model, state.inW, state.inH));',
      'say(' + T("t_ready_pick") + ' + estimateText(state.model, state.inW, state.inH));'],
    ['say("已选好，点「开始提升画质」即可" + estimateText(pickModel(), bmp.width, bmp.height));',
      'say(' + T("t_ready_pick") + ' + estimateText(pickModel(), bmp.width, bmp.height));'],

    ['throw new Error("放大的库没加载成功");',
      'throw new Error(' + T("t_lib_fail") + ');'],
    ['say("只支持 JPG / PNG / WebP");',
      'say(' + T("t_only_img") + ');'],
    ['say("图片太大（超过 " + MAX_FILE_MB + " MB），请先压缩或裁剪");',
      'say(' + T("t_too_big", "{ n: MAX_FILE_MB }") + ');'],
    ['say("这个浏览器不支持本地放大，请换新版 Chrome / Edge / Safari");',
      'say(' + T("t_no_browser") + ');'],
    ['reject(new Error("编码输入图片失败"));',
      'reject(new Error(' + JSON.stringify("t_input_enc") + ')' + ');'],
    ['fr.onerror = function () { reject(new Error("读取输入图片失败")); };',
      'fr.onerror = function () { reject(new Error(' + JSON.stringify("t_input_read") + ')' + '); };'],
    ['say("这张图读不出来，换一张试试");',
      'say(' + T("t_read_fail") + ');'],
    ['say("这个页面不在 HTTPS 下，浏览器不允许跑 WASM，请在正式站点使用");',
      'say(' + T("t_no_https") + ');'],
    ['say("准备中…");',
      'say(' + T("t_preparing") + ');'],
    ['say("正在准备运行环境…");',
      'say(' + T("t_env_prep") + ');'],
    ['say(pct >= 1 ? "运行环境已就绪，开始计算…" : "正在准备运行环境… " + Math.round(v) + "%");',
      'say(pct >= 1 ? ' + T("t_env_ready") + ' : ' + T("t_env_prep_pct", "{ n: Math.round(v) }") + ');'],
    ['say("正在计算… " + p + "% · 已用 " + spent + " 秒"\n            + (left > 0 ? " · 预计还剩 " + left + " 秒" : ""));',
      'say(' + T("t_computing", "{ p: p, s: spent }") + '\n            + (left > 0 ? ' + T("t_eta", "{ n: left }") + ' : ""));'],
    ['say("正在计算… " + p + "%");',
      'say(' + T("t_computing_pct", "{ p: p }") + ');'],
    ['dimsEl.textContent = from + " → " + cw + " × " + ch + "（" + f + " 倍）";',
      'dimsEl.textContent = from + " → " + cw + " × " + ch + ' + T("t_times", "{ n: f }") + ';'],
    ['say("失败了：" + ((err && err.message) || String(err)));',
      'say(' + T("t_failed", "{ msg: (err && err.message) || String(err) }") + ');'],
    ['throw new Error("画布不可用");',
      'throw new Error(' + T("t_no_canvas") + ');'],
    ['say("正在打包图片…");',
      'say(' + T("t_packing") + ');'],
    ['if (!blob) { say("打包失败，换一张图再试"); return; }',
      'if (!blob) { say(' + T("t_pack_fail") + '); return; }'],
    ['} catch (e) { say("打包失败，换一张图再试"); }',
      '} catch (e) { say(' + T("t_pack_fail") + '); }'],
    ['say("完成，可以保存了");',
      'say(' + T("t_done") + ');'],
    ['window.WowNative.notifyProgress(pct, "画质提升");',
      'window.WowNative.notifyProgress(pct, ' + T("t_notif_title") + ');']
  ];

  let miss = [];
  for (const [a, b] of pairs) {
    if (s.indexOf(a) < 0) { miss.push(a.slice(0, 60)); continue; }
    s = s.split(a).join(b);
  }
  if (miss.length) {
    throw new Error("tools.js 文案替换未命中 " + miss.length + " 处:\n" + miss.join("\n"));
  }
  return s;
}

module.exports = { localizeTools };
