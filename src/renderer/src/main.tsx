import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import { App } from "./App";
import { bridge } from "./bridge";
import { getLang, LANG_KEY } from "../../shared/i18n.js";
import "./styles.css";

const el = document.getElementById("root");
if (!el) throw new Error("找不到 #root");
document.documentElement.lang = getLang() === "en" ? "en" : "zh-CN";
document.title = getLang() === "en" ? "CrewDesk" : "群匠";
// 主进程记的语言为准：和本页缓存的不一样（比如清过缓存）就改过来重载一次
void bridge.getLang().then((l) => {
  if (l !== getLang()) {
    localStorage.setItem(LANG_KEY, l);
    location.reload();
  }
}, () => undefined);

createRoot(el).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
