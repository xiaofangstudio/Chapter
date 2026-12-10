/**
 * Project → LayoutDoc，以及页级操作、正文回写。
 *
 * 正文只有一份：chapters/*.md。版面里的块只是正文的投影，
 * 改字时先改块，再把整段重写成新的 body 落盘，两边永远一致。
 */
import type { Project } from "../../types";
import {
  BlockDoc,
  ChapterDoc,
  ChapterFlow,
  DEFAULT_HF,
  DEFAULT_MARGIN,
  DEFAULT_TYPO,
  InsertEntry,
  LayoutDoc,
  PageDoc,
  TypeSpec,
  uid,
} from "./model";

export interface Paragraph {
  index: number;
  text: string;
  /** 在 body 原文里的行号，回写时用。 */
  line: number;
}

/** 把 body 拆成段落：空行不算段，段序号按「第几个非空行」计。 */
export function splitBody(body: string): Paragraph[] {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const out: Paragraph[] = [];
  let idx = 0;
  lines.forEach((raw, line) => {
    const text = raw.trim();
    if (!text) return;
    out.push({ index: idx, text, line });
    idx += 1;
  });
  return out;
}

/** 用新段落文本重建 body，保留原有的空行与行序。 */
export function rebuildBody(body: string, paragraphIndex: number, next: string): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let idx = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].trim()) continue;
    if (idx === paragraphIndex) {
      lines[i] = next;
      return lines.join("\n");
    }
    idx += 1;
  }
  // 找不到就追加一段，绝不丢原文
  return `${lines.join("\n").replace(/\s+$/u, "")}\n\n${next}`;
}

export function deleteParagraph(body: string, paragraphIndex: number): string {
  return removeParagraphs(body, [paragraphIndex]);
}

/** 一次删掉多个段号（删整页正文用），保留原空行节奏。 */
export function removeParagraphs(body: string, paragraphIndexes: number[]): string {
  const drop = new Set(paragraphIndexes);
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let idx = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].trim()) continue;
    if (drop.has(idx)) lines[i] = "";
    idx += 1;
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
}

export function paragraphCount(body: string): number {
  return splitBody(body).length;
}

function blocksFromBody(chapterId: string, body: string): BlockDoc[] {
  return splitBody(body).map((p) => ({
    id: `p_${chapterId}_${p.index}`,
    kind: "p",
    text: p.text,
    source: {
      chapterId,
      paraIndex: p.index,
      offsetStart: 0,
      offsetEnd: p.text.length,
    },
  }));
}

export function newLayoutDoc(project: Project, coverSrc?: string): LayoutDoc {
  const meta = project.meta;
  const chapters: ChapterDoc[] = project.outline.volumes.flatMap((v) =>
    v.chapters.map((c) => ({
      chapterId: c.id,
      volumeId: v.id,
      blocks: blocksFromBody(c.id, project.bodies[c.id] ?? ""),
    })),
  );

  const frontPages: PageDoc[] = [
    {
      id: "pg_cover",
      role: "cover",
      front: true,
      title: meta.title,
      blocks: [
        { id: "cv_title", kind: "title", text: meta.title },
        { id: "cv_author", kind: "author", text: meta.author || "" },
      ],
    },
  ];
  if (meta.frontMatter?.trim()) {
    frontPages.push({
      id: "pg_preface",
      role: "body",
      front: true,
      title: "序",
      blocks: splitBody(meta.frontMatter).map((p, i) => ({
        id: `fm_${i}`,
        kind: "p" as const,
        text: p.text,
      })),
    });
  }

  return {
    version: 3,
    revision: 0,
    paper: "A5",
    paperCustom: { widthMm: 148, heightMm: 210 },
    margin: { ...DEFAULT_MARGIN },
    typography: { ...DEFAULT_TYPO },
    headerFooter: { ...DEFAULT_HF, bookTitle: meta.title, chapterOnHeader: true },
    cover: {
      title: meta.title,
      author: meta.author,
      subtitle: meta.description?.slice(0, 40) ?? "",
      image: coverSrc,
      style: "classic",
    },
    extras: { publisher: "", edition: "第 1 版", isbn: "", price: "" },
    chapters,
    inserts: [],
    frontPages,
    backPages: [],
    chapterRecto: true,
    includeToc: true,
    volumeDivider: false,
    bleedMm: 0,
    cropMarks: false,
    typefaceVersion: 1,
    marginVersion: 1,
    updatedAt: Date.now(),
  };
}

/** 正文被别处改过时，把块的文字同步成最新，保留分页符与手动断行。 */
export function syncFromProject(doc: LayoutDoc, project: Project, coverSrc?: string): LayoutDoc {
  const next: LayoutDoc = {
    ...doc,
    cover: {
      ...doc.cover,
      title: project.meta.title || doc.cover.title,
      author: project.meta.author || doc.cover.author,
      ...(coverSrc ? { image: coverSrc } : {}),
    },
    chapters: doc.chapters.map((ch) => {
      const body = project.bodies[ch.chapterId] ?? "";
      const paras = splitBody(body);
      const oldById = new Map(ch.blocks.map((b) => [b.id, b]));
      const blocks: BlockDoc[] = paras.map((p) => {
        const id = `p_${ch.chapterId}_${p.index}`;
        const old = oldById.get(id);
        return {
          id,
          kind: "p",
          text: p.text,
          source: {
            chapterId: ch.chapterId,
            paraIndex: p.index,
            offsetStart: 0,
            offsetEnd: p.text.length,
          },
          brkBefore: old?.brkBefore,
          forcedBreaks: old?.forcedBreaks,
          gapEm: old?.gapEm,
          align: old?.align,
        };
      });
      return { ...ch, blocks };
    }),
  };
  // 新增章节
  for (const v of project.outline.volumes) {
    for (const c of v.chapters) {
      if (next.chapters.some((x) => x.chapterId === c.id)) continue;
      next.chapters.push({
        chapterId: c.id,
        volumeId: v.id,
        blocks: blocksFromBody(c.id, project.bodies[c.id] ?? ""),
      });
    }
  }
  next.chapters = next.chapters.filter((ch) => chaptersIds(project).has(ch.chapterId));
  return next;
}

function chaptersIds(project: Project): Set<string> {
  const ids = new Set<string>();
  for (const v of project.outline.volumes) for (const c of v.chapters) ids.add(c.id);
  return ids;
}

export function chaptersAsFlow(doc: LayoutDoc, project: Project): ChapterFlow[] {
  const vols = new Map<string, string>();
  const titles = new Map<string, string>();
  for (const v of project.outline.volumes) {
    vols.set(v.id, v.title);
    for (const c of v.chapters) titles.set(c.id, c.title);
  }
  return doc.chapters
    .filter((ch) => titles.has(ch.chapterId))
    .map((ch) => ({
      chapterId: ch.chapterId,
      volumeId: ch.volumeId,
      volumeTitle: vols.get(ch.volumeId),
      chapterTitle: titles.get(ch.chapterId) ?? "未命名章节",
      blocks: [
        {
          id: `h_${ch.chapterId}`,
          kind: "heading" as const,
          text: titles.get(ch.chapterId) ?? "未命名章节",
        },
        ...ch.blocks,
      ],
    }));
}

/* ───────── 页级操作 ───────── */

export function blankPage(): PageDoc {
  return { id: uid("pg"), role: "blank", blocks: [] };
}

export function platePage(src: string, widthMm: number, heightMm: number): PageDoc {
  return {
    id: uid("pg"),
    role: "plate",
    blocks: [
      {
        id: uid("blk"),
        kind: "image",
        text: "",
        src,
        widthMm,
        heightMm,
      },
    ],
  };
}

export function dividePage(title: string): PageDoc {
  return {
    id: uid("pg"),
    role: "volume",
    title,
    blocks: [{ id: uid("blk"), kind: "title", text: title }],
  };
}

export function insertBeforePage(doc: LayoutDoc, page: { id: string; firstBlockId?: string; chapterId?: string }, insert: PageDoc): LayoutDoc {
  const entry: InsertEntry = { page: insert };
  if (page.firstBlockId) entry.beforeBlockId = page.firstBlockId;
  else if (page.chapterId) entry.beforeChapterId = page.chapterId;
  return { ...doc, inserts: [...doc.inserts, entry], revision: doc.revision + 1, updatedAt: Date.now() };
}

export function insertAtEnd(doc: LayoutDoc, insert: PageDoc): LayoutDoc {
  return {
    ...doc,
    inserts: [...doc.inserts, { page: insert, atEnd: true }],
    revision: doc.revision + 1,
    updatedAt: Date.now(),
  };
}

export function removeInsert(doc: LayoutDoc, pageId: string): LayoutDoc {
  return {
    ...doc,
    inserts: doc.inserts.filter((i) => i.page.id !== pageId),
    revision: doc.revision + 1,
    updatedAt: Date.now(),
  };
}

/** 插页在书里往前/往后挪一格（同一定锚点的多张插页之间互换顺序）。 */
export function moveInsert(doc: LayoutDoc, pageId: string, dir: -1 | 1): LayoutDoc {
  const i = doc.inserts.findIndex((it) => it.page.id === pageId);
  if (i < 0) return doc;
  const j = i + dir;
  if (j < 0 || j >= doc.inserts.length) return doc;
  const next = [...doc.inserts];
  [next[i], next[j]] = [next[j], next[i]];
  return { ...doc, inserts: next, revision: doc.revision + 1, updatedAt: Date.now() };
}

/** 在某一页所在的块上打一个分页符 / 取消分页。 */
export function setBreak(doc: LayoutDoc, chapterId: string, blockId: string, on: boolean): LayoutDoc {
  return {
    ...doc,
    chapters: doc.chapters.map((ch) =>
      ch.chapterId === chapterId
        ? { ...ch, blocks: ch.blocks.map((b) => (b.id === blockId ? { ...b, brkBefore: on || undefined } : b)) }
        : ch,
    ),
    revision: doc.revision + 1,
    updatedAt: Date.now(),
  };
}

export function setBlockText(doc: LayoutDoc, chapterId: string, blockId: string, text: string): LayoutDoc {
  return {
    ...doc,
    chapters: doc.chapters.map((ch) =>
      ch.chapterId === chapterId
        ? {
            ...ch,
            blocks: ch.blocks.map((b) =>
              b.id === blockId
                ? {
                    ...b,
                    text,
                    source: b.source ? { ...b.source, offsetEnd: text.length } : undefined,
                  }
                : b,
            ),
          }
        : ch,
    ),
    revision: doc.revision + 1,
    updatedAt: Date.now(),
  };
}

export function removeBlocks(doc: LayoutDoc, chapterId: string, blockIds: string[]): LayoutDoc {
  return {
    ...doc,
    chapters: doc.chapters.map((ch) =>
      ch.chapterId === chapterId ? { ...ch, blocks: ch.blocks.filter((b) => !blockIds.includes(b.id)) } : ch,
    ),
    revision: doc.revision + 1,
    updatedAt: Date.now(),
  };
}

/** 排版体检：返回需要提醒的项。 */
export function inspect(doc: LayoutDoc, project: Project): { level: "warn" | "info"; text: string }[] {
  const issues: { level: "warn" | "info"; text: string }[] = [];
  const totalWords = Object.values(project.bodies).reduce((n, b) => n + b.replace(/\s+/g, "").length, 0);
  if (totalWords > 0 && doc.chapters.length === 0) issues.push({ level: "warn", text: "版面里还没有章节" });
  for (const ch of doc.chapters) {
    for (const b of ch.blocks) {
      if (b.kind === "p" && b.text.length > 400) {
        issues.push({ level: "info", text: `有一段超过 400 字，建议拆段（${b.text.slice(0, 18)}…）` });
        break;
      }
    }
  }
  if (doc.typography.sizePt < 9) issues.push({ level: "warn", text: "字号小于 9pt，印刷会偏小" });
  if (doc.margin.innerMm < 10) issues.push({ level: "warn", text: "内侧页边距小于 10mm，装订会吃字" });
  return issues.slice(0, 6);
}

export type { TypeSpec };
