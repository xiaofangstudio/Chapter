/**
 * 版面 → 可打印 HTML（PDF 的底稿）。
 *
 * 每一页都是一个固定尺寸的块，页内每一行都是引擎算好的行，
 * 浏览器只负责 1:1 画出来，不再参与分页。这样预览、PDF、打印三处
 * 的页数、断行、页码才能对得上。
 */
import { CJK_FONTS, fontCss } from "./model";
import type { LayoutDoc } from "./model";
import { paperSize } from "./paginate";
import type { LaidPage, LayoutResult } from "./paginate";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function folioLabel(page: LaidPage, doc: LayoutDoc): string {
  if (page.front) return page.roman ?? "";
  if (page.folio === null) return "";
  if (doc.headerFooter.folioStyle === "roman") return romanLike(page.folio);
  if (doc.headerFooter.folioStyle === "chinese") return chineseNumber(page.folio);
  return String(page.folio);
}

function chineseNumber(n: number): string {
  if (n <= 0) return "";
  const digits = "零一二三四五六七八九";
  if (n < 10) return digits[n];
  if (n < 20) return `十${n % 10 ? digits[n % 10] : ""}`;
  if (n < 100) return `${digits[Math.floor(n / 10)]}十${n % 10 ? digits[n % 10] : ""}`;
  return String(n);
}

function romanLike(n: number): string {
  const table: [number, string][] = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let left = n;
  let out = "";
  for (const [v, s] of table) {
    while (left >= v) {
      out += s;
      left -= v;
    }
  }
  return out.toLowerCase();
}

/** 正文页的左右边距：奇数页（右页）内侧在左，偶数页内侧在右。 */
function sideMargins(doc: LayoutDoc, page: LaidPage): { left: number; right: number } {
  const recto = page.front ? false : (page.folio ?? 1) % 2 === 1;
  const m = doc.margin;
  return recto
    ? { left: m.innerMm + m.bindingMm, right: m.outerMm }
    : { left: m.outerMm, right: m.innerMm + m.bindingMm };
}

export function pagedHtml(doc: LayoutDoc, result: LayoutResult, titles: Record<string, string> = {}): string {
  const { w, h } = paperSize(doc);
  const bleed = Math.max(0, doc.bleedMm ?? 0);
  const crop = bleed > 0 && !!doc.cropMarks;
  const sheetW = w + bleed * 2;
  const sheetH = h + bleed * 2;
  const spec = doc.typography;
  const family = fontCss(spec);
  const sizePt = spec.sizePt;
  const vertical = spec.flow === "vertical-mn";
  const rtl = spec.flow === "rtl";

  const pageHtml = (page: LaidPage): string => {
    const m = sideMargins(doc, page);
    const contentW = w - m.left - m.right;
    const contentH = h - doc.margin.topMm - doc.margin.bottomMm;
    const top = doc.margin.topMm;
    const headerY = doc.margin.headerMm ?? 6;
    const footerY = h - (doc.margin.footerMm ?? 6);
    const label = page.role === "volume" ? "" : folioLabel(page, doc);
    const odd = (page.folio ?? 1) % 2 === 1;
    const headerAlign = doc.headerFooter.oddEven ? (odd ? "right" : "left") : "left";
    const folioAlign =
      doc.headerFooter.folioAlign === "left" || doc.headerFooter.folioAlign === "center" || doc.headerFooter.folioAlign === "right"
        ? doc.headerFooter.folioAlign
        : odd
          ? "right"
          : "left";
    const headerText = page.role === "volume"
      ? ""
      : doc.headerFooter.enabled
        ? doc.headerFooter.chapterOnHeader
          ? page.chapterId
            ? titles[page.chapterId] ?? ""
            : doc.cover.title
          : doc.cover.title
        : "";

    const frags = page.fragments
      .map((f) => {
        if (f.kind === "image" && f.image) {
          return `<div class="fig"><img src="${esc(f.image.src)}" alt=""/></div>`;
        }
        const lines = f.lines
          .map((ln, li) => {
            const indent = ln.indentEm > 0 ? `text-indent:${(ln.indentEm * sizePt * 96 / 72).toFixed(2)}px;` : "";
            const chars = Array.from(ln.text).length;
            const track = ln.align === "justify" && ln.slackEm > 0 && chars > 1 ? Math.min(0.22, ln.slackEm / chars) : 0;
            const spacing = track > 0 ? `letter-spacing:${((track * sizePt * 96) / 72).toFixed(3)}px;` : "";
            const align =
              ln.align === "center" ? "text-align:center;" : ln.align === "right" ? "text-align:right;" : "";
            const gap = li === f.lines.length - 1 && f.gapPx ? `margin-bottom:${f.gapPx.toFixed(2)}px;` : "";
            return `<div class="ln" style="font-size:${ln.sizePt}pt;line-height:${ln.sizePt * 96 / 72 * ln.leading}px;${indent}${spacing}${align}${gap}">${esc(ln.text)}</div>`;
          })
          .join("");
        if (f.kind === "toc" && f.lines.length === 1) {
          const raw = f.lines[0].text;
          const [name, num] = raw.split("\u0000");
          return `<div class="tocrow"${f.gapPx ? ` style="margin-bottom:${f.gapPx.toFixed(2)}px"` : ""}><span class="tocname">${esc(name)}</span><span class="tocdots"></span><span class="tocnum">${esc(num ?? "")}</span></div>`;
        }
        return lines;
      })
      .join("");

    /* 扉页（分卷页）文字压在页面偏上的视觉中心，而不是顶格。 */
    const bodyTop = page.role === "volume" ? top + contentH * 0.3 : top;
    return `<section class="pg${page.front ? " front" : ""}" style="width:${w}mm;height:${h}mm;${bleed > 0 ? `position:absolute;left:${bleed}mm;top:${bleed}mm;` : ""}">
  <div class="hdr" style="top:${headerY}mm;left:${m.left}mm;width:${contentW}mm;text-align:${headerAlign};${doc.headerFooter.showRule ? "" : "border-bottom:0;padding-bottom:0;"}">${esc(headerText)}</div>
  <div class="body" style="top:${bodyTop}mm;left:${m.left}mm;width:${contentW}mm;height:${contentH}mm;${vertical ? "writing-mode:vertical-lr;" : ""}${rtl ? "direction:rtl;" : ""}">${frags}</div>
  ${label ? `<div class="ftr" style="top:${footerY}mm;left:${m.left}mm;width:${contentW}mm;text-align:${folioAlign};">${esc(label)}</div>` : ""}
</section>`;
  };

  const cover = `<!doctype html><html lang="zh"><head><meta charset="utf-8"/>
<title>${esc(doc.cover.title)}</title>
<style>
  @page { size: ${sheetW}mm ${sheetH}mm; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #fff; font-family: ${family}; color: #1b1a17; -webkit-print-color-adjust: exact; }
  .pg { position: relative; overflow: hidden; page-break-after: always; break-after: page; background: #fff; }
  .pg:last-child { page-break-after: auto; break-after: auto; }
  .sheet { position: relative; overflow: hidden; page-break-after: always; break-after: page; background: #fff; }
  .sheet:last-child { page-break-after: auto; break-after: auto; }
  .crop { position: absolute; background: #000; }
  .crop.h { width: 3mm; height: 0.25mm; }
  .crop.v { width: 0.25mm; height: 3mm; }
  .hdr, .ftr { position: absolute; font-size: ${Math.max(8, sizePt - 2)}pt; color: #555; letter-spacing: 0.02em; }
  .hdr { border-bottom: 0.2mm solid #bbb; padding-bottom: 1mm; }
  .body { position: absolute; overflow: hidden; }
  .ln { white-space: pre; }
  .fig { text-align: center; margin: 2mm 0 4mm; }
  .fig img { max-width: 100%; max-height: 100%; }
  .tocrow { display: flex; align-items: baseline; gap: 1mm; font-size: ${sizePt}pt; line-height: ${sizePt * 96 / 72 * 1.95}px; }
  .tocname { flex: 0 1 auto; }
  .tocdots { flex: 1 1 auto; border-bottom: 0.3mm dotted #bbb; transform: translateY(-0.6mm); }
  .tocnum { flex: 0 0 auto; font-variant-numeric: tabular-nums; }
  .cover { display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 8mm; text-align: center; }
  .cover .t { font-size: ${sizePt * 3}pt; letter-spacing: 0.14em; line-height: 1.4; }
  .cover .a { font-size: ${sizePt * 1.1}pt; color: #666; letter-spacing: 0.2em; }
  .cover .s { font-size: ${sizePt * 0.95}pt; color: #888; }
  .cover img { max-width: 70%; max-height: 46%; object-fit: contain; }
  .plate { display: flex; align-items: center; justify-content: center; }
  .plate img { max-width: ${Math.max(40, w - 40)}mm; max-height: ${Math.max(40, h - 60)}mm; object-fit: contain; }
  .blank { background: #fff; }
</style></head><body>`;

  const pgPos = bleed > 0 ? `position:absolute;left:${bleed}mm;top:${bleed}mm;` : "";
  const cropMark = (x: number, y: number, dir: "h" | "v") =>
    `<i class="crop ${dir}" style="left:${x}mm;top:${y}mm;"></i>`;
  /** 有出血时给每张成品页套一张大纸，并画四角裁切线。 */
  const wrapSheet = (inner: string) => {
    if (bleed <= 0) return inner;
    const marks = crop
      ? cropMark(1, 1, "h") +
        cropMark(1, 1, "v") +
        cropMark(sheetW - 3, 1, "h") +
        cropMark(sheetW - 1.25, 1, "v") +
        cropMark(1, sheetH - 1.25, "h") +
        cropMark(1, sheetH - 3, "v") +
        cropMark(sheetW - 3, sheetH - 1.25, "h") +
        cropMark(sheetW - 1.25, sheetH - 3, "v")
      : "";
    return `<section class="sheet" style="width:${sheetW}mm;height:${sheetH}mm;">${marks}${inner}</section>`;
  };

  const pages = result.pages.map((p) => {
    if (p.role === "cover") {
      const m = sideMargins(doc, p);
      const coverImg = doc.cover.image ? `<img src="${esc(doc.cover.image)}" alt=""/>` : "";
      return wrapSheet(`<section class="pg cover" style="width:${w}mm;height:${h}mm;${pgPos}padding:${doc.margin.topMm}mm ${m.right}mm ${doc.margin.bottomMm}mm ${m.left}mm;">
  ${coverImg}
  <div class="t">${esc(doc.cover.title)}</div>
  ${doc.cover.subtitle ? `<div class="s">${esc(doc.cover.subtitle)}</div>` : ""}
  <div class="a">${esc(doc.cover.author)}</div>
</section>`);
    }
    if (p.role === "plate") {
      const img = p.fragments[0]?.image;
      return wrapSheet(`<section class="pg plate" style="width:${w}mm;height:${h}mm;${pgPos}">${img ? `<img src="${esc(img.src)}" alt=""/>` : ""}</section>`);
    }
    if (p.role === "blank") {
      return wrapSheet(`<section class="pg blank" style="width:${w}mm;height:${h}mm;${pgPos}"></section>`);
    }
    return wrapSheet(pageHtml(p));
  });

  return `${cover}${pages.join("\n")}</body></html>`;
}

/** 给 DOCX 用：正文每段只出现一次，章与插页处分页；Word 里再流式排版，不硬造页。 */
export function buildPrintDoc(doc: LayoutDoc, result: LayoutResult) {
  const { w, h } = paperSize(doc);
  const blocks: {
    kind: string;
    text?: string;
    src?: string;
    width?: number;
    height?: number;
    pageBreak?: boolean;
  }[] = [];
  const seen = new Set<string>();
  let pushed = 0;

  result.pages.forEach((page) => {
    if (page.role === "cover") {
      if (seen.has("cover")) return;
      seen.add("cover");
      blocks.push({ kind: "title", text: doc.cover.title, pageBreak: false });
      if (doc.cover.subtitle) blocks.push({ kind: "kicker", text: doc.cover.subtitle });
      blocks.push({ kind: "author", text: doc.cover.author });
      pushed += 1;
      return;
    }
    if (page.role === "plate") {
      const img = page.fragments[0]?.image;
      blocks.push({ kind: "pagebreak", pageBreak: true });
      if (img) blocks.push({ kind: "image", src: img.src, width: img.widthMm, height: img.heightMm });
      return;
    }
    if (page.role === "blank") return;

    let firstHere = true;
    for (const f of page.fragments) {
      if (f.kind === "image" && f.image) {
        blocks.push({ kind: "image", src: f.image.src, width: f.image.widthMm, height: f.image.heightMm, pageBreak: firstHere && pushed > 0 });
        firstHere = false;
        pushed += 1;
        continue;
      }
      const key = `${page.chapterId ?? page.id}:${f.blockId}:${f.kind}`;
      if (seen.has(key)) continue;
      seen.add(key);
      /* 目录交给 Word 的 TOC 域自动生成，不把预览里的目录行抄一遍。 */
      if (f.kind === "toc") continue;
      const text = f.lines.map((l) => l.text).join("");
      if (!text.trim()) continue;
      blocks.push({
        kind: f.kind,
        text,
        pageBreak: firstHere && pushed > 0 && (page.chapterStart || page.role === "toc"),
      });
      firstHere = false;
      pushed += 1;
    }
  });

  return {
    paper: doc.paper,
    margin: "normal",
    font: doc.typography.cjk === "sans" ? "sans" : "serif",
    fontSize: doc.typography.sizePt,
    lineHeight: doc.typography.leading,
    indent: doc.typography.firstIndentEm,
    chapterBreak: doc.chapterRecto,
    includeMatter: false,
    blankFirst: false,
    blankLast: false,
    titlePage: false,
    toc: doc.includeToc,
    pageNumbers: doc.headerFooter.enabled,
    title: doc.cover.title,
    author: doc.cover.author,
    pageWidthMm: w,
    pageHeightMm: h,
    marginTopMm: doc.margin.topMm,
    marginBottomMm: doc.margin.bottomMm,
    marginInnerMm: doc.margin.innerMm + doc.margin.bindingMm,
    marginOuterMm: doc.margin.outerMm,
    headerText: doc.cover.title,
    chapterOnHeader: doc.headerFooter.chapterOnHeader,
    headerEnabled: doc.headerFooter.enabled,
    folioStyle: doc.headerFooter.folioStyle,
    pageNumberStart: doc.headerFooter.folioStart,
    bleedMm: doc.bleedMm ?? 0,
    cropMarks: !!doc.cropMarks,
    blocks,
  };
}

export function cjkName(doc: LayoutDoc): string {
  return CJK_FONTS[doc.typography.cjk].label;
}
