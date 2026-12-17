import { useEffect, useState } from "react";
import { Toaster as Sonner, ToasterProps } from "sonner";
import { useTheme } from "@/contexts/ThemeContext";

const Toaster = ({ ...props }: ToasterProps) => {
  const { resolvedAppearance } = useTheme();
  // 移动端顶中弹出，避免遮挡底部导航；桌面保持右下角
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches,
  );
  useEffect(() => {
    const media = window.matchMedia("(max-width: 1023px)");
    const sync = () => setIsMobile(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  return (
    <Sonner
      theme={resolvedAppearance}
      position={isMobile ? "top-center" : "bottom-right"}
      mobileOffset={{
        top: "calc(0.75rem + env(safe-area-inset-top, 0px))",
        bottom: "calc(0.75rem + env(safe-area-inset-bottom, 0px))",
        left: "1rem",
        right: "1rem",
      }}
      richColors
      closeButton
      className="toaster group"
      style={
        {
          "--normal-bg": "var(--color-popover)",
          "--normal-text": "var(--color-popover-foreground)",
          "--normal-border": "var(--color-border)",
        } as React.CSSProperties
      }
      {...props}
    />
  );
};

export { Toaster };
