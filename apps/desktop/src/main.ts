import {
  app,
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  Menu,
  nativeImage,
  session,
  shell,
  Tray,
} from "electron";
import fs from "node:fs";
import path from "node:path";

import { autoUpdater } from "electron-updater";

function registerAutoUpdater(): void {
  if (!app.isPackaged) return;

  
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("error", (err) => {
    console.error("[AutoUpdater] Erro ao verificar/baixar atualização:", err);
  });

  autoUpdater.on("update-available", (info) => {
    console.log("[AutoUpdater] Nova versão disponível:", info.version);
  });

  autoUpdater.on("update-downloaded", (info) => {
    console.log("[AutoUpdater] Atualização baixada:", info.version);
  });

  void autoUpdater.checkForUpdatesAndNotify().catch((err) => {
    console.error("[AutoUpdater] Falha ao iniciar checagem:", err);
  });
}

const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || "http://localhost:5173";
const isDev = !app.isPackaged;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let selectedDisplaySourceId: string | null = null;

function resolveExistingPath(candidates: string[]): string {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

function getIconPath(): string {
  return resolveExistingPath([
    path.join(process.resourcesPath, "assets", "icon.png"),
    path.join(__dirname, "..", "assets", "icon.png"),
  ]);
}

function getPackagedWebIndexPath(): string {
  return resolveExistingPath([
    path.join(process.resourcesPath, "web", "dist", "index.html"),
    path.join(__dirname, "..", "..", "web", "dist", "index.html"),
    path.join(__dirname, "..", "..", "..", "web", "dist", "index.html"),
  ]);
}

function buildUnreadBadgeOverlay(unreadCount: number) {
  if (unreadCount <= 0) {
    return null;
  }

  const label = unreadCount > 99 ? "99+" : String(unreadCount);
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <circle cx="16" cy="16" r="14" fill="#ef4444" stroke="#090c0f" stroke-width="2" />
      <text
        x="16"
        y="${label.length >= 3 ? "19.5" : "21"}"
        text-anchor="middle"
        font-family="Segoe UI, Arial, sans-serif"
        font-size="${label.length >= 3 ? "11" : "14"}"
        font-weight="700"
        fill="#ffffff"
      >${label}</text>
    </svg>
  `.trim();

  const dataUrl = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
  const img = nativeImage.createFromDataURL(dataUrl);
  return img.isEmpty() ? null : img;
}

function updateTaskbarUnreadBadge(unreadCount: number): void {
  if (process.platform !== "win32") return;
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const safeCount = Number.isFinite(unreadCount) ? Math.max(0, Math.floor(unreadCount)) : 0;
  const overlay = buildUnreadBadgeOverlay(safeCount);
  const description =
    safeCount > 0
      ? `${safeCount} ${safeCount === 1 ? "mensagem não lida" : "mensagens não lidas"}`
      : "Sem mensagens não lidas";

  mainWindow.setOverlayIcon(overlay, description);
}

function registerDesktopIpcHandlers(): void {
  ipcMain.handle("desktop:set-screen-source", (_event, sourceId: string | null) => {
    selectedDisplaySourceId = sourceId;
    return true;
  });

  ipcMain.handle("desktop:get-screen-sources", async () => {
    const sources = await desktopCapturer.getSources({
      types: ["screen", "window"],
      thumbnailSize: { width: 320, height: 180 },
      fetchWindowIcons: true,
    });

    return sources.map((source) => ({
      id: source.id,
      name: source.name,
      kind: source.id.startsWith("screen:") ? "screen" : "window",
      thumbnailDataUrl: source.thumbnail.isEmpty() ? null : source.thumbnail.toDataURL(),
      appIconDataUrl:
        source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : null,
    }));
  });

  ipcMain.handle("calvos:set-unread-count", (_event, unreadCount: number) => {
    updateTaskbarUnreadBadge(unreadCount);
    return true;
  });

  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ["screen", "window"],
        thumbnailSize: { width: 1, height: 1 },
      });

      const chosen =
        (selectedDisplaySourceId
          ? sources.find((s) => s.id === selectedDisplaySourceId)
          : undefined) ||
        sources.find((s) => s.id.startsWith("screen:")) ||
        sources[0];

      selectedDisplaySourceId = null;

      if (!chosen) {
        callback({ video: undefined as never });
        return;
      }

      if (process.platform === "win32") {
        callback({ video: chosen, audio: "loopback" });
      } else {
        callback({ video: chosen });
      }
    } catch {
      selectedDisplaySourceId = null;
      callback({ video: undefined as never });
    }
  });
}

function showOrCreateMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  createMainWindow();
}

function createMainWindow(): void {
  const iconPath = getIconPath();

  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#090c0f",
    title: "Calvo's Chat",
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow = win;

  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        void shell.openExternal(url);
      }
    } catch {
      // URL inválida ignorada
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, targetUrl) => {
    try {
      const target = new URL(targetUrl);
      if (isDev) {
        const allowedOrigin = new URL(DEV_SERVER_URL).origin;
        if (target.origin !== allowedOrigin) {
          event.preventDefault();
          if (target.protocol === "https:" || target.protocol === "http:") {
            void shell.openExternal(targetUrl);
          }
        }
      } else if (target.protocol !== "file:") {
        event.preventDefault();
        if (target.protocol === "https:" || target.protocol === "http:") {
          void shell.openExternal(targetUrl);
        }
      }
    } catch {
      event.preventDefault();
    }
  });

  win.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  if (isDev) {
    void win.loadURL(DEV_SERVER_URL);
  } else {
    void win.loadFile(getPackagedWebIndexPath());
  }
}

function createTray(): void {
  if (tray) return;

  tray = new Tray(getIconPath());
  tray.setToolTip("Calvo's Chat");

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Abrir Calvo's Chat",
      click: () => {
        showOrCreateMainWindow();
      },
    },
    { type: "separator" },
    {
      label: "Sair",
      click: () => {
        isQuitting = true;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("calvos:before-quit");
        }
        setTimeout(() => {
          app.quit();
        }, 120);
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on("click", () => {
    showOrCreateMainWindow();
  });
}

app.on("before-quit", () => {
  isQuitting = true;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("calvos:before-quit");
  }
});

app.whenReady().then(() => {
  registerDesktopIpcHandlers();
  createMainWindow();
  createTray();

  app.on("activate", () => {
    showOrCreateMainWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && isQuitting) {
    app.quit();
  }
});