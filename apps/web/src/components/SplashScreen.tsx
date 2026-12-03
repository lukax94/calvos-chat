import type { CSSProperties } from "react";

interface SplashScreenProps {
  visible: boolean;
  statusText?: string;
}

const BAR_SPECS = [
  { height: 14, delay: "0ms" },
  { height: 26, delay: "120ms" },
  { height: 38, delay: "240ms" },
  { height: 22, delay: "360ms" },
  { height: 12, delay: "480ms" },
];

export function SplashScreen({
  visible,
  statusText = "Inicializando Calvo's Chat...",
}: SplashScreenProps) {
  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        background: "radial-gradient(circle at 50% 35%, #11151a 0%, #090c0f 75%)",
        color: "#f3f6f9",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 20,
        fontFamily: "system-ui, sans-serif",
      }}
    >
      <style>{`
        @keyframes calvoBarPulse {
          0%, 100% {
            transform: scaleY(0.45);
            opacity: 0.55;
          }
          50% {
            transform: scaleY(1.08);
            opacity: 1;
          }
        }
      `}</style>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 14,
          padding: "18px 22px",
          borderRadius: 18,
          background: "#11151a",
          border: "1px solid #222933",
          boxShadow: "0 18px 45px rgba(0, 0, 0, 0.55)",
        }}
      >
        {/* Silhueta minimalista em verde com brilho no topo */}
        <svg
          width="68"
          height="68"
          viewBox="0 0 80 80"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M40 12C26.5 12 18 21.5 18 35.5C18 41.5 20.2 46.2 22.8 49.5C21.2 50.3 20.3 52.2 20.8 54.6C21.3 57 22.9 58.6 24.8 59.1C26.4 63.4 29.4 66.5 32.8 68H47.2C50.6 66.5 53.6 63.4 55.2 59.1C57.1 58.6 58.7 57 59.2 54.6C59.7 52.2 58.8 50.3 57.2 49.5C59.8 46.2 62 41.5 62 35.5C62 21.5 53.5 12 40 12Z"
            fill="#16a34a"
          />
          <path
            d="M27.5 23.5C30.8 18.8 35.4 16.5 40.5 16.5C44.5 16.5 48.2 18 51 20.5"
            stroke="#4ade80"
            strokeWidth="3.5"
            strokeLinecap="round"
          />
          <path
            d="M31 19.5C33.5 17.5 36.6 16.5 40 16.5"
            stroke="#dcfce7"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>

        {/* Barras animadas ao lado da silhueta */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 5,
            height: 44,
          }}
        >
          {BAR_SPECS.map((bar, idx) => {
            const barStyle: CSSProperties = {
              width: 5,
              height: bar.height,
              borderRadius: 999,
              background: idx % 2 === 0 ? "#4ade80" : "#16a34a",
              transformOrigin: "center",
              animation: `calvoBarPulse 950ms ease-in-out ${bar.delay} infinite`,
            };
            return <span key={idx} style={barStyle} />;
          })}
        </div>
      </div>

      <div style={{ textAlign: "center" }}>
        <div style={{ fontSize: 18, fontWeight: 700, letterSpacing: "-0.01em" }}>
          Calvo&apos;s Chat
        </div>
        <div style={{ fontSize: 12, color: "#9aa5b4", marginTop: 4 }}>{statusText}</div>
      </div>
    </div>
  );
}