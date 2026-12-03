"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
var electron_1 = require("electron");
var node_fs_1 = require("node:fs");
var node_path_1 = require("node:path");
var DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || "http://localhost:5173";
var isDev = !electron_1.app.isPackaged;
function resolveExistingPath(candidates) {
    for (var _i = 0, candidates_1 = candidates; _i < candidates_1.length; _i++) {
        var candidate = candidates_1[_i];
        if (candidate && node_fs_1.default.existsSync(candidate)) {
            return candidate;
        }
    }
    return candidates[0];
}
function getIconPath() {
    return resolveExistingPath([
        node_path_1.default.join(process.resourcesPath, "assets", "icon.png"),
        node_path_1.default.join(__dirname, "..", "assets", "icon.png"),
    ]);
}
function getPackagedWebIndexPath() {
    return resolveExistingPath([
        node_path_1.default.join(process.resourcesPath, "web", "dist", "index.html"),
        node_path_1.default.join(__dirname, "..", "..", "web", "dist", "index.html"),
        node_path_1.default.join(__dirname, "..", "..", "..", "web", "dist", "index.html"),
    ]);
}
function createMainWindow() {
    var iconPath = getIconPath();
    var mainWindow = new electron_1.BrowserWindow({
        width: 1280,
        height: 820,
        minWidth: 900,
        minHeight: 600,
        backgroundColor: "#090c0f",
        title: "Calvo's Chat",
        icon: iconPath,
        autoHideMenuBar: true,
        webPreferences: {
            preload: node_path_1.default.join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
    });
    if (isDev) {
        void mainWindow.loadURL(DEV_SERVER_URL);
    }
    else {
        void mainWindow.loadFile(getPackagedWebIndexPath());
    }
}
electron_1.app.whenReady().then(function () {
    createMainWindow();
    electron_1.app.on("activate", function () {
        if (electron_1.BrowserWindow.getAllWindows().length === 0) {
            createMainWindow();
        }
    });
});
electron_1.app.on("window-all-closed", function () {
    if (process.platform !== "darwin") {
        electron_1.app.quit();
    }
});