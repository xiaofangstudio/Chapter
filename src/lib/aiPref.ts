import { useEffect, useState } from "react";

// AI 改写：模型文件不随安装包分发，开关只决定气泡里出不出这一项。
export const AI_MODEL = {
  name: "Flphalit Sonnet Satellite",
  base: "Qwen3.5-0.8B",
  quant: "Q4_K_M",
  sizeMb: 512,
} as const;

export const AI_STYLES = [
  { key: "keep", label: "保持原味" },
  { key: "tight", label: "更简洁" },
  { key: "rich", label: "更细腻" },
  { key: "oral", label: "更口语" },
  { key: "expand", label: "扩写一点" },
] as const;

export type AiStyleKey = (typeof AI_STYLES)[number]["key"];

const KEY = "chapter.ai.rewrite.enabled";
const EVT = "chapter:aipref";

export function readAiEnabled(): boolean {
  try {
    const v = localStorage.getItem(KEY);
    return v === null ? true : v === "1";
  } catch {
    return true;
  }
}

export function writeAiEnabled(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    // 存不进去也不影响本次会话
  }
  window.dispatchEvent(new CustomEvent<boolean>(EVT, { detail: on }));
}

export function useAiEnabled(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(readAiEnabled);
  useEffect(() => {
    const sync = (e: Event) => setOn(Boolean((e as CustomEvent<boolean>).detail));
    const pull = () => setOn(readAiEnabled());
    window.addEventListener(EVT, sync);
    window.addEventListener("storage", pull);
    return () => {
      window.removeEventListener(EVT, sync);
      window.removeEventListener("storage", pull);
    };
  }, []);
  return [on, writeAiEnabled];
}
