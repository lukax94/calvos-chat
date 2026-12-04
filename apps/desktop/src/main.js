"use strict";
Object.defineProperty(exports, "__esModule", { value: true });

const electron_1 = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || "http://localhost:5173";
const isDev = !electron_1.app.isPackaged;

let mainWindow = null;
let tray = null;
let isQuitting = false;
let selectedDisplaySourceId = null;

const { autoUpdater } = require("electron-updater");

function registerAutoUpdater() {
  if (!electron_1.app.isPackaged) return;

  autoUpdater.crossOriginHeaders = () => [];
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("error", (err) => {
    console.error("[AutoUpdater] Erro ao verificar/baixar atualização:", err);
  });

  autoUpdater.on("update-downloaded", (info) => {
    console.log("[AutoUpdater] Atualização baixada:", info.version);
  });

  void autoUpdater.checkForUpdatesAndNotify().catch((err) => {
    console.error("[AutoUpdater] Falha ao iniciar checagem:", err);
  });
}

function resolveExistingPath(candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

function getIconPath() {
  return resolveExistingPath([
    path.join(process.resourcesPath, "assets", "icon.png"),
    path.join(__dirname, "..", "assets", "icon.png"),
  ]);
}

function getPackagedWebIndexPath() {
  return resolveExistingPath([
    path.join(process.resourcesPath, "web", "dist", "index.html"),
    path.join(__dirname, "..", "..", "web", "dist", "index.html"),
    path.join(__dirname, "..", "..", "..", "web", "dist", "index.html"),
  ]);
}

function buildUnreadBadgeOverlay(unreadCount) {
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
  const img = electron_1.nativeImage.createFromDataURL(dataUrl);
  return img.isEmpty() ? null : img;
}

function updateTaskbarUnreadBadge(unreadCount) {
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

function registerDesktopIpcHandlers() {
  electron_1.ipcMain.handle("desktop:set-screen-source", (_event, sourceId) => {
    selectedDisplaySourceId = sourceId || null;
    return true;
  });

  electron_1.ipcMain.handle("desktop:get-screen-sources", async () => {
    const sources = await electron_1.desktopCapturer.getSources({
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

  electron_1.ipcMain.handle("calvos:set-unread-count", (_event, unreadCount) => {
    updateTaskbarUnreadBadge(unreadCount);
    return true;
  });

  electron_1.session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await electron_1.desktopCapturer.getSources({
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
        callback({ video: undefined });
        return;
      }

      if (process.platform === "win32") {
        callback({ video: chosen, audio: "loopback" });
      } else {
        callback({ video: chosen });
      }
    } catch {
      selectedDisplaySourceId = null;
      callback({ video: undefined });
    }
  });
}

function showOrCreateMainWindow() {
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

function createMainWindow() {
  const iconPath = getIconPath();

  const win = new electron_1.BrowserWindow({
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
        void electron_1.shell.openExternal(url);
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
            void electron_1.shell.openExternal(targetUrl);
          }
        }
      } else if (target.protocol !== "file:") {
        event.preventDefault();
        if (target.protocol === "https:" || target.protocol === "http:") {
          void electron_1.shell.openExternal(targetUrl);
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

function createTray() {
  if (tray) return;

  tray = new electron_1.Tray(getIconPath());
  tray.setToolTip("Calvo's Chat");

  const contextMenu = electron_1.Menu.buildFromTemplate([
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
          electron_1.app.quit();
        }, 120);
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on("click", () => {
    showOrCreateMainWindow();
  });
}

electron_1.app.on("before-quit", () => {
  isQuitting = true;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("calvos:before-quit");
  }
});

electron_1.app.whenReady().then(() => {
  registerDesktopIpcHandlers();
  createMainWindow();
  createTray();

  electron_1.app.on("activate", () => {
    showOrCreateMainWindow();
  });
});

electron_1.app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && isQuitting) {
    electron_1.app.quit();
  }
});