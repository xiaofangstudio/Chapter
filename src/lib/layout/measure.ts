/**
 * 字宽度量 + 断行（含中文禁则）。
 *
 * 度量统一换算成 em：以 100px 字号量一次，除以 100。这样换字号不用重量。
 * 没有 canvas 的环境（单元测试 / 极端 WebView）回退到一张保守的字宽表，
 * 结果会略粗，但断行规则、页数口径仍然一致。
 */

const tableCache = new Map<string, Map<string, number>>();

const ASCII_FALLBACK: Record<string, number> = {};
(() => {
  const narrow = "iljIJ.,:;'!|`-";
  const wide = "mwMWQ";
  const upper = "ABCDEFGHKNOPRSTUVXYZ";
  for (let i = 32; i < 127; i += 1) {
    const ch = String.fromCharCode(i);
    /* 宁可略宽，也不让行尾冲出版心：西文按偏保守的字宽算。 */
    ASCII_FALLBACK[ch] = narrow.includes(ch)
      ? 0.34
      : wide.includes(ch)
        ? 0.92
        : upper.includes(ch)
          ? 0.72
          : 0.62;
  }
  ASCII_FALLBACK[" "] = 0.26;
})();

export function isCjk(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0;
  return (
    (c >= 0x3000 && c <= 0x303f) || // 中文标点
    (c >= 0x3400 && c <= 0x4dbf) ||
    (c >= 0x4e00 && c <= 0x9fff) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xff00 && c <= 0xffef) ||
    (c >= 0x3040 && c <= 0x30ff) || // 日文
    (c >= 0xac00 && c <= 0xd7af) || // 韩文
    (c >= 0x1800 && c <= 0x18af) // 蒙古文
  );
}

export function isCjkPunct(ch: string): boolean {
  return "，。、；：？！“”‘’（）《》〈〉「」『』【】…—～·".includes(ch);
}

function widths(font: string): Map<string, number> {
  const hit = tableCache.get(font);
  if (hit) return hit;
  const map = new Map<string, number>();
  tableCache.set(font, map);
  return map;
}

/** 单字宽度（em）。 */
export function charEm(ch: string, font: string, trackingEm = 0): number {
  const base = charEmRaw(ch, font);
  return base + trackingEm;
}

function charEmRaw(ch: string, font: string): number {
  if (ch === "\n") return 0;
  const map = widths(font);
  const cached = map.get(ch);
  if (cached !== undefined) return cached;
  let value: number;
  if (isCjk(ch)) {
    value = 1;
  } else {
    /* 刻意不用 canvas 量：Windows / Android / macOS 的字体回退不一样，
       同一段字会算出不同行宽，页数就对不上了。这里用一张固定表，
       跨端结果完全一致，误差控制在半行以内。 */
    value = ASCII_FALLBACK[ch] ?? (ch.codePointAt(0)! > 127 ? 0.6 : 0.5);
  }
  if (!(value > 0)) value = 0.5;
  map.set(ch, value);
  return value;
}

export function textEm(text: string, font: string, trackingEm = 0): number {
  let sum = 0;
  for (const ch of text) sum += charEm(ch, font, trackingEm);
  return sum;
}

const LINE_START_FORBIDDEN = "，。、；：？！）》」』】〕”’%,.;:?!)]}>…—";
const LINE_END_FORBIDDEN = "（《「『【〔“‘([{<";

export interface BreakLine {
  text: string;
  start: number;
  end: number;
  indentEm: number;
  /** 两端对齐时还能再撑开的余量（em）。 */
  slackEm: number;
  last: boolean;
  first: boolean;
}

export interface BreakOptions {
  font: string;
  maxEm: number;
  firstIndentEm: number;
  trackingEm?: number;
  align?: "justify" | "left" | "center";
  forcedBreaks?: number[];
  /** 拉丁文是否允许词内断行（默认不允许，长词才硬断）。 */
  hyphenate?: boolean;
}

function isLatinWordChar(ch: string): boolean {
  return /[A-Za-z0-9\u00C0-\u024F\u0400-\u04FF'-]/.test(ch);
}

/** 把一段文字断成行，按字符偏移记录，便于回写与页内高亮。 */
export function breakLines(text: string, opts: BreakOptions): BreakLine[] {
  const { font, maxEm, firstIndentEm, trackingEm = 0, align = "justify" } = opts;
  const forced = opts.forcedBreaks ?? [];
  const out: BreakLine[] = [];
  const norm = text.replace(/\r\n/g, "\n").replace(/\s+$/u, "");
  if (!norm.trim()) return out;

  let start = 0;
  let width = 0;
  let first = true;
  const hardMax = Math.max(2, maxEm);

  const pushLine = (endRaw: number) => {
    let end = endRaw;
    // 行尾空格回收
    while (end > start && /\s/.test(norm[end - 1])) end -= 1;
    if (end <= start) return;
    const slice = norm.slice(start, end);
    const w = textEm(slice, font, trackingEm);
    const indentEm = first ? Math.min(firstIndentEm, Math.max(0, hardMax - w)) : 0;
    const limit = hardMax - indentEm - trackingEm * 0.5;
    out.push({
      text: slice,
      start,
      end,
      indentEm: first ? firstIndentEm : 0,
      slackEm: align === "justify" ? Math.max(0, limit - w) : 0,
      last: false,
      first,
    });
    first = false;
    start = end;
    while (start < norm.length && /\s/.test(norm[start])) start += 1;
    width = 0;
  };

  let i = 0;
  while (i < norm.length) {
    const forcedHere = forced.some((f) => f === i) && i > start;
    const ch = norm[i];
    const limit = hardMax - (first ? firstIndentEm : 0);
    const w = charEm(ch, font, trackingEm);

    if (forcedHere) {
      pushLine(i);
      continue;
    }

    if (width + w > limit) {
      // 空格直接在这里断开
      if (ch === " " || ch === "\n") {
        pushLine(i);
        i += 1;
        continue;
      }
      let cut = i;
      // 行首禁则：标点不许顶到下一行行首，往前带一个字
      while (cut > start && LINE_START_FORBIDDEN.includes(norm[cut])) cut -= 1;
      // 行尾禁则：前引号之类不许留在行尾
      while (cut > start && LINE_END_FORBIDDEN.includes(norm[cut - 1])) cut -= 1;
      // 拉丁词内不断行：退回最近的空格/连字符
      if (!opts.hyphenate) {
        let back = cut;
        while (back > start && isLatinWordChar(norm[back - 1]) && !/[-\s]/.test(norm[back - 1])) back -= 1;
        if (back > start) cut = back;
      }
      if (cut <= start) cut = Math.max(start + 1, i);
      pushLine(cut);
      i = start;
      continue;
    }
    width += w;
    i += 1;
  }
  if (start < norm.length) pushLine(norm.length);
  // 补行尾空格回收后可能出现的空白行
  const clean = out.filter((l) => l.text.length > 0);
  clean.forEach((l, idx) => {
    l.last = idx === clean.length - 1;
  });
  return clean;
}

/** 竖排（蒙古文）：按每列可容纳的字数切列。 */
export function breakColumns(text: string, perColumn: number): BreakLine[] {
  const lines: BreakLine[] = [];
  const norm = text.replace(/\r\n/g, "\n");
  let start = 0;
  while (start < norm.length) {
    let end = Math.min(norm.length, start + perColumn);
    while (end > start && LINE_START_FORBIDDEN.includes(norm[end])) end -= 1;
    if (end <= start) end = Math.min(norm.length, start + 1);
    const slice = norm.slice(start, end).replace(/\s+$/u, "");
    lines.push({
      text: slice,
      start,
      end,
      indentEm: 0,
      slackEm: 0,
      last: end >= norm.length,
      first: start === 0,
    });
    start = end;
    while (start < norm.length && /\s/.test(norm[start])) start += 1;
  }
  return lines;
}
