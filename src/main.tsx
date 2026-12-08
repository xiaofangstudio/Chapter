import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/comic.css";
import "./styles/mobile.css";
import "./styles/ui-flat.css";
import "./styles/languages.css";
import "./styles/ai-panel.css";
import "./styles/typeset.css";
import { LANGUAGES, type UiLanguage } from "./types";
import { ensureUiPack, setUiLanguage } from "./lib/i18n";

const rootEl = document.getElementById("root")!;
const root = createRoot(rootEl);

// 首屏起不来时不能再留一张白纸：把原因写在窗口里，让人知道是崩了还是卡了。
const showBootFail = (err: unknown) => {
  if (rootEl.childElementCount > 0) return;
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err ?? "未知错误");
  const box = document.createElement("div");
  box.setAttribute("data-boot-fail", "1");
  box.style.cssText =
    "position:fixed;inset:0;display:flex;flex-direction:column;justify-content:center;gap:10px;" +
    "padding:48px 40px;background:#fbf9f4;color:#22201c;font:14px/1.7 system-ui,'Microsoft YaHei',sans-serif;";
  const title = document.createElement("strong");
  title.textContent = "Chapter 没能正常启动";
  title.style.cssText = "font-size:18px;letter-spacing:0.02em";
  const hint = document.createElement("span");
  hint.style.cssText = "color:#6d675d";
  hint.textContent = "先把所有 Chapter 窗口关掉（任务管理器里也确认没有残留进程），再开一次。";
  const detail = document.createElement("pre");
  detail.style.cssText =
    "margin-top:8px;padding:12px;max-height:40vh;overflow:auto;white-space:pre-wrap;" +
    "background:#fff;border:1px solid #e6e1d7;border-radius:10px;font-size:12.5px;color:#4a453d";
  detail.textContent = msg;
  box.append(title, hint, detail);
  rootEl.append(box);
};

window.addEventListener("error", (e) => showBootFail(e.error ?? e.message));
window.addEventListener("unhandledrejection", (e) => showBootFail(e.reason));

// 先落界面风格，避免首屏先闪一下金丝楠木再切成扁平化。
try {
  document.documentElement.dataset.ui = localStorage.getItem("chapter.ui") === "flat" ? "flat" : "wood";
} catch {
  document.documentElement.dataset.ui = "wood";
}

// 中文用户不加载 100KB+ 的自动翻译包；其他语言在首屏前异步取一次，避免闪一下中文。
let stored = "";
try {
  stored = localStorage.getItem("chapter.lang") ?? "";
} catch {
  stored = "";
}
const lang = (LANGUAGES.some((l) => l.key === stored) ? stored : "zh") as UiLanguage;
setUiLanguage(lang);

void (lang === "zh" ? Promise.resolve() : ensureUiPack(lang))
  .catch(() => undefined)
  .finally(() => {
    try {
      root.render(<App />);
    } catch (error) {
      console.error(error);
      showBootFail(error);
    }
  });
