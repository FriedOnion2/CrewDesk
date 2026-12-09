import type { AiwgBridge } from "../../shared/types.js";
import { createMockBridge } from "./mock";

declare global {
  interface Window {
    aiwg?: AiwgBridge;
  }
}

/** 在 Electron 里用 preload 暴露的 window.aiwg；在普通浏览器里用内存里的假 Hub。 */
export const isMock = !window.aiwg;
export const bridge: AiwgBridge = window.aiwg ?? createMockBridge();
