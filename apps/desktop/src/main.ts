import { app, BrowserWindow, Menu, shell, Tray } from "electron";
import fs from "node:fs";
import path from "node:path";

const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || "http://localhost:5173";
const isDev = !app.isPackaged;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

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