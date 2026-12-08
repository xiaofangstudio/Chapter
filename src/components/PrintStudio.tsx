import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { shareFile } from "@choochmeque/tauri-plugin-sharekit-api";
import type { Project } from "../types";
import { api, errText, type MobilePdfJob } from "../lib/api";
import { mdToHtml } from "../lib/text";
import { t } from "../lib/i18n";
import { Icon } from "./Icon";

type Paper = "A4" | "A5" | "B5" | "16K";
type PrintTarget = "pdf" | "word";

interface PrintImage {
  id: string;
  src: string;
  name: string;
  width: number;
  height: number;
}

interface PrintBlock {
  kind: "title" | "author" | "heading" | "kicker" | "p" | "quote" | "image" | "pagebreak";
  text?: string;
  src?: string;
  width?: number;
  height?: number;
  pageBreak?: boolean;
}

export interface PrintOptions {
  paper: Paper;
  margin: "normal" | "narrow" | "wide";
  font: "serif" | "sans";
  fontSize: number;
  lineHeight: number;
  indent: number;
  chapterBreak: boolean;
  includeMatter: boolean;
  blankFirst: boolean;
  blankLast: boolean;
  titlePage: boolean;
  toc: boolean;
  pageNumbers: boolean;
}

const DEFAULT_OPTS: PrintOptions = {
  paper: "A4",
  margin: "normal",
  font: "serif",
  fontSize: 11,
  lineHeight: 1.75,
  indent: 2,
  chapterBreak: true,
  includeMatter: true,
  blankFirst: true,
  blankLast: true,
  titlePage: true,
  toc: true,
  pageNumbers: true,
};

const PRESETS: { id: string; label: string; opts: PrintOptions }[] = [
  {
    id: "book-a5",
    label: "成书 · A5",
    opts: { ...DEFAULT_OPTS, paper: "A5", fontSize: 10.5, lineHeight: 1.8 },
  },
  {
    id: "submit-a4",
    label: "投稿 · A4",
    opts: {
      ...DEFAULT_OPTS,
      paper: "A4",
      margin: "normal",
      fontSize: 12,
      lineHeight: 1.75,
      indent: 2,
      blankFirst: false,
      blankLast: false,
      toc: false,
      titlePage: true,
      pageNumbers: true,
    },
  },
  {
    id: "shop-a4",
    label: "打印店 · A4",
    opts: { ...DEFAULT_OPTS, paper: "A4", margin: "narrow", blankFirst: false, blankLast: false },
  },
];
const PAPER: Record<Paper, [number, number]> = {
  A4: [210, 297],
  A5: [148, 210],
  B5: [176, 250],
  "16K": [184, 260],
};

const MARGIN: Record<PrintOptions["margin"], [number, number]> = {
  normal: [22, 22],
  narrow: [14, 14],
  wide: [28, 28],
};

const PT = 1.3333;

type ExportFormat = "pdf" | "word" | "html" | "md" | "txt" | "epub";

const FORMAT_LABEL: Record<ExportFormat, string> = {
  pdf: "PDF",
  word: "Word",
  html: "HTML",
  md: "Markdown",
  txt: "纯文本",
  epub: "EPUB",
};

/* 导出中心和 Penna 的「导出」页保持同一套说法：格式就是结果长什么样，
   不按软件名分组，免得用户先翻译一遍自己要的是什么。 */
const EXPORT_FORMATS: { key: ExportFormat; label: string; hint: string; icon: string }[] = [
  { key: "pdf", label: "PDF", hint: "按页排好，谁打开都一样", icon: "file" },
  { key: "word", label: "Word", hint: "docx，投稿和编辑都认", icon: "edit" },
  { key: "html", label: "网页", hint: "单个 HTML，浏览器直接看", icon: "export" },
  { key: "md", label: "Markdown", hint: "带标题层级，进笔记和 Git", icon: "typeT" },
  { key: "txt", label: "纯文本", hint: "不带任何标记，贴哪都行", icon: "file" },
  { key: "epub", label: "EPUB", hint: "电子书，阅读器直接翻", icon: "book" },
];

function plain(line: string): string {
  return line
    .replace(/^#{1,6}\s*/, "")
    .replace(/^>\s*/, "")
    .replace(/^[-*+]\s+/, "· ")
    .replace(/^\d+[.)]\s+/, (m) => m.trim() + " ")
    .replace(/!\[[^\]]*]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|\*|_|`|~~)/g, "")
    .trim();
}

function mdBlocks(md: string): PrintBlock[] {
  const out: PrintBlock[] = [];
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let quote: string[] = [];
  const flushQuote = () => {
    if (quote.length) {
      out.push({ kind: "quote", text: quote.join(" ") });
      quote = [];
    }
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      flushQuote();
      continue;
    }
    if (/^([-*_])\1{2,}$/.test(line)) {
      flushQuote();
      continue;
    }
    if (line.startsWith(">")) {
      quote.push(plain(line));
      continue;
    }
    flushQuote();
    if (/^#{1,6}\s/.test(line)) {
      out.push({ kind: "heading", text: plain(line) });
    } else if (/^!\[[^\]]*]\(/.test(line)) {
      continue;
    } else {
      out.push({ kind: "p", text: plain(line) });
    }
  }
  flushQuote();
  return out;
}

function safeName(name: string): string {
  return (name || "未命名").replace(/[\\/:*?"<>|]/g, "_").slice(0, 80);
}

const IS_ANDROID_APP =
  typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

/** Android 没有 Edge，PDF 由 MainActivity 里的 WebView 打印适配器写盘；
 *  这里等原生回调，成功后才把整本 PDF 交给分享面板。 */
function printPdfOnAndroid(job: MobilePdfJob): Promise<void> {
  return new Promise((resolve, reject) => {
    const bridge = (window as unknown as {
      ChapterAndroid?: {
        printHtmlToPdf?: (
          htmlPath: string,
          destPath: string,
          width: number,
          height: number,
          requestId: string,
        ) => void;
      };
      __chapterPdfDone?: (id: string, ok: boolean, message: string) => void;
    });
    if (!bridge.ChapterAndroid?.printHtmlToPdf) {
      reject(new Error("当前安装包没有内置 PDF 分页引擎，请重新安装最新版"));
      return;
    }
    const id = `pdf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const timer = window.setTimeout(() => {
      delete bridge.__chapterPdfDone;
      reject(new Error("PDF 分页超时，请把纸张换成 A5 后重试"));
    }, 240000);
    bridge.__chapterPdfDone = (rid, ok, message) => {
      if (rid !== id) return;
      window.clearTimeout(timer);
      delete bridge.__chapterPdfDone;
      if (ok) resolve();
      else reject(new Error(message || "PDF 写入失败"));
    };
    bridge.ChapterAndroid.printHtmlToPdf(
      job.htmlPath,
      job.destPath,
      job.pageWidth,
      job.pageHeight,
      id,
    );
  });
}

export function PrintStudio({
  project,
  target: initialTarget,
  initialChapter,
  coverSrc,
  preset,
  autoExport,
  openCenter,
  onClose,
  onTypeset,
}: {
  project: Project;
  target: PrintTarget;
  initialChapter?: string;
  coverSrc?: string;
  /** 投稿稿：A4、宋体小四、1.5 倍行距、首行缩进两字、章标题另起一页。 */
  preset?: "submit";
  /** 进来就直接走一次导出，适合「投稿稿」这种不需要调参数的一键流程。 */
  autoExport?: boolean;
  /** 进来先把导出中心弹出来：从「导出」入口直接进排版台时用。 */
  openCenter?: boolean;
  onClose: () => void;
  /** 去专业排版工作台（真分页 + 页级编辑 + 印刷导出）。 */
  onTypeset?: () => void;
}) {
  const [target, setTarget] = useState<PrintTarget>(initialTarget);
  const [opts, setOpts] = useState<PrintOptions>(() => {
    if (preset === "submit") {
      const submit = PRESETS.find((p) => p.id === "submit-a4");
      if (submit) return { ...submit.opts };
    }
    try {
      const raw = localStorage.getItem("chapter.printPreset");
      if (raw) return { ...DEFAULT_OPTS, ...(JSON.parse(raw) as Partial<PrintOptions>) };
    } catch {
      /* ignore */
    }
    return DEFAULT_OPTS;
  });
  const [zoom, setZoom] = useState(() => {
    if (typeof window !== "undefined" && window.innerWidth <= 820) {
      return Math.min(0.5, (window.innerWidth - 36) / 794);
    }
    return 0.82;
  });
  const [previewScope, setPreviewScope] = useState<"chapter" | "book">("book");
  const [bookLimit, setBookLimit] = useState(12);
  const [images, setImages] = useState<Record<string, PrintImage[]>>({});
  const [chapter, setChapter] = useState(
    initialChapter || project.outline.volumes[0]?.chapters[0]?.id || "",
  );
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [doneOk, setDoneOk] = useState(false);
  const [presetSaved, setPresetSaved] = useState(false);
  const [mobilePane, setMobilePane] = useState<"preview" | "settings">("preview");
  /* 导出中心：格式 × 范围 × 拆卷。默认整本，进面板就能直接点一个格式出稿。 */
  const [exOpen, setExOpen] = useState(false);
  const [exScope, setExScope] = useState<"book" | "volume" | "range" | "chapter">("book");
  const [exVol, setExVol] = useState(() => project.outline.volumes[0]?.title ?? "");
  const [exFrom, setExFrom] = useState(
    () => project.outline.volumes[0]?.chapters[0]?.id ?? "",
  );
  const [exTo, setExTo] = useState(() => {
    const vols = project.outline.volumes;
    const last = vols[vols.length - 1]?.chapters ?? [];
    return last[last.length - 1]?.id ?? "";
  });
  const [exSplit, setExSplit] = useState(false);
  const [exNote, setExNote] = useState("");

  const chapters = useMemo(
    () =>
      project.outline.volumes.flatMap((v) =>
        v.chapters.map((c) => ({ id: c.id, title: c.title, volume: v.title, body: project.bodies[c.id] ?? "" })),
      ),
    [project],
  );

  const focused = chapters.find((c) => c.id === chapter) ?? chapters[0];

  /* 目录页码必须在排完正文后才知道。这里按与后端一致的字号/版心规则先估一遍，
     让预览里的目录和导出后的实际页码基本一致；导出时后端会再精确重算。 */
  const measurePagination = useCallback(() => {
    const [pw, ph] = PAPER[opts.paper];
    const [mt, ml] = MARGIN[opts.margin];
    const innerW = (pw - ml * 2) * 2.8346;
    const innerH = (ph - mt * 2) * 2.8346;
    const linesPerPage = Math.max(8, Math.floor(innerH / (opts.fontSize * opts.lineHeight)));
    const charsPerLine = Math.max(10, Math.floor(innerW / (opts.fontSize * 1.02)));
    const starts: Record<string, number> = {};
    let page = 1;
    let used = 0;
    let first = true;
    for (const c of chapters) {
      if (opts.chapterBreak && !first) {
        page += 1;
        used = 0;
      }
      first = false;
      starts[c.id] = page;
      used += 3.2;
      if (used >= linesPerPage) {
        page += 1;
        used = 0;
      }
      for (let k = 0; k < (images[c.id]?.length ?? 0); k += 1) {
        if (used + 7 > linesPerPage) {
          page += 1;
          used = 0;
        }
        used += 7;
      }
      const paras = c.body.replace(/\r\n/g, "\n").split(/\n+/).map(plain).filter(Boolean);
      for (const text of paras) {
        const need = Math.max(1, Math.ceil(text.length / charsPerLine)) + 0.45;
        if (used + need > linesPerPage) {
          page += 1;
          used = 0;
        }
        used += need;
      }
    }
    const tocPerPage = Math.max(12, Math.floor((ph - MARGIN[opts.margin][0] * 2 - 18) / 7.2));
    return { starts, tocPerPage, linesPerPage, charsPerLine, total: page };
  }, [chapters, opts, images]);

  /* 整本书可能几十万字：进工作台时先出界面，再把目录页码测算放到空闲时段，
     避免 i18n 懒加载和全文扫描一起堵住首帧。 */
  const [pagination, setPagination] = useState<{
    starts: Record<string, number>;
    tocPerPage: number;
    linesPerPage: number;
    charsPerLine: number;
    total: number;
  }>({ starts: {}, tocPerPage: 20, linesPerPage: 30, charsPerLine: 35, total: 1 });

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const idle =
        window.requestIdleCallback ??
        ((fn: IdleRequestCallback) => window.setTimeout(() => fn({} as IdleDeadline), 240));
      idle(() => {
        if (cancelled) return;
        setPagination(measurePagination());
      });
    }, 60);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [measurePagination]);

  const tocChunks = useMemo(() => {
    const rows = chapters.map((c) => ({ ...c, page: pagination.starts[c.id] ?? 1 }));
    // 目录页跟纸张走：A4 一页能放三十来条，A5 十几条，不再固定 12 行留半页空白。
    const per = Math.max(8, pagination.tocPerPage - 2);
    const chunks: (typeof rows)[] = [];
    for (let i = 0; i < rows.length; i += per) chunks.push(rows.slice(i, i + per));
    return chunks.length ? chunks : [[]];
  }, [chapters, pagination]);

  const [pw, ph] = PAPER[opts.paper];  const [mt, ml] = MARGIN[opts.margin];
  const scale = 3.7795 * zoom;
  const sheetW = pw * scale;
  const padY = mt * scale;
  const padX = ml * scale;
  const previewFont = opts.fontSize * PT * zoom;
  const pageLabel = `${opts.paper} · ${pw}×${ph}mm · 版心 ${pw - ml * 2}×${ph - mt * 2}mm`;

  const addImage = async () => {
    if (!chapter) return;
    const picked = await openDialog({
      multiple: false,
      title: t("选一张插图"),
      filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "gif"] }],
    });
    if (!picked || Array.isArray(picked)) return;
    try {
      const src = await api.imageData(picked);
      const size = await new Promise<{ w: number; h: number }>((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => resolve({ w: 1200, h: 800 });
        img.src = src;
      });
      setImages((prev) => ({
        ...prev,
        [chapter]: [
          ...(prev[chapter] ?? []),
          {
            id: `img_${Date.now().toString(36)}`,
            src,
            name: picked.split(/[\\/]/).pop() || "插图",
            width: size.w,
            height: size.h,
          },
        ],
      }));
    } catch (e) {
      setDoneOk(false);
      setDone(errText(e));
    }
  };

  /* 排版块只和「哪些章、带不带前后副文本」有关，和具体导出成什么格式无关。
     导出中心按卷拆、按区间挑章时都复用这一份，保证每种格式排出来是同一本书。 */
  const blocksFor = (
    list: { id: string; title: string; volume: string; body: string }[],
    matter = true,
  ): PrintBlock[] => {
    const out: PrintBlock[] = [];
    out.push({ kind: "title", text: project.meta.title || "未命名" });
    out.push({ kind: "author", text: project.meta.author || "" });
    if (matter && opts.includeMatter && project.meta.frontMatter?.trim()) {
      out.push({ kind: "heading", text: t("前言") });
      out.push(...mdBlocks(project.meta.frontMatter));
      out.push({ kind: "pagebreak" });
    }
    let firstChapter = true;
    let lastVol: string | null = null;
    for (const c of list) {
      if (c.volume !== lastVol) {
        if (c.volume && c.volume !== t("正文")) out.push({ kind: "kicker", text: c.volume });
        lastVol = c.volume;
      }
      out.push({
        kind: "heading",
        text: c.title,
        pageBreak: opts.chapterBreak && !firstChapter,
      });
      firstChapter = false;
      for (const img of images[c.id] ?? []) {
        out.push({ kind: "image", src: img.src, width: img.width, height: img.height });
      }
      out.push(...mdBlocks(c.body));
    }
    if (matter && opts.includeMatter && project.meta.backMatter?.trim()) {
      out.push({ kind: "heading", text: t("后记"), pageBreak: true });
      out.push(...mdBlocks(project.meta.backMatter));
    }
    return out;
  };

  const buildBlocks = (scope: "chapter" | "book" = previewScope): PrintBlock[] =>
    blocksFor(scope === "chapter" && focused ? [focused] : chapters, scope === "book");

  const exportNow = async () => {
    if (busy) return;
    setBusy(true);
    setDone("");
    try {
      const ext = target === "pdf" ? "pdf" : "docx";
      const scopeLabel = previewScope === "book" ? "整本" : "当前章";
      const doc = {
        ...opts,
        title: project.meta.title || "未命名",
        author: project.meta.author || "",
        cover: previewScope === "book" ? (coverSrc ?? "") : "",
        blocks: buildBlocks(),
      };
      const baseName = `${safeName(project.meta.title)}_${scopeLabel}.${ext}`;
      if (IS_ANDROID_APP) {
        if (target === "pdf") {
          setDone(t("正在把整本按页写进 PDF，页数多时会久一点…"));
          const job = await api.printPrepareMobilePdf(doc, baseName);
          await printPdfOnAndroid(job);
          try {
            await shareFile(`file://${job.destPath}`, {
              mimeType: "application/pdf",
              title: baseName,
            });
          } catch {
            /* 分享面板打不开也不影响文件已经写进导出目录 */
          }
          setDoneOk(true);
          setDone(job.destPath);
        } else {
          const path = await api.printExportToApp(doc, "word", baseName);
          try {
            await shareFile(`file://${path}`, {
              mimeType:
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              title: baseName,
            });
          } catch {
            /* 同上 */
          }
          setDoneOk(true);
          setDone(path);
        }
        return;
      }
      const dest = await saveDialog({
        defaultPath: baseName,
        filters: [{ name: target === "pdf" ? "PDF" : "Word", extensions: [ext] }],
      });
      if (!dest) return;
      await api.printExport(doc, dest, target);
      setDoneOk(true);
      setDone(dest);
    } catch (e) {
      setDoneOk(false);
      setDone(errText(e));
    } finally {
      setBusy(false);
    }
  };

  /* ── 导出中心：格式 × 范围 × 拆卷 ── */
  const exScopeRows = () => {
    if (exScope === "chapter") return focused ? [focused] : [];
    if (exScope === "volume") return chapters.filter((c) => c.volume === exVol);
    if (exScope === "range") {
      const a = chapters.findIndex((c) => c.id === exFrom);
      const b = chapters.findIndex((c) => c.id === exTo);
      if (a < 0 || b < 0) return [];
      const [s, e] = a <= b ? [a, b] : [b, a];
      return chapters.slice(s, e + 1);
    }
    return chapters;
  };

  const exScopeLabel = () => {
    if (exScope === "chapter") return focused?.title ?? "当前章";
    if (exScope === "volume") return exVol || "本卷";
    if (exScope === "range") {
      const a = chapters.find((c) => c.id === exFrom)?.title ?? "";
      const b = chapters.find((c) => c.id === exTo)?.title ?? "";
      return a === b ? a : `${a}–${b}`;
    }
    return "整本";
  };

  const runExport = async (format: ExportFormat) => {
    if (busy) return;
    const rows = exScopeRows();
    if (!rows.length) {
      setDoneOk(false);
      setDone(t("这个范围里没有章节"));
      return;
    }
    setBusy(true);
    setDone("");
    setExNote("");
    try {
      /* EPUB 走整本打包器，范围与拆卷对它没意义，先说清楚再出。 */
      if (format === "epub") {
        const baseName = `${safeName(project.meta.title)}.epub`;
        if (IS_ANDROID_APP) {
          const path = await api.exportBookToApp(project.path, "epub", baseName);
          try {
            await shareFile(`file://${path}`, { mimeType: "application/epub+zip", title: baseName });
          } catch {
            /* 分享面板打不开也不影响文件已经写进导出目录 */
          }
          setDoneOk(true);
          setDone(path);
        } else {
          const dest = await saveDialog({
            defaultPath: baseName,
            filters: [{ name: "EPUB", extensions: ["epub"] }],
          });
          if (!dest) return;
          await api.exportBook(project.path, "epub", dest);
          setDoneOk(true);
          setDone(dest);
        }
        return;
      }

      const groups: { key: string; rows: typeof rows; matter: boolean; cover: boolean }[] = [];
      if (exSplit) {
        const byVol = new Map<string, typeof rows>();
        for (const c of rows) {
          const key = c.volume || t("正文");
          byVol.set(key, [...(byVol.get(key) ?? []), c]);
        }
        for (const [key, list] of byVol) groups.push({ key, rows: list, matter: false, cover: false });
      } else {
        const whole = exScope === "book";
        groups.push({ key: exScopeLabel(), rows, matter: whole, cover: whole });
      }

      const ext = format === "word" ? "docx" : format;
      const written: string[] = [];
      /* 桌面一次导出多份时只选一个文件夹，别让人连点 N 次「另存为」。 */
      let dir = "";
      if (!IS_ANDROID_APP && groups.length > 1) {
        const picked = await openDialog({
          directory: true,
          multiple: false,
          title: t("选一个文件夹放这些文件"),
        });
        if (!picked || Array.isArray(picked)) return;
        dir = picked;
      }

      for (const g of groups) {
        const doc = {
          ...opts,
          title: g.cover
            ? project.meta.title || "未命名"
            : `${project.meta.title || "未命名"} · ${g.key}`,
          author: project.meta.author || "",
          cover: g.cover ? (coverSrc ?? "") : "",
          blocks: blocksFor(g.rows, g.matter),
        };
        const name = `${safeName(project.meta.title)}_${safeName(g.key)}.${ext}`;
        if (IS_ANDROID_APP) {
          if (format === "pdf") {
            const job = await api.printPrepareMobilePdf(doc, name);
            await printPdfOnAndroid(job);
            written.push(job.destPath);
          } else {
            written.push(await api.printExportToApp(doc, format, name));
          }
        } else if (dir) {
          const path = `${dir}/${name}`;
          await api.printExport(doc, path, format);
          written.push(path);
        } else {
          const dest = await saveDialog({
            defaultPath: name,
            filters: [{ name: FORMAT_LABEL[format], extensions: [ext] }],
          });
          if (!dest) return;
          await api.printExport(doc, dest, format);
          written.push(dest);
        }
      }

      setDoneOk(true);
      setExOpen(false);
      setDone(
        written.length > 1
          ? `${written[0]}  ${t("等")} ${written.length} ${t("个文件")}`
          : written[0] ?? "",
      );
      if (IS_ANDROID_APP && written.length > 1) {
        setDoneOk(true);
      }
    } catch (e) {
      setDoneOk(false);
      setDone(errText(e));
    } finally {
      setBusy(false);
    }
  };

  /* 从「导出」直接进来时，先把导出中心亮出来，少一次找按钮。 */
  useEffect(() => {
    if (openCenter) setExOpen(true);
  }, [openCenter]);

  /* 「投稿稿」一键出稿：进来就把参数摆好，直接拉起保存 / 系统分享，不用在排版台里调。 */
  useEffect(() => {
    if (!autoExport) return;
    const timer = window.setTimeout(() => {
      void exportNow();
    }, 600);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoExport]);

  const pageStyle = {
    width: sheetW,
    height: ph * scale,    padding: `${padY}px ${padX}px`,
    fontFamily: opts.font === "serif" ? "var(--font-serif)" : "var(--font-sans)",
    fontSize: previewFont,
    lineHeight: opts.lineHeight,
  };
  const coverPageStyle = {
    width: sheetW,
    height: ph * scale,
    padding: 0,
  };
  const estimatedPages =
    pagination.total +
    (previewScope === "book" && coverSrc ? 1 : 0) +
    (previewScope === "book" && opts.blankFirst ? 1 : 0) +
    (previewScope === "book" && opts.titlePage ? 1 : 0) +
    (previewScope === "book" && opts.toc ? tocChunks.length : 0) +
    (previewScope === "book" && opts.includeMatter && project.meta.frontMatter?.trim() ? 1 : 0) +
    (previewScope === "book" && opts.includeMatter && project.meta.backMatter?.trim() ? 1 : 0) +
    (previewScope === "book" && opts.blankLast ? 1 : 0);

  /* 预览必须和导出一致：一章不是一页，而是按版心高度继续切页。
     这里用和 Rust 后端同一套行数/每行字数规则切正文，避免预览把整章拉成一页。 */
  const previewPages = useMemo(() => {
    type PreviewPage = { key: string; blocks: PrintBlock[]; chapterStart?: boolean };
    const source = previewScope === "book" ? chapters.slice(0, bookLimit) : focused ? [focused] : [];
    if (!source.length) return [] as PreviewPage[];
    // 预览按“屏幕上这张纸”的真实版心算行数：手机 WebView 会把小于 8px
    // 的字强制撑到 8px，不能再拿毫米/磅数估，否则每页都会多塞几行、底部被裁。
    const renderedFont = Math.max(1, previewFont);
    const capacity = Math.max(8, Math.floor((ph * scale - padY * 2) / (renderedFont * opts.lineHeight)));
    const cpl = Math.max(10, Math.floor((sheetW - padX * 2) / (renderedFont * 1.02)));
    const pages: PreviewPage[] = [];
    let cur: PreviewPage = { key: "p0", blocks: [], chapterStart: false };
    let used = 0;
    let pageNo = 0;
    let firstChapter = true;
    const flush = () => {
      if (!cur.blocks.length) return;
      pages.push(cur);
      pageNo += 1;
      cur = { key: `p${pageNo}`, blocks: [], chapterStart: false };
      used = 0;
    };
    const nextPage = () => {
      flush();
    };
    const ensure = (lines: number) => {
      if (used > 0 && used + lines > capacity) nextPage();
    };

    for (const c of source) {
      if (opts.chapterBreak && !firstChapter) nextPage();
      firstChapter = false;
      const volumeTitle = c.volume && c.volume !== t("正文") ? c.volume : "";
      if (volumeTitle) {
        ensure(2.1);
        cur.blocks.push({ kind: "kicker", text: volumeTitle });
        used += 1.9;
      }
      ensure(4.8);
      cur.chapterStart = true;
      cur.blocks.push({ kind: "heading", text: c.title });
      used += 3.2;
      for (const img of images[c.id] ?? []) {
        ensure(7);
        cur.blocks.push({ kind: "image", src: img.src, width: img.width, height: img.height });
        used += 7;
      }
      for (const b of mdBlocks(c.body)) {
        if (b.kind === "heading") {
          ensure(4.2);
          cur.blocks.push({ kind: "kicker", text: b.text ?? "" });
          used += 3.4;
          continue;
        }
        let rest = b.text ?? "";
        while (rest) {
          if (capacity - used < 2) nextPage();
          const avail = Math.max(1, Math.floor(capacity - used) - 1);
          const take = rest.slice(0, Math.max(1, avail * cpl - 2));
          cur.blocks.push({
            kind: b.kind === "quote" ? "quote" : "p",
            text: take,
          });
          used += Math.ceil((take.length + 2) / cpl) + 0.45;
          rest = rest.slice(take.length);
          if (rest) nextPage();
        }
      }
    }
    flush();
    return pages;
  }, [previewScope, chapters, focused, bookLimit, opts.chapterBreak, opts.lineHeight, images, pagination, ph, scale, padX, padY, sheetW, previewFont]);

  const previewPageNode = (p: { key: string; blocks: PrintBlock[]; chapterStart?: boolean }) => (
    <div
      key={p.key}
      className={`ps-page ps-chapter${p.chapterStart && opts.chapterBreak ? " ps-break" : ""}`}
      style={pageStyle}
    >
      {p.blocks.map((b, i) => {
        if (b.kind === "heading") return <h2 key={i}>{b.text}</h2>;
        if (b.kind === "kicker") return <h3 key={i}>{b.text}</h3>;
        if (b.kind === "image") {
          return <img key={i} className="ps-inline-img" src={b.src} alt="" />;
        }
        if (b.kind === "quote") return <blockquote key={i}>{b.text}</blockquote>;
        return <p key={i}>{b.text}</p>;
      })}
    </div>
  );

  return (
    <div className="print-studio">
      <header className="ps-top">
        <button className="btn btn-ghost btn-sm" onClick={onClose}>
          <Icon name="arrow" size={14} />
          {t("返回写作")}
        </button>
        <div className="ps-top-title">
          <b>{t("自打印 · 排版工作台")}</b>
          <em>
            {project.meta.title || "未命名"} · {chapters.length} {t("章")} · {t("约")} {estimatedPages}{" "}
            {t("页")}
          </em>
        </div>
        <div className="ps-mobile-tabs" role="tablist">
          <button className={mobilePane === "preview" ? "on" : ""} onClick={() => setMobilePane("preview")}>
            {t("预览")}
          </button>
          <button className={mobilePane === "settings" ? "on" : ""} onClick={() => setMobilePane("settings")}>
            {t("排版设置")}
          </button>
        </div>
        <div className="ps-top-actions">
          <div className="ps-target">
            <button className={target === "pdf" ? "on" : ""} onClick={() => setTarget("pdf")}>
              PDF
            </button>
            <button className={target === "word" ? "on" : ""} onClick={() => setTarget("word")}>
              Word
            </button>
          </div>
          <button className="btn btn-ghost btn-sm ps-quick" onClick={() => onTypeset?.()} disabled={busy}>
            {t("专业排版")}
          </button>
          <button className="btn btn-ghost btn-sm ps-quick" onClick={() => void exportNow()} disabled={busy}>
            {busy ? t("正在排版…") : t("快导")}
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => setExOpen(true)} disabled={busy}>
            <Icon name="export" size={14} />
            {t("导出")}
          </button>
        </div>
      </header>

      <div className={`ps-body mobile-${mobilePane}`}>
        <aside className="ps-panel">
          <section className="ps-sec">
            <h3>{t("排版预设")}</h3>
            <div className="ps-presets">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  className={opts.paper === p.opts.paper && opts.blankFirst === p.opts.blankFirst && opts.toc === p.opts.toc ? "on" : ""}
                  onClick={() => {
                    setOpts(p.opts);
                    setPresetSaved(false);
                  }}
                >
                  {t(p.label)}
                </button>
              ))}
            </div>
            <div className="ps-preset-save">
              <button
                className="btn btn-ghost btn-xs"
                onClick={() => {
                  try {
                    localStorage.setItem("chapter.printPreset", JSON.stringify(opts));
                    setPresetSaved(true);
                    window.setTimeout(() => setPresetSaved(false), 1800);
                  } catch {
                    /* ignore */
                  }
                }}
              >
                <Icon name="check" size={12} />
                {presetSaved ? t("已保存为预设") : t("保存当前设置为预设")}
              </button>
              <button
                className="btn btn-ghost btn-xs"
                onClick={() => setOpts({ ...DEFAULT_OPTS })}
              >
                {t("恢复默认")}
              </button>
            </div>
          </section>

          <section className="ps-sec">
            <h3>{t("成品结构")}</h3>
            <label className="ps-check">
              <input
                type="checkbox"
                checked={opts.blankFirst}
                onChange={(e) => setOpts({ ...opts, blankFirst: e.target.checked })}
              />
              <span>{t("最前面加一张空白页")}</span>
            </label>
            <label className="ps-check">
              <input
                type="checkbox"
                checked={opts.titlePage}
                onChange={(e) => setOpts({ ...opts, titlePage: e.target.checked })}
              />
              <span>{t("加书名页：居中书名与作者")}</span>
            </label>
            <label className="ps-check">
              <input
                type="checkbox"
                checked={opts.toc}
                onChange={(e) => setOpts({ ...opts, toc: e.target.checked })}
              />
              <span>{t("自动生成目录与每章页码")}</span>
            </label>
            <label className="ps-check">
              <input
                type="checkbox"
                checked={opts.pageNumbers}
                onChange={(e) => setOpts({ ...opts, pageNumbers: e.target.checked })}
              />
              <span>{t("正文页脚显示页码")}</span>
            </label>
            <label className="ps-check">
              <input
                type="checkbox"
                checked={opts.blankLast}
                onChange={(e) => setOpts({ ...opts, blankLast: e.target.checked })}
              />
              <span>{t("最后面加一张空白页")}</span>
            </label>
            <p className="ps-hint">
              {t("空白页不会印页码；目录页码从正文第一页算起。")}
            </p>
          </section>

          <section className="ps-sec">
            <h3>{t("纸张与版心")}</h3>
            <label className="ps-row">
              <span>{t("纸张")}</span>
              <select value={opts.paper} onChange={(e) => setOpts({ ...opts, paper: e.target.value as Paper })}>
                <option value="A4">A4 · 210×297</option>
                <option value="A5">A5 · 148×210</option>
                <option value="B5">B5 · 176×250</option>
                <option value="16K">16K · 184×260</option>
              </select>
            </label>
            <label className="ps-row">
              <span>{t("页边距")}</span>
              <select
                value={opts.margin}
                onChange={(e) => setOpts({ ...opts, margin: e.target.value as PrintOptions["margin"] })}
              >
                <option value="normal">{t("常规 · 22mm")}</option>
                <option value="narrow">{t("紧凑 · 14mm")}</option>
                <option value="wide">{t("宽松 · 28mm")}</option>
              </select>
            </label>
            <p className="ps-hint">{pageLabel}</p>
          </section>

          <section className="ps-sec">
            <h3>{t("文字")}</h3>
            <label className="ps-row">
              <span>{t("字体")}</span>
              <select
                value={opts.font}
                onChange={(e) => setOpts({ ...opts, font: e.target.value as PrintOptions["font"] })}
              >
                <option value="serif">{t("宋体 · 正文")}</option>
                <option value="sans">{t("黑体 · 清爽")}</option>
              </select>
            </label>
            <label className="ps-range">
              <span>{t("字号")} <b>{opts.fontSize}pt</b></span>
              <input
                type="range"
                min={9}
                max={16}
                step={0.5}
                value={opts.fontSize}
                onChange={(e) => setOpts({ ...opts, fontSize: Number(e.target.value) })}
              />
            </label>
            <label className="ps-range">
              <span>{t("行距")} <b>{opts.lineHeight.toFixed(2)}</b></span>
              <input
                type="range"
                min={1.4}
                max={2.2}
                step={0.05}
                value={opts.lineHeight}
                onChange={(e) => setOpts({ ...opts, lineHeight: Number(e.target.value) })}
              />
            </label>
            <label className="ps-range">
              <span>{t("首行缩进")} <b>{opts.indent} {t("字")}</b></span>
              <input
                type="range"
                min={0}
                max={4}
                step={1}
                value={opts.indent}
                onChange={(e) => setOpts({ ...opts, indent: Number(e.target.value) })}
              />
            </label>
          </section>

          <section className="ps-sec">
            <h3>{t("分章")}</h3>
            <label className="ps-check">
              <input
                type="checkbox"
                checked={opts.chapterBreak}
                onChange={(e) => setOpts({ ...opts, chapterBreak: e.target.checked })}
              />
              <span>{t("每章从新的一页开始")}</span>
            </label>
            <label className="ps-check">
              <input
                type="checkbox"
                checked={opts.includeMatter}
                onChange={(e) => setOpts({ ...opts, includeMatter: e.target.checked })}
              />
              <span>{t("带上前言与后记")}</span>
            </label>
          </section>

          <section className="ps-sec">
            <h3>{t("插图")}</h3>
            <label className="ps-row">
              <span>{t("章节")}</span>
              <select value={chapter} onChange={(e) => setChapter(e.target.value)}>
                {chapters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </label>
            <button className="btn btn-outline btn-sm ps-add-img" onClick={() => void addImage()}>
              <Icon name="image" size={13} />
              {t("选择图片")}
            </button>
            {chapter && (images[chapter]?.length ?? 0) > 0 && (
              <div className="ps-img-list">
                {(images[chapter] ?? []).map((img) => (
                  <div key={img.id}>
                    <img src={img.src} alt="" />
                    <span>{img.name}</span>
                    <button
                      onClick={() =>
                        setImages((prev) => ({
                          ...prev,
                          [chapter]: (prev[chapter] ?? []).filter((i) => i.id !== img.id),
                        }))
                      }
                      title={t("移除")}
                    >
                      <Icon name="trash" size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <p className="ps-hint">{t("插图会排在对应章节标题之后，PDF 与 Word 都会保留。")}</p>
          </section>

          <section className="ps-sec ps-sec-last">
            <h3>{t("导出范围")}</h3>
            <div className="ps-scope">
              <button
                className={previewScope === "book" ? "on" : ""}
                onClick={() => setPreviewScope("book")}
              >
                {t("整本书")}
              </button>
              <button
                className={previewScope === "chapter" ? "on" : ""}
                onClick={() => setPreviewScope("chapter")}
              >
                {t("当前章")}
              </button>
            </div>
            {previewScope === "chapter" && focused && (
              <p className="ps-hint">
                {t("只导出")}：{focused.title}
              </p>
            )}
            {previewScope === "book" && (
              <>
                <p className="ps-hint">
                  {t("将导出整本")} {chapters.length} {t("章")} · {t("约")} {estimatedPages}{" "}
                  {t("页")}（{t("含封面、书名页、目录和全部章节")}）
                </p>
                <p className="ps-hint">
                  {t("预览先载入")} {Math.min(bookLimit, chapters.length)} / {chapters.length}{" "}
                  {t("章，导出不会少章")}
                </p>
                {bookLimit < chapters.length && (
                  <button
                    className="btn btn-outline btn-sm ps-more"
                    onClick={() => setBookLimit((n) => n + 12)}
                  >
                    <Icon name="plus" size={12} />
                    {t("再载入 12 章")}
                  </button>
                )}
              </>
            )}
            <div className="ps-zoom-row">
              <button onClick={() => setZoom((z) => Math.max(0.45, z - 0.1))}>−</button>
              <span>{Math.round(zoom * 100)}%</span>
              <button onClick={() => setZoom((z) => Math.min(1.2, z + 0.1))}>+</button>
              <button className="fit" onClick={() => setZoom(window.innerWidth <= 820 ? Math.min(0.5, (window.innerWidth - 36) / 794) : 0.82)}>
                {t("适合")}
              </button>
            </div>
          </section>
        </aside>

        <main className="ps-stage">
          <div className="ps-stack" style={{ width: sheetW }}>
            {previewScope === "book" && (
              <>
                {coverSrc && (
                  <div className="ps-page ps-cover-page" style={coverPageStyle}>
                    <img src={coverSrc} alt="" />
                  </div>
                )}
                {opts.blankFirst && (
                  <div className="ps-page ps-title-page ps-blank-page" style={pageStyle}>
                    <span className="ps-blank-mark">{t("空白页")}</span>
                  </div>
                )}
                {opts.titlePage && (
                  <div className="ps-page ps-title-page" style={pageStyle}>
                    <div className="ps-title-main">
                      <b>{project.meta.title || "未命名"}</b>
                      {project.meta.author && <em>{project.meta.author}</em>}
                    </div>
                    <span className="ps-title-foot">Chapter · {t("自打印")}</span>
                  </div>
                )}
                {opts.toc &&
                  tocChunks.map((rows, ti) => {
                    let lastVol = "";
                    return (
                      <div className="ps-page ps-chapter ps-toc-sheet" key={`toc-${ti}`} style={pageStyle}>
                        <h2>{ti === 0 ? t("目录") : `${t("目录")} · ${ti + 1}`}</h2>
                        <div className="ps-toc">
                          {rows.map((c) => {
                            const vol = c.volume !== t("正文") ? c.volume : "";
                            const showVol = Boolean(vol && vol !== lastVol);
                            lastVol = vol;
                            return (
                              <Fragment key={c.id}>
                                {showVol && <div className="ps-toc-vol">{vol}</div>}
                                <div className="ps-toc-row">
                                  <span className="ps-toc-name">{c.title}</span>
                                  <span className="ps-toc-dots" />
                                  <span className="ps-toc-page">{c.page}</span>
                                </div>
                              </Fragment>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                {opts.includeMatter && project.meta.frontMatter?.trim() && (
                  <div className="ps-page ps-chapter ps-matter" style={pageStyle}>
                    <h2>{t("前言")}</h2>
                    <div dangerouslySetInnerHTML={{ __html: mdToHtml(project.meta.frontMatter) }} />
                  </div>
                )}
                {previewPages.map(previewPageNode)}
                {opts.includeMatter && project.meta.backMatter?.trim() && (
                  <div className="ps-page ps-chapter ps-matter" style={pageStyle}>
                    <h2>{t("后记")}</h2>
                    <div dangerouslySetInnerHTML={{ __html: mdToHtml(project.meta.backMatter) }} />
                  </div>
                )}
                {opts.blankLast && (
                  <div className="ps-page ps-title-page ps-blank-page" style={pageStyle}>
                    <span className="ps-blank-mark">{t("空白页")}</span>
                  </div>
                )}
              </>
            )}
            {previewScope === "chapter" && focused && previewPages.length > 0 ? (
              previewPages.map(previewPageNode)
            ) : null}
          </div>
          <p className="ps-stage-hint">
            {previewScope === "chapter"
              ? t("当前是单章排版预览；切到「全书」可以看到标题页与每章的分页位置。")
              : t("全书连续预览；虚线是分页位置。左右栏与真实页面等宽，导出时按上面的纸张尺寸重排。")}
          </p>
        </main>
      </div>

      {exOpen && (
        <div className="ps-ex-mask" onClick={() => !busy && setExOpen(false)}>
          <div className="ps-ex" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <header className="ps-ex-head">
              <div>
                <span className="ps-ex-eyebrow">CHAPTER / EXPORT</span>
                <h3>{t("导出")}</h3>
              </div>
              <button className="icon-btn" onClick={() => setExOpen(false)} title={t("关闭")}>
                <Icon name="close" size={16} />
              </button>
            </header>

            <section className="ps-ex-sec">
              <button
                className="ps-typeset-entry"
                onClick={() => {
                  setExOpen(false);
                  onTypeset?.();
                }}
              >
                <b>专业排版工作台</b>
                <em>真分页 · 页级增删 · 页内改字回写章节 · 印刷级 PDF / Word / HTML</em>
              </button>
            </section>

            <section className="ps-ex-sec">
              <h4>{t("选一种格式，点一下就开始")}</h4>
              <div className="ps-ex-grid">
                {EXPORT_FORMATS.map((f) => (
                  <button
                    key={f.key}
                    className={`ps-ex-card${f.key === target ? " on" : ""}`}
                    disabled={busy}
                    onClick={() => void runExport(f.key)}
                  >
                    <span className="ps-ex-icon">
                      <Icon name={f.icon as "file"} size={17} />
                    </span>
                    <b>{t(f.label)}</b>
                    <em>{t(f.hint)}</em>
                  </button>
                ))}
              </div>
            </section>

            <section className="ps-ex-sec">
              <h4>{t("导出范围")}</h4>
              <div className="ps-ex-scope">
                {(
                  [
                    ["book", "整本"],
                    ["volume", "按卷"],
                    ["range", "章节区间"],
                    ["chapter", "当前章"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    className={exScope === key ? "on" : ""}
                    onClick={() => {
                      setExScope(key);
                      setPreviewScope(key === "chapter" ? "chapter" : "book");
                    }}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>

              {exScope === "volume" && (
                <label className="ps-row">
                  <span>{t("哪一卷")}</span>
                  <select value={exVol} onChange={(e) => setExVol(e.target.value)}>
                    {project.outline.volumes.map((v) => (
                      <option key={v.id} value={v.title}>
                        {v.title} · {v.chapters.length} {t("章")}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {exScope === "range" && (
                <div className="ps-ex-range">
                  <select value={exFrom} onChange={(e) => setExFrom(e.target.value)}>
                    {chapters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                  <span>{t("到")}</span>
                  <select value={exTo} onChange={(e) => setExTo(e.target.value)}>
                    {chapters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <label className="ps-check">
                <input
                  type="checkbox"
                  checked={exSplit}
                  onChange={(e) => setExSplit(e.target.checked)}
                />
                <span>{t("按卷拆成多个文件，每卷一份")}</span>
              </label>

              <p className="ps-hint">
                {t("这次导出")} {exScopeRows().length} {t("章")} · {exScopeLabel()}
                {exSplit ? ` · ${t("拆成")} ${new Set(exScopeRows().map((c) => c.volume)).size} ${t("个文件")}` : ""}
              </p>
              <p className="ps-hint">
                {t("EPUB 固定整本，按阅读器分章；其余格式都按上面的排版设置出稿。")}
              </p>
            </section>

            <footer className="ps-ex-foot">
              <span className="ps-ex-meta">
                {opts.paper} · {opts.fontSize}pt · {opts.lineHeight.toFixed(2)} ·{" "}
                {opts.toc ? t("带目录") : t("无目录")} · {opts.pageNumbers ? t("有页码") : t("无页码")}
              </span>
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setExOpen(false);
                  setMobilePane("settings");
                }}
              >
                {t("改排版设置")}
              </button>
            </footer>

            {exNote && <p className="ps-ex-note">{exNote}</p>}
          </div>
        </div>
      )}

      {done && (
        <div className={`ps-done${doneOk ? "" : " bad"}`}>
          <span>{doneOk ? t("已导出到") : t("导出失败")}</span>
          <b>{done}</b>
          {doneOk && (
            <button onClick={() => void revealItemInDir(done)}>{t("打开所在文件夹")}</button>
          )}
          <button className="close" onClick={() => setDone("")}>
            <Icon name="close" size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
