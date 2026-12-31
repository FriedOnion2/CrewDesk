// Electron 主进程：起 Hub，开窗口，把 HubApi 经 IPC 暴露给界面，把 Hub 的实时更新推给界面。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, safeStorage, shell } from "electron";
import { AgyAdapter } from "../adapters/agy.js";
import { ClaudeAdapter } from "../adapters/claude.js";
import { CodexAdapter } from "../adapters/codex.js";
import { findClaude } from "../adapters/claude-bin.js";
import { ModelPack } from "./model-pack.js";
import { Hub } from "../hub/hub.js";
import { checkForUpdates, checkRelease, isReleasePage } from "../hub/updates.js";
import { getLang, isLang, setLang, tr, type Lang } from "../shared/i18n.js";
import { THEME_MODES, type HubApi, type HubMethod, type HubUpdate, type ThemeMode } from "../shared/types.js";
import { Installer } from "./installer.js";
import { runLiveTest } from "./livetest.js";
import { runSelfTest } from "./selftest.js";

const here = dirname(fileURLToPath(import.meta.url));

/** 界面能调用的方法白名单；少写或多写一个都会编译报错 */
const METHODS = [
  "listGroups",
  "createGroup",
  "getSnapshot",
  "lastPrompt",
  "getImportantRules",
  "saveImportantRules",
  "pickPanels","saveFigure","volcano","exportImportantRules",
  "setSpecFold",
  "specSnapshot",
  "restoreSpec",
  "usageReport", "scanSkills", "assignSkill", "projectGraph", "topicResearch",
  "loadEarlier",
  "searchEvents",
  "updateGroup",
  "archiveGroup",
  "cleanupWorktrees",
  "pickDirectory",
  "inspectDirectory",
  "sendMessage",
  "openAttachment",
  "captureWindow",
  "openPreview",
  "capturePage",
  "listInbox",
  "listMilestones",
  "listGroupFiles",
  "listProjectDir",
  "previewGroupFile",
  "openGroupFile",
  "resolveMentionedPaths",
  "createTopic",
  "privateTopic",
  "addTopicMembers",
  "addMember",
  "updateMember",
  "removeMember",
  "interruptMember",
  "wakeNow",
  "pauseMember",
  "cancelQueued",
  "resetMemberSession",
  "handOff",
  "getRemoteStatus",
  "setRemoteEnabled",
  "rotateRemoteLink",
  "steerMember",
  "previewRoleCard",
  "emergencyStop",
  "unfreeze",
  "decideApproval",
  "createTask",
  "updateTask",
  "confirmTask",
  "cancelTask",
  "mergeArtifact",
  "undoMerge",
  "redoMerge",
  "recheckArtifact",
  "fullArtifactDiff",
  "startDiscussion",
  "stopDiscussion",
  "adoptConclusion",
  "listProviders",
  "refreshModels",
  "addManualModel",
  "removeManualModel",
  "setProviderConcurrency",
  "detectApiProvider",
  "testApiProvider",
  "saveApiProvider",
  "deleteApiProvider",
  "testAcpAgent",
  "saveAcpAgent",
  "deleteAcpAgent",
  "listRoles",
  "saveRole",
  "deleteRole",
  "listCards",
  "saveCard",
  "deleteCard",
  "startBackground","backgroundJobs","backgroundLog","stopBackground",
  "cancelScheduledWake",
  "appendToMessage",
  "recallMessage",
  "ackInbox",
  "answerUser",
] as const satisfies readonly HubMethod[];
type Missing = Exclude<HubMethod, (typeof METHODS)[number]>;
const _allListed: [Missing] extends [never] ? true : Missing = true;
void _allListed;
const ALLOWED = new Set<string>(METHODS);

/** 所有数据放在 ~/.ai-workgroup 下：数据库、手动模型表、成员 worktree、Codex 干净模式的 home */
const DATA_DIR = process.env.AIWG_HOME ?? join(homedir(), ".ai-workgroup");

/** 界面偏好（目前只有外观），存在数据目录里，下次启动开窗前就用上，不会先闪一下别的配色 */
const UI_PREFS = join(DATA_DIR, "ui.json");

function loadPrefs(): { theme?: unknown; lang?: unknown } {
  try {
    return JSON.parse(readFileSync(UI_PREFS, "utf8")) as { theme?: unknown; lang?: unknown };
  } catch {
    return {};
  }
}

function savePrefs(patch: { theme?: ThemeMode; lang?: Lang }): void {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(UI_PREFS, JSON.stringify({ ...loadPrefs(), ...patch }, null, 2));
}

function loadTheme(): ThemeMode {
  const t = loadPrefs().theme;
  return THEME_MODES.includes(t as ThemeMode) ? (t as ThemeMode) : "system";
}

function saveTheme(mode: ThemeMode): void {
  savePrefs({ theme: mode });
}

/** 界面语言：Hub 在群里发的通知和系统对话框跟着它 */
function loadLang(): Lang {
  const l = loadPrefs().lang;
  return isLang(l) ? l : "zh";
}

const windowBg = (): string => (nativeTheme.shouldUseDarkColors ? "#161719" : "#ffffff");

let hub: Hub | undefined;
let installer: Installer | undefined;
let calls = 0;
let win: BrowserWindow | undefined;
/** 网页预览窗口（本机 dev server 之类），只开一个 */
let previewWin: BrowserWindow | undefined;

function checkWebUrl(raw: unknown): string {
  let u: URL;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new Error(tr("地址不对：要以 http:// 或 https:// 开头", "Invalid address: it must start with http:// or https://"));
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(tr("只能打开 http / https 网页", "Only http / https pages can be opened"));
  return u.toString();
}

/** 预览窗口和后台截图窗口共用：不给 Node、不开新窗口（链接交给系统浏览器） */
function webWindow(opts: { show: boolean; offscreen?: boolean }): BrowserWindow {
  const w = new BrowserWindow({
    width: 1280,
    height: 860,
    show: opts.show,
    title: tr("预览", "Preview"),
    autoHideMenuBar: true,
    backgroundColor: "#ffffff",
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, offscreen: opts.offscreen ?? false },
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  return w;
}

/** 等页面加载完（最多 20 秒），再多等一会儿让前端框架把画面渲染出来 */
async function loadForCapture(w: BrowserWindow, url: string): Promise<void> {
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error(tr("页面 20 秒还没加载完，dev server 起来了吗？", "The page hasn't loaded after 20 seconds. Is the dev server running?"))), 20_000).unref());
  await Promise.race([w.loadURL(url), timeout]).catch((e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(
      /ERR_CONNECTION_REFUSED/.test(msg)
        ? tr(`${url} 连不上：dev server 可能没在跑`, `Can't connect to ${url}: the dev server may not be running`)
        : msg.replace(/^Error: /, ""),
    );
  });
  await new Promise((r) => setTimeout(r, 1200));
}

async function openPreview(raw: string): Promise<void> {
  const url = checkWebUrl(raw);
  if (!previewWin || previewWin.isDestroyed()) {
    previewWin = webWindow({ show: true });
    previewWin.on("page-title-updated", (e, title) => {
      e.preventDefault();
      previewWin?.setTitle(tr(`预览 · ${title}`, `Preview · ${title}`));
    });
    previewWin.on("closed", () => (previewWin = undefined));
  }
  previewWin.show();
  previewWin.focus();
  await previewWin.loadURL(url).catch((e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(
      /ERR_CONNECTION_REFUSED/.test(msg)
        ? tr(`${url} 连不上：dev server 可能没在跑`, `Can't connect to ${url}: the dev server may not be running`)
        : msg.replace(/^Error: /, ""),
    );
  });
}

/** 同一个页面（不管 # 后面）：预览窗口开着它就直接截，保留你在里面点出来的状态 */
const samePage = (a: string, b: string) => a.split("#")[0]!.replace(/\/$/, "") === b.split("#")[0]!.replace(/\/$/, "");

async function capturePage(raw: string): Promise<Uint8Array> {
  const url = checkWebUrl(raw);
  if (previewWin && !previewWin.isDestroyed() && samePage(previewWin.webContents.getURL(), url)) {
    return new Uint8Array((await previewWin.webContents.capturePage()).toPNG());
  }
  const w = webWindow({ show: false, offscreen: true });
  try {
    await loadForCapture(w, url);
    const img = await w.webContents.capturePage();
    if (img.isEmpty()) throw new Error(tr("截到的是空白画面", "The screenshot came out blank"));
    return new Uint8Array(img.toPNG());
  } finally {
    w.destroy();
  }
}

const APP_ID = "local.ai-workgroup";

/**
 * Windows 只给开始菜单里有快捷方式（带 AppUserModelID）的程序弹通知。安装版由安装程序建好了；
 * 免安装版（解压即用、便携版）没有：缺的话在开始菜单里补一个指向当前 exe 的，已经有就不动。
 */
function ensureToastShortcut(): void {
  if (process.platform !== "win32" || !app.isPackaged) return;
  const appData = process.env.APPDATA;
  if (!appData) return;
  const link = join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "群匠.lnk");
  try {
    if (existsSync(link)) return;
    shell.writeShortcutLink(link, "create", { target: process.execPath, appUserModelId: APP_ID, description: tr("群匠：多 AI 协作群聊", "CrewDesk: group chat for AI coding agents") });
  } catch {
    /* 建不了就不弹通知，不影响别的 */
  }
}

/** Hub 说有值得叫你回来看的事：窗口不在前台时弹系统通知，点了就回到那条消息 */
function showNotification(u: Extract<HubUpdate, { type: "notify" }>): void {
  if (!win || win.isDestroyed() || !Notification.isSupported()) return;
  if (win.isFocused() && !win.isMinimized()) return;
  // 系统通知可能被勿扰模式吞掉：任务栏图标也闪一下，切回窗口就停
  win.flashFrame(true);
  const n = new Notification({ title: u.title, body: u.body, silent: false });
  n.on("click", () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send("aiwg:open", { groupId: u.groupId, topicId: u.topicId, eventId: u.eventId });
  });
  n.show();
}

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    title: tr("群匠", "CrewDesk"),
    backgroundColor: windowBg(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(here, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // 链接一律用系统浏览器打开，不在应用窗口里跳转
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    if (url !== w.webContents.getURL()) e.preventDefault();
  });
  w.on("focus", () => w.flashFrame(false));
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) void w.loadURL(devUrl);
  else void w.loadFile(join(here, "../renderer/index.html"));
  return w;
}

async function main(): Promise<void> {
  // 换了数据目录（自测、多份数据）就用各自的 Electron 配置目录，单实例锁也按数据目录分开
  // 产品改过名：Electron 配置目录固定用老名字 ai-workgroup，里面有加密 API Key 用的系统密钥，换目录就解不开了
  if (process.env.AIWG_HOME) app.setPath("userData", join(DATA_DIR, "electron"));
  else app.setPath("userData", join(app.getPath("appData"), "ai-workgroup"));
  if (!app.requestSingleInstanceLock()) {
    // 同一个数据库只能有一个 Hub
    app.quit();
    return;
  }
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  // 外观由 nativeTheme 决定：界面的 prefers-color-scheme、窗口边框、滚动条都跟着变
  nativeTheme.themeSource = loadTheme();
  setLang(loadLang());
  ipcMain.handle("aiwg:getLang", () => getLang());
  ipcMain.handle("aiwg:setLang", (_e, lang: unknown) => {
    if (!isLang(lang)) throw new Error(tr(`未知语言：${String(lang)}`, `Unknown language: ${String(lang)}`));
    setLang(lang);
    savePrefs({ lang });
  });
  ipcMain.handle("aiwg:getTheme", () => nativeTheme.themeSource);
  ipcMain.handle("aiwg:setTheme", (_e, mode: unknown) => {
    if (!THEME_MODES.includes(mode as ThemeMode)) throw new Error(tr(`未知外观：${String(mode)}`, `Unknown appearance: ${String(mode)}`));
    nativeTheme.themeSource = mode as ThemeMode;
    for (const w of BrowserWindow.getAllWindows()) w.setBackgroundColor(windowBg());
    saveTheme(mode as ThemeMode);
  });

  // 每次启动查一次更新；界面加载完来取（查不到就是空的）
  const updates = process.env.AIWG_SELFTEST_OUT ? Promise.resolve([]) : checkForUpdates({ appVersion: app.getVersion(), claude: () => findClaude() });
  ipcMain.handle("aiwg:appVersion", () => app.getVersion());
  let pending: ReturnType<typeof checkRelease> | undefined;
  ipcMain.handle("aiwg:checkRelease", () => {
    pending ??= checkRelease({ appVersion: app.getVersion() }).finally(() => { pending = undefined; });
    return pending;
  });
  ipcMain.handle("aiwg:checkUpdates", () => updates);
  ipcMain.handle("aiwg:openReleasePage", async (_e, url: unknown) => {
    if (!isReleasePage(url)) throw new Error(tr("只能打开群匠的发布页", "Only the CrewDesk releases page can be opened"));
    await shell.openExternal(url);
  });

  await app.whenReady();
  if (process.platform === "win32") {
    app.setAppUserModelId(APP_ID);
    if (!process.env.AIWG_SELFTEST_OUT) ensureToastShortcut();
  }
  const pack=new ModelPack(DATA_DIR,app.isPackaged?process.resourcesPath:undefined);
  app.once("will-quit",()=>pack.close());
  hub = new Hub({
    get bge(){return pack.runtime;},
    prioritize:facts=>pack.prioritize(facts),
    dbPath: join(DATA_DIR, "hub.db"),
    confirmResearch: async detail=>{
      if(!win||win.isDestroyed())return false;
      const result=await dialog.showMessageBox(win,{type:"question",title:tr("公开调研","Public research"),
        message:tr("允许这次公开检索？请确认内容不含样本、患者或未公开项目信息。","Send this query? Check for confidential data first."),
        detail,buttons:[tr("取消","Cancel"),tr("仅本次允许","Allow once")],defaultId:0,cancelId:0,noLink:true});
      return result.response===1;
    },
    confirmBackground: async detail=>{
      if(!win||win.isDestroyed())return false;
      const result=await dialog.showMessageBox(win,{type:"warning",title:tr("后台计算","Background job"),
        message:tr("以你的本机权限启动程序？关闭群匠后仍会运行。仅运行你信任的命令。","Run this trusted program with your permissions? It will continue after CrewDesk closes."),
        detail,buttons:[tr("取消","Cancel"),tr("启动","Run")],defaultId:0,cancelId:0,noLink:true});
      return result.response===1;
    },
    confirmRules: async (name, before, after) => {
      if (!win || win.isDestroyed()) return false;
      const result = await dialog.showMessageBox(win, {
        type: "warning", title: "RULES.md",
        message: after ? tr(`确认修改「${name}」的重要规则？`, `Change important rules for “${name}”?`)
          : tr(`确认清空「${name}」的重要规则？`, `Clear important rules for “${name}”?`),
        detail: tr(`原文 ${before.length} 字符，修改后 ${after.length} 字符。对本群全部成员和话题生效，优先于其他项目文件。`,
          `${before.length} → ${after.length} characters. Applies to all members and topics, ahead of other project files.`),
        buttons: [tr("取消", "Cancel"), tr("确认生效", "Confirm")], defaultId: 0, cancelId: 0, noLink: true,
      });
      return result.response === 1;
    },
    pickPanels:async()=>{
      if(!win)return [];
      if(process.env.AIWG_SELFTEST_OUT&&process.env.AIWG_TEST_FIGURE==="1")return [join(DATA_DIR,"selftest-project","second.tsv")];
      const files=await dialog.showOpenDialog(win,{properties:["openFile","multiSelections"],filters:[{name:"SVG / CSV / TSV",extensions:["svg","csv","tsv"]}]});
      return files.canceled?[]:files.filePaths;
    },
    saveFigure: async (f,verify) => {
      if(!win)return false;
      return (await import("./figure.js")).saveFigure(win,f,verify);
    },
    exportRules: async text => {
      if (!win) return false;
      const result = await dialog.showSaveDialog(win, { defaultPath: "RULES.md", filters: [{ name: "Markdown", extensions: ["md"] }] });
      if (result.canceled || !result.filePath) return false;
      if (!/\.md$/i.test(result.filePath)) throw new Error(tr("请选择 .md 文件", "Choose a .md file"));
      writeFileSync(result.filePath, text, "utf8");
      return true;
    },
    adapters: [new ClaudeAdapter(), new CodexAdapter(), new AgyAdapter({})],
    // 导入的 API Key 用系统钥匙串（Windows 上是 DPAPI）加密后存在数据目录，不进数据库、不落明文
    secrets: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptString(plain).toString("base64"),
      decrypt: (cipher) => safeStorage.decryptString(Buffer.from(cipher, "base64")),
    },
    openPath: async (p, reveal) => {
      if (reveal) return shell.showItemInFolder(p);
      const err = await shell.openPath(p);
      if (err) throw new Error(tr(`打不开这个文件：${err}`, `Can't open this file: ${err}`));
    },
    captureWindow: async () => {
      if (!win) throw new Error(tr("窗口还没打开", "The window isn't open yet"));
      const img = await win.webContents.capturePage();
      return new Uint8Array(img.toPNG());
    },
    openPreview,
    capturePage,
    pickDirectory: async () => {
      const r = await dialog.showOpenDialog(win!, { title: tr("选择项目目录", "Choose project folder"), properties: ["openDirectory", "createDirectory"] });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
  });
  await hub.start();
  installer = new Installer({
    current: app.getVersion(), data: DATA_DIR, packaged: app.isPackaged,
    notify: state => { if (win && !win.isDestroyed()) win.webContents.send("aiwg:installState",state); },
    blocker: () => pack.busy || calls || quitting || !hub ? tr("等待当前操作完成","Waiting for pending actions") : hub.updateBlocker(),
    quit: () => app.quit(),
  });
  ipcMain.handle("aiwg:modelPack",(e,id:string,action:string)=>{
    if(!win || e.senderFrame!==win.webContents.mainFrame || quitting || !hub || !hub.store.getGroup(id))throw Error("Main window and existing group required");
    if(action==="cancel")pack.cancel();
    if(action==="test"||action==="install")void pack.run(action==="install");
    return {...pack.state(),...hub.memoryStats(id)};
  });
  ipcMain.handle("aiwg:getInstallState", () => installer!.state);
  ipcMain.handle("aiwg:installUpdate", (e,version:string) => {
    if (!win || e.senderFrame !== win.webContents.mainFrame || quitting) throw Error("Main window required");
    installer!.start(version);
  });
  ipcMain.handle("aiwg:cancelUpdate", e => {
    if (win && e.senderFrame === win.webContents.mainFrame) installer!.cancel();
  });

  ipcMain.handle("aiwg:call", async (_e, method: string, args: unknown[]) => {
    if ((method==="pickPanels"||method==="saveFigure"||method.endsWith("ImportantRules")) && (!win || _e.senderFrame !== win.webContents.mainFrame))
      throw new Error("RULES.md is only accessible from the main window");
    if (!hub) throw new Error(tr("Hub 还没启动", "The hub hasn't started yet"));
    if (!ALLOWED.has(method)) throw new Error(tr(`不允许调用 ${method}`, `Calling ${method} is not allowed`));
    const fn = (hub as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method]!;
    if (quitting) throw Error(tr("群匠正在退出", "CrewDesk is closing"));
    calls++;
    if (!/^(get|list|read|search|preview)/.test(method)) installer?.activity();
    try { return await fn.apply(hub, Array.isArray(args) ? args : []); }
    finally { calls--; }
  });
  hub.onUpdate((u) => {
    if (u.type === "event" || (u.type === "runtime" && (u.runtime.queued || u.runtime.state === "running" || u.runtime.state === "starting"))) installer?.activity();
    if (u.type === "notify") showNotification(u);
    if (win && !win.isDestroyed()) win.webContents.send("aiwg:update", u);
  });

  win = createWindow();
  const selftestOut = process.env.AIWG_SELFTEST_OUT;
  if (selftestOut) {
    const w = win;
    w.webContents.once("did-finish-load", () => {
      const project = process.env.AIWG_SELFTEST_PROJECT ?? join(DATA_DIR, "selftest-project");
      const run = process.env.AIWG_SELFTEST_LIVE === "1" ? runLiveTest : runSelfTest;
      void run(w, selftestOut, project).finally(() => app.quit());
    });
  }
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) win = createWindow();
  });
}

let quitting = false;
app.on("before-quit", (e) => {
  if (quitting || !hub) return;
  // 先停掉所有成员的子进程、关数据库，再退出
  e.preventDefault();
  quitting = true;
  installer?.cancel();
  void hub
    .close()
    .then(() => installer?.afterClose())
    .catch((err) => { if (installer?.state.phase === "installing") dialog.showErrorBox(tr("更新已中止","Update stopped"),String(err)); })
    .finally(() => app.quit());
});

app.on("window-all-closed", () => {
  app.quit();
});

main().catch((e: unknown) => {
  dialog.showErrorBox(tr("群匠启动失败", "CrewDesk failed to start"), e instanceof Error ? (e.stack ?? e.message) : String(e));
  app.exit(1);
});

export type { HubApi };
