import type { ChannelMessage, ChatMessage, FriendItem } from "./api";

const WS_URL = import.meta.env.VITE_WS_URL || "ws://localhost:4000/ws";

export type WsIncomingEvent =
  | { type: "ready"; data: { userId: string; app: string } }
  | { type: "dm:new"; data: ChatMessage }
  | { type: "channel:new"; data: { serverId: string; message: ChannelMessage } }
  | { type: "friend:request"; data: FriendItem }
  | { type: "friend:accepted"; data: FriendItem }
  | { type: "presence:update"; data: { userId: string; status: "online" | "offline" } }
  | { type: "error"; error: string };

export class ChatSocketClient {
  private ws: WebSocket | null = null;
  private listeners = new Set<(event: WsIncomingEvent) => void>();

  connect(token: string) {
    this.disconnect();
    const url = `${WS_URL}?token=${encodeURIComponent(token)}`;
    const socket = new WebSocket(url);

    socket.addEventListener("message", (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as WsIncomingEvent;
        for (const fn of this.listeners) {
          fn(parsed);
        }
      } catch {
        // Ignora mensagens malformadas
      }
    });

    this.ws = socket;
  }

  disconnect() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  sendDmMessage(dmChannelId: string, content: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket não conectado.");
    }
    this.ws.send(
      JSON.stringify({
        type: "dm:send",
        dmChannelId,
        content,
      })
    );
  }

  sendChannelMessage(channelId: string, content: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket não conectado.");
    }
    this.ws.send(
      JSON.stringify({
        type: "channel:send",
        channelId,
        content,
      })
    );
  }

  onEvent(callback: (event: WsIncomingEvent) => void) {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }
}

export const chatSocket = new ChatSocketClient();
