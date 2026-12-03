import type { ChannelMessage, ChatMessage, FriendItem } from "./api";

const WS_URL = import.meta.env.VITE_WS_URL || "ws://localhost:3333/ws";

export type CallScope = "dm" | "voice";
export type PresenceStatus = "online" | "offline";

export interface CallSignalPayload {
  scope: CallScope;
  targetId: string;
  fromUserId: string;
  toUserId?: string;
  fromUsername?: string;
  fromDisplayName?: string;
  withVideo?: boolean;
  offer?: RTCSessionDescriptionInit;
  answer?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  mediaState?: {
    micEnabled: boolean;
    cameraEnabled: boolean;
    screenSharing: boolean;
  };
}

export type WsIncomingEvent =
  | { type: "ready"; data: { userId: string; app: string } }
  | { type: "dm:new"; data: ChatMessage }
  | { type: "channel:new"; data: { serverId: string; message: ChannelMessage } }
  | { type: "friend:request"; data: FriendItem }
  | { type: "friend:accepted"; data: FriendItem }
  | { type: "presence:update"; data: { userId: string; status: PresenceStatus } }
  | { type: "user:avatar:updated"; data: { userId: string; avatar_url?: string | null } }
  | { type: "call:incoming"; data: CallSignalPayload }
  | { type: "call:accepted"; data: CallSignalPayload }
  | { type: "call:declined"; data: CallSignalPayload }
  | { type: "call:ended"; data: CallSignalPayload }
  | { type: "webrtc:offer"; data: CallSignalPayload }
  | { type: "webrtc:answer"; data: CallSignalPayload }
  | { type: "webrtc:ice"; data: CallSignalPayload }
  | { type: "voice:participants"; data: { channelId: string; userIds: string[] } }
  | { type: "voice:moved"; data: { fromChannelId: string; toChannelId: string; movedByUserId?: string } }
  | { type: "voice:kicked"; data: { channelId: string; kickedByUserId?: string } }
  | { type: "error"; error: string };

export class ChatSocketClient {
  private ws: WebSocket | null = null;
  private listeners = new Set<(event: WsIncomingEvent) => void>();

  connect(token: string) {
    this.disconnect();
    const url = `${WS_URL}?token=${encodeURIComponent(token)}`;
    const socket = new WebSocket(url);

    socket.addEventListener("open", () => {
      console.info("[WS] Conectado a", WS_URL);
    });

    socket.addEventListener("close", (ev) => {
      console.warn("[WS] Fechado:", ev.code, ev.reason || "");
    });

    socket.addEventListener("error", (ev) => {
      console.error("[WS] Erro na conexão:", ev);
    });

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

  sendRaw(payload: Record<string, unknown>) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket não conectado.");
    }
    this.ws.send(JSON.stringify(payload));
  }

  sendPresence(status: PresenceStatus) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    this.ws.send(JSON.stringify({ type: "presence:update", status }));
  }

  sendDmMessage(dmChannelId: string, content: string) {
    this.sendRaw({
      type: "dm:send",
      dmChannelId,
      content,
    });
  }

  sendChannelMessage(channelId: string, content: string) {
    this.sendRaw({
      type: "channel:send",
      channelId,
      content,
    });
  }

  joinVoiceChannel(channelId: string) {
    this.sendRaw({ type: "voice:join", scope: "voice", targetId: channelId, channelId });
  }

  leaveVoiceChannel(channelId: string) {
    this.sendRaw({ type: "voice:leave", scope: "voice", targetId: channelId, channelId });
  }

  moveVoiceParticipant(targetUserId: string, fromChannelId: string, toChannelId: string) {
    this.sendRaw({
      type: "voice:move",
      targetUserId,
      fromChannelId,
      toChannelId,
    });
  }

  kickVoiceParticipant(targetUserId: string, channelId: string) {
    this.sendRaw({
      type: "voice:kick",
      targetUserId,
      channelId,
    });
  }

  startDmCall(dmChannelId: string, withVideo = false) {
    this.sendRaw({ type: "call:start", scope: "dm", targetId: dmChannelId, withVideo });
  }

  acceptDmCall(dmChannelId: string, fromUserId: string) {
    this.sendRaw({ type: "call:accept", scope: "dm", targetId: dmChannelId, toUserId: fromUserId });
  }

  declineDmCall(dmChannelId: string, fromUserId: string) {
    this.sendRaw({ type: "call:decline", scope: "dm", targetId: dmChannelId, toUserId: fromUserId });
  }

  leaveVoiceOrCall(scope: CallScope, targetId: string) {
    this.sendRaw({ type: "call:leave", scope, targetId });
  }

  sendOffer(scope: CallScope, targetId: string, offer: RTCSessionDescriptionInit, toUserId?: string) {
    this.sendRaw({ type: "webrtc:offer", scope, targetId, offer, toUserId });
  }

  sendAnswer(scope: CallScope, targetId: string, answer: RTCSessionDescriptionInit, toUserId?: string) {
    this.sendRaw({ type: "webrtc:answer", scope, targetId, answer, toUserId });
  }

  sendIceCandidate(
    scope: CallScope,
    targetId: string,
    candidate: RTCIceCandidateInit,
    toUserId?: string
  ) {
    this.sendRaw({ type: "webrtc:ice", scope, targetId, candidate, toUserId });
  }

  onEvent(callback: (event: WsIncomingEvent) => void) {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }
}

export const chatSocket = new ChatSocketClient();
