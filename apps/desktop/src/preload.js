"use strict";
Object.defineProperty(exports, "__esModule", { value: true });

const electron_1 = require("electron");

electron_1.contextBridge.exposeInMainWorld("calvosDesktop", {
  platform: process.platform,
  isDesktop: true,
  onBeforeQuit: (callback) => {
    const listener = () => {
      callback();
    };
    electron_1.ipcRenderer.on("calvos:before-quit", listener);
    return () => {
      electron_1.ipcRenderer.removeListener("calvos:before-quit", listener);
    };
  },
  getScreenSources: () => electron_1.ipcRenderer.invoke("desktop:get-screen-sources"),
  setScreenSource: (sourceId) =>
    electron_1.ipcRenderer.invoke("desktop:set-screen-source", sourceId),
  setUnreadCount: (unreadCount) =>
    electron_1.ipcRenderer.invoke("calvos:set-unread-count", unreadCount),
});