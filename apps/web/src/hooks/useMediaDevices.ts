import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "calvos_chat_media_devices_v1";

export interface MediaDevicePreferences {
  audioInputId: string;
  audioOutputId: string;
  videoInputId: string;
}

const DEFAULT_PREFS: MediaDevicePreferences = {
  audioInputId: "",
  audioOutputId: "",
  videoInputId: "",
};

function loadPreferences(): MediaDevicePreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw);
    return {
      audioInputId: typeof parsed?.audioInputId === "string" ? parsed.audioInputId : "",
      audioOutputId: typeof parsed?.audioOutputId === "string" ? parsed.audioOutputId : "",
      videoInputId: typeof parsed?.videoInputId === "string" ? parsed.videoInputId : "",
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function useMediaDevices() {
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [videoInputs, setVideoInputs] = useState<MediaDeviceInfo[]>([]);
  const [prefs, setPrefs] = useState<MediaDevicePreferences>(() => loadPreferences());
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    setIsRefreshing(true);
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setAudioInputs(devices.filter((d) => d.kind === "audioinput"));
      setAudioOutputs(devices.filter((d) => d.kind === "audiooutput"));
      setVideoInputs(devices.filter((d) => d.kind === "videoinput"));
      setPermissionError(null);
    } catch (err) {
      setPermissionError(
        err instanceof Error ? err.message : "Não foi possível listar os dispositivos de mídia."
      );
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  const requestDeviceLabelsPermission = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) return;
    try {
      const tempStream = await navigator.mediaDevices.getUserMedia({
        audio: prefs.audioInputId ? { deviceId: { exact: prefs.audioInputId } } : true,
        video: false,
      });
      tempStream.getTracks().forEach((t) => t.stop());
      await refreshDevices();
    } catch (err) {
      setPermissionError(
        err instanceof Error
          ? err.message
          : "Permissão de microfone negada ou dispositivo indisponível."
      );
    }
  }, [prefs.audioInputId, refreshDevices]);

  useEffect(() => {
    void refreshDevices();

    const handleDeviceChange = () => {
      void refreshDevices();
    };

    navigator.mediaDevices?.addEventListener("devicechange", handleDeviceChange);
    return () => {
      navigator.mediaDevices?.removeEventListener("devicechange", handleDeviceChange);
    };
  }, [refreshDevices]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // ignora erro de quota
    }
  }, [prefs]);

  const setAudioInputId = useCallback((deviceId: string) => {
    setPrefs((prev) => ({ ...prev, audioInputId: deviceId }));
  }, []);

  const setAudioOutputId = useCallback((deviceId: string) => {
    setPrefs((prev) => ({ ...prev, audioOutputId: deviceId }));
  }, []);

  const setVideoInputId = useCallback((deviceId: string) => {
    setPrefs((prev) => ({ ...prev, videoInputId: deviceId }));
  }, []);

  return {
    audioInputs,
    audioOutputs,
    videoInputs,
    prefs,
    permissionError,
    isRefreshing,
    refreshDevices,
    requestDeviceLabelsPermission,
    setAudioInputId,
    setAudioOutputId,
    setVideoInputId,
  };
}

export async function applyAudioOutputDevice(
  element: HTMLMediaElement | null | undefined,
  deviceId: string
) {
  if (!element || !deviceId) return;
  const sinkCapable = element as HTMLMediaElement & {
    setSinkId?: (id: string) => Promise<void>;
  };
  if (typeof sinkCapable.setSinkId === "function") {
    try {
      await sinkCapable.setSinkId(deviceId);
    } catch {
      // Ignora caso o navegador ou política bloqueie troca de saída
    }
  }
}