import { useEffect, useRef } from "react";

export const LOGIN_HOLIDAY_VIEWPORT_BACKGROUND = "#faf2e3";

interface PetalParticle {
  x: number;
  y: number;
  size: number;
  vx: number;
  vy: number;
  rot: number;
  vrot: number;
  phase: number;
  isGold: boolean;
}

/** 剪纸迎春 / 新年快乐 节日背景装扮层（复刻预览 effect4：宣纸肌理、团花窗格、祥云角花、红梅枝与朱砂金箔飘落）。 */
export function LoginHolidayBackground() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window === "undefined") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let rafId: number | null = null;
    let width = 0;
    let height = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let petals: PetalParticle[] = [];

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const seedPetals = () => {
      petals = [];
      const count = Math.min(26, Math.max(14, Math.floor((width * height) / 48000)));
      for (let i = 0; i < count; i += 1) {
        petals.push({
          x: Math.random() * width,
          y: Math.random() * height,
          size: 4 + Math.random() * 5,
          vx: -0.35 - Math.random() * 0.35,
          vy: 0.45 + Math.random() * 0.55,
          rot: Math.random() * Math.PI * 2,
          vrot: (Math.random() - 0.5) * 0.03,
          phase: Math.random() * Math.PI * 2,
          isGold: Math.random() > 0.72,
        });
      }
    };

    const stopAnimation = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      ctx.clearRect(0, 0, width, height);
    };

    const renderFrame = (timeMs: number) => {
      ctx.clearRect(0, 0, width, height);
      for (let i = 0; i < petals.length; i += 1) {
        const p = petals[i];
        p.x += p.vx + Math.sin(timeMs * 0.001 + p.phase) * 0.32;
        p.y += p.vy;
        p.rot += p.vrot;
        if (p.y > height + 16) {
          p.y = -16;
          p.x = Math.random() * (width + 120);
        }
        if (p.x < -20) {
          p.x = width + 16;
        }
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.isGold ? "rgba(214, 156, 56, 0.7)" : "rgba(201, 55, 40, 0.62)";
        if (p.isGold) {
          ctx.fillRect(-p.size * 0.45, -p.size * 0.45, p.size * 0.9, p.size * 0.9);
        } else {
          ctx.beginPath();
          ctx.ellipse(0, 0, p.size, p.size * 0.58, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      rafId = window.requestAnimationFrame(renderFrame);
    };

    const startIfAllowed = () => {
      if (reducedMotionQuery.matches) {
        stopAnimation();
        return;
      }
      if (rafId === null) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    resize();
    seedPetals();
    startIfAllowed();

    const handleResize = () => {
      resize();
      seedPetals();
    };
    const handleMotionChange = () => {
      startIfAllowed();
    };

    window.addEventListener("resize", handleResize);
    if (typeof reducedMotionQuery.addEventListener === "function") {
      reducedMotionQuery.addEventListener("change", handleMotionChange);
    } else {
      reducedMotionQuery.addListener(handleMotionChange);
    }

    return () => {
      stopAnimation();
      window.removeEventListener("resize", handleResize);
      if (typeof reducedMotionQuery.removeEventListener === "function") {
        reducedMotionQuery.removeEventListener("change", handleMotionChange);
      } else {
        reducedMotionQuery.removeListener(handleMotionChange);
      }
    };
  }, []);

  return (
    <div className="login-holiday-backdrop" aria-hidden="true">
      {/* 宣纸纤维肌理（纯内联 SVG filter） */}
      <svg className="login-holiday-paper-grain" width="100%" height="100%">
        <filter id="oms-holiday-xuan-noise">
          <feTurbulence type="fractalNoise" baseFrequency="0.75" numOctaves="3" stitchTiles="stitch" />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width="100%" height="100%" filter="url(#oms-holiday-xuan-noise)" opacity="0.24" />
      </svg>

      {/* 中心剪纸团花窗格 */}
      <div className="login-holiday-mandala-wrap">
        <svg className="login-holiday-mandala-svg" viewBox="0 0 400 400" fill="none">
          <circle cx="200" cy="200" r="186" stroke="#c93728" strokeWidth="4" strokeDasharray="12 6" />
          <circle cx="200" cy="200" r="168" stroke="#d69c38" strokeWidth="2" />
          <g stroke="#c93728" strokeWidth="3">
            <path d="M200 24 C216 56 216 96 200 124 C184 96 184 56 200 24 Z" fill="rgba(201,55,40,0.12)" />
            <path d="M200 276 C216 304 216 344 200 376 C184 344 184 304 200 276 Z" fill="rgba(201,55,40,0.12)" />
            <path d="M24 200 C56 184 96 184 124 200 C96 216 56 216 24 200 Z" fill="rgba(201,55,40,0.12)" />
            <path d="M276 200 C304 184 344 184 376 200 C344 216 304 216 276 200 Z" fill="rgba(201,55,40,0.12)" />
          </g>
          <g transform="rotate(45 200 200)" stroke="#c93728" strokeWidth="2.5">
            <path d="M200 36 C214 66 214 102 200 128 C186 102 186 66 200 36 Z" fill="rgba(214,156,56,0.16)" />
            <path d="M200 272 C214 298 214 334 200 364 C186 334 186 298 200 272 Z" fill="rgba(214,156,56,0.16)" />
            <path d="M36 200 C66 186 102 186 128 200 C102 214 66 214 36 200 Z" fill="rgba(214,156,56,0.16)" />
            <path d="M272 200 C298 186 334 186 364 200 C334 214 298 214 272 200 Z" fill="rgba(214,156,56,0.16)" />
          </g>
        </svg>
      </div>

      {/* 左上 & 右下剪纸祥云角花 */}
      <svg className="login-holiday-corner login-holiday-corner-tl" viewBox="0 0 240 200" fill="none">
        <path d="M0 0 H210 C192 24 166 22 150 40 C134 58 140 82 114 90 C90 96 86 72 68 82 C46 94 52 128 28 142 C14 150 6 164 0 182 Z" fill="#c93728" fillOpacity="0.88" />
        <path d="M0 0 H168 C154 18 134 16 122 32 C108 48 112 68 90 74 C68 80 62 56 44 68 C26 80 30 108 0 132 Z" fill="#d69c38" fillOpacity="0.28" />
        <circle cx="88" cy="36" r="10" fill="#faf2e3" />
        <circle cx="40" cy="48" r="7" fill="#faf2e3" />
        <circle cx="32" cy="102" r="6" fill="#faf2e3" />
      </svg>
      <svg className="login-holiday-corner login-holiday-corner-br" viewBox="0 0 240 200" fill="none">
        <path d="M0 0 H210 C192 24 166 22 150 40 C134 58 140 82 114 90 C90 96 86 72 68 82 C46 94 52 128 28 142 C14 150 6 164 0 182 Z" fill="#c93728" fillOpacity="0.88" />
        <path d="M0 0 H168 C154 18 134 16 122 32 C108 48 112 68 90 74 C68 80 62 56 44 68 C26 80 30 108 0 132 Z" fill="#d69c38" fillOpacity="0.28" />
        <circle cx="88" cy="36" r="10" fill="#faf2e3" />
        <circle cx="40" cy="48" r="7" fill="#faf2e3" />
        <circle cx="32" cy="102" r="6" fill="#faf2e3" />
      </svg>

      {/* 右上红梅剪纸枝条 */}
      <svg className="login-holiday-plum-sway" viewBox="0 0 280 220" fill="none">
        <path d="M280 24 C228 36 184 74 146 112 C118 138 92 150 64 160" stroke="#7d2c20" strokeWidth="3.5" strokeLinecap="round" />
        <path d="M196 68 C190 98 184 128 172 154" stroke="#7d2c20" strokeWidth="2.4" strokeLinecap="round" />
        <g transform="translate(144,108)">
          <circle cx="0" cy="-9" r="6.5" fill="#c93728" /><circle cx="8.5" cy="-2.8" r="6.5" fill="#c93728" />
          <circle cx="5.2" cy="7.2" r="6.5" fill="#c93728" /><circle cx="-5.2" cy="7.2" r="6.5" fill="#c93728" />
          <circle cx="-8.5" cy="-2.8" r="6.5" fill="#c93728" /><circle cx="0" cy="0" r="3.5" fill="#f5cf76" />
        </g>
        <g transform="translate(216,48) scale(0.85)">
          <circle cx="0" cy="-9" r="6.5" fill="#d94535" /><circle cx="8.5" cy="-2.8" r="6.5" fill="#d94535" />
          <circle cx="5.2" cy="7.2" r="6.5" fill="#d94535" /><circle cx="-5.2" cy="7.2" r="6.5" fill="#d94535" />
          <circle cx="-8.5" cy="-2.8" r="6.5" fill="#d94535" /><circle cx="0" cy="0" r="3.5" fill="#f5cf76" />
        </g>
        <g transform="translate(86,150) scale(0.75)">
          <circle cx="0" cy="-9" r="6.5" fill="#c93728" /><circle cx="8.5" cy="-2.8" r="6.5" fill="#c93728" />
          <circle cx="5.2" cy="7.2" r="6.5" fill="#c93728" /><circle cx="-5.2" cy="7.2" r="6.5" fill="#c93728" />
          <circle cx="-8.5" cy="-2.8" r="6.5" fill="#c93728" /><circle cx="0" cy="0" r="3.5" fill="#f5cf76" />
        </g>
        <g transform="translate(174,152) scale(0.68)">
          <circle cx="0" cy="-9" r="6.5" fill="#d69c38" /><circle cx="8.5" cy="-2.8" r="6.5" fill="#d69c38" />
          <circle cx="5.2" cy="7.2" r="6.5" fill="#d69c38" /><circle cx="-5.2" cy="7.2" r="6.5" fill="#d69c38" />
          <circle cx="-8.5" cy="-2.8" r="6.5" fill="#d69c38" /><circle cx="0" cy="0" r="3" fill="#faf2e3" />
        </g>
      </svg>

      <canvas ref={canvasRef} className="login-holiday-petal-canvas" />
    </div>
  );
}
