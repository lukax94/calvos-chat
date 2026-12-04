import { useCallback, useEffect, useRef, type MutableRefObject } from "react";

function ensureActiveContext(ctxRef: MutableRefObject<AudioContext | null>): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  if (!ctxRef.current || ctxRef.current.state === "closed") {
    ctxRef.current = new AudioCtx();
  }
  if (ctxRef.current.state === "suspended") {
    void ctxRef.current.resume().catch(() => {});
  }
  return ctxRef.current;
}

function playTone(
  ctx: AudioContext,
  options: {
    freq: number;
    endFreq?: number;
    durationSec: number;
    delaySec?: number;
    type?: OscillatorType;
    gainPeak?: number;
  }
) {
  const startAt = ctx.currentTime + (options.delaySec ?? 0);
  const stopAt = startAt + options.durationSec;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = options.type ?? "sine";
  osc.frequency.setValueAtTime(options.freq, startAt);
  if (options.endFreq !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, options.endFreq), stopAt);
  }

  const peak = Math.min(0.35, Math.max(0.01, options.gainPeak ?? 0.16));
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(peak, startAt + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, stopAt);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startAt);
  osc.stop(stopAt + 0.02);
}

export function useSoundEffects(options?: { enabled?: boolean; isRinging?: boolean }) {
  const enabled = options?.enabled ?? true;
  const isRinging = options?.isRinging ?? false;

  const ctxRef = useRef<AudioContext | null>(null);
  const ringIntervalRef = useRef<number | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  useEffect(() => {
    if (typeof window === "undefined") return;

    const unlock = () => {
      const ctx = ensureActiveContext(ctxRef);
      if (ctx && ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
    };

    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock, { passive: true });
    window.addEventListener("focus", unlock, { passive: true });

    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      window.removeEventListener("focus", unlock);
    };
  }, []);

  const runWithCtx = useCallback((fn: (ctx: AudioContext) => void) => {
    if (!enabledRef.current) return;
    const ctx = ensureActiveContext(ctxRef);
    if (!ctx) return;

    if (ctx.state === "suspended") {
      void ctx
        .resume()
        .then(() => {
          if (enabledRef.current) fn(ctx);
        })
        .catch(() => {});
    } else {
      fn(ctx);
    }
  }, []);

  const playMessageReceived = useCallback(() => {
    runWithCtx((ctx) => {
      playTone(ctx, {
        freq: 587.33,
        endFreq: 783.99,
        durationSec: 0.095,
        type: "sine",
        gainPeak: 0.16,
      });
    });
  }, [runWithCtx]);

  const playVoiceJoin = useCallback(() => {
    runWithCtx((ctx) => {
      playTone(ctx, {
        freq: 440,
        durationSec: 0.085,
        delaySec: 0,
        type: "triangle",
        gainPeak: 0.18,
      });
      playTone(ctx, {
        freq: 659.25,
        durationSec: 0.12,
        delaySec: 0.075,
        type: "triangle",
        gainPeak: 0.18,
      });
    });
  }, [runWithCtx]);

  const playVoiceLeave = useCallback(() => {
    runWithCtx((ctx) => {
      playTone(ctx, {
        freq: 587.33,
        durationSec: 0.085,
        delaySec: 0,
        type: "triangle",
        gainPeak: 0.16,
      });
      playTone(ctx, {
        freq: 392.0,
        durationSec: 0.12,
        delaySec: 0.075,
        type: "triangle",
        gainPeak: 0.16,
      });
    });
  }, [runWithCtx]);

  const playMicToggle = useCallback((mutedNow: boolean) => {
    const ctx = ensureActiveContext(ctxRef);
    if (!ctx) return;

    const trigger = () => {
      if (mutedNow) {
        playTone(ctx, {
          freq: 480,
          endFreq: 310,
          durationSec: 0.09,
          type: "sine",
          gainPeak: 0.15,
        });
      } else {
        playTone(ctx, {
          freq: 360,
          endFreq: 560,
          durationSec: 0.09,
          type: "sine",
          gainPeak: 0.15,
        });
      }
    };

    if (ctx.state === "suspended") {
      void ctx.resume().then(trigger).catch(() => {});
    } else {
      trigger();
    }
  }, []);

  const playAudioToggle = useCallback((mutedNow: boolean) => {
    const ctx = ensureActiveContext(ctxRef);
    if (!ctx) return;

    const trigger = () => {
      if (mutedNow) {
        playTone(ctx, {
          freq: 420,
          durationSec: 0.075,
          delaySec: 0,
          type: "triangle",
          gainPeak: 0.16,
        });
        playTone(ctx, {
          freq: 270,
          durationSec: 0.1,
          delaySec: 0.075,
          type: "triangle",
          gainPeak: 0.16,
        });
      } else {
        playTone(ctx, {
          freq: 330,
          durationSec: 0.075,
          delaySec: 0,
          type: "triangle",
          gainPeak: 0.16,
        });
        playTone(ctx, {
          freq: 523.25,
          durationSec: 0.1,
          delaySec: 0.075,
          type: "triangle",
          gainPeak: 0.16,
        });
      }
    };

    if (ctx.state === "suspended") {
      void ctx.resume().then(trigger).catch(() => {});
    } else {
      trigger();
    }
  }, []);

  const playRingPulse = useCallback(() => {
    runWithCtx((ctx) => {
      playTone(ctx, {
        freq: 740,
        durationSec: 0.15,
        delaySec: 0,
        type: "sine",
        gainPeak: 0.22,
      });
      playTone(ctx, {
        freq: 987.77,
        durationSec: 0.19,
        delaySec: 0.16,
        type: "sine",
        gainPeak: 0.22,
      });
    });
  }, [runWithCtx]);

  useEffect(() => {
    if (ringIntervalRef.current !== null) {
      window.clearInterval(ringIntervalRef.current);
      ringIntervalRef.current = null;
    }

    if (!enabled || !isRinging) return;

    playRingPulse();
    ringIntervalRef.current = window.setInterval(() => {
      playRingPulse();
    }, 1800);

    return () => {
      if (ringIntervalRef.current !== null) {
        window.clearInterval(ringIntervalRef.current);
        ringIntervalRef.current = null;
      }
    };
  }, [enabled, isRinging, playRingPulse]);

  useEffect(() => {
    return () => {
      if (ringIntervalRef.current !== null) {
        window.clearInterval(ringIntervalRef.current);
      }
      if (ctxRef.current && ctxRef.current.state !== "closed") {
        void ctxRef.current.close().catch(() => {});
      }
    };
  }, []);

  return {
    playMessageReceived,
    playVoiceJoin,
    playVoiceLeave,
    playMicToggle,
    playAudioToggle,
  };
}
