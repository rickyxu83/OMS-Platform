import type { PageEffect } from "@/lib/theme";

interface DynamicBackgroundProps {
  effect: PageEffect;
}

/**
 * 5 套页面质感氛围层（严格对照 ~/briefs/gemini-page-effects.html）
 * - 1. aurora-top（顶部漫射微光）
 * - 2. arch-grid（工程细网格）
 * - 3. frosted-glass（莫兰迪磨砂层叠）
 * - 4. warm-pearl（暖珍珠）
 * - 5. flow-craft（流动工艺）
 * - baseline（原版纯白对照：全部隐藏）
 */
export function DynamicBackground({ effect }: DynamicBackgroundProps) {
  return (
    <div
      aria-hidden="true"
      data-testid="oms-page-effect-ambient"
      data-page-effect={effect}
      className="oms-ambient-layer"
    >
      <div className="oms-amb oms-amb-aurora" />
      <div className="oms-amb oms-amb-grid" />
      <div className="oms-amb oms-amb-frosted">
        <i />
        <i />
        <i />
      </div>
      <div className="oms-amb oms-amb-pearl" />
      <div className="oms-amb oms-amb-flow" />
    </div>
  );
}
