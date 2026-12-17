import type { BgEffect } from "@/lib/theme";

interface DynamicBackgroundProps {
  effect: BgEffect;
}

/**
 * 纯 CSS 动态背景预览层（参考 ~/briefs/color-dynamic-fullpage.html）
 * - 零 canvas、纯 GPU 合成 CSS 动画
 * - 浅色保持 demo 高浓度便于观察，深色通过 theme.css 降透明度适配
 * - prefers-reduced-motion: reduce 自动静止，@media print 自动隐藏
 */
export function DynamicBackground({ effect }: DynamicBackgroundProps) {
  if (effect === "none") return null;

  return (
    <div
      aria-hidden="true"
      data-testid="oms-dynamic-bg"
      data-bg-effect={effect}
      className={`oms-bg-fx oms-bg-fx-${effect}`}
    >
      {effect === "orbs" ? (
        <>
          <i />
          <i />
          <i />
        </>
      ) : effect === "waves" ? (
        <>
          <i />
          <i />
        </>
      ) : null}
    </div>
  );
}
