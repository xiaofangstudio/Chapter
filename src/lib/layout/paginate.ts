/**
 * 分页引擎：块 → 行 → 页。
 *
 * 关键约定：
 * 1) 预览、PDF、DOCX 都用这里算出来的页与行，不再让浏览器自由分页；
 * 2) 行里带着段落偏移，页内改字才知道改的是哪一段的哪几个字；
 * 3) 孤行寡行、标题跟随、章首右页起，都在这里处理。
 */
import {
  BlockDoc,
  ChapterFlow,
  InsertEntry,
  LayoutDoc,
  PAPERS,
  PageDoc,
  TypeSpec,
  fontCss,
  mmToPx,
  ptToPx,
} from "./model";
import { BreakLine, breakColumns, breakLines } from "./measure";

export type { ChapterFlow, InsertEntry };

export interface LaidLine {
  text: string;
  indentEm: number;
  slackEm: number;
  start: number;
  end: number;
  sizePt: number;
  leading: number;
  align: "justify" | "left" | "center" | "right";
  blockId: string;
  paraIndex: number;
}

export interface LaidFragment {
  blockId: string;
  kind: BlockDoc["kind"];
  source?: BlockDoc["source"];
  lines: LaidLine[];
  image?: { src: string; widthMm: number; heightMm: number };
  startsHere: boolean;
  /** 段后距（96dpi 未缩放像素），分页时已计入页高，渲染必须画出来。 */
  gapPx?: number;
}

export interface LaidPage {
  id: string;
  role: PageDoc["role"];
  chapterId?: string;
  volumeId?: string;
  title?: string;
  front: boolean;
  folio: number | null;
  roman?: string;
  frozen?: boolean;
  fragments: LaidFragment[];
  empty: boolean;
  firstBlockId?: string;
  chapterStart?: boolean;
  inserted?: boolean;
}

export interface LayoutResult {
  pages: LaidPage[];
  bodyPages: number;
  chapterFolios: Record<string, number>;
  signatureSheets: number;
}

const ROMAN: [number, string][] = [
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

export function roman(n: number): string {
  if (n <= 0) return "";
  let left = n;
  let out = "";
  for (const [v, s] of ROMAN) {
    while (left >= v) {
      out += s;
      left -= v;
    }
  }
  return out.toLowerCase();
}

export function paperSize(doc: LayoutDoc): { w: number; h: number } {
  if (doc.paper === "custom") return { w: doc.paperCustom.widthMm, h: doc.paperCustom.heightMm };
  const p = PAPERS[doc.paper];
  return { w: p.widthMm, h: p.heightMm };
}

export function contentBox(doc: LayoutDoc): { wPx: number; hPx: number; wMm: number; hMm: number } {
  const { w, h } = paperSize(doc);
  const m = doc.margin;
  const wMm = Math.max(40, w - m.innerMm - m.outerMm - m.bindingMm);
  const hMm = Math.max(40, h - m.topMm - m.bottomMm);
  return { wPx: mmToPx(wMm), hPx: mmToPx(hMm), wMm, hMm };
}

function headingSpec(spec: TypeSpec, kind: BlockDoc["kind"]): { pt: number; leading: number } {
  if (kind === "title") return { pt: spec.sizePt * (spec.titleScale ?? 2.2), leading: 1.35 };
  if (kind === "heading") return { pt: spec.sizePt * (spec.headingScale ?? 1.5), leading: 1.45 };
  if (kind === "kicker") return { pt: spec.sizePt * (spec.kickerScale ?? 0.95), leading: 1.7 };
  if (kind === "caption") return { pt: spec.sizePt * (spec.captionScale ?? 0.82), leading: 1.5 };
  if (kind === "toc") return { pt: spec.sizePt, leading: 1.95 };
  return { pt: spec.sizePt, leading: spec.leading };
}

export interface LayoutOptions {
  chapters: ChapterFlow[];
  frontPages: PageDoc[];
  backPages?: PageDoc[];
  inserts: InsertEntry[];
  volumePages?: PageDoc[];
  tocTitle?: string;
  includeToc?: boolean;
}

interface Current {
  page: LaidPage;
  used: number;
  frag: LaidFragment | null;
}

export function layoutDocument(doc: LayoutDoc, opts: LayoutOptions): LayoutResult {
  const spec = doc.typography;
  const box = contentBox(doc);
  const bodyPx = ptToPx(spec.sizePt);
  const bodyLine = bodyPx * spec.leading;
  const font = fontCss(spec);
  const vertical = spec.flow === "vertical-mn";
  const maxEm = vertical ? 0 : box.wPx / bodyPx;

  const pages: LaidPage[] = [];
  let seq = 0;
  let bodyCount = 0;

  const freshPage = (meta: Partial<LaidPage>, chapterStart = false): Current => ({
    page: {
      id: `auto_${(seq += 1).toString(36)}`,
      role: "body",
      front: false,
      folio: null,
      fragments: [],
      empty: true,
      chapterStart,
      ...meta,
    } as LaidPage,
    used: 0,
    frag: null,
  });

  let cur = freshPage({});
  let open = false;
  let sheetCount = 0;

  const finish = () => {
    if (!open) return;
    const page = cur.page;
    page.empty = page.fragments.length === 0 || page.fragments.every((f) => !f.lines.length && !f.image);
    page.firstBlockId = page.fragments[0]?.blockId;
    /* 垂直撑满版心：页末不到两行时，把剩余高度均摊到本页段间距，
       让最后一行压到版心底线，四边留白看起来一样大，而不是全堆在页脚。 */
    if (page.role === "body" && page.fragments.length > 2) {
      const gaps = page.fragments.filter((f) => f.gapPx && f.lines.length);
      const rest = box.hPx - cur.used;
      if (gaps.length > 1 && rest > 1) {
        const share = Math.min(rest / (gaps.length - 1), bodyLine * 0.8);
        if (share > 0.3) {
          for (let i = 0; i < gaps.length - 1; i += 1) gaps[i].gapPx = (gaps[i].gapPx ?? 0) + share;
        }
      }
    }
    if (page.role === "body") bodyCount += 1;
    sheetCount += 1;
    pages.push(page);
    open = false;
  };

  const newPage = (meta: Partial<LaidPage>, chapterStart = false) => {
    finish();
    cur = freshPage(meta, chapterStart);
    open = true;
  };

  /** 固定页（封面 / 目录 / 扉页 / 插图 / 留白）也要把每一行算出来，否则导出一片空白。 */
  const staticFragments = (page: PageDoc, from: "front" | "body") => {
    const frags = page.blocks.map((b, idx) => {
      if (b.kind === "image" || b.src) {
        return {
          blockId: b.id,
          kind: b.kind,
          source: b.source,
          lines: [],
          image: b.src ? { src: b.src, widthMm: b.widthMm ?? 0, heightMm: b.heightMm ?? 0 } : undefined,
          startsHere: idx === 0,
        } as LaidFragment;
      }
      const meta = headingSpec(spec, b.kind);
      const linePx = ptToPx(meta.pt) * meta.leading;
      let lines: LaidLine[] = [];
      if (b.kind === "toc") {
        lines = [
          {
            text: b.text,
            indentEm: 0,
            slackEm: 0,
            start: 0,
            end: b.text.length,
            sizePt: meta.pt,
            leading: meta.leading,
            align: "left",
            blockId: b.id,
            paraIndex: 0,
          },
        ];
      } else if (vertical) {
        const perColumn = Math.max(6, Math.floor(box.hPx / linePx));
        const cols = breakColumns(b.text, perColumn);
        lines = cols.map((c) => ({
          text: c.text,
          indentEm: 0,
          slackEm: 0,
          start: c.start,
          end: c.end,
          sizePt: meta.pt,
          leading: meta.leading,
          align: "center",
          blockId: b.id,
          paraIndex: 0,
        }));
      } else if (b.text.trim()) {
        const ls = breakLines(b.text, {
          font,
          maxEm,
          firstIndentEm: 0,
          trackingEm: spec.trackingEm,
          align: b.kind === "p" ? "justify" : "center",
          forcedBreaks: b.forcedBreaks,
        });
        lines = ls.map((l) => ({
          text: l.text,
          indentEm: 0,
          slackEm: l.last ? 0 : l.slackEm,
          start: l.start,
          end: l.end,
          sizePt: meta.pt,
          leading: meta.leading,
          align: (l.last ? "left" : b.kind === "p" ? "justify" : "center") as LaidLine["align"],
          blockId: b.id,
          paraIndex: 0,
        }));
      }
      return {
        blockId: b.id,
        kind: b.kind,
        source: b.source,
        lines,
        startsHere: idx === 0,
      } as LaidFragment;
    });
    const view: LaidPage = {
      id: page.id,
      role: page.role,
      title: page.title,
      chapterId: page.chapterId,
      volumeId: page.volumeId,
      front: from === "front",
      folio: null,
      frozen: page.frozen,
      fragments: frags,
      empty: frags.length === 0 || frags.every((f) => !f.lines.length && !f.image),
      inserted: from === "body",
      firstBlockId: page.blocks[0]?.id,
    };
    return view;
  };

  const emitPage = (page: PageDoc) => {
    finish();
    pages.push(staticFragments(page, "body"));
  };

  const queue = [...opts.inserts];
  const volumes = [...(opts.volumePages ?? [])];

  const startChapter = (chapter: ChapterFlow) => {
    /* 章首右页起：先补空白，再开章首页，避免先开一页又空着。 */
    if (doc.chapterRecto && sheetCount > 0 && (sheetCount + 1) % 2 === 0) {
      newPage({ role: "blank" });
      cur.used = 1;
      finish();
    }
    newPage({ chapterId: chapter.chapterId, volumeId: chapter.volumeId }, true);
  };

  for (const chapter of opts.chapters) {
    const vol = volumes.find((v) => v.id === chapter.volumeId);
    if (vol) {
      emitPage(vol);
      const i = volumes.indexOf(vol);
      if (i >= 0) volumes.splice(i, 1);
    }
    startChapter(chapter);

    for (let bi = 0; bi < chapter.blocks.length; bi += 1) {
      const block = chapter.blocks[bi];

      while (queue.length && queue[0].beforeChapterId === chapter.chapterId && bi === 0) {
        emitPage(queue.shift()!.page);
        startChapter(chapter);
      }
      while (
        queue.length &&
        (queue[0].beforeBlockId === block.id ||
          (bi === 0 && queue[0].beforeBlockId === `h_${chapter.chapterId}`))
      ) {
        emitPage(queue.shift()!.page);
        newPage({ chapterId: chapter.chapterId, volumeId: chapter.volumeId });
      }

      if (block.brkBefore && open && cur.used > 0) {
        newPage({ chapterId: chapter.chapterId, volumeId: chapter.volumeId });
      }
      if (!open) newPage({ chapterId: chapter.chapterId, volumeId: chapter.volumeId });

      const meta = headingSpec(spec, block.kind);
      const sizePx = ptToPx(meta.pt);
      const linePx = sizePx * meta.leading;
      const gap = (block.gapEm ?? (block.kind === "p" ? spec.paraGapEm : 0.55)) * bodyPx;

      const makeLines = (): BreakLine[] => {
        if (vertical) {
          const perColumn = Math.max(6, Math.floor(box.hPx / (sizePx * 1.04)));
          return breakColumns(block.text, perColumn);
        }
        return breakLines(block.text, {
          font,
          maxEm,
          firstIndentEm: block.source ? spec.firstIndentEm : 0,
          trackingEm: spec.trackingEm,
          align: (block.align ?? (block.kind === "p" ? spec.align : "center")) as "center" | "left" | "justify",
          forcedBreaks: block.forcedBreaks,
        });
      };

      if (block.kind === "image") {
        const hPx = mmToPx(block.heightMm ?? box.hMm * 0.55);
        if (cur.used + hPx > box.hPx && cur.used > 0.5) {
          newPage({ chapterId: chapter.chapterId, volumeId: chapter.volumeId });
        }
        const frag: LaidFragment = {
          blockId: block.id,
          kind: "image",
          source: block.source,
          lines: [],
          image: {
            src: block.src ?? "",
            widthMm: block.widthMm ?? box.wMm * 0.8,
            heightMm: block.heightMm ?? box.hMm * 0.55,
          },
          startsHere: cur.page.fragments.length === 0,
        };
        cur.page.fragments.push(frag);
        cur.used += hPx + gap * 0.4;
        frag.gapPx = gap * 0.4;
        cur.frag = null;
        continue;
      }

      const lines = makeLines();
      if (!lines.length) continue;

      // 标题跟随后文：标题 + 两行正文放不下，整块下移
      if ((block.kind === "heading" || block.kind === "title" || block.kind === "kicker") && cur.used > 0.5) {
        const need = lines.length * linePx + gap + bodyLine * 2;
        if (cur.used + need > box.hPx) newPage({ chapterId: chapter.chapterId, volumeId: chapter.volumeId });
      }
      // 孤行：段首至少两行
      if (block.kind === "p" && cur.used > 0.5 && box.hPx - cur.used < bodyLine * 2) {
        newPage({ chapterId: chapter.chapterId, volumeId: chapter.volumeId });
      }

      const paraIndex = block.source?.paraIndex ?? bi;
      for (let li = 0; li < lines.length; li += 1) {
        const line = lines[li];
        if (cur.used + linePx > box.hPx) {
          // 寡行：这一页只剩这一行，把它一起带走
          const frag = cur.frag;
          if (frag && frag.lines.length === 1 && li > 0) {
            frag.lines.pop();
            cur.used -= linePx;
            cur.frag = null;
          }
          newPage({ chapterId: chapter.chapterId, volumeId: chapter.volumeId });
        }
        if (!cur.frag) {
          cur.frag = {
            blockId: block.id,
            kind: block.kind,
            source: block.source,
            lines: [],
            startsHere: cur.page.fragments.length === 0,
          };
          cur.page.fragments.push(cur.frag);
        }
        cur.frag.lines.push({
          text: line.text,
          indentEm: line.indentEm,
          slackEm: line.last ? 0 : line.slackEm,
          start: line.start,
          end: line.end,
          sizePt: meta.pt,
          leading: meta.leading,
          align: (line.last
            ? block.kind === "p"
              ? "left"
              : "center"
            : block.align ?? (block.kind === "p" ? spec.align : "center")) as LaidLine["align"],
          blockId: block.id,
          paraIndex,
        });
        cur.used += linePx;
      }
      cur.used += gap;
      if (cur.frag) cur.frag.gapPx = gap;
      cur.frag = null;
    }
    finish();
  }

  while (queue.length) emitPage(queue.shift()!.page);
  finish();
  for (const bp of opts.backPages ?? []) emitPage(bp);
  const bodyStart = pages.findIndex((p) => !p.front);

  /* 前置页：封面 / 版权 / 献词 / 目录 */
  const front: LaidPage[] = [];
  let romanSeq = 0;
  const asFront = (page: PageDoc): LaidPage => {
    romanSeq += 1;
    const view = staticFragments(page, "front");
    view.roman = roman(romanSeq);
    return view;
  };

  for (const fp of opts.frontPages) front.push(asFront(fp));

  const chapterFolios: Record<string, number> = {};
  const bodyPages = pages.slice(bodyStart);
  bodyPages.forEach((p, idx) => {
    if (p.chapterStart && p.chapterId) chapterFolios[p.chapterId] = doc.headerFooter.folioStart + idx;
  });

  if (opts.includeToc !== false && opts.chapters.length > 1) {
    const tocPages = buildToc(opts.chapters, chapterFolios, doc, box.hPx);
    for (const tp of tocPages) front.push(asFront(tp));
  }

  const all = [...front, ...bodyPages];
  // 正文页码：从第一张正文页开始连续编号，插页也占号
  let n = doc.headerFooter.folioStart;
  for (const p of all) {
    if (p.front) continue;
    p.folio = n;
    n += 1;
  }

  return {
    pages: all,
    bodyPages: bodyPages.length,
    chapterFolios,
    signatureSheets: Math.ceil((all.length + 3) / 16),
  };
}

function buildToc(
  chapters: ChapterFlow[],
  folios: Record<string, number>,
  doc: LayoutDoc,
  hPx: number,
): PageDoc[] {
  const blocks: BlockDoc[] = [];
  let lastVolume = "";
  for (const c of chapters) {
    if (c.volumeTitle && c.volumeTitle !== lastVolume) {
      lastVolume = c.volumeTitle;
      blocks.push({ id: `tocvol_${c.volumeId}`, kind: "kicker", text: c.volumeTitle });
    }
    const f = folios[c.chapterId];
    if (f === undefined) continue;
    blocks.push({ id: `toc_${c.chapterId}`, kind: "toc", text: `${c.chapterTitle}\u0000${f}` });
  }
  const bodyPx = ptToPx(doc.typography.sizePt);
  const perPage = Math.max(10, Math.floor(hPx / (bodyPx * 1.95)));
  const out: PageDoc[] = [];
  for (let i = 0; i < blocks.length; i += perPage) {
    out.push({
      id: `tocpage_${out.length + 1}`,
      role: "toc",
      title: "目录",
      blocks: [
        { id: `toctitle_${i}`, kind: "title", text: "目录" },
        ...blocks.slice(i, i + perPage),
      ],
    });
  }
  if (out.length === 0) {
    out.push({ id: "tocpage_1", role: "toc", title: "目录", blocks: [{ id: "toctitle_0", kind: "title", text: "目录" }] });
  }
  return out;
}
