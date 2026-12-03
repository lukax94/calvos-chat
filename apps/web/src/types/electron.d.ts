export interface CalvosDesktopBridge {
  platform: NodeJS.Platform;
  isDesktop: boolean;
  onBeforeQuit?: (callback: () => void) => () => void;
}

declare global {
  interface Window {
    calvosDesktop?: CalvosDesktopBridge;
  }
}