﻿import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  api,
  type ChannelItem,
  type ChannelMessage,
  type ChannelType,
  type ChatMessage,
  type DmChannelSummary,
  type FriendItem,
  type ServerBanItem,
  type ServerItem,
  type ServerMemberItem,
  type UserProfile,
} from "./services/api";
import { chatSocket } from "./services/ws";
import { useWebRtcCall, type RemotePeerStream } from "./hooks/useWebRtcCall";
import { playSound } from "./services/sounds";
import { useVoiceActivity } from "./hooks/useVoiceActivity";
import { applyAudioOutputDevice, useMediaDevices } from "./hooks/useMediaDevices";
import { usePeerVolumeGain } from "./hooks/usePeerVolumeGain";
import { useSoundEffects } from "./hooks/useSoundEffects";
import { ImageCropEditor } from "./components/ImageCropEditor";
import { SplashScreen } from "./components/SplashScreen";

const TOKEN_STORAGE_KEY = "calvos_chat_token";
const HIDDEN_MESSAGES_STORAGE_KEY = "calvos_chat_hidden_messages_v1";
const SESSION_NAV_STORAGE_KEY = "calvos_chat_nav_v1";
const AVATARS_STORAGE_KEY = "calvos_chat_avatars_v1";
const MSG_CACHE_STORAGE_KEY = "calvos_chat_msg_cache_v1";
const UNREAD_COUNTS_STORAGE_KEY = "calvos_chat_unread_v1";

const IDLE_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutos sem interação -> ausente
const WEB_AWAY_AWAY_OFFLINE_MS = 20 * 60 * 1000; // 20 minutos após fechar/sair da aba web -> offline

const THEME = {
  // Identidade calvos-chat: carvão ameixa + âmbar "brilho da careca",
  // base familiar tipo Discord, sem ser cópia do blurple.
  railBg: "#120d16",
  sidebarBg: "#1a1420",
  mainBg: "#211a2b",
  surfaceBg: "#2a2138",
  surfaceHover: "#352a47",
  border: "#3a2f4d",
  text: "#f5f0fa",
  textMuted: "#b3a6c4",
  greenPrimary: "#d97706",
  greenHover: "#b45309",
  greenDisabled: "#78350f",
  greenSoft: "rgba(217, 119, 6, 0.16)",
  mineBubble: "#3a2a12",
  mineBubbleBorder: "#5c4318",
  danger: "#dc2626",
  accentInfo: "#fbbf24",
};


export interface DesktopScreenSource {
  id: string;
  name: string;
  kind: "screen" | "window";
  thumbnailDataUrl: string | null;
  appIconDataUrl: string | null;
}

export interface CalvosDesktopBridge {
  platform?: string;
  isDesktop?: boolean;
  onBeforeQuit?: (callback: () => void) => (() => void) | void;
  getScreenSources?: () => Promise<DesktopScreenSourceOption[]>;
  setScreenSource?: (sourceId: string | null) => Promise<boolean> | boolean | void;
  setUnreadCount?: (unreadCount: number) => Promise<boolean> | boolean | void;
}

declare global {
  interface Window {
    calvosDesktop?: CalvosDesktopBridge;
  }
}

interface DesktopScreenSourceOption {
  id: string;
  name: string;
  kind: "screen" | "window";
  thumbnailDataUrl: string | null;
  appIconDataUrl: string | null;
}

type DeliveryReceiptState = "sent" | "delivered" | "read";

type MessageWithMeta = (ChatMessage | ChannelMessage) & {
  edited_at?: string | null;
  editedAt?: string | null;
  delivered_at?: string | null;
  deliveredAt?: string | null;
  read_at?: string | null;
  readAt?: string | null;
};

type DeleteScope = "dm" | "channel";

interface PendingDeleteTarget {
  scope: DeleteScope;
  messageId: string;
  contentPreview: string;
  isMine: boolean;
}

interface ParticipantContextMenuState {
  userId: string;
  channelId: string;
  x: number;
  y: number;
}

interface ChannelContextMenuState {
  channel: ChannelItem;
  x: number;
  y: number;
}

interface MemberContextMenuState {
  member: ServerMemberItem;
  x: number;
  y: number;
}

interface BanModalState {
  member: ServerMemberItem;
  mode: "temp" | "perm";
  durationMinutes: number;
  reason: string;
}

interface TempBanInfo {
  reason: string | null;
  expiresAt: string;
}

interface VoiceStageTile {
  key: string;
  userId: string;
  label: string;
  isLocal: boolean;
  stream: MediaStream | null;
  isVideo: boolean;
  badgeText?: string;
}

type CachedTileStreamEntry = {
  trackId: string;
  stream: MediaStream;
};

type TileStreamCacheMap = Map<string, CachedTileStreamEntry>;

type HiddenMessagesMap = Record<string, Record<string, string[]>>;
type AvatarsMap = Record<string, string>;
type UnreadCountMap = Record<string, number>;

interface PersistedNavState {
  viewMode?: "dm" | "server";
  activeDmId?: string | null;
  activeServerId?: string | null;
  activeChannelId?: string | null;
  activeVoiceChannelId?: string | null;
}

interface ReplyMeta {
  id: string;
  author: string;
  preview: string;
}

function formatRemainingDuration(expiresAtIso: string, nowMs: number): string {
  const diffMs = Math.max(0, new Date(expiresAtIso).getTime() - nowMs);
  const totalSeconds = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  if (minutes > 0 || hours > 0 || days > 0) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(" ");
}

function RemoteAudioPlayer({
  stream,
  audioOutputId,
  volumePercent = 100,
  muted = false,
}: {
  stream: MediaStream | null;
  audioOutputId?: string;
  volumePercent?: number;
  muted?: boolean;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!stream) {
      el.srcObject = null;
      return;
    }
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    void el.play().catch(() => {});
  }, [stream, muted]);

  useEffect(() => {
    if (!audioOutputId) return;
    void applyAudioOutputDevice(audioRef.current, audioOutputId);
  }, [audioOutputId, stream]);

  usePeerVolumeGain({
    stream,
    volumePercent,
    muted,
    audioOutputId,
    fallbackAudioRef: audioRef,
  });

  return (
    <audio
      ref={audioRef}
      autoPlay
      playsInline
      muted={muted}
      style={{ display: "none" }}
    />
  );
}

function AvatarBadge({
  src,
  label,
  size = 24,
  speaking = false,
}: {
  src?: string | null;
  label: string;
  size?: number;
  speaking?: boolean;
}) {
  const initials = (label || "U")
    .replace(/\s*\(você\)\s*$/i, "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || "")
    .join("");

  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        flexShrink: 0,
        overflow: "hidden",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        background: THEME.surfaceBg,
        border: speaking ? `2.5px solid ${THEME.accentInfo}` : `1px solid ${THEME.border}`,
        boxShadow: speaking ? "0 0 0 2px rgba(74, 222, 128, 0.25)" : "none",
        transition: "border-color 0.12s ease, box-shadow 0.12s ease",
      }}
    >
      {src ? (
        <img
          src={src}
          alt={label}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            display: "block",
          }}
        />
      ) : (
        <span
          style={{
            fontSize: Math.max(9, Math.floor(size * 0.38)),
            fontWeight: 700,
            color: THEME.accentInfo,
            lineHeight: 1,
          }}
        >
          {initials || "U"}
        </span>
      )}
    </div>
  );
}

function FullscreenEnterIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="15 3 21 3 21 9" />
      <polyline points="9 21 3 21 3 15" />
      <line x1="21" y1="3" x2="14" y2="10" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  );
}

function FullscreenExitIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="4 14 10 14 10 20" />
      <polyline points="20 10 14 10 14 4" />
      <line x1="14" y1="10" x2="21" y2="3" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  );
}

function VoiceParticipantCard({
  label,
  avatarSrc,
  stream,
  volumePercent = 100,
  isLocal = false,
  isVideo = false,
  speaking = false,
  spotlight = false,
  badgeText,
  onClick,
  onContextMenu,
}: {
  label: string;
  avatarSrc?: string | null;
  stream?: MediaStream | null;
  volumePercent?: number;
  isLocal?: boolean;
  isVideo?: boolean;
  speaking?: boolean;
  spotlight?: boolean;
  badgeText?: string;
  onClick?: () => void;
  onContextMenu?: (e: React.MouseEvent<HTMLDivElement>) => void;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const mediaRef = useRef<HTMLVideoElement | null>(null);
  const [isCardFullscreen, setIsCardFullscreen] = useState(false);

  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    if (!stream || !isVideo) {
      if (el.srcObject) el.srcObject = null;
      return;
    }
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (el.paused) {
      void el.play().catch(() => {});
    }
  }, [stream, isVideo]);

  useEffect(() => {
    function onFullscreenChange() {
      const fsEl = document.fullscreenElement;
      setIsCardFullscreen(Boolean(fsEl && cardRef.current && fsEl === cardRef.current));
    }
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  async function handleToggleCardFullscreen(e: React.MouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    try {
      if (document.fullscreenElement === cardRef.current) {
        await document.exitFullscreen();
      } else if (cardRef.current?.requestFullscreen) {
        await cardRef.current.requestFullscreen();
      }
    } catch (err) {
      console.error("[Fullscreen] Falha ao alternar tela cheia:", err);
    }
  }

  const minCardHeight = isCardFullscreen ? "100vh" : spotlight ? 340 : 200;
  const maxCardHeight = isCardFullscreen ? "100vh" : spotlight ? 540 : 380;

  return (
    <div
      ref={cardRef}
      onClick={onClick}
      onContextMenu={onContextMenu}
      style={{
        position: "relative",
        width: "100%",
        maxWidth: "100%",
        height: isCardFullscreen ? "100vh" : "100%",
        background: THEME.railBg,
        border: spotlight
          ? `2px solid ${THEME.greenPrimary}`
          : speaking
            ? `2px solid ${THEME.accentInfo}`
            : `1px solid ${THEME.border}`,
        boxShadow: spotlight
          ? "0 0 18px rgba(22, 163, 74, 0.25)"
          : speaking
            ? "0 0 14px rgba(74, 222, 128, 0.22)"
            : "none",
        borderRadius: isCardFullscreen ? 0 : 10,
        minHeight: minCardHeight,
        maxHeight: maxCardHeight,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        cursor: onClick ? "pointer" : "default",
        transition: "border-color 0.12s ease, box-shadow 0.12s ease",
      }}
    >
      {stream && isVideo ? (
        <video
          ref={mediaRef}
          autoPlay
          playsInline
          muted
          style={{
            width: "100%",
            height: "100%",
            minHeight: minCardHeight,
            maxHeight: maxCardHeight,
            objectFit: isCardFullscreen ? "contain" : "cover",
            display: "block",
            background: "#050709",
          }}
        />
      ) : (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 8,
            padding: 16,
          }}
        >
          <AvatarBadge
            src={avatarSrc}
            label={label}
            size={isCardFullscreen || spotlight ? 92 : 72}
            speaking={speaking}
          />
        </div>
      )}

      <div
        style={{
          position: "absolute",
          top: 8,
          right: 8,
          display: "flex",
          alignItems: "center",
          gap: 6,
          zIndex: 4,
        }}
      >
        {spotlight && !isCardFullscreen && (
          <span
            style={{
              background: "rgba(22, 163, 74, 0.25)",
              border: `1px solid ${THEME.greenPrimary}`,
              color: THEME.accentInfo,
              fontSize: 10,
              fontWeight: 700,
              padding: "2px 7px",
              borderRadius: 999,
            }}
          >
            EM EVIDÊNCIA
          </span>
        )}

        {badgeText && (
          <span
            style={{
              background: "rgba(9, 12, 15, 0.82)",
              border: `1px solid ${THEME.border}`,
              color: THEME.accentInfo,
              fontSize: 10,
              fontWeight: 600,
              padding: "2px 7px",
              borderRadius: 999,
            }}
          >
            {badgeText}
          </span>
        )}

        <button
          type="button"
          onClick={(e) => void handleToggleCardFullscreen(e)}
          title={isCardFullscreen ? "Sair da tela cheia" : "Tela cheia"}
          aria-label={isCardFullscreen ? "Sair da tela cheia" : "Tela cheia"}
          style={{
            width: 28,
            height: 28,
            borderRadius: 10,
            border: `1px solid ${THEME.border}`,
            background: "rgba(9, 12, 15, 0.85)",
            color: THEME.text,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            padding: 0,
          }}
        >
          {isCardFullscreen ? <FullscreenExitIcon size={13} /> : <FullscreenEnterIcon size={13} />}
        </button>
      </div>

      <div
        style={{
          position: "absolute",
          left: 8,
          bottom: 8,
          background: "rgba(9, 12, 15, 0.82)",
          border: `1px solid ${speaking ? THEME.accentInfo : THEME.border}`,
          borderRadius: 10,
          padding: "3px 8px",
          fontSize: 11,
          fontWeight: 600,
          color: speaking ? THEME.accentInfo : THEME.text,
          maxWidth: "85%",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          zIndex: 4,
        }}
      >
        {label}
        {!isLocal && volumePercent !== 100 ? ` · ${volumePercent}%` : ""}
      </div>
    </div>
  );
}

function CameraIcon({ disabled = false, size = 15 }: { disabled?: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M23 7l-7 5 7 5V7z" />
      <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
      {disabled && <line x1="3" y1="3" x2="21" y2="21" stroke="#f87171" strokeWidth="2.2" />}
    </svg>
  );
}

function SettingsGearIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  );
}

function ChatBubbleIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2Z" />
    </svg>
  );
}

function InviteUserIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <line x1="19" y1="8" x2="19" y2="14" />
      <line x1="22" y1="11" x2="16" y2="11" />
    </svg>
  );
}

function MicIcon({ muted = false, size = 15 }: { muted?: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="22" />
      {muted && <line x1="3" y1="3" x2="21" y2="21" stroke="#f87171" strokeWidth="2.2" />}
    </svg>
  );
}

function HeadphonesIcon({ muted = false, size = 15 }: { muted?: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
      <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
      {muted && <line x1="3" y1="3" x2="21" y2="21" stroke="#f87171" strokeWidth="2.2" />}
    </svg>
  );
}

function ScreenShareIcon({ sharing = false, size = 15 }: { sharing?: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <line x1="8" y1="21" x2="16" y2="21" />
      <line x1="12" y1="17" x2="12" y2="21" />
      {sharing ? (
        <>
          <line x1="9.5" y1="7.5" x2="14.5" y2="12.5" stroke="#f87171" strokeWidth="2.2" />
          <line x1="14.5" y1="7.5" x2="9.5" y2="12.5" stroke="#f87171" strokeWidth="2.2" />
        </>
      ) : (
        <>
          <polyline points="9 11 12 8 15 11" />
          <line x1="12" y1="8" x2="12" y2="13" />
        </>
      )}
    </svg>
  );
}

function PhoneHangupIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91" />
      <line x1="23" y1="1" x2="1" y2="23" />
    </svg>
  );
}

function PencilIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  );
}

function TrashIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    </svg>
  );
}

function PlusIcon({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function ReplyArrowIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="9 17 4 12 9 7" />
      <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
    </svg>
  );
}

function extractReplyMeta(msg: unknown): ReplyMeta | null {
  if (!msg || typeof msg !== "object") return null;
  const anyMsg = msg as Record<string, unknown>;
  const replyObj =
    (anyMsg.reply_to && typeof anyMsg.reply_to === "object"
      ? (anyMsg.reply_to as Record<string, unknown>)
      : null) ||
    (anyMsg.replyTo && typeof anyMsg.replyTo === "object"
      ? (anyMsg.replyTo as Record<string, unknown>)
      : null);

  const id = String(
    replyObj?.id ??
      replyObj?.messageId ??
      anyMsg.reply_to_id ??
      anyMsg.replyToId ??
      ""
  ).trim();
  const author = String(
    replyObj?.author ??
      replyObj?.authorName ??
      anyMsg.reply_to_author ??
      anyMsg.replyToAuthor ??
      ""
  ).trim();
  const preview = String(
    replyObj?.preview ??
      replyObj?.content ??
      anyMsg.reply_to_preview ??
      anyMsg.replyToPreview ??
      ""
  ).trim();

  if (!id && !author && !preview) return null;
  return {
    id: id || "ref",
    author: author || "mensagem",
    preview: preview || "Mensagem original",
  };
}

function renderFormattedMessageContent(text: string, currentUsername?: string | null) {
  const tokenRegex = /(https?:\/\/[^\s<]+|@todos|@[a-zA-Z0-9_.-]+)/g;
  const parts = text.split(tokenRegex);
  const normalizedMe = (currentUsername || "").replace(/^@/, "").toLowerCase();

  return parts.map((part, index) => {
    if (!part) return null;

    if (/^https?:\/\/[^\s<]+$/.test(part)) {
      const cleanUrl = part.replace(/[.,!?;:]+$/, "");
      const trailingPunct = part.slice(cleanUrl.length);

      return (
        <span key={`tok-${index}`}>
          <a
            href={cleanUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            style={{
              color: THEME.accentInfo,
              textDecoration: "underline",
              wordBreak: "break-all",
            }}
          >
            {cleanUrl}
          </a>
          {trailingPunct}
        </span>
      );
    }

    if (/^@todos$/i.test(part)) {
      return (
        <span
          key={`tok-${index}`}
          style={{
            background: "rgba(250, 204, 21, 0.16)",
            color: "#fde047",
            border: "1px solid rgba(250, 204, 21, 0.35)",
            borderRadius: 8,
            padding: "0 5px",
            fontWeight: 700,
            fontSize: "0.95em",
          }}
        >
          {part}
        </span>
      );
    }

    if (/^@[a-zA-Z0-9_.-]+$/.test(part)) {
      const handle = part.slice(1).toLowerCase();
      const isMentioningMe = Boolean(normalizedMe && handle === normalizedMe);
      return (
        <span
          key={`tok-${index}`}
          style={{
            background: isMentioningMe ? "rgba(74, 222, 128, 0.22)" : "rgba(74, 222, 128, 0.12)",
            color: THEME.accentInfo,
            border: isMentioningMe
              ? `1px solid ${THEME.accentInfo}`
              : "1px solid rgba(74, 222, 128, 0.28)",
            borderRadius: 8,
            padding: "0 5px",
            fontWeight: isMentioningMe ? 700 : 600,
            fontSize: "0.95em",
          }}
        >
          {part}
        </span>
      );
    }

    return <span key={`tok-${index}`}>{part}</span>;
  });
}

function getEditedTimestamp(msg: MessageWithMeta): string | null | undefined {
  return msg.edited_at ?? msg.editedAt;
}

function resolveDeliveryState(
  msg: MessageWithMeta,
  overrides?: Record<string, DeliveryReceiptState>
): DeliveryReceiptState {
  if (overrides && msg.id && overrides[msg.id]) {
    return overrides[msg.id];
  }
  const anyMsg = msg as Record<string, unknown>;
  if (msg.read_at || msg.readAt || anyMsg.read === true || anyMsg.status === "read") {
    return "read";
  }
  if (
    msg.delivered_at ||
    msg.deliveredAt ||
    anyMsg.delivered === true ||
    anyMsg.status === "delivered"
  ) {
    return "delivered";
  }
  return "sent";
}

function DeliveryReceiptBadge({ state }: { state: DeliveryReceiptState }) {
  const isRead = state === "read";
  const isDelivered = state === "delivered" || isRead;
  const label = isRead ? "Lida" : isDelivered ? "Entregue" : "Enviada";
  const symbol = isDelivered ? "✓✓" : "✓";

  return (
    <span
      title={label}
      style={{
        fontSize: 10,
        fontWeight: 700,
        color: isRead ? THEME.accentInfo : isDelivered ? THEME.text : THEME.textMuted,
        letterSpacing: "-0.3px",
      }}
    >
      {symbol} {label}
    </span>
  );
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "object" && err !== null && "message" in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && m) return m;
  }
  return fallback;
}

function loadHiddenMessages(): HiddenMessagesMap {
  try {
    const raw = localStorage.getItem(HIDDEN_MESSAGES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function loadPersistedNav(): PersistedNavState {
  try {
    const raw = sessionStorage.getItem(SESSION_NAV_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function loadAvatarsMap(): AvatarsMap {
  try {
    const raw = localStorage.getItem(AVATARS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function loadUnreadMap(): UnreadCountMap {
  try {
    const raw = localStorage.getItem(UNREAD_COUNTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

interface MessageCacheStore {
  dms: Record<string, ChatMessage[]>;
  channels: Record<string, ChannelMessage[]>;
}

function loadMessageCache(): MessageCacheStore {
  try {
    const raw = localStorage.getItem(MSG_CACHE_STORAGE_KEY);
    if (!raw) return { dms: {}, channels: {} };
    const parsed = JSON.parse(raw);
    return {
      dms: typeof parsed?.dms === "object" && parsed.dms !== null ? parsed.dms : {},
      channels:
        typeof parsed?.channels === "object" && parsed.channels !== null ? parsed.channels : {},
    };
  } catch {
    return { dms: {}, channels: {} };
  }
}

function mergeMessagesById<T extends { id: string; created_at?: string }>(
  existing: T[],
  incoming: T[]
): T[] {
  const map = new Map<string, T>();
  for (const item of existing) {
    if (item?.id) map.set(item.id, item);
  }
  for (const item of incoming) {
    if (item?.id) {
      const prev = map.get(item.id);
      map.set(item.id, prev ? { ...prev, ...item } : item);
    }
  }
  return Array.from(map.values()).sort((a, b) => {
    const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
    const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
    return ta - tb;
  });
}

function useWindowWidth() {
  const [width, setWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280
  );

  useEffect(() => {
    function onResize() {
      setWidth(window.innerWidth);
    }
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return width;
}

export function App() {
  const initialNav = useMemo(() => loadPersistedNav(), []);
  const windowWidth = useWindowWidth();
  const isDesktopApp = Boolean(window.calvosDesktop?.isDesktop);

  const [token, setToken] = useState<string | null>(() => localStorage.getItem(TOKEN_STORAGE_KEY));
  const [me, setMe] = useState<UserProfile | null>(null);
  const meRef = useRef<UserProfile | null>(null);
  meRef.current = me;
  const [isUserAway, setIsUserAway] = useState(false);
  const [showSplash, setShowSplash] = useState(false);
  const [splashMinElapsed, setSplashMinElapsed] = useState(false);
  const [initialDataLoaded, setInitialDataLoaded] = useState(false);
  const [resetToken] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("resetToken")
  );
  const [authMode, setAuthMode] = useState<"login" | "register" | "forgot" | "reset">(
    resetToken ? "reset" : "login"
  );
  const [authNotice, setAuthNotice] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [authLoading, setAuthLoading] = useState(false);

  const [isScreenShareMenuOpen, setIsScreenShareMenuOpen] = useState(false);
  const [screenShareRes, setScreenShareRes] = useState<"1080p" | "720p" | "480p">("720p");
  const [screenShareFps, setScreenShareFps] = useState<15 | 30 | 60>(30);
  const [spotlightTileKey, setSpotlightTileKey] = useState<string | null>(null);

  const [isScreenPickerOpen, setIsScreenPickerOpen] = useState(false);
  const [screenSources, setScreenSources] = useState<DesktopScreenSourceOption[]>([]);
  const [loadingScreenSources, setLoadingScreenSources] = useState(false);
  const [pendingScreenQuality, setPendingScreenQuality] = useState<{
    width: number;
    height: number;
    frameRate: number;
  } | null>(null);

  const [unreadByConversation, setUnreadByConversation] = useState<UnreadCountMap>(() =>
    loadUnreadMap()
  );
  const [receiptsByMessageId, setReceiptsByMessageId] = useState<
    Record<string, DeliveryReceiptState>
  >({});

  const [persistedVoiceChannelId, setPersistedVoiceChannelId] = useState<string | null>(
    initialNav.activeVoiceChannelId ?? null
  );
  const persistedVoiceChannelIdRef = useRef<string | null>(initialNav.activeVoiceChannelId ?? null);
  persistedVoiceChannelIdRef.current = persistedVoiceChannelId;
  const silentVoiceSyncRef = useRef(false);

  const [peerVolumes, setPeerVolumes] = useState<Record<string, number>>({});
  const [participantMenu, setParticipantMenu] = useState<ParticipantContextMenuState | null>(null);
  const [participantActionFeedback, setParticipantActionFeedback] = useState("");

  const [channelContextMenu, setChannelContextMenu] = useState<ChannelContextMenuState | null>(null);
  const [editingChannelTarget, setEditingChannelTarget] = useState<ChannelItem | null>(null);
  const [editingChannelName, setEditingChannelName] = useState("");

  const [memberContextMenu, setMemberContextMenu] = useState<MemberContextMenuState | null>(null);
  const [banModal, setBanModal] = useState<BanModalState | null>(null);
  const [banBusy, setBanBusy] = useState(false);

  const [tempBansByServer, setTempBansByServer] = useState<Record<string, TempBanInfo>>({});
  const [tempBanDialogServerId, setTempBanDialogServerId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  const [isServerSettingsOpen, setIsServerSettingsOpen] = useState(false);
  const [serverSettingsTab, setServerSettingsTab] = useState<"general" | "bans">("general");
  const [serverNameDraft, setServerNameDraft] = useState("");
  const [serverIconDraft, setServerIconDraft] = useState("");
  const [serverSettingsFeedback, setServerSettingsFeedback] = useState("");
  const [savingServerSettings, setSavingServerSettings] = useState(false);
  const [serverBans, setServerBans] = useState<ServerBanItem[]>([]);
  const [loadingBans, setLoadingBans] = useState(false);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"media" | "profile">("media");
  const [cameraPreviewStream, setCameraPreviewStream] = useState<MediaStream | null>(null);
  const [cameraPreviewError, setCameraPreviewError] = useState<string | null>(null);
  const cameraPreviewRef = useRef<HTMLVideoElement | null>(null);

  const [micGainPercent, setMicGainPercent] = useState<number>(() => {
    try {
      const saved = localStorage.getItem("calvos_chat_mic_gain_v1");
      const parsed = saved ? Number(saved) : 100;
      return Number.isFinite(parsed) ? Math.max(0, Math.min(200, Math.round(parsed))) : 100;
    } catch {
      return 100;
    }
  });
  const micGainNodeRef = useRef<GainNode | null>(null);
  const micTestCtxRef = useRef<AudioContext | null>(null);
  const micTestRawStreamRef = useRef<MediaStream | null>(null);
  const micTestAudioRef = useRef<HTMLAudioElement | null>(null);
  const [isMicTesting, setIsMicTesting] = useState(false);
  const [micTestError, setMicTestError] = useState<string | null>(null);

  const [avatarsByUser, setAvatarsByUser] = useState<AvatarsMap>(() => loadAvatarsMap());
  const [isAvatarModalOpen, setIsAvatarModalOpen] = useState(false);
  const [avatarDraftUrl, setAvatarDraftUrl] = useState("");
  const [avatarFeedback, setAvatarFeedback] = useState("");
  const [savingAvatar, setSavingAvatar] = useState(false);

  const [viewMode, setViewMode] = useState<"dm" | "server">(
    initialNav.viewMode === "server" ? "server" : "dm"
  );
  const viewModeRef = useRef<"dm" | "server">(viewMode);
  viewModeRef.current = viewMode;
  const [showRightPanelOnSmall, setShowRightPanelOnSmall] = useState(false);

  const [voiceChatOpen, setVoiceChatOpen] = useState(false);
  const [voiceChatChannelId, setVoiceChatChannelId] = useState<string | null>(null);
  const [voiceChatMessages, setVoiceChatMessages] = useState<ChannelMessage[]>([]);
  const [voiceChatDraft, setVoiceChatDraft] = useState("");

  const [friends, setFriends] = useState<FriendItem[]>([]);
  const [incoming, setIncoming] = useState<FriendItem[]>([]);
  const [isAddFriendModalOpen, setIsAddFriendModalOpen] = useState(false);
  const [friendSearchInput, setFriendSearchInput] = useState("");
  const [searchResults, setSearchResults] = useState<UserProfile[]>([]);
  const [isSearchingUsers, setIsSearchingUsers] = useState(false);
  const [sendingRequestToId, setSendingRequestToId] = useState<string | null>(null);
  const [sentUserIds, setSentUserIds] = useState<Set<string>>(new Set());
  const [modalFriendFeedback, setModalFriendFeedback] = useState("");

  const initialMsgCache = useMemo(() => loadMessageCache(), []);
  const [dms, setDms] = useState<DmChannelSummary[]>(() => {
    try {
      const raw = localStorage.getItem("calvos_chat_dms_v1");
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [activeDmId, setActiveDmId] = useState<string | null>(initialNav.activeDmId ?? null);
  const activeDmIdRef = useRef<string | null>(null);
  activeDmIdRef.current = activeDmId;
  const [dmMessages, setDmMessages] = useState<ChatMessage[]>(() =>
    initialNav.activeDmId ? initialMsgCache.dms[initialNav.activeDmId] || [] : []
  );

  const [servers, setServers] = useState<ServerItem[]>([]);
  const serversRef = useRef<ServerItem[]>([]);
  serversRef.current = servers;

  const [serverMembers, setServerMembers] = useState<ServerMemberItem[]>([]);
  const [activeServerId, setActiveServerId] = useState<string | null>(
    initialNav.activeServerId ?? null
  );
  const activeServerIdRef = useRef<string | null>(null);
  activeServerIdRef.current = activeServerId;

  const [activeChannelId, setActiveChannelId] = useState<string | null>(
    initialNav.activeChannelId ?? null
  );
  const activeChannelIdRef = useRef<string | null>(null);
  activeChannelIdRef.current = activeChannelId;

  const voiceChatChannelIdRef = useRef<string | null>(null);
  voiceChatChannelIdRef.current = voiceChatChannelId;

  const [channelMessages, setChannelMessages] = useState<ChannelMessage[]>(() =>
    initialNav.activeChannelId ? initialMsgCache.channels[initialNav.activeChannelId] || [] : []
  );
  const [isCreatingServer, setIsCreatingServer] = useState(false);
  const [isCreatingChannel, setIsCreatingChannel] = useState(false);
  const [isAddingMember, setIsAddingMember] = useState(false);
  const [newServerName, setNewServerName] = useState("");
  const [newChannelName, setNewChannelName] = useState("");
  const [newChannelType, setNewChannelType] = useState<ChannelType>("text");
  const [addMemberUsername, setAddMemberUsername] = useState("");
  const [serverFeedback, setServerFeedback] = useState("");

  const [voiceParticipantsByChannel, setVoiceParticipantsByChannel] = useState<
    Record<string, string[]>
  >({});
  const voiceParticipantsRef = useRef<Record<string, string[]>>({});
  voiceParticipantsRef.current = voiceParticipantsByChannel;

  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [messageActionLoadingId, setMessageActionLoadingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteTarget | null>(null);
  const [hiddenByUser, setHiddenByUser] = useState<HiddenMessagesMap>(() => loadHiddenMessages());

  const [replyingTo, setReplyingTo] = useState<ReplyMeta | null>(null);
  const [replyMetaByMessageId, setReplyMetaByMessageId] = useState<Record<string, ReplyMeta>>({});
  const pendingOutboundRepliesRef = useRef<
    Array<{ scope: "dm" | "channel"; targetId: string; content: string; reply: ReplyMeta }>
  >([]);
  const lastReplyByTargetRef = useRef<Record<string, ReplyMeta>>({});
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionStartIndex, setMentionStartIndex] = useState<number | null>(null);
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const mainInputRef = useRef<HTMLInputElement | null>(null);
  const messageDomRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const [draft, setDraft] = useState("");
  const [wsConnected, setWsConnected] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const voiceChatEndRef = useRef<HTMLDivElement | null>(null);

  const mediaDevices = useMediaDevices();
  const call = useWebRtcCall(me?.id, mediaDevices.prefs) as ReturnType<typeof useWebRtcCall> & {
    cameraStream?: MediaStream | null;
    screenStream?: MediaStream | null;
    remoteVoiceStates?: Record<string, { micMuted: boolean; audioMuted: boolean }>;
  };
  const sounds = useSoundEffects({
    enabled: !call.audioMuted,
    isRinging: Boolean(call.incomingCall && !call.session),
  });

  useEffect(() => {
    if (!call.incomingCall || call.session) return;
    playSound("ring");
    const id = window.setInterval(() => playSound("ring"), 2000);
    return () => window.clearInterval(id);
  }, [call.incomingCall, call.session]);

  const isInVoiceChannel = call.session?.scope === "voice";
  const isInVoiceChannelRef = useRef(isInVoiceChannel);
  isInVoiceChannelRef.current = isInVoiceChannel;

  const isDesktopAppRef = useRef(isDesktopApp);
  isDesktopAppRef.current = isDesktopApp;

  const idleTimerRef = useRef<number | null>(null);
  const webAwayOfflineTimerRef = useRef<number | null>(null);

  const totalUnreadCount = useMemo(() => {
    return Object.values(unreadByConversation).reduce(
      (sum, val) => sum + (typeof val === "number" && val > 0 ? val : 0),
      0
    );
  }, [unreadByConversation]);

  useEffect(() => {
    try {
      localStorage.setItem(UNREAD_COUNTS_STORAGE_KEY, JSON.stringify(unreadByConversation));
    } catch {
      // ignora erro de cota
    }
    if (window.calvosDesktop?.setUnreadCount) {
      void Promise.resolve(window.calvosDesktop?.setUnreadCount?.(totalUnreadCount)).catch(() => {});
    }
  }, [totalUnreadCount, unreadByConversation]);

  function incrementUnreadConversation(key: string) {
    if (!key) return;
    setUnreadByConversation((prev) => ({
      ...prev,
      [key]: (prev[key] || 0) + 1,
    }));
  }

  function clearUnreadConversation(key: string) {
    if (!key) return;
    setUnreadByConversation((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function markConversationRead(scope: "dm" | "channel", targetId: string) {
    if (!targetId) return;
    const convKey = `${scope}:${targetId}`;
    clearUnreadConversation(convKey);

    setReceiptsByMessageId((prev) => {
      const next = { ...prev };
      let changed = false;
      const list = scope === "dm" ? dmMessages : channelMessages;
      for (const m of list) {
        const msg = m as MessageWithMeta;
        const ownerId = msg.author_id ?? msg.sender_id;
        if (ownerId && ownerId === meRef.current?.id && msg.id && next[msg.id] !== "read") {
          next[msg.id] = "read";
          changed = true;
        }
      }
      return changed ? next : prev;
    });

    try {
      if (scope === "dm") {
        chatSocket.sendRaw({ type: "dm:read", dmChannelId: targetId });
      } else {
        chatSocket.sendRaw({ type: "channel:read", channelId: targetId });
      }
    } catch {
      // ignora caso o backend não use esses eventos
    }
  }

  useEffect(() => {
    if (!token) return;
    const isVisible =
      typeof document === "undefined" ? true : document.visibilityState === "visible";
    if (!isVisible) return;

    if (viewMode === "dm" && activeDmId) {
      markConversationRead("dm", activeDmId);
    } else if (viewMode === "server" && activeChannelId && !isActiveChannelVoice) {
      markConversationRead("channel", activeChannelId);
    }
  }, [activeChannelId, activeDmId, token, viewMode]);

  const uniqueRemotePeers = useMemo(() => {
    const byUser = new Map<string, RemotePeerStream>();
    for (const peer of call.remotePeers) {
      if (!peer?.userId || !peer?.stream) continue;
      if (!byUser.has(peer.userId)) {
        byUser.set(peer.userId, peer);
      }
    }
    return Array.from(byUser.values());
  }, [call.remotePeers]);

  const tileStreamCacheRef = useRef<TileStreamCacheMap>(new Map());

  function getCachedTrackStream(cacheKey: string, track: MediaStreamTrack): MediaStream {
    const existing = tileStreamCacheRef.current.get(cacheKey);
    if (existing && existing.trackId === track.id && existing.stream.active) {
      return existing.stream;
    }
    const created = new MediaStream([track]);
    tileStreamCacheRef.current.set(cacheKey, { trackId: track.id, stream: created });
    return created;
  }

  function removeUserFromVoiceState(userId: string, channelId?: string) {
    setVoiceParticipantsByChannel((prev) => {
      const next: Record<string, string[]> = {};
      for (const [chId, ids] of Object.entries(prev)) {
        if (!channelId || chId === channelId) {
          next[chId] = ids.filter((id) => id !== userId);
        } else {
          next[chId] = ids;
        }
      }
      return next;
    });
  }

  function handleLeaveActiveCall() {
    if (call.session?.scope === "voice" && me?.id) {
      removeUserFromVoiceState(me.id, call.session.targetId);
      setPersistedVoiceChannelId(null);
    }
    setIsScreenShareMenuOpen(false);
    setIsScreenPickerOpen(false);
    setPendingScreenQuality(null);
    setSpotlightTileKey(null);
    call.leaveCall();
  }

  useEffect(() => {
    if (call.session?.scope === "voice") {
      setPersistedVoiceChannelId(call.session.targetId);
    }
  }, [call.session]);

  useEffect(() => {
    if (!token) {
      setIsUserAway(false);
      if (idleTimerRef.current) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      if (webAwayOfflineTimerRef.current) {
        window.clearTimeout(webAwayOfflineTimerRef.current);
        webAwayOfflineTimerRef.current = null;
      }
      return;
    }

    function clearWebOfflineTimer() {
      if (webAwayOfflineTimerRef.current) {
        window.clearTimeout(webAwayOfflineTimerRef.current);
        webAwayOfflineTimerRef.current = null;
      }
    }

    function scheduleIdleTimer() {
      if (idleTimerRef.current) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }

      if (isDesktopAppRef.current && isInVoiceChannelRef.current) {
        setIsUserAway(false);
        return;
      }

      idleTimerRef.current = window.setTimeout(() => {
        if (isDesktopAppRef.current && isInVoiceChannelRef.current) {
          setIsUserAway(false);
          return;
        }
        setIsUserAway(true);
      }, IDLE_TIMEOUT_MS);
    }

    function handleUserActivity() {
      clearWebOfflineTimer();
      setIsUserAway(false);
      scheduleIdleTimer();
    }

    function handleVisibilityOrPageHide() {
      if (isDesktopAppRef.current) {
        return;
      }

      const hidden = document.visibilityState === "hidden";
      if (hidden) {
        setIsUserAway(true);
        clearWebOfflineTimer();
        webAwayOfflineTimerRef.current = window.setTimeout(() => {
          chatSocket.sendPresence("offline");
          setIsUserAway(false);
        }, WEB_AWAY_AWAY_OFFLINE_MS);
      } else {
        handleUserActivity();
        if (viewModeRef.current === "dm" && activeDmIdRef.current) {
          markConversationRead("dm", activeDmIdRef.current);
        } else if (viewModeRef.current === "server" && activeChannelIdRef.current) {
          markConversationRead("channel", activeChannelIdRef.current);
        }
      }
    }

    scheduleIdleTimer();

    const events: Array<keyof WindowEventMap> = [
      "mousemove",
      "keydown",
      "pointerdown",
      "scroll",
      "focus",
    ];
    for (const ev of events) {
      window.addEventListener(ev, handleUserActivity, { passive: true });
    }
    document.addEventListener("visibilitychange", handleVisibilityOrPageHide);
    window.addEventListener("pagehide", handleVisibilityOrPageHide);

    return () => {
      if (idleTimerRef.current) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      clearWebOfflineTimer();
      for (const ev of events) {
        window.removeEventListener(ev, handleUserActivity);
      }
      document.removeEventListener("visibilitychange", handleVisibilityOrPageHide);
      window.removeEventListener("pagehide", handleVisibilityOrPageHide);
    };
  }, [token]);

  useEffect(() => {
    if (isDesktopApp && isInVoiceChannel) {
      setIsUserAway(false);
    }
  }, [isDesktopApp, isInVoiceChannel]);

  useEffect(() => {
    const unsubscribe = window.calvosDesktop?.onBeforeQuit?.(() => {
      chatSocket.sendPresence("offline");
      setIsUserAway(false);
    });
    return () => {
      unsubscribe?.();
    };
  }, []);

  function handleToggleMicWithSound() {
    const nextMuted = !call.micMuted;
    call.toggleMicMute();
    sounds.playMicToggle(nextMuted);
  }

  function handleToggleAudioWithSound() {
    const nextMuted = !call.audioMuted;
    call.toggleAudioMute();
    sounds.playAudioToggle(nextMuted);
  }

  const isCompact = windowWidth < 960;
  const isNarrow = windowWidth < 680;
  const isVoiceChatReplacingMembers =
    viewMode === "server" && voiceChatOpen && Boolean(voiceChatChannelId);
  const showRightColumn = isVoiceChatReplacingMembers || !isNarrow || showRightPanelOnSmall;

  const activeTempBan = activeServerId ? tempBansByServer[activeServerId] || null : null;
  const isTemporarilyBanned = Boolean(
    activeTempBan && new Date(activeTempBan.expiresAt).getTime() > nowTick
  );

  const gridTemplateColumns = useMemo(() => {
    const railWidth = isNarrow ? "56px" : "68px";
    const sidebarCol = isNarrow
      ? "minmax(150px, 210px)"
      : isCompact
        ? "minmax(190px, 240px)"
        : "minmax(210px, 270px)";
    const mainCol = "minmax(0, 1fr)";
    const rightCol = isVoiceChatReplacingMembers
      ? isNarrow
        ? "minmax(220px, 300px)"
        : "minmax(280px, 340px)"
      : isCompact
        ? "minmax(160px, 200px)"
        : "minmax(180px, 240px)";

    return showRightColumn
      ? `${railWidth} ${sidebarCol} ${mainCol} ${rightCol}`
      : `${railWidth} ${sidebarCol} ${mainCol}`;
  }, [isCompact, isNarrow, isVoiceChatReplacingMembers, showRightColumn]);

  const audioActivityEntries = useMemo(() => {
    const list: Array<{ userId: string; stream: MediaStream | null; muted?: boolean }> = [];
    if (me?.id && call.session) {
      list.push({
        userId: me.id,
        stream: call.localStream,
        muted: call.micMuted || call.audioMuted,
      });
    }
    for (const peer of uniqueRemotePeers) {
      list.push({
        userId: peer.userId,
        stream: peer.stream,
        muted: false,
      });
    }
    return list;
  }, [call.audioMuted, call.localStream, call.micMuted, call.session, me?.id, uniqueRemotePeers]);

  const speakingUserIds = useVoiceActivity(audioActivityEntries);

  const prevVoiceStageUserIdsRef = useRef<string[]>([]);
  const voiceStageSyncReadyRef = useRef(false);

  useEffect(() => {
    if (!tempBanDialogServerId && Object.keys(tempBansByServer).length === 0) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      setTempBansByServer((prev: Record<string, TempBanInfo>) => {
        let changed = false;
        const next: Record<string, TempBanInfo> = {};
        for (const [srvId, info] of Object.entries(prev)) {
          if (new Date(info.expiresAt).getTime() > now) {
            next[srvId] = info;
          } else {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [tempBanDialogServerId, tempBansByServer]);

  useEffect(() => {
    if (!participantMenu && !channelContextMenu && !memberContextMenu) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setParticipantMenu(null);
        setChannelContextMenu(null);
        setMemberContextMenu(null);
      }
    }
    function onClickOutside() {
      setParticipantMenu(null);
      setChannelContextMenu(null);
      setMemberContextMenu(null);
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("click", onClickOutside);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("click", onClickOutside);
    };
  }, [channelContextMenu, memberContextMenu, participantMenu]);

  useEffect(() => {
    const el = cameraPreviewRef.current;
    if (!el) return;
    el.srcObject = cameraPreviewStream;
    if (cameraPreviewStream) {
      void el.play().catch(() => {});
    }
  }, [cameraPreviewStream]);

  useEffect(() => {
    return () => {
      cameraPreviewStream?.getTracks().forEach((t) => t.stop());
    };
  }, [cameraPreviewStream]);

  useEffect(() => {
    if (!isNarrow) {
      setShowRightPanelOnSmall(false);
    }
  }, [isNarrow]);

  useEffect(() => {
    try {
      localStorage.setItem(AVATARS_STORAGE_KEY, JSON.stringify(avatarsByUser));
    } catch {
      // ignora erro de cota
    }
  }, [avatarsByUser]);

  useEffect(() => {
    try {
      localStorage.setItem(HIDDEN_MESSAGES_STORAGE_KEY, JSON.stringify(hiddenByUser));
    } catch {
      // ignora erro de cota do localStorage
    }
  }, [hiddenByUser]);

  useEffect(() => {
    try {
      localStorage.setItem("calvos_chat_dms_v1", JSON.stringify(dms));
    } catch {
      // ignora erro de cota
    }
  }, [dms]);

  useEffect(() => {
    try {
      const current = loadMessageCache();
      if (activeDmId && dmMessages.length > 0) {
        const validDmMsgs = dmMessages.filter((m: any) => {
          const msgDmId = m?.dm_channel_id ?? m?.dmChannelId ?? m?.dm_id;
          return !msgDmId || msgDmId === activeDmId;
        });
        if (validDmMsgs.length > 0) {
          current.dms[activeDmId] = validDmMsgs.slice(-200);
        }
      }
      if (activeChannelId && channelMessages.length > 0) {
        const validChMsgs = channelMessages.filter((m: any) => {
          const msgChId = m?.channel_id ?? m?.channelId;
          return !msgChId || msgChId === activeChannelId;
        });
        if (validChMsgs.length > 0) {
          current.channels[activeChannelId] = validChMsgs.slice(-200);
        }
      }
      localStorage.setItem(MSG_CACHE_STORAGE_KEY, JSON.stringify(current));
    } catch {
      // ignora erro de cota
    }
  }, [activeChannelId, activeDmId, channelMessages, dmMessages]);

  useEffect(() => {
    try {
      const payload: PersistedNavState = {
        viewMode,
        activeDmId,
        activeServerId,
        activeChannelId,
        activeVoiceChannelId: persistedVoiceChannelId,
      };
      sessionStorage.setItem(SESSION_NAV_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignora erro de cota do sessionStorage
    }
  }, [viewMode, activeDmId, activeServerId, activeChannelId, persistedVoiceChannelId]);

  useEffect(() => {
    if (!isAddFriendModalOpen || !token) return;
    const cleaned = friendSearchInput.trim().replace(/^@/, "");
    if (cleaned.length < 2) {
      setSearchResults([]);
      setIsSearchingUsers(false);
      return;
    }

    let cancelled = false;
    setIsSearchingUsers(true);
    setModalFriendFeedback("");

    const timer = window.setTimeout(() => {
      api
        .searchUsers(cleaned, token)
        .then((res) => {
          if (cancelled) return;
          const list = Array.isArray(res?.users) ? res.users : [];
          setSearchResults(list.filter((u) => u && u.id !== me?.id));
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setModalFriendFeedback(getErrorMessage(err, "Erro ao buscar usuários."));
        })
        .finally(() => {
          if (!cancelled) setIsSearchingUsers(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [friendSearchInput, isAddFriendModalOpen, me?.id, token]);

  useEffect(() => {
    if (!voiceChatOpen || !voiceChatChannelId || !token) return;
    api
      .getChannelMessages(voiceChatChannelId, token)
      .then((res) => setVoiceChatMessages(Array.isArray(res?.messages) ? res.messages : []))
      .catch((err: unknown) => {
        const msg = getErrorMessage(err, "");
        if (!msg.includes("404") && !msg.toLowerCase().includes("not found")) {
          console.error(err);
        }
      });
  }, [token, voiceChatChannelId, voiceChatOpen]);

  const friendUserIds = useMemo(() => {
    const ids = new Set<string>();
    for (const f of friends) {
      if (f?.id) ids.add(f.id);
    }
    return ids;
  }, [friends]);

  const hiddenDmIds = useMemo(() => {
    if (!me?.id) return new Set<string>();
    return new Set(hiddenByUser[me.id]?.dm ?? []);
  }, [hiddenByUser, me?.id]);

  const hiddenChannelIds = useMemo(() => {
    if (!me?.id) return new Set<string>();
    return new Set(hiddenByUser[me.id]?.channel ?? []);
  }, [hiddenByUser, me?.id]);

  const visibleDmMessages = useMemo(
    () => (Array.isArray(dmMessages) ? dmMessages : []).filter((m) => m && !hiddenDmIds.has(m.id)),
    [dmMessages, hiddenDmIds]
  );

  const visibleChannelMessages = useMemo(
    () =>
      (Array.isArray(channelMessages) ? channelMessages : []).filter(
        (m) => m && !hiddenChannelIds.has(m.id)
      ),
    [channelMessages, hiddenChannelIds]
  );

  const activeDm = useMemo(
    () =>
      (Array.isArray(dms) ? dms : []).find(
        (d: DmChannelSummary) => d && d.dm_channel_id === activeDmId
      ) || null,
    [dms, activeDmId]
  );

  const activeServer = useMemo(
    () =>
      (Array.isArray(servers) ? servers : []).find((s: ServerItem) => s && s.id === activeServerId) ||
      null,
    [servers, activeServerId]
  );

  const myServerRole = useMemo(() => {
    if (!me?.id) return null;
    const found = serverMembers.find((m) => m.id === me.id);
    return found?.role || activeServer?.role || null;
  }, [activeServer?.role, me?.id, serverMembers]);

  const isServerOwner = myServerRole === "owner";
  const canManageChannels =
    !isTemporarilyBanned &&
    (myServerRole === "owner" || myServerRole === "admin" || myServerRole === "moderator");
  const canManageServer =
    !isTemporarilyBanned && (myServerRole === "owner" || myServerRole === "admin");
  const canMoveVoiceUsers = canManageChannels;
  const canKickVoiceUsers = canManageServer;

  const textChannels = useMemo(
    () =>
      (Array.isArray(activeServer?.channels) ? activeServer.channels : []).filter(
        (c) => c && c.type !== "voice"
      ),
    [activeServer]
  );

  const voiceChannels = useMemo(
    () =>
      (Array.isArray(activeServer?.channels) ? activeServer.channels : []).filter(
        (c) => c && c.type === "voice"
      ),
    [activeServer]
  );

  const activeChannel = useMemo(
    () =>
      (Array.isArray(activeServer?.channels) ? activeServer.channels : []).find(
        (c) => c && c.id === activeChannelId
      ) || null,
    [activeServer, activeChannelId]
  );

  const isActiveChannelVoice = activeChannel?.type === "voice";
  const isConnectedToActiveVoiceChannel =
    isInVoiceChannel && Boolean(activeChannel && call.session?.targetId === activeChannel.id);

  const activeVoiceChannelId = isInVoiceChannel
    ? call.session!.targetId
    : isActiveChannelVoice
      ? activeChannel?.id || null
      : null;

  const activeVoiceChannel = useMemo(
    () =>
      (Array.isArray(activeServer?.channels) ? activeServer.channels : []).find(
        (c) => c && c.id === activeVoiceChannelId
      ) || null,
    [activeServer, activeVoiceChannelId]
  );

  const otherParticipants = useMemo(() => {
    if (!activeDm || !me || !Array.isArray(activeDm.participants)) return [];
    return activeDm.participants.filter((p) => p && p.id !== me.id);
  }, [activeDm, me]);

  const memberNameById = useMemo(() => {
    const map = new Map<string, string>();
    if (me?.id) {
      map.set(me.id, me.display_name || me.displayName || me.username);
    }
    for (const m of serverMembers) {
      if (m?.id) map.set(m.id, m.display_name || m.username);
    }
    for (const d of dms) {
      for (const p of d?.participants || []) {
        if (p?.id && !map.has(p.id)) {
          map.set(p.id, p.displayName || p.display_name || p.username);
        }
      }
    }
    for (const f of friends) {
      if (f?.id && !map.has(f.id)) {
        map.set(f.id, f.display_name || f.username);
      }
    }
    return map;
  }, [dms, friends, me, serverMembers]);

  const memberUsernameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of serverMembers) {
      if (m?.id && m.username) map.set(m.id, m.username);
    }
    for (const f of friends) {
      if (f?.id && f.username) map.set(f.id, f.username);
    }
    for (const d of dms) {
      for (const p of d?.participants || []) {
        if (p?.id && p.username) map.set(p.id, p.username);
      }
    }
    return map;
  }, [dms, friends, me, serverMembers]);

  const memberAvatarById = useMemo(() => {
    const map = new Map<string, string>();
    if (me?.id && me.avatar_url) {
      map.set(me.id, me.avatar_url);
    }
    for (const m of serverMembers) {
      if (m?.id && m.avatar_url) map.set(m.id, m.avatar_url);
    }
    for (const f of friends) {
      if (f?.id && f.avatar_url) map.set(f.id, f.avatar_url);
    }
    for (const d of dms) {
      for (const p of d?.participants || []) {
        if (p?.id && p.avatar_url) map.set(p.id, p.avatar_url);
      }
    }
    return map;
  }, [dms, friends, me, serverMembers]);

  function getPeerLabel(peerId: string) {
    if (peerId === me?.id) return `${me.display_name || me.username} (você)`;
    return memberNameById.get(peerId) || `Usuário ${peerId.slice(0, 6)}`;
  }

  const voiceStageParticipants = useMemo(() => {
    if (!activeVoiceChannelId) return [];
    const fromRoom = voiceParticipantsByChannel[activeVoiceChannelId] || [];
    const baseIds = new Set<string>(fromRoom);
    if (me?.id && call.session?.targetId === activeVoiceChannelId) {
      baseIds.add(me.id);
    }
    for (const peer of uniqueRemotePeers) {
      if (peer?.userId) baseIds.add(peer.userId);
    }
    return Array.from(baseIds);
  }, [activeVoiceChannelId, call.session?.targetId, me?.id, uniqueRemotePeers, voiceParticipantsByChannel]);

  useEffect(() => {
    if (!activeVoiceChannelId) {
      prevVoiceStageUserIdsRef.current = [];
      voiceStageSyncReadyRef.current = false;
      return;
    }

    const otherIds = voiceStageParticipants.filter((id) => id && id !== me?.id);
    if (!voiceStageSyncReadyRef.current) {
      prevVoiceStageUserIdsRef.current = otherIds;
      voiceStageSyncReadyRef.current = true;
      return;
    }

    const prevIds = prevVoiceStageUserIdsRef.current;
    const joinedAny = otherIds.some((id) => !prevIds.includes(id));
    const leftAny = prevIds.some((id) => !otherIds.includes(id));

    if (!silentVoiceSyncRef.current) {
      if (joinedAny) {
        sounds.playVoiceJoin();
      } else if (leftAny) {
        sounds.playVoiceLeave();
      }
    }

    prevVoiceStageUserIdsRef.current = otherIds;
  }, [activeVoiceChannelId, me?.id, sounds, voiceStageParticipants]);

  const voiceStageTiles = useMemo<VoiceStageTile[]>(() => {
    const tiles: VoiceStageTile[] = [];

    for (const uid of voiceStageParticipants) {
      const isLocal = uid === me?.id;
      const baseLabel = getPeerLabel(uid);

      if (isLocal) {
        const camTracks =
          call.cameraStream?.getVideoTracks().filter((t) => t.readyState === "live" && t.enabled) ||
          [];
        const scrTracks =
          call.screenStream?.getVideoTracks().filter((t) => t.readyState === "live" && t.enabled) ||
          [];

        const hasCam = call.cameraEnabled && camTracks.length > 0;
        const hasScr = call.screenSharing && scrTracks.length > 0;

        if (hasCam && hasScr) {
          tiles.push({
            key: `${uid}:camera`,
            userId: uid,
            label: `${baseLabel} · Câmera`,
            isLocal: true,
            stream: call.cameraStream || getCachedTrackStream(`${uid}:cam`, camTracks[0]),
            isVideo: true,
            badgeText: "CÂMERA",
          });
          tiles.push({
            key: `${uid}:screen`,
            userId: uid,
            label: `${baseLabel} · Tela`,
            isLocal: true,
            stream: call.screenStream || getCachedTrackStream(`${uid}:scr`, scrTracks[0]),
            isVideo: true,
            badgeText: "TELA",
          });
        } else if (hasScr) {
          tiles.push({
            key: `${uid}:main`,
            userId: uid,
            label: baseLabel,
            isLocal: true,
            stream: call.screenStream || getCachedTrackStream(`${uid}:scr`, scrTracks[0]),
            isVideo: true,
            badgeText: "TELA",
          });
        } else if (hasCam) {
          tiles.push({
            key: `${uid}:main`,
            userId: uid,
            label: baseLabel,
            isLocal: true,
            stream: call.cameraStream || getCachedTrackStream(`${uid}:cam`, camTracks[0]),
            isVideo: true,
            badgeText: "CÂMERA",
          });
        } else {
          tiles.push({
            key: `${uid}:main`,
            userId: uid,
            label: baseLabel,
            isLocal: true,
            stream: call.localStream,
            isVideo: false,
          });
        }
      } else {
        const peerEntries = uniqueRemotePeers.filter((p) => p.userId === uid);
        const allVideoTracks: MediaStreamTrack[] = [];
        for (const pe of peerEntries) {
          for (const vt of pe.stream.getVideoTracks()) {
            if (
              vt.readyState === "live" &&
              !vt.muted &&
              !allVideoTracks.some((x) => x.id === vt.id)
            ) {
              allVideoTracks.push(vt);
            }
          }
        }

        if (allVideoTracks.length >= 2) {
          allVideoTracks.forEach((track, idx) => {
            const isScreenLike =
              /screen|window|display|monitor/i.test(track.label || "") || idx === 1;
            tiles.push({
              key: `${uid}:vid:${track.id}`,
              userId: uid,
              label: `${baseLabel} · ${isScreenLike ? "Tela" : "Câmera"}`,
              isLocal: false,
              stream: getCachedTrackStream(`${uid}:vid:${track.id}`, track),
              isVideo: true,
              badgeText: isScreenLike ? "TELA" : "CÂMERA",
            });
          });
        } else if (allVideoTracks.length === 1) {
          const vt = allVideoTracks[0];
          const isScreenLike = /screen|window|display|monitor/i.test(vt.label || "");
          tiles.push({
            key: `${uid}:main`,
            userId: uid,
            label: baseLabel,
            isLocal: false,
            stream: getCachedTrackStream(`${uid}:main-vid:${vt.id}`, vt),
            isVideo: true,
            badgeText: isScreenLike ? "TELA" : "VÍDEO",
          });
        } else {
          tiles.push({
            key: `${uid}:main`,
            userId: uid,
            label: baseLabel,
            isLocal: false,
            stream: peerEntries[0]?.stream || null,
            isVideo: false,
          });
        }
      }
    }

    return tiles;
  }, [
    call.cameraEnabled,
    call.cameraStream,
    call.localStream,
    call.screenSharing,
    call.screenStream,
    me?.display_name,
    me?.id,
    me?.username,
    memberNameById,
    uniqueRemotePeers,
    voiceStageParticipants,
  ]);

  const effectiveSpotlightTile = useMemo(() => {
    if (!spotlightTileKey) return null;
    return voiceStageTiles.find((t) => t.key === spotlightTileKey) || null;
  }, [spotlightTileKey, voiceStageTiles]);

  const secondaryTiles = useMemo(() => {
    if (!effectiveSpotlightTile) return [];
    return voiceStageTiles.filter((t) => t.key !== effectiveSpotlightTile.key);
  }, [effectiveSpotlightTile, voiceStageTiles]);

  const mentionCandidates = useMemo(() => {
    const items: Array<{ id: string; handle: string; label: string; isAll?: boolean }> = [];
    if (viewMode === "server") {
      items.push({
        id: "__all__",
        handle: "todos",
        label: "Notificar todos os membros do servidor",
        isAll: true,
      });
      for (const m of serverMembers) {
        if (!m?.username || m.id === me?.id) continue;
        items.push({
          id: m.id,
          handle: m.username,
          label: m.display_name || m.username,
        });
      }
    } else if (viewMode === "dm") {
      for (const p of otherParticipants) {
        if (!p?.username) continue;
        items.push({
          id: p.id,
          handle: p.username,
          label: p.displayName || p.display_name || p.username,
        });
      }
    }

    if (mentionQuery === null) return items;
    const q = mentionQuery.toLowerCase();
    return items.filter(
      (it) =>
        it.handle.toLowerCase().includes(q) || it.label.toLowerCase().includes(q)
    );
  }, [me?.id, mentionQuery, otherParticipants, serverMembers, viewMode]);

  useEffect(() => {
    setMentionActiveIndex(0);
  }, [mentionQuery, viewMode]);

  function updateDraftAndMentions(nextValue: string, caretPos: number | null) {
    setDraft(nextValue);
    const cursor = caretPos ?? nextValue.length;
    const beforeCaret = nextValue.slice(0, cursor);
    const match = /(?:^|\s)@([a-zA-Z0-9_.-]*)$/.exec(beforeCaret);
    if (match) {
      const fullAtStart = beforeCaret.lastIndexOf("@");
      setMentionStartIndex(fullAtStart);
      setMentionQuery(match[1] ?? "");
    } else {
      setMentionStartIndex(null);
      setMentionQuery(null);
    }
  }

  function handleSelectMention(handle: string) {
    if (mentionStartIndex === null) {
      setDraft((prev) => `${prev}@${handle} `);
      setMentionQuery(null);
      return;
    }
    const before = draft.slice(0, mentionStartIndex);
    const after = draft.slice(
      mentionStartIndex + 1 + (mentionQuery ? mentionQuery.length : 0)
    );
    const inserted = `${before}@${handle} ${after.replace(/^\s+/, "")}`;
    setDraft(inserted);
    setMentionStartIndex(null);
    setMentionQuery(null);
    window.requestAnimationFrame(() => {
      mainInputRef.current?.focus();
    });
  }

  function checkMentionNotification(content: string, authorId?: string | null) {
    if (!me?.id || !authorId || authorId === me.id) return;
    const myHandle = (me.username || "").toLowerCase();
    const hasTodos = /(?:^|\s)@todos(?=$|\s|[.,!?;:])/i.test(content);
    const hasDirectMention =
      Boolean(myHandle) &&
      new RegExp(
        `(?:^|\s)@${myHandle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|\s|[.,!?;:])`,
        "i"
      ).test(content);

    if (hasTodos || hasDirectMention) {
      sounds.playMessageReceived();
    }
  }

  function scrollToReferencedMessage(messageId: string) {
    const targetEl = messageDomRefs.current[messageId];
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function startReplyingToMessage(msg: MessageWithMeta) {
    const authorLabel =
      "author_display_name" in msg && msg.author_display_name
        ? msg.author_display_name
        : "author_username" in msg && msg.author_username
          ? `@${msg.author_username}`
          : msg.author_id === me?.id
            ? me?.display_name || me?.username || "Você"
            : memberNameById.get(msg.author_id ?? msg.sender_id ?? "") || "Usuário";

    const replyHandle =
      "author_username" in msg && msg.author_username
        ? `@${String(msg.author_username).replace(/^@/, "")}`
        : null;
    setReplyingTo({
      id: msg.id,
      author: authorLabel,
      preview: msg.content.slice(0, 120),
    });
    if (replyHandle) {
      setDraft((prev) => {
        const trimmedPrev = prev.trimStart();
        if (trimmedPrev.toLowerCase().startsWith(replyHandle.toLowerCase())) return prev;
        return trimmedPrev ? `${replyHandle} ${trimmedPrev}` : `${replyHandle} `;
      });
    }
    window.requestAnimationFrame(() => {
      mainInputRef.current?.focus();
    });
  }

  function openChannelMenu(e: React.MouseEvent<HTMLElement>, channel: ChannelItem) {
    if (!canManageChannels) return;
    e.preventDefault();
    e.stopPropagation();
    setParticipantMenu(null);
    setMemberContextMenu(null);

    const menuWidth = 190;
    const menuHeight = 100;
    const clampedX = Math.min(e.clientX, windowWidth - menuWidth - 12);
    const clampedY = Math.min(
      e.clientY,
      (typeof window !== "undefined" ? window.innerHeight : 760) - menuHeight - 12
    );

    setChannelContextMenu({
      channel,
      x: Math.max(12, clampedX),
      y: Math.max(12, clampedY),
    });
  }

  async function handleConfirmRenameChannel(e: FormEvent) {
    e.preventDefault();
    if (!token || !activeServerId || !editingChannelTarget) return;
    const trimmed = editingChannelName.trim();
    if (trimmed.length < 2) return;

    try {
      const { channel } = await api.updateChannelName(
        activeServerId,
        editingChannelTarget.id,
        trimmed,
        token
      );
      setServers((prev) =>
        prev.map((srv) =>
          srv.id === activeServerId
            ? {
                ...srv,
                channels: (srv.channels || []).map((c) => (c.id === channel.id ? channel : c)),
              }
            : srv
        )
      );
      setEditingChannelTarget(null);
      setEditingChannelName("");
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao renomear canal."));
    }
  }

  async function handleDeleteChannelFromMenu(channel: ChannelItem) {
    if (!token || !activeServerId) return;
    try {
      await api.deleteChannel(activeServerId, channel.id, token);
      setServers((prev) =>
        prev.map((srv) =>
          srv.id === activeServerId
            ? {
                ...srv,
                channels: (srv.channels || []).filter((c) => c.id !== channel.id),
              }
            : srv
        )
      );
      if (activeChannelId === channel.id) {
        setActiveChannelId(null);
      }
      if (call.session?.scope === "voice" && call.session.targetId === channel.id) {
        handleLeaveActiveCall();
      }
      setChannelContextMenu(null);
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao excluir canal."));
    }
  }

  function openMemberMenu(e: React.MouseEvent<HTMLElement>, member: ServerMemberItem) {
    if (isTemporarilyBanned || member.id === me?.id || member.role === "owner") return;
    const canModerate = canManageServer && !(myServerRole === "admin" && member.role === "admin");
    if (!isServerOwner && !canModerate) return;

    e.preventDefault();
    e.stopPropagation();
    setParticipantMenu(null);
    setChannelContextMenu(null);

    const menuWidth = 220;
    const menuHeight = 230;
    const clampedX = Math.min(e.clientX, windowWidth - menuWidth - 12);
    const clampedY = Math.min(
      e.clientY,
      (typeof window !== "undefined" ? window.innerHeight : 760) - menuHeight - 12
    );

    setMemberContextMenu({
      member,
      x: Math.max(12, clampedX),
      y: Math.max(12, clampedY),
    });
  }

  async function handleDelegateMemberRole(
    targetMember: ServerMemberItem,
    nextRole: "admin" | "moderator" | "member"
  ) {
    if (!token || !activeServerId || !isServerOwner) return;
    try {
      await api.updateServerMemberRole(activeServerId, targetMember.id, nextRole, token);
      setServerMembers((prev) =>
        prev.map((m) => (m.id === targetMember.id ? { ...m, role: nextRole } : m))
      );
      setMemberContextMenu(null);
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao alterar cargo do membro."));
    }
  }

  async function loadServerBansList(serverId: string) {
    if (!token) return;
    setLoadingBans(true);
    try {
      const res = await api.getServerBans(serverId, token);
      setServerBans(Array.isArray(res?.bans) ? res.bans : []);
    } catch (err: unknown) {
      setServerSettingsFeedback(getErrorMessage(err, "Erro ao carregar banidos."));
    } finally {
      setLoadingBans(false);
    }
  }

  function openServerSettingsModal(tab: "general" | "bans" = "general") {
    if (!activeServer) return;
    setServerNameDraft(activeServer.name || "");
    setServerIconDraft(activeServer.icon_url || "");
    setServerSettingsFeedback("");
    setServerSettingsTab(tab);
    setIsServerSettingsOpen(true);
    if (canManageServer) {
      void loadServerBansList(activeServer.id);
    }
  }

  async function handleSaveServerGeneral(e: FormEvent) {
    e.preventDefault();
    if (!token || !activeServer || !canManageServer || savingServerSettings) return;
    const trimmed = serverNameDraft.trim();
    if (trimmed.length < 2) return;

    setSavingServerSettings(true);
    setServerSettingsFeedback("");
    try {
      const { server } = await api.updateServerSettings(
        activeServer.id,
        {
          name: trimmed,
          iconUrl: serverIconDraft.trim() || null,
        },
        token
      );
      setServers((prev) =>
        prev.map((srv) => (srv.id === server.id ? { ...srv, ...server } : srv))
      );
      setServerSettingsFeedback("Configurações do servidor salvas!");
    } catch (err: unknown) {
      setServerSettingsFeedback(getErrorMessage(err, "Erro ao salvar servidor."));
    } finally {
      setSavingServerSettings(false);
    }
  }

  async function handleDeleteCurrentServer() {
    if (!token || !activeServer || !isServerOwner) return;
    const confirmed = window.confirm(
      `Tem certeza de que deseja excluir permanentemente o servidor "${activeServer.name}"? Todos os canais e mensagens serão apagados.`
    );
    if (!confirmed) return;

    const targetServerId = activeServer.id;
    try {
      await api.deleteServer(targetServerId, token);
      setServers((prev) => prev.filter((s) => s.id !== targetServerId));
      setIsServerSettingsOpen(false);
      setActiveServerId(null);
      setActiveChannelId(null);
      setViewMode("dm");
      call.leaveCall();
    } catch (err: unknown) {
      setServerSettingsFeedback(getErrorMessage(err, "Erro ao excluir servidor."));
    }
  }

  async function handleLeaveCurrentServer() {
    if (!token || !activeServer || isServerOwner) return;
    const confirmed = window.confirm(`Deseja mesmo sair do servidor "${activeServer.name}"?`);
    if (!confirmed) return;

    const targetServerId = activeServer.id;
    try {
      await api.leaveServer(targetServerId, token);
      setServers((prev) => prev.filter((s) => s.id !== targetServerId));
      setIsServerSettingsOpen(false);
      setActiveServerId(null);
      setActiveChannelId(null);
      setViewMode("dm");
      call.leaveCall();
    } catch (err: unknown) {
      setServerSettingsFeedback(getErrorMessage(err, "Erro ao sair do servidor."));
    }
  }

  async function handleConfirmBan(e: FormEvent) {
    e.preventDefault();
    if (!token || !activeServerId || !banModal || banBusy) return;
    setBanBusy(true);
    try {
      await api.banServerMember(
        activeServerId,
        {
          targetUserId: banModal.member.id,
          durationMinutes: banModal.mode === "temp" ? banModal.durationMinutes : null,
          reason: banModal.reason.trim() || null,
        },
        token
      );
      if (banModal.mode === "perm") {
        setServerMembers((prev) => prev.filter((m) => m.id !== banModal.member.id));
        removeUserFromVoiceState(banModal.member.id);
      }
      setBanModal(null);
      if (isServerSettingsOpen && canManageServer) {
        void loadServerBansList(activeServerId);
      }
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao banir membro."));
    } finally {
      setBanBusy(false);
    }
  }

  async function handleUnbanUser(targetUserId: string) {
    if (!token || !activeServerId) return;
    try {
      await api.unbanServerMember(activeServerId, targetUserId, token);
      setServerBans((prev) => prev.filter((b) => b.user_id !== targetUserId));
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao revogar banimento."));
    }
  }

  function openParticipantContextMenu(
    e: React.MouseEvent<HTMLElement>,
    targetUserId: string,
    channelId: string
  ) {
    e.preventDefault();
    e.stopPropagation();
    if (!targetUserId || targetUserId === me?.id) return;
    setChannelContextMenu(null);
    setMemberContextMenu(null);

    const menuWidth = 248;
    const menuHeight = 290;
    const clampedX = Math.min(e.clientX, windowWidth - menuWidth - 12);
    const clampedY = Math.min(
      e.clientY,
      (typeof window !== "undefined" ? window.innerHeight : 760) - menuHeight - 12
    );

    setParticipantActionFeedback("");
    setParticipantMenu({
      userId: targetUserId,
      channelId,
      x: Math.max(12, clampedX),
      y: Math.max(12, clampedY),
    });
  }

  function handleChangePeerVolume(targetUserId: string, nextVolume: number) {
    const clamped = Math.max(0, Math.min(200, Math.round(nextVolume)));
    setPeerVolumes((prev) => ({ ...prev, [targetUserId]: clamped }));
  }

  async function handleSendFriendRequestFromMenu(targetUserId: string) {
    if (!token) return;
    const uname = memberUsernameById.get(targetUserId);
    if (!uname) {
      setParticipantActionFeedback("Nome de usuário não encontrado.");
      return;
    }
    try {
      await api.sendFriendRequest(uname, token);
      setSentUserIds((prev) => {
        const next = new Set(prev);
        next.add(targetUserId);
        return next;
      });
      setParticipantActionFeedback(`Pedido enviado para @${uname}.`);
      setTimeout(() => setParticipantMenu(null), 650);
    } catch (err: unknown) {
      setParticipantActionFeedback(getErrorMessage(err, "Erro ao enviar pedido."));
    }
  }

  function handleMoveParticipantFromMenu(
    targetUserId: string,
    fromChannelId: string,
    toChannelId: string
  ) {
    try {
      chatSocket.sendRaw({
        type: "voice:move",
        targetUserId,
        fromChannelId,
        toChannelId,
      });
      removeUserFromVoiceState(targetUserId, fromChannelId);
      setVoiceParticipantsByChannel((prev) => {
        const curr = prev[toChannelId] || [];
        if (curr.includes(targetUserId)) return prev;
        return { ...prev, [toChannelId]: [...curr, targetUserId] };
      });
      setParticipantMenu(null);
    } catch (err: unknown) {
      setParticipantActionFeedback(getErrorMessage(err, "Erro ao mover usuário."));
    }
  }

  function handleKickParticipantFromMenu(targetUserId: string, channelId: string) {
    try {
      chatSocket.sendRaw({
        type: "voice:kick",
        targetUserId,
        channelId,
      });
      removeUserFromVoiceState(targetUserId, channelId);
      setParticipantMenu(null);
    } catch (err: unknown) {
      setParticipantActionFeedback(getErrorMessage(err, "Erro ao remover do canal de voz."));
    }
  }

  function getSelectedScreenQuality() {
    const dims =
      screenShareRes === "1080p"
        ? { width: 1920, height: 1080 }
        : screenShareRes === "480p"
          ? { width: 854, height: 480 }
          : { width: 1280, height: 720 };

    return {
      ...dims,
      frameRate: screenShareFps,
    };
  }

  async function handleApplyScreenShareQuality() {
    const quality = getSelectedScreenQuality();
    setIsScreenShareMenuOpen(false);

    if (
      isDesktopApp &&
      !call.screenSharing &&
      window.calvosDesktop?.getScreenSources &&
      window.calvosDesktop?.setScreenSource
    ) {
      setPendingScreenQuality(quality);
      setLoadingScreenSources(true);
      setIsScreenPickerOpen(true);
      try {
        const sources = await window.calvosDesktop?.getScreenSources?.();
        setScreenSources(Array.isArray(sources) ? sources : []);
      } catch (err) {
        console.error("[Desktop ScreenPicker] Erro ao listar fontes:", err);
        setScreenSources([]);
      } finally {
        setLoadingScreenSources(false);
      }
      return;
    }

    void call.toggleScreenShare(quality);
  }

  async function handleConfirmDesktopScreenSource(sourceId: string) {
    const quality = pendingScreenQuality ?? getSelectedScreenQuality();
    setIsScreenPickerOpen(false);
    setPendingScreenQuality(null);
    if (window.calvosDesktop?.setScreenSource) {
      await window.calvosDesktop?.setScreenSource?.(sourceId);
    }
    void call.toggleScreenShare(quality);
  }

  function handleCancelDesktopScreenPicker() {
    setIsScreenPickerOpen(false);
    setPendingScreenQuality(null);
    if (window.calvosDesktop?.setScreenSource) {
      void window.calvosDesktop?.setScreenSource?.(null);
    }
  }

  function handleStopScreenShareFromMenu() {
    setIsScreenShareMenuOpen(false);
    setIsScreenPickerOpen(false);
    setPendingScreenQuality(null);
    call.stopScreenShare();
  }

  function getAvatarForUser(userId?: string | null, fallbackUrl?: string | null): string | null {
    if (userId && userId === me?.id) {
      return me.avatar_url || avatarsByUser[userId] || fallbackUrl || null;
    }
    if (fallbackUrl) return fallbackUrl;
    if (userId && memberAvatarById.has(userId)) return memberAvatarById.get(userId) || null;
    if (userId && avatarsByUser[userId]) return avatarsByUser[userId];
    return null;
  }

  function applyAvatarToAllLists(targetUserId: string, nextAvatarUrl: string | null) {
    setAvatarsByUser((prev) => {
      const next = { ...prev };
      if (nextAvatarUrl) {
        next[targetUserId] = nextAvatarUrl;
      } else {
        delete next[targetUserId];
      }
      return next;
    });

    setMe((prev) =>
      prev && prev.id === targetUserId ? { ...prev, avatar_url: nextAvatarUrl } : prev
    );

    setFriends((prev) =>
      prev.map((f) => (f && f.id === targetUserId ? { ...f, avatar_url: nextAvatarUrl } : f))
    );

    setServerMembers((prev) =>
      prev.map((m) => (m && m.id === targetUserId ? { ...m, avatar_url: nextAvatarUrl } : m))
    );

    setDms((prev) =>
      prev.map((d) => ({
        ...d,
        participants: Array.isArray(d.participants)
          ? d.participants.map((p) =>
              p && p.id === targetUserId ? { ...p, avatar_url: nextAvatarUrl } : p
            )
          : d.participants,
      }))
    );
  }

  useEffect(() => {
    try {
      localStorage.setItem("calvos_chat_mic_gain_v1", String(micGainPercent));
    } catch {
      // ignora erro de cota
    }
    if (micGainNodeRef.current && micTestCtxRef.current) {
      try {
        micGainNodeRef.current.gain.setTargetAtTime(
          micGainPercent / 100,
          micTestCtxRef.current.currentTime,
          0.015
        );
      } catch {
        micGainNodeRef.current.gain.value = micGainPercent / 100;
      }
    }
  }, [micGainPercent]);

  function stopMicTest() {
    if (micTestRawStreamRef.current) {
      micTestRawStreamRef.current.getTracks().forEach((t) => t.stop());
      micTestRawStreamRef.current = null;
    }
    if (micTestAudioRef.current) {
      micTestAudioRef.current.srcObject = null;
    }
    if (micTestCtxRef.current && micTestCtxRef.current.state !== "closed") {
      void micTestCtxRef.current.close().catch(() => {});
    }
    micTestCtxRef.current = null;
    micGainNodeRef.current = null;
    setIsMicTesting(false);
    setMicTestError(null);
  }

  async function handleToggleMicTest() {
    if (isMicTesting) {
      stopMicTest();
      return;
    }

    setMicTestError(null);
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        setMicTestError("Web Audio API não suportada neste dispositivo.");
        return;
      }

      const audioConstraint: MediaTrackConstraints | boolean = mediaDevices.prefs.audioInputId
        ? { deviceId: { exact: mediaDevices.prefs.audioInputId } }
        : true;

      const rawStream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraint,
        video: false,
      });

      const ctx = new AudioCtx();
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }

      const source = ctx.createMediaStreamSource(rawStream);
      const gainNode = ctx.createGain();
      gainNode.gain.value = micGainPercent / 100;
      const dest = ctx.createMediaStreamDestination();

      source.connect(gainNode);
      gainNode.connect(dest);

      micTestRawStreamRef.current = rawStream;
      micTestCtxRef.current = ctx;
      micGainNodeRef.current = gainNode;

      const audioEl = micTestAudioRef.current;
      if (audioEl) {
        audioEl.srcObject = dest.stream;
        audioEl.muted = false;
        if (mediaDevices.prefs.audioOutputId) {
          await applyAudioOutputDevice(audioEl, mediaDevices.prefs.audioOutputId);
        }
        await audioEl.play().catch(() => {});
      }

      setIsMicTesting(true);
      await mediaDevices.refreshDevices();
    } catch (err) {
      stopMicTest();
      setMicTestError(
        err instanceof Error ? err.message : "Não foi possível iniciar o teste de microfone."
      );
    }
  }

  useEffect(() => {
    return () => {
      stopMicTest();
    };
  }, []);

  function stopCameraPreview() {
    setCameraPreviewStream((prev) => {
      prev?.getTracks().forEach((t) => t.stop());
      return null;
    });
    setCameraPreviewError(null);
  }

  async function handleToggleCameraPreview() {
    if (cameraPreviewStream) {
      stopCameraPreview();
      return;
    }
    setCameraPreviewError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: mediaDevices.prefs.videoInputId
          ? { deviceId: { exact: mediaDevices.prefs.videoInputId } }
          : true,
        audio: false,
      });
      setCameraPreviewStream(stream);
      await mediaDevices.refreshDevices();
    } catch (err) {
      setCameraPreviewError(
        err instanceof Error ? err.message : "Não foi possível abrir a câmera."
      );
    }
  }

  function openSettingsModal(tab: "media" | "profile" = "media") {
    setSettingsTab(tab);
    setCameraPreviewError(null);
    setIsSettingsOpen(true);
    void mediaDevices.refreshDevices();
  }

  function closeSettingsModal() {
    stopCameraPreview();
    stopMicTest();
    setIsSettingsOpen(false);
  }

  function openAvatarModal() {
    const currentAvatar = me?.id ? getAvatarForUser(me.id, me.avatar_url) || "" : "";
    setAvatarDraftUrl(currentAvatar);
    setAvatarFeedback("");
    setIsAvatarModalOpen(true);
  }

  function closeAvatarModal() {
    if (savingAvatar) return;
    setIsAvatarModalOpen(false);
    setAvatarFeedback("");
  }

  async function handleSaveAvatar(e: FormEvent) {
    e.preventDefault();
    if (!me?.id || !token || savingAvatar) return;
    const cleaned = avatarDraftUrl.trim() || null;

    setSavingAvatar(true);
    setAvatarFeedback("");
    try {
      const res = await api.updateAvatar(cleaned, token);
      const savedUrl = res?.user?.avatar_url ?? cleaned;
      applyAvatarToAllLists(me.id, savedUrl);
      setIsAvatarModalOpen(false);
      setAvatarFeedback("");
    } catch (err: unknown) {
      setAvatarFeedback(getErrorMessage(err, "Erro ao salvar avatar no servidor."));
    } finally {
      setSavingAvatar(false);
    }
  }

  function openAddFriendModal() {
    setFriendSearchInput("");
    setSearchResults([]);
    setModalFriendFeedback("");
    setIsAddFriendModalOpen(true);
  }

  function closeAddFriendModal() {
    if (sendingRequestToId) return;
    setIsAddFriendModalOpen(false);
    setFriendSearchInput("");
    setSearchResults([]);
    setModalFriendFeedback("");
  }

  function openVoiceChatDrawer(chId: string) {
    if (isTemporarilyBanned && activeServerId) {
      setTempBanDialogServerId(activeServerId);
      return;
    }
    if (voiceChatOpen && voiceChatChannelId === chId) {
      setVoiceChatOpen(false);
      return;
    }
    setVoiceChatChannelId(chId);
    setVoiceChatOpen(true);
    markConversationRead("channel", chId);
  }

  function hideMessageForMe(scope: DeleteScope, messageId: string) {
    if (!me?.id) return;
    setHiddenByUser((prev) => {
      const userEntry = prev[me.id] ?? {};
      const currentList = userEntry[scope] ?? [];
      if (currentList.includes(messageId)) return prev;
      return {
        ...prev,
        [me.id]: {
          ...userEntry,
          [scope]: [...currentList, messageId],
        },
      };
    });
    setEditingMessageId((curr) => {
      if (curr === messageId) {
        setEditingText("");
        return null;
      }
      return curr;
    });
  }

  function applyEditedDmMessage(messageId: string, content: string, editedAt?: string | null) {
    const stamp = editedAt ?? new Date().toISOString();
    setDmMessages((prev) =>
      prev.map((m) =>
        m.id === messageId ? ({ ...m, content, edited_at: stamp } as ChatMessage) : m
      )
    );
  }

  function applyDeletedDmMessage(messageId: string) {
    setDmMessages((prev) => prev.filter((m) => m.id !== messageId));
    setEditingMessageId((curr) => {
      if (curr === messageId) {
        setEditingText("");
        return null;
      }
      return curr;
    });
  }

  function applyEditedChannelMessage(messageId: string, content: string, editedAt?: string | null) {
    const stamp = editedAt ?? new Date().toISOString();
    setChannelMessages((prev) =>
      prev.map((m) =>
        m.id === messageId ? ({ ...m, content, edited_at: stamp } as ChannelMessage) : m
      )
    );
    setVoiceChatMessages((prev) =>
      prev.map((m) =>
        m.id === messageId ? ({ ...m, content, edited_at: stamp } as ChannelMessage) : m
      )
    );
  }

  function applyDeletedChannelMessage(messageId: string) {
    setChannelMessages((prev) => prev.filter((m) => m.id !== messageId));
    setVoiceChatMessages((prev) => prev.filter((m) => m.id !== messageId));
    setEditingMessageId((curr) => {
      if (curr === messageId) {
        setEditingText("");
        return null;
      }
      return curr;
    });
  }

  function startEditMessage(msg: MessageWithMeta) {
    setEditingMessageId(msg.id);
    setEditingText(msg.content);
  }

  function cancelEditMessage() {
    setEditingMessageId(null);
    setEditingText("");
  }

  function openDeleteDialog(scope: DeleteScope, msg: MessageWithMeta, isMine: boolean) {
    if (messageActionLoadingId) return;
    setPendingDelete({
      scope,
      messageId: msg.id,
      contentPreview: msg.content,
      isMine,
    });
  }

  function closeDeleteDialog() {
    if (messageActionLoadingId) return;
    setPendingDelete(null);
  }

  function closeCreateServerModal() {
    setIsCreatingServer(false);
    setNewServerName("");
  }

  async function handleSaveEditDm(messageId: string) {
    if (!token || !activeDmId || !editingText.trim() || messageActionLoadingId) return;
    const trimmed = editingText.trim();
    setMessageActionLoadingId(messageId);
    try {
      const updated = await api.editDmMessage(activeDmId, messageId, trimmed, token);
      const msgWithMeta = updated as MessageWithMeta;
      applyEditedDmMessage(
        messageId,
        msgWithMeta?.content ?? trimmed,
        getEditedTimestamp(msgWithMeta)
      );
      cancelEditMessage();
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao editar mensagem da DM."));
    } finally {
      setMessageActionLoadingId(null);
    }
  }

  async function handleDeleteDmForAll(messageId: string) {
    if (!token || !activeDmId || messageActionLoadingId) return;
    setMessageActionLoadingId(messageId);
    try {
      await api.deleteDmMessage(activeDmId, messageId, token);
      applyDeletedDmMessage(messageId);
      setPendingDelete(null);
    } catch (err: unknown) {
      const errMsg = getErrorMessage(err, "Erro ao excluir mensagem da DM para todos.");
      if (errMsg.includes("404") || errMsg.toLowerCase().includes("not found")) {
        applyDeletedDmMessage(messageId);
        setPendingDelete(null);
        return;
      }
      alert(errMsg);
    } finally {
      setMessageActionLoadingId(null);
    }
  }

  async function handleSaveEditChannel(messageId: string) {
    const targetChId = voiceChatOpen && voiceChatChannelId ? voiceChatChannelId : activeChannelId;
    if (!token || !targetChId || !editingText.trim() || messageActionLoadingId) return;
    const trimmed = editingText.trim();
    setMessageActionLoadingId(messageId);
    try {
      const updated = await api.editChannelMessage(targetChId, messageId, trimmed, token);
      const msgWithMeta = updated as MessageWithMeta;
      applyEditedChannelMessage(
        messageId,
        msgWithMeta?.content ?? trimmed,
        getEditedTimestamp(msgWithMeta)
      );
      cancelEditMessage();
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao editar mensagem do canal."));
    } finally {
      setMessageActionLoadingId(null);
    }
  }

  async function handleDeleteChannelForAll(messageId: string) {
    const targetChId = voiceChatOpen && voiceChatChannelId ? voiceChatChannelId : activeChannelId;
    if (!token || !targetChId || messageActionLoadingId) return;
    setMessageActionLoadingId(messageId);
    try {
      await api.deleteChannelMessage(targetChId, messageId, token);
      applyDeletedChannelMessage(messageId);
      setPendingDelete(null);
    } catch (err: unknown) {
      const errMsg = getErrorMessage(err, "Erro ao excluir mensagem do canal para todos.");
      if (errMsg.includes("404") || errMsg.toLowerCase().includes("not found")) {
        applyDeletedChannelMessage(messageId);
        setPendingDelete(null);
        return;
      }
      alert(errMsg);
    } finally {
      setMessageActionLoadingId(null);
    }
  }

  function handleConfirmDeleteForMe() {
    if (!pendingDelete) return;
    hideMessageForMe(pendingDelete.scope, pendingDelete.messageId);
    setPendingDelete(null);
  }

  async function handleConfirmDeleteForAll() {
    if (!pendingDelete) return;
    if (pendingDelete.scope === "dm") {
      await handleDeleteDmForAll(pendingDelete.messageId);
    } else {
      await handleDeleteChannelForAll(pendingDelete.messageId);
    }
  }

  async function refreshAll(currentToken: string) {
    const [friendsData, dmsData, serversData] = await Promise.all([
      api.getFriends(currentToken),
      api.listDms(currentToken),
      api.listServers(currentToken),
    ]);
    const listServers = Array.isArray(serversData?.servers) ? serversData.servers : [];
    setFriends(Array.isArray(friendsData?.friends) ? friendsData.friends : []);
    setIncoming(Array.isArray(friendsData?.incoming) ? friendsData.incoming : []);
    setDms(Array.isArray(dmsData?.dms) ? dmsData.dms : []);
    setServers(listServers);

    const nextTempBans: Record<string, TempBanInfo> = {};
    for (const s of listServers) {
      if (
        s?.id &&
        s.temp_ban_expires_at &&
        new Date(s.temp_ban_expires_at).getTime() > Date.now()
      ) {
        nextTempBans[s.id] = {
          reason: s.temp_ban_reason ?? null,
          expiresAt: s.temp_ban_expires_at,
        };
      }
    }
    setTempBansByServer(nextTempBans);
    return listServers;
  }

  async function refreshServerMembers(currentToken: string, serverId: string) {
    const res = await api.getServerMembers(serverId, currentToken);
    setServerMembers(Array.isArray(res?.members) ? res.members : []);
  }

  useEffect(() => {
    if (!token) {
      if (me?.id) {
        removeUserFromVoiceState(me.id);
      }
      setParticipantMenu(null);
      setChannelContextMenu(null);
      setMemberContextMenu(null);
      setTempBanDialogServerId(null);
      setIsScreenShareMenuOpen(false);
      setIsScreenPickerOpen(false);
      setPendingScreenQuality(null);
      setSpotlightTileKey(null);
      setPersistedVoiceChannelId(null);
      call.leaveCall();
      chatSocket.disconnect();
      setWsConnected(false);
      setMe(null);
      return;
    }

    let cancelled = false;

    api
      .me(token)
      .then(async (res) => {
        if (cancelled) return;
        setMe(res.user);
        const loadedServers = await refreshAll(token);
        if (!cancelled) {
          setInitialDataLoaded(true);
        }

        const savedVoiceId = persistedVoiceChannelIdRef.current;
        if (!cancelled && savedVoiceId) {
          const belongsToServer = loadedServers.some((srv) =>
            (srv.channels || []).some((ch) => ch.id === savedVoiceId && ch.type === "voice")
          );
          if (belongsToServer) {
            silentVoiceSyncRef.current = true;
            setActiveChannelId((prev) => prev || savedVoiceId);
            void call.startCall("voice", savedVoiceId, false).catch(() => {
              silentVoiceSyncRef.current = false;
            });
            window.setTimeout(() => {
              silentVoiceSyncRef.current = false;
            }, 1200);
          } else {
            setPersistedVoiceChannelId(null);
          }
        }

        if (!cancelled) {
          chatSocket.connect(token);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSplashMinElapsed(false);
        setInitialDataLoaded(false);
        setShowSplash(false);
        setAuthError(getErrorMessage(err, "Falha ao validar sessão em /auth/me."));
      });

    const unsubscribe = chatSocket.onEvent((ev: any) => {
      try {
        if (!ev || typeof ev !== "object") return;

        if (ev.type === "ready") {
          setWsConnected(true);
          chatSocket.sendPresence("online");
          const savedVoiceId = persistedVoiceChannelIdRef.current;
          if (savedVoiceId && call.session?.scope !== "voice") {
            const belongsToServer = serversRef.current.some((srv) =>
              (srv.channels || []).some((ch) => ch.id === savedVoiceId && ch.type === "voice")
            );
            if (belongsToServer) {
              silentVoiceSyncRef.current = true;
              void call.startCall("voice", savedVoiceId, false).catch(() => {
                silentVoiceSyncRef.current = false;
              });
              window.setTimeout(() => {
                silentVoiceSyncRef.current = false;
              }, 1200);
            }
          }
        } else if (ev.type === "user:avatar:updated") {
          const targetUserId = ev.data?.userId ?? ev.userId;
          const nextAvatarUrl = ev.data?.avatar_url ?? ev.data?.avatarUrl ?? null;
          if (targetUserId) {
            applyAvatarToAllLists(targetUserId, nextAvatarUrl);
          }
        } else if (ev.type === "server:updated") {
          const updatedSrv = ev.data?.server;
          if (updatedSrv?.id) {
            setServers((prev) =>
              prev.map((s) => (s.id === updatedSrv.id ? { ...s, ...updatedSrv } : s))
            );
          }
        } else if (ev.type === "server:deleted") {
          const deletedSrvId = ev.data?.serverId;
          if (deletedSrvId) {
            setServers((prev) => prev.filter((s) => s.id !== deletedSrvId));
            setTempBansByServer((prev: Record<string, TempBanInfo>) => {
              const next = { ...prev };
              delete next[deletedSrvId];
              return next;
            });
            if (activeServerIdRef.current === deletedSrvId) {
              setActiveServerId(null);
              setActiveChannelId(null);
              setPersistedVoiceChannelId(null);
              setViewMode("dm");
              setIsServerSettingsOpen(false);
              setTempBanDialogServerId(null);
              call.leaveCall();
            }
          }
        } else if (ev.type === "server:member:role") {
          const srvId = ev.data?.serverId;
          const targetUserId = ev.data?.userId;
          const nextRole = ev.data?.role;
          if (srvId === activeServerIdRef.current && targetUserId && nextRole) {
            setServerMembers((prev) =>
              prev.map((m) => (m.id === targetUserId ? { ...m, role: nextRole } : m))
            );
          }
        } else if (ev.type === "server:member:left") {
          const srvId = ev.data?.serverId;
          const leftUserId = ev.data?.userId;
          if (srvId === activeServerIdRef.current && leftUserId) {
            setServerMembers((prev) => prev.filter((m) => m.id !== leftUserId));
            removeUserFromVoiceState(leftUserId);
          }
        } else if (ev.type === "channel:created") {
          const srvId = ev.data?.serverId;
          const newCh = ev.data?.channel;
          if (srvId && newCh?.id) {
            setServers((prev) =>
              prev.map((s) =>
                s.id === srvId
                  ? {
                      ...s,
                      channels: (s.channels || []).some((c) => c.id === newCh.id)
                        ? s.channels
                        : [...(s.channels || []), newCh],
                    }
                  : s
              )
            );
          }
        } else if (ev.type === "channel:renamed") {
          const srvId = ev.data?.serverId;
          const updatedCh = ev.data?.channel;
          if (srvId && updatedCh?.id) {
            setServers((prev) =>
              prev.map((s) =>
                s.id === srvId
                  ? {
                      ...s,
                      channels: (s.channels || []).map((c) =>
                        c.id === updatedCh.id ? updatedCh : c
                      ),
                    }
                  : s
              )
            );
          }
        } else if (ev.type === "channel:removed") {
          const srvId = ev.data?.serverId;
          const removedChId = ev.data?.channelId;
          if (srvId && removedChId) {
            setServers((prev) =>
              prev.map((s) =>
                s.id === srvId
                  ? { ...s, channels: (s.channels || []).filter((c) => c.id !== removedChId) }
                  : s
              )
            );
            if (activeChannelIdRef.current === removedChId) {
              setActiveChannelId(null);
            }
            if (persistedVoiceChannelIdRef.current === removedChId) {
              setPersistedVoiceChannelId(null);
            }
          }
        } else if (ev.type === "server:member:temp_banned") {
          const srvId = ev.data?.serverId;
          const expiresAt = ev.data?.expiresAt;
          const reason = ev.data?.reason ?? null;
          if (srvId && expiresAt) {
            setTempBansByServer((prev: Record<string, TempBanInfo>) => ({
              ...prev,
              [srvId]: { reason, expiresAt },
            }));
            if (activeServerIdRef.current === srvId) {
              if (call.session?.scope === "voice") {
                handleLeaveActiveCall();
              }
              setPersistedVoiceChannelId(null);
              setActiveChannelId(null);
              setVoiceChatOpen(false);
              setTempBanDialogServerId(srvId);
            }
          }
        } else if (ev.type === "server:banned") {
          const bannedSrvId = ev.data?.serverId;
          if (bannedSrvId) {
            setServers((prev) => prev.filter((s) => s.id !== bannedSrvId));
            setTempBansByServer((prev: Record<string, TempBanInfo>) => {
              const next = { ...prev };
              delete next[bannedSrvId];
              return next;
            });
            if (activeServerIdRef.current === bannedSrvId) {
              setActiveServerId(null);
              setActiveChannelId(null);
              setPersistedVoiceChannelId(null);
              setIsServerSettingsOpen(false);
              setTempBanDialogServerId(null);
              setViewMode("dm");
            }
            call.leaveCall();
          }
        } else if (ev.type === "server:member:banned") {
          const srvId = ev.data?.serverId;
          const bannedUserId = ev.data?.userId;
          if (srvId === activeServerIdRef.current && bannedUserId) {
            setServerMembers((prev) => prev.filter((m) => m.id !== bannedUserId));
            removeUserFromVoiceState(bannedUserId);
          }
        } else if (ev.type === "voice:participants") {
          const chId = ev.data?.channelId;
          const userIds = Array.isArray(ev.data?.userIds) ? ev.data.userIds : [];
          if (chId) {
            const prevIds = voiceParticipantsRef.current[chId] || [];
            const joinedOther = userIds.some(
              (id: string) => id !== me?.id && !prevIds.includes(id)
            );
            const leftOther = prevIds.some(
              (id: string) => id !== me?.id && !userIds.includes(id)
            );

            if (!silentVoiceSyncRef.current) {
              if (joinedOther) {
                sounds.playVoiceJoin();
              } else if (leftOther) {
                sounds.playVoiceLeave();
              }
            }
            setVoiceParticipantsByChannel((prev) => ({ ...prev, [chId]: userIds }));
          }
        } else if (ev.type === "voice:moved") {
          const fromCh = ev.data?.fromChannelId;
          const toCh = ev.data?.toChannelId;
          if (fromCh && me?.id) {
            removeUserFromVoiceState(me.id, fromCh);
          }
          if (toCh) {
            setPersistedVoiceChannelId(toCh);
            setActiveChannelId(toCh);
            call.leaveCall();
            void call.startCall("voice", toCh, false);
          }
        } else if (ev.type === "voice:kicked") {
          const chId = ev.data?.channelId;
          if (me?.id) {
            removeUserFromVoiceState(me.id, chId);
          }
          setPersistedVoiceChannelId(null);
          call.leaveCall();
        } else if (ev.type === "call:ended" && ev.data?.scope === "voice") {
          const leftUserId = ev.data?.fromUserId;
          const chId = ev.data?.targetId;
          if (leftUserId && leftUserId !== me?.id && !silentVoiceSyncRef.current) {
            sounds.playVoiceLeave();
          }
          if (leftUserId) {
            removeUserFromVoiceState(leftUserId, chId);
          }
        } else if (ev.type === "dm:new") {
          const dmMsg = ev.data;
          if (!dmMsg?.id) return;
          const dmSenderId = dmMsg.author_id ?? dmMsg.sender_id;
          let parsedReply = extractReplyMeta(dmMsg);
          if (!parsedReply && dmSenderId && dmSenderId === me?.id) {
            const idx = pendingOutboundRepliesRef.current.findIndex(
              (p) =>
                p.scope === "dm" &&
                p.targetId === dmMsg.dm_channel_id &&
                p.content === dmMsg.content
            );
            if (idx !== -1) {
              parsedReply = pendingOutboundRepliesRef.current[idx].reply;
              pendingOutboundRepliesRef.current.splice(idx, 1);
            }
          }
          if (parsedReply) {
            setReplyMetaByMessageId((prev) => ({ ...prev, [dmMsg.id]: parsedReply! }));
          }
          if (dmSenderId && dmSenderId !== me?.id) {
            playSound("message");
            setReceiptsByMessageId((prev) => ({ ...prev, [dmMsg.id]: "delivered" }));
            const isViewingDm =
              viewModeRef.current === "dm" &&
              dmMsg.dm_channel_id === activeDmIdRef.current &&
              (typeof document === "undefined" || document.visibilityState === "visible");

            if (isViewingDm) {
              markConversationRead("dm", dmMsg.dm_channel_id);
            } else {
              incrementUnreadConversation(`dm:${dmMsg.dm_channel_id}`);
            }

            sounds.playMessageReceived();
            if (typeof dmMsg.content === "string") {
              checkMentionNotification(dmMsg.content, dmSenderId);
            }
          }
          const incomingDmId = dmMsg.dm_channel_id ?? dmMsg.dmChannelId ?? dmMsg.dm_id;
          if (incomingDmId && incomingDmId === activeDmIdRef.current) {
            setDmMessages((prev) =>
              prev.some((m) => m.id === dmMsg.id) ? prev : [...prev, dmMsg]
            );
          }
          api
            .listDms(token)
            .then((res) => setDms(Array.isArray(res?.dms) ? res.dms : []))
            .catch(() => {});
        } else if (ev.type === "dm:delivered" || ev.type === "dm:message:delivered") {
          const msgId = ev.messageId ?? ev.data?.messageId ?? ev.data?.id;
          if (msgId) {
            setReceiptsByMessageId((prev) =>
              prev[msgId] === "read" ? prev : { ...prev, [msgId]: "delivered" }
            );
          }
        } else if (ev.type === "dm:read" || ev.type === "dm:message:read") {
          const dmId = ev.dmId ?? ev.dmChannelId ?? ev.data?.dm_channel_id ?? ev.data?.dmId;
          const msgId = ev.messageId ?? ev.data?.messageId;
          if (msgId) {
            setReceiptsByMessageId((prev) => ({ ...prev, [msgId]: "read" }));
          } else if (dmId) {
            setDmMessages((prev) => {
              const nextMap: Record<string, DeliveryReceiptState> = {};
              for (const item of prev) {
                const owner = (item as MessageWithMeta).author_id ?? (item as MessageWithMeta).sender_id;
                if (owner === meRef.current?.id && item?.id) {
                  nextMap[item.id] = "read";
                }
              }
              if (Object.keys(nextMap).length > 0) {
                setReceiptsByMessageId((rPrev) => ({ ...rPrev, ...nextMap }));
              }
              return prev;
            });
          }
        } else if (ev.type === "dm:updated" || ev.type === "dm:message:updated") {
          const dmId = ev.dmId || ev.dmChannelId || ev.data?.dm_channel_id || ev.data?.dm_id;
          const msg = ev.data?.message ?? ev.message ?? ev.data;
          if (msg?.id && (!dmId || dmId === activeDmIdRef.current)) {
            applyEditedDmMessage(msg.id, msg.content, msg.edited_at ?? msg.editedAt);
          }
        } else if (ev.type === "dm:deleted" || ev.type === "dm:message:deleted") {
          const dmId = ev.dmId || ev.dmChannelId || ev.data?.dm_channel_id || ev.data?.dm_id;
          const msgId = ev.messageId || ev.data?.messageId || ev.data?.id;
          if (msgId && (!dmId || dmId === activeDmIdRef.current)) {
            applyDeletedDmMessage(msgId);
          }
        } else if (ev.type === "channel:new") {
          const chMsg = ev.data?.message ?? ev.data;
          if (!chMsg?.id) return;
          const chTargetId = chMsg.channel_id ?? chMsg.channelId ?? ev.data?.channel_id ?? ev.data?.channelId;
          const chSenderId =
            chMsg.author_id ??
            chMsg.sender_id ??
            chMsg.authorId ??
            chMsg.senderId ??
            chMsg.author?.id ??
            chMsg.sender?.id;
          const currentMeId = meRef.current?.id ?? me?.id;
          let parsedReply = extractReplyMeta(chMsg) || extractReplyMeta(ev.data);
          if (!parsedReply) {
            let idx = pendingOutboundRepliesRef.current.findIndex(
              (p) =>
                p.scope === "channel" &&
                (!chTargetId || p.targetId === chTargetId) &&
                p.content === chMsg.content
            );
            if (idx === -1) {
              idx = pendingOutboundRepliesRef.current.findIndex(
                (p) => p.scope === "channel" && (!chTargetId || p.targetId === chTargetId)
              );
            }
            if (idx !== -1) {
              parsedReply = pendingOutboundRepliesRef.current[idx].reply;
              pendingOutboundRepliesRef.current.splice(idx, 1);
            } else if (
              chTargetId &&
              lastReplyByTargetRef.current[`channel:${chTargetId}`] &&
              (!chSenderId || chSenderId === currentMeId)
            ) {
              parsedReply = lastReplyByTargetRef.current[`channel:${chTargetId}`];
              delete lastReplyByTargetRef.current[`channel:${chTargetId}`];
            }
          }
          if (parsedReply) {
            setReplyMetaByMessageId((prev) => ({ ...prev, [chMsg.id]: parsedReply! }));
          }
          if (chSenderId && chSenderId !== me?.id) {
            setReceiptsByMessageId((prev) => ({ ...prev, [chMsg.id]: "delivered" }));
            const isViewingChannel =
              viewModeRef.current === "server" &&
              chMsg.channel_id === activeChannelIdRef.current &&
              (typeof document === "undefined" || document.visibilityState === "visible");

            if (isViewingChannel) {
              markConversationRead("channel", chMsg.channel_id);
            } else if (chMsg.channel_id) {
              incrementUnreadConversation(`channel:${chMsg.channel_id}`);
            }

            sounds.playMessageReceived();
            if (typeof chMsg.content === "string") {
              checkMentionNotification(chMsg.content, chSenderId);
            }
          }
          if (chMsg.channel_id === activeChannelIdRef.current) {
            setChannelMessages((prev) =>
              prev.some((m) => m.id === chMsg.id) ? prev : [...prev, chMsg]
            );
          }
          if (chMsg.channel_id === voiceChatChannelIdRef.current) {
            setVoiceChatMessages((prev) =>
              prev.some((m) => m.id === chMsg.id) ? prev : [...prev, chMsg]
            );
          }
        } else if (ev.type === "channel:delivered" || ev.type === "channel:message:delivered") {
          const msgId = ev.messageId ?? ev.data?.messageId ?? ev.data?.id;
          if (msgId) {
            setReceiptsByMessageId((prev) =>
              prev[msgId] === "read" ? prev : { ...prev, [msgId]: "delivered" }
            );
          }
        } else if (ev.type === "channel:read" || ev.type === "channel:message:read") {
          const msgId = ev.messageId ?? ev.data?.messageId;
          if (msgId) {
            setReceiptsByMessageId((prev) => ({ ...prev, [msgId]: "read" }));
          }
        } else if (ev.type === "channel:updated" || ev.type === "channel:message:updated") {
          const msg = ev.data?.message ?? ev.message ?? ev.data;
          const chId = ev.channelId || msg?.channel_id;
          if (
            msg?.id &&
            (!chId ||
              chId === activeChannelIdRef.current ||
              chId === voiceChatChannelIdRef.current)
          ) {
            applyEditedChannelMessage(msg.id, msg.content, msg.edited_at ?? msg.editedAt);
          }
        } else if (ev.type === "channel:deleted" || ev.type === "channel:message:deleted") {
          const chId = ev.channelId || ev.data?.channel_id;
          const msgId = ev.messageId || ev.data?.messageId || ev.data?.id;
          if (
            msgId &&
            (!chId ||
              chId === activeChannelIdRef.current ||
              chId === voiceChatChannelIdRef.current)
          ) {
            applyDeletedChannelMessage(msgId);
          }
        } else if (ev.type === "friend:request") {
          const reqItem = ev.data;
          if (!reqItem?.friendship_id) return;
          setIncoming((prev) =>
            prev.some((item) => item.friendship_id === reqItem.friendship_id)
              ? prev
              : [reqItem, ...prev]
          );
        } else if (ev.type === "friend:accepted") {
          const friendItem = ev.data;
          if (!friendItem?.friendship_id) return;
          setFriends((prev) =>
            prev.some((item) => item.friendship_id === friendItem.friendship_id)
              ? prev
              : [...prev, friendItem]
          );
        } else if (ev.type === "presence:update") {
          const targetUserId = ev.data?.userId ?? ev.userId;
          const nextStatus = ev.data?.status ?? ev.status;
          if (!targetUserId || !nextStatus) return;

          setFriends((prev) =>
            prev.map((f) => (f && f.id === targetUserId ? { ...f, status: nextStatus } : f))
          );
          setServerMembers((prev) =>
            prev.map((m) => (m && m.id === targetUserId ? { ...m, status: nextStatus } : m))
          );
        }
      } catch (err) {
        console.error("[WS] Erro ao tratar evento:", err);
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
      chatSocket.disconnect();
      setWsConnected(false);
    };
  }, [token]);

  useEffect(() => {
    cancelEditMessage();
    setPendingDelete(null);
    setReplyingTo(null);
    setMentionQuery(null);
    setMentionStartIndex(null);
    setDmMessages([]);
    if (!activeDmId) {
      return;
    }
    const targetDmId = activeDmId;
    const cached = (loadMessageCache().dms[targetDmId] || []).filter((m: any) => {
      const msgDmId = m?.dm_channel_id ?? m?.dmChannelId ?? m?.dm_id;
      return !msgDmId || msgDmId === targetDmId;
    });
    if (cached.length > 0) {
      setDmMessages(mergeMessagesById([], cached));
    }
    if (!token || viewMode !== "dm") {
      return;
    }
    let cancelled = false;
    api
      .getDmMessages(targetDmId, token)
      .then((res) => {
        if (cancelled || activeDmIdRef.current !== targetDmId) return;
        const rawList = Array.isArray(res?.messages) ? res.messages : [];
        const list = rawList.filter((m: any) => {
          const msgDmId = m?.dm_channel_id ?? m?.dmChannelId ?? m?.dm_id;
          return !msgDmId || msgDmId === targetDmId;
        });
        setDmMessages((prev) => {
          const prevFiltered = prev.filter((m: any) => {
            const msgDmId = m?.dm_channel_id ?? m?.dmChannelId ?? m?.dm_id;
            return !msgDmId || msgDmId === targetDmId;
          });
          return list.length > 0 ? mergeMessagesById(prevFiltered, list) : list;
        });
        setReplyMetaByMessageId((prev) => {
          const next = { ...prev };
          for (const item of list) {
            const parsed = extractReplyMeta(item);
            if (parsed && item?.id) next[item.id] = parsed;
          }
          return next;
        });
      })
      .catch((err: unknown) => console.error(err));

    return () => {
      cancelled = true;
    };
  }, [token, activeDmId, viewMode]);

  useEffect(() => {
    setIsCreatingChannel(false);
    setIsAddingMember(false);
    setNewChannelName("");
    setNewChannelType("text");
    setAddMemberUsername("");
    setVoiceChatOpen(false);
    setVoiceChatChannelId(null);
    setIsServerSettingsOpen(false);
    setBanModal(null);
    setSpotlightTileKey(null);
    if (!token || !activeServerId || viewMode !== "server") {
      setServerMembers([]);
      return;
    }
    refreshServerMembers(token, activeServerId).catch((err: unknown) => console.error(err));
  }, [token, activeServerId, viewMode]);

  useEffect(() => {
    if (viewMode !== "server" || !activeServer) return;
    const channels = Array.isArray(activeServer.channels) ? activeServer.channels : [];
    const currentStillExists = channels.some((c) => c.id === activeChannelId);
    if (!currentStillExists && channels.length > 0) {
      const defaultText = channels.find((c) => c.type !== "voice") || channels[0];
      if (defaultText?.id) {
        setActiveChannelId(defaultText.id);
      }
    }
  }, [activeChannelId, activeServer, viewMode]);

  useEffect(() => {
    cancelEditMessage();
    setPendingDelete(null);
    setReplyingTo(null);
    setMentionQuery(null);
    setMentionStartIndex(null);
    setChannelMessages([]);
    if (!activeChannelId) {
      return;
    }
    const targetChId = activeChannelId;
    const cached = (loadMessageCache().channels[targetChId] || []).filter((m: any) => {
      const msgChId = m?.channel_id ?? m?.channelId;
      return !msgChId || msgChId === targetChId;
    });
    if (cached.length > 0) {
      setChannelMessages(mergeMessagesById([], cached));
    }
    if (!token || viewMode !== "server" || isActiveChannelVoice) {
      return;
    }
    let cancelled = false;
    api
      .getChannelMessages(targetChId, token)
      .then((res) => {
        if (cancelled || activeChannelIdRef.current !== targetChId) return;
        const rawList = Array.isArray(res?.messages) ? res.messages : [];
        const list = rawList.filter((m: any) => {
          const msgChId = m?.channel_id ?? m?.channelId;
          return !msgChId || msgChId === targetChId;
        });
        setChannelMessages((prev) => {
          const prevFiltered = prev.filter((m: any) => {
            const msgChId = m?.channel_id ?? m?.channelId;
            return !msgChId || msgChId === targetChId;
          });
          return list.length > 0 ? mergeMessagesById(prevFiltered, list) : list;
        });
        setReplyMetaByMessageId((prev) => {
          const next = { ...prev };
          for (const item of list) {
            const parsed = extractReplyMeta(item);
            if (parsed && item?.id) next[item.id] = parsed;
          }
          return next;
        });
      })
      .catch((err: unknown) => {
        const msg = getErrorMessage(err, "");
        if (!msg.includes("404") && !msg.toLowerCase().includes("not found")) {
          console.error(err);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [token, activeChannelId, viewMode, isActiveChannelVoice]);

  useEffect(() => {
    if (
      editingMessageId ||
      pendingDelete ||
      isCreatingServer ||
      isAddFriendModalOpen ||
      isAvatarModalOpen ||
      isSettingsOpen ||
      isServerSettingsOpen ||
      isScreenPickerOpen ||
      Boolean(banModal) ||
      Boolean(editingChannelTarget) ||
      Boolean(tempBanDialogServerId)
    ) {
      return;
    }
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [
    visibleDmMessages,
    visibleChannelMessages,
    editingMessageId,
    pendingDelete,
    isCreatingServer,
    isAddFriendModalOpen,
    isAvatarModalOpen,
    isSettingsOpen,
    isServerSettingsOpen,
    isScreenPickerOpen,
    banModal,
    editingChannelTarget,
    tempBanDialogServerId,
  ]);

  useEffect(() => {
    if (!voiceChatOpen) return;
    voiceChatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [voiceChatMessages, voiceChatOpen]);

  useEffect(() => {
    if (!showSplash) return;
    const timer = window.setTimeout(() => {
      setSplashMinElapsed(true);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [showSplash]);

  useEffect(() => {
    if (showSplash && splashMinElapsed && initialDataLoaded) {
      setShowSplash(false);
    }
  }, [showSplash, splashMinElapsed, initialDataLoaded]);

  async function handleAuthSubmit(e: FormEvent) {
    e.preventDefault();
    setAuthError("");
    setAuthNotice("");
    if (authMode === "forgot" || authMode === "reset") {
      setAuthLoading(true);
      try {
        if (authMode === "forgot") {
          const res = await api.forgotPassword(email);
          setAuthNotice(res.message);
        } else {
          if (!resetToken) throw new Error("Link de redefinição inválido.");
          if (password !== confirmPassword) throw new Error("As senhas não conferem.");
          const res = await api.resetPassword(resetToken, password);
          window.history.replaceState(null, "", window.location.pathname);
          setPassword("");
          setConfirmPassword("");
          setAuthMode("login");
          setAuthNotice(res.message);
        }
      } catch (err: unknown) {
        setAuthError(getErrorMessage(err, "Falha na redefinição de senha."));
      } finally {
        setAuthLoading(false);
      }
      return;
    }
    setAuthLoading(true);
    try {
      const res =
        authMode === "login"
          ? await api.login({ email, password })
          : await api.register({ email, username, displayName, password });

      localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
      if (authMode === "login") {
        setSplashMinElapsed(false);
        setInitialDataLoaded(false);
        setShowSplash(true);
      }
      setToken(res.token);
      setMe(res.user);
      setPassword("");
    } catch (err: unknown) {
      setAuthError(getErrorMessage(err, "Falha na autenticação."));
    } finally {
      setAuthLoading(false);
    }
  }

  function handleLogout() {
    chatSocket.sendPresence("offline");
    setIsUserAway(false);
    if (me?.id) {
      removeUserFromVoiceState(me.id);
    }
    setParticipantMenu(null);
    setChannelContextMenu(null);
    setMemberContextMenu(null);
    setTempBanDialogServerId(null);
    setIsScreenShareMenuOpen(false);
    setIsScreenPickerOpen(false);
    setPendingScreenQuality(null);
    setSpotlightTileKey(null);
    setPersistedVoiceChannelId(null);
    stopCameraPreview();
    call.leaveCall();
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    sessionStorage.removeItem(SESSION_NAV_STORAGE_KEY);
    setToken(null);
    setActiveDmId(null);
    setActiveServerId(null);
    setActiveChannelId(null);
    setPendingDelete(null);
    setReplyingTo(null);
    setMentionQuery(null);
    setMentionStartIndex(null);
    setIsCreatingServer(false);
    setIsCreatingChannel(false);
    setIsAddingMember(false);
    setIsAddFriendModalOpen(false);
    setIsAvatarModalOpen(false);
    setIsSettingsOpen(false);
    setIsServerSettingsOpen(false);
    setBanModal(null);
    setVoiceChatOpen(false);
  }

  async function handleSendFriendRequestToUser(targetUser: UserProfile) {
    if (!token || !targetUser?.username || sendingRequestToId) return;
    setSendingRequestToId(targetUser.id);
    setModalFriendFeedback("");
    try {
      await api.sendFriendRequest(targetUser.username, token);
      setSentUserIds((prev) => {
        const next = new Set(prev);
        next.add(targetUser.id);
        return next;
      });
      setModalFriendFeedback(`Pedido enviado para @${targetUser.username}!`);
      await refreshAll(token);
    } catch (err: unknown) {
      setModalFriendFeedback(getErrorMessage(err, "Erro ao enviar pedido."));
    } finally {
      setSendingRequestToId(null);
    }
  }

  async function handleAddFriendFormSubmit(e: FormEvent) {
    e.preventDefault();
    if (!token || sendingRequestToId) return;
    const cleaned = friendSearchInput.trim().replace(/^@/, "");
    if (cleaned.length < 2) return;

    if (searchResults.length === 1) {
      await handleSendFriendRequestToUser(searchResults[0]);
      return;
    }

    setSendingRequestToId("direct");
    setModalFriendFeedback("");
    try {
      await api.sendFriendRequest(cleaned, token);
      setFriendSearchInput("");
      setSearchResults([]);
      setModalFriendFeedback(`Pedido enviado para @${cleaned}!`);
      await refreshAll(token);
    } catch (err: unknown) {
      setModalFriendFeedback(getErrorMessage(err, "Erro ao enviar pedido."));
    } finally {
      setSendingRequestToId(null);
    }
  }

  async function handleAccept(friendshipId: string) {
    if (!token) return;
    await api.acceptFriendRequest(friendshipId, token);
    await refreshAll(token);
  }

  async function handleDecline(friendshipId: string) {
    if (!token) return;
    await api.declineFriendRequest(friendshipId, token);
    await refreshAll(token);
  }

  async function handleOpenDmWithUser(targetUserId: string) {
    if (!token || !targetUserId) return;
    const friendObj = friends.find((f) => f?.id === targetUserId);
    const optimisticDmId = `dm_${[me?.id, targetUserId].filter(Boolean).sort().join("_")}`;
    if (friendObj && !dms.some((d) => d.participants?.some((p) => p.id === targetUserId))) {
      setDms((prev) => [
        {
          dm_channel_id: optimisticDmId,
          participants: [
            {
              id: friendObj.id,
              username: friendObj.username,
              displayName: friendObj.display_name,
              display_name: friendObj.display_name,
              avatar_url: friendObj.avatar_url,
            },
          ],
        } as DmChannelSummary,
        ...prev,
      ]);
      setViewMode("dm");
      setActiveDmId(optimisticDmId);
      markConversationRead("dm", optimisticDmId);
    }
    try {
      const res = await api.openOrCreateDm(targetUserId, token);
      const dmChannelId =
        (res as { dmChannelId?: string; dm_channel_id?: string })?.dmChannelId ||
        (res as { dmChannelId?: string; dm_channel_id?: string })?.dm_channel_id ||
        optimisticDmId;
      await refreshAll(token);
      setIsAddFriendModalOpen(false);
      setFriendSearchInput("");
      setSearchResults([]);
      setModalFriendFeedback("");
      setViewMode("dm");
      if (dmChannelId) {
        setActiveDmId(dmChannelId);
        markConversationRead("dm", dmChannelId);
      }
    } catch (err: unknown) {
      const existingDm = dms.find(
        (d) => Array.isArray(d.participants) && d.participants.some((p) => p?.id === targetUserId)
      );
      if (existingDm?.dm_channel_id) {
        setViewMode("dm");
        setActiveDmId(existingDm.dm_channel_id);
        markConversationRead("dm", existingDm.dm_channel_id);
        return;
      }
      alert(getErrorMessage(err, "Não foi possível abrir a conversa direta."));
    }
  }

  async function handleCreateServer(e: FormEvent) {
    e.preventDefault();
    if (!token || newServerName.trim().length < 2) return;
    setServerFeedback("");
    try {
      const { server } = await api.createServer(newServerName.trim(), token);
      setNewServerName("");
      setIsCreatingServer(false);
      await refreshAll(token);
      setViewMode("server");
      setActiveServerId(server.id);
      setActiveChannelId(server.channels?.[0]?.id || null);
    } catch (err: unknown) {
      setServerFeedback(getErrorMessage(err, "Erro ao criar servidor."));
    }
  }

  async function handleAddMember(e: FormEvent) {
    e.preventDefault();
    if (!token || !activeServerId || !addMemberUsername.trim()) return;
    setServerFeedback("");
    try {
      const { member } = await api.addServerMember(
        activeServerId,
        addMemberUsername.trim(),
        token
      );
      setAddMemberUsername("");
      setIsAddingMember(false);
      setServerFeedback(`@${member.username} adicionado ao servidor!`);
      await refreshServerMembers(token, activeServerId);
    } catch (err: unknown) {
      setServerFeedback(getErrorMessage(err, "Erro ao adicionar membro."));
    }
  }

  async function handleCreateChannel(e: FormEvent) {
    e.preventDefault();
    if (!token || !activeServerId || newChannelName.trim().length < 2) return;
    setServerFeedback("");
    try {
      const { channel } = await api.createChannel(
        activeServerId,
        newChannelName.trim(),
        token,
        newChannelType
      );
      setNewChannelName("");
      setNewChannelType("text");
      setIsCreatingChannel(false);
      await refreshAll(token);
      setActiveChannelId(channel.id);
    } catch (err: unknown) {
      setServerFeedback(getErrorMessage(err, "Erro ao criar canal."));
    }
  }

  async function handleSelectVoiceChannel(ch: ChannelItem) {
    if (isTemporarilyBanned && activeServerId) {
      setTempBanDialogServerId(activeServerId);
      return;
    }
    setActiveChannelId(ch.id);
    setSpotlightTileKey(null);
    if (call.session?.scope === "voice" && call.session.targetId === ch.id) {
      return;
    }

    setPersistedVoiceChannelId(ch.id);

    if (me?.id) {
      setVoiceParticipantsByChannel((prev) => {
        const current = prev[ch.id] || [];
        if (current.includes(me.id!)) return prev;
        return { ...prev, [ch.id]: [...current, me.id!] };
      });
    }

    try {
      await call.startCall("voice", ch.id, false);
    } catch {
      setPersistedVoiceChannelId(null);
      if (me?.id) {
        removeUserFromVoiceState(me.id, ch.id);
      }
    }
  }

  function handleSendMessage(e: FormEvent) {
    e.preventDefault();
    if (isTemporarilyBanned && activeServerId) {
      setTempBanDialogServerId(activeServerId);
      return;
    }
    const trimmed = draft.trim();
    if (!trimmed) return;

    const mentionEveryone = /(?:^|\s)@todos(?=$|\s|[.,!?;:])/i.test(trimmed);
    const mentionedHandles = Array.from(
      new Set(
        Array.from(trimmed.matchAll(/(?:^|\s)@([a-zA-Z0-9_.-]+)/g))
          .map((m) => m[1].toLowerCase())
          .filter((h) => h && h !== "todos")
      )
    );
    const currentReply = replyingTo;

    try {
      if (viewMode === "dm" && activeDmId) {
        if (currentReply) {
          lastReplyByTargetRef.current[`dm:${activeDmId}`] = currentReply;
          pendingOutboundRepliesRef.current.push({
            scope: "dm",
            targetId: activeDmId,
            content: trimmed,
            reply: currentReply,
          });
        }
        chatSocket.sendRaw({
          type: "dm:send",
          dmChannelId: activeDmId,
          content: trimmed,
          mentions: mentionedHandles,
          mentionEveryone,
          ...(currentReply
            ? {
                replyToId: currentReply.id,
                replyToAuthor: currentReply.author,
                replyToPreview: currentReply.preview,
              }
            : {}),
        });
        setDraft("");
        setMentionQuery(null);
        setMentionStartIndex(null);
        setReplyingTo(null);
      } else if (viewMode === "server" && activeChannelId && !isActiveChannelVoice) {
        if (currentReply) {
          lastReplyByTargetRef.current[`channel:${activeChannelId}`] = currentReply;
          pendingOutboundRepliesRef.current.push({
            scope: "channel",
            targetId: activeChannelId,
            content: trimmed,
            reply: currentReply,
          });
        }
        chatSocket.sendRaw({
          type: "channel:send",
          channelId: activeChannelId,
          content: trimmed,
          mentions: mentionedHandles,
          mentionEveryone,
          ...(currentReply
            ? {
                replyToId: currentReply.id,
                replyToAuthor: currentReply.author,
                replyToPreview: currentReply.preview,
              }
            : {}),
        });
        setDraft("");
        setMentionQuery(null);
        setMentionStartIndex(null);
        setReplyingTo(null);
      }
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao enviar mensagem."));
    }
  }

  function handleSendVoiceDrawerMessage(e: FormEvent) {
    e.preventDefault();
    if (isTemporarilyBanned && activeServerId) {
      setTempBanDialogServerId(activeServerId);
      return;
    }
    if (!voiceChatDraft.trim() || !voiceChatChannelId) return;
    try {
      chatSocket.sendChannelMessage(voiceChatChannelId, voiceChatDraft.trim());
      setVoiceChatDraft("");
    } catch (err: unknown) {
      alert(getErrorMessage(err, "Erro ao enviar mensagem no chat da voz."));
    }
  }

  function getDmTitle(dm: DmChannelSummary) {
    if (!me || !Array.isArray(dm?.participants)) return "DM";
    const others = dm.participants.filter((p) => p && p.id !== me.id);
    if (others.length === 0) return "Conversa";
    return others.map((p) => p.displayName || p.display_name || p.username).join(", ");
  }

  if (!token) {
    return (
      <div
        style={{
          minHeight: "100dvh",
          width: "100%",
          background: THEME.railBg,
          color: THEME.text,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "system-ui, sans-serif",
          padding: 16,
          boxSizing: "border-box",
        }}
      >
        <form
          onSubmit={handleAuthSubmit}
          style={{
            width: "100%",
            maxWidth: 400,
            background: THEME.sidebarBg,
            border: `1px solid ${THEME.border}`,
            padding: 28,
            borderRadius: 10,
            boxSizing: "border-box",
          }}
        >
          <h1 style={{ margin: "0 0 6px", fontSize: 24 }}>Calvo&apos;s Chat</h1>
          <p style={{ margin: "0 0 20px", color: THEME.textMuted, fontSize: 14 }}>
            {authMode === "login"
              ? "Entre na sua conta para conversar em tempo real."
              : authMode === "register"
                ? "Crie a sua conta no Calvo's Chat."
                : authMode === "forgot"
                  ? "Informe seu e-mail e enviaremos um link para redefinir a senha."
                  : "Escolha uma nova senha para a sua conta."}
          </p>

          <div
            style={{
              display: authMode === "forgot" || authMode === "reset" ? "none" : "flex",
              gap: 8,
              marginBottom: 16,
            }}
          >
            <button
              type="button"
              onClick={() => setAuthMode("login")}
              style={{
                flex: 1,
                padding: 8,
                borderRadius: 10,
                border: "none",
                cursor: "pointer",
                background: authMode === "login" ? THEME.greenPrimary : THEME.railBg,
                color: "#fff",
                fontWeight: 600,
              }}
            >
              Entrar
            </button>
            <button
              type="button"
              onClick={() => setAuthMode("register")}
              style={{
                flex: 1,
                padding: 8,
                borderRadius: 10,
                border: "none",
                cursor: "pointer",
                background: authMode === "register" ? THEME.greenPrimary : THEME.railBg,
                color: "#fff",
                fontWeight: 600,
              }}
            >
              Cadastrar
            </button>
          </div>

          <label style={{ display: "block", fontSize: 12, marginBottom: 4, color: THEME.textMuted }}>
            {authMode === "reset" ? "" : "E-mail"}
          </label>
          <input
            type="email"
            required={authMode !== "reset"}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={{
              display: authMode === "reset" ? "none" : undefined,
              width: "100%",
              padding: 10,
              marginBottom: 12,
              borderRadius: 10,
              border: `1px solid ${THEME.border}`,
              background: THEME.railBg,
              color: "#fff",
              boxSizing: "border-box",
            }}
          />

          {authMode === "register" && (
            <>
              <label style={{ display: "block", fontSize: 12, marginBottom: 4, color: THEME.textMuted }}>
                Nome de usuário
              </label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                style={{
                  width: "100%",
                  padding: 10,
                  marginBottom: 12,
                  borderRadius: 10,
                  border: `1px solid ${THEME.border}`,
                  background: THEME.railBg,
                  color: "#fff",
                  boxSizing: "border-box",
                }}
              />

              <label style={{ display: "block", fontSize: 12, marginBottom: 4, color: THEME.textMuted }}>
                Nome de exibição
              </label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                style={{
                  width: "100%",
                  padding: 10,
                  marginBottom: 12,
                  borderRadius: 10,
                  border: `1px solid ${THEME.border}`,
                  background: THEME.railBg,
                  color: "#fff",
                  boxSizing: "border-box",
                }}
              />
            </>
          )}

          <label style={{ display: "block", fontSize: 12, marginBottom: 4, color: THEME.textMuted }}>
            {authMode === "forgot" ? "" : authMode === "reset" ? "Nova senha" : "Senha"}
          </label>
          <input
            type="password"
            required={authMode !== "forgot"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={{
              display: authMode === "forgot" ? "none" : undefined,
              width: "100%",
              padding: 10,
              marginBottom: 16,
              borderRadius: 10,
              border: `1px solid ${THEME.border}`,
              background: THEME.railBg,
              color: "#fff",
              boxSizing: "border-box",
            }}
          />

          {authMode === "reset" && (
            <>
              <label style={{ display: "block", fontSize: 12, marginBottom: 4, color: THEME.textMuted }}>
                Confirmar nova senha
              </label>
              <input
                type="password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                style={{
                  width: "100%",
                  padding: 10,
                  marginBottom: 16,
                  borderRadius: 10,
                  border: `1px solid ${THEME.border}`,
                  background: THEME.railBg,
                  color: "#fff",
                  boxSizing: "border-box",
                }}
              />
            </>
          )}

          {authNotice && (
            <div style={{ color: "#4ade80", fontSize: 13, marginBottom: 12 }}>{authNotice}</div>
          )}

          {authError && (
            <div style={{ color: "#f87171", fontSize: 13, marginBottom: 12 }}>{authError}</div>
          )}

          <button
            type="submit"
            disabled={authLoading}
            style={{
              width: "100%",
              padding: 11,
              borderRadius: 10,
              border: "none",
              background: THEME.greenPrimary,
              color: "#fff",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {authLoading
              ? "Aguarde..."
              : authMode === "login"
                ? "Entrar"
                : authMode === "register"
                  ? "Criar conta"
                  : authMode === "forgot"
                    ? "Enviar link de redefinição"
                    : "Redefinir senha"}
          </button>

          {authMode === "login" && (
            <button
              type="button"
              onClick={() => { setAuthError(""); setAuthNotice(""); setAuthMode("forgot"); }}
              style={{ marginTop: 14, background: "none", border: "none", color: THEME.textMuted, fontSize: 13, cursor: "pointer", padding: 0 }}
            >
              Esqueci minha senha
            </button>
          )}
          {(authMode === "forgot" || authMode === "reset") && (
            <button
              type="button"
              onClick={() => { setAuthError(""); setAuthNotice(""); setAuthMode("login"); }}
              style={{ marginTop: 14, background: "none", border: "none", color: THEME.textMuted, fontSize: 13, cursor: "pointer", padding: 0 }}
            >
              Voltar para o login
            </button>
          )}
        </form>
      </div>
    );
  }

  const canSend =
    !isTemporarilyBanned &&
    ((viewMode === "dm" && Boolean(activeDmId)) ||
      (viewMode === "server" && Boolean(activeChannelId) && !isActiveChannelVoice));

  const showMainComposer = !(viewMode === "server" && isActiveChannelVoice);

  const isDeleteModalBusy = Boolean(
    pendingDelete && messageActionLoadingId === pendingDelete.messageId
  );

  const hasLocalVideo =
    Boolean(call.localStream) &&
    (call.cameraEnabled || call.screenSharing) &&
    call.localStream!.getVideoTracks().some((t) => t.readyState === "live" && t.enabled);

  const cleanedFriendQuery = friendSearchInput.trim().replace(/^@/, "");
  const menuTargetUserId = participantMenu?.userId || "";
  const menuTargetChannelId = participantMenu?.channelId || "";
  const menuTargetIsFriend = menuTargetUserId ? friendUserIds.has(menuTargetUserId) : false;
  const menuTargetAlreadySent = menuTargetUserId ? sentUserIds.has(menuTargetUserId) : false;
  const menuTargetVolume = menuTargetUserId ? peerVolumes[menuTargetUserId] ?? 100 : 100;
  const movableVoiceChannels = voiceChannels.filter((ch) => ch.id !== menuTargetChannelId);
  const dialogTempBan = tempBanDialogServerId ? tempBansByServer[tempBanDialogServerId] : null;
  const presenceLabel = !wsConnected
    ? "conectando..."
    : isUserAway
      ? "ausente"
      : "online";

  return (
    <div
      style={{
        height: "100dvh",
        width: "100%",
        maxWidth: "100vw",
        overflow: "hidden",
        display: "grid",
        gridTemplateColumns,
        background: THEME.mainBg,
        color: THEME.text,
        fontFamily: "system-ui, sans-serif",
        boxSizing: "border-box",
      }}
    >
      {uniqueRemotePeers.map((peer: RemotePeerStream) => (
        <RemoteAudioPlayer
          key={`remote-audio-${peer.userId}`}
          stream={peer.stream}
          audioOutputId={mediaDevices.prefs.audioOutputId}
          volumePercent={peerVolumes[peer.userId] ?? 100}
          muted={call.audioMuted}
        />
      ))}

      {/* Faixa 1: Servidores e DMs */}
      <nav
        style={{
          minWidth: 0,
          background: THEME.railBg,
          padding: "10px 6px",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 8,
          overflowY: "auto",
        }}
      >
        <button
          onClick={() => {
            setViewMode("dm");
            setIsCreatingServer(false);
          }}
          title="Mensagens Diretas e Amigos"
          style={{
            position: "relative",
            width: isNarrow ? 40 : 46,
            height: isNarrow ? 40 : 46,
            flexShrink: 0,
            borderRadius: viewMode === "dm" ? 14 : 23,
            border: "none",
            background: viewMode === "dm" ? THEME.greenPrimary : THEME.surfaceBg,
            color: "#fff",
            fontWeight: 700,
            fontSize: 11,
            cursor: "pointer",
          }}
        >
          DMs
          {totalUnreadCount > 0 && (
            <span
              style={{
                position: "absolute",
                top: -3,
                right: -3,
                minWidth: 18,
                height: 18,
                padding: "0 4px",
                borderRadius: 999,
                background: THEME.danger,
                color: "#fff",
                fontSize: 10,
                fontWeight: 700,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                border: `2px solid ${THEME.railBg}`,
                boxSizing: "border-box",
              }}
            >
              {totalUnreadCount > 99 ? "99+" : totalUnreadCount}
            </span>
          )}
        </button>

        <div style={{ width: 28, height: 2, background: THEME.border, margin: "2px 0", flexShrink: 0 }} />

        {(Array.isArray(servers) ? servers : []).filter(Boolean).map((srv) => {
          const selected = viewMode === "server" && activeServerId === srv.id;
          const srvTempBan = tempBansByServer[srv.id];
          const hasActiveTempBan = Boolean(
            srvTempBan && new Date(srvTempBan.expiresAt).getTime() > nowTick
          );
          const srvUnread = (srv.channels || []).reduce(
            (sum, ch) => sum + (ch?.id ? unreadByConversation[`channel:${ch.id}`] || 0 : 0),
            0
          );
          const initials = (srv.name || "SV")
            .split(/\s+/)
            .slice(0, 2)
            .map((w) => w[0]?.toUpperCase() || "")
            .join("");

          return (
            <button
              key={srv.id}
              onClick={() => {
                setViewMode("server");
                setActiveServerId(srv.id);
                setServerFeedback("");
                setIsCreatingServer(false);
                if (hasActiveTempBan) {
                  setActiveChannelId(null);
                  setTempBanDialogServerId(srv.id);
                  return;
                }
                const nextChId = srv.channels?.[0]?.id || null;
                setActiveChannelId(nextChId);
                if (nextChId) {
                  markConversationRead("channel", nextChId);
                }
              }}
              title={hasActiveTempBan ? `${srv.name} (Banimento temporário)` : srv.name}
              style={{
                position: "relative",
                width: isNarrow ? 40 : 46,
                height: isNarrow ? 40 : 46,
                flexShrink: 0,
                borderRadius: selected ? 14 : 23,
                border: hasActiveTempBan
                  ? `2px solid ${THEME.danger}`
                  : selected
                    ? `2px solid ${THEME.accentInfo}`
                    : srvUnread > 0
                      ? `2px solid ${THEME.greenPrimary}`
                      : "none",
                background: selected ? THEME.greenHover : THEME.surfaceBg,
                color: "#fff",
                fontWeight: 700,
                fontSize: 12,
                cursor: "pointer",
                overflow: "visible",
                padding: 0,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                opacity: hasActiveTempBan ? 0.75 : 1,
              }}
            >
              <span
                style={{
                  width: "100%",
                  height: "100%",
                  borderRadius: "inherit",
                  overflow: "hidden",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {srv.icon_url ? (
                  <img
                    src={srv.icon_url}
                    alt={srv.name}
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit: "cover",
                      display: "block",
                    }}
                  />
                ) : (
                  initials || "SV"
                )}
              </span>

              {srvUnread > 0 && (
                <span
                  style={{
                    position: "absolute",
                    top: -3,
                    right: -3,
                    minWidth: 18,
                    height: 18,
                    padding: "0 4px",
                    borderRadius: 999,
                    background: THEME.greenPrimary,
                    color: "#fff",
                    fontSize: 10,
                    fontWeight: 700,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    border: `2px solid ${THEME.railBg}`,
                    boxSizing: "border-box",
                  }}
                >
                  {srvUnread > 99 ? "99+" : srvUnread}
                </span>
              )}
            </button>
          );
        })}

        <button
          type="button"
          title="Criar servidor"
          aria-label="Criar servidor"
          onClick={() => {
            setNewServerName("");
            setServerFeedback("");
            setIsCreatingServer(true);
          }}
          style={{
            width: isNarrow ? 40 : 46,
            height: isNarrow ? 40 : 46,
            flexShrink: 0,
            borderRadius: isCreatingServer ? 14 : 23,
            border: "none",
            background: isCreatingServer ? THEME.greenPrimary : THEME.surfaceBg,
            color: isCreatingServer ? "#fff" : THEME.accentInfo,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            transition: "border-radius 0.15s ease, background 0.15s ease, color 0.15s ease",
            marginTop: 2,
          }}
        >
          <PlusIcon size={18} />
        </button>
      </nav>

      {/* Faixa 2: Amigos/DMs OU Canais de Texto/Voz + Rodapé */}
      <aside
        style={{
          minWidth: 0,
          height: "100dvh",
          background: THEME.sidebarBg,
          borderRight: `1px solid ${THEME.border}`,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            flex: 1,
            minHeight: 0,
            padding: isNarrow ? 10 : 12,
            display: "flex",
            flexDirection: "column",
            gap: 12,
            overflowY: "auto",
            overflowX: "hidden",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 6,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontWeight: 700,
                  fontSize: isNarrow ? 13 : 15,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {viewMode === "dm" ? "Mensagens Diretas" : activeServer?.name || "Servidor"}
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: isUserAway && wsConnected ? "#f59e0b" : THEME.textMuted,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                @{me?.username} · WS {presenceLabel}
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
              {viewMode === "server" && activeServer && (
                <button
                  type="button"
                  onClick={() => openServerSettingsModal("general")}
                  title="Configurações do servidor"
                  aria-label="Configurações do servidor"
                  style={{
                    background: THEME.surfaceBg,
                    color: THEME.text,
                    border: `1px solid ${THEME.border}`,
                    borderRadius: 10,
                    padding: "5px 7px",
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <SettingsGearIcon size={13} />
                </button>
              )}

              <button
                onClick={handleLogout}
                style={{
                  background: THEME.surfaceBg,
                  color: THEME.text,
                  border: `1px solid ${THEME.border}`,
                  borderRadius: 10,
                  padding: "5px 8px",
                  cursor: "pointer",
                  fontSize: 11,
                }}
              >
                Sair
              </button>
            </div>
          </div>

          {viewMode === "dm" ? (
            <>
              <div style={{ display: "flex", gap: 6, minWidth: 0 }}>
                <button
                  type="button"
                  onClick={openAddFriendModal}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: "7px 9px",
                    borderRadius: 10,
                    border: "none",
                    background: THEME.greenPrimary,
                    color: "#fff",
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                    textAlign: "left",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  + Adicionar amigo
                </button>

                <button
                  type="button"
                  onClick={() => openSettingsModal("media")}
                  title="Configurações de áudio, vídeo e perfil"
                  aria-label="Configurações de áudio, vídeo e perfil"
                  style={{
                    flexShrink: 0,
                    padding: "7px 9px",
                    borderRadius: 10,
                    border: `1px solid ${THEME.border}`,
                    background: THEME.surfaceBg,
                    color: THEME.text,
                    fontSize: 12,
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    cursor: "pointer",
                  }}
                >
                  <SettingsGearIcon size={13} />
                  {!isNarrow && <span>Config.</span>}
                </button>
              </div>

              {incoming.length > 0 && (
                <div>
                  <div
                    style={{ fontSize: 11, fontWeight: 700, color: THEME.textMuted, marginBottom: 6 }}
                  >
                    PEDIDOS RECEBIDOS ({incoming.length})
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {incoming.filter(Boolean).map((req) => (
                      <div
                        key={req.friendship_id}
                        style={{
                          background: THEME.railBg,
                          padding: 7,
                          borderRadius: 10,
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 6,
                          fontSize: 12,
                        }}
                      >
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                          @{req.username}
                        </span>
                        <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                          <button
                            onClick={() => void handleAccept(req.friendship_id)}
                            style={{
                              background: THEME.greenPrimary,
                              color: "#fff",
                              border: "none",
                              borderRadius: 8,
                              padding: "2px 6px",
                              cursor: "pointer",
                            }}
                          >
                            Aceitar
                          </button>
                          <button
                            onClick={() => void handleDecline(req.friendship_id)}
                            style={{
                              background: THEME.danger,
                              color: "#fff",
                              border: "none",
                              borderRadius: 8,
                              padding: "2px 6px",
                              cursor: "pointer",
                            }}
                          >
                            Recusar
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div
                  style={{ fontSize: 11, fontWeight: 700, color: THEME.textMuted, marginBottom: 6 }}
                >
                  AMIGOS ({friends.length})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {friends.filter(Boolean).map((f) => {
                    const targetUid = f.id || "";
                    const linkedDm = dms.find((d) =>
                      Array.isArray(d.participants) && d.participants.some((p) => p?.id === targetUid)
                    );
                    const friendUnread = linkedDm?.dm_channel_id
                      ? unreadByConversation[`dm:${linkedDm.dm_channel_id}`] || 0
                      : 0;
                    const hasHighlight = friendUnread > 0;

                    return (
                      <div
                        key={f.friendship_id}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          if (targetUid) void handleOpenDmWithUser(targetUid);
                        }}
                        onKeyDown={(e) => {
                          if ((e.key === "Enter" || e.key === " ") && targetUid) {
                            e.preventDefault();
                            void handleOpenDmWithUser(targetUid);
                          }
                        }}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 6,
                          padding: "6px 8px",
                          borderRadius: 10,
                          background: hasHighlight ? THEME.greenSoft : THEME.railBg,
                          border: hasHighlight
                            ? `1px solid ${THEME.greenPrimary}`
                            : "1px solid transparent",
                          fontSize: 12,
                          cursor: targetUid ? "pointer" : "default",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            minWidth: 0,
                            flex: 1,
                          }}
                        >
                          <AvatarBadge
                            src={getAvatarForUser(f.id, f.avatar_url)}
                            label={f.display_name || f.username}
                            size={26}
                          />
                          <div style={{ minWidth: 0 }}>
                            <div
                              style={{
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                fontWeight: hasHighlight ? 700 : 400,
                                color: hasHighlight ? THEME.accentInfo : THEME.text,
                              }}
                            >
                              {f.display_name}
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                color: f.status === "online" ? THEME.accentInfo : THEME.textMuted,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                            >
                              @{f.username} · {f.status}
                            </div>
                          </div>
                        </div>

                        {friendUnread > 0 ? (
                          <span
                            style={{
                              flexShrink: 0,
                              minWidth: 18,
                              height: 18,
                              padding: "0 5px",
                              borderRadius: 999,
                              background: THEME.greenPrimary,
                              color: "#fff",
                              fontSize: 10,
                              fontWeight: 700,
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            {friendUnread > 99 ? "99+" : friendUnread}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (targetUid) void handleOpenDmWithUser(targetUid);
                            }}
                            style={{
                              flexShrink: 0,
                              background: THEME.greenPrimary,
                              color: "#fff",
                              border: "none",
                              borderRadius: 8,
                              padding: "4px 7px",
                              cursor: "pointer",
                              fontSize: 11,
                            }}
                          >
                            DM
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <div
                  style={{ fontSize: 11, fontWeight: 700, color: THEME.textMuted, marginBottom: 6 }}
                >
                  CONVERSAS ({dms.length})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {dms.filter(Boolean).map((dm) => {
                    const selected = dm.dm_channel_id === activeDmId;
                    const primaryOther = dm.participants?.find((p) => p && p.id !== me?.id);
                    const dmUnread = unreadByConversation[`dm:${dm.dm_channel_id}`] || 0;
                    const hasHighlight = !selected && dmUnread > 0;

                    return (
                      <button
                        key={dm.dm_channel_id}
                        onClick={() => {
                          setViewMode("dm");
                          setActiveDmId(dm.dm_channel_id);
                          markConversationRead("dm", dm.dm_channel_id);
                        }}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          textAlign: "left",
                          padding: "7px 9px",
                          borderRadius: 10,
                          border: hasHighlight
                            ? `1px solid ${THEME.greenPrimary}`
                            : "1px solid transparent",
                          cursor: "pointer",
                          background: selected
                            ? THEME.greenSoft
                            : hasHighlight
                              ? "rgba(22, 163, 74, 0.11)"
                              : "transparent",
                          color: selected || hasHighlight ? THEME.accentInfo : THEME.textMuted,
                          fontWeight: selected || hasHighlight ? 700 : 400,
                          fontSize: 13,
                          overflow: "hidden",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                          <AvatarBadge
                            src={getAvatarForUser(primaryOther?.id, primaryOther?.avatar_url)}
                            label={getDmTitle(dm)}
                            size={22}
                          />
                          <span
                            style={{
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {getDmTitle(dm)}
                          </span>
                        </div>

                        {dmUnread > 0 && (
                          <span
                            style={{
                              flexShrink: 0,
                              minWidth: 18,
                              height: 18,
                              padding: "0 5px",
                              borderRadius: 999,
                              background: THEME.greenPrimary,
                              color: "#fff",
                              fontSize: 10,
                              fontWeight: 700,
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            {dmUnread > 99 ? "99+" : dmUnread}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          ) : isTemporarilyBanned && activeTempBan ? (
            <div
              style={{
                background: THEME.railBg,
                border: `1px solid ${THEME.danger}`,
                borderRadius: 8,
                padding: 12,
                display: "flex",
                flexDirection: "column",
                gap: 8,
                fontSize: 12,
              }}
            >
              <div style={{ fontWeight: 700, color: "#f87171" }}>Banimento temporário ativo</div>
              <div style={{ color: THEME.textMuted, lineHeight: 1.45 }}>
                Você não pode interagir com nenhum canal deste servidor até o fim do banimento.
              </div>
              <div>
                <span style={{ color: THEME.textMuted }}>Tempo restante: </span>
                <strong style={{ color: THEME.accentInfo }}>
                  {formatRemainingDuration(activeTempBan.expiresAt, nowTick)}
                </strong>
              </div>
              <div>
                <span style={{ color: THEME.textMuted }}>Motivo: </span>
                <span>{activeTempBan.reason || "Não informado"}</span>
              </div>
              <button
                type="button"
                onClick={() => activeServerId && setTempBanDialogServerId(activeServerId)}
                style={{
                  marginTop: 4,
                  padding: "7px 10px",
                  borderRadius: 10,
                  border: "none",
                  background: THEME.surfaceBg,
                  color: THEME.text,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Ver detalhes do banimento
              </button>
            </div>
          ) : (
            <>
              <div>
                <div
                  style={{ fontSize: 11, fontWeight: 700, color: THEME.textMuted, marginBottom: 6 }}
                >
                  CANAIS DE TEXTO
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {textChannels.map((ch) => {
                    const selected = ch.id === activeChannelId;
                    const chUnread = unreadByConversation[`channel:${ch.id}`] || 0;
                    const hasHighlight = !selected && chUnread > 0;

                    return (
                      <button
                        key={ch.id}
                        onClick={() => {
                          setActiveChannelId(ch.id);
                          markConversationRead("channel", ch.id);
                        }}
                        onContextMenu={(e) => openChannelMenu(e, ch)}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                          textAlign: "left",
                          padding: "7px 9px",
                          borderRadius: 10,
                          border: hasHighlight
                            ? `1px solid ${THEME.greenPrimary}`
                            : "1px solid transparent",
                          cursor: "pointer",
                          background: selected
                            ? THEME.greenSoft
                            : hasHighlight
                              ? "rgba(22, 163, 74, 0.11)"
                              : "transparent",
                          color: selected || hasHighlight ? THEME.accentInfo : THEME.textMuted,
                          fontWeight: selected || hasHighlight ? 700 : 400,
                          fontSize: 13,
                          overflow: "hidden",
                        }}
                      >
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          # {ch.name}
                        </span>
                        {chUnread > 0 && (
                          <span
                            style={{
                              flexShrink: 0,
                              minWidth: 18,
                              height: 18,
                              padding: "0 5px",
                              borderRadius: 999,
                              background: THEME.greenPrimary,
                              color: "#fff",
                              fontSize: 10,
                              fontWeight: 700,
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            {chUnread > 99 ? "99+" : chUnread}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div
                  style={{ fontSize: 11, fontWeight: 700, color: THEME.textMuted, marginBottom: 6 }}
                >
                  CANAIS DE VOZ ({voiceChannels.length})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {voiceChannels.map((ch) => {
                    const selected = ch.id === activeChannelId;
                    const inThisVoice =
                      call.session?.scope === "voice" && call.session.targetId === ch.id;
                    const rawParticipants = voiceParticipantsByChannel[ch.id] || [];
                    const participants = Array.from(
                      new Set([...rawParticipants, ...(inThisVoice && me?.id ? [me.id] : [])])
                    );

                    return (
                      <div
                        key={ch.id}
                        onContextMenu={(e) => openChannelMenu(e, ch)}
                        style={{
                          background: inThisVoice ? THEME.greenSoft : "transparent",
                          borderRadius: 10,
                          padding: "4px 6px",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 4,
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => void handleSelectVoiceChannel(ch)}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              textAlign: "left",
                              padding: "4px 4px",
                              border: "none",
                              background: "transparent",
                              cursor: "pointer",
                              color: inThisVoice || selected ? THEME.accentInfo : THEME.text,
                              fontWeight: inThisVoice || selected ? 600 : 400,
                              fontSize: 13,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            🔊 {ch.name}
                          </button>

                          <div style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openVoiceChatDrawer(ch.id);
                              }}
                              title="Abrir chat do canal de voz"
                              aria-label="Abrir chat do canal de voz"
                              style={{
                                width: 22,
                                height: 22,
                                borderRadius: 8,
                                border: "none",
                                background:
                                  voiceChatOpen && voiceChatChannelId === ch.id
                                    ? THEME.surfaceHover
                                    : "transparent",
                                color:
                                  voiceChatOpen && voiceChatChannelId === ch.id
                                    ? THEME.accentInfo
                                    : THEME.textMuted,
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                cursor: "pointer",
                                padding: 0,
                              }}
                            >
                              <ChatBubbleIcon size={12} />
                            </button>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setIsAddingMember(true);
                                setServerFeedback("");
                              }}
                              title="Convidar pessoa para o canal de voz"
                              aria-label="Convidar pessoa para o canal de voz"
                              style={{
                                width: 22,
                                height: 22,
                                borderRadius: 8,
                                border: "none",
                                background: "transparent",
                                color: THEME.textMuted,
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                cursor: "pointer",
                                padding: 0,
                              }}
                            >
                              <InviteUserIcon size={13} />
                            </button>
                          </div>
                        </div>

                        {participants.length > 0 && (
                          <div
                            style={{
                              paddingLeft: 10,
                              paddingRight: 4,
                              paddingBottom: 4,
                              marginTop: 2,
                              display: "flex",
                              flexDirection: "column",
                              gap: 4,
                            }}
                          >
                            {participants.map((uid) => {
                              const isSelf = uid === me?.id;
                              const isSpeaking = speakingUserIds.has(uid);
                              const peerState = call.remoteVoiceStates?.[uid];
                              const isPeerAudioMuted = Boolean(peerState?.audioMuted);
                              const isPeerMicMuted = Boolean(
                                peerState?.micMuted || peerState?.audioMuted
                              );

                              return (
                                <div
                                  key={uid}
                                  onContextMenu={(e) =>
                                    !isSelf && openParticipantContextMenu(e, uid, ch.id)
                                  }
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: 6,
                                    fontSize: 12,
                                    color: isSpeaking
                                      ? THEME.accentInfo
                                      : isSelf
                                        ? THEME.text
                                        : THEME.textMuted,
                                    padding: "2px 4px",
                                    borderRadius: 5,
                                    background: isSpeaking
                                      ? "rgba(74, 222, 128, 0.08)"
                                      : isSelf
                                        ? "rgba(255, 255, 255, 0.03)"
                                        : "transparent",
                                    cursor: isSelf ? "default" : "context-menu",
                                  }}
                                >
                                  <div
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: 6,
                                      minWidth: 0,
                                      flex: 1,
                                    }}
                                  >
                                    <AvatarBadge
                                      src={getAvatarForUser(uid)}
                                      label={getPeerLabel(uid)}
                                      size={20}
                                      speaking={isSpeaking}
                                    />
                                    <span
                                      style={{
                                        overflow: "hidden",
                                        textOverflow: "ellipsis",
                                        whiteSpace: "nowrap",
                                        fontWeight: isSpeaking ? 600 : 400,
                                      }}
                                    >
                                      {getPeerLabel(uid)}
                                    </span>
                                  </div>

                                  <div
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: 4,
                                      flexShrink: 0,
                                    }}
                                  >
                                    {!isSelf && isPeerMicMuted && (
                                      <span
                                        title="Microfone silenciado"
                                        style={{
                                          color: "#f87171",
                                          display: "inline-flex",
                                          alignItems: "center",
                                        }}
                                      >
                                        <MicIcon muted size={12} />
                                      </span>
                                    )}

                                    {!isSelf && isPeerAudioMuted && (
                                      <span
                                        title="Áudio de saída silenciado"
                                        style={{
                                          color: "#f87171",
                                          display: "inline-flex",
                                          alignItems: "center",
                                        }}
                                      >
                                        <HeadphonesIcon muted size={12} />
                                      </span>
                                    )}

                                    {isSelf && inThisVoice && (
                                      <>
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleToggleMicWithSound();
                                          }}
                                          title={
                                            call.micMuted
                                              ? "Ativar microfone"
                                              : "Silenciar microfone"
                                          }
                                          aria-label={
                                            call.micMuted
                                              ? "Ativar microfone"
                                              : "Silenciar microfone"
                                          }
                                          style={{
                                            width: 22,
                                            height: 22,
                                            borderRadius: 8,
                                            border: `1px solid ${
                                              call.micMuted
                                                ? "rgba(248, 113, 113, 0.45)"
                                                : THEME.border
                                            }`,
                                            background: call.micMuted
                                              ? "rgba(220, 38, 38, 0.16)"
                                              : THEME.surfaceBg,
                                            color: call.micMuted ? "#f87171" : THEME.text,
                                            display: "inline-flex",
                                            alignItems: "center",
                                            justifyContent: "center",
                                            cursor: "pointer",
                                            padding: 0,
                                          }}
                                        >
                                          <MicIcon muted={call.micMuted} size={12} />
                                        </button>

                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleToggleAudioWithSound();
                                          }}
                                          title={
                                            call.audioMuted
                                              ? "Ativar saída de áudio"
                                              : "Silenciar áudio (e microfone)"
                                          }
                                          aria-label={
                                            call.audioMuted
                                              ? "Ativar saída de áudio"
                                              : "Silenciar áudio (e microfone)"
                                          }
                                          style={{
                                            width: 22,
                                            height: 22,
                                            borderRadius: 8,
                                            border: `1px solid ${
                                              call.audioMuted
                                                ? "rgba(248, 113, 113, 0.45)"
                                                : THEME.border
                                            }`,
                                            background: call.audioMuted
                                              ? "rgba(220, 38, 38, 0.16)"
                                              : THEME.surfaceBg,
                                            color: call.audioMuted ? "#f87171" : THEME.text,
                                            display: "inline-flex",
                                            alignItems: "center",
                                            justifyContent: "center",
                                            cursor: "pointer",
                                            padding: 0,
                                          }}
                                        >
                                          <HeadphonesIcon muted={call.audioMuted} size={12} />
                                        </button>

                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleLeaveActiveCall();
                                          }}
                                          title="Sair do canal de voz"
                                          aria-label="Sair do canal de voz"
                                          style={{
                                            width: 22,
                                            height: 22,
                                            borderRadius: 8,
                                            border: "none",
                                            background: THEME.danger,
                                            color: "#fff",
                                            display: "inline-flex",
                                            alignItems: "center",
                                            justifyContent: "center",
                                            cursor: "pointer",
                                            padding: 0,
                                          }}
                                        >
                                          <PhoneHangupIcon size={12} />
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {activeServer && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {!isCreatingChannel ? (
                    <button
                      type="button"
                      onClick={() => {
                        setIsCreatingChannel(true);
                        setServerFeedback("");
                      }}
                      style={{
                        width: "100%",
                        padding: "7px 9px",
                        borderRadius: 10,
                        border: "none",
                        background: THEME.greenPrimary,
                        color: "#fff",
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: "pointer",
                        textAlign: "left",
                      }}
                    >
                      + Criar canal
                    </button>
                  ) : (
                    <form
                      onSubmit={handleCreateChannel}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                        background: THEME.railBg,
                        border: `1px solid ${THEME.border}`,
                        padding: 8,
                        borderRadius: 10,
                      }}
                    >
                      <div style={{ display: "flex", gap: 4 }}>
                        <button
                          type="button"
                          onClick={() => setNewChannelType("text")}
                          style={{
                            flex: 1,
                            padding: "4px 6px",
                            borderRadius: 8,
                            border: "none",
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: "pointer",
                            background:
                              newChannelType === "text" ? THEME.greenPrimary : THEME.surfaceBg,
                            color: "#fff",
                          }}
                        >
                          # Texto
                        </button>
                        <button
                          type="button"
                          onClick={() => setNewChannelType("voice")}
                          style={{
                            flex: 1,
                            padding: "4px 6px",
                            borderRadius: 8,
                            border: "none",
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: "pointer",
                            background:
                              newChannelType === "voice" ? THEME.greenPrimary : THEME.surfaceBg,
                            color: "#fff",
                          }}
                        >
                          🔊 Voz
                        </button>
                      </div>

                      <input
                        value={newChannelName}
                        onChange={(e) => setNewChannelName(e.target.value)}
                        placeholder={newChannelType === "voice" ? "Sala de Voz" : "novo-canal"}
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setIsCreatingChannel(false);
                            setNewChannelName("");
                          }
                        }}
                        style={{
                          minWidth: 0,
                          padding: "6px 8px",
                          borderRadius: 10,
                          border: `1px solid ${THEME.border}`,
                          background: THEME.surfaceBg,
                          color: "#fff",
                          fontSize: 12,
                        }}
                      />
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="submit"
                          disabled={newChannelName.trim().length < 2}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            padding: "6px 8px",
                            borderRadius: 10,
                            border: "none",
                            background:
                              newChannelName.trim().length < 2
                                ? THEME.greenDisabled
                                : THEME.greenPrimary,
                            color: "#fff",
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: newChannelName.trim().length < 2 ? "not-allowed" : "pointer",
                          }}
                        >
                          Confirmar
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIsCreatingChannel(false);
                            setNewChannelName("");
                          }}
                          style={{
                            flexShrink: 0,
                            padding: "6px 8px",
                            borderRadius: 10,
                            border: "none",
                            background: THEME.surfaceBg,
                            color: THEME.text,
                            fontSize: 12,
                            cursor: "pointer",
                          }}
                        >
                          Cancelar
                        </button>
                      </div>
                    </form>
                  )}

                  {!isAddingMember ? (
                    <button
                      type="button"
                      onClick={() => {
                        setIsAddingMember(true);
                        setServerFeedback("");
                      }}
                      style={{
                        width: "100%",
                        padding: "7px 9px",
                        borderRadius: 10,
                        border: `1px solid ${THEME.border}`,
                        background: THEME.surfaceBg,
                        color: "#fff",
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: "pointer",
                        textAlign: "left",
                      }}
                    >
                      + Adicionar usuário
                    </button>
                  ) : (
                    <form
                      onSubmit={handleAddMember}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                        background: THEME.railBg,
                        border: `1px solid ${THEME.border}`,
                        padding: 8,
                        borderRadius: 10,
                      }}
                    >
                      <input
                        value={addMemberUsername}
                        onChange={(e) => setAddMemberUsername(e.target.value)}
                        placeholder="@username do usuário"
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setIsAddingMember(false);
                            setAddMemberUsername("");
                          }
                        }}
                        style={{
                          minWidth: 0,
                          padding: "6px 8px",
                          borderRadius: 10,
                          border: `1px solid ${THEME.border}`,
                          background: THEME.surfaceBg,
                          color: "#fff",
                          fontSize: 12,
                        }}
                      />
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="submit"
                          disabled={!addMemberUsername.trim()}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            padding: "6px 8px",
                            borderRadius: 10,
                            border: "none",
                            background: !addMemberUsername.trim()
                              ? THEME.greenDisabled
                              : THEME.greenPrimary,
                            color: "#fff",
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: !addMemberUsername.trim() ? "not-allowed" : "pointer",
                          }}
                        >
                          Confirmar
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIsAddingMember(false);
                            setAddMemberUsername("");
                          }}
                          style={{
                            flexShrink: 0,
                            padding: "6px 8px",
                            borderRadius: 10,
                            border: "none",
                            background: THEME.surfaceBg,
                            color: THEME.text,
                            fontSize: 12,
                            cursor: "pointer",
                          }}
                        >
                          Cancelar
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {serverFeedback && (
                <div
                  style={{
                    fontSize: 12,
                    color: THEME.accentInfo,
                    background: THEME.railBg,
                    border: `1px solid ${THEME.border}`,
                    padding: 7,
                    borderRadius: 10,
                    wordBreak: "break-word",
                  }}
                >
                  {serverFeedback}
                </div>
              )}
            </>
          )}
        </div>

        {/* Rodapé da Faixa 2 */}
        <div
          style={{
            padding: isNarrow ? "8px 10px" : "9px 12px",
            background: THEME.railBg,
            borderTop: `1px solid ${THEME.border}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={openAvatarModal}
            title="Editar avatar (foto ou GIF)"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              minWidth: 0,
              flex: 1,
              background: "transparent",
              border: "none",
              padding: 0,
              textAlign: "left",
              color: THEME.text,
              cursor: "pointer",
            }}
          >
            <AvatarBadge
              src={getAvatarForUser(me?.id, me?.avatar_url)}
              label={me?.display_name || me?.username || "Usuário"}
              size={30}
              speaking={Boolean(me?.id && speakingUserIds.has(me.id))}
            />
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {me?.display_name || me?.displayName || me?.username || "Usuário"}
              </div>
              <div
                style={{
                  fontSize: 10,
                  color:
                    call.audioMuted || call.micMuted
                      ? "#f87171"
                      : isUserAway
                        ? "#f59e0b"
                        : THEME.textMuted,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {call.audioMuted
                  ? "Áudio e mic silenciados"
                  : call.micMuted
                    ? "Mic silenciado"
                    : isUserAway
                      ? "Ausente"
                      : call.cameraEnabled && call.screenSharing
                        ? `Câmera + Tela (${screenShareRes} · ${screenShareFps}fps)`
                        : call.cameraEnabled
                          ? "Câmera ativa"
                          : call.screenSharing
                            ? `Transmitindo (${screenShareRes} · ${screenShareFps}fps)`
                            : "Áudio ativo"}
              </div>
            </div>
          </button>

          <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
            <button
              type="button"
              onClick={handleToggleMicWithSound}
              title={call.micMuted ? "Ativar microfone" : "Silenciar microfone"}
              aria-label={call.micMuted ? "Ativar microfone" : "Silenciar microfone"}
              style={{
                width: 30,
                height: 30,
                borderRadius: 10,
                border: `1px solid ${call.micMuted ? "rgba(248, 113, 113, 0.45)" : THEME.border}`,
                background: call.micMuted ? "rgba(220, 38, 38, 0.16)" : THEME.surfaceBg,
                color: call.micMuted ? "#f87171" : THEME.text,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <MicIcon muted={call.micMuted} size={14} />
            </button>

            <button
              type="button"
              onClick={handleToggleAudioWithSound}
              title={
                call.audioMuted ? "Ativar saída de áudio" : "Silenciar áudio (e microfone)"
              }
              aria-label={
                call.audioMuted ? "Ativar saída de áudio" : "Silenciar áudio (e microfone)"
              }
              style={{
                width: 30,
                height: 30,
                borderRadius: 10,
                border: `1px solid ${call.audioMuted ? "rgba(248, 113, 113, 0.45)" : THEME.border}`,
                background: call.audioMuted ? "rgba(220, 38, 38, 0.16)" : THEME.surfaceBg,
                color: call.audioMuted ? "#f87171" : THEME.text,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <HeadphonesIcon muted={call.audioMuted} size={14} />
            </button>

            {viewMode === "server" && isInVoiceChannel && !isTemporarilyBanned && (
              <>
                <button
                  type="button"
                  onClick={() => void call.toggleCamera()}
                  title={call.cameraEnabled ? "Desativar câmera" : "Ativar câmera"}
                  aria-label={call.cameraEnabled ? "Desativar câmera" : "Ativar câmera"}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 10,
                    border: `1px solid ${
                      call.cameraEnabled ? "rgba(248, 113, 113, 0.45)" : THEME.border
                    }`,
                    background: call.cameraEnabled ? "rgba(220, 38, 38, 0.16)" : THEME.surfaceBg,
                    color: call.cameraEnabled ? "#f87171" : THEME.text,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <CameraIcon disabled={call.cameraEnabled} size={14} />
                </button>

                <button
                  type="button"
                  onClick={() => setIsScreenShareMenuOpen((prev) => !prev)}
                  title={
                    call.screenSharing
                      ? "Configurar ou encerrar compartilhamento de tela"
                      : "Compartilhar Tela"
                  }
                  aria-label={
                    call.screenSharing
                      ? "Configurar ou encerrar compartilhamento de tela"
                      : "Compartilhar Tela"
                  }
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 10,
                    border: `1px solid ${
                      call.screenSharing
                        ? "rgba(74, 222, 128, 0.5)"
                        : isScreenShareMenuOpen
                          ? THEME.greenPrimary
                          : THEME.border
                    }`,
                    background: call.screenSharing ? THEME.greenSoft : THEME.surfaceBg,
                    color: call.screenSharing ? THEME.accentInfo : THEME.text,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <ScreenShareIcon sharing={false} size={14} />
                </button>

                <button
                  type="button"
                  onClick={handleLeaveActiveCall}
                  title="Desligar do canal de voz"
                  aria-label="Desligar do canal de voz"
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 10,
                    border: "none",
                    background: THEME.danger,
                    color: "#fff",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <PhoneHangupIcon size={14} />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => openSettingsModal("media")}
              title="Configurações"
              aria-label="Configurações"
              style={{
                width: 30,
                height: 30,
                borderRadius: 10,
                border: `1px solid ${THEME.border}`,
                background: THEME.surfaceBg,
                color: THEME.text,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <SettingsGearIcon size={14} />
            </button>
          </div>
        </div>
      </aside>

      {/* Seletor de Tela / Janela no Desktop */}
      {isScreenPickerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={handleCancelDesktopScreenPicker}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.78)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 90,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 740,
              maxHeight: "86dvh",
              background: THEME.sidebarBg,
              border: `1px solid ${THEME.border}`,
              borderRadius: 12,
              padding: 20,
              display: "flex",
              flexDirection: "column",
              gap: 14,
              overflow: "hidden",
              boxShadow: "0 18px 44px rgba(0, 0, 0, 0.7)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                  Escolha o que compartilhar
                </h2>
                <p style={{ margin: "4px 0 0", fontSize: 12, color: THEME.textMuted }}>
                  Selecione uma tela inteira ou uma janela aberta no Windows.
                </p>
              </div>
              <button
                type="button"
                onClick={handleCancelDesktopScreenPicker}
                style={{
                  background: THEME.surfaceBg,
                  color: THEME.text,
                  border: `1px solid ${THEME.border}`,
                  borderRadius: 10,
                  padding: "6px 12px",
                  fontSize: 12,
                  cursor: "pointer",
                }}
              >
                Cancelar
              </button>
            </div>

            <div
              style={{
                flex: 1,
                overflowY: "auto",
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))",
                gap: 12,
                paddingRight: 4,
              }}
            >
              {loadingScreenSources ? (
                <div style={{ fontSize: 13, color: THEME.textMuted }}>
                  Carregando telas e janelas...
                </div>
              ) : screenSources.length === 0 ? (
                <div style={{ fontSize: 13, color: THEME.textMuted }}>
                  Nenhuma tela ou janela encontrada.
                </div>
              ) : (
                screenSources.map((src) => (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() => void handleConfirmDesktopScreenSource(src.id)}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                      padding: 10,
                      borderRadius: 8,
                      border: `1px solid ${THEME.border}`,
                      background: THEME.railBg,
                      color: THEME.text,
                      cursor: "pointer",
                      textAlign: "left",
                    }}
                  >
                    <div
                      style={{
                        width: "100%",
                        aspectRatio: "16 / 9",
                        borderRadius: 10,
                        overflow: "hidden",
                        background: "#050709",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        border: `1px solid ${THEME.border}`,
                      }}
                    >
                      {src.thumbnailDataUrl ? (
                        <img
                          src={src.thumbnailDataUrl}
                          alt={src.name}
                          style={{
                            width: "100%",
                            height: "100%",
                            objectFit: "contain",
                            display: "block",
                          }}
                        />
                      ) : (
                        <span style={{ fontSize: 11, color: THEME.textMuted }}>
                          {src.kind === "screen" ? "Tela" : "Janela"}
                        </span>
                      )}
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      {src.appIconDataUrl && (
                        <img
                          src={src.appIconDataUrl}
                          alt=""
                          style={{ width: 14, height: 14, flexShrink: 0, objectFit: "contain" }}
                        />
                      )}
                      <span
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {src.name}
                      </span>
                    </div>

                    <span style={{ fontSize: 10, color: THEME.accentInfo, fontWeight: 600 }}>
                      {src.kind === "screen" ? "TELA INTEIRA" : "JANELA"}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Caixa de Diálogo de Banimento Temporário */}
      {tempBanDialogServerId && dialogTempBan && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setTempBanDialogServerId(null)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.75)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 85,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 420,
              background: THEME.sidebarBg,
              border: `1px solid ${THEME.danger}`,
              borderRadius: 12,
              padding: 22,
              display: "flex",
              flexDirection: "column",
              gap: 12,
              boxShadow: "0 16px 40px rgba(0, 0, 0, 0.65)",
            }}
          >
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#f87171" }}>
              Banimento temporário
            </h2>
            <p style={{ margin: 0, fontSize: 13, color: THEME.text, lineHeight: 1.5 }}>
              Você está banido temporariamente deste servidor e não pode interagir com nenhum canal
              até o fim do prazo.
            </p>

            <div
              style={{
                background: THEME.railBg,
                border: `1px solid ${THEME.border}`,
                borderRadius: 8,
                padding: 12,
                display: "flex",
                flexDirection: "column",
                gap: 6,
                fontSize: 13,
              }}
            >
              <div>
                <span style={{ color: THEME.textMuted }}>Tempo restante: </span>
                <strong style={{ color: THEME.accentInfo }}>
                  {formatRemainingDuration(dialogTempBan.expiresAt, nowTick)}
                </strong>
              </div>
              <div>
                <span style={{ color: THEME.textMuted }}>Motivo: </span>
                <span>{dialogTempBan.reason || "Não informado"}</span>
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 4 }}>
              <button
                type="button"
                onClick={() => setTempBanDialogServerId(null)}
                style={{
                  padding: "8px 16px",
                  borderRadius: 10,
                  border: "none",
                  background: THEME.surfaceBg,
                  color: THEME.text,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Entendi
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Menu de Contexto de Canais */}
      {channelContextMenu && canManageChannels && (
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          style={{
            position: "fixed",
            top: channelContextMenu.y,
            left: channelContextMenu.x,
            width: 190,
            background: THEME.sidebarBg,
            border: `1px solid ${THEME.border}`,
            borderRadius: 8,
            padding: 6,
            boxShadow: "0 12px 28px rgba(0, 0, 0, 0.65)",
            display: "flex",
            flexDirection: "column",
            gap: 4,
            zIndex: 82,
          }}
        >
          <button
            type="button"
            onClick={() => {
              setEditingChannelTarget(channelContextMenu.channel);
              setEditingChannelName(channelContextMenu.channel.name);
              setChannelContextMenu(null);
            }}
            style={{
              width: "100%",
              padding: "7px 10px",
              borderRadius: 10,
              border: "none",
              background: THEME.surfaceBg,
              color: THEME.text,
              fontSize: 12,
              fontWeight: 600,
              cursor: "pointer",
              textAlign: "left",
            }}
          >
            Editar canal
          </button>
          <button
            type="button"
            onClick={() => void handleDeleteChannelFromMenu(channelContextMenu.channel)}
            style={{
              width: "100%",
              padding: "7px 10px",
              borderRadius: 10,
              border: "none",
              background: THEME.danger,
              color: "#fff",
              fontSize: 12,
              fontWeight: 600,
              cursor: "pointer",
              textAlign: "left",
            }}
          >
            Excluir canal
          </button>
        </div>
      )}

      {/* Menu de Contexto de Membros do Servidor */}
      {memberContextMenu && !isTemporarilyBanned && (
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          style={{
            position: "fixed",
            top: memberContextMenu.y,
            left: memberContextMenu.x,
            width: 220,
            background: THEME.sidebarBg,
            border: `1px solid ${THEME.border}`,
            borderRadius: 8,
            padding: 8,
            boxShadow: "0 12px 28px rgba(0, 0, 0, 0.65)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
            zIndex: 82,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, color: THEME.accentInfo, padding: "0 2px" }}>
            {memberContextMenu.member.display_name || memberContextMenu.member.username}
          </div>

          {isServerOwner && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ fontSize: 10, color: THEME.textMuted }}>Delegar cargo</div>
              {(
                [
                  { role: "admin", label: "Admin" },
                  { role: "moderator", label: "Moderador" },
                  { role: "member", label: "Membro" },
                ] as const
              ).map((item) => {
                const isCurrent = memberContextMenu.member.role === item.role;
                return (
                  <button
                    key={item.role}
                    type="button"
                    disabled={isCurrent}
                    onClick={() => void handleDelegateMemberRole(memberContextMenu.member, item.role)}
                    style={{
                      width: "100%",
                      padding: "6px 8px",
                      borderRadius: 10,
                      border: `1px solid ${isCurrent ? THEME.greenPrimary : THEME.border}`,
                      background: isCurrent ? THEME.greenSoft : THEME.surfaceBg,
                      color: isCurrent ? THEME.accentInfo : THEME.text,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: isCurrent ? "default" : "pointer",
                      textAlign: "left",
                    }}
                  >
                    {item.label} {isCurrent ? "✓" : ""}
                  </button>
                );
              })}
            </div>
          )}

          {canManageServer &&
            !(myServerRole === "admin" && memberContextMenu.member.role === "admin") && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <button
                  type="button"
                  onClick={() => {
                    setBanModal({
                      member: memberContextMenu.member,
                      mode: "temp",
                      durationMinutes: 60,
                      reason: "",
                    });
                    setMemberContextMenu(null);
                  }}
                  style={{
                    width: "100%",
                    padding: "7px 10px",
                    borderRadius: 10,
                    border: `1px solid ${THEME.border}`,
                    background: THEME.surfaceBg,
                    color: THEME.text,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  Banimento temporário
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBanModal({
                      member: memberContextMenu.member,
                      mode: "perm",
                      durationMinutes: 0,
                      reason: "",
                    });
                    setMemberContextMenu(null);
                  }}
                  style={{
                    width: "100%",
                    padding: "7px 10px",
                    borderRadius: 10,
                    border: "none",
                    background: THEME.danger,
                    color: "#fff",
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  Banimento permanente
                </button>
              </div>
            )}
        </div>
      )}

      {/* Menu de Contexto de Compartilhamento de Tela */}
      {isScreenShareMenuOpen && (
        <div
          role="menu"
          style={{
            position: "fixed",
            bottom: 58,
            left: isNarrow ? 64 : 84,
            width: 262,
            background: THEME.sidebarBg,
            border: `1px solid ${THEME.border}`,
            borderRadius: 10,
            padding: 12,
            boxShadow: "0 12px 28px rgba(0, 0, 0, 0.55)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
            zIndex: 65,
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 700, color: THEME.accentInfo }}>
            {call.screenSharing ? "Ajustar transmissão de tela" : "Qualidade da transmissão"}
          </div>

          <div>
            <div style={{ fontSize: 11, color: THEME.textMuted, marginBottom: 6 }}>Resolução</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
              {(["1080p", "720p", "480p"] as const).map((resOption) => {
                const active = screenShareRes === resOption;
                return (
                  <button
                    key={resOption}
                    type="button"
                    onClick={() => setScreenShareRes(resOption)}
                    style={{
                      padding: "6px 0",
                      borderRadius: 10,
                      border: `1px solid ${active ? THEME.greenPrimary : THEME.border}`,
                      background: active ? THEME.greenSoft : THEME.surfaceBg,
                      color: active ? THEME.accentInfo : THEME.text,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    {resOption}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div style={{ fontSize: 11, color: THEME.textMuted, marginBottom: 6 }}>
              Taxa de quadros (FPS)
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
              {([15, 30, 60] as const).map((fpsOption) => {
                const active = screenShareFps === fpsOption;
                return (
                  <button
                    key={fpsOption}
                    type="button"
                    onClick={() => setScreenShareFps(fpsOption)}
                    style={{
                      padding: "6px 0",
                      borderRadius: 10,
                      border: `1px solid ${active ? THEME.greenPrimary : THEME.border}`,
                      background: active ? THEME.greenSoft : THEME.surfaceBg,
                      color: active ? THEME.accentInfo : THEME.text,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    {fpsOption} FPS
                  </button>
                );
              })}
            </div>
          </div>

          {call.screenSharing && (
            <button
              type="button"
              onClick={handleStopScreenShareFromMenu}
              style={{
                width: "100%",
                padding: "7px 10px",
                borderRadius: 10,
                border: "none",
                background: THEME.danger,
                color: "#fff",
                fontSize: 11,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Encerrar compartilhamento
            </button>
          )}

          <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", marginTop: 2 }}>
            <button
              type="button"
              onClick={() => setIsScreenShareMenuOpen(false)}
              style={{
                padding: "6px 10px",
                borderRadius: 10,
                border: "none",
                background: THEME.surfaceBg,
                color: THEME.textMuted,
                fontSize: 11,
                cursor: "pointer",
              }}
            >
              Fechar
            </button>
            <button
              type="button"
              onClick={() => void handleApplyScreenShareQuality()}
              style={{
                padding: "6px 12px",
                borderRadius: 10,
                border: "none",
                background: THEME.greenPrimary,
                color: "#fff",
                fontSize: 11,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {call.screenSharing ? "Aplicar" : "Compartilhar"}
            </button>
          </div>
        </div>
      )}

      {/* Menu de Contexto dos Participantes */}
      {participantMenu && (
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          style={{
            position: "fixed",
            top: participantMenu.y,
            left: participantMenu.x,
            width: 248,
            background: THEME.sidebarBg,
            border: `1px solid ${THEME.border}`,
            borderRadius: 10,
            padding: 12,
            boxShadow: "0 14px 32px rgba(0, 0, 0, 0.65)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
            zIndex: 80,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <span
              style={{
                fontSize: 12,
                fontWeight: 700,
                color: THEME.accentInfo,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {getPeerLabel(menuTargetUserId)}
            </span>
            <button
              type="button"
              onClick={() => setParticipantMenu(null)}
              style={{
                background: "transparent",
                border: "none",
                color: THEME.textMuted,
                fontSize: 12,
                cursor: "pointer",
                padding: "0 4px",
              }}
            >
              ✕
            </button>
          </div>

          {!menuTargetIsFriend && (
            <button
              type="button"
              disabled={menuTargetAlreadySent}
              onClick={() => void handleSendFriendRequestFromMenu(menuTargetUserId)}
              style={{
                width: "100%",
                padding: "7px 10px",
                borderRadius: 10,
                border: "none",
                background: menuTargetAlreadySent ? THEME.greenDisabled : THEME.greenPrimary,
                color: "#fff",
                fontSize: 12,
                fontWeight: 600,
                cursor: menuTargetAlreadySent ? "not-allowed" : "pointer",
                textAlign: "left",
              }}
            >
              {menuTargetAlreadySent ? "Pedido enviado" : "Enviar pedido de amizade"}
            </button>
          )}

          <div
            style={{
              background: THEME.railBg,
              border: `1px solid ${THEME.border}`,
              borderRadius: 7,
              padding: 8,
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: 11, color: THEME.textMuted }}>Volume</span>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: THEME.accentInfo }}>
                  {menuTargetVolume}%
                </span>
                {menuTargetVolume !== 100 && (
                  <button
                    type="button"
                    onClick={() => handleChangePeerVolume(menuTargetUserId, 100)}
                    style={{
                      background: THEME.surfaceBg,
                      border: `1px solid ${THEME.border}`,
                      borderRadius: 8,
                      color: THEME.textMuted,
                      fontSize: 10,
                      padding: "1px 5px",
                      cursor: "pointer",
                    }}
                  >
                    100%
                  </button>
                )}
              </div>
            </div>
            <input
              type="range"
              min={0}
              max={200}
              step={1}
              value={menuTargetVolume}
              onChange={(e) => handleChangePeerVolume(menuTargetUserId, Number(e.target.value))}
              style={{ width: "100%", accentColor: THEME.greenPrimary, cursor: "pointer" }}
            />
          </div>

          {canMoveVoiceUsers && movableVoiceChannels.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ fontSize: 11, color: THEME.textMuted }}>Mover para canal de voz</div>
              {movableVoiceChannels.map((destCh) => (
                <button
                  key={destCh.id}
                  type="button"
                  onClick={() =>
                    handleMoveParticipantFromMenu(menuTargetUserId, menuTargetChannelId, destCh.id)
                  }
                  style={{
                    width: "100%",
                    padding: "6px 8px",
                    borderRadius: 10,
                    border: `1px solid ${THEME.border}`,
                    background: THEME.surfaceBg,
                    color: THEME.text,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                    textAlign: "left",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  🔊 {destCh.name}
                </button>
              ))}
            </div>
          )}

          {canKickVoiceUsers && (
            <button
              type="button"
              onClick={() => handleKickParticipantFromMenu(menuTargetUserId, menuTargetChannelId)}
              style={{
                width: "100%",
                padding: "7px 10px",
                borderRadius: 10,
                border: "none",
                background: THEME.danger,
                color: "#fff",
                fontSize: 12,
                fontWeight: 600,
                cursor: "pointer",
                textAlign: "left",
              }}
            >
              Remover do canal de voz
            </button>
          )}

          {participantActionFeedback && (
            <div style={{ fontSize: 11, color: THEME.accentInfo }}>{participantActionFeedback}</div>
          )}
        </div>
      )}

      {/* Faixa 3: Área Principal */}
      <main
        style={{
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
          height: "100dvh",
          overflow: "hidden",
        }}
      >
        <header
          style={{
            minHeight: 48,
            padding: "0 14px",
            borderBottom: `1px solid ${THEME.border}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            fontWeight: 600,
            flexShrink: 0,
          }}
        >
          <span
            style={{
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontSize: isNarrow ? 13 : 15,
            }}
          >
            {viewMode === "dm"
              ? activeDm
                ? `@ ${getDmTitle(activeDm)}`
                : "Selecione um amigo ou DM"
              : isTemporarilyBanned
                ? `${activeServer?.name} · Banimento temporário`
                : activeChannel
                  ? `${isActiveChannelVoice ? "🔊" : "#"} ${activeChannel.name} (${activeServer?.name})`
                  : "Selecione um servidor e canal"}
          </span>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {viewMode === "server" && isActiveChannelVoice && effectiveSpotlightTile && (
              <button
                type="button"
                onClick={() => setSpotlightTileKey(null)}
                style={{
                  background: THEME.surfaceBg,
                  color: THEME.accentInfo,
                  border: `1px solid ${THEME.border}`,
                  borderRadius: 10,
                  padding: "5px 9px",
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Grade normal
              </button>
            )}

            {viewMode === "dm" && activeDmId && !call.session && (
              <>
                <button
                  type="button"
                  onClick={() => void call.startCall("dm", activeDmId, false)}
                  style={{
                    background: THEME.greenPrimary,
                    color: "#fff",
                    border: "none",
                    borderRadius: 10,
                    padding: "5px 9px",
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Ligar
                </button>
                <button
                  type="button"
                  onClick={() => void call.startCall("dm", activeDmId, true)}
                  style={{
                    background: THEME.surfaceBg,
                    color: THEME.text,
                    border: `1px solid ${THEME.border}`,
                    borderRadius: 10,
                    padding: "5px 9px",
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Vídeo
                </button>
              </>
            )}

            {viewMode === "server" && activeVoiceChannelId && !isTemporarilyBanned && (
              <button
                type="button"
                onClick={() => openVoiceChatDrawer(activeVoiceChannelId)}
                title="Chat do canal de voz"
                aria-label="Chat do canal de voz"
                style={{
                  background:
                    voiceChatOpen && voiceChatChannelId === activeVoiceChannelId
                      ? THEME.greenPrimary
                      : THEME.surfaceBg,
                  color: "#fff",
                  border: `1px solid ${THEME.border}`,
                  borderRadius: 10,
                  padding: "5px 8px",
                  fontSize: 11,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  cursor: "pointer",
                }}
              >
                <ChatBubbleIcon size={12} />
                <span>Chat da voz</span>
              </button>
            )}

            {viewMode === "server" &&
              !isTemporarilyBanned &&
              activeChannel &&
              isActiveChannelVoice &&
              call.session?.targetId !== activeChannel.id && (
                <button
                  type="button"
                  onClick={() => void handleSelectVoiceChannel(activeChannel)}
                  style={{
                    background: THEME.greenPrimary,
                    color: "#fff",
                    border: "none",
                    borderRadius: 10,
                    padding: "5px 10px",
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Entrar na Voz
                </button>
              )}

            {isNarrow && !isVoiceChatReplacingMembers && (
              <button
                type="button"
                onClick={() => setShowRightPanelOnSmall((prev) => !prev)}
                style={{
                  background: showRightPanelOnSmall ? THEME.greenPrimary : THEME.surfaceBg,
                  color: "#fff",
                  border: `1px solid ${THEME.border}`,
                  borderRadius: 10,
                  padding: "4px 8px",
                  fontSize: 11,
                  cursor: "pointer",
                }}
              >
                {showRightPanelOnSmall ? "Ocultar info" : "Info"}
              </button>
            )}
          </div>
        </header>

        {call.incomingCall && !call.session && (
          <div
            style={{
              background: THEME.surfaceBg,
              borderBottom: `1px solid ${THEME.greenPrimary}`,
              padding: "10px 14px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              flexWrap: "wrap",
            }}
          >
            <div style={{ fontSize: 13 }}>
              <strong>
                {call.incomingCall.fromDisplayName ||
                  call.incomingCall.fromUsername ||
                  "Usuário"}
              </strong>{" "}
              está chamando em{" "}
              <span style={{ color: THEME.accentInfo }}>
                {call.incomingCall.withVideo ? "chamada de vídeo" : "chamada de voz"}
              </span>
              .
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                onClick={() => void call.acceptIncomingCall()}
                style={{
                  background: THEME.greenPrimary,
                  color: "#fff",
                  border: "none",
                  borderRadius: 10,
                  padding: "6px 12px",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Atender
              </button>
              <button
                type="button"
                onClick={call.declineIncomingCall}
                style={{
                  background: THEME.danger,
                  color: "#fff",
                  border: "none",
                  borderRadius: 10,
                  padding: "6px 12px",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Recusar
              </button>
            </div>
          </div>
        )}

        {call.session && !(viewMode === "server" && isActiveChannelVoice) && (
          <section
            style={{
              background: THEME.sidebarBg,
              borderBottom: `1px solid ${THEME.border}`,
              padding: 12,
              display: "flex",
              flexDirection: "column",
              gap: 10,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: THEME.accentInfo }}>
                {call.session.scope === "voice"
                  ? `Conectado ao canal de voz${activeVoiceChannel ? ` · ${activeVoiceChannel.name}` : ""}`
                  : "Em chamada direta"}
              </div>

              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={handleToggleMicWithSound}
                  style={{
                    background: call.micMuted ? THEME.danger : THEME.surfaceBg,
                    color: "#fff",
                    border: `1px solid ${THEME.border}`,
                    borderRadius: 10,
                    padding: "5px 10px",
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {call.micMuted ? "Mic: Silenciado" : "Mic: Ligado"}
                </button>
                <button
                  type="button"
                  onClick={() => void call.toggleCamera()}
                  style={{
                    background: call.cameraEnabled ? THEME.danger : THEME.surfaceBg,
                    color: "#fff",
                    border: `1px solid ${THEME.border}`,
                    borderRadius: 10,
                    padding: "5px 10px",
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {call.cameraEnabled ? "Desativar câmera" : "Ativar câmera"}
                </button>
                <button
                  type="button"
                  onClick={() => setIsScreenShareMenuOpen((prev) => !prev)}
                  style={{
                    background: call.screenSharing ? THEME.greenHover : THEME.surfaceBg,
                    color: "#fff",
                    border: `1px solid ${THEME.border}`,
                    borderRadius: 10,
                    padding: "5px 10px",
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {call.screenSharing ? "Ajustar tela" : "Compartilhar Tela"}
                </button>
                <button
                  type="button"
                  onClick={handleLeaveActiveCall}
                  style={{
                    background: THEME.danger,
                    color: "#fff",
                    border: "none",
                    borderRadius: 10,
                    padding: "5px 10px",
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Desligar
                </button>
              </div>
            </div>

            {call.callError && (
              <div style={{ fontSize: 12, color: "#f87171" }}>{call.callError}</div>
            )}

            <div
              style={{
                display: "grid",
                gridTemplateColumns:
                  uniqueRemotePeers.length + (hasLocalVideo ? 1 : 0) >= 2
                    ? "repeat(auto-fit, minmax(220px, 1fr))"
                    : "minmax(220px, 520px)",
                justifyContent: "center",
                gap: 10,
              }}
            >
              {hasLocalVideo && call.localStream && (
                <VoiceParticipantCard
                  label={getPeerLabel(me?.id || "me")}
                  avatarSrc={getAvatarForUser(me?.id, me?.avatar_url)}
                  stream={call.localStream}
                  isLocal
                  isVideo
                  speaking={Boolean(me?.id && speakingUserIds.has(me.id))}
                  badgeText={call.screenSharing ? "TELA" : "CÂMERA"}
                />
              )}

              {uniqueRemotePeers.map((peer: RemotePeerStream) => {
                const remoteHasVideo = peer.stream
                  .getVideoTracks()
                  .some((t) => t.readyState === "live" && !t.muted);
                return (
                  <VoiceParticipantCard
                    key={peer.userId}
                    label={getPeerLabel(peer.userId)}
                    avatarSrc={getAvatarForUser(peer.userId)}
                    stream={peer.stream}
                    volumePercent={peerVolumes[peer.userId] ?? 100}
                    isVideo={remoteHasVideo}
                    speaking={speakingUserIds.has(peer.userId)}
                    badgeText={remoteHasVideo ? "VÍDEO" : undefined}
                    onContextMenu={(e) =>
                      call.session?.targetId &&
                      openParticipantContextMenu(e, peer.userId, call.session.targetId)
                    }
                  />
                );
              })}
            </div>
          </section>
        )}

        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            padding: isNarrow ? 12 : 16,
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          {viewMode === "dm" ? (
            !activeDmId ? (
              <div style={{ color: THEME.textMuted }}>Escolha uma conversa direta para começar.</div>
            ) : visibleDmMessages.length === 0 ? (
              <div style={{ color: THEME.textMuted }}>Ainda não existem mensagens nesta DM.</div>
            ) : (
              visibleDmMessages.map((m) => {
                const msg = m as MessageWithMeta;
                const ownerId = msg.author_id ?? msg.sender_id;
                const isMine = ownerId === me?.id;
                const isEditing = editingMessageId === msg.id;
                const isBusy = messageActionLoadingId === msg.id;
                const editedStamp = getEditedTimestamp(msg);
                const replyInfo = extractReplyMeta(msg) || replyMetaByMessageId[msg.id] || null;
                const deliveryState = isMine
                  ? resolveDeliveryState(msg, receiptsByMessageId)
                  : "sent";

                return (
                  <div
                    key={msg.id}
                    ref={(el) => {
                      messageDomRefs.current[msg.id] = el;
                    }}
                    style={{
                      background: isMine ? THEME.mineBubble : THEME.surfaceBg,
                      border: isMine
                        ? `1px solid ${THEME.mineBubbleBorder}`
                        : `1px solid ${THEME.border}`,
                      padding: "10px 12px",
                      borderRadius: 8,
                      maxWidth: isNarrow ? "88%" : "70%",
                      alignSelf: isMine ? "flex-end" : "flex-start",
                    }}
                  >
                    {replyInfo && (
                      <button
                        type="button"
                        onClick={() => scrollToReferencedMessage(replyInfo.id)}
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "flex-start",
                          gap: 2,
                          width: "100%",
                          textAlign: "left",
                          background: "rgba(9, 12, 15, 0.45)",
                          borderLeft: `3px solid ${THEME.accentInfo}`,
                          borderTop: "none",
                          borderRight: "none",
                          borderBottom: "none",
                          borderRadius: 5,
                          padding: "5px 8px",
                          marginBottom: 6,
                          cursor: "pointer",
                        }}
                      >
                        <span style={{ fontSize: 10, fontWeight: 700, color: THEME.accentInfo }}>
                          Respondendo a {replyInfo.author}
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            color: THEME.textMuted,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            maxWidth: "100%",
                          }}
                        >
                          {replyInfo.preview}
                        </span>
                      </button>
                    )}

                    {isEditing ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 180 }}>
                        <input
                          value={editingText}
                          disabled={isBusy}
                          onChange={(e) => setEditingText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleSaveEditDm(msg.id);
                            } else if (e.key === "Escape") {
                              cancelEditMessage();
                            }
                          }}
                          autoFocus
                          style={{
                            padding: "6px 8px",
                            borderRadius: 10,
                            border: `1px solid ${THEME.greenPrimary}`,
                            background: THEME.railBg,
                            color: "#fff",
                            fontSize: 13,
                          }}
                        />
                        <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                          <button
                            type="button"
                            disabled={isBusy || !editingText.trim()}
                            onClick={() => void handleSaveEditDm(msg.id)}
                            style={{
                              padding: "3px 8px",
                              borderRadius: 8,
                              border: "none",
                              background: THEME.greenPrimary,
                              color: "#fff",
                              fontSize: 11,
                              cursor: "pointer",
                            }}
                          >
                            Salvar
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={cancelEditMessage}
                            style={{
                              padding: "3px 8px",
                              borderRadius: 8,
                              border: "none",
                              background: THEME.surfaceHover,
                              color: "#fff",
                              fontSize: 11,
                              cursor: "pointer",
                            }}
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div style={{ fontSize: 14, wordBreak: "break-word" }}>
                        {renderFormattedMessageContent(msg.content, me?.username)}
                      </div>
                    )}

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        marginTop: 6,
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 10, color: THEME.textMuted }}>
                        <span>
                          {new Date(msg.created_at).toLocaleTimeString()}
                          {editedStamp ? " · editada" : ""}
                        </span>
                        {isMine && <DeliveryReceiptBadge state={deliveryState} />}
                      </span>

                      {!isEditing && (
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => startReplyingToMessage(msg)}
                            title="Responder mensagem"
                            aria-label="Responder mensagem"
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              background: "rgba(9, 12, 15, 0.55)",
                              border: "none",
                              borderRadius: 8,
                              color: THEME.accentInfo,
                              padding: 4,
                              cursor: "pointer",
                            }}
                          >
                            <ReplyArrowIcon size={13} />
                          </button>
                          {isMine && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => startEditMessage(msg)}
                              title="Editar mensagem"
                              aria-label="Editar mensagem"
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                background: "rgba(9, 12, 15, 0.55)",
                                border: "none",
                                borderRadius: 8,
                                color: THEME.text,
                                padding: 4,
                                cursor: "pointer",
                              }}
                            >
                              <PencilIcon size={13} />
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openDeleteDialog("dm", msg, isMine)}
                            title="Excluir mensagem"
                            aria-label="Excluir mensagem"
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              background: "rgba(9, 12, 15, 0.55)",
                              border: "none",
                              borderRadius: 8,
                              color: "#f87171",
                              padding: 4,
                              cursor: "pointer",
                            }}
                          >
                            <TrashIcon size={13} />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )
          ) : isTemporarilyBanned && activeTempBan ? (
            <div
              style={{
                background: THEME.sidebarBg,
                border: `1px solid ${THEME.danger}`,
                borderRadius: 10,
                padding: 18,
                maxWidth: 460,
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ fontSize: 15, fontWeight: 700, color: "#f87171" }}>
                Acesso aos canais bloqueado (Banimento temporário)
              </div>
              <div style={{ fontSize: 13, color: THEME.textMuted, lineHeight: 1.5 }}>
                Você está banido temporariamente deste servidor e não pode interagir com nenhum
                canal.
              </div>
              <div style={{ fontSize: 13 }}>
                <span style={{ color: THEME.textMuted }}>Tempo restante: </span>
                <strong style={{ color: THEME.accentInfo }}>
                  {formatRemainingDuration(activeTempBan.expiresAt, nowTick)}
                </strong>
              </div>
              <div style={{ fontSize: 13 }}>
                <span style={{ color: THEME.textMuted }}>Motivo: </span>
                <span>{activeTempBan.reason || "Não informado"}</span>
              </div>
            </div>
          ) : isActiveChannelVoice ? (
            <div
              style={{
                flex: 1,
                width: "100%",
                maxWidth: 1180,
                margin: "0 auto",
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
                gap: 12,
              }}
            >
              {effectiveSpotlightTile ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <VoiceParticipantCard
                    key={effectiveSpotlightTile.key}
                    label={effectiveSpotlightTile.label}
                    avatarSrc={getAvatarForUser(effectiveSpotlightTile.userId)}
                    stream={effectiveSpotlightTile.stream}
                    volumePercent={peerVolumes[effectiveSpotlightTile.userId] ?? 100}
                    isLocal={effectiveSpotlightTile.isLocal}
                    isVideo={effectiveSpotlightTile.isVideo}
                    speaking={speakingUserIds.has(effectiveSpotlightTile.userId)}
                    spotlight
                    badgeText={effectiveSpotlightTile.badgeText}
                    onClick={() => setSpotlightTileKey(null)}
                    onContextMenu={(e) =>
                      !effectiveSpotlightTile.isLocal &&
                      activeVoiceChannelId &&
                      openParticipantContextMenu(
                        e,
                        effectiveSpotlightTile.userId,
                        activeVoiceChannelId
                      )
                    }
                  />

                  {secondaryTiles.length > 0 && (
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: `repeat(${Math.min(
                          secondaryTiles.length,
                          4
                        )}, minmax(160px, 1fr))`,
                        gap: 10,
                      }}
                    >
                      {secondaryTiles.map((tile) => (
                        <VoiceParticipantCard
                          key={tile.key}
                          label={tile.label}
                          avatarSrc={getAvatarForUser(tile.userId)}
                          stream={tile.stream}
                          volumePercent={peerVolumes[tile.userId] ?? 100}
                          isLocal={tile.isLocal}
                          isVideo={tile.isVideo}
                          speaking={speakingUserIds.has(tile.userId)}
                          badgeText={tile.badgeText}
                          onClick={() => setSpotlightTileKey(tile.key)}
                          onContextMenu={(e) =>
                            !tile.isLocal &&
                            activeVoiceChannelId &&
                            openParticipantContextMenu(e, tile.userId, activeVoiceChannelId)
                          }
                        />
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns:
                      voiceStageTiles.length >= 5
                        ? "repeat(3, minmax(220px, 1fr))"
                        : voiceStageTiles.length >= 3
                          ? "repeat(2, minmax(260px, 1fr))"
                          : voiceStageTiles.length === 2
                            ? "repeat(2, minmax(260px, 1fr))"
                            : "minmax(300px, 760px)",
                    justifyContent: "center",
                    gap: 14,
                  }}
                >
                  {voiceStageTiles.map((tile) => (
                    <VoiceParticipantCard
                      key={tile.key}
                      label={tile.label}
                      avatarSrc={getAvatarForUser(tile.userId)}
                      stream={tile.stream}
                      volumePercent={peerVolumes[tile.userId] ?? 100}
                      isLocal={tile.isLocal}
                      isVideo={tile.isVideo}
                      speaking={speakingUserIds.has(tile.userId)}
                      badgeText={tile.badgeText}
                      onClick={() => setSpotlightTileKey(tile.key)}
                      onContextMenu={(e) =>
                        !tile.isLocal &&
                        activeVoiceChannelId &&
                        openParticipantContextMenu(e, tile.userId, activeVoiceChannelId)
                      }
                    />
                  ))}
                </div>
              )}

              <div
                style={{
                  display: "flex",
                  gap: 8,
                  justifyContent: "center",
                  flexWrap: "wrap",
                  marginTop: 8,
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setIsAddingMember(true);
                    setServerFeedback("");
                  }}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "7px 12px",
                    borderRadius: 10,
                    border: `1px solid ${THEME.border}`,
                    background: THEME.surfaceBg,
                    color: THEME.text,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  <InviteUserIcon size={13} />
                  <span>Convidar para voz</span>
                </button>

                {isConnectedToActiveVoiceChannel && (
                  <button
                    type="button"
                    onClick={() => void call.toggleCamera()}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "7px 12px",
                      borderRadius: 10,
                      border: `1px solid ${
                        call.cameraEnabled ? "rgba(248, 113, 113, 0.45)" : THEME.border
                      }`,
                      background: call.cameraEnabled ? "rgba(220, 38, 38, 0.16)" : THEME.surfaceBg,
                      color: call.cameraEnabled ? "#f87171" : THEME.text,
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    <CameraIcon disabled={call.cameraEnabled} size={13} />
                    <span>{call.cameraEnabled ? "Desativar câmera" : "Ativar câmera"}</span>
                  </button>
                )}
              </div>
            </div>
          ) : !activeChannelId ? (
            <div style={{ color: THEME.textMuted }}>
              Crie ou entre em um servidor e selecione um canal.
            </div>
          ) : visibleChannelMessages.length === 0 ? (
            <div style={{ color: THEME.textMuted }}>
              Ainda não existem mensagens em #{activeChannel?.name}.
            </div>
          ) : (
            visibleChannelMessages.map((m) => {
              const msg = m as MessageWithMeta;
              const ownerId = msg.author_id ?? msg.sender_id;
              const isMine = ownerId === me?.id;
              const isEditing = editingMessageId === msg.id;
              const isBusy = messageActionLoadingId === msg.id;
              const editedStamp = getEditedTimestamp(msg);
              const replyInfo = extractReplyMeta(msg) || replyMetaByMessageId[msg.id] || null;
              const deliveryState = isMine
                ? resolveDeliveryState(msg, receiptsByMessageId)
                : "sent";

              return (
                <div
                  key={msg.id}
                  ref={(el) => {
                    messageDomRefs.current[msg.id] = el;
                  }}
                  style={{
                    background: isMine ? THEME.mineBubble : THEME.surfaceBg,
                    border: isMine
                      ? `1px solid ${THEME.mineBubbleBorder}`
                      : `1px solid ${THEME.border}`,
                    padding: "10px 12px",
                    borderRadius: 8,
                    maxWidth: isNarrow ? "88%" : "70%",
                    alignSelf: isMine ? "flex-end" : "flex-start",
                  }}
                >
                  {replyInfo && (
                    <button
                      type="button"
                      onClick={() => scrollToReferencedMessage(replyInfo.id)}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        gap: 2,
                        width: "100%",
                        textAlign: "left",
                        background: "rgba(9, 12, 15, 0.45)",
                        borderLeft: `3px solid ${THEME.accentInfo}`,
                        borderTop: "none",
                        borderRight: "none",
                        borderBottom: "none",
                        borderRadius: 5,
                        padding: "5px 8px",
                        marginBottom: 6,
                        cursor: "pointer",
                      }}
                    >
                      <span style={{ fontSize: 10, fontWeight: 700, color: THEME.accentInfo }}>
                        Respondendo a {replyInfo.author}
                      </span>
                      <span
                        style={{
                          fontSize: 11,
                          color: THEME.textMuted,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          maxWidth: "100%",
                        }}
                      >
                        {replyInfo.preview}
                      </span>
                    </button>
                  )}

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      fontSize: 11,
                      fontWeight: 700,
                      color: THEME.accentInfo,
                      marginBottom: 4,
                    }}
                  >
                    <AvatarBadge
                      src={getAvatarForUser(ownerId)}
                      label={msg.author_display_name || msg.author_username || "Usuário"}
                      size={18}
                    />
                    <span>
                      {msg.author_display_name} (@{msg.author_username})
                    </span>
                  </div>

                  {isEditing ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 180 }}>
                      <input
                        value={editingText}
                        disabled={isBusy}
                        onChange={(e) => setEditingText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleSaveEditChannel(msg.id);
                          } else if (e.key === "Escape") {
                            cancelEditMessage();
                          }
                        }}
                        autoFocus
                        style={{
                          padding: "6px 8px",
                          borderRadius: 10,
                          border: `1px solid ${THEME.greenPrimary}`,
                          background: THEME.railBg,
                          color: "#fff",
                          fontSize: 13,
                        }}
                      />
                      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          disabled={isBusy || !editingText.trim()}
                          onClick={() => void handleSaveEditChannel(msg.id)}
                          style={{
                            padding: "3px 8px",
                            borderRadius: 8,
                            border: "none",
                            background: THEME.greenPrimary,
                            color: "#fff",
                            fontSize: 11,
                            cursor: "pointer",
                          }}
                        >
                          Salvar
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={cancelEditMessage}
                          style={{
                            padding: "3px 8px",
                            borderRadius: 8,
                            border: "none",
                            background: THEME.surfaceHover,
                            color: "#fff",
                            fontSize: 11,
                            cursor: "pointer",
                          }}
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ fontSize: 14, wordBreak: "break-word" }}>
                      {renderFormattedMessageContent(msg.content, me?.username)}
                    </div>
                  )}

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      marginTop: 6,
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 10, color: THEME.textMuted }}>
                      <span>
                        {new Date(msg.created_at).toLocaleTimeString()}
                        {editedStamp ? " · editada" : ""}
                      </span>
                      {isMine && <DeliveryReceiptBadge state={deliveryState} />}
                    </span>

                    {!isEditing && (
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => startReplyingToMessage(msg)}
                          title="Responder mensagem"
                          aria-label="Responder mensagem"
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            background: "rgba(9, 12, 15, 0.55)",
                            border: "none",
                            borderRadius: 8,
                            color: THEME.accentInfo,
                            padding: 4,
                            cursor: "pointer",
                          }}
                        >
                          <ReplyArrowIcon size={13} />
                        </button>
                        {isMine && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => startEditMessage(msg)}
                            title="Editar mensagem"
                            aria-label="Editar mensagem"
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              background: "rgba(9, 12, 15, 0.55)",
                              border: "none",
                              borderRadius: 8,
                              color: THEME.text,
                              padding: 4,
                              cursor: "pointer",
                            }}
                          >
                            <PencilIcon size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openDeleteDialog("channel", msg, isMine)}
                          title="Excluir mensagem"
                          aria-label="Excluir mensagem"
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            background: "rgba(9, 12, 15, 0.55)",
                            border: "none",
                            borderRadius: 8,
                            color: "#f87171",
                            padding: 4,
                            cursor: "pointer",
                          }}
                        >
                          <TrashIcon size={13} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
          <div ref={messagesEndRef} />
        </div>

        {showMainComposer && (
          <div
            style={{
              position: "relative",
              borderTop: `1px solid ${THEME.border}`,
              background: THEME.mainBg,
              flexShrink: 0,
            }}
          >
            {mentionQuery !== null && mentionCandidates.length > 0 && (
              <div
                role="listbox"
                style={{
                  position: "absolute",
                  bottom: "100%",
                  left: isNarrow ? 10 : 12,
                  right: isNarrow ? 10 : 12,
                  maxWidth: 420,
                  marginBottom: 6,
                  background: THEME.sidebarBg,
                  border: `1px solid ${THEME.border}`,
                  borderRadius: 8,
                  padding: 6,
                  boxShadow: "0 12px 28px rgba(0, 0, 0, 0.65)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                  maxHeight: 210,
                  overflowY: "auto",
                  zIndex: 40,
                }}
              >
                {mentionCandidates.map((cand, idx) => {
                  const active = idx === mentionActiveIndex;
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() => handleSelectMention(cand.handle)}
                      onMouseEnter={() => setMentionActiveIndex(idx)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        width: "100%",
                        padding: "7px 9px",
                        borderRadius: 10,
                        border: "none",
                        background: active ? THEME.greenSoft : "transparent",
                        color: cand.isAll ? "#fde047" : THEME.text,
                        cursor: "pointer",
                        textAlign: "left",
                        fontSize: 12,
                      }}
                    >
                      <span
                        style={{
                          fontWeight: 700,
                          color: cand.isAll ? "#fde047" : THEME.accentInfo,
                        }}
                      >
                        @{cand.handle}
                      </span>
                      <span
                        style={{
                          color: THEME.textMuted,
                          fontSize: 11,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {cand.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {replyingTo && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "7px 14px",
                  background: THEME.sidebarBg,
                  borderBottom: `1px solid ${THEME.border}`,
                  fontSize: 12,
                }}
              >
                <div style={{ minWidth: 0, overflow: "hidden" }}>
                  <span style={{ color: THEME.accentInfo, fontWeight: 700 }}>
                    Respondendo a {replyingTo.author}:{" "}
                  </span>
                  <span
                    style={{
                      color: THEME.textMuted,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {replyingTo.preview}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setReplyingTo(null)}
                  title="Cancelar resposta"
                  aria-label="Cancelar resposta"
                  style={{
                    background: THEME.surfaceBg,
                    color: THEME.textMuted,
                    border: `1px solid ${THEME.border}`,
                    borderRadius: 5,
                    padding: "2px 7px",
                    fontSize: 11,
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  ✕
                </button>
              </div>
            )}

            <form
              onSubmit={handleSendMessage}
              style={{
                padding: isNarrow ? 10 : 12,
                display: "flex",
                gap: 8,
                flexShrink: 0,
                minWidth: 0,
              }}
            >
              <input
                ref={mainInputRef}
                value={draft}
                onChange={(e) => updateDraftAndMentions(e.target.value, e.currentTarget.selectionStart)}
                onKeyDown={(e) => {
                  if (mentionQuery !== null && mentionCandidates.length > 0) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setMentionActiveIndex((prev) => (prev + 1) % mentionCandidates.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setMentionActiveIndex(
                        (prev) => (prev - 1 + mentionCandidates.length) % mentionCandidates.length
                      );
                      return;
                    }
                    if (e.key === "Enter" || e.key === "Tab") {
                      e.preventDefault();
                      const chosen = mentionCandidates[mentionActiveIndex] || mentionCandidates[0];
                      if (chosen) handleSelectMention(chosen.handle);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setMentionQuery(null);
                      setMentionStartIndex(null);
                      return;
                    }
                  }
                  if (e.key === "Escape" && replyingTo) {
                    setReplyingTo(null);
                  }
                }}
                disabled={!canSend}
                placeholder={
                  isTemporarilyBanned
                    ? "Interação bloqueada durante o banimento temporário"
                    : canSend
                      ? viewMode === "dm"
                        ? "Enviar mensagem direta (use @usuario)..."
                        : `Enviar mensagem em #${activeChannel?.name || "canal"} (use @usuario ou @todos)...`
                      : "Selecione uma conversa ou canal primeiro"
                }
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: "10px 14px",
                  borderRadius: 8,
                  border: `1px solid ${THEME.border}`,
                  background: THEME.surfaceBg,
                  color: "#fff",
                  fontSize: 14,
                }}
              />
              <button
                type="submit"
                disabled={!canSend || !draft.trim()}
                style={{
                  flexShrink: 0,
                  padding: isNarrow ? "0 14px" : "0 18px",
                  borderRadius: 8,
                  border: "none",
                  background: !canSend || !draft.trim() ? THEME.greenDisabled : THEME.greenPrimary,
                  color: "#fff",
                  fontWeight: 600,
                  cursor: !canSend || !draft.trim() ? "not-allowed" : "pointer",
                }}
              >
                Enviar
              </button>
            </form>
          </div>
        )}
      </main>

      {/* Faixa 4: Chat do Canal de Voz ou Membros/Participantes */}
      {showRightColumn && (
        <aside
          style={{
            minWidth: 0,
            height: "100dvh",
            background: THEME.sidebarBg,
            borderLeft: `1px solid ${THEME.border}`,
            padding: isVoiceChatReplacingMembers ? 0 : isNarrow ? 10 : 14,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}
        >
          {isVoiceChatReplacingMembers && voiceChatChannelId ? (
            <>
              <div
                style={{
                  minHeight: 48,
                  padding: "0 12px",
                  borderBottom: `1px solid ${THEME.border}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexShrink: 0,
                }}
              >
                <span
                  style={{
                    fontSize: 13,
                    fontWeight: 700,
                    color: THEME.accentInfo,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  💬{" "}
                  {activeServer?.channels?.find((c) => c.id === voiceChatChannelId)?.name ||
                    "Chat da voz"}
                </span>
                <button
                  type="button"
                  onClick={() => setVoiceChatOpen(false)}
                  style={{
                    flexShrink: 0,
                    background: THEME.surfaceBg,
                    color: THEME.textMuted,
                    border: `1px solid ${THEME.border}`,
                    borderRadius: 5,
                    padding: "3px 8px",
                    fontSize: 11,
                    cursor: "pointer",
                  }}
                >
                  Fechar
                </button>
              </div>

              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: "auto",
                  padding: 12,
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                {voiceChatMessages.length === 0 ? (
                  <div style={{ fontSize: 12, color: THEME.textMuted }}>
                    Ainda não existem mensagens neste canal de voz.
                  </div>
                ) : (
                  voiceChatMessages.map((m) => (
                    <div
                      key={m.id}
                      style={{
                        background: THEME.railBg,
                        border: `1px solid ${THEME.border}`,
                        borderRadius: 7,
                        padding: "8px 10px",
                        fontSize: 12,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          fontWeight: 700,
                          color: THEME.accentInfo,
                          marginBottom: 3,
                        }}
                      >
                        <AvatarBadge
                          src={getAvatarForUser(m.author_id || m.sender_id)}
                          label={m.author_display_name || m.author_username || "Usuário"}
                          size={16}
                        />
                        <span>{m.author_display_name || m.author_username}</span>
                      </div>
                      <div style={{ color: THEME.text, wordBreak: "break-word" }}>
                        {renderFormattedMessageContent(m.content, me?.username)}
                      </div>
                    </div>
                  ))
                )}
                <div ref={voiceChatEndRef} />
              </div>

              <form
                onSubmit={handleSendVoiceDrawerMessage}
                style={{
                  padding: 10,
                  borderTop: `1px solid ${THEME.border}`,
                  display: "flex",
                  gap: 6,
                  flexShrink: 0,
                }}
              >
                <input
                  value={voiceChatDraft}
                  onChange={(e) => setVoiceChatDraft(e.target.value)}
                  placeholder="Mensagem no canal de voz..."
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: "8px 10px",
                    borderRadius: 10,
                    border: `1px solid ${THEME.border}`,
                    background: THEME.railBg,
                    color: "#fff",
                    fontSize: 12,
                  }}
                />
                <button
                  type="submit"
                  disabled={!voiceChatDraft.trim()}
                  style={{
                    flexShrink: 0,
                    padding: "8px 12px",
                    borderRadius: 10,
                    border: "none",
                    background: !voiceChatDraft.trim() ? THEME.greenDisabled : THEME.greenPrimary,
                    color: "#fff",
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: !voiceChatDraft.trim() ? "not-allowed" : "pointer",
                  }}
                >
                  Enviar
                </button>
              </form>
            </>
          ) : (
            <div style={{ overflowY: "auto", overflowX: "hidden", height: "100%" }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: THEME.textMuted, marginBottom: 10 }}>
                {viewMode === "dm" ? "PARTICIPANTES" : "SOBRE O CANAL E MEMBROS"}
              </div>
              {viewMode === "dm" ? (
                !activeDm ? (
                  <div style={{ fontSize: 13, color: THEME.textMuted }}>Nenhuma DM selecionada.</div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {otherParticipants.map((p) => (
                      <div
                        key={p.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          fontSize: 13,
                          minWidth: 0,
                        }}
                      >
                        <AvatarBadge
                          src={getAvatarForUser(p.id, p.avatar_url)}
                          label={p.displayName || p.display_name || p.username}
                          size={28}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontWeight: 600,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            {p.displayName || p.display_name || p.username}
                          </div>
                          <div
                            style={{
                              fontSize: 11,
                              color: THEME.textMuted,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            @{p.username}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : isTemporarilyBanned ? (
                <div style={{ fontSize: 12, color: THEME.textMuted }}>
                  Canais e membros bloqueados durante o banimento temporário.
                </div>
              ) : activeChannel ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div style={{ fontSize: 13, color: THEME.text, wordBreak: "break-word" }}>
                    <div>
                      Canal de {isActiveChannelVoice ? "voz" : "texto"}: {activeChannel.name}
                    </div>
                    <div style={{ fontSize: 12, color: THEME.textMuted, marginTop: 4 }}>
                      Servidor: {activeServer?.name}
                    </div>
                  </div>

                  <div>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        color: THEME.textMuted,
                        marginBottom: 8,
                      }}
                    >
                      MEMBROS ({serverMembers.length})
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {(Array.isArray(serverMembers) ? serverMembers : [])
                        .filter(Boolean)
                        .map((member) => {
                          const isOnline = member.status === "online";
                          const isSpeaking = speakingUserIds.has(member.id);
                          const canModerateMember =
                            canManageServer &&
                            !(myServerRole === "admin" && member.role === "admin");
                          const canOpenMemberMenu =
                            member.id !== me?.id &&
                            member.role !== "owner" &&
                            (isServerOwner || canModerateMember);

                          return (
                            <div
                              key={member.id}
                              onContextMenu={(e) => openMemberMenu(e, member)}
                              style={{
                                background: THEME.railBg,
                                padding: "7px 9px",
                                borderRadius: 10,
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "center",
                                gap: 6,
                                fontSize: 12,
                                cursor: canOpenMemberMenu ? "context-menu" : "default",
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 8,
                                  minWidth: 0,
                                }}
                              >
                                <AvatarBadge
                                  src={getAvatarForUser(member.id, member.avatar_url)}
                                  label={member.display_name || member.username}
                                  size={26}
                                  speaking={isSpeaking}
                                />
                                <div style={{ minWidth: 0 }}>
                                  <div
                                    style={{
                                      fontWeight: 600,
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                    }}
                                  >
                                    {member.display_name}{" "}
                                    {member.role === "owner" && (
                                      <span style={{ fontSize: 10, color: "#f59e0b" }}>· dono</span>
                                    )}
                                    {member.role === "admin" && (
                                      <span style={{ fontSize: 10, color: "#60a5fa" }}>· admin</span>
                                    )}
                                    {member.role === "moderator" && (
                                      <span style={{ fontSize: 10, color: THEME.accentInfo }}>
                                        · mod
                                      </span>
                                    )}
                                  </div>
                                  <div
                                    style={{
                                      fontSize: 11,
                                      color: THEME.textMuted,
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                    }}
                                  >
                                    @{member.username}
                                  </div>
                                </div>
                              </div>
                              <span
                                style={{
                                  flexShrink: 0,
                                  fontSize: 11,
                                  fontWeight: 600,
                                  color: isOnline ? THEME.accentInfo : THEME.textMuted,
                                }}
                              >
                                {isOnline ? "online" : member.status}
                              </span>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 13, color: THEME.textMuted }}>Nenhum canal ativo.</div>
              )}
            </div>
          )}
        </aside>
      )}

      {/* Modal de Renomear Canal */}
      {editingChannelTarget && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setEditingChannelTarget(null)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.65)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 75,
          }}
        >
          <form
            onSubmit={handleConfirmRenameChannel}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 360,
              background: THEME.sidebarBg,
              border: `1px solid ${THEME.border}`,
              borderRadius: 10,
              padding: 20,
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Editar canal</h2>
            <input
              value={editingChannelName}
              onChange={(e) => setEditingChannelName(e.target.value)}
              autoFocus
              style={{
                width: "100%",
                padding: "9px 11px",
                borderRadius: 10,
                border: `1px solid ${THEME.border}`,
                background: THEME.railBg,
                color: "#fff",
                fontSize: 13,
                boxSizing: "border-box",
              }}
            />
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button
                type="button"
                onClick={() => setEditingChannelTarget(null)}
                style={{
                  padding: "7px 12px",
                  borderRadius: 10,
                  border: "none",
                  background: THEME.surfaceBg,
                  color: THEME.textMuted,
                  fontSize: 12,
                  cursor: "pointer",
                }}
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={editingChannelName.trim().length < 2}
                style={{
                  padding: "7px 14px",
                  borderRadius: 10,
                  border: "none",
                  background:
                    editingChannelName.trim().length < 2
                      ? THEME.greenDisabled
                      : THEME.greenPrimary,
                  color: "#fff",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Salvar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal de Banimento Temporário / Permanente */}
      {banModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => !banBusy && setBanModal(null)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.7)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 78,
          }}
        >
          <form
            onSubmit={handleConfirmBan}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 400,
              background: THEME.sidebarBg,
              border: `1px solid ${THEME.border}`,
              borderRadius: 10,
              padding: 20,
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <div>
              <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                {banModal.mode === "perm" ? "Banimento permanente" : "Banimento temporário"}
              </h2>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: THEME.textMuted }}>
                Usuário: <strong>{banModal.member.display_name || banModal.member.username}</strong> (@
                {banModal.member.username})
              </p>
            </div>

            {banModal.mode === "temp" && (
              <div>
                <label
                  style={{ display: "block", fontSize: 12, color: THEME.textMuted, marginBottom: 6 }}
                >
                  Duração do banimento
                </label>
                <select
                  value={banModal.durationMinutes}
                  onChange={(e) =>
                    setBanModal({ ...banModal, durationMinutes: Number(e.target.value) })
                  }
                  style={{
                    width: "100%",
                    padding: "9px 11px",
                    borderRadius: 10,
                    border: `1px solid ${THEME.border}`,
                    background: THEME.railBg,
                    color: "#fff",
                    fontSize: 13,
                  }}
                >
                  <option value={15}>15 minutos</option>
                  <option value={60}>1 hora</option>
                  <option value={360}>6 horas</option>
                  <option value={1440}>24 horas (1 dia)</option>
                  <option value={10080}>7 dias</option>
                </select>
              </div>
            )}

            <div>
              <label
                style={{ display: "block", fontSize: 12, color: THEME.textMuted, marginBottom: 6 }}
              >
                Motivo (opcional)
              </label>
              <input
                value={banModal.reason}
                onChange={(e) => setBanModal({ ...banModal, reason: e.target.value })}
                placeholder="Ex.: spam, violação de regras..."
                style={{
                  width: "100%",
                  padding: "9px 11px",
                  borderRadius: 10,
                  border: `1px solid ${THEME.border}`,
                  background: THEME.railBg,
                  color: "#fff",
                  fontSize: 13,
                  boxSizing: "border-box",
                }}
              />
            </div>

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 4 }}>
              <button
                type="button"
                disabled={banBusy}
                onClick={() => setBanModal(null)}
                style={{
                  padding: "8px 12px",
                  borderRadius: 10,
                  border: "none",
                  background: THEME.surfaceBg,
                  color: THEME.textMuted,
                  fontSize: 12,
                  cursor: "pointer",
                }}
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={banBusy}
                style={{
                  padding: "8px 14px",
                  borderRadius: 10,
                  border: "none",
                  background: THEME.danger,
                  color: "#fff",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: banBusy ? "not-allowed" : "pointer",
                }}
              >
                {banBusy ? "Aplicando..." : "Confirmar banimento"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal de Configurações Gerais do Servidor */}
      {isServerSettingsOpen && activeServer && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setIsServerSettingsOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.72)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 74,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 560,
              maxHeight: "86dvh",
              background: THEME.sidebarBg,
              border: `1px solid ${THEME.border}`,
              borderRadius: 12,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                padding: "16px 20px",
                borderBottom: `1px solid ${THEME.border}`,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                  Configurações do servidor
                </h2>
                <p style={{ margin: "4px 0 0", fontSize: 12, color: THEME.textMuted }}>
                  {activeServer.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsServerSettingsOpen(false)}
                style={{
                  background: THEME.surfaceBg,
                  color: THEME.text,
                  border: `1px solid ${THEME.border}`,
                  borderRadius: 10,
                  padding: "6px 12px",
                  fontSize: 12,
                  cursor: "pointer",
                }}
              >
                Fechar
              </button>
            </div>

            {canManageServer && (
              <div
                style={{
                  display: "flex",
                  gap: 8,
                  padding: "10px 20px",
                  background: THEME.railBg,
                  borderBottom: `1px solid ${THEME.border}`,
                }}
              >
                <button
                  type="button"
                  onClick={() => setServerSettingsTab("general")}
                  style={{
                    padding: "6px 12px",
                    borderRadius: 10,
                    border: "none",
                    background: serverSettingsTab === "general" ? THEME.greenPrimary : THEME.surfaceBg,
                    color: "#fff",
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Geral
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setServerSettingsTab("bans");
                    void loadServerBansList(activeServer.id);
                  }}
                  style={{
                    padding: "6px 12px",
                    borderRadius: 10,
                    border: "none",
                    background: serverSettingsTab === "bans" ? THEME.greenPrimary : THEME.surfaceBg,
                    color: "#fff",
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Banidos ({serverBans.length})
                </button>
              </div>
            )}

            <div
              style={{
                flex: 1,
                overflowY: "auto",
                padding: 20,
                display: "flex",
                flexDirection: "column",
                gap: 16,
              }}
            >
              {canManageServer && serverSettingsTab === "bans" ? (
                loadingBans ? (
                  <div style={{ fontSize: 13, color: THEME.textMuted }}>Carregando banidos...</div>
                ) : serverBans.length === 0 ? (
                  <div style={{ fontSize: 13, color: THEME.textMuted }}>
                    Nenhum usuário banido neste servidor.
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {serverBans.map((b) => (
                      <div
                        key={b.id}
                        style={{
                          background: THEME.railBg,
                          border: `1px solid ${THEME.border}`,
                          borderRadius: 8,
                          padding: "10px 12px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 600 }}>
                            {b.display_name || b.username} (@{b.username})
                          </div>
                          <div style={{ fontSize: 11, color: THEME.textMuted, marginTop: 2 }}>
                            {b.expires_at
                              ? `Temporário · até ${new Date(b.expires_at).toLocaleString()}`
                              : "Banimento permanente"}
                            {b.reason ? ` · Motivo: ${b.reason}` : ""}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleUnbanUser(b.user_id)}
                          style={{
                            flexShrink: 0,
                            padding: "6px 10px",
                            borderRadius: 10,
                            border: "none",
                            background: THEME.greenPrimary,
                            color: "#fff",
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          Desbanir
                        </button>
                      </div>
                    ))}
                  </div>
                )
              ) : (
                <>
                  {canManageServer && (
                    <form
                      onSubmit={handleSaveServerGeneral}
                      style={{ display: "flex", flexDirection: "column", gap: 14 }}
                    >
                      <div>
                        <label
                          style={{
                            display: "block",
                            fontSize: 12,
                            color: THEME.textMuted,
                            marginBottom: 6,
                          }}
                        >
                          Nome do servidor
                        </label>
                        <input
                          value={serverNameDraft}
                          onChange={(e) => setServerNameDraft(e.target.value)}
                          style={{
                            width: "100%",
                            padding: "9px 11px",
                            borderRadius: 10,
                            border: `1px solid ${THEME.border}`,
                            background: THEME.railBg,
                            color: "#fff",
                            fontSize: 13,
                            boxSizing: "border-box",
                          }}
                        />
                      </div>

                      <div>
                        <label
                          style={{
                            display: "block",
                            fontSize: 12,
                            color: THEME.textMuted,
                            marginBottom: 6,
                          }}
                        >
                          Ícone do servidor (imagem ou GIF · recorte, tamanho e posição)
                        </label>
                        <ImageCropEditor
                          initialSrc={activeServer.icon_url || ""}
                          shape="rounded"
                          onChange={({ src }) => setServerIconDraft(src || "")}
                          onError={(msg) => setServerSettingsFeedback(msg)}
                        />
                      </div>

                      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 4 }}>
                        <button
                          type="submit"
                          disabled={savingServerSettings || serverNameDraft.trim().length < 2}
                          style={{
                            padding: "8px 16px",
                            borderRadius: 10,
                            border: "none",
                            background:
                              savingServerSettings || serverNameDraft.trim().length < 2
                                ? THEME.greenDisabled
                                : THEME.greenPrimary,
                            color: "#fff",
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          {savingServerSettings ? "Aguarde..." : "Salvar alterações"}
                        </button>
                      </div>
                    </form>
                  )}

                  {serverSettingsFeedback && (
                    <div style={{ fontSize: 12, color: THEME.accentInfo }}>
                      {serverSettingsFeedback}
                    </div>
                  )}

                  <div
                    style={{
                      borderTop: `1px solid ${THEME.border}`,
                      paddingTop: 14,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                      flexWrap: "wrap",
                    }}
                  >
                    {isServerOwner ? (
                      <>
                        <div style={{ fontSize: 12, color: THEME.textMuted }}>
                          Como dono do servidor, você pode excluir este servidor permanentemente.
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteCurrentServer()}
                          style={{
                            padding: "8px 14px",
                            borderRadius: 10,
                            border: "none",
                            background: THEME.danger,
                            color: "#fff",
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          Excluir servidor
                        </button>
                      </>
                    ) : (
                      <>
                        <div style={{ fontSize: 12, color: THEME.textMuted }}>
                          Sair do servidor irá removê-lo da sua barra lateral.
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleLeaveCurrentServer()}
                          style={{
                            padding: "8px 14px",
                            borderRadius: 10,
                            border: "none",
                            background: THEME.danger,
                            color: "#fff",
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          Sair do servidor
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tela Geral de Configurações */}
      {isSettingsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-modal-title"
          onClick={closeSettingsModal}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.72)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 60,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 620,
              maxHeight: "88dvh",
              background: THEME.sidebarBg,
              border: `1px solid ${THEME.border}`,
              borderRadius: 12,
              boxShadow: "0 16px 40px rgba(0, 0, 0, 0.55)",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              boxSizing: "border-box",
            }}
          >
            <div
              style={{
                padding: "16px 20px",
                borderBottom: `1px solid ${THEME.border}`,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <div>
                <h2 id="settings-modal-title" style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                  Configurações
                </h2>
                <p style={{ margin: "4px 0 0", fontSize: 12, color: THEME.textMuted }}>
                  Gerencie seus dispositivos de áudio, câmera e seu perfil.
                </p>
              </div>
              <button
                type="button"
                onClick={closeSettingsModal}
                style={{
                  background: THEME.surfaceBg,
                  color: THEME.text,
                  border: `1px solid ${THEME.border}`,
                  borderRadius: 10,
                  padding: "6px 12px",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Fechar
              </button>
            </div>

            <div
              style={{
                display: "flex",
                gap: 8,
                padding: "10px 20px",
                background: THEME.railBg,
                borderBottom: `1px solid ${THEME.border}`,
              }}
            >
              <button
                type="button"
                onClick={() => setSettingsTab("media")}
                style={{
                  padding: "6px 12px",
                  borderRadius: 10,
                  border: "none",
                  background: settingsTab === "media" ? THEME.greenPrimary : THEME.surfaceBg,
                  color: "#fff",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Voz e Vídeo
              </button>
              <button
                type="button"
                onClick={() => {
                  stopCameraPreview();
                  setSettingsTab("profile");
                }}
                style={{
                  padding: "6px 12px",
                  borderRadius: 10,
                  border: "none",
                  background: settingsTab === "profile" ? THEME.greenPrimary : THEME.surfaceBg,
                  color: "#fff",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Perfil
              </button>
            </div>

            <div
              style={{
                flex: 1,
                overflowY: "auto",
                padding: 20,
                display: "flex",
                flexDirection: "column",
                gap: 16,
              }}
            >
              {settingsTab === "media" ? (
                <>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      flexWrap: "wrap",
                    }}
                  >
                    <span style={{ fontSize: 12, color: THEME.textMuted }}>
                      Dispositivos detectados automaticamente ao conectar ou desconectar.
                    </span>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => void mediaDevices.refreshDevices()}
                        disabled={mediaDevices.isRefreshing}
                        style={{
                          padding: "6px 10px",
                          borderRadius: 10,
                          border: `1px solid ${THEME.border}`,
                          background: THEME.surfaceBg,
                          color: THEME.text,
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        {mediaDevices.isRefreshing ? "Atualizando..." : "Atualizar lista"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void mediaDevices.requestDeviceLabelsPermission()}
                        style={{
                          padding: "6px 10px",
                          borderRadius: 10,
                          border: "none",
                          background: THEME.greenPrimary,
                          color: "#fff",
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        Permitir acesso ao mic
                      </button>
                    </div>
                  </div>

                  {mediaDevices.permissionError && (
                    <div
                      style={{
                        fontSize: 12,
                        color: "#f87171",
                        background: "rgba(220, 38, 38, 0.12)",
                        border: "1px solid rgba(248, 113, 113, 0.35)",
                        borderRadius: 8,
                        padding: 10,
                      }}
                    >
                      {mediaDevices.permissionError}
                    </div>
                  )}

                  <div
                    style={{
                      background: THEME.railBg,
                      border: `1px solid ${THEME.border}`,
                      borderRadius: 8,
                      padding: 12,
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <label
                      htmlFor="settings-audio-input"
                      style={{ fontSize: 12, fontWeight: 700, color: THEME.accentInfo }}
                    >
                      Microfone (Entrada de áudio)
                    </label>
                    <select
                      id="settings-audio-input"
                      value={mediaDevices.prefs.audioInputId}
                      onChange={(e) => mediaDevices.setAudioInputId(e.target.value)}
                      style={{
                        width: "100%",
                        padding: "9px 11px",
                        borderRadius: 10,
                        border: `1px solid ${THEME.border}`,
                        background: THEME.surfaceBg,
                        color: "#fff",
                        fontSize: 13,
                      }}
                    >
                      <option value="">Padrão do sistema</option>
                      {mediaDevices.audioInputs.map((dev, idx) => (
                        <option key={dev.deviceId || idx} value={dev.deviceId}>
                          {dev.label || `Microfone ${idx + 1}`}
                        </option>
                      ))}
                    </select>

                    <div
                      style={{
                        marginTop: 8,
                        paddingTop: 10,
                        borderTop: `1px solid ${THEME.border}`,
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <label
                          htmlFor="settings-mic-gain"
                          style={{ fontSize: 12, fontWeight: 600, color: THEME.text }}
                        >
                          Ganho de entrada do microfone
                        </label>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span style={{ fontSize: 12, fontWeight: 700, color: THEME.accentInfo }}>
                            {micGainPercent}%
                          </span>
                          {micGainPercent !== 100 && (
                            <button
                              type="button"
                              onClick={() => setMicGainPercent(100)}
                              style={{
                                padding: "2px 6px",
                                borderRadius: 8,
                                border: `1px solid ${THEME.border}`,
                                background: THEME.surfaceBg,
                                color: THEME.textMuted,
                                fontSize: 10,
                                cursor: "pointer",
                              }}
                            >
                              100%
                            </button>
                          )}
                        </div>
                      </div>

                      <input
                        id="settings-mic-gain"
                        type="range"
                        min={0}
                        max={200}
                        step={1}
                        value={micGainPercent}
                        onChange={(e) => setMicGainPercent(Number(e.target.value))}
                        style={{
                          width: "100%",
                          accentColor: THEME.greenPrimary,
                          cursor: "pointer",
                        }}
                      />

                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <span style={{ fontSize: 11, color: THEME.textMuted }}>
                          {isMicTesting
                            ? "Escutando microfone ao vivo (use fones para evitar eco)."
                            : "Teste como sua voz soa com o ganho atual."}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleToggleMicTest()}
                          style={{
                            padding: "5px 10px",
                            borderRadius: 10,
                            border: "none",
                            background: isMicTesting ? THEME.danger : THEME.greenPrimary,
                            color: "#fff",
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          {isMicTesting ? "Parar teste de mic" : "Testar microfone"}
                        </button>
                      </div>

                      <audio ref={micTestAudioRef} autoPlay playsInline style={{ display: "none" }} />

                      {micTestError && (
                        <div style={{ fontSize: 12, color: "#f87171" }}>{micTestError}</div>
                      )}
                    </div>
                  </div>

                  <div
                    style={{
                      background: THEME.railBg,
                      border: `1px solid ${THEME.border}`,
                      borderRadius: 8,
                      padding: 12,
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <label
                      htmlFor="settings-audio-output"
                      style={{ fontSize: 12, fontWeight: 700, color: THEME.accentInfo }}
                    >
                      Saída de áudio (Caixa de som / Fones de ouvido)
                    </label>
                    <select
                      id="settings-audio-output"
                      value={mediaDevices.prefs.audioOutputId}
                      onChange={(e) => mediaDevices.setAudioOutputId(e.target.value)}
                      style={{
                        width: "100%",
                        padding: "9px 11px",
                        borderRadius: 10,
                        border: `1px solid ${THEME.border}`,
                        background: THEME.surfaceBg,
                        color: "#fff",
                        fontSize: 13,
                      }}
                    >
                      <option value="">Padrão do sistema</option>
                      {mediaDevices.audioOutputs.map((dev, idx) => (
                        <option key={dev.deviceId || idx} value={dev.deviceId}>
                          {dev.label || `Saída de áudio ${idx + 1}`}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div
                    style={{
                      background: THEME.railBg,
                      border: `1px solid ${THEME.border}`,
                      borderRadius: 8,
                      padding: 12,
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <label
                        htmlFor="settings-video-input"
                        style={{ fontSize: 12, fontWeight: 700, color: THEME.accentInfo }}
                      >
                        Câmera (Vídeo)
                      </label>
                      <button
                        type="button"
                        onClick={() => void handleToggleCameraPreview()}
                        style={{
                          padding: "5px 10px",
                          borderRadius: 10,
                          border: "none",
                          background: cameraPreviewStream ? THEME.danger : THEME.greenPrimary,
                          color: "#fff",
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        {cameraPreviewStream ? "Parar pré-visualização" : "Testar câmera"}
                      </button>
                    </div>

                    <select
                      id="settings-video-input"
                      value={mediaDevices.prefs.videoInputId}
                      onChange={(e) => {
                        mediaDevices.setVideoInputId(e.target.value);
                        if (cameraPreviewStream) {
                          stopCameraPreview();
                        }
                      }}
                      style={{
                        width: "100%",
                        padding: "9px 11px",
                        borderRadius: 10,
                        border: `1px solid ${THEME.border}`,
                        background: THEME.surfaceBg,
                        color: "#fff",
                        fontSize: 13,
                      }}
                    >
                      <option value="">Padrão do sistema</option>
                      {mediaDevices.videoInputs.map((dev, idx) => (
                        <option key={dev.deviceId || idx} value={dev.deviceId}>
                          {dev.label || `Câmera ${idx + 1}`}
                        </option>
                      ))}
                    </select>

                    {cameraPreviewError && (
                      <div style={{ fontSize: 12, color: "#f87171" }}>{cameraPreviewError}</div>
                    )}

                    {cameraPreviewStream && (
                      <video
                        ref={cameraPreviewRef}
                        autoPlay
                        playsInline
                        muted
                        style={{
                          width: "100%",
                          maxHeight: 220,
                          borderRadius: 8,
                          background: "#050709",
                          objectFit: "cover",
                          marginTop: 4,
                        }}
                      />
                    )}
                  </div>
                </>
              ) : (
                <div
                  style={{
                    background: THEME.railBg,
                    border: `1px solid ${THEME.border}`,
                    borderRadius: 8,
                    padding: 14,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <AvatarBadge
                      src={getAvatarForUser(me?.id, me?.avatar_url)}
                      label={me?.display_name || me?.username || "Usuário"}
                      size={52}
                    />
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700 }}>
                        {me?.display_name || me?.displayName || me?.username}
                      </div>
                      <div style={{ fontSize: 12, color: THEME.textMuted }}>@{me?.username}</div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      closeSettingsModal();
                      openAvatarModal();
                    }}
                    style={{
                      padding: "8px 12px",
                      borderRadius: 10,
                      border: "none",
                      background: THEME.greenPrimary,
                      color: "#fff",
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    Alterar avatar (foto / GIF)
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal de Avatar do Perfil */}
      {isAvatarModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="avatar-modal-title"
          onClick={closeAvatarModal}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.65)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 70,
          }}
        >
          <form
            onSubmit={handleSaveAvatar}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 460,
              maxHeight: "88dvh",
              overflowY: "auto",
              background: THEME.sidebarBg,
              border: `1px solid ${THEME.border}`,
              borderRadius: 10,
              padding: 20,
              boxShadow: "0 12px 32px rgba(0, 0, 0, 0.45)",
              display: "flex",
              flexDirection: "column",
              gap: 12,
              boxSizing: "border-box",
            }}
          >
            <div>
              <h2 id="avatar-modal-title" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                Avatar do perfil
              </h2>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: THEME.textMuted, lineHeight: 1.4 }}>
                Envie uma foto ou GIF, ou cole a URL e ajuste o recorte, tamanho e posição.
              </p>
            </div>

            <ImageCropEditor
              initialSrc={avatarDraftUrl}
              shape="circle"
              onChange={({ src }) => setAvatarDraftUrl(src || "")}
              onError={(msg) => setAvatarFeedback(msg)}
            />

            {avatarFeedback && (
              <div style={{ fontSize: 12, color: "#f87171" }}>{avatarFeedback}</div>
            )}

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 4 }}>
              <button
                type="button"
                disabled={savingAvatar}
                onClick={closeAvatarModal}
                style={{
                  padding: "8px 12px",
                  borderRadius: 10,
                  border: "none",
                  background: THEME.surfaceBg,
                  color: THEME.textMuted,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingAvatar}
                style={{
                  padding: "8px 14px",
                  borderRadius: 10,
                  border: "none",
                  background: savingAvatar ? THEME.greenDisabled : THEME.greenPrimary,
                  color: "#fff",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: savingAvatar ? "not-allowed" : "pointer",
                }}
              >
                {savingAvatar ? "Aguarde..." : "Salvar"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Caixa de diálogo para adicionar amigo */}
      {isAddFriendModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-friend-modal-title"
          onClick={closeAddFriendModal}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.65)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 50,
          }}
        >
          <form
            onSubmit={handleAddFriendFormSubmit}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 420,
              background: THEME.sidebarBg,
              border: `1px solid ${THEME.border}`,
              borderRadius: 10,
              padding: 20,
              boxShadow: "0 12px 32px rgba(0, 0, 0, 0.45)",
              display: "flex",
              flexDirection: "column",
              gap: 12,
              boxSizing: "border-box",
            }}
          >
            <div>
              <h2 id="add-friend-modal-title" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                Adicionar amigo
              </h2>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: THEME.textMuted, lineHeight: 1.4 }}>
                Digite o nome ou @username para buscar e enviar um pedido de amizade.
              </p>
            </div>

            <input
              value={friendSearchInput}
              onChange={(e) => setFriendSearchInput(e.target.value)}
              placeholder="Buscar por nome ou @username..."
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  closeAddFriendModal();
                }
              }}
              style={{
                width: "100%",
                padding: "9px 11px",
                borderRadius: 10,
                border: `1px solid ${THEME.border}`,
                background: THEME.railBg,
                color: "#fff",
                fontSize: 13,
                boxSizing: "border-box",
              }}
            />

            <div
              style={{
                maxHeight: 220,
                overflowY: "auto",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              {cleanedFriendQuery.length < 2 ? (
                <div style={{ fontSize: 12, color: THEME.textMuted, padding: "6px 2px" }}>
                  Digite pelo menos 2 caracteres para ver os resultados da busca.
                </div>
              ) : isSearchingUsers ? (
                <div style={{ fontSize: 12, color: THEME.textMuted, padding: "6px 2px" }}>
                  Buscando usuários...
                </div>
              ) : searchResults.length === 0 ? (
                <div style={{ fontSize: 12, color: THEME.textMuted, padding: "6px 2px" }}>
                  Nenhum usuário encontrado para &ldquo;{cleanedFriendQuery}&rdquo;.
                </div>
              ) : (
                searchResults.map((u) => {
                  const alreadyFriend = friendUserIds.has(u.id);
                  const alreadySent = sentUserIds.has(u.id);
                  const isSending = sendingRequestToId === u.id;

                  return (
                    <div
                      key={u.id}
                      style={{
                        background: THEME.railBg,
                        border: `1px solid ${THEME.border}`,
                        borderRadius: 7,
                        padding: "8px 10px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <AvatarBadge
                          src={getAvatarForUser(u.id, u.avatar_url)}
                          label={u.display_name || u.displayName || u.username}
                          size={28}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 13,
                              fontWeight: 600,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {u.display_name || u.displayName || u.username}
                          </div>
                          <div
                            style={{
                              fontSize: 11,
                              color: THEME.textMuted,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            @{u.username}
                          </div>
                        </div>
                      </div>

                      {alreadyFriend ? (
                        <button
                          type="button"
                          onClick={() => void handleOpenDmWithUser(u.id)}
                          style={{
                            flexShrink: 0,
                            padding: "5px 10px",
                            borderRadius: 10,
                            border: "none",
                            background: THEME.surfaceBg,
                            color: THEME.accentInfo,
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          DM
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={alreadySent || isSending}
                          onClick={() => void handleSendFriendRequestToUser(u)}
                          style={{
                            flexShrink: 0,
                            padding: "5px 10px",
                            borderRadius: 10,
                            border: "none",
                            background:
                              alreadySent || isSending ? THEME.greenDisabled : THEME.greenPrimary,
                            color: "#fff",
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: alreadySent || isSending ? "not-allowed" : "pointer",
                          }}
                        >
                          {alreadySent
                            ? "Enviado"
                            : isSending
                              ? "Enviando..."
                              : "Enviar pedido"}
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {modalFriendFeedback && (
              <div
                style={{
                  fontSize: 12,
                  color: THEME.accentInfo,
                  background: THEME.railBg,
                  border: `1px solid ${THEME.border}`,
                  padding: "7px 10px",
                  borderRadius: 10,
                }}
              >
                {modalFriendFeedback}
              </div>
            )}

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 2 }}>
              <button
                type="button"
                onClick={closeAddFriendModal}
                style={{
                  padding: "8px 12px",
                  borderRadius: 10,
                  border: "none",
                  background: THEME.surfaceBg,
                  color: THEME.textMuted,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Fechar
              </button>
              <button
                type="submit"
                disabled={cleanedFriendQuery.length < 2 || Boolean(sendingRequestToId)}
                style={{
                  padding: "8px 14px",
                  borderRadius: 10,
                  border: "none",
                  background:
                    cleanedFriendQuery.length < 2 || Boolean(sendingRequestToId)
                      ? THEME.greenDisabled
                      : THEME.greenPrimary,
                  color: "#fff",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor:
                    cleanedFriendQuery.length < 2 || Boolean(sendingRequestToId)
                      ? "not-allowed"
                      : "pointer",
                }}
              >
                {sendingRequestToId ? "Enviando..." : "Enviar pedido"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Caixa de diálogo para criar servidor */}
      {isCreatingServer && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-server-modal-title"
          onClick={closeCreateServerModal}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.65)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 50,
          }}
        >
          <form
            onSubmit={handleCreateServer}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 380,
              background: THEME.sidebarBg,
              border: `1px solid ${THEME.border}`,
              borderRadius: 10,
              padding: 20,
              boxShadow: "0 12px 32px rgba(0, 0, 0, 0.45)",
              display: "flex",
              flexDirection: "column",
              gap: 12,
              boxSizing: "border-box",
            }}
          >
            <div>
              <h2 id="create-server-modal-title" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                Criar novo servidor
              </h2>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: THEME.textMuted, lineHeight: 1.4 }}>
                Informe o nome do servidor e confirme para criá-lo.
              </p>
            </div>

            <input
              value={newServerName}
              onChange={(e) => setNewServerName(e.target.value)}
              placeholder="Nome do servidor"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  closeCreateServerModal();
                }
              }}
              style={{
                width: "100%",
                padding: "9px 11px",
                borderRadius: 10,
                border: `1px solid ${THEME.border}`,
                background: THEME.railBg,
                color: "#fff",
                fontSize: 13,
                boxSizing: "border-box",
              }}
            />

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 4 }}>
              <button
                type="button"
                onClick={closeCreateServerModal}
                style={{
                  padding: "8px 12px",
                  borderRadius: 10,
                  border: "none",
                  background: THEME.surfaceBg,
                  color: THEME.textMuted,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={newServerName.trim().length < 2}
                style={{
                  padding: "8px 14px",
                  borderRadius: 10,
                  border: "none",
                  background:
                    newServerName.trim().length < 2 ? THEME.greenDisabled : THEME.greenPrimary,
                  color: "#fff",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: newServerName.trim().length < 2 ? "not-allowed" : "pointer",
                }}
              >
                Confirmar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Caixa de diálogo de exclusão */}
      {pendingDelete && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-modal-title"
          onClick={closeDeleteDialog}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.65)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 50,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 420,
              background: THEME.sidebarBg,
              border: `1px solid ${THEME.border}`,
              borderRadius: 10,
              padding: 20,
              boxShadow: "0 12px 32px rgba(0, 0, 0, 0.45)",
              display: "flex",
              flexDirection: "column",
              gap: 14,
              boxSizing: "border-box",
            }}
          >
            <div>
              <h2 id="delete-modal-title" style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                Excluir mensagem
              </h2>
              <p style={{ margin: "6px 0 0", fontSize: 13, color: THEME.textMuted, lineHeight: 1.45 }}>
                Como você deseja excluir esta mensagem?
              </p>
            </div>

            <div
              style={{
                background: THEME.railBg,
                borderRadius: 10,
                padding: "9px 11px",
                fontSize: 13,
                color: THEME.text,
                wordBreak: "break-word",
                maxHeight: 90,
                overflowY: "auto",
              }}
            >
              &ldquo;{pendingDelete.contentPreview}&rdquo;
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <button
                type="button"
                disabled={isDeleteModalBusy}
                onClick={handleConfirmDeleteForMe}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 10,
                  border: `1px solid ${THEME.border}`,
                  background: THEME.surfaceBg,
                  color: THEME.text,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: isDeleteModalBusy ? "not-allowed" : "pointer",
                  textAlign: "left",
                }}
              >
                Excluir apenas para mim
              </button>

              {pendingDelete.isMine && (
                <button
                  type="button"
                  disabled={isDeleteModalBusy}
                  onClick={() => void handleConfirmDeleteForAll()}
                  style={{
                    width: "100%",
                    padding: "9px 12px",
                    borderRadius: 10,
                    border: "none",
                    background: THEME.danger,
                    color: "#fff",
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: isDeleteModalBusy ? "not-allowed" : "pointer",
                    textAlign: "left",
                  }}
                >
                  {isDeleteModalBusy ? "Excluindo para todos..." : "Excluir para todos"}
                </button>
              )}

              <button
                type="button"
                disabled={isDeleteModalBusy}
                onClick={closeDeleteDialog}
                style={{
                  width: "100%",
                  padding: "9px 12px",
                  borderRadius: 10,
                  border: "none",
                  background: THEME.railBg,
                  color: THEME.textMuted,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: isDeleteModalBusy ? "not-allowed" : "pointer",
                  marginTop: 2,
                }}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      <SplashScreen
        visible={showSplash}
        statusText={wsConnected ? "Sincronizando conversa..." : "Conectando ao servidor..."}
      />
    </div>
  );
}

export default App;
