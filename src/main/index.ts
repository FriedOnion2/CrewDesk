// Electron 主进程：起 Hub，开窗口，把 HubApi 经 IPC 暴露给界面，把 Hub 的实时更新推给界面。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, safeStorage, shell } from "electron";
import { AgyAdapter } from "../adapters/agy.js";
import { ClaudeAdapter } from "../adapters/claude.js";
import { CodexAdapter } from "../adapters/codex.js";
import { findClaude } from "../adapters/claude-bin.js";
import { Hub } from "../hub/hub.js";
import { checkForUpdates, RELEASES_PAGE } from "../hub/updates.js";
import { THEME_MODES, type HubApi, type HubMethod, type ThemeMode } from "../shared/types.js";
import { runLiveTest } from "./livetest.js";
import { runSelfTest } from "./selftest.js";

const here = dirname(fileURLToPath(import.meta.url));

/** 界面能调用的方法白名单；少写或多写一个都会编译报错 */
const METHODS = [
  "listGroups",
  "createGroup",
  "getSnapshot",
  "loadEarlier",
  "searchEvents",
  "updateGroup",
  "archiveGroup",
  "pickDirectory",
  "inspectDirectory",
  "sendMessage",
  "openAttachment",
  "captureWindow",
  "listInbox",
  "listMilestones",
  "listGroupFiles",
  "listProjectDir",
  "previewGroupFile",
  "openGroupFile",
  "createTopic",
  "addMember",
  "updateMember",
  "removeMember",
  "interruptMember",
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
  "mergeArtifact",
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
] as const satisfies readonly HubMethod[];
type Missing = Exclude<HubMethod, (typeof METHODS)[number]>;
const _allListed: [Missing] extends [never] ? true : Missing = true;
void _allListed;
const ALLOWED = new Set<string>(METHODS);

/** 所有数据放在 ~/.ai-workgroup 下：数据库、手动模型表、成员 worktree、Codex 干净模式的 home */
const DATA_DIR = process.env.AIWG_HOME ?? join(homedir(), ".ai-workgroup");

/** 界面偏好（目前只有外观），存在数据目录里，下次启动开窗前就用上，不会先闪一下别的配色 */
const UI_PREFS = join(DATA_DIR, "ui.json");

function loadTheme(): ThemeMode {
  try {
    const t = (JSON.parse(readFileSync(UI_PREFS, "utf8")) as { theme?: unknown }).theme;
    return THEME_MODES.includes(t as ThemeMode) ? (t as ThemeMode) : "system";
  } catch {
    return "system";
  }
}

function saveTheme(mode: ThemeMode): void {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(UI_PREFS, JSON.stringify({ theme: mode }, null, 2));
}

const windowBg = (): string => (nativeTheme.shouldUseDarkColors ? "#161719" : "#ffffff");

let hub: Hub | undefined;
let win: BrowserWindow | undefined;

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    title: "群匠",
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
  ipcMain.handle("aiwg:getTheme", () => nativeTheme.themeSource);
  ipcMain.handle("aiwg:setTheme", (_e, mode: unknown) => {
    if (!THEME_MODES.includes(mode as ThemeMode)) throw new Error(`未知外观：${String(mode)}`);
    nativeTheme.themeSource = mode as ThemeMode;
    for (const w of BrowserWindow.getAllWindows()) w.setBackgroundColor(windowBg());
    saveTheme(mode as ThemeMode);
  });

  // 每次启动查一次更新；界面加载完来取（查不到就是空的）
  const updates = process.env.AIWG_SELFTEST_OUT ? Promise.resolve([]) : checkForUpdates({ appVersion: app.getVersion(), claude: () => findClaude() });
  ipcMain.handle("aiwg:checkUpdates", () => updates);
  ipcMain.handle("aiwg:openReleasePage", async (_e, url: unknown) => {
    if (typeof url !== "string" || !(url === RELEASES_PAGE || url.startsWith(RELEASES_PAGE + "/"))) throw new Error("只能打开群匠的发布页");
    await shell.openExternal(url);
  });

  await app.whenReady();
  hub = new Hub({
    dbPath: join(DATA_DIR, "hub.db"),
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
      if (err) throw new Error(`打不开这个文件：${err}`);
    },
    captureWindow: async () => {
      if (!win) throw new Error("窗口还没打开");
      const img = await win.webContents.capturePage();
      return new Uint8Array(img.toPNG());
    },
    pickDirectory: async () => {
      const r = await dialog.showOpenDialog(win!, { title: "选择项目目录", properties: ["openDirectory", "createDirectory"] });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
  });
  await hub.start();

  ipcMain.handle("aiwg:call", async (_e, method: string, args: unknown[]) => {
    if (!hub) throw new Error("Hub 还没启动");
    if (!ALLOWED.has(method)) throw new Error(`不允许调用 ${method}`);
    const fn = (hub as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method]!;
    return fn.apply(hub, Array.isArray(args) ? args : []);
  });
  hub.onUpdate((u) => {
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
  void hub
    .close()
    .catch(() => undefined)
    .finally(() => app.quit());
});

app.on("window-all-closed", () => {
  app.quit();
});

main().catch((e: unknown) => {
  dialog.showErrorBox("群匠启动失败", e instanceof Error ? (e.stack ?? e.message) : String(e));
  app.exit(1);
});

export type { HubApi };
