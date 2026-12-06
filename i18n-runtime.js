/* 应用内多语言运行时。由 appbundle.js 注入到生成的 index.html 里。
   字典、别名与语言偏好 key 都在生成时替换成真实值。 */
(function () {
  "use strict";
  var DICT = __I18N_DICT__;
  var ALIAS = __I18N_ALIAS__;
  var LANG_KEY = "wow.upscale.lang";
  var root = document.documentElement;

  /* 中文原文 → key。静态文案靠它把页面里的中文替换成目标语言。 */
  var REVERSE = {};
  (function () {
    var zh = DICT["zh-CN"] || {};
    for (var k in zh) if (Object.prototype.hasOwnProperty.call(zh, k)) {
      var v = zh[k];
      if (v && !(v in REVERSE)) REVERSE[v] = k;
    }
  })();

  function translateValue(key) {
    var lang = currentLang();
    var d = DICT[lang] || DICT["zh-CN"];
    return (d && d[key]) || (DICT["zh-CN"] && DICT["zh-CN"][key]) || "";
  }

  /* t(key, vars)：动态文案入口。支持 {name} 占位符。
     也兼容传中文原文（反查成 key），方便 tools.js 里少量没改干净的调用。 */
  function t(key, vars) {
    var k = key;
    if (!DICT["zh-CN"][k] && REVERSE[k]) k = REVERSE[k];
    var s = translateValue(k);
    if (vars) {
      for (var name in vars) if (Object.prototype.hasOwnProperty.call(vars, name)) {
        s = s.split("{" + name + "}").join(String(vars[name]));
      }
    }
    return s;
  }

  function normalize(tag) {
    if (!tag) return "";
    return String(tag).toLowerCase().replace(/_/g, "-");
  }
  function systemLang() {
    var n = null;
    try { if (window.WowNative && window.WowNative.getSystemLang) n = window.WowNative.getSystemLang(); } catch (e) {}
    var tag = normalize(n || navigator.language || "zh-CN");
    if (ALIAS[tag]) return ALIAS[tag];
    var base = tag.split("-")[0];
    return ALIAS[base] || "zh-CN";
  }
  function pref() {
    try { return localStorage.getItem(LANG_KEY) || "follow"; } catch (e) { return "follow"; }
  }
  function setPref(p) {
    try { localStorage.setItem(LANG_KEY, p); } catch (e) {}
  }
  function currentLang() {
    var p = pref();
    return p === "follow" ? systemLang() : (DICT[p] ? p : "zh-CN");
  }

  /* 遍历页面文本节点；只替换整段等于某条中文原文的节点，避免改掉数字/单位。
     属性（aria-label/title/alt/placeholder）单独处理。 */
  var ATTRS = ["aria-label", "title", "alt", "placeholder"];
  function applyStatic() {
    var lang = currentLang();
    var d = DICT[lang] || DICT["zh-CN"];
    var zh = DICT["zh-CN"];
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);
    var node;
    while ((node = walker.nextNode())) {
      var raw = node.nodeValue;
      if (!raw) continue;
      var trimmed = raw.trim();
      var key = REVERSE[trimmed];
      if (!key || !d[key] || d[key] === trimmed) continue;
      var lead = raw.slice(0, raw.indexOf(trimmed));
      var tail = raw.slice(raw.indexOf(trimmed) + trimmed.length);
      node.nodeValue = lead + d[key] + tail;
    }
    var all = document.querySelectorAll("*");
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      for (var a = 0; a < ATTRS.length; a++) {
        var attr = ATTRS[a];
        var val = el.getAttribute(attr);
        if (!val) continue;
        var k2 = REVERSE[val.trim()];
        if (k2 && d[k2] && d[k2] !== val) el.setAttribute(attr, d[k2]);
      }
    }
    root.setAttribute("lang", lang);
    var title = document.querySelector("title");
    if (title) title.textContent = d.app_title || zh.app_title;
  }

  /* 供设置页调用：切换语言后立即重绘。要重载页面才能覆盖 tools.js 已输出的状态文案。 */
  function apply(p) {
    setPref(p);
    applyStatic();
    try { location.reload(); } catch (e) {}
  }

  window.__wowI18n = {
    t: t,
    dict: DICT,
    pref: pref,
    current: currentLang,
    system: systemLang,
    apply: apply,
    reverse: REVERSE
  };

  /* 首屏：DOM 就绪后替换静态文案 */
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", applyStatic);
  } else {
    applyStatic();
  }
})();
