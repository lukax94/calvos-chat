import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("calvosDesktop", {
  platform: process.platform,
  isDesktop: true,
  onBeforeQuit: (callback: () => void) => {
    const listener = () => {
      callback();
    };
    ipcRenderer.on("calvos:before-quit", listener);
    return () => {
      ipcRenderer.removeListener("calvos:before-quit", listener);
    };
  },
});