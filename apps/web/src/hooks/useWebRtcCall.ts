import { useCallback, useEffect, useState } from "react";
import { chatSocket, type CallScope, type CallSignalPayload } from "../services/ws";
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

export interface ScreenShareQuality {
  width: number;
  height: number;
  frameRate: number;
}

interface ActiveSession {
  scope: CallScope;
  targetId: string;
}

let activeSessionState: ActiveSession | null = null;
let activeLocalStream: MediaStream | null = null;
let activeScreenStream: MediaStream | null = null;
const peerConnections = new Map<string, RTCPeerConnection>();
const queuedIceCandidates = new Map<string, RTCIceCandidateInit[]>();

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
  const [remotePeers, setRemotePeers] = useState<RemotePeerStream[]>([]);
  const [callError, setCallError] = useState<string | null>(null);

  const audioInputId = devicePrefs?.audioInputId || "";
  const videoInputId = devicePrefs?.videoInputId || "";

  const applyMicTrackState = useCallback((muted: boolean) => {
    activeLocalStream?.getAudioTracks().forEach((t: MediaStreamTrack) => {
      t.enabled = !muted;
    });
  }, []);

  const upsertRemoteStream = useCallback((peerId: string, stream: MediaStream) => {
    setRemotePeers((prev) => {
      const idx = prev.findIndex((p) => p.userId === peerId);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { userId: peerId, stream };
        return next;
      }
      return [...prev, { userId: peerId, stream }];
    });
  }, []);

  const removeRemotePeer = useCallback((peerId: string) => {
    const pc = peerConnections.get(peerId);
    if (pc) {
      pc.close();
      peerConnections.delete(peerId);
    }
    queuedIceCandidates.delete(peerId);
    setRemotePeers((prev) => prev.filter((p) => p.userId !== peerId));
  }, []);

  const cleanupAllMediaAndPeers = useCallback(() => {
    peerConnections.forEach((pc: RTCPeerConnection) => {
      pc.close();
    });
    peerConnections.clear();
    queuedIceCandidates.clear();

    if (activeScreenStream) {
      activeScreenStream.getTracks().forEach((t: MediaStreamTrack) => t.stop());
      activeScreenStream = null;
    }

    if (activeLocalStream) {
      activeLocalStream.getTracks().forEach((t: MediaStreamTrack) => t.stop());
      activeLocalStream = null;
    }

    activeSessionState = null;
    setLocalStream(null);
    setRemotePeers([]);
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

        const videoConstraint: MediaTrackConstraints | boolean = withVideo
          ? videoInputId
            ? { deviceId: { exact: videoInputId }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : { width: { ideal: 1280 }, height: { ideal: 720 } }
          : false;

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraint,
          video: videoConstraint,
        });

        const shouldMuteMic = micMuted || audioMuted;
        stream.getAudioTracks().forEach((t: MediaStreamTrack) => {
          t.enabled = !shouldMuteMic;
        });

        activeLocalStream = stream;
        setLocalStream(stream);
        setCameraEnabled(withVideo);
        return stream;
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

  const getOrCreatePeerConnection = useCallback(
    (peerId: string, scope: CallScope, targetId: string) => {
      const existing = peerConnections.get(peerId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(RTC_CONFIG);
      const remoteStream = new MediaStream();
      upsertRemoteStream(peerId, remoteStream);

      if (activeLocalStream) {
        activeLocalStream.getTracks().forEach((track: MediaStreamTrack) => {
          pc.addTrack(track, activeLocalStream!);
        });
      }

      pc.ontrack = (ev) => {
        if (ev.streams && ev.streams[0]) {
          ev.streams[0].getTracks().forEach((track: MediaStreamTrack) => {
            if (!remoteStream.getTracks().some((existingTrack) => existingTrack.id === track.id)) {
              remoteStream.addTrack(track);
            }
          });
          upsertRemoteStream(peerId, remoteStream);
        } else if (ev.track) {
          remoteStream.addTrack(ev.track);
          upsertRemoteStream(peerId, remoteStream);
        }
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          try {
            chatSocket.sendIceCandidate(scope, targetId, ev.candidate.toJSON(), peerId);
          } catch {
            // ignora se socket desconectou
          }
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" || pc.connectionState === "closed") {
          removeRemotePeer(peerId);
        }
      };

      peerConnections.set(peerId, pc);
      return pc;
    },
    [removeRemotePeer, upsertRemoteStream]
  );

  const createAndSendOffer = useCallback(
    async (peerId: string, scope: CallScope, targetId: string) => {
      const pc = getOrCreatePeerConnection(peerId, scope, targetId);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      chatSocket.sendOffer(scope, targetId, offer, peerId);
    },
    [getOrCreatePeerConnection]
  );

  const startCall = useCallback(
    async (scope: CallScope, targetId: string, withVideo = false) => {
      await ensureLocalAudioStream(withVideo);
      const nextSession = { scope, targetId };
      activeSessionState = nextSession;
      setSession(nextSession);
      setIncomingCall(null);

      if (scope === "dm") {
        chatSocket.startDmCall(targetId, withVideo);
      } else {
        chatSocket.sendRaw({ type: "voice:join", channelId: targetId });
      }
    },
    [ensureLocalAudioStream]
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
    const stream = activeLocalStream;
    if (!stream) return;

    if (!cameraEnabled) {
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({
          video: videoInputId ? { deviceId: { exact: videoInputId } } : true,
        });
        const videoTrack = camStream.getVideoTracks()[0];
        if (!videoTrack) return;

        if (activeScreenStream) {
          activeScreenStream.getTracks().forEach((t: MediaStreamTrack) => t.stop());
          activeScreenStream = null;
          setScreenSharing(false);
        }

        stream.getVideoTracks().forEach((t: MediaStreamTrack) => {
          t.stop();
          stream.removeTrack(t);
        });
        stream.addTrack(videoTrack);

        peerConnections.forEach((pc: RTCPeerConnection) => {
          const sender = pc.getSenders().find((item) => item.track?.kind === "video");
          if (sender) {
            void sender.replaceTrack(videoTrack);
          } else {
            pc.addTrack(videoTrack, stream);
          }
        });

        setCameraEnabled(true);
      } catch (err) {
        setCallError(err instanceof Error ? err.message : "Erro ao ativar câmera.");
      }
    } else {
      stream.getVideoTracks().forEach((t: MediaStreamTrack) => {
        t.stop();
        stream.removeTrack(t);
      });
      peerConnections.forEach((pc: RTCPeerConnection) => {
        const sender = pc.getSenders().find((item) => item.track?.kind === "video");
        if (sender) {
          void sender.replaceTrack(null);
        }
      });
      setCameraEnabled(false);
    }
  }, [cameraEnabled, videoInputId]);

  const stopScreenShare = useCallback(() => {
    const stream = activeLocalStream;
    activeScreenStream?.getTracks().forEach((t: MediaStreamTrack) => t.stop());
    activeScreenStream = null;

    if (stream) {
      stream.getVideoTracks().forEach((t: MediaStreamTrack) => {
        t.stop();
        stream.removeTrack(t);
      });
    }

    peerConnections.forEach((pc: RTCPeerConnection) => {
      const sender = pc.getSenders().find((item) => item.track?.kind === "video");
      if (sender) {
        void sender.replaceTrack(null);
      }
    });
    setScreenSharing(false);
  }, []);

  const updateScreenShareQuality = useCallback(async (quality: ScreenShareQuality) => {
    const stream = activeLocalStream;
    const screenTrack = activeScreenStream?.getVideoTracks()[0] || stream?.getVideoTracks()[0];
    if (!stream || !screenTrack) return;

    setCallError(null);
    try {
      await screenTrack.applyConstraints({
        width: { ideal: quality.width, max: quality.width },
        height: { ideal: quality.height, max: quality.height },
        frameRate: { ideal: quality.frameRate, max: quality.frameRate },
      });

      peerConnections.forEach((pc: RTCPeerConnection) => {
        const sender = pc.getSenders().find((item) => item.track?.kind === "video");
        if (sender && sender.track !== screenTrack) {
          void sender.replaceTrack(screenTrack);
        }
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
      const stream = activeLocalStream;
      if (!stream) return;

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

          activeScreenStream = displayStream;

          stream.getVideoTracks().forEach((t: MediaStreamTrack) => {
            t.stop();
            stream.removeTrack(t);
          });
          stream.addTrack(screenTrack);

          peerConnections.forEach((pc: RTCPeerConnection) => {
            const sender = pc.getSenders().find((item) => item.track?.kind === "video");
            if (sender) {
              void sender.replaceTrack(screenTrack);
            } else {
              pc.addTrack(screenTrack, stream);
            }
          });

          setCameraEnabled(false);
          setScreenSharing(true);

          screenTrack.onended = () => {
            setScreenSharing(false);
            activeScreenStream = null;
          };
        } catch (err) {
          setCallError(err instanceof Error ? err.message : "Erro ao compartilhar tela.");
        }
      } else {
        stopScreenShare();
      }
    },
    [screenSharing, stopScreenShare, updateScreenShareQuality]
  );

  useEffect(() => {
    const unsub = chatSocket.onEvent(async (ev: any) => {
      if (!ev || typeof ev !== "object") return;

      if (ev.type === "call:incoming") {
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
      } else if (ev.type === "webrtc:offer") {
        const payload = (ev.data || ev) as CallSignalPayload;
        const current = activeSessionState;
        if (!current || !payload?.offer || !payload.fromUserId) return;

        const pc = getOrCreatePeerConnection(payload.fromUserId, current.scope, current.targetId);
        await pc.setRemoteDescription(new RTCSessionDescription(payload.offer));

        const queued = queuedIceCandidates.get(payload.fromUserId) || [];
        for (const cand of queued) {
          await pc.addIceCandidate(new RTCIceCandidate(cand));
        }
        queuedIceCandidates.delete(payload.fromUserId);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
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
    remotePeers,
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
  };
}