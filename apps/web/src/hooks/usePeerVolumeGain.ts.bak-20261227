import { useEffect, useRef } from "react";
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

    // Silencia o elemento <audio> de fallback para não tocar em paralelo com o Web Audio gain
    if (fallbackAudioRef.current) {
      fallbackAudioRef.current.muted = true;
    }
    usingWebAudioRef.current = true;

    const ctx = new AudioCtx();
    ctxRef.current = ctx;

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
      usingWebAudioRef.current = false;
      audioEl.pause();
      audioEl.srcObject = null;
      outAudioRef.current = null;
      gainNodeRef.current = null;
      void ctx.close().catch(() => {});
      ctxRef.current = null;
    };
  }, [stream]);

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