import { useCallback, useEffect, useState } from "react";
import { chatSocket, type CallScope, type CallSignalPayload } from "../services/ws";
import { playSound } from "../services/sounds";
import type { MediaDevicePreferences } from "./useMediaDevices";

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

export interface RemotePeerStream {
  userId: string;
  stream: MediaStream;
}

export interface PeerVoiceMuteState {
  micMuted: boolean;
  audioMuted: boolean;
}

export interface ScreenShareQuality {
  width: number;
  height: number;
  frameRate: number;
}

interface ActiveSession {
  scope: CallScope;
  targetId: string;
}

interface PeerMediaSenders {
  camSender?: RTCRtpSender;
  scrSender?: RTCRtpSender;
}

let activeSessionState: ActiveSession | null = null;
let activeLocalStream: MediaStream | null = null;
let activeCameraStream: MediaStream | null = null;
let activeScreenStream: MediaStream | null = null;
const peerConnections = new Map<string, RTCPeerConnection>();
const peerMediaSenders = new Map<string, PeerMediaSenders>();
const queuedIceCandidates = new Map<string, RTCIceCandidateInit[]>();

function syncCombinedLocalStream(
  setLocalStream: (s: MediaStream | null) => void,
  micMuted: boolean,
  audioMuted: boolean
) {
  const audioTracks = activeLocalStream?.getAudioTracks() || [];
  const camTracks =
    activeCameraStream?.getVideoTracks().filter((t) => t.readyState === "live") || [];
  const scrTracks =
    activeScreenStream?.getVideoTracks().filter((t) => t.readyState === "live") || [];

  const shouldMuteMic = micMuted || audioMuted;
  audioTracks.forEach((t) => {
    t.enabled = !shouldMuteMic;
  });

  if (
    !activeLocalStream &&
    audioTracks.length === 0 &&
    camTracks.length === 0 &&
    scrTracks.length === 0
  ) {
    setLocalStream(null);
    return;
  }

  const combined = new MediaStream([...audioTracks, ...camTracks, ...scrTracks]);
  activeLocalStream = combined;
  setLocalStream(combined);
}

export function useWebRtcCall(
  myUserId: string | undefined,
  devicePrefs?: MediaDevicePreferences
) {
  const [session, setSession] = useState<ActiveSession | null>(null);
  const [incomingCall, setIncomingCall] = useState<CallSignalPayload | null>(null);
  const [micMuted, setMicMuted] = useState<boolean>(false);
  const [audioMuted, setAudioMuted] = useState<boolean>(false);
  const [micMutedBeforeDeafen, setMicMutedBeforeDeafen] = useState<boolean>(false);
  const [cameraEnabled, setCameraEnabled] = useState<boolean>(false);
  const [screenSharing, setScreenSharing] = useState<boolean>(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [remotePeers, setRemotePeers] = useState<RemotePeerStream[]>([]);
  const [remoteVoiceStates, setRemoteVoiceStates] = useState<Record<string, PeerVoiceMuteState>>(
    {}
  );
  const [callError, setCallError] = useState<string | null>(null);

  const audioInputId = devicePrefs?.audioInputId || "";
  const videoInputId = devicePrefs?.videoInputId || "";

  const applyMicTrackState = useCallback((muted: boolean) => {
    activeLocalStream?.getAudioTracks().forEach((t: MediaStreamTrack) => {
      t.enabled = !muted;
    });
  }, []);

  const upsertRemoteStream = useCallback((peerId: string, stream: MediaStream) => {
    // Publica um MediaStream novo a cada atualização: o stream interno é o
    // mesmo objeto e ganha tracks depois, então reutilizar a identidade faz
    // os efeitos que dependem de [stream] (player de áudio, gain) não
    // re-dispararem quando a track de áudio/vídeo finalmente chega.
    const published = new MediaStream(stream.getTracks());
    setRemotePeers((prev) => {
      const idx = prev.findIndex((p) => p.userId === peerId);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { userId: peerId, stream: published };
        return next;
      }
      return [...prev, { userId: peerId, stream: published }];
    });
  }, []);

  const removeRemotePeer = useCallback((peerId: string) => {
    const pc = peerConnections.get(peerId);
    if (pc) {
      pc.close();
      peerConnections.delete(peerId);
    }
    peerMediaSenders.delete(peerId);
    queuedIceCandidates.delete(peerId);
    setRemotePeers((prev) => prev.filter((p) => p.userId !== peerId));
    setRemoteVoiceStates((prev) => {
      if (!prev[peerId]) return prev;
      const next = { ...prev };
      delete next[peerId];
      return next;
    });
  }, []);

  const cleanupAllMediaAndPeers = useCallback(() => {
    peerConnections.forEach((pc: RTCPeerConnection) => {
      pc.close();
    });
    peerConnections.clear();
    peerMediaSenders.clear();
    queuedIceCandidates.clear();

    if (activeScreenStream) {
      activeScreenStream.getTracks().forEach((t: MediaStreamTrack) => t.stop());
      activeScreenStream = null;
    }

    if (activeCameraStream) {
      activeCameraStream.getTracks().forEach((t: MediaStreamTrack) => t.stop());
      activeCameraStream = null;
    }

    if (activeLocalStream) {
      activeLocalStream.getTracks().forEach((t: MediaStreamTrack) => t.stop());
      activeLocalStream = null;
    }

    activeSessionState = null;
    setLocalStream(null);
    setCameraStream(null);
    setScreenStream(null);
    setRemotePeers([]);
    setRemoteVoiceStates({});
    setCameraEnabled(false);
    setScreenSharing(false);
    setSession(null);
    setCallError(null);
  }, []);

  const ensureLocalAudioStream = useCallback(
    async (withVideo = false) => {
      setCallError(null);
      try {
        const audioConstraint: MediaTrackConstraints | boolean = audioInputId
          ? { deviceId: { exact: audioInputId } }
          : true;

        const audioOnlyStream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraint,
          video: false,
        });

        activeLocalStream = audioOnlyStream;

        if (withVideo) {
          const videoConstraint: MediaTrackConstraints = videoInputId
            ? { deviceId: { exact: videoInputId }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : { width: { ideal: 1280 }, height: { ideal: 720 } };

          const camStream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: videoConstraint,
          });
          activeCameraStream = camStream;
          setCameraStream(camStream);
          setCameraEnabled(true);
        } else {
          setCameraEnabled(false);
        }

        syncCombinedLocalStream(setLocalStream, micMuted, audioMuted);
        return activeLocalStream;
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Não foi possível acessar microfone/câmera.";
        setCallError(msg);
        throw err;
      }
    },
    [audioInputId, audioMuted, micMuted, videoInputId]
  );

  // Troca o microfone em tempo real se já estiver em uma sessão ativa
  useEffect(() => {
    if (!activeSessionState || !activeLocalStream || !audioInputId) return;

    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia({
        audio: { deviceId: { exact: audioInputId } },
        video: false,
      })
      .then((newMicStream) => {
        if (cancelled || !activeLocalStream) {
          newMicStream.getTracks().forEach((t) => t.stop());
          return;
        }
        const newAudioTrack = newMicStream.getAudioTracks()[0];
        if (!newAudioTrack) return;

        newAudioTrack.enabled = !(micMuted || audioMuted);

        activeLocalStream.getAudioTracks().forEach((oldTrack) => {
          oldTrack.stop();
          activeLocalStream!.removeTrack(oldTrack);
        });
        activeLocalStream.addTrack(newAudioTrack);

        peerConnections.forEach((pc) => {
          const sender = pc.getSenders().find((s) => s.track?.kind === "audio");
          if (sender) {
            void sender.replaceTrack(newAudioTrack);
          }
        });
      })
      .catch(() => {
        // Ignora erro caso o dispositivo não esteja disponível
      });

    return () => {
      cancelled = true;
    };
  }, [audioInputId, audioMuted, micMuted]);

  // Sincroniza estado de mic/áudio mutado com os demais participantes no canal de voz
  useEffect(() => {
    if (session?.scope !== "voice" || !session.targetId) return;
    try {
      chatSocket.sendRaw({
        type: "voice:state",
        channelId: session.targetId,
        micMuted,
        audioMuted,
      });
    } catch {
      // ignora se socket desconectou
    }
  }, [audioMuted, micMuted, session?.scope, session?.targetId]);

  const getOrCreatePeerConnection = useCallback(
    (peerId: string, scope: CallScope, targetId: string) => {
      const existing = peerConnections.get(peerId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(RTC_CONFIG);
      const remoteStream = new MediaStream();
      upsertRemoteStream(peerId, remoteStream);

      const senderSlots: PeerMediaSenders = {};
      peerMediaSenders.set(peerId, senderSlots);

      if (activeLocalStream) {
        activeLocalStream.getAudioTracks().forEach((track: MediaStreamTrack) => {
          pc.addTrack(track, activeLocalStream!);
        });
        const camTrack = activeCameraStream?.getVideoTracks()[0];
        if (camTrack) {
          senderSlots.camSender = pc.addTrack(camTrack, activeLocalStream);
        }
        const scrTrack = activeScreenStream?.getVideoTracks()[0];
        if (scrTrack) {
          senderSlots.scrSender = pc.addTrack(scrTrack, activeLocalStream);
        }
      }

      pc.ontrack = (ev) => {
        const track = ev.track;
        if (!track) return;

        if (track.kind === "video") {
          track.onended = () => {
            if (remoteStream.getTracks().includes(track)) {
              remoteStream.removeTrack(track);
              upsertRemoteStream(peerId, remoteStream);
            }
          };
          track.onmute = () => {
            upsertRemoteStream(peerId, remoteStream);
          };
          track.onunmute = () => {
            upsertRemoteStream(peerId, remoteStream);
          };
        }

        if (ev.streams && ev.streams[0]) {
          ev.streams[0].getTracks().forEach((t: MediaStreamTrack) => {
            if (!remoteStream.getTracks().some((existingTrack) => existingTrack.id === t.id)) {
              remoteStream.addTrack(t);
            }
          });
        }
        if (!remoteStream.getTracks().some((existingTrack) => existingTrack.id === track.id)) {
          remoteStream.addTrack(track);
        }
        upsertRemoteStream(peerId, remoteStream);
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          console.debug("[WebRTC][ICE local]", peerId, ev.candidate.type || "host", ev.candidate.protocol || "");
          try {
            chatSocket.sendIceCandidate(scope, targetId, ev.candidate.toJSON(), peerId);
          } catch (err) {
            console.warn("[WebRTC][ICE send err]", peerId, err);
          }
        }
      };

      pc.onicegatheringstatechange = () => {
        console.log("[WebRTC][ICE gathering]", peerId, pc.iceGatheringState);
      };

      pc.oniceconnectionstatechange = () => {
        console.log("[WebRTC][ICE conn]", peerId, pc.iceConnectionState);
      };

      pc.onsignalingstatechange = () => {
        console.log("[WebRTC][Signaling]", peerId, pc.signalingState);
      };

      pc.onconnectionstatechange = () => {
        console.log("[WebRTC][Peer state]", peerId, pc.connectionState, "ICE:", pc.iceConnectionState);
        if (pc.connectionState === "failed" || pc.connectionState === "closed") {
          removeRemotePeer(peerId);
        }
      };

      // Diagnóstico de áudio: a cada 5s, loga pacotes de áudio recebidos/
      // enviados. Se inbound packetsReceived cresce e mesmo assim não sai
      // som, o problema é reprodução; se fica em 0, a mídia não está chegando.
      const statsTimer = window.setInterval(() => {
        if (pc.connectionState === "closed" || pc.connectionState === "failed") {
          window.clearInterval(statsTimer);
          return;
        }
        if (pc.connectionState !== "connected") return;
        void pc.getStats().then((stats) => {
          stats.forEach((report: any) => {
            if (report.type === "inbound-rtp" && report.kind === "audio") {
              console.log(
                "[WebRTC][Stats inbound audio]",
                peerId,
                "packetsReceived:",
                report.packetsReceived,
                "bytesReceived:",
                report.bytesReceived,
                "audioLevel:",
                report.audioLevel
              );
            }
            if (report.type === "outbound-rtp" && report.kind === "audio") {
              console.log(
                "[WebRTC][Stats outbound audio]",
                peerId,
                "packetsSent:",
                report.packetsSent,
                "bytesSent:",
                report.bytesSent
              );
            }
          });
        }).catch(() => {});
      }, 5000);

      peerConnections.set(peerId, pc);
      return pc;
    },
    [removeRemotePeer, upsertRemoteStream]
  );

  const createAndSendOffer = useCallback(
    async (peerId: string, scope: CallScope, targetId: string) => {
      const pc = getOrCreatePeerConnection(peerId, scope, targetId);
      if (pc.signalingState !== "stable") {
        console.warn("[WebRTC][Offer skip] signalingState not stable:", peerId, pc.signalingState);
        return;
      }
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      console.log("[WebRTC][Offer sent]", peerId, scope, targetId);
      chatSocket.sendOffer(scope, targetId, offer, peerId);
    },
    [getOrCreatePeerConnection]
  );

  const connectToPeer = useCallback(
    async (peerId: string) => {
      const current = activeSessionState;
      if (!current || !peerId || peerId === myUserId) return;
      console.log("[WebRTC][Connect peer]", peerId, current.scope, current.targetId);
      await createAndSendOffer(peerId, current.scope, current.targetId);
    },
    [createAndSendOffer, myUserId]
  );

  const renegotiateAllPeers = useCallback(async () => {
    const current = activeSessionState;
    if (!current) return;

    for (const [peerId, pc] of peerConnections.entries()) {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        chatSocket.sendOffer(current.scope, current.targetId, offer, peerId);
      } catch (err) {
        console.error("[WebRTC] Falha ao renegociar com peer:", peerId, err);
      }
    }
  }, []);

  const startCall = useCallback(
    async (scope: CallScope, targetId: string, withVideo = false) => {
      await ensureLocalAudioStream(withVideo);
      playSound("join");
      const nextSession = { scope, targetId };
      activeSessionState = nextSession;
      setSession(nextSession);
      setIncomingCall(null);

      if (scope === "dm") {
        chatSocket.startDmCall(targetId, withVideo);
      } else {
        chatSocket.sendRaw({ type: "voice:join", channelId: targetId });
        chatSocket.sendRaw({
          type: "voice:state",
          channelId: targetId,
          micMuted,
          audioMuted,
        });
      }
    },
    [audioMuted, ensureLocalAudioStream, micMuted]
  );

  const acceptIncomingCall = useCallback(async () => {
    if (!incomingCall) return;
    const { scope, targetId, fromUserId, withVideo } = incomingCall;
    await ensureLocalAudioStream(Boolean(withVideo));
    const nextSession = { scope, targetId };
    activeSessionState = nextSession;
    setSession(nextSession);
    setIncomingCall(null);

    if (scope === "dm") {
      chatSocket.acceptDmCall(targetId, fromUserId);
      await createAndSendOffer(fromUserId, scope, targetId);
    }
  }, [createAndSendOffer, ensureLocalAudioStream, incomingCall]);

  const declineIncomingCall = useCallback(() => {
    if (!incomingCall) return;
    if (incomingCall.scope === "dm") {
      chatSocket.declineDmCall(incomingCall.targetId, incomingCall.fromUserId);
    }
    setIncomingCall(null);
  }, [incomingCall]);

  const leaveCall = useCallback(() => {
    playSound("leave");
    const current = activeSessionState;
    if (current) {
      try {
        if (current.scope === "dm") {
          chatSocket.leaveVoiceOrCall("dm", current.targetId);
          chatSocket.sendRaw({
            type: "call:cancel",
            scope: "dm",
            targetId: current.targetId,
          });
        } else {
          chatSocket.sendRaw({ type: "voice:leave", channelId: current.targetId });
        }
      } catch {
        // ignora se socket fechou
      }
    }
    cleanupAllMediaAndPeers();
  }, [cleanupAllMediaAndPeers]);

  const toggleMicMute = useCallback(() => {
    if (audioMuted) {
      setAudioMuted(false);
      setMicMuted(false);
      applyMicTrackState(false);
      return;
    }
    const nextMuted = !micMuted;
    playSound(nextMuted ? "mute" : "unmute");
    setMicMuted(nextMuted);
    applyMicTrackState(nextMuted);
  }, [applyMicTrackState, audioMuted, micMuted]);

  const toggleAudioMute = useCallback(() => {
    if (!audioMuted) {
      setMicMutedBeforeDeafen(micMuted);
      setAudioMuted(true);
      setMicMuted(true);
      applyMicTrackState(true);
    } else {
      setAudioMuted(false);
      setMicMuted(micMutedBeforeDeafen);
      applyMicTrackState(micMutedBeforeDeafen);
    }
  }, [applyMicTrackState, audioMuted, micMuted, micMutedBeforeDeafen]);

  const toggleCamera = useCallback(async () => {
    if (!activeLocalStream) return;

    if (!cameraEnabled) {
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({
          video: videoInputId ? { deviceId: { exact: videoInputId } } : true,
        });
        const videoTrack = camStream.getVideoTracks()[0];
        if (!videoTrack) return;

        activeCameraStream?.getTracks().forEach((t) => t.stop());
        activeCameraStream = camStream;
        setCameraStream(camStream);
        setCameraEnabled(true);

        syncCombinedLocalStream(setLocalStream, micMuted, audioMuted);

        let needsRenegotiation = false;
        peerConnections.forEach((pc: RTCPeerConnection, peerId: string) => {
          const slots = peerMediaSenders.get(peerId) || {};
          if (slots.camSender) {
            void slots.camSender.replaceTrack(videoTrack);
          } else {
            slots.camSender = pc.addTrack(videoTrack, activeLocalStream!);
            needsRenegotiation = true;
          }
          peerMediaSenders.set(peerId, slots);
        });

        if (needsRenegotiation) {
          await renegotiateAllPeers();
        }
      } catch (err) {
        setCallError(err instanceof Error ? err.message : "Erro ao ativar câmera.");
      }
    } else {
      const oldCamTracks = activeCameraStream?.getVideoTracks() || [];
      oldCamTracks.forEach((t) => t.stop());
      activeCameraStream = null;
      setCameraStream(null);
      setCameraEnabled(false);

      syncCombinedLocalStream(setLocalStream, micMuted, audioMuted);

      let needsRenegotiation = false;
      peerConnections.forEach((pc: RTCPeerConnection, peerId: string) => {
        const slots = peerMediaSenders.get(peerId);
        if (slots?.camSender) {
          try {
            pc.removeTrack(slots.camSender);
            needsRenegotiation = true;
          } catch {
            void slots.camSender.replaceTrack(null);
          }
          delete slots.camSender;
        }
      });

      if (needsRenegotiation) {
        await renegotiateAllPeers();
      }
    }
  }, [audioMuted, cameraEnabled, micMuted, renegotiateAllPeers, videoInputId]);

  const stopScreenShare = useCallback(() => {
    const oldScrTracks = activeScreenStream?.getVideoTracks() || [];
    activeScreenStream?.getTracks().forEach((t: MediaStreamTrack) => t.stop());
    activeScreenStream = null;
    setScreenStream(null);
    setScreenSharing(false);

    syncCombinedLocalStream(setLocalStream, micMuted, audioMuted);

    let needsRenegotiation = false;
    peerConnections.forEach((pc: RTCPeerConnection, peerId: string) => {
      const slots = peerMediaSenders.get(peerId);
      if (slots?.scrSender) {
        try {
          pc.removeTrack(slots.scrSender);
          needsRenegotiation = true;
        } catch {
          void slots.scrSender.replaceTrack(null);
        }
        delete slots.scrSender;
      } else {
        pc.getSenders().forEach((sender) => {
          if (sender.track && oldScrTracks.some((st) => st.id === sender.track?.id)) {
            void sender.replaceTrack(null);
          }
        });
      }
    });

    if (needsRenegotiation) {
      void renegotiateAllPeers();
    }
  }, [audioMuted, micMuted, renegotiateAllPeers]);

  const updateScreenShareQuality = useCallback(async (quality: ScreenShareQuality) => {
    const screenTrack = activeScreenStream?.getVideoTracks()[0];
    if (!screenTrack) return;

    setCallError(null);
    try {
      await screenTrack.applyConstraints({
        width: { ideal: quality.width, max: quality.width },
        height: { ideal: quality.height, max: quality.height },
        frameRate: { ideal: quality.frameRate, max: quality.frameRate },
      });
    } catch (err) {
      setCallError(
        err instanceof Error
          ? err.message
          : "Não foi possível ajustar resolução/FPS da transmissão atual."
      );
    }
  }, []);

  const toggleScreenShare = useCallback(
    async (quality?: ScreenShareQuality) => {
      if (!activeLocalStream) return;

      if (screenSharing && quality) {
        await updateScreenShareQuality(quality);
        return;
      }

      if (!screenSharing) {
        try {
          const videoConstraints: MediaTrackConstraints | boolean = quality
            ? {
                width: { ideal: quality.width, max: quality.width },
                height: { ideal: quality.height, max: quality.height },
                frameRate: { ideal: quality.frameRate, max: quality.frameRate },
              }
            : true;

          let displayStream: MediaStream;
          try {
            displayStream = await navigator.mediaDevices.getDisplayMedia({
              video: videoConstraints,
              audio: true,
            });
          } catch {
            displayStream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: true,
            });
          }

          const screenTrack = displayStream.getVideoTracks()[0];
          if (!screenTrack) return;

          activeScreenStream?.getTracks().forEach((t) => t.stop());
          activeScreenStream = displayStream;
          setScreenStream(displayStream);
          setScreenSharing(true);

          syncCombinedLocalStream(setLocalStream, micMuted, audioMuted);

          let needsRenegotiation = false;
          peerConnections.forEach((pc: RTCPeerConnection, peerId: string) => {
            const slots = peerMediaSenders.get(peerId) || {};
            if (slots.scrSender) {
              void slots.scrSender.replaceTrack(screenTrack);
            } else {
              slots.scrSender = pc.addTrack(screenTrack, activeLocalStream!);
              needsRenegotiation = true;
            }
            peerMediaSenders.set(peerId, slots);
          });

          if (needsRenegotiation) {
            await renegotiateAllPeers();
          }

          screenTrack.onended = () => {
            stopScreenShare();
          };
        } catch (err) {
          setCallError(err instanceof Error ? err.message : "Erro ao compartilhar tela.");
        }
      } else {
        stopScreenShare();
      }
    },
    [audioMuted, micMuted, renegotiateAllPeers, screenSharing, stopScreenShare, updateScreenShareQuality]
  );

  useEffect(() => {
    const unsub = chatSocket.onEvent(async (ev: any) => {
      if (!ev || typeof ev !== "object") return;

      if (ev.type === "voice:state") {
        const raw = (ev.data || ev) as any;
        const targetUserId = raw?.userId ?? raw?.user_id;
        if (!targetUserId || targetUserId === myUserId) return;
        setRemoteVoiceStates((prev) => ({
          ...prev,
          [targetUserId]: {
            micMuted: Boolean(raw?.micMuted),
            audioMuted: Boolean(raw?.audioMuted),
          },
        }));
      } else if (ev.type === "call:incoming") {
        const raw = (ev.data || ev) as any;
        const fromUserId = raw?.fromUserId ?? raw?.from_user_id;
        if (!fromUserId || fromUserId === myUserId) return;
        setIncomingCall({
          ...raw,
          fromUserId,
          scope: raw?.scope || "dm",
          targetId: raw?.targetId ?? raw?.dmChannelId ?? "",
        });
      } else if (ev.type === "call:accepted") {
        const payload = (ev.data || ev) as CallSignalPayload;
        const current = activeSessionState;
        if (current && payload?.targetId === current.targetId && payload.fromUserId) {
          await createAndSendOffer(payload.fromUserId, current.scope, current.targetId);
        }
      } else if (
        ev.type === "call:declined" ||
        ev.type === "call:ended" ||
        ev.type === "call:cancel"
      ) {
        const payload = (ev.data || ev) as CallSignalPayload;
        const evScope = payload?.scope;
        if (evScope === "voice") return;

        setIncomingCall((prev) => {
          if (!prev) return null;
          if (payload?.fromUserId && prev.fromUserId && payload.fromUserId !== prev.fromUserId) {
            return prev;
          }
          if (payload?.targetId && prev.targetId && payload.targetId !== prev.targetId) {
            return prev;
          }
          return null;
        });

        if (payload?.fromUserId) {
          removeRemotePeer(payload.fromUserId);
        }
        const current = activeSessionState;
        if (current && payload?.targetId === current.targetId && current.scope === "dm") {
          cleanupAllMediaAndPeers();
        }
      } else if (ev.type === "voice:participants" || ev.type === "voice:peer-joined") {
        const raw = (ev.data || ev) as any;
        const current = activeSessionState;
        const channelId = raw?.channelId ?? raw?.channel_id ?? raw?.targetId;
        if (!current || current.scope !== "voice" || !channelId || channelId !== current.targetId) {
          return;
        }
        const ids: string[] = Array.isArray(raw?.userIds)
          ? raw.userIds
          : raw?.userId
            ? [raw.userId]
            : [];
        for (const uid of ids) {
          if (!uid || uid === myUserId) continue;
          // Deterministic tie-breaker so only one side initiates offer when both see each other
          if (myUserId && String(myUserId) < String(uid) && !peerConnections.has(uid)) {
            void createAndSendOffer(uid, current.scope, current.targetId);
          }
        }
      } else if (ev.type === "voice:peer-left") {
        const raw = (ev.data || ev) as any;
        const leftId = raw?.userId ?? raw?.user_id;
        if (leftId && leftId !== myUserId) {
          removeRemotePeer(leftId);
        }
      } else if (ev.type === "webrtc:offer") {
        const payload = (ev.data || ev) as CallSignalPayload;
        const current = activeSessionState;
        if (!current || !payload?.offer || !payload.fromUserId) return;

        const pc = getOrCreatePeerConnection(payload.fromUserId, current.scope, current.targetId);
        const offerCollision = pc.signalingState !== "stable";

        if (offerCollision) {
          const polite = Boolean(myUserId && String(myUserId) > String(payload.fromUserId));
          console.warn(
            "[WebRTC][Glare]",
            payload.fromUserId,
            "state:",
            pc.signalingState,
            "polite:",
            polite
          );
          if (!polite) {
            return;
          }
          try {
            await pc.setLocalDescription({ type: "rollback" } as RTCSessionDescriptionInit);
          } catch {
            // ignora se rollback não suportado
          }
        }

        await pc.setRemoteDescription(new RTCSessionDescription(payload.offer));

        const queued = queuedIceCandidates.get(payload.fromUserId) || [];
        for (const cand of queued) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(cand));
          } catch (err) {
            console.warn("[WebRTC][ICE queued add err]", payload.fromUserId, err);
          }
        }
        queuedIceCandidates.delete(payload.fromUserId);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        console.log("[WebRTC][Answer sent]", payload.fromUserId);
        chatSocket.sendAnswer(current.scope, current.targetId, answer, payload.fromUserId);
      } else if (ev.type === "webrtc:answer") {
        const payload = (ev.data || ev) as CallSignalPayload;
        if (!payload?.answer || !payload.fromUserId) return;
        const pc = peerConnections.get(payload.fromUserId);
        if (!pc) return;
        await pc.setRemoteDescription(new RTCSessionDescription(payload.answer));

        const queued = queuedIceCandidates.get(payload.fromUserId) || [];
        for (const cand of queued) {
          await pc.addIceCandidate(new RTCIceCandidate(cand));
        }
        queuedIceCandidates.delete(payload.fromUserId);
      } else if (ev.type === "webrtc:ice") {
        const payload = (ev.data || ev) as CallSignalPayload;
        if (!payload?.candidate || !payload.fromUserId) return;
        const pc = peerConnections.get(payload.fromUserId);
        if (pc && pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
        } else {
          const list = queuedIceCandidates.get(payload.fromUserId) || [];
          list.push(payload.candidate);
          queuedIceCandidates.set(payload.fromUserId, list);
        }
      }
    });


    return () => {
      unsub();
    };
  }, [
    cleanupAllMediaAndPeers,
    createAndSendOffer,
    getOrCreatePeerConnection,
    myUserId,
    removeRemotePeer,
  ]);

  useEffect(() => {
    return () => {
      cleanupAllMediaAndPeers();
    };
  }, [cleanupAllMediaAndPeers]);

  return {
    session,
    incomingCall,
    micMuted,
    audioMuted,
    micEnabled: !micMuted,
    cameraEnabled,
    screenSharing,
    localStream,
    cameraStream,
    screenStream,
    remotePeers,
    remoteVoiceStates,
    callError,
    startCall,
    acceptIncomingCall,
    declineIncomingCall,
    leaveCall,
    toggleMicMute,
    toggleAudioMute,
    toggleMic: toggleMicMute,
    toggleCamera,
    toggleScreenShare,
    stopScreenShare,
    connectToPeer,
  };
}