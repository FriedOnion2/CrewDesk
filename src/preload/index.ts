// 预加载脚本：只把这几件事交给界面——调用 Hub 方法、订阅实时更新、读写外观设置、查更新、点通知跳转。不暴露任何 Node 能力。
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { AiwgBridge, HubUpdate, OpenTarget, ThemeMode, UpdateNotice } from "../shared/types.js";
import type { Lang } from "../shared/i18n.js";

const bridge: AiwgBridge = {
  call: ((method: string, ...args: unknown[]) =>
    ipcRenderer.invoke("aiwg:call", method, args).catch((e: unknown) => {
      // Electron 会在错误前面加「Error invoking remote method ...」，去掉只留 Hub 的原话
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(msg.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ""));
    })) as AiwgBridge["call"],
  onUpdate(listener) {
    const h = (_e: IpcRendererEvent, u: HubUpdate) => listener(u);
    ipcRenderer.on("aiwg:update", h);
    return () => ipcRenderer.removeListener("aiwg:update", h);
  },
  getTheme: () => ipcRenderer.invoke("aiwg:getTheme") as Promise<ThemeMode>,
  setTheme: (mode) => ipcRenderer.invoke("aiwg:setTheme", mode) as Promise<void>,
  getLang: () => ipcRenderer.invoke("aiwg:getLang") as Promise<Lang>,
  setLang: (lang) => ipcRenderer.invoke("aiwg:setLang", lang) as Promise<void>,
  modelPack: (id,action)=>ipcRenderer.invoke("aiwg:modelPack",id,action),
  installUpdate: (version) => ipcRenderer.invoke("aiwg:installUpdate", version),
  cancelUpdate: () => ipcRenderer.invoke("aiwg:cancelUpdate"),
  getInstallState: () => ipcRenderer.invoke("aiwg:getInstallState"),
  onInstallState(listener) {
    const h = (_e: IpcRendererEvent, state: import("../shared/types.js").InstallState) => listener(state);
    ipcRenderer.on("aiwg:installState", h);
    return () => ipcRenderer.removeListener("aiwg:installState", h);
  },
  appVersion: () => ipcRenderer.invoke("aiwg:appVersion"),
  checkRelease: () => ipcRenderer.invoke("aiwg:checkRelease"),
  checkUpdates: () => ipcRenderer.invoke("aiwg:checkUpdates") as Promise<UpdateNotice[]>,
  openReleasePage: (url) => ipcRenderer.invoke("aiwg:openReleasePage", url) as Promise<void>,
  onOpen(listener) {
    const h = (_e: IpcRendererEvent, t: OpenTarget) => listener(t);
    ipcRenderer.on("aiwg:open", h);
    return () => ipcRenderer.removeListener("aiwg:open", h);
  },
};

contextBridge.exposeInMainWorld("aiwg", bridge);
