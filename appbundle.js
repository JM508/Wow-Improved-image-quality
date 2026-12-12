/* 生成「画质提升」的独立应用包。包里只有这一个工具，站点的头尾、壁纸、
   返回链接、别的页面统统不带。桌面版和安卓版用的是同一个包。

     _appbundle/
       tools.js                      交互逻辑，和网站同一份
       tools/upscale/index.html      工具页，本脚本生成
       tools/upscale/upscalejs.es.js 库
       tools/upscale/js/*            onnxruntime wasm
       tools/upscale/models/...      两个 ONNX 模型

   样式不另写一套。site.css 末尾那段 .tool-* 直接截过来，再补站点主题变量的
   浅深两套取值。网站改了工具样式，重跑一次就同步了。

   用法：node appbundle.js
*/
const fs = require("fs");
const path = require("path");
const { I18N, LANG_ALIAS } = require("./i18n-data.js");
const { localizeTools } = require("./localize-tools.js");

const HERE = __dirname;
/* 应用自包含源码根。构建只读这里，不碰站点仓库 repo/：
   单拿这个应用仓库就能独立生成应用包，不依赖 Hugo、不依赖站点源码 checkout。
   要更新样式/结构/逻辑时，用 _refresh_appsrc.js 从站点重新固化到这里。 */
const SRC = path.join(HERE, "_appsrc");
const OUT = path.join(HERE, "_appbundle");

function must(cond, msg) {
  if (!cond) throw new Error(msg);
}

/* 1. 样式：站点工具页样式块，已固化在 _appsrc/page-tool.css */
function toolCss() {
  return fs.readFileSync(path.join(SRC, "page-tool.css"), "utf8");
}

/* 2. 结构：工具页 DOM 与使用说明，已固化在 _appsrc/page-tool.json。
      { html: 抠掉站点元素后的 .tool-root, about: 放进「关于→使用说明」的列表 } */
function toolMarkup() {
  return JSON.parse(fs.readFileSync(path.join(SRC, "page-tool.json"), "utf8"));
}

/* 3. 应用设置层
   这层只进应用包。浏览器里的工具页用不着「清缓存」「应用主题」这类东西。
   交互是右上角齿轮进设置列表，再点进「主题与外观」二级页，照手机系统设置的
   样子做：浅灰底、白卡片、分组小标题、右边箭头。颜色都复用站点主题变量，
   手动切深浅靠 html[data-theme]，主题色靠 --accent。 */

const GEAR = `  <button type="button" class="st-gear" id="st-open" aria-label="设置" title="设置">
    <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true" focusable="false">
      <g fill="currentColor">
        <circle cx="12" cy="12" r="8.6"/>
        <rect x="10.65" y="1.4" width="2.7" height="4.2" rx="0.7"/>
        <rect x="10.65" y="1.4" width="2.7" height="4.2" rx="0.7" transform="rotate(45 12 12)"/>
        <rect x="10.65" y="1.4" width="2.7" height="4.2" rx="0.7" transform="rotate(90 12 12)"/>
        <rect x="10.65" y="1.4" width="2.7" height="4.2" rx="0.7" transform="rotate(135 12 12)"/>
        <rect x="10.65" y="1.4" width="2.7" height="4.2" rx="0.7" transform="rotate(180 12 12)"/>
        <rect x="10.65" y="1.4" width="2.7" height="4.2" rx="0.7" transform="rotate(225 12 12)"/>
        <rect x="10.65" y="1.4" width="2.7" height="4.2" rx="0.7" transform="rotate(270 12 12)"/>
        <rect x="10.65" y="1.4" width="2.7" height="4.2" rx="0.7" transform="rotate(315 12 12)"/>
      </g>
      <circle class="st-gear-hole" cx="12" cy="12" r="3.1"/>
    </svg>
  </button>
`;

const SETTINGS_CSS = `
/* ══ 应用设置（只出现在桌面 / 安卓包里，站点不加载） ══
   形状照手机系统设置：浅灰底 + 白卡片 + 灰色分组标题 + 右侧箭头，
   行高 56、分割线从左侧 16px 起。 */
.tool-root { position: relative; }
/* 设置按钮钉在屏幕右上角：跟内容高低无关，页面滚动时也不跟着跑；
   位置让开刘海，孔挖页面底色 */
.st-gear {
  position: fixed;
  top: calc(var(--sat, env(safe-area-inset-top, 0px)) + 8px);
  right: 12px;
  z-index: 30;
  display: flex; align-items: center; justify-content: center;
  width: 44px; height: 44px; padding: 0; margin: 0;
  color: var(--secondary, #8e8e93);
  background: transparent; border: 0; border-radius: 12px;
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.st-gear:active { background: rgba(127, 127, 127, 0.14); }
.st-gear svg { display: block; }
/* 齿轮中间的孔拿卡片底色挖，卡片是纯色，跟着 --entry 一起变深浅 */
.st-gear-hole { fill: var(--entry, #fff); }

.st-layer {
  position: fixed; inset: 0; z-index: 80;
  overflow-y: auto; -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
  padding-bottom: calc(var(--sab, env(safe-area-inset-bottom, 0px)) + 28px);
  background: var(--page, #f3f4f6);
  color: var(--text, #1a1c1f);
}
.st-layer[hidden] { display: none; }
.st-page { width: 100%; max-width: 560px; margin: 0 auto; }
.st-page[hidden] { display: none; }

/* 标题栏比安全区再往上收 8px：安全区高度本身包含状态栏图标下的留白，
   整段吃满会显得标题悬在中间。收 8px 仍不会压到状态栏图标。 */
.st-bar {
  position: sticky; top: 0; z-index: 3;
  display: grid; grid-template-columns: 44px 1fr 44px; align-items: center;
  height: calc(52px + max(0px, calc(var(--sat, env(safe-area-inset-top, 0px)) - 8px)));
  padding: max(0px, calc(var(--sat, env(safe-area-inset-top, 0px)) - 8px)) 6px 0;
  background: var(--page, #f3f4f6);
}
.st-title {
  margin: 0; text-align: center;
  font-size: 19px; font-weight: 700; letter-spacing: 0.02em;
}
.st-back {
  display: flex; align-items: center; justify-content: center;
  width: 44px; height: 44px; padding: 0;
  color: var(--text, #1a1c1f);
  background: transparent; border: 0; border-radius: 12px;
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.st-back svg { display: block; }
.st-back:active { background: rgba(127, 127, 127, 0.14); }

.st-body { padding: 2px 16px 0; }
.st-group {
  margin: 20px 4px 8px;
  font-size: 13px; font-weight: 400;
  color: var(--secondary, #8e8e93);
}
.st-card { overflow: hidden; background: var(--entry, #fff); border-radius: 10px; }
.st-row {
  position: relative;
  display: flex; align-items: center; gap: 10px;
  width: 100%; min-height: 58px; padding: 12px 14px 12px 16px;
  font: inherit; color: inherit; text-align: left;
  background: transparent; border: 0; cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.st-row + .st-row::before {
  content: ""; position: absolute; top: 0; left: 16px; right: 0; height: 1px;
  background: var(--border, #e5e5e7);
}
.st-row:active { background: rgba(127, 127, 127, 0.1); }
.st-row-static, .st-row-static:active { background: transparent; cursor: default; }
/* .st-row 自己带 display:flex，把 [hidden] 的 display:none 盖掉了，补一条 */
.st-row[hidden] { display: none; }
.st-row-t {
  flex: 1 1 auto; min-width: 0;
  display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px;
  font-size: 16px; line-height: 1.4;
}
.st-row-s { font-size: 12.5px; line-height: 1.4; color: var(--secondary, #8e8e93); }
/* 标题一行、小字另起一行（保存目录 / 通知栏进度 / 导出日志用） */
.st-row-t.is-col { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; }
.st-row-t.is-col .st-row-s { display: block; }
.st-row-v { flex: 0 0 auto; font-size: 15px; color: var(--secondary, #8e8e93); }
.st-chev { flex: 0 0 auto; width: 18px; height: 18px; opacity: 0.5; }

/* 主题色：图标 + 标题一行，点标题收起/展开下面的动态色彩 */
.st-tone-h {
  display: flex; align-items: center; gap: 12px;
  width: 100%; min-height: 60px; padding: 12px 16px;
  font: inherit; color: inherit; text-align: left;
  background: transparent; border: 0; cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.st-tone-h:active { background: rgba(127, 127, 127, 0.08); }
.st-tone-i { flex: 0 0 auto; width: 24px; height: 24px; color: var(--accent, #0a84ff); }
.st-tone-t { flex: 1 1 auto; font-size: 16px; font-weight: 600; }
.st-tone-c { transition: transform 0.2s ease; }
.st-tone-h[aria-expanded="false"] .st-tone-c { transform: rotate(180deg); }
.st-tone-b { border-top: 1px solid var(--border, #e5e5e7); }
.st-tone-b[hidden] { display: none; }
/* 展开后第一行不再画分隔线，上面那条已经画过了 */
.st-tone-b .st-row::before { display: none; }

/* 外观模式：说明一行 + 三段并排的选择块 */
.st-hint {
  margin: 0; padding: 14px 16px 12px;
  font-size: 13.5px; line-height: 1.45;
  color: var(--secondary, #8e8e93);
}
.st-seg { display: flex; gap: 8px; padding: 0 14px 14px; }
.st-seg-b {
  flex: 1 1 0; min-width: 0; min-height: 54px; padding: 0 8px;
  font: inherit; font-size: 14.5px; font-weight: 600;
  color: var(--text, #1a1c1f);
  background: transparent; border: 1px solid var(--border, #d8dbe0);
  border-radius: 10px; cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition: background-color 0.16s ease, color 0.16s ease;
}
.st-seg-b:active { filter: brightness(0.97); }
.st-seg-b[aria-checked="true"] {
  color: var(--accent, #0a84ff);
  background: var(--accent-soft, rgba(10, 132, 255, 0.14));
  border-color: transparent;
}

/* 诊断日志页 */
.st-diag-desc {
  margin: 4px 4px 12px; font-size: 12.5px; line-height: 1.55;
  color: var(--secondary, #8e8e93);
}
.st-diag-env {
  margin: 0 0 12px; padding: 12px; border-radius: 10px;
  background: var(--entry, #fff);
  font: 11.5px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: pre-wrap; word-break: break-all;
  color: var(--text, #1a1c1f);
}
.st-diag-acts { display: flex; gap: 8px; margin-bottom: 16px; }
.st-diag-btn {
  flex: 1 1 0; min-width: 0; min-height: 44px; padding: 0 6px;
  font: inherit; font-size: 13.5px; font-weight: 600;
  color: var(--text, #1a1c1f); background: var(--entry, #fff);
  border: 1px solid var(--border, #e5e5e7); border-radius: 10px;
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.st-diag-btn:active { filter: brightness(0.97); }
.st-diag-btn.is-primary {
  color: var(--accent, #0a84ff);
  background: var(--accent-soft, rgba(10, 132, 255, 0.14));
  border-color: transparent;
}
.st-diag-btn:disabled { opacity: 0.45; }
.st-diag-list { overflow: hidden; background: var(--entry, #fff); border-radius: 10px; }
.st-diag-item { padding: 10px 12px; }
.st-diag-item + .st-diag-item { border-top: 1px solid var(--border, #e5e5e7); }
.st-diag-meta {
  display: flex; gap: 8px; align-items: baseline;
  font: 11.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--secondary, #8e8e93);
}
.st-diag-lv { font-weight: 700; color: var(--secondary, #8e8e93); }
.st-diag-lv.is-warn { color: #b26a00; }
.st-diag-lv.is-error, .st-diag-lv.is-crash { color: #c62828; }
html[data-theme="dark"] .st-diag-lv.is-warn { color: #e0a040; }
html[data-theme="dark"] .st-diag-lv.is-error,
html[data-theme="dark"] .st-diag-lv.is-crash { color: #ff8a80; }
.st-diag-msg {
  margin-top: 4px; font-size: 13px; line-height: 1.45;
  white-space: pre-wrap; word-break: break-word;
}
.st-diag-empty {
  margin: 0; padding: 24px 16px; text-align: center;
  font-size: 13px; color: var(--secondary, #8e8e93);
}

/* 性能与内存保护页 */
.st-sel {
  flex: 0 0 auto; min-width: 92px; min-height: 34px; padding: 0 8px;
  font: inherit; font-size: 14px;
  color: var(--text, #1a1c1f);
  background: var(--tertiary, #f2f3f5);
  border: 1px solid var(--border, #e0e0e0); border-radius: 8px;
  -webkit-appearance: none; appearance: none;
}

/* 语言选项行：右端的对勾只在选中项显示 */
.st-lang-row { cursor: pointer; }
.st-lang-tick { flex: 0 0 auto; color: var(--accent, #0a84ff); visibility: hidden; }
.st-lang-row.is-on .st-lang-tick { visibility: visible; }

/* 开关：51×31 的胶囊，27 的滑块，深色下也是这一套 */
.st-sw {
  position: relative; flex: 0 0 auto;
  width: 51px; height: 31px; padding: 0; margin: 0;
  background: rgba(120, 120, 128, 0.32);
  border: 0; border-radius: 999px; cursor: pointer;
  transition: background-color 0.22s ease;
  -webkit-tap-highlight-color: transparent;
}
.st-sw.is-on { background: var(--accent, #0a84ff); }
.st-sw[aria-disabled="true"] { opacity: 0.45; cursor: default; }
.st-sw-k {
  position: absolute; top: 2px; left: 2px;
  width: 27px; height: 27px; border-radius: 50%;
  background: #fff;
  box-shadow: 0 3px 8px rgba(0, 0, 0, 0.15), 0 1px 1px rgba(0, 0, 0, 0.16);
  transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.3, 1);
}
.st-sw.is-on .st-sw-k { transform: translateX(20px); }

.st-toast {
  position: fixed; left: 50%; bottom: calc(var(--sab, env(safe-area-inset-bottom, 0px)) + 34px);
  z-index: 120; max-width: 78vw;
  margin: 0; padding: 10px 18px;
  font-size: 13px; line-height: 1.4; color: #fff;
  background: rgba(30, 30, 34, 0.92); border-radius: 999px;
  opacity: 0; pointer-events: none;
  transform: translate(-50%, 10px);
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.st-toast.is-on { opacity: 1; transform: translate(-50%, 0); }

/* 说明页：从工具页搬过来的列表，塞进卡片 */
.st-about-card { padding: 16px 18px 18px; }
.st-about-card .tool-list { padding-left: 16px; font-size: 13.5px; line-height: 1.9; }
.st-about-card .tool-list li + li { margin-top: 8px; }

/* 发现新版本：底部弹出（bottom sheet）；确认弹窗仍居中 */
.st-modal {
  position: fixed; inset: 0; z-index: 200;
  display: flex; align-items: center; justify-content: center;
  padding: 24px; background: rgba(0, 0, 0, 0.42);
}
.st-modal[hidden] { display: none; }
.st-modal.st-sheet { align-items: flex-end; padding: 0; }
.st-dlg {
  width: 100%; max-width: 320px;
  padding: 22px 20px 16px;
  background: var(--entry, #fff);
  border-radius: 16px;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.28);
  animation: st-pop 0.18s ease-out;
}
/* 底部弹出：贴底、顶部圆角、垫安全区，从屏幕下沿滑上来 */
.st-modal.st-sheet .st-dlg {
  max-width: 560px;
  padding: 10px 20px calc(14px + var(--sab, env(safe-area-inset-bottom, 0px)));
  border-radius: 20px 20px 0 0;
  max-height: 88vh; overflow-y: auto;
  box-shadow: 0 -12px 40px rgba(0, 0, 0, 0.24);
  animation: st-up 0.26s cubic-bezier(0.22, 0.8, 0.24, 1);
}
.st-dlg-grab {
  display: block; width: 36px; height: 4px; margin: 0 auto 14px;
  border-radius: 2px; background: var(--secondary, #c7c7cc); opacity: 0.5;
}
@keyframes st-up {
  from { transform: translateY(100%); }
  to { transform: translateY(0); }
}
@keyframes st-pop {
  from { opacity: 0; transform: scale(0.96); }
  to { opacity: 1; transform: scale(1); }
}
.st-dlg-h { margin: 0 0 8px; font-size: 17px; font-weight: 700; text-align: center; }
.st-dlg-p {
  margin: 0; font-size: 14px; line-height: 1.55;
  color: var(--secondary, #8e8e93); text-align: center;
}
/* 更新日志：独立卡片，跟正文分开。长日志给个上限，弹窗不能顶到屏幕顶端。
   高度按「弹窗再高 1/4、增量全给日志」定：42vh + 17vh = 59vh，
   真实 2.05 正文能多显示一屏段落，仍留出标题/按钮的位置。 */
.st-dlg-log {
  margin: 14px 0 0; padding: 12px 14px; text-align: left;
  background: var(--entry, #f5f5f7);
  border: 1px solid var(--border, #e5e5e7);
  border-radius: 14px;
  max-height: 59vh; overflow-y: auto;
  -webkit-overflow-scrolling: touch;
}
.st-dlg-log-t {
  margin: 0 0 6px; font-size: 12px; font-weight: 600;
  color: var(--secondary, #8e8e93);
}
.st-dlg-log-b { font-size: 13.5px; line-height: 1.7; color: var(--text, #1f1f1f); }
.st-dlg-log-b .lg-h { margin: 10px 0 2px; font-weight: 600; font-size: 13px; }
.st-dlg-log-b .lg-h:first-child { margin-top: 0; }
.st-dlg-log-b .lg-li { display: flex; gap: 8px; margin: 3px 0; }
.st-dlg-log-b .lg-li > i {
  flex: none; width: 4px; height: 4px; margin-top: 9px; border-radius: 50%;
  background: var(--secondary, #8e8e93);
}
.st-dlg-log-b .lg-li > span { flex: 1 1 auto; min-width: 0; }
.st-dlg-log-b .lg-p { margin: 4px 0; }
.st-dlg-size {
  margin: 8px 0 0; font-size: 12px; text-align: center;
  color: var(--secondary, #8e8e93);
}
.st-dlg-size:empty { display: none; }
/* 线路测速状态：跟大小同行的小字，测速中/最快线路都放这儿 */
.st-dlg-speed {
  margin: 4px 0 0; font-size: 12px; text-align: center;
  color: var(--secondary, #8e8e93);
  font-variant-numeric: tabular-nums;
}
.st-dlg-speed[hidden] { display: none; }
/* 确认弹窗没有备注那一行，正文自己把下边距撑开 */
#st-cf .st-dlg-p { margin-bottom: 18px; }
.st-dlg-prog { margin: 4px 0 16px; }
.st-dlg-prog[hidden] { display: none; }
.st-dlg-track {
  height: 6px; border-radius: 3px; overflow: hidden;
  background: var(--tertiary, #f2f3f5);
}
.st-dlg-fill {
  display: block; height: 100%; width: 0;
  border-radius: 3px; background: var(--accent, #0a84ff);
  transition: width 0.3s ease;
}
.st-dlg-prog-t {
  margin: 8px 0 0; font-size: 12.5px; line-height: 1.4;
  color: var(--secondary, #8e8e93); text-align: center;
  font-variant-numeric: tabular-nums;
}
.st-dlg-btn {
  display: block; width: 100%; min-height: 44px; padding: 0 10px;
  font: inherit; font-size: 15px; font-weight: 600;
  color: var(--text, #1a1c1f);
  background: var(--tertiary, #f2f3f5);
  border: 0; border-radius: 10px;
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.st-dlg-btn:active { filter: brightness(0.94); }
.st-dlg-btn[disabled] { opacity: 0.55; cursor: default; filter: none; }
.st-dlg-primary { color: #fff; background: var(--accent, #0a84ff); }
.st-dlg-sub { display: flex; gap: 10px; margin-top: 10px; }
.st-dlg-link {
  flex: 1 1 0; min-height: 38px; padding: 0 4px;
  font: inherit; font-size: 13px; font-weight: 500;
  color: var(--secondary, #8e8e93);
  background: transparent; border: 0; border-radius: 8px;
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.st-dlg-link:active { opacity: 0.65; }
.st-dlg-link[hidden] { display: none; }

/* 支持开发页：顶上一条实心主题色横幅，下面一张收款码卡片。
   横幅不用渐变：强调色会跟着动态色彩换，写死的第二档颜色会打架。 */
.st-sup-head {
  position: relative; overflow: hidden;
  display: flex; align-items: center; gap: 14px;
  margin: 4px 0 14px; padding: 18px;
  border-radius: 16px;
  background: var(--accent, #0a84ff);
  color: #fff;
}
.st-sup-head::after {
  content: ""; position: absolute; top: -46px; right: -34px;
  width: 128px; height: 128px; border-radius: 50%;
  background: rgba(255, 255, 255, 0.15);
  pointer-events: none;
}
.st-sup-ico {
  position: relative; z-index: 1;
  display: flex; align-items: center; justify-content: center;
  flex: 0 0 auto; width: 44px; height: 44px;
  border-radius: 50%; background: rgba(255, 255, 255, 0.22);
}
.st-sup-ht {
  position: relative; z-index: 1;
  display: flex; flex-direction: column; gap: 5px; min-width: 0;
}
.st-sup-t { font-size: 17px; font-weight: 600; }
.st-sup-s { font-size: 12.5px; line-height: 1.4; color: rgba(255, 255, 255, 0.86); }

.st-sup-card { padding: 20px 18px 18px; text-align: center; }
.st-sup-ct { margin: 0 0 14px; font-size: 15px; font-weight: 600; }
/* 码图下面垫一块白：图若是透明底，深色模式里也得能扫 */
.st-sup-qr {
  display: flex; align-items: center; justify-content: center;
  width: 236px; height: 236px; margin: 0 auto;
  background: #fff; border-radius: 14px;
}
.st-sup-qr img { display: block; width: 216px; height: 216px; object-fit: contain; }
.st-sup-hint {
  margin: 14px 0 0;
  font-size: 12.5px; line-height: 1.55;
  color: var(--secondary, #8e8e93);
}
.st-sup-empty {
  margin-top: 14px; padding: 24px 18px;
  font-size: 13px; line-height: 1.6; text-align: center;
  color: var(--secondary, #8e8e93);
  background: var(--tertiary, #f2f3f5);
  border-radius: 12px;
}
.st-sup-empty[hidden] { display: none; }

.st-sup-note {
  display: flex; align-items: flex-start; gap: 8px;
  margin-top: 14px; padding: 14px 16px;
  border-radius: 12px;
  background: var(--accent-soft, rgba(10, 132, 255, 0.14));
  font-size: 13px; line-height: 1.6;
  color: var(--secondary, #6b7280);
}
.st-sup-note p { margin: 0; }
.st-sup-note svg { flex: 0 0 auto; margin-top: 2px; color: var(--accent, #0a84ff); }
/* ══ 历史记录（设置里的二级页）══ */
/* 右侧文字按钮（选择 / 清空）需要 auto 列，否则 44px 装不下两个汉字会竖排 */
#st-hist .st-bar, #st-diag .st-bar { grid-template-columns: 44px 1fr auto; padding-right: 12px; }
.st-hist-pick {
  justify-self: end; min-height: 36px; padding: 0 10px;
  font: inherit; font-size: 14px; color: var(--primary, #4f8cff);
  background: transparent; border: 0; border-radius: 10px; cursor: pointer;
  /* 标题栏右侧列按内容自适应，但按钮自己不能被挤成两行（「清空」曾竖排） */
  white-space: nowrap; line-height: 1;
  -webkit-tap-highlight-color: transparent;
}
.st-hist-pick:active { background: rgba(127, 127, 127, 0.12); }
.tool-hist-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; padding-top: 8px; }
.tool-hist-cell {
  position: relative; padding: 0; overflow: hidden; aspect-ratio: 1 / 1;
  background: var(--tertiary, #ececec); border: 0; border-radius: 12px;
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.tool-hist-cell img { display: block; width: 100%; height: 100%; object-fit: cover; }
.tool-hist-cap {
  position: absolute; left: 0; right: 0; bottom: 0; padding: 4px 7px;
  font-size: 10px; line-height: 1.3; text-align: left; color: #fff;
  font-variant-numeric: tabular-nums;
  background: linear-gradient(to top, rgba(0, 0, 0, 0.62), transparent);
}
/* 选择模式：选中描边 + 右上角勾 */
.tool-hist-cell.is-sel { outline: 3px solid var(--primary, #4f8cff); outline-offset: -3px; }
.tool-hist-tick {
  display: none; position: absolute; top: 6px; right: 6px;
  width: 22px; height: 22px; border-radius: 50%;
  background: var(--primary, #4f8cff); border: 2px solid #fff;
  align-items: center; justify-content: center;
}
.tool-hist-cell.is-sel .tool-hist-tick { display: flex; }
.tool-hist-tick::after {
  content: ""; width: 6px; height: 10px; margin-top: -2px;
  border: solid #fff; border-width: 0 2px 2px 0; transform: rotate(45deg);
}
.tool-hist-empty { margin: 0; padding: 40px 0; font-size: 13px; text-align: center; color: var(--secondary, #8e8e93); }
.tool-hist-empty[hidden] { display: none; }
/* 右下角删除：进选择模式才出现 */
.st-hist-actions {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 84;
  display: flex; justify-content: center;
  padding: 12px 16px calc(var(--sab, env(safe-area-inset-bottom, 0px)) + 16px);
  background: linear-gradient(to top, var(--page, #f3f4f6) 55%, transparent);
}
.st-hist-actions[hidden] { display: none; }
.st-hist-del {
  min-width: 160px; min-height: 44px; padding: 0 24px;
  font: inherit; font-size: 15px; font-weight: 600; color: #fff;
  background: #d94841; border: 0; border-radius: 999px;
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.st-hist-del:disabled { opacity: 0.45; cursor: default; }

/* 查看大图：整层盖住，顶部与底部让开系统栏 */
.tool-view { position: fixed; inset: 0; z-index: 90; display: flex; flex-direction: column; background: rgba(8, 10, 14, 0.975); }
.tool-view[hidden] { display: none; }
.tool-view-top { display: flex; justify-content: flex-end; padding: calc(var(--sat, env(safe-area-inset-top, 0px)) + 8px) 12px 8px; }
.tool-view-img { flex: 1 1 auto; width: 100%; min-height: 0; object-fit: contain; }
.tool-view-bar {
  display: flex; align-items: center; gap: 10px;
  padding: 10px 14px calc(var(--sab, env(safe-area-inset-bottom, 0px)) + 14px);
}
.tool-view-meta {
  flex: 1 1 auto; min-width: 0; font-size: 12px; line-height: 1.5; color: rgba(255, 255, 255, 0.72);
  font-variant-numeric: tabular-nums;
}
.tool-view-meta > span { display: block; }
.tool-view-btn {
  flex: 0 0 auto; white-space: nowrap;
  min-height: 38px; padding: 0 18px; font: inherit; font-size: 14px; font-weight: 600;
  color: #fff; background: rgba(255, 255, 255, 0.14);
  border: 1px solid rgba(255, 255, 255, 0.28); border-radius: 999px;
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.tool-view-btn.is-save { background: var(--primary, #4f8cff); border-color: transparent; }

.st-sup-thanks {
  margin: 18px 0 0; text-align: center;
  font-size: 13.5px; color: var(--secondary, #8e8e93);
}
.st-sup-save {
  display: flex; align-items: center; justify-content: center;
  width: 100%; height: 50px; margin-top: 18px;
  font: inherit; font-size: 15px; font-weight: 600;
  color: #fff; background: var(--accent, #0a84ff);
  border: 0; border-radius: 12px;
  cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.st-sup-save:active { filter: brightness(0.94); }
.st-sup-save[hidden] { display: none; }

@media (max-width: 520px) {
  .st-title { font-size: 18px; }
  .st-body { padding: 0 12px; }
}
`;

/* 历史记录页：设置里的二级页，从通用设置点进来。
   数据仍由原生存一份，站点版没有这套东西（没有原生存储），整块由脚本判断能力后显示。 */
const HISTORY_HTML = `
  <section class="st-page" id="st-hist" hidden>
    <header class="st-bar">
      <button type="button" class="st-back" id="st-hist-back" aria-label="返回">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      <h2 class="st-title">历史记录</h2>
      <button type="button" class="st-hist-pick" id="st-hist-pick">选择</button>
    </header>
    <div class="st-body">
      <div class="tool-hist-grid" id="tol-hist-grid"></div>
      <p class="tool-hist-empty" id="tol-hist-empty">还没有记录，算过的图会留在这里</p>
    </div>
    <div class="st-hist-actions" id="st-hist-actions" hidden>
      <button type="button" class="st-hist-del" id="st-hist-del" disabled>删除</button>
    </div>
  </section>`;

const HISTORY_VIEW = `
<div class="tool-view" id="tol-view" hidden>
  <div class="tool-view-top">
    <button type="button" class="tool-view-btn" id="tol-view-x">关闭</button>
  </div>
  <img class="tool-view-img" id="tol-view-img" alt="历史记录中的图片">
  <div class="tool-view-bar">
    <span class="tool-view-meta" id="tol-view-meta"></span>
    <button type="button" class="tool-view-btn is-save" id="tol-view-save">保存</button>
  </div>
</div>`;

const SETTINGS_HTML = (aboutList) => `
<div class="st-layer" id="st-layer" hidden>
  <section class="st-page" id="st-main">
    <header class="st-bar">
      <button type="button" class="st-back" id="st-close" aria-label="关闭设置">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      <h2 class="st-title">设置</h2>
    </header>
    <div class="st-body">
      <p class="st-group">外观</p>
      <div class="st-card">
        <button type="button" class="st-row" id="st-go-theme">
          <span class="st-row-t is-col">
            <span>主题与外观</span>
            <span class="st-row-s">主题色、动态色彩与深色模式</span>
          </span>
          <span class="st-row-v" id="st-theme-val">跟随系统</span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>
        </button>
        <button type="button" class="st-row" id="st-go-lang">
          <span class="st-row-t is-col">
            <span>语言/Language</span>
            <span class="st-row-s">应用界面的显示语言</span>
          </span>
          <span class="st-row-v" id="st-lang-val">跟随系统</span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>
        </button>
      </div>

      <p class="st-group">通用与任务</p>
      <div class="st-card">
        <button type="button" class="st-row" id="st-go-hist">
          <span class="st-row-t is-col">
            <span>画质提升历史记录</span>
            <span class="st-row-s">查看以前提升过的图片</span>
          </span>
          <span class="st-row-v" id="st-hist-count"></span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>
        </button>
        <div class="st-row" id="st-notif">
          <span class="st-row-t is-col">
            <span>通知栏提醒（进度与完成）</span>
            <span class="st-row-s" id="st-notif-s">未开启，画质提升通知将不可见</span>
          </span>
          <button type="button" class="st-sw" id="st-sw-notif" role="switch"
                  aria-checked="false" aria-label="通知栏提醒（进度与完成）"><span class="st-sw-k"></span></button>
        </div>
        <button type="button" class="st-row" id="st-notif-set">
          <span class="st-row-t is-col">
            <span>系统通知设置</span>
            <span class="st-row-s">没有声音或横幅时，把本应用的通知级别调成「高」</span>
          </span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>
        </button>
      </div>

      <p class="st-group">性能与存储</p>
      <div class="st-card">
        <button type="button" class="st-row" id="st-go-perf">
          <span class="st-row-t is-col">
            <span>性能与内存保护</span>
            <span class="st-row-s">按设备调节算力与内存占用，减少卡顿与崩溃</span>
          </span>
          <span class="st-row-v" id="st-perf-val">默认</span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>
        </button>
        <div class="st-row" id="st-keep">
          <span class="st-row-t is-col">
            <span>锁屏后保持画质提升</span>
            <span class="st-row-s" id="st-keep-s">开启后下载时获取 WakeLock 维持网络，并可加入「忽略电池优化」白名单</span>
          </span>
          <button type="button" class="st-sw" id="st-sw-keep" role="switch"
                  aria-checked="false" aria-label="锁屏后保持画质提升"><span class="st-sw-k"></span></button>
        </div>
        <button type="button" class="st-row" id="st-dir">
          <span class="st-row-t is-col">
            <span>保存目录</span>
            <span class="st-row-s" id="st-dir-s">下载/Wow画质提升</span>
          </span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>
        </button>
        <button type="button" class="st-row" id="st-dir-reset" hidden>
          <span class="st-row-t">恢复默认保存目录</span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>
        </button>
        <button type="button" class="st-row" id="st-clear">
          <span class="st-row-t">清除缓存</span>
          <span class="st-row-v" id="st-cache-val">—</span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>
        </button>
      </div>

      <p class="st-group">关于与支持</p>
      <div class="st-card">
        <button type="button" class="st-row" id="st-update">
          <span class="st-row-t">检查更新</span>
          <span class="st-row-v" id="st-update-val">—</span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>
        </button>
        <div class="st-row" id="st-auto">
          <span class="st-row-t">启动时自动检查更新</span>
          <button type="button" class="st-sw" id="st-sw-autoupd" role="switch"
                  aria-checked="true" aria-label="启动时自动检查更新"><span class="st-sw-k"></span></button>
        </div>
        <div class="st-row" id="st-clear-apk">
          <span class="st-row-t is-col">
            <span>清除旧版安装包</span>
            <span class="st-row-s">安装到新版本后，旧版安装包自动清除</span>
          </span>
          <button type="button" class="st-sw" id="st-sw-autoclean" role="switch"
                  aria-checked="true" aria-label="清除旧版安装包"><span class="st-sw-k"></span></button>
        </div>
        <button type="button" class="st-row" id="st-github">
          <span class="st-row-t is-col">
            <span>GitHub 仓库</span>
            <span class="st-row-s">源码与更新记录</span>
          </span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M14 5h5v5"/><path d="M19 5l-8 8"/><path d="M18 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>
        </button>
        <button type="button" class="st-row" id="st-feedback">
          <span class="st-row-t is-col">
            <span>问题反馈</span>
            <span class="st-row-s">前往 GitHub 提交 Issue，自动附带机型与脱敏异常摘要</span>
          </span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>
        </button>
        <button type="button" class="st-row" id="st-go-diag">
          <span class="st-row-t is-col">
            <span>诊断日志</span>
            <span class="st-row-s">查看、复制、分享或导出本地脱敏运行记录</span>
          </span>
          <span class="st-row-v" id="st-diag-count"></span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>
        </button>
        <button type="button" class="st-row" id="st-go-support">
          <span class="st-row-t is-col">
            <span>支持开发</span>
            <span class="st-row-s">微信扫码，支持继续维护</span>
          </span>
          <svg class="st-chev" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>
        </button>
      </div>
    </div>
  </section>

  ${HISTORY_HTML}

  <section class="st-page" id="st-diag" hidden>
    <header class="st-bar">
      <button type="button" class="st-back" id="st-diag-back" aria-label="返回">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      <h2 class="st-title">诊断日志</h2>
      <button type="button" class="st-hist-pick" id="st-diag-clear">清空</button>
    </header>
    <div class="st-body">
      <p class="st-diag-desc">日志只保存在本机，上限 256 KB 自动滚动覆盖，不主动上传；写盘前已自动脱敏令牌与密钥。</p>
      <pre class="st-diag-env" id="st-diag-env"></pre>
      <div class="st-diag-acts">
        <button type="button" class="st-diag-btn" id="st-diag-copy">复制全部</button>
        <button type="button" class="st-diag-btn" id="st-diag-share">分享文件</button>
        <button type="button" class="st-diag-btn is-primary" id="st-diag-save">保存到下载</button>
      </div>
      <div class="st-diag-list" id="st-diag-list" hidden></div>
      <p class="st-diag-empty" id="st-diag-empty">暂无运行或异常记录</p>
    </div>
  </section>

  <section class="st-page" id="st-theme" hidden>
    <header class="st-bar">
      <button type="button" class="st-back" id="st-theme-back" aria-label="返回">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      <h2 class="st-title">主题与外观</h2>
    </header>
    <div class="st-body">
      <div class="st-card">
        <button type="button" class="st-tone-h" id="st-tone-h" aria-expanded="true"
                aria-controls="st-tone-b">
          <svg class="st-tone-i" viewBox="0 0 24 24" fill="none" stroke="currentColor"
               stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
               aria-hidden="true" focusable="false">
            <path d="M12 3a9 9 0 1 0 0 18h1.7a2.3 2.3 0 0 0 0-4.6h-1.4a2.3 2.3 0 0 1 0-4.6h3.4A5.3 5.3 0 0 0 21 6.5C21 4.6 17 3 12 3Z"/>
            <circle cx="7.6" cy="11" r="1.1"/><circle cx="10.2" cy="7.2" r="1.1"/>
            <circle cx="14.4" cy="6.6" r="1.1"/><circle cx="17.4" cy="9.2" r="1.1"/>
          </svg>
          <span class="st-tone-t">主题色</span>
          <svg class="st-chev st-tone-c" viewBox="0 0 24 24" width="18" height="18" fill="none"
               stroke="currentColor" stroke-width="2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6 15l6-6 6 6"/></svg>
        </button>
        <div class="st-tone-b" id="st-tone-b">
          <div class="st-row st-row-static">
            <span class="st-row-t is-col">
              <span>动态色彩</span>
              <span class="st-row-s" id="st-tone-s">从系统壁纸自动取色</span>
            </span>
            <button type="button" class="st-sw" id="st-sw-tone" role="switch"
                    aria-checked="false" aria-label="动态色彩"><span class="st-sw-k"></span></button>
          </div>
        </div>
      </div>

      <p class="st-group">外观模式</p>
      <div class="st-card">
        <p class="st-hint">选择应用的明暗外观</p>
        <div class="st-seg" role="radiogroup" aria-label="外观模式">
          <button type="button" class="st-seg-b" data-mode="follow" role="radio"
                  aria-checked="true">跟随系统</button>
          <button type="button" class="st-seg-b" data-mode="light" role="radio"
                  aria-checked="false">浅色</button>
          <button type="button" class="st-seg-b" data-mode="dark" role="radio"
                  aria-checked="false">深色</button>
        </div>
      </div>
    </div>
  </section>

  <section class="st-page" id="st-lang" hidden>
    <header class="st-bar">
      <button type="button" class="st-back" id="st-lang-back" aria-label="返回">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      <h2 class="st-title">语言/Language</h2>
    </header>
    <div class="st-body">
      <div class="st-card">
        <button type="button" class="st-row st-lang-row" data-lang="follow">
          <span class="st-row-t">跟随系统</span>
          <svg class="st-lang-tick" viewBox="0 0 24 24" width="20" height="20" fill="none"
               stroke="currentColor" stroke-width="2.2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 13l4 4L19 7"/></svg>
        </button>
        <button type="button" class="st-row st-lang-row" data-lang="zh-CN">
          <span class="st-row-t">简体中文</span>
          <svg class="st-lang-tick" viewBox="0 0 24 24" width="20" height="20" fill="none"
               stroke="currentColor" stroke-width="2.2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 13l4 4L19 7"/></svg>
        </button>
        <button type="button" class="st-row st-lang-row" data-lang="zh-TW">
          <span class="st-row-t">繁體中文</span>
          <svg class="st-lang-tick" viewBox="0 0 24 24" width="20" height="20" fill="none"
               stroke="currentColor" stroke-width="2.2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 13l4 4L19 7"/></svg>
        </button>
        <button type="button" class="st-row st-lang-row" data-lang="en">
          <span class="st-row-t">English</span>
          <svg class="st-lang-tick" viewBox="0 0 24 24" width="20" height="20" fill="none"
               stroke="currentColor" stroke-width="2.2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 13l4 4L19 7"/></svg>
        </button>
        <button type="button" class="st-row st-lang-row" data-lang="ja">
          <span class="st-row-t">日本語</span>
          <svg class="st-lang-tick" viewBox="0 0 24 24" width="20" height="20" fill="none"
               stroke="currentColor" stroke-width="2.2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 13l4 4L19 7"/></svg>
        </button>
        <button type="button" class="st-row st-lang-row" data-lang="es">
          <span class="st-row-t">Español</span>
          <svg class="st-lang-tick" viewBox="0 0 24 24" width="20" height="20" fill="none"
               stroke="currentColor" stroke-width="2.2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 13l4 4L19 7"/></svg>
        </button>
        <button type="button" class="st-row st-lang-row" data-lang="hi">
          <span class="st-row-t">हिन्दी</span>
          <svg class="st-lang-tick" viewBox="0 0 24 24" width="20" height="20" fill="none"
               stroke="currentColor" stroke-width="2.2" stroke-linecap="round"
               stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 13l4 4L19 7"/></svg>
        </button>
      </div>
    </div>
  </section>

  <section class="st-page" id="st-support" hidden>
    <header class="st-bar">
      <button type="button" class="st-back" id="st-support-back" aria-label="返回">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      <h2 class="st-title">支持开发</h2>
    </header>
    <div class="st-body">
      <div class="st-sup-head">
        <span class="st-sup-ico">
          <svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor"
               stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"
               aria-hidden="true" focusable="false">
            <path d="M12 19.6C9.2 17.4 5 14.2 5 10.8A3.6 3.6 0 0 1 12 8.4a3.6 3.6 0 0 1 7 2.4c0 3.4-4.2 6.6-7 8.8Z"/>
            <path d="M9 12.4c1.2.7 2.8.6 3.8-.2"/>
          </svg>
        </span>
        <span class="st-sup-ht">
          <span class="st-sup-t">支持开发</span>
          <span class="st-sup-s">你的支持，是这个工具继续维护下去的动力</span>
        </span>
      </div>

      <div class="st-card st-sup-card" id="st-sup-card">
        <p class="st-sup-ct">微信扫码</p>
        <div class="st-sup-qr">
          <img id="st-sup-img" src="../../support/wechat.png" alt="微信收款码" width="216" height="216">
        </div>
        <p class="st-sup-hint">保存到相册后，打开微信「扫一扫」，右上角相册里选这张图即可</p>
      </div>

      <div class="st-sup-empty" id="st-sup-empty" hidden>
        收款码还没有放进应用，这一项暂时是空的。
      </div>

      <div class="st-sup-note">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
             stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>
        </svg>
        <p>画质提升完全免费，所有功能都不需要付费。觉得有用、愿意的话，可以扫码支持一下。</p>
      </div>

      <p class="st-sup-thanks">感谢每一份支持</p>

      <button type="button" class="st-sup-save" id="st-sup-save">保存收款码到相册</button>
    </div>
  </section>

  <section class="st-page" id="st-perf" hidden>
    <header class="st-bar">
      <button type="button" class="st-back" id="st-perf-back" aria-label="返回">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
             aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      <h2 class="st-title">性能与内存保护</h2>
    </header>
    <div class="st-body">
      <p class="st-group">推理后端</p>
      <div class="st-card">
        <div class="st-row" id="st-gpu">
          <span class="st-row-t is-col">
            <span>GPU 加速</span>
            <span class="st-row-s" id="st-gpu-s">开启后优先用 Vulkan 推理，关闭则回退 WASM</span>
          </span>
          <button type="button" class="st-sw" id="st-sw-gpu" role="switch"
                  aria-checked="true" aria-label="GPU 加速"><span class="st-sw-k"></span></button>
        </div>
      </div>

      <p class="st-group">内存与分块</p>
      <div class="st-card">
        <div class="st-row" id="st-tiling">
          <span class="st-row-t is-col">
            <span>自动分块</span>
            <span class="st-row-s" id="st-tiling-s">把大图切成小块计算，降低内存峰值</span>
          </span>
          <button type="button" class="st-sw" id="st-sw-tiling" role="switch"
                  aria-checked="true" aria-label="自动分块"><span class="st-sw-k"></span></button>
        </div>
        <div class="st-row" id="st-tile">
          <span class="st-row-t is-col">
            <span>分块大小（tile）</span>
            <span class="st-row-s">较小的块更省内存，但更慢</span>
          </span>
          <select class="st-sel" id="st-tile-sel" aria-label="分块大小">
            <option value="32">32</option>
            <option value="48">48</option>
            <option value="64" selected>64</option>
            <option value="96">96</option>
            <option value="128">128</option>
          </select>
        </div>
        <div class="st-row" id="st-conc">
          <span class="st-row-t is-col">
            <span>最大并发数</span>
            <span class="st-row-s" id="st-conc-s">同时处理的块数，移动端建议 1</span>
          </span>
          <select class="st-sel" id="st-conc-sel" aria-label="最大并发数">
            <option value="1" selected>1</option>
            <option value="2">2</option>
            <option value="3">3</option>
            <option value="4">4</option>
          </select>
        </div>
        <div class="st-row" id="st-mem">
          <span class="st-row-t is-col">
            <span>超大图内存保护</span>
            <span class="st-row-s" id="st-mem-s">超过阈值的图片先询问，避免内存不足崩溃</span>
          </span>
          <button type="button" class="st-sw" id="st-sw-mem" role="switch"
                  aria-checked="true" aria-label="超大图内存保护"><span class="st-sw-k"></span></button>
        </div>
        <div class="st-row" id="st-mem-limit">
          <span class="st-row-t is-col">
            <span>内存保护阈值</span>
            <span class="st-row-s">长边或总像素超过时提示</span>
          </span>
          <select class="st-sel" id="st-mem-sel" aria-label="内存保护阈值">
            <option value="2000">2000 像素</option>
            <option value="3000" selected>3000 像素</option>
            <option value="4000">4000 像素</option>
            <option value="6000">6000 像素</option>
          </select>
        </div>
      </div>
      <p class="st-group" id="st-perf-hint">设置会在下一次提升画质时生效</p>
    </div>
  </section>
</div>
<p class="st-toast" id="st-toast" role="status" aria-live="polite"></p>

<div class="st-modal st-sheet" id="st-dlg" hidden>
  <div class="st-dlg" role="dialog" aria-modal="true" aria-labelledby="st-dlg-title">
    <span class="st-dlg-grab" aria-hidden="true"></span>
    <h3 class="st-dlg-h" id="st-dlg-title">发现新版本</h3>
    <p class="st-dlg-p" id="st-dlg-p"></p>
    <div class="st-dlg-log">
      <p class="st-dlg-log-t">更新日志</p>
      <div class="st-dlg-log-b" id="st-dlg-n"></div>
    </div>
    <p class="st-dlg-size" id="st-dlg-size"></p>
    <p class="st-dlg-speed" id="st-dlg-speed" hidden></p>
    <div class="st-dlg-prog" id="st-dlg-prog" hidden>
      <div class="st-dlg-track"><span class="st-dlg-fill" id="st-dlg-fill"></span></div>
      <p class="st-dlg-prog-t" id="st-dlg-prog-t"></p>
    </div>
    <button type="button" class="st-dlg-btn st-dlg-primary" id="st-dlg-now">立刻安装</button>
    <div class="st-dlg-sub">
      <button type="button" class="st-dlg-link" id="st-dlg-later">稍后安装</button>
      <button type="button" class="st-dlg-link" id="st-dlg-skip">跳过此版本</button>
    </div>
  </div>
</div>

<div class="st-modal" id="st-cf" hidden>
  <div class="st-dlg" role="dialog" aria-modal="true" aria-labelledby="st-cf-title">
    <h3 class="st-dlg-h" id="st-cf-title"></h3>
    <p class="st-dlg-p" id="st-cf-p"></p>
    <button type="button" class="st-dlg-btn st-dlg-primary" id="st-cf-ok"></button>
    <div class="st-dlg-sub">
      <button type="button" class="st-dlg-link" id="st-cf-no"></button>
    </div>
  </div>
</div>
`;

const SETTINGS_JS = `
(function () {
  "use strict";
  var KEY = "wow.upscale.theme";
  var root = document.documentElement;
  var mq = window.matchMedia("(prefers-color-scheme: dark)");
  var state = { follow: true, dark: false };
  function tr(key, vars) {
    var w = window.__wowI18n;
    return w ? w.t(key, vars) : key;
  }

  try {
    var raw = localStorage.getItem(KEY);
    if (raw) {
      var o = JSON.parse(raw);
      if (o) { state.follow = o.follow !== false; state.dark = !!o.dark; }
    }
  } catch (e) {}

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
  }
  /* 系统深浅：安卓版问原生（Configuration.uiMode），网页和桌面走媒体查询。
     WebView 的 prefers-color-scheme 会被 App 主题带偏（系统是浅色也可能报 dark），
     上一版「一开跟随系统就变深色」就是这么来的，所以原生优先。 */
  function sysDark() {
    var n = native("isSystemDark");
    return typeof n === "boolean" ? n : mq.matches;
  }
  function nowDark() { return state.follow ? sysDark() : state.dark; }
  /* 原生能力：安卓版有 WowNative，桌面和网页没有，当作没有处理。
     注意别给无参方法塞实参：Android 的 JS 桥接按方法签名反射调用，
     参数个数对不上会抛异常（被这里吞掉，但调用就白费了）。 */
  function native(fn, arg) {
    if (!window.WowNative || typeof window.WowNative[fn] !== "function") return null;
    try {
      return arguments.length > 1 ? window.WowNative[fn](arg) : window.WowNative[fn]();
    } catch (e) { return null; }
  }
  function syncBars() { native("setNight", nowDark()); }

  function setSw(el, on) {
    if (!el) return;
    el.classList.toggle("is-on", !!on);
    el.setAttribute("aria-checked", on ? "true" : "false");
  }
  function render() {
    /* 三选一：跟随系统 / 浅色 / 深色，选中项用主题色描出来 */
    var mode = state.follow ? "follow" : (state.dark ? "dark" : "light");
    var segs = document.querySelectorAll("#st-theme .st-seg-b");
    for (var i = 0; i < segs.length; i++) {
      segs[i].setAttribute("aria-checked",
        segs[i].getAttribute("data-mode") === mode ? "true" : "false");
    }
    var val = document.getElementById("st-theme-val");
    if (val) val.textContent = mode === "follow" ? tr("follow_system") : (mode === "dark" ? tr("dark") : tr("light"));
  }
  /* 深浅切换后重新取色：浅深两套色板一起拿回来，按当前深浅选一套铺上。
     跟在 syncBars 后面，原生才知道新深浅。 */
  function syncAccent() {
    var raw = native("getThemeColor");
    if (!raw) return;
    try {
      var t = JSON.parse(raw);
      if (t && t.dynamic && t.light && t.dark) {
        pal = { light: t.light, dark: t.dark };
        applyPalette();
      } else {
        pal = null;
        clearPalette();
      }
    } catch (e) {}
  }
  function apply() {
    /* 深浅始终写成明确的 data-theme，不让媒体查询插手配色：
       跟随系统时用原生给的答案，手动时用选定的值。 */
    root.setAttribute("data-theme", nowDark() ? "dark" : "light");
    syncBars();
    syncAccent();
    render();
  }
  /* 系统切深色：跟随模式整页换肤，手动模式只重算状态栏 */
  function onSysChange() {
    if (state.follow) { apply(); return; }
    syncBars();
    render();
  }
  if (mq.addEventListener) mq.addEventListener("change", onSysChange);
  else if (mq.addListener) mq.addListener(onSysChange);

  /* Activity 遇到 uiMode 变化会调这里。跟随模式整页换肤，
     手动模式只需把状态栏再对齐一次 */
  window.__wowSyncNight = onSysChange;

  /* 层级：设置列表和主题页各占一层历史，返回键一层层退 */
  var layer = document.getElementById("st-layer");
  var pageMain = document.getElementById("st-main");
  var pageTheme = document.getElementById("st-theme");
  var pageLang = document.getElementById("st-lang");
  var pagePerf = document.getElementById("st-perf");
  var pageSupport = document.getElementById("st-support");
  var pageHist = document.getElementById("st-hist");
  var pageDiag = document.getElementById("st-diag");
  var steps = [];

  function showPage(name) {
    pageMain.hidden = name !== "main";
    pageTheme.hidden = name !== "theme";
    pageLang.hidden = name !== "lang";
    pagePerf.hidden = name !== "perf";
    pageSupport.hidden = name !== "support";
    pageHist.hidden = name !== "hist";
    pageDiag.hidden = name !== "diag";
    layer.scrollTop = 0;
    if (name === "lang") renderLang();
    if (name === "hist" && typeof window.__wowHistReload === "function") window.__wowHistReload();
    else if (typeof resetHistPick === "function") resetHistPick();
    if (name === "diag") renderDiag();
    render();
  }
  function openLayer() {
    if (!layer.hidden) return;
    layer.hidden = false;
    document.body.style.overflow = "hidden";
    steps = ["main"];
    showPage("main");
    try { history.pushState({ wowSettings: "main" }, ""); } catch (e) {}
    refreshCache();
    if (typeof refreshDir === "function") refreshDir();
    if (typeof refreshDiagCount === "function") refreshDiagCount();
  }
  function closeLayer(fromHistory) {
    if (layer.hidden) return;
    if (fromHistory) {
      layer.hidden = true;
      document.body.style.overflow = "";
      steps = [];
      return;
    }
    try { history.back(); } catch (e) { closeLayer(true); }
  }

  window.addEventListener("popstate", function () {
    if (skipPop > 0) { skipPop--; return; }
    /* 确认弹窗开着时，返回键先关它，当作「否」。
       这一下已经弹掉了页面的一格历史，补回来，层级才不会错位。 */
    if (cf && !cf.hidden) {
      closeCf(false);
      try { history.pushState({ wowSettings: steps[steps.length - 1] || "main" }, ""); } catch (e) {}
      return;
    }
    /* 弹窗开着时，返回键先关弹窗 */
    if (dlg && !dlg.hidden) { dlgPushed = false; hideDlg(false); return; }
    /* 历史大图占一层历史，返回键先收起大图，底下的设置页留在原位 */
    if (viewBox && !viewBox.hidden) { closeView(false); return; }
    if (layer.hidden || !steps.length) return;
    steps.pop();
    var top = steps[steps.length - 1];
    if (top) showPage(top);
    else closeLayer(true);
  });

  document.getElementById("st-open").addEventListener("click", openLayer);
  document.getElementById("st-close").addEventListener("click", function () { closeLayer(false); });

  /* 二级页压一层历史，返回键、返回箭头都走 history.back() */
  function push(name) {
    if (steps[steps.length - 1] === name) return;
    steps.push(name);
    showPage(name);
    try { history.pushState({ wowSettings: name }, ""); } catch (e) {}
  }
  document.getElementById("st-theme-back").addEventListener("click", function () {
    if (steps.length > 1) history.back();
  });
  document.getElementById("st-go-theme").addEventListener("click", function () {
    push("theme");
  });
  document.getElementById("st-lang-back").addEventListener("click", function () {
    if (steps.length > 1) history.back();
  });
  document.getElementById("st-go-lang").addEventListener("click", function () {
    push("lang");
  });
  document.getElementById("st-perf-back").addEventListener("click", function () {
    if (steps.length > 1) history.back();
  });
  document.getElementById("st-go-perf").addEventListener("click", function () {
    push("perf");
  });
  document.getElementById("st-support-back").addEventListener("click", function () {
    if (steps.length > 1) history.back();
  });
  document.getElementById("st-go-support").addEventListener("click", function () {
    push("support");
  });
  document.getElementById("st-hist-back").addEventListener("click", function () {
    if (steps.length > 1) history.back();
  });
  document.getElementById("st-go-hist").addEventListener("click", function () {
    push("hist");
  });
  document.getElementById("st-diag-back").addEventListener("click", function () {
    if (steps.length > 1) history.back();
  });
  document.getElementById("st-go-diag").addEventListener("click", function () {
    push("diag");
  });

  /* 支持开发：收款码随包放在 assets/support 下，安卓侧直接读这份资源写进相册，
     不用页面转 base64。桌面版和网页没有这条通道，退化成浏览器下载。 */
  var supImg = document.getElementById("st-sup-img");
  var supSave = document.getElementById("st-sup-save");
  var supCard = document.getElementById("st-sup-card");
  var supEmpty = document.getElementById("st-sup-empty");

  function supMissing() {
    if (supCard) supCard.hidden = true;
    if (supEmpty) supEmpty.hidden = false;
    if (supSave) supSave.hidden = true;
  }
  if (supImg) {
    supImg.addEventListener("error", supMissing);
    /* 已经加载失败过的图不会再触发 error，补一次兜底 */
    if (supImg.complete && !supImg.naturalWidth) supMissing();
  }
  if (supSave) {
    supSave.addEventListener("click", function () {
      var r = native("saveSupportQr");
      if (r === null) {
        var a = document.createElement("a");
        a.href = "../../support/wechat.png";
        a.download = "wow-wechat-qr.png";
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast(tr("toast_qr_saved"));
        return;
      }
      toast(r || tr("toast_save_fail"));
    });
  }

  /* 外观模式三段按钮：跟随系统 / 浅色 / 深色 */
  var segBox = document.getElementById("st-theme");
  if (segBox) {
    segBox.addEventListener("click", function (e) {
      var b = e.target && e.target.closest ? e.target.closest(".st-seg-b") : null;
      if (!b) return;
      var mode = b.getAttribute("data-mode");
      if (mode === "follow") {
        state.follow = true;
      } else {
        state.dark = mode === "dark";
        state.follow = false;
      }
      save();
      apply();
    });
  }

  /* 语言：偏好存本机，跟随系统时问原生拿系统语言。
     i18n 运行时在页面头部，window.__wowI18n 一定已就绪。 */
  var LANG_LABELS = {
    follow: "跟随系统", "zh-CN": "简体中文", "zh-TW": "繁體中文",
    en: "English", ja: "日本語", es: "Español", hi: "हिन्दी"
  };
  function i18n() { return window.__wowI18n; }
  function renderLang() {
    if (!i18n()) return;
    var p = i18n().pref();
    var rows = document.querySelectorAll("#st-lang .st-lang-row");
    for (var i = 0; i < rows.length; i++) {
      var on = rows[i].getAttribute("data-lang") === p;
      rows[i].classList.toggle("is-on", on);
      rows[i].setAttribute("aria-checked", on ? "true" : "false");
    }
    var val = document.getElementById("st-lang-val");
    if (val) val.textContent = LANG_LABELS[p] || p;
  }
  var langBox = document.getElementById("st-lang");
  if (langBox) {
    langBox.addEventListener("click", function (e) {
      var b = e.target && e.target.closest ? e.target.closest(".st-lang-row") : null;
      if (!b) return;
      var p = b.getAttribute("data-lang");
      if (!p || !i18n()) return;
      /* 先落偏好（apply 内部会 setPref 并重载），再按新偏好重绘勾选，
         这样在重载前的这一帧里选中态也是对的。 */
      i18n().apply(p);
      renderLang();
    });
  }
  renderLang();

  /* 缓存 */
  var cacheVal = document.getElementById("st-cache-val");
  var clearing = false;

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return "0 KB";
    var kb = n / 1024;
    if (kb < 1024) return kb.toFixed(0) + " KB";
    return (kb / 1024).toFixed(1) + " MB";
  }
  function refreshCache() {
    if (!cacheVal) return;
    var n = native("cacheSize");
    if (n !== null && n !== undefined) {
      cacheVal.textContent = fmtBytes(n);
      return;
    }
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(function (r) {
        cacheVal.textContent = fmtBytes(r && r.usage);
      }).catch(function () { cacheVal.textContent = "—"; });
    } else {
      cacheVal.textContent = "—";
    }
  }

  var toastEl = document.getElementById("st-toast");
  var toastTimer = 0;
  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("is-on"); }, 1800);
  }

  document.getElementById("st-clear").addEventListener("click", function () {
    if (clearing) return;
    clearing = true;
    if (cacheVal) cacheVal.textContent = tr("toast_cleaning");
    var done = function (freed) {
      clearing = false;
      refreshCache();
      toast(freed > 0 ? tr("toast_cleaned", { n: fmtBytes(freed) }) : tr("toast_no_cache"));
    };
    var freed = native("clearCache");
    if (freed !== null && freed !== undefined) {
      setTimeout(function () { done(Number(freed) || 0); }, 80);
      return;
    }
    /* 网页和桌面：只清 CacheStorage，设置和历史都留着 */
    if (window.caches && caches.keys) {
      caches.keys().then(function (ks) {
        return Promise.all(ks.map(function (k) { return caches.delete(k); }));
      }).catch(function () {}).then(function () { done(0); });
    } else {
      done(0);
    }
  });

  /* 通知栏提醒
     一个开关同时管两条通知：处理中的进度条、出图完成的提醒，文案写明两者。
     开关状态存在本机；真正能不能发通知由原生判断（Android 13 起要权限）。
     关掉时按钮下面直接写明「画质提升通知将不可见」，不留悬念。 */
  var NKEY = "wow.upscale.notify";
  var notifOn = false;
  try { notifOn = localStorage.getItem(NKEY) === "1"; } catch (e) {}
  var nativeNotif = native("getNotify");
  if (typeof nativeNotif === "boolean") notifOn = nativeNotif;
  var notifRow = document.getElementById("st-notif");
  var notifSw = document.getElementById("st-sw-notif");
  var notifS = document.getElementById("st-notif-s");

  /* 系统授权框回来、或权限被系统收回时，原生会通知这里重读一次 */
  window.__wowNotifChanged = function () {
    var n = native("getNotify");
    if (typeof n === "boolean") {
      notifOn = n;
      try { localStorage.setItem(NKEY, notifOn ? "1" : "0"); } catch (e) {}
      renderNotif();
    }
  };

  function renderNotif() {
    setSw(notifSw, notifOn);
    if (notifS) {
      notifS.textContent = notifOn
        ? tr("notif_on")
        : tr("notif_off");
    }
  }
  function askNotif(on) {
    /* 原生回 on / off / denied / unsupported，没有原生接口说明是桌面版 */
    var r = native("setNotify", on);
    if (r === null) return "unsupported";
    return String(r);
  }
  if (notifRow) {
    notifRow.addEventListener("click", function () {
      var want = !notifOn;
      var r = askNotif(want);
      if (r === "unsupported") { toast(tr("toast_notif_desktop")); return; }
      if (r === "denied") {
        notifOn = false;
        try { localStorage.setItem(NKEY, "0"); } catch (e) {}
        renderNotif();
        toast(tr("toast_no_notif_perm"));
        return;
      }
      notifOn = want;
      try { localStorage.setItem(NKEY, want ? "1" : "0"); } catch (e) {}
      renderNotif();
      if (want) toast(tr("toast_notif_on"));
    });
  }
  renderNotif();

  /* 系统把本应用的通知级别设成「默认」时，渠道里写的高优先级会被压下来，
     横幅和声音都没了。系统设置改不了，只能把入口摆出来让用户自己调。 */
  var notifSetRow = document.getElementById("st-notif-set");
  if (notifSetRow) {
    notifSetRow.addEventListener("click", function () {
      if (native("openNotifySettings") === null) toast(tr("toast_notif_desktop"));
    });
  }

  /* 锁屏后保持画质提升
     开关交给原生：开启时持 CPU 锁与 WiFi 锁，屏幕熄灭后页面里的推理和网络
     都不被系统掐，同时申请一次「忽略电池优化」白名单。桌面版没有这两把锁，
     点了只说明一句。 */
  var KKEY = "wow.upscale.keepawake";
  var keepOn = false;
  try { keepOn = localStorage.getItem(KKEY) === "1"; } catch (e) {}
  var nativeKeep = native("getKeepAwake");
  if (typeof nativeKeep === "boolean") keepOn = nativeKeep;
  var keepRow = document.getElementById("st-keep");
  var keepSw = document.getElementById("st-sw-keep");

  function renderKeep() {
    setSw(keepSw, keepOn);
  }
  /* 系统页里点了「不允许」直接返回：原生撤掉开关和锁后回调这里，
     页面跟着拨回关闭，并说明一句为什么没开成。 */
  window.__wowKeepChanged = function (on) {
    var was = keepOn;
    keepOn = !!on;
    try { localStorage.setItem(KKEY, keepOn ? "1" : "0"); } catch (e) {}
    renderKeep();
    if (!keepOn && was) toast(tr("toast_keep_denied"));
  };
  if (keepRow) {
    keepRow.addEventListener("click", function () {
      var want = !keepOn;
      var r = native("setKeepAwake", want);
      if (r === null) { toast(tr("toast_keep_desktop")); return; }
      keepOn = want;
      try { localStorage.setItem(KKEY, want ? "1" : "0"); } catch (e) {}
      renderKeep();
      if (want) toast(tr("toast_keep_on"));
    });
  }
  renderKeep();

  /* 保存目录
     点一下走系统目录选择器；改过之后卡片里多出「恢复默认保存目录」。
     小字显示的就是文件管理里那一层，默认在「下载/Wow画质提升」。 */
  var dirRow = document.getElementById("st-dir");
  var dirS = document.getElementById("st-dir-s");
  var dirReset = document.getElementById("st-dir-reset");

  window.__wowDirChanged = function () { refreshDir(); };

  function refreshDir() {
    var raw = native("getSaveDir");
    var d = null;
    try { d = raw ? JSON.parse(raw) : null; } catch (e) { d = null; }
    var custom = !!(d && d.custom);
    if (dirS) dirS.textContent = d && d.label ? d.label : tr("save_dir_default");
    if (dirReset) dirReset.hidden = !custom;
  }
  if (dirRow) {
    dirRow.addEventListener("click", function () {
      var r = native("pickSaveDir");
      if (r === null) { toast(tr("toast_dir_desktop")); return; }
      if (String(r) !== "opened") toast(String(r || tr("toast_dir_fail")));
    });
  }
  if (dirReset) {
    dirReset.addEventListener("click", function () {
      native("resetSaveDir");
      refreshDir();
      toast(tr("toast_dir_restored"));
    });
  }
  refreshDir();

  /* 诊断日志
     报告、条目、异常计数都从原生取：日志文件在应用私有目录，页面读不到；
     环境摘要（机型、ColorOS 版本、WebView、内存）也只有原生拿得到。
     页面只负责把文本铺出来，以及把「复制 / 分享 / 保存」转给原生。 */
  var diagCountEl = document.getElementById("st-diag-count");
  function perfExtra() {
    try { return window.__wowPerf ? JSON.stringify(window.__wowPerf()) : ""; } catch (e) { return ""; }
  }
  function canDiag() {
    return !!(window.WowNative && typeof window.WowNative.diagReport === "function");
  }
  function refreshDiagCount() {
    if (!diagCountEl) return;
    if (!canDiag()) { diagCountEl.textContent = ""; return; }
    var n = 0;
    try { n = Number(window.WowNative.diagCount()) || 0; } catch (e) {}
    diagCountEl.textContent = n > 0 ? n + " 条异常" : "查看";
  }
  function renderDiag() {
    var env = document.getElementById("st-diag-env");
    var list = document.getElementById("st-diag-list");
    var empty = document.getElementById("st-diag-empty");
    if (!canDiag()) {
      if (env) env.textContent = "当前环境没有本地日志（桌面版或网页版）。";
      if (list) { list.hidden = true; list.innerHTML = ""; }
      if (empty) empty.hidden = false;
      return;
    }
    var report = "";
    try { report = window.WowNative.diagReport(perfExtra()) || ""; } catch (e) {}
    if (env) env.textContent = report;
    var items = [];
    try { items = JSON.parse(window.WowNative.diagEntries(150) || "[]"); } catch (e) {}
    if (list) {
      list.innerHTML = "";
      for (var i = 0; i < items.length; i++) {
        var it = items[i] || {};
        var row = document.createElement("div");
        row.className = "st-diag-item";
        var meta = document.createElement("div");
        meta.className = "st-diag-meta";
        var lv = document.createElement("span");
        lv.className = "st-diag-lv is-" + String(it.lv || "").toLowerCase();
        lv.textContent = it.lv || "INFO";
        var tm = document.createElement("span");
        tm.textContent = (it.d || "") + " " + (it.t || "");
        var tg = document.createElement("span");
        tg.textContent = it.tag || "";
        meta.appendChild(lv);
        meta.appendChild(tm);
        meta.appendChild(tg);
        var msg = document.createElement("div");
        msg.className = "st-diag-msg";
        msg.textContent = it.msg || "";
        row.appendChild(meta);
        row.appendChild(msg);
        list.appendChild(row);
      }
      list.hidden = items.length === 0;
    }
    if (empty) empty.hidden = items.length > 0;
    refreshDiagCount();
  }
  var diagCopy = document.getElementById("st-diag-copy");
  if (diagCopy) diagCopy.addEventListener("click", function () {
    if (!canDiag()) { toast("当前环境不支持复制诊断日志"); return; }
    window.WowNative.diagCopy(perfExtra());
  });
  var diagShare = document.getElementById("st-diag-share");
  if (diagShare) diagShare.addEventListener("click", function () {
    if (!canDiag()) { toast("当前环境不支持分享诊断日志"); return; }
    window.WowNative.diagShare(perfExtra());
  });
  var diagSave = document.getElementById("st-diag-save");
  if (diagSave) diagSave.addEventListener("click", function () {
    if (!canDiag()) { toast("当前环境不支持导出诊断日志"); return; }
    window.WowNative.diagExport(perfExtra());
  });
  var diagClear = document.getElementById("st-diag-clear");
  if (diagClear) diagClear.addEventListener("click", function () {
    if (!canDiag()) return;
    confirmAsk("清空诊断日志", "确认清空诊断日志，清空后无法恢复。", "立刻清空", "暂不清空")
      .then(function (ok) {
        if (!ok) return;
        try { window.WowNative.diagClear(); } catch (e) {}
        renderDiag();
        refreshDiagCount();
        toast("诊断日志已清空");
      });
  });

  /* GitHub 仓库
     安卓走原生的 ACTION_VIEW 交给系统浏览器，桌面没有这条通道就用 window.open。 */
  var GH_URL = "https://github.com/JM508/Wow-Improved-image-quality";
  var ghRow = document.getElementById("st-github");
  if (ghRow) {
    ghRow.addEventListener("click", function () {
      var r = native("openUrl", GH_URL);
      if (r === null) { window.open(GH_URL, "_blank"); return; }
      if (String(r) !== "ok") toast(String(r || tr("toast_open_fail")));
    });
  }

  /* 问题反馈
     原生把环境摘要和最近 12 条异常拼成 Issue 正文，直接开 GitHub 的
     issues/new。没有原生通道（桌面版）就开空白新建页。 */
  var fbRow = document.getElementById("st-feedback");
  if (fbRow) fbRow.addEventListener("click", function () {
    var url = "";
    if (window.WowNative && typeof window.WowNative.feedbackUrl === "function") {
      try { url = window.WowNative.feedbackUrl(perfExtra()) || ""; } catch (e) {}
    }
    if (!url) url = GH_URL + "/issues/new";
    var r = native("openUrl", url);
    if (r === null) { window.open(url, "_blank"); return; }
    if (String(r) !== "ok") toast(String(r || tr("toast_open_fail")));
  });

  /* 性能与内存保护
     配置存 localStorage，同时挂到 window.__wowPerf 供 tools.js 读取：
     - backend=wasm 时 tools.js 放弃原生通道，强制走 WASM 回退
     - tile / concurrency 传给原生 -t 与 wasm worker
     - memGuard + memLimit 让 tools.js 在选图时拦超大图
     这样把以前「固定参数、容易 OOM」变成用户可调的避障手段。 */
  var PERF_KEY = "wow.upscale.perf";
  var perf = { gpu: true, backend: "vulkan", tiling: true, tile: 64, concurrency: 1,
               memGuard: true, memLimit: 3000 };
  try {
    var pr = localStorage.getItem(PERF_KEY);
    if (pr) {
      var po = JSON.parse(pr);
      if (po) {
        if (typeof po.gpu === "boolean") perf.gpu = po.gpu;
        if (typeof po.tiling === "boolean") perf.tiling = po.tiling;
        if ([32,48,64,96,128].indexOf(po.tile) >= 0) perf.tile = po.tile;
        if (po.concurrency >= 1 && po.concurrency <= 4) perf.concurrency = po.concurrency;
        if (typeof po.memGuard === "boolean") perf.memGuard = po.memGuard;
        if ([2000,3000,4000,6000].indexOf(po.memLimit) >= 0) perf.memLimit = po.memLimit;
      }
    }
  } catch (e) {}
  /* 后端不再单独选：GPU 开着就走 Vulkan，关掉就回退 WASM。
     旧版本存的 backend 字段直接忽略，免得开关显示开着、实际却在跑 WASM。 */
  perf.backend = perf.gpu ? "vulkan" : "wasm";
  window.__wowPerf = perf;

  function savePerf() {
    if (!perf.gpu) perf.backend = "wasm";
    window.__wowPerf = perf;
    try { localStorage.setItem(PERF_KEY, JSON.stringify(perf)); } catch (e) {}
    renderPerf();
  }
  function renderPerf() {
    setSw(document.getElementById("st-sw-gpu"), perf.gpu);
    setSw(document.getElementById("st-sw-tiling"), perf.tiling);
    setSw(document.getElementById("st-sw-mem"), perf.memGuard);
    var ts = document.getElementById("st-tile-sel");
    if (ts) ts.value = String(perf.tile);
    var cs = document.getElementById("st-conc-sel");
    if (cs) cs.value = String(perf.concurrency);
    var ms = document.getElementById("st-mem-sel");
    if (ms) ms.value = String(perf.memLimit);
    var val = document.getElementById("st-perf-val");
    if (val) val.textContent = perf.backend === "wasm" ? "WASM 回退"
      : ("Vulkan · tile " + perf.tile);
  }
  var swGpu = document.getElementById("st-sw-gpu");
  if (swGpu) swGpu.addEventListener("click", function () {
    perf.gpu = !perf.gpu;
    if (perf.gpu) perf.backend = "vulkan"; else perf.backend = "wasm";
    savePerf();
  });
  var swTiling = document.getElementById("st-sw-tiling");
  if (swTiling) swTiling.addEventListener("click", function () {
    perf.tiling = !perf.tiling; savePerf();
  });
  var swMem = document.getElementById("st-sw-mem");
  if (swMem) swMem.addEventListener("click", function () {
    perf.memGuard = !perf.memGuard; savePerf();
  });
  var tileSel = document.getElementById("st-tile-sel");
  if (tileSel) tileSel.addEventListener("change", function () {
    perf.tile = parseInt(tileSel.value, 10) || 64; savePerf();
  });
  var concSel = document.getElementById("st-conc-sel");
  if (concSel) concSel.addEventListener("change", function () {
    perf.concurrency = parseInt(concSel.value, 10) || 1; savePerf();
  });
  var memSel = document.getElementById("st-mem-sel");
  if (memSel) memSel.addEventListener("change", function () {
    perf.memLimit = parseInt(memSel.value, 10) || 3000; savePerf();
  });
  renderPerf();

  /* 检查更新
     安卓版拉站点的 /dl/upscale.json 比 versionCode。查到新版就弹更新弹窗，
     弹窗是纯视图：下载/校验/安装由原生线程跑，这里只把 phase 翻译成界面，
     关掉弹窗不取消下载，再打开看到的就是当下真实状态（学 Pixiv-Shaft 的
     UpdateBottomSheet）。桌面版没有原生通道，只能提示去下完整包。 */
  var upRow = document.getElementById("st-update");
  var upVal = document.getElementById("st-update-val");
  var appVer = "";
  try {
    var infoRaw = window.WowNative && WowNative.appInfo ? WowNative.appInfo() : null;
    if (infoRaw) appVer = (JSON.parse(infoRaw) || {}).versionName || "";
  } catch (e) {}
  if (upVal) upVal.textContent = appVer ? "v" + appVer : "—";

  /* 启动时自动检查更新
     默认开。状态存原生 SharedPreferences，清 WebView 数据也不会被重置；
     桌面版没有原生通道时退到 localStorage。 */
  var AUTO_KEY = "wow.upscale.autoUpdate";
  var swAuto = document.getElementById("st-sw-autoupd");
  function autoOn() {
    if (window.WowNative && typeof window.WowNative.getAutoUpdate === "function") {
      try { return !!window.WowNative.getAutoUpdate(); } catch (e) {}
    }
    try {
      var v = window.localStorage.getItem(AUTO_KEY);
      return v === null ? true : v === "1";
    } catch (e) { return true; }
  }
  function setAuto(on) {
    try { window.localStorage.setItem(AUTO_KEY, on ? "1" : "0"); } catch (e) {}
    if (window.WowNative && typeof window.WowNative.setAutoUpdate === "function") {
      try { window.WowNative.setAutoUpdate(on); } catch (e) {}
    }
    setSw(swAuto, on);
  }
  if (swAuto) {
    setSw(swAuto, autoOn());
    swAuto.addEventListener("click", function () { setAuto(!autoOn()); });
  }

  /* 清除旧版安装包：开关，控制装完新版后是否自动清掉旧包。
     打开时顺手清一次，关掉只改设置、旧包留着。默认开。
     只删版本号不高于当前已装版本的包；正等着装的新包原生会留着。 */
  var CLEAN_KEY = "wow.upscale.autoCleanApk";
  var swClean = document.getElementById("st-sw-autoclean");
  function sizeText(n) {
    if (!n || n <= 0) return "";
    if (n >= 1048576) return (Math.round(n / 104857.6) / 10) + " MB";
    return Math.round(n / 1024) + " KB";
  }
  /* 线路标识翻成本地名，键跟原生回传的 mirror/main/github 对应 */
  function lineName(key) {
    if (key === "mirror") return tr("line_mirror");
    if (key === "main") return tr("line_main");
    if (key === "github") return tr("line_github");
    if (key === "ghproxy") return tr("line_ghproxy");
    return key || "";
  }
  function cleanOn() {
    if (window.WowNative && typeof window.WowNative.getAutoCleanApk === "function") {
      try { return !!window.WowNative.getAutoCleanApk(); } catch (e) {}
    }
    try {
      var v = window.localStorage.getItem(CLEAN_KEY);
      return v === null ? true : v === "1";
    } catch (e) { return true; }
  }
  function sweepApk() {
    if (!window.WowNative || typeof window.WowNative.clearOldApks !== "function") return;
    var r = null;
    try { r = JSON.parse(window.WowNative.clearOldApks() || "{}"); } catch (e) { r = null; }
    var n = r ? Number(r.count) || 0 : 0;
    var b = r ? Number(r.bytes) || 0 : 0;
    if (n > 0) toast("已清除 " + n + " 个安装包" + (b > 0 ? "，释放 " + sizeText(b) : ""));
  }
  function setClean(on) {
    try { window.localStorage.setItem(CLEAN_KEY, on ? "1" : "0"); } catch (e) {}
    if (window.WowNative && typeof window.WowNative.setAutoCleanApk === "function") {
      try { window.WowNative.setAutoCleanApk(on); } catch (e) {}
    }
    setSw(swClean, on);
    if (on) sweepApk();
  }
  if (swClean) {
    setSw(swClean, cleanOn());
    swClean.addEventListener("click", function () { setClean(!cleanOn()); });
  }

  var canUpdate = !!(window.WowNative && typeof window.WowNative.checkUpdate === "function");
  var autoChecking = false;
  /* 下载活在原生线程，弹窗随时可开可关；这份状态是唯一真源，
     phase: idle / found / downloading / verifying / done / failed */
  var up = { phase: "idle", rel: null, pct: 0, version: "", where: "", msg: "", seq: 0,
             speedState: "", speedBest: "", speedCode: -1 };
  var SKIP_KEY = "wow.upscale.skipVer";

  var dlg = document.getElementById("st-dlg");
  var dlgPushed = false;
  var skipPop = 0;

  /* 通用确认弹窗：两个选项，返回 Promise<boolean>。
     用设置页这套卡片，跟系统对话框的观感差太多。
     这里不压历史栈：压了就得在关闭时 back 一次，连点两下按钮再按返回
     很容易和页面自己的返回抢同一格。改成返回键触发时关掉弹窗、再把
     刚被弹掉的那格补回来，页面层级不会错位。 */
  var cf = document.getElementById("st-cf");
  var cfDone = null;
  function closeCf(ok) {
    if (!cf || cf.hidden) return;
    cf.hidden = true;
    var cb = cfDone;
    cfDone = null;
    if (cb) cb(!!ok);
  }
  function confirmAsk(title, msg, okText, noText) {
    return new Promise(function (resolve) {
      if (!cf) { resolve(false); return; }
      if (cfDone) {
        var prev = cfDone;
        cfDone = null;
        prev(false);
      }
      document.getElementById("st-cf-title").textContent = title || "";
      document.getElementById("st-cf-p").textContent = msg || "";
      document.getElementById("st-cf-ok").textContent = okText || "确定";
      document.getElementById("st-cf-no").textContent = noText || "取消";
      cfDone = resolve;
      cf.hidden = false;
    });
  }
  if (cf) {
    document.getElementById("st-cf-ok").addEventListener("click", function () { closeCf(true); });
    document.getElementById("st-cf-no").addEventListener("click", function () { closeCf(false); });
  }

  function skippedVersion() {
    try { return window.localStorage.getItem(SKIP_KEY) || ""; } catch (e) { return ""; }
  }
  function skipVersion(v) {
    try { window.localStorage.setItem(SKIP_KEY, v || ""); } catch (e) {}
  }

  /* 更新日志按 GitHub Release 正文的 Markdown 渲染。
     只认这几种写法：### 小标题、- 列表、空行分段、**粗体**；
     代码块整段跳过（发版时会把 SHA 放在里面），其余标记当普通文字。 */
  function appendInline(el, text) {
    var parts = String(text).split(/\\*\\*/);
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      if (i % 2 === 1) {
        var b = document.createElement("strong");
        b.textContent = parts[i];
        el.appendChild(b);
      } else {
        el.appendChild(document.createTextNode(parts[i]));
      }
    }
  }
  function renderLog(box, text) {
    box.textContent = "";
    var lines = String(text || "").split(/\\r?\\n/);
    var inCode = false;
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (t.indexOf("\x60\x60\x60") === 0) { inCode = !inCode; continue; }
      if (inCode || !t) continue;
      if (/^#{1,4}\\s+/.test(t)) {
        var h = document.createElement("div");
        h.className = "lg-h";
        appendInline(h, t.replace(/^#{1,4}\\s+/, ""));
        box.appendChild(h);
        continue;
      }
      if (/^[-*+]\\s+/.test(t)) {
        var li = document.createElement("div");
        li.className = "lg-li";
        var sp = document.createElement("span");
        appendInline(sp, t.replace(/^[-*+]\\s+/, ""));
        li.appendChild(document.createElement("i"));
        li.appendChild(sp);
        box.appendChild(li);
        continue;
      }
      var p = document.createElement("p");
      p.className = "lg-p";
      appendInline(p, t);
      box.appendChild(p);
    }
  }

  /* 把 up 状态翻译成弹窗界面。进度每秒推多次，只在 phase 变时重置按钮文案。 */
  function renderDlg() {
    if (!dlg || dlg.hidden) return;
    var title = document.getElementById("st-dlg-title");
    var para = document.getElementById("st-dlg-p");
    var notes = document.getElementById("st-dlg-n");
    var prog = document.getElementById("st-dlg-prog");
    var fill = document.getElementById("st-dlg-fill");
    var progT = document.getElementById("st-dlg-prog-t");
    var now = document.getElementById("st-dlg-now");
    var later = document.getElementById("st-dlg-later");
    var skip = document.getElementById("st-dlg-skip");
    var v = up.version || (up.rel && up.rel.versionName) || "";
    if (title) title.textContent = tr("dlg_found", { v: v });
    if (para) para.textContent = tr("dlg_current", { v: (up.rel && up.rel.currentName) || appVer });
    /* 日志只在换版本时重建一次：进度每秒刷多次，重建 DOM 会闪、还会把滚动位置弹回去 */
    if (notes && up.rel && up.rel !== up.logRel) {
      up.logRel = up.rel;
      renderLog(notes, up.rel.changelog || up.rel.notes || "");
      var sizeEl = document.getElementById("st-dlg-size");
      if (sizeEl) {
        var sz = Number(up.rel.size) || 0;
        sizeEl.textContent = sz > 0 ? "安装包 " + sizeText(sz) : "";
      }
    }
    /* 线路测速结果：只跟当前版本对得上时才显示，旧一轮的结果不串进来 */
    var speedEl = document.getElementById("st-dlg-speed");
    if (speedEl) {
      var mine = up.rel && up.speedCode === up.rel.versionCode;
      var showSpeed = !!mine && up.phase === "found";
      speedEl.hidden = !showSpeed;
      if (showSpeed) {
        if (up.speedState === "testing") speedEl.textContent = tr("speed_testing");
        else if (up.speedState === "done" && up.speedBest) {
          speedEl.textContent = tr("speed_best", { line: lineName(up.speedBest) });
        } else if (up.speedState === "done") speedEl.textContent = tr("speed_fail");
        else speedEl.hidden = true;
      }
    }

    var showProg = up.phase === "downloading" || up.phase === "verifying";
    if (prog) prog.hidden = !showProg;
    if (showProg && fill) fill.style.width = Math.max(0, Math.min(100, up.pct)) + "%";
    if (showProg && progT) {
      progT.textContent = up.phase === "verifying"
        ? tr("update_verifying", { v: v })
        : tr("update_downloading", { v: v, p: up.pct });
    }
    /* 下载开始后「跳过此版本」就不再是有意义的下一步 */
    if (skip) skip.hidden = up.phase !== "found";

    var label = "install_now";
    var enabled = true;
    if (up.phase === "downloading") { label = "update_downloading"; enabled = false; }
    else if (up.phase === "verifying") { label = "update_verifying"; enabled = false; }
    else if (up.phase === "done") { label = "update_installing"; enabled = false; }
    else if (up.phase === "failed") { label = "update_redownload"; enabled = true; }
    if (now) {
      now.textContent = (label === "update_downloading" || label === "update_verifying")
        ? tr(label, { v: v, p: up.pct }) : tr(label, { v: v });
      now.disabled = !enabled;
    }
    if (later) later.hidden = up.phase === "done";
  }

  function showDlg() {
    if (!dlg || !dlg.hidden) { renderDlg(); return; }
    /* 弹窗占一层历史，安卓返回键先关弹窗，不会直接退出页面 */
    if (!dlgPushed) {
      try { history.pushState({ wowDialog: 1 }, ""); dlgPushed = true; } catch (e) {}
    }
    up.logRel = null;
    dlg.hidden = false;
    renderDlg();
  }
  function hideDlg(consume) {
    if (!dlg) return;
    dlg.hidden = true;
    if (consume && dlgPushed) {
      dlgPushed = false;
      skipPop++;
      try { history.back(); } catch (e) { skipPop--; }
    }
  }

  function resetUp() {
    up.phase = "idle"; up.rel = null; up.pct = 0; up.version = ""; up.where = ""; up.msg = "";
    up.speedState = ""; up.speedBest = ""; up.speedCode = -1;
  }

  window.__wowUpdate = function (ev) {
    if (!ev || !ev.type) return;
    var d = ev.data || {};
    if (ev.type === "check") {
      /* 来源优先用原生回传的 d.auto；老版本原生没有这个字段时才回退页面标志。
         启动自动检查且无新版时保持静默，只更新行内文字，不弹 toast。 */
      var auto = (typeof d.auto === "boolean") ? d.auto : autoChecking;
      autoChecking = false;
      if (!d.hasUpdate) {
        resetUp();
        if (upVal) upVal.textContent = tr("update_latest_v", { v: d.currentName || appVer });
        if (!auto) toast(tr("update_latest_toast", { v: d.currentName || appVer }));
        /* 已经是最新了。之前下的包、或者下到一半的残包，留着纯占地方，
           这里让原生把 cache/update 清掉；装完新版后的第一次启动就走这条路。 */
        native("cleanUpdate");
        return;
      }
      if (upVal) upVal.textContent = tr("update_found_short", { v: d.versionName });
      up.phase = "found"; up.rel = d; up.pct = 0; up.version = d.versionName || "";
      up.where = ""; up.msg = "";
      /* 手动点检查更新也弹窗；自动检查尊重「跳过此版本」 */
      if (auto && skippedVersion() === d.versionName) return;
      showDlg();
      return;
    }
    if (ev.type === "speed") {
      /* 测速是 check 之后的异步回传，只更新弹窗里那行小字。
         版本号对不上说明是上一轮检查的迟到结果，直接丢掉。 */
      if (!up.rel || up.rel.versionCode !== d.versionCode) return;
      up.speedState = d.state || "";
      up.speedBest = d.best || "";
      up.speedCode = d.versionCode;
      if (up.phase === "found") renderDlg();
      return;
    }
    if (ev.type === "progress") {
      var pct = d.total > 0 ? Math.min(99, Math.round(d.got * 100 / d.total)) : 0;
      if (up.phase !== "downloading" && up.phase !== "verifying") {
        up.phase = "downloading"; up.pct = 0;
      }
      up.pct = pct;
      if (upVal) upVal.textContent = pct + "%";
      renderDlg();
      return;
    }
    if (ev.type === "downloaded") {
      up.phase = "done"; up.pct = 100;
      up.version = d.versionName || up.version;
      if (upVal) upVal.textContent = tr("update_installing", { v: up.version });
      renderDlg();
      /* 安装器弹出来后可能被取消，8 秒后把状态和按钮都复位。
         记下这一轮的序号：期间又点了安装、已经在下一轮下载的话，
         旧定时器就不能把新下载的状态清掉，否则按钮会变成点不动。 */
      var seq = up.seq;
      setTimeout(function () {
        if (up.seq !== seq || up.phase !== "done") return;
        resetUp();
        if (upVal) upVal.textContent = appVer ? "v" + appVer : "—";
      }, 8000);
      return;
    }
    if (ev.type === "error") {
      var quiet = (typeof d.auto === "boolean") ? d.auto : autoChecking;
      autoChecking = false;
      up.phase = "failed"; up.where = d.where || ""; up.msg = d.message || "";
      if (upVal) upVal.textContent = appVer ? "v" + appVer : "—";
      renderDlg();
      /* 自动检查失败不弹提示（多半只是没网），手动点才提示；
         检查阶段的报错一律指向网络，native 的原始信息不必外露 */
      if (!quiet) {
        if (d.where === "check") toast(tr("update_check_fail"));
        else if (d.where === "install") toast(tr("update_install_fail", { msg: d.message || tr("update_retry") }));
        else toast(tr("update_dl_fail", { msg: d.message || tr("update_check_fail") }));
      }
    }
  };

  function startDownload(d) {
    if (!d || up.phase === "downloading" || up.phase === "verifying") return;
    up.seq++;  /* 让上一次 downloaded 的复位定时器失效 */
    up.phase = "downloading"; up.pct = 0; up.rel = d; up.version = d.versionName || "";
    up.where = ""; up.msg = "";
    skipVersion("");  /* 主动下载新版就清掉旧的跳过记录 */
    if (upVal) upVal.textContent = "0%";
    renderDlg();
    try {
      /* 第 4 个参数是目标版本号：原生侧会核对包里的 versionCode，不对就不装。
         第 5 个是 GitHub Release 下载兜底，前两条线路都下不动时用。 */
      window.WowNative.downloadUpdate(d.url || "", d.sha256 || "", d.size || 0, d.versionCode || 0, d.ghUrl || "");
    } catch (e) {
      up.phase = "failed"; up.where = "download"; up.msg = "nocall";
      if (upVal) upVal.textContent = appVer ? "v" + appVer : "—";
      renderDlg();
      toast(tr("update_dl_nocall"));
    }
  }

  var laterBtn = document.getElementById("st-dlg-later");
  var nowBtn = document.getElementById("st-dlg-now");
  var skipBtn = document.getElementById("st-dlg-skip");
  if (dlg) {
    dlg.addEventListener("click", function (e) {
      if (e.target === dlg) laterBtn && laterBtn.click();
    });
  }
  if (laterBtn) {
    laterBtn.addEventListener("click", function () {
      hideDlg(true);
      if (up.rel && upVal) upVal.textContent = tr("update_found_short", { v: up.version });
    });
  }
  if (skipBtn) {
    skipBtn.addEventListener("click", function () {
      var v = up.version || (up.rel && up.rel.versionName) || "";
      skipVersion(v);
      hideDlg(true);
      toast(tr("update_skipped"));
      if (upVal) upVal.textContent = appVer ? "v" + appVer : "—";
    });
  }
  if (nowBtn) {
    nowBtn.addEventListener("click", function () {
      var d = up.rel;
      /* 失败态点主按钮 = 重新下载；其余态开始下载 */
      if (d) startDownload(d);
    });
  }

  if (upRow) {
    upRow.addEventListener("click", function () {
      if (up.phase === "downloading" || up.phase === "verifying") { toast(tr("update_busy")); return; }
      if (!canUpdate) { toast(tr("update_desktop")); return; }
      /* 已查到新版或已下载/失败：再点这一行重新打开弹窗，看到的是真实状态 */
      if (up.rel && (up.phase === "found" || up.phase === "done" || up.phase === "failed")) {
        showDlg();
        return;
      }
      if (navigator.onLine === false) { toast(tr("update_check_fail")); return; }
      autoChecking = false;
      if (upVal) upVal.textContent = tr("update_checking");
      try {
        /* 显式传 false：来源跟着请求走，回传时带回，不靠页面标志猜 */
        window.WowNative.checkUpdate(false);
      } catch (e) {
        if (upVal) upVal.textContent = appVer ? "v" + appVer : "—";
        toast(tr("update_check_fail"));
      }
    });
  }

  /* 主题色
     动态色彩由系统从壁纸取色（Android 12 起平台直接给），关掉回到默认蓝。
     取到的颜色写进 --accent，开关、主按钮、选中态跟着一起变。
     「主题色」这一栏点标题能收起，跟系统设置里的做法一致。 */
  var toneOn = false;
  var toneH = document.getElementById("st-tone-h");
  var toneB = document.getElementById("st-tone-b");
  var toneSw = document.getElementById("st-sw-tone");
  var toneS = document.getElementById("st-tone-s");

  /* 动态色彩：原生给的是系统整套色板（浅深各一套），这里按 Material 3 的角色
     铺到页面变量上。照 YunX 的 dynamicLightColorScheme 做法，换壁纸后
     primary / 容器 / 中性色一起变，不只是换一个强调色。 */
  var pal = null;

  function hexToRgb(h) {
    var n = parseInt(String(h || "#000000").slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  /* 两色按比例混：系统色板只有 10 一档的粗粒度，卡片与页面的层次靠它补出来 */
  function mixHex(a, b, t) {
    var A = hexToRgb(a), B = hexToRgb(b);
    var o = "#";
    for (var i = 0; i < 3; i++) {
      var v = Math.round(A[i] * (1 - t) + B[i] * t);
      o += (v < 16 ? "0" : "") + v.toString(16);
    }
    return o;
  }
  function withAlpha(h, a) {
    var c = hexToRgb(h);
    return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + a + ")";
  }

  function applyPalette() {
    if (!pal) return;
    var dark = nowDark();
    var p = dark ? pal.dark : pal.light;
    if (!p) return;
    var st = root.style;
    st.setProperty("--primary", p.primary);
    st.setProperty("--accent", p.primary);
    st.setProperty("--on-primary", p.onPrimary);
    st.setProperty("--accent-soft", withAlpha(p.primary, 0.14));
    /* 页面底色与卡片：浅色页面压暗一点点、卡片留白；深色反过来 */
    st.setProperty("--page", dark ? p.background : mixHex(p.background, p.onBackground, 0.035));
    st.setProperty("--entry", dark ? mixHex(p.background, "#ffffff", 0.07) : p.background);
    st.setProperty("--text", p.onBackground);
    st.setProperty("--border", p.outlineVariant);
    st.setProperty("--secondary", p.onSurfaceVariant);
    st.setProperty("--tertiary", p.surfaceVariant);
  }

  /* 关掉动态色彩：把内联变量清干净，回到样式表里的默认蓝 */
  function clearPalette() {
    var names = ["--primary", "--accent", "--on-primary", "--accent-soft",
      "--page", "--entry", "--text", "--border", "--secondary", "--tertiary"];
    for (var i = 0; i < names.length; i++) root.style.removeProperty(names[i]);
  }
  function renderTone() { setSw(toneSw, toneOn); }

  var tone = native("getThemeColor");
  if (tone) {
    try {
      var t = JSON.parse(tone);
      toneOn = !!t.dynamic;
      if (!t.supported) {
        toneOn = false;
        if (toneSw) toneSw.setAttribute("aria-disabled", "true");
        if (toneS) toneS.textContent = tr("dynamic_unsupported");
      }
    } catch (e) {}
  }
  renderTone();

  if (toneH && toneB) {
    toneH.addEventListener("click", function () {
      var open = toneH.getAttribute("aria-expanded") !== "false";
      toneH.setAttribute("aria-expanded", open ? "false" : "true");
      toneB.hidden = open;
    });
  }
  if (toneSw) {
    toneSw.addEventListener("click", function () {
      var want = !toneOn;
      var r = native("setDynamicColor", want);
      if (r === null) { toast(tr("tone_desktop")); return; }
      if (r === "unsupported") { toast(tr("tone_low")); return; }
      toneOn = want;
      syncAccent();
      renderTone();
    });
  }

  /* ── 历史记录 ─────────────────────────────────────────
     算完一张图，tools.js 会回调 __wowHistoryAdd（站点没有原生存储，不定义就跳过）。
     列表做成设置「通用」里的入口 + 二级页，右上角进选择模式可批量删除。 */
  var histGrid = document.getElementById("tol-hist-grid");
  var histEmpty = document.getElementById("tol-hist-empty");
  var histPick = document.getElementById("st-hist-pick");
  var histActions = document.getElementById("st-hist-actions");
  var histDel = document.getElementById("st-hist-del");
  var histCount = document.getElementById("st-hist-count");
  var histEntry = document.getElementById("st-go-hist");
  var viewBox = document.getElementById("tol-view");
  var viewImg = document.getElementById("tol-view-img");
  var viewMeta = document.getElementById("tol-view-meta");
  var viewId = "";
  var viewPushed = false;
  var picking = false;
  var picked = Object.create(null);
  var histList = [];

  function canHist() {
    return !!(window.WowNative && typeof window.WowNative.historyList === "function");
  }

  function histCap(it) {
    var a = it.ow || 0, b = it.w || 0;
    return (a && b) ? (a + "→" + b) : (it.scale ? (it.scale + "×") : "");
  }

  /* 查看层的说明：第一行尺寸，第二行模型与时间。
     返回数组而不是带换行的字符串——这段代码嵌在模板字符串里，
     字符串里的换行转义会被提前解析掉，拼进页面就成了裸换行（语法错误）。 */
  function histMeta(it) {
    if (!it) return [];
    var out = [];
    if (it.ow && it.w) out.push(it.ow + "×" + it.oh + " → " + it.w + "×" + it.h);
    var tail = [];
    if (it.model) tail.push(it.model);
    if (it.ts) {
      var d = new Date(it.ts);
      var p2 = function (n) { return (n < 10 ? "0" : "") + n; };
      tail.push((d.getMonth() + 1) + "月" + d.getDate() + "日 " + p2(d.getHours()) + ":" + p2(d.getMinutes()));
    }
    if (tail.length) out.push(tail.join("  "));
    return out;
  }

  function syncPickUi() {
    if (histPick) histPick.textContent = picking ? "取消" : "选择";
    if (histActions) histActions.hidden = !picking;
    if (histDel) {
      var n = 0;
      for (var k in picked) if (picked[k]) n++;
      histDel.disabled = n === 0;
      histDel.textContent = n ? ("删除 (" + n + ")") : "删除";
    }
  }

  /* 离开历史页（返回、关设置、跳别的二级页）就把多选状态收掉。
     否则下次进来按钮还停在「取消」、勾选残留，看着像没退出去。 */
  function resetHistPick() {
    picking = false;
    picked = Object.create(null);
    if (histGrid) {
      var cells = histGrid.querySelectorAll(".tool-hist-cell");
      for (var i = 0; i < cells.length; i++) {
        cells[i].classList.remove("is-sel");
        cells[i].setAttribute("aria-label", "查看这张图");
      }
    }
    syncPickUi();
  }

  function renderHist(list) {
    if (!histGrid) return;
    histList = list;
    histGrid.innerHTML = "";
    histEmpty.hidden = list.length > 0;
    if (histCount) histCount.textContent = list.length ? (list.length + " 张") : "";
    for (var i = 0; i < list.length; i++) {
      (function (it) {
        var cell = document.createElement("button");
        cell.type = "button";
        cell.className = "tool-hist-cell" + (picked[it.id] ? " is-sel" : "");
        cell.setAttribute("aria-label", picking ? "选择这张图" : "查看这张图");
        var im = document.createElement("img");
        im.alt = "";
        im.loading = "lazy";
        if (it.thumb) im.src = it.thumb;
        cell.appendChild(im);
        var cap = document.createElement("span");
        cap.className = "tool-hist-cap";
        cap.textContent = histCap(it);
        cell.appendChild(cap);
        var tick = document.createElement("span");
        tick.className = "tool-hist-tick";
        cell.appendChild(tick);
        cell.addEventListener("click", function () {
          if (picking) {
            if (picked[it.id]) delete picked[it.id];
            else picked[it.id] = true;
            cell.classList.toggle("is-sel", !!picked[it.id]);
            syncPickUi();
          } else {
            openView(it.id, it);
          }
        });
        histGrid.appendChild(cell);
      })(list[i]);
    }
    syncPickUi();
  }

  function loadHist() {
    if (!canHist()) return;
    var list = [];
    try { list = JSON.parse(native("historyList") || "[]") || []; } catch (e) { list = []; }
    renderHist(list);
  }

  function openView(id, it) {
    var d = native("historyLoad", id);
    if (!d) { toast("这张图已经不在本机了"); loadHist(); return; }
    viewId = id;
    if (viewImg) viewImg.src = d;
    if (viewMeta) {
      viewMeta.textContent = "";
      var lines = histMeta(it);
      for (var k = 0; k < lines.length; k++) {
        var sp = document.createElement("span");
        sp.textContent = lines[k];
        viewMeta.appendChild(sp);
      }
    }
    if (!viewPushed) {
      try { history.pushState({ wowView: 1 }, ""); viewPushed = true; } catch (e) {}
    }
    if (viewBox) viewBox.hidden = false;
    document.body.style.overflow = "hidden";
  }

  /* consume 为真时一并吃掉自己压的那层历史：
     点关闭按钮 / 点遮罩走 history.back()，返回键触发的 popstate 则不再动历史。 */
  function closeView(consume) {
    var wasPushed = viewPushed;
    viewPushed = false;
    if (viewBox) viewBox.hidden = true;
    if (viewImg) viewImg.removeAttribute("src");
    viewId = "";
    document.body.style.overflow = "";
    if (consume && wasPushed) {
      skipPop++;
      try { history.back(); } catch (e) { skipPop--; }
    }
  }

  if (viewBox) {
    document.getElementById("tol-view-x").addEventListener("click", function () { closeView(true); });
    viewBox.addEventListener("click", function (e) {
      if (e.target === viewBox) closeView(true);
    });
    document.getElementById("tol-view-save").addEventListener("click", function () {
      if (!viewId || !viewImg) return;
      /* 历史项可能是 webp，后缀要跟着实际格式走，存出来才是能打开的图 */
      var comma = viewImg.src.indexOf(",");
      var head = comma >= 0 ? viewImg.src.slice(0, comma) : "";
      var ext = head.indexOf("image/webp") >= 0 ? "webp" : "png";
      /* 两个实参，不能走 native() 那个只带一个参数的包装 */
      try {
        window.WowNative.saveDataUrl(viewImg.src, "wow-history-" + viewId + "." + ext);
      } catch (e) {}
    });
  }

  /* 右上角「选择 / 取消」：进选择模式可多选，取消时清掉勾选 */
  if (histPick) {
    histPick.addEventListener("click", function () {
      picking = !picking;
      picked = Object.create(null);
      var cells = histGrid ? histGrid.querySelectorAll(".tool-hist-cell") : [];
      for (var i = 0; i < cells.length; i++) {
        cells[i].classList.remove("is-sel");
        cells[i].setAttribute("aria-label", picking ? "选择这张图" : "查看这张图");
      }
      syncPickUi();
    });
  }

  /* 右下角「删除」：只删勾中的，删完退回普通模式 */
  if (histDel) {
    histDel.addEventListener("click", function () {
      var ids = [];
      for (var k in picked) if (picked[k]) ids.push(k);
      if (!ids.length) return;
      confirmAsk("删除历史记录", "确认清除已选历史记录", "是", "否")
        .then(function (ok) {
          if (!ok) return;
          for (var i = 0; i < ids.length; i++) {
            try { native("historyDelete", ids[i]); } catch (e) {}
          }
          picking = false;
          picked = Object.create(null);
          syncPickUi();
          loadHist();
          toast("已删除 " + ids.length + " 张");
        });
    });
  }

  /* tools.js 算完会调这里；转 webp 存，比 PNG 小一个量级 */
  window.__wowHistoryAdd = function (canvasEl, meta) {
    if (!canHist() || !canvasEl) return;
    var url = "";
    try { url = canvasEl.toDataURL("image/webp", 0.92); } catch (e) { url = ""; }
    if (!url || url.indexOf("data:image/webp") !== 0) {
      try { url = canvasEl.toDataURL("image/png"); } catch (e2) { return; }
    }
    /* 超大图转出来的字符串太长，桥接会卡；降一档质量再试 */
    if (url.length > 12 * 1024 * 1024) {
      try { url = canvasEl.toDataURL("image/webp", 0.8); } catch (e3) { return; }
    }
    try {
      window.WowNative.historySave(url, JSON.stringify(meta || {}));
    } catch (e4) {}
    loadHist();
  };

  loadHist();
  window.__wowHistReload = loadHist;
  /* 站点版没有原生存储，入口不显示 */
  if (!canHist() && histEntry) histEntry.hidden = true;

  apply();
  refreshCache();

  /* 打开应用自动查一次（静默）；查到新版才弹「稍后安装 / 立刻安装」。
     设置里关掉「启动时自动检查更新」后这里直接跳过，手动点仍然能查。 */
  if (canUpdate && autoOn()) {
    autoChecking = true;
    setTimeout(function () {
      try {
        window.WowNative.checkUpdate(true);
      } catch (e) {
        autoChecking = false;
      }
    }, 700);
  }
})();
`;

/* 4. 组装页面 */
function buildI18nScript() {
  const rt = fs.readFileSync(path.join(HERE, "i18n-runtime.js"), "utf8");
  return rt
    .replace("__I18N_DICT__", JSON.stringify(I18N))
    .replace("__I18N_ALIAS__", JSON.stringify(LANG_ALIAS));
}

function page() {
  const css = toolCss();
  const bundle = toolMarkup();
  const body = bundle.html;
  /* 设置入口钉在卡片右上角 */
  const markup = body.replace(
    '<div class="tool-root" id="tool-upscale">',
    '<div class="tool-root" id="tool-upscale">\n' + GEAR
  );
  must(markup !== body, "工具容器标记变了，设置齿轮插不进去");
  const i18nScript = buildI18nScript();

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>画质提升</title>
<script>${i18nScript}</script>
<style>
/* 站点主题变量（只保留工具页用到的几个） */
:root {
  --page: #f3f4f6;
  --text: #1a1c1f;
  --entry: #ffffff;
  --border: #e3e5e9;
  --secondary: #6b7280;
  --tertiary: #f2f3f5;
  --primary: #4f8cff;
  /* 主题色：默认沿用原来的蓝，开了动态色彩后由原生换成本机取到的颜色 */
  --accent: #4f8cff;
  --accent-soft: rgba(10, 132, 255, 0.14);
  color-scheme: light dark;
}
/* 深浅色两套值：跟随时用 no-preference 的媒体查询，手动切换用 data-theme。
   两条深色规则的条件互斥（一条要求「没有 data-theme」，一条要求 =dark），
   不会互相打架，也不需要在深色块里堆 !important。 */
@media (prefers-color-scheme: dark) {
  :root:not([data-theme]) {
    --page: #0f1116;
    --text: #e9ecf1;
    --entry: #191c22;
    --border: #2c3139;
    --secondary: #98a2b3;
    --tertiary: #23272f;
    color-scheme: dark;
  }
}
:root[data-theme="dark"] {
  --page: #0f1116;
  --text: #e9ecf1;
  --entry: #191c22;
  --border: #2c3139;
  --secondary: #98a2b3;
  --tertiary: #23272f;
  color-scheme: dark;
}
:root[data-theme="light"] { color-scheme: light; }
* { box-sizing: border-box; }
html, body { margin: 0; }
body {
  background: var(--page);
  color: var(--text);
  font-family: system-ui, -apple-system, "PingFang SC", "MiSans", "Noto Sans SC",
    "Source Han Sans SC", "Microsoft YaHei", sans-serif;
  -webkit-text-size-adjust: 100%;
  -webkit-tap-highlight-color: transparent;
  overscroll-behavior-y: none;
}
/* 安全区：刘海与手势条。工具本体靠上排布，顶部留一小段空白即可。 */
#app {
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  align-items: center;
  min-height: 100vh;
  padding: calc(var(--sat, env(safe-area-inset-top, 0px)) + 10px) 16px
           calc(var(--sab, env(safe-area-inset-bottom, 0px)) + 18px);
}
/* 卡片底板在应用里不需要：站点那块实底是为了压住壁纸，应用底色是纯色。
   去掉背景、边框和圆角。顶部留白加大，把标题压到画面偏下，跟右上角
   固定的设置齿轮拉开层次；齿轮是 fixed 定位，不跟着内容一起下移。
   选择器带 #app 是为了压过下面从 site.css 截过来的 .tool-root。 */
#app .tool-root {
  width: 100%;
  margin: 0;
  padding: 124px 4px 6px;
  background: none;
  border: 0;
  border-radius: 0;
}
/* 齿轮中间的孔跟着页面底色挖，不跟卡片色 */
.tool-root .st-gear-hole { fill: var(--page); }

${css}
${SETTINGS_CSS}
</style>
</head>
<body>
<div id="app">
${markup}
</div>
${SETTINGS_HTML(bundle.about)}
${HISTORY_VIEW}
<script src="/tools.js" defer></script>
<script>${SETTINGS_JS}</script>
</body>
</html>
`;
}

/* 5. 落盘 */
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b);
    else fs.copyFileSync(a, b);
  }
}

function main() {
  must(fs.existsSync(path.join(SRC, "tools", "upscale", "upscalejs.es.js")),
    "_appsrc 里缺少工具库，先在应用仓库跑 node _refresh_appsrc.js 从站点重新固化");

  /* 不整目录删了重建：本机 safe-delete 护栏删 19MB 目录会中止（大目录走回收站超时），
     改成原地覆盖写。真要删模型时手动把旧 onnx 清掉即可。 */
  const up = path.join(OUT, "tools", "upscale");
  fs.mkdirSync(up, { recursive: true });
  fs.writeFileSync(path.join(up, "index.html"), page(), "utf8");

  /* tools.js 站点版保持中文，应用包里的副本换成多语言 t() 调用。 */
  const toolsSrc = fs.readFileSync(path.join(SRC, "tools.js"), "utf8");
  fs.writeFileSync(path.join(OUT, "tools.js"), localizeTools(toolsSrc), "utf8");
  fs.copyFileSync(path.join(SRC, "tools", "upscale", "upscalejs.es.js"),
    path.join(up, "upscalejs.es.js"));
  copyDir(path.join(SRC, "tools", "upscale", "js"), path.join(up, "js"));
  copyDir(path.join(SRC, "tools", "upscale", "models"), path.join(up, "models"));

  /* 支持开发的收款码：源图固化在 _appsrc/support/ 下，拷进应用包供页面显示、
     安卓侧也从同一份资源写相册。没有这张图时页面显示空状态，不影响打包。 */
  const qrSrc = path.join(SRC, "support", "wechat.png");
  if (fs.existsSync(qrSrc)) {
    const qrOut = path.join(OUT, "support");
    fs.mkdirSync(qrOut, { recursive: true });
    fs.copyFileSync(qrSrc, path.join(qrOut, "wechat.png"));
  } else {
    console.log("提示：support/wechat.png 不存在，支持开发页会显示空状态");
  }

  let bytes = 0;
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else bytes += fs.statSync(p).size;
    }
  })(OUT);
  console.log("应用包已生成：" + (bytes / 1048576).toFixed(1) + " MB → " + OUT);
}

main();
