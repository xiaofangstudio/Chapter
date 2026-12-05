/**
 * 桌面小组件的数据桥。
 *
 * Android 侧 MainActivity 暴露了 ChapterAndroid.syncWidget(json)，
 * Kotlin 把这份快照写进 filesDir/chapter-widget.json 并立即刷新已放置的实例。
 * 桌面端没有这个桥，所有调用都静默跳过，不影响任何逻辑。
 */

export const IS_ANDROID =
  typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

/**
 * 小组件不自己配色：直接把当前界面算出来的 design token 交给 Android，
 * 于是「金丝楠木 / 扁平化」和明暗切换都能原样落在桌面上。
 */
export interface WidgetTheme {
  ui: "wood" | "flat";
  mode: "light" | "dark";
  accent: string;
  surface: string;
  surface2: string;
  border: string;
  text: string;
  text2: string;
  text3: string;
}

export interface WidgetSnapshot {
  today: number;
  goal: number;
  streak: number;
  total: number;
  book: string;
  /** 从六天前到今天，共 7 个字数。 */
  days: number[];
  theme?: WidgetTheme;
}

/** 从 <html> 上读取生效中的主题令牌（含用户自选的主题色）。 */
export function readWidgetTheme(): WidgetTheme {
  const root = document.documentElement;
  const cs = typeof window === "undefined" ? null : getComputedStyle(root);
  const v = (name: string, fallback: string) => {
    const value = cs?.getPropertyValue(name).trim() ?? "";
    return value || fallback;
  };
  return {
    ui: root.dataset.ui === "flat" ? "flat" : "wood",
    mode: root.dataset.theme === "dark" ? "dark" : "light",
    accent: v("--accent", "#c96a1f"),
    surface: v("--surface", "#fffdf8"),
    surface2: v("--surface-2", "#f5eee2"),
    border: v("--border", "#e8dcc8"),
    text: v("--text", "#2b2117"),
    text2: v("--text-2", "#6b5c4b"),
    text3: v("--text-3", "#9c8b78"),
  };
}

interface WidgetBridge {
  syncWidget?: (json: string) => void;
  requestPinWidget?: () => boolean;
}

function bridge(): WidgetBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { ChapterAndroid?: WidgetBridge }).ChapterAndroid;
}

export function dateKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

export function streakOf(log: Record<string, number>): number {
  const d = new Date();
  let n = 0;
  let guard = 0;
  if (!(log[dateKey(d)] > 0)) d.setDate(d.getDate() - 1);
  while (log[dateKey(d)] > 0 && guard < 3650) {
    n += 1;
    d.setDate(d.getDate() - 1);
    guard += 1;
  }
  return n;
}

export function last7(log: Record<string, number>): number[] {
  const out: number[] = [];
  const d = new Date();
  d.setDate(d.getDate() - 6);
  for (let i = 0; i < 7; i += 1) {
    out.push(log[dateKey(d)] ?? 0);
    d.setDate(d.getDate() + 1);
  }
  return out;
}

export function syncWidget(snapshot: WidgetSnapshot): boolean {
  const target = bridge();
  if (!target?.syncWidget) return false;
  try {
    target.syncWidget(JSON.stringify(snapshot));
    return true;
  } catch {
    return false;
  }
}

/** 触发系统的「添加到桌面」请求；国产 ROM 可能忽略，用户也可以长按桌面手动添加。 */
export function requestPinWidget(): boolean {
  const target = bridge();
  if (!target?.requestPinWidget) return false;
  try {
    target.requestPinWidget();
    return true;
  } catch {
    return false;
  }
}

export function widgetSupported(): boolean {
  return Boolean(bridge()?.syncWidget);
}
