import { useEffect, useRef, useState } from "react";
import { applyAudioOutputDevice } from "./useMediaDevices";

export function usePeerVolumeGain({
  stream,
  volumePercent,
  muted,
  audioOutputId,
  fallbackAudioRef,
}: {
  stream?: MediaStream | null;
  volumePercent: number;
  muted: boolean;
  audioOutputId?: string;
  fallbackAudioRef: React.RefObject<HTMLMediaElement | null>;
}) {
  const gainNodeRef = useRef<GainNode | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const outAudioRef = useRef<HTMLAudioElement | null>(null);
  const usingWebAudioRef = useRef<boolean>(false);
  // O stream remoto é o mesmo objeto do início ao fim da chamada; as tracks
  // chegam depois, sem mudar a identidade. Sem escutar addtrack/removetrack,
  // o efeito abaixo roda uma vez (sem track de áudio) e nunca mais.
  const [trackVersion, setTrackVersion] = useState(0);

  useEffect(() => {
    if (!stream) return;
    const bump = () => setTrackVersion((v) => v + 1);
    stream.addEventListener("addtrack", bump);
    stream.addEventListener("removetrack", bump);
    return () => {
      stream.removeEventListener("addtrack", bump);
      stream.removeEventListener("removetrack", bump);
    };
  }, [stream]);

  useEffect(() => {
    const hasAudioTracks = Boolean(stream && stream.getAudioTracks().length > 0);
    if (!stream || !hasAudioTracks) {
      usingWebAudioRef.current = false;
      if (outAudioRef.current) {
        outAudioRef.current.srcObject = null;
      }
      if (fallbackAudioRef.current) {
        fallbackAudioRef.current.muted = muted;
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!AudioCtx) {
      usingWebAudioRef.current = false;
      if (fallbackAudioRef.current) {
        fallbackAudioRef.current.muted = muted;
        fallbackAudioRef.current.volume = Math.min(1, Math.max(0, volumePercent / 100));
      }
      return;
    }

    const ctx = new AudioCtx();
    ctxRef.current = ctx;

    // AudioContext criado fora de um gesto direto nasce "suspended" no
    // Chrome/Electron. Só silencia o <audio> de fallback quando o caminho
    // do gain estiver realmente rodando; se estiver suspenso, quem toca é
    // o fallback (senão os dois ficam mudos e a chamada fica sem áudio).
    const syncFallbackMute = () => {
      const running = ctx.state === "running";
      usingWebAudioRef.current = running;
      if (fallbackAudioRef.current) {
        fallbackAudioRef.current.muted = running ? true : muted;
      }
    };
    ctx.onstatechange = syncFallbackMute;
    syncFallbackMute();
    void ctx.resume().then(syncFallbackMute).catch(syncFallbackMute);

    const source = ctx.createMediaStreamSource(stream);
    const gain = ctx.createGain();
    const dest = ctx.createMediaStreamDestination();

    gain.gain.value = muted ? 0 : Math.max(0, Math.min(2, volumePercent / 100));
    source.connect(gain);
    gain.connect(dest);
    gainNodeRef.current = gain;

    const audioEl = new Audio();
    audioEl.autoplay = true;
    audioEl.srcObject = dest.stream;
    outAudioRef.current = audioEl;

    if (audioOutputId) {
      void applyAudioOutputDevice(audioEl, audioOutputId);
    }

    void audioEl.play().catch(() => {});

    return () => {
      ctx.onstatechange = null;
      usingWebAudioRef.current = false;
      audioEl.pause();
      audioEl.srcObject = null;
      outAudioRef.current = null;
      gainNodeRef.current = null;
      void ctx.close().catch(() => {});
      ctxRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream, trackVersion]);

  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = muted ? 0 : Math.max(0, Math.min(2, volumePercent / 100));
    }
    if (fallbackAudioRef.current) {
      if (usingWebAudioRef.current) {
        fallbackAudioRef.current.muted = true;
      } else {
        fallbackAudioRef.current.muted = muted;
        fallbackAudioRef.current.volume = Math.min(1, Math.max(0, volumePercent / 100));
      }
    }
  }, [fallbackAudioRef, muted, volumePercent]);

  useEffect(() => {
    if (!audioOutputId) return;
    if (outAudioRef.current) {
      void applyAudioOutputDevice(outAudioRef.current, audioOutputId);
    }
    if (fallbackAudioRef.current) {
      void applyAudioOutputDevice(fallbackAudioRef.current, audioOutputId);
    }
  }, [audioOutputId, fallbackAudioRef]);
}