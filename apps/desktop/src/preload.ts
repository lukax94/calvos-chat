import { contextBridge, ipcRenderer } from "electron";

export interface DesktopScreenSource {
  id: string;
  name: string;
  kind: "screen" | "window";
  thumbnailDataUrl: string | null;
  appIconDataUrl: string | null;
}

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
  getScreenSources: (): Promise<DesktopScreenSource[]> =>
    ipcRenderer.invoke("desktop:get-screen-sources"),
  setScreenSource: (sourceId: string | null): Promise<boolean> =>
    ipcRenderer.invoke("desktop:set-screen-source", sourceId),
  setUnreadCount: (unreadCount: number): Promise<boolean> =>
    ipcRenderer.invoke("calvos:set-unread-count", unreadCount),
});