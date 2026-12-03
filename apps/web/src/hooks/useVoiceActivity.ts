import { useEffect, useState } from "react";

interface AudioStreamEntry {
  userId: string;
  stream: MediaStream | null;
  muted?: boolean;
}

export function useVoiceActivity(
  entries: AudioStreamEntry[],
  threshold = 0.035
): Set<string> {
  const [speakingIds, setSpeakingIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const validEntries = entries.filter(
      (e) => e.stream && !e.muted && e.stream.getAudioTracks().some((t) => t.enabled && !t.muted)
    );

    if (validEntries.length === 0) {
      setSpeakingIds(new Set());
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioCtx();
      void ctx.resume().catch(() => {});
    } catch {
      return;
    }

    const analysers: Array<{
      userId: string;
      analyser: AnalyserNode;
      data: Uint8Array<ArrayBuffer>;
      source: MediaStreamAudioSourceNode;
    }> = [];

    for (const entry of validEntries) {
      try {
        const audioStream = new MediaStream(entry.stream!.getAudioTracks());
        const source = ctx.createMediaStreamSource(audioStream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.6;
        source.connect(analyser);
        const data = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        analysers.push({ userId: entry.userId, analyser, data, source });
      } catch {
        // Ignora streams sem permissão ou sem trilha de áudio ativa
      }
    }

    if (analysers.length === 0) {
      void ctx.close().catch(() => {});
      return;
    }

    let rafId = 0;
    let lastUpdate = 0;

    const tick = (now: number) => {
      if (ctx && ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }

      if (now - lastUpdate >= 90) {
        lastUpdate = now;
        const activeSpeakers = new Set<string>();

        for (const item of analysers) {
          item.analyser.getByteTimeDomainData(item.data);
          let sumSq = 0;
          for (let i = 0; i < item.data.length; i++) {
            const norm = (item.data[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / item.data.length);
          if (rms > threshold) {
            activeSpeakers.add(item.userId);
          }
        }

        setSpeakingIds((prev) => {
          if (prev.size === activeSpeakers.size) {
            let same = true;
            for (const id of activeSpeakers) {
              if (!prev.has(id)) {
                same = false;
                break;
              }
            }
            if (same) return prev;
          }
          return activeSpeakers;
        });
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      for (const item of analysers) {
        try {
          item.source.disconnect();
        } catch {
          // ignora
        }
      }
      if (ctx) {
        void ctx.close().catch(() => {});
      }
    };
  }, [entries, threshold]);

  return speakingIds;
}