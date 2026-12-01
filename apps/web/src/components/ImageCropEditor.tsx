import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent } from "react";

export type CropShape = "circle" | "rounded";

export interface CropTransform {
  zoom: number;
  offsetX: number;
  offsetY: number;
}

interface ImageCropEditorProps {
  initialSrc?: string;
  shape?: CropShape;
  onChange: (payload: { src: string | null; isGif: boolean; transform: CropTransform }) => void;
  onError?: (message: string) => void;
}

function detectIsGif(src: string): boolean {
  const lower = src.trim().toLowerCase();
  return lower.startsWith("data:image/gif") || lower.endsWith(".gif") || lower.includes(".gif?");
}

export function ImageCropEditor({
  initialSrc = "",
  shape = "rounded",
  onChange,
  onError,
}: ImageCropEditorProps) {
  const [rawSrc, setRawSrc] = useState<string>(initialSrc);
  const [urlInput, setUrlInput] = useState<string>(
    initialSrc.startsWith("data:") ? "" : initialSrc
  );
  const [isGif, setIsGif] = useState<boolean>(() => detectIsGif(initialSrc));
  const [zoom, setZoom] = useState<number>(1);
  const [offsetX, setOffsetX] = useState<number>(0);
  const [offsetY, setOffsetY] = useState<number>(0);
  const [imageLoaded, setImageLoaded] = useState<boolean>(false);

  const lastInitialSrcRef = useRef<string>(initialSrc);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragStateRef = useRef<{
    dragging: boolean;
    startX: number;
    startY: number;
    startOffsetX: number;
    startOffsetY: number;
  }>({
    dragging: false,
    startX: 0,
    startY: 0,
    startOffsetX: 0,
    startOffsetY: 0,
  });

  useEffect(() => {
    if (initialSrc === lastInitialSrcRef.current) return;
    lastInitialSrcRef.current = initialSrc;
    setRawSrc(initialSrc);
    setUrlInput(initialSrc.startsWith("data:") ? "" : initialSrc);
    setIsGif(detectIsGif(initialSrc));
    setZoom(1);
    setOffsetX(0);
    setOffsetY(0);
    setImageLoaded(false);
  }, [initialSrc]);

  function exportCroppedImage(
    nextZoom = zoom,
    nextOffsetX = offsetX,
    nextOffsetY = offsetY
  ): string | null {
    const img = imgRef.current;
    if (!rawSrc) return null;
    if (isGif || !imageLoaded || !img || !img.naturalWidth || !img.naturalHeight) {
      return rawSrc;
    }

    try {
      const outputSize = 256;
      const canvas = document.createElement("canvas");
      canvas.width = outputSize;
      canvas.height = outputSize;
      const ctx = canvas.getContext("2d");
      if (!ctx) return rawSrc;

      ctx.clearRect(0, 0, outputSize, outputSize);

      if (shape === "circle") {
        ctx.beginPath();
        ctx.arc(outputSize / 2, outputSize / 2, outputSize / 2, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
      } else {
        const r = 44;
        ctx.beginPath();
        ctx.roundRect(0, 0, outputSize, outputSize, r);
        ctx.closePath();
        ctx.clip();
      }

      const imgRatio = img.naturalWidth / img.naturalHeight;
      let baseW = outputSize;
      let baseH = outputSize;
      if (imgRatio > 1) {
        baseW = outputSize * imgRatio;
      } else {
        baseH = outputSize / imgRatio;
      }

      const drawW = baseW * nextZoom;
      const drawH = baseH * nextZoom;
      const maxShiftX =
        Math.max(0, (drawW - outputSize) / 2) + outputSize * 0.35 * (nextZoom - 1);
      const maxShiftY =
        Math.max(0, (drawH - outputSize) / 2) + outputSize * 0.35 * (nextZoom - 1);

      const shiftX = (nextOffsetX / 100) * Math.max(maxShiftX, outputSize * 0.25);
      const shiftY = (nextOffsetY / 100) * Math.max(maxShiftY, outputSize * 0.25);

      const dx = (outputSize - drawW) / 2 + shiftX;
      const dy = (outputSize - drawH) / 2 + shiftY;

      ctx.drawImage(img, dx, dy, drawW, drawH);
      return canvas.toDataURL("image/png");
    } catch {
      return rawSrc;
    }
  }

  function emitCurrent(
    nextZoom = zoom,
    nextOffsetX = offsetX,
    nextOffsetY = offsetY
  ) {
    if (!rawSrc) {
      onChangeRef.current({
        src: null,
        isGif: false,
        transform: { zoom: 1, offsetX: 0, offsetY: 0 },
      });
      return;
    }
    const nextSrc = isGif ? rawSrc : exportCroppedImage(nextZoom, nextOffsetX, nextOffsetY);
    onChangeRef.current({
      src: nextSrc,
      isGif,
      transform: { zoom: nextZoom, offsetX: nextOffsetX, offsetY: nextOffsetY },
    });
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      onErrorRef.current?.("Selecione uma imagem ou GIF (PNG, JPG, WEBP ou GIF).");
      return;
    }

    if (file.size > 3 * 1024 * 1024) {
      onErrorRef.current?.("Use uma imagem ou GIF de até 3 MB.");
      return;
    }

    const fileIsGif = file.type === "image/gif" || file.name.toLowerCase().endsWith(".gif");
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        onErrorRef.current?.("");
        setImageLoaded(false);
        setIsGif(fileIsGif);
        setZoom(1);
        setOffsetX(0);
        setOffsetY(0);
        setRawSrc(reader.result);
        onChangeRef.current({
          src: reader.result,
          isGif: fileIsGif,
          transform: { zoom: 1, offsetX: 0, offsetY: 0 },
        });
      }
    };
    reader.readAsDataURL(file);
  }

  function handleApplyUrl() {
    const cleaned = urlInput.trim();
    if (!cleaned) {
      handleClear();
      return;
    }
    const gifFlag = detectIsGif(cleaned);
    onErrorRef.current?.("");
    setImageLoaded(false);
    setIsGif(gifFlag);
    setZoom(1);
    setOffsetX(0);
    setOffsetY(0);
    setRawSrc(cleaned);
    onChangeRef.current({
      src: cleaned,
      isGif: gifFlag,
      transform: { zoom: 1, offsetX: 0, offsetY: 0 },
    });
  }

  function handleClear() {
    setRawSrc("");
    setUrlInput("");
    setIsGif(false);
    setZoom(1);
    setOffsetX(0);
    setOffsetY(0);
    setImageLoaded(false);
    onErrorRef.current?.("");
    onChangeRef.current({
      src: null,
      isGif: false,
      transform: { zoom: 1, offsetX: 0, offsetY: 0 },
    });
  }

  function handlePointerDown(e: PointerEvent<HTMLDivElement>) {
    if (!rawSrc) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      startOffsetX: offsetX,
      startOffsetY: offsetY,
    };
  }

  function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!dragStateRef.current.dragging) return;
    const dx = e.clientX - dragStateRef.current.startX;
    const dy = e.clientY - dragStateRef.current.startY;
    const nextX = Math.round(Math.max(-100, Math.min(100, dragStateRef.current.startOffsetX + dx * 0.9)));
    const nextY = Math.round(Math.max(-100, Math.min(100, dragStateRef.current.startOffsetY + dy * 0.9)));
    setOffsetX(nextX);
    setOffsetY(nextY);
  }

  function handlePointerUp(e: PointerEvent<HTMLDivElement>) {
    if (!dragStateRef.current.dragging) return;
    dragStateRef.current.dragging = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignora se já liberado
    }
    emitCurrent(zoom, offsetX, offsetY);
  }

  const stageSize = 164;
  const translatePxX = (offsetX / 100) * (stageSize * 0.35);
  const translatePxY = (offsetY / 100) * (stageSize * 0.35);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          title={rawSrc ? "Arraste para ajustar a posição" : "Nenhuma imagem selecionada"}
          style={{
            position: "relative",
            width: stageSize,
            height: stageSize,
            borderRadius: shape === "circle" ? "50%" : 24,
            overflow: "hidden",
            background: "#090c0f",
            border: "2px solid #222933",
            cursor: rawSrc ? "grab" : "default",
            touchAction: "none",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          {rawSrc ? (
            <img
              ref={imgRef}
              src={rawSrc}
              alt="Prévia do recorte"
              draggable={false}
              onLoad={() => {
                setImageLoaded(true);
              }}
              onError={() => {
                setImageLoaded(false);
                onErrorRef.current?.("Não foi possível carregar a imagem ou GIF.");
              }}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                transform: `translate(${translatePxX}px, ${translatePxY}px) scale(${zoom})`,
                transformOrigin: "center center",
                userSelect: "none",
                pointerEvents: "none",
              }}
            />
          ) : (
            <span style={{ fontSize: 11, color: "#9aa5b4", textAlign: "center", padding: 10 }}>
              Sem imagem
            </span>
          )}
        </div>

        <div style={{ flex: 1, minWidth: 180, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <label
              style={{
                background: "#1d232b",
                border: "1px solid #222933",
                borderRadius: 6,
                padding: "7px 11px",
                fontSize: 12,
                fontWeight: 600,
                color: "#f3f6f9",
                cursor: "pointer",
              }}
            >
              Enviar foto / GIF
              <input
                type="file"
                accept="image/*,.gif"
                onChange={handleFileChange}
                style={{ display: "none" }}
              />
            </label>

            {rawSrc && (
              <button
                type="button"
                onClick={handleClear}
                style={{
                  background: "#1d232b",
                  border: "1px solid #222933",
                  borderRadius: 6,
                  padding: "7px 10px",
                  fontSize: 12,
                  color: "#f87171",
                  cursor: "pointer",
                }}
              >
                Remover
              </button>
            )}
          </div>

          <div style={{ display: "flex", gap: 6 }}>
            <input
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Ou cole a URL da imagem / GIF..."
              style={{
                flex: 1,
                minWidth: 0,
                padding: "7px 9px",
                borderRadius: 6,
                border: "1px solid #222933",
                background: "#090c0f",
                color: "#f3f6f9",
                fontSize: 12,
              }}
            />
            <button
              type="button"
              onClick={handleApplyUrl}
              style={{
                padding: "7px 10px",
                borderRadius: 6,
                border: "none",
                background: "#1d232b",
                color: "#4ade80",
                fontSize: 11,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Usar URL
            </button>
          </div>

          {isGif && (
            <div style={{ fontSize: 11, color: "#4ade80" }}>
              GIF detectado: animação preservada com ajuste de tamanho e posição.
            </div>
          )}
        </div>
      </div>

      {rawSrc && (
        <div
          style={{
            background: "#090c0f",
            border: "1px solid #222933",
            borderRadius: 8,
            padding: 10,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 11, color: "#9aa5b4" }}>
              Dimensionamento (Zoom): <strong style={{ color: "#4ade80" }}>{zoom.toFixed(2)}x</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setOffsetX(0);
                setOffsetY(0);
                emitCurrent(1, 0, 0);
              }}
              style={{
                background: "#1d232b",
                border: "1px solid #222933",
                borderRadius: 4,
                color: "#9aa5b4",
                fontSize: 10,
                padding: "2px 6px",
                cursor: "pointer",
              }}
            >
              Resetar enquadramento
            </button>
          </div>
          <input
            type="range"
            min={1}
            max={3}
            step={0.05}
            value={zoom}
            onChange={(e) => {
              const nextZ = Number(e.target.value);
              setZoom(nextZ);
            }}
            onPointerUp={() => emitCurrent(zoom, offsetX, offsetY)}
            onKeyUp={() => emitCurrent(zoom, offsetX, offsetY)}
            style={{ width: "100%", accentColor: "#16a34a", cursor: "pointer" }}
          />

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div>
              <div style={{ fontSize: 11, color: "#9aa5b4", marginBottom: 4 }}>
                Posição horizontal ({offsetX}%)
              </div>
              <input
                type="range"
                min={-100}
                max={100}
                step={1}
                value={offsetX}
                onChange={(e) => {
                  const nextX = Number(e.target.value);
                  setOffsetX(nextX);
                }}
                onPointerUp={() => emitCurrent(zoom, offsetX, offsetY)}
                onKeyUp={() => emitCurrent(zoom, offsetX, offsetY)}
                style={{ width: "100%", accentColor: "#16a34a", cursor: "pointer" }}
              />
            </div>

            <div>
              <div style={{ fontSize: 11, color: "#9aa5b4", marginBottom: 4 }}>
                Posição vertical ({offsetY}%)
              </div>
              <input
                type="range"
                min={-100}
                max={100}
                step={1}
                value={offsetY}
                onChange={(e) => {
                  const nextY = Number(e.target.value);
                  setOffsetY(nextY);
                }}
                onPointerUp={() => emitCurrent(zoom, offsetX, offsetY)}
                onKeyUp={() => emitCurrent(zoom, offsetX, offsetY)}
                style={{ width: "100%", accentColor: "#16a34a", cursor: "pointer" }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}