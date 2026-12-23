import React from "react";
import {
  CAT_MOOD_GIFS,
  SpriteAvatar,
  formatTimer,
  type PetConfig,
  type PetMood,
  type PetTab,
} from "../../features/pet";

export interface DesktopPetAvatarProps {
  expanded: boolean;
  bubbleNotice: string;
  timerSec: number;
  mood: PetMood;
  blinking: boolean;
  dragOver: boolean;
  skinVer: number;
  petConfig: PetConfig;
  toggleExpanded: (next?: boolean, nextTab?: PetTab) => Promise<void>;
}

export const DesktopPetAvatar: React.FC<DesktopPetAvatarProps> = ({
  expanded,
  bubbleNotice,
  timerSec,
  mood,
  blinking,
  dragOver,
  skinVer,
  petConfig,
  toggleExpanded,
}) => {
  const onAvatarPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const targetEl = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      targetEl.setPointerCapture(pointerId);
    } catch {
      // ignore if capture is unavailable
    }

    if (window.dancoderDesktop?.startPetDrag && window.dancoderDesktop?.stopPetDrag) {
      let ended = false;
      void window.dancoderDesktop.startPetDrag();
      const finish = async () => {
        if (ended) return;
        ended = true;
        try {
          if (targetEl.hasPointerCapture(pointerId)) targetEl.releasePointerCapture(pointerId);
        } catch {
          // ignore
        }
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        window.removeEventListener("mouseup", onEnd);
        window.removeEventListener("blur", onEnd);
        const res = await window.dancoderDesktop?.stopPetDrag?.().catch(() => ({ moved: false }));
        if (!res?.moved) void toggleExpanded(!expanded);
      };
      const onEnd = () => { void finish(); };
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
      window.addEventListener("mouseup", onEnd);
      window.addEventListener("blur", onEnd);
      return;
    }

    void toggleExpanded(!expanded);
  };

  return (
    <>
      {!expanded && (bubbleNotice || timerSec > 0 || mood === "busy") && (
        <div
          onClick={() => void toggleExpanded(true, timerSec > 0 ? "tools" : "quick")}
          className="mb-1 max-w-[120px] truncate rounded-full border border-zinc-200/90 bg-white/95 px-2.5 py-0.5 text-[10.5px] font-medium text-zinc-700 shadow-md cursor-pointer"
        >
          {bubbleNotice
            ? bubbleNotice
            : timerSec > 0
              ? `🍅 ${formatTimer(timerSec)}`
              : "⚡ 执行中..."}
        </div>
      )}

      <div
        onPointerDown={onAvatarPointerDown}
        title="点击展开/收起 · 按住拖动位置 · 拖入文件/图片秒处理 · Alt+Space 呼出"
        className="relative flex h-[106px] w-[106px] cursor-grab items-center justify-center active:cursor-grabbing"
      >
        {petConfig.skinType === "custom" && petConfig.skinPath ? (
          <img
            src={`/api/pet/skin?v=${skinVer}`}
            alt="DanCoder Pet"
            draggable={false}
            className={`h-[96px] w-[96px] select-none rounded-2xl object-contain drop-shadow-[0_8px_16px_rgba(15,23,42,0.22)] transition-transform duration-200 ${
              mood === "alert" ? "animate-bounce" : dragOver ? "scale-110 ring-2 ring-emerald-400" : "hover:scale-105"
            }`}
          />
        ) : petConfig.skinType === "sprite" ? (
          <SpriteAvatar mood={mood} blinking={blinking} dragOver={dragOver} />
        ) : (
          <img
            src={CAT_MOOD_GIFS[mood]}
            alt={`橘猫助手 (${mood})`}
            draggable={false}
            className={`h-[104px] w-[104px] select-none object-contain drop-shadow-[0_6px_14px_rgba(15,23,42,0.24)] transition-transform duration-200 ${
              dragOver ? "scale-110" : "hover:scale-105"
            }`}
          />
        )}
      </div>
    </>
  );
};
