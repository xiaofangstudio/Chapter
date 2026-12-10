/**
 * 排版模型：页 / 块 / 行 / 字锚点。
 *
 * 这是「页内改字能回写正文」的地基：每个 Block 都带着 sourceRef
 * （chapterId + 段落序号 + 段内起止偏移），改字只改这一段，
 * 不会把整个章节重写一遍。
 */

export type PaperKey = "A4" | "A5" | "B5" | "16K" | "32K" | "custom";

export interface PaperSpec {
  key: PaperKey;
  label: string;
  widthMm: number;
  heightMm: number;
}

export const PAPERS: Record<PaperKey, PaperSpec> = {
  A4: { key: "A4", label: "A4 · 210×297", widthMm: 210, heightMm: 297 },
  A5: { key: "A5", label: "A5 · 148×210", widthMm: 148, heightMm: 210 },
  B5: { key: "B5", label: "B5 · 176×250", widthMm: 176, heightMm: 250 },
  "16K": { key: "16K", label: "16 开 · 185×260", widthMm: 185, heightMm: 260 },
  "32K": { key: "32K", label: "32 开 · 130×184", widthMm: 130, heightMm: 184 },
  custom: { key: "custom", label: "自定义", widthMm: 210, heightMm: 297 },
};

export const MM_PER_PX = 25.4 / 96;

export function mmToPx(mm: number): number {
  return mm / MM_PER_PX;
}

export function ptToPx(pt: number): number {
  return (pt * 96) / 72;
}

export type TextFlow = "horizontal" | "rtl" | "vertical-mn";

export interface TypeSpec {
  /** body: 正文；sans: 黑体；kai: 楷体 */
  cjk: "serif" | "sans" | "kai";
  latin: string;
  sizePt: number;
  leading: number; // 行距倍数
  trackingEm: number; // 字距，单位为 em
  firstIndentEm: number;
  paraGapEm: number;
  align: "justify" | "left" | "center";
  flow: TextFlow;
  /** 标题层级字号倍率；老版面没有这几个字段时按默认值算。 */
  titleScale?: number;
  headingScale?: number;
  captionScale?: number;
  kickerScale?: number;
}

export interface MarginSpec {
  topMm: number;
  bottomMm: number;
  innerMm: number;
  outerMm: number;
  bindingMm: number;
  headerMm: number;
  footerMm: number;
}

export interface HeaderFooterSpec {
  enabled: boolean;
  oddEven: boolean;
  folioStyle: "arabic" | "roman" | "chinese";
  folioStart: number;
  /** 页码左右位置；auto = 奇右偶左。 */
  folioAlign?: "auto" | "left" | "center" | "right";
  bookTitle: string;
  showRule: boolean;
  chapterOnHeader: boolean;
}

export interface PageExtras {
  subtitle?: string;
  publisher?: string;
  edition?: string;
  isbn?: string;
  price?: string;
  dedication?: string;
}

export type PageRole =
  | "cover"
  | "copyright"
  | "dedication"
  | "toc"
  | "volume"
  | "plate"
  | "blank"
  | "body";

export interface SourceRef {
  chapterId: string;
  paraIndex: number;
  offsetStart: number;
  offsetEnd: number;
}

export interface BlockDoc {
  id: string;
  kind: "title" | "author" | "heading" | "kicker" | "p" | "quote" | "image" | "caption" | "toc" | "plate";
  text: string;
  source?: SourceRef;
  /** 手动断行位置（段内字符偏移），只进版面，不进正文。 */
  forcedBreaks?: number[];
  /** 这一段从新页开始（分页符）。 */
  brkBefore?: boolean;
  /** 手动断行/合行之外的版面微调。 */
  gapEm?: number;
  align?: "justify" | "left" | "center" | "right";
  src?: string;
  widthMm?: number;
  heightMm?: number;
}

export interface PageDoc {
  id: string;
  role: PageRole;
  chapterId?: string;
  volumeId?: string;
  title?: string;
  /** 页面冻结：改别处时这一页的行位置与页码不动（分页时整页保留）。 */
  frozen?: boolean;
  blocks: BlockDoc[];
  /** 前置部分（罗马数字）还是正文（阿拉伯数字）。 */
  front?: boolean;
}

export interface LayoutDoc {
  version: 3;
  revision: number;
  paper: PaperKey;
  paperCustom: { widthMm: number; heightMm: number };
  margin: MarginSpec;
  typography: TypeSpec;
  headerFooter: HeaderFooterSpec;
  cover: { title: string; author: string; subtitle: string; image?: string; style: string };
  extras: PageExtras;
  /** 书的正文章节 → 块。块里存正文，改字时与 chapters/*.md 双向同步。 */
  chapters: ChapterDoc[];
  /** 插在正文指定位置的独立页（扉页 / 插图 / 留白）。 */
  inserts: InsertEntry[];
  /** 前置页（封面 / 版权 / 献词）与后置页。 */
  frontPages: PageDoc[];
  backPages: PageDoc[];
  chapterRecto: boolean;
  includeToc: boolean;
  volumeDivider: boolean;
  /** 出血位（mm），印刷厂切边用；0 表示不出血。 */
  bleedMm?: number;
  /** 在 PDF 上画裁切线。 */
  cropMarks?: boolean;
  /** 字体口径迁移标记：1 = 已从旧版宋体切到无衬线。 */
  typefaceVersion?: number;
  /** 边距口径迁移标记：1 = 已从旧版 30px 默认切到 45px。 */
  marginVersion?: number;
  updatedAt: number;
}

export interface ChapterDoc {
  chapterId: string;
  volumeId: string;
  blocks: BlockDoc[];
}

export interface InsertEntry {
  page: PageDoc;
  beforeBlockId?: string;
  beforeChapterId?: string;
  /** 插在全书正文最后。 */
  atEnd?: boolean;
}

export interface ChapterFlow {
  chapterId: string;
  volumeId: string;
  volumeTitle?: string;
  chapterTitle: string;
  blocks: BlockDoc[];
}

export const DEFAULT_TYPO: TypeSpec = {
  /* 默认无衬线：正文要像文档/Word，不要默认宋体圣经体 */
  cjk: "sans",
  latin: "Arial",
  sizePt: 10.5,
  leading: 1.75,
  trackingEm: 0,
  firstIndentEm: 2,
  paraGapEm: 0.5,
  align: "justify",
  flow: "horizontal",
  titleScale: 2.2,
  headingScale: 1.5,
  captionScale: 0.82,
  kickerScale: 0.95,
};

export const DEFAULT_MARGIN: MarginSpec = {
  /* 默认四边 45px（96dpi ≈ 11.91mm）：30px 在 80% 预览里只剩 24px，太贴纸边 */
  topMm: 11.91,
  bottomMm: 11.91,
  innerMm: 11.91,
  outerMm: 11.91,
  bindingMm: 0,
  headerMm: 8,
  footerMm: 8,
};

export const DEFAULT_HF: HeaderFooterSpec = {
  enabled: true,
  oddEven: true,
  folioStyle: "arabic",
  folioStart: 1,
  folioAlign: "auto",
  bookTitle: "",
  showRule: false,
  chapterOnHeader: false,
};

export const CJK_FONTS: Record<TypeSpec["cjk"], { label: string; stack: string }> = {
  serif: { label: "宋体", stack: `"Source Han Serif SC","Noto Serif CJK SC","Songti SC",SimSun,serif` },
  sans: { label: "黑体", stack: `"Microsoft YaHei UI","Microsoft YaHei","Source Han Sans SC","Noto Sans CJK SC","PingFang SC",SimHei,sans-serif` },
  kai: { label: "楷体", stack: `"Kaiti SC",KaiTi,STKaiti,serif` },
};

export function fontCss(spec: TypeSpec): string {
  /* 中文字体必须排在 Arial 前面：Arial 在中文字符上会落回宋体，正是之前“越改越像圣经体”的根因 */
  return CJK_FONTS[spec.cjk].stack.replace(/,\s*(sans-serif|serif)$/, `,"${spec.latin}",$1`);
}

let seq = 0;
export function uid(prefix: string): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq.toString(36)}`;
}
