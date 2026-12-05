import { useEffect, useState } from "react";

// AI 改写：模型文件不随安装包分发，开关只决定气泡里出不出这一项。
export const AI_MODEL = {
  name: "Flphalit Sonnet Satellite",
  base: "Qwen3.5-0.8B",
  quant: "Q4_K_M",
  sizeMb: 512,
} as const;

export const AI_STYLES = [
  { key: "keep", label: "保持原味", hint: "保持原来的节奏，只动别扭的地方" },
  { key: "tight", label: "更简洁", hint: "删掉重复和多余的修饰，意思不减" },
  { key: "rich", label: "更细腻", hint: "补细节和动作，不堆形容词" },
  { key: "oral", label: "更口语", hint: "像说话一样，句子更短更顺" },
  { key: "expand", label: "扩写", hint: "按倍数把这一段写长，补动作和环境，不加新情节" },
  { key: "web", label: "网文味", hint: "句子短、节奏快，像连载小说那样往下走" },
] as const;

export type AiStyleKey = (typeof AI_STYLES)[number]["key"];

export const AI_STRENGTHS = [
  { key: "low", label: "轻一点", hint: "想一两句就动笔，最快，也最省电" },
  { key: "mid", label: "标准", hint: "想清楚再写，速度和效果平衡" },
  { key: "deep", label: "想深一点", hint: "多推敲几遍，更慢，也更容易发热" },
] as const;

export type AiStrengthKey = (typeof AI_STRENGTHS)[number]["key"];

/**
 * 改写断掉时，别只说“再试一次”。
 * 模型经常已经写了一半，所以这里要回答两件事：卡在哪、这半段还能不能用。
 */
export function aiTrouble(raw: string, partial: string): string {
  const low = raw.toLowerCase();
  let why = raw.trim() || "不知道是哪一步出了问题";
  if (/timeout|timed out|deadline|超时/.test(low)) why = "模型等太久没回话";
  else if (/cancel/.test(low)) why = "被取消了";
  else if (/out of memory|oom|内存|alloc/.test(low)) why = "这台机器装不下这么长的一段";
  else if (/connect|network|refused|dns|连接|网络/.test(low)) why = "和模型的连接断了";
  else if (/empty|no output|空白|没.*输出/.test(low)) why = "模型这次一个字都没写";
  const wrote = partial.replace(/\s/g, "").length;
  if (wrote > 0) {
    return `写到 ${wrote} 字停住了：${why}。上面这半段可以直接改、直接用；想从头再来也行。`;
  }
  return `没写出来：${why}。选区短一点，或者把「想深一点」换成「标准」再试，通常就过了。`;
}

// 扩写倍率：1.5 倍到 4 倍，按原文字数算
export const AI_EXPANDS = [
  { value: 1.5, label: "1.5×" },
  { value: 2, label: "2×" },
  { value: 3, label: "3×" },
  { value: 4, label: "4×" },
] as const;

const EXPAND_KEY = "chapter.ai.expand";

export function readExpand(): number {
  try {
    const v = Number(localStorage.getItem(EXPAND_KEY));
    if ([1.5, 2, 3, 4].includes(v)) return v;
  } catch {
    // 用默认
  }
  return 2;
}

export function writeExpand(v: number) {
  try {
    localStorage.setItem(EXPAND_KEY, String(v));
  } catch {
    // 存不进去也不影响本次会话
  }
}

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

// 思考：不套「只润色」的提示，按素材原本的意思想清楚再写。
const THINK_KEY = "chapter.ai.thinking";
const STRENGTH_KEY = "chapter.ai.strength";

export function readThinking(): boolean {
  try {
    return localStorage.getItem(THINK_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeThinking(on: boolean) {
  try {
    localStorage.setItem(THINK_KEY, on ? "1" : "0");
  } catch {
    // 存不进去也不影响本次会话
  }
}

export function readStrength(): AiStrengthKey {
  try {
    const v = localStorage.getItem(STRENGTH_KEY);
    if (v === "low" || v === "mid" || v === "deep") return v;
  } catch {
    // 用默认
  }
  return "mid";
}

export function writeStrength(v: AiStrengthKey) {
  try {
    localStorage.setItem(STRENGTH_KEY, v);
  } catch {
    // 存不进去也不影响本次会话
  }
}

/** 改写时带上的引擎参数，编辑器直接读当前设置。 */
export function rewriteOpts() {
  return { thinking: readThinking(), strength: readStrength(), expand: readExpand() };
}
