/**
 * 排版工作台：真分页预览 + 页级增删调序 + 页内改字改行。
 *
 * 预览里的每一行都是引擎算出来的，导出 PDF 用的是同一份页。
 * 页内改字会写回 chapters/*.md，并同步更新内存里的 project。
 */
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { shareFile } from "@choochmeque/tauri-plugin-sharekit-api";
import { api, errText } from "../lib/api";
import type { MobilePdfJob } from "../lib/api";
import type { Project } from "../types";
import {
  PAPERS,
  MM_PER_PX,
  PaperKey,
  TypeSpec,
  fontCss,
} from "../lib/layout/model";
import type { LayoutDoc, MarginSpec, HeaderFooterSpec } from "../lib/layout/model";import { layoutDocument } from "../lib/layout/paginate";
import type { LaidPage, LayoutResult } from "../lib/layout/paginate";
import {
  blankPage,
  chaptersAsFlow,
  dividePage,
  inspect,
  insertAtEnd,
  insertBeforePage,
  moveInsert,
  newLayoutDoc,
  platePage,
  rebuildBody,
  removeParagraphs,
  removeInsert,
  setBlockText,
  syncFromProject,
} from "../lib/layout/build";
import { buildPrintDoc, folioLabel, pagedHtml } from "../lib/layout/render";

const IS_ANDROID = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
const PRESET_KEY = "chapter.typesetPresets.v1";

interface LayoutPreset {
  id: string;
  name: string;
  paper: PaperKey;
  paperCustom: { widthMm: number; heightMm: number };
  margin: MarginSpec;
  typography: TypeSpec;
  headerFooter: HeaderFooterSpec;
  bleedMm: number;
  cropMarks: boolean;
}

function loadPresets(): LayoutPreset[] {
  try {
    const raw = localStorage.getItem(PRESET_KEY);
    const list = raw ? (JSON.parse(raw) as LayoutPreset[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}


function printPdfOnAndroid(job: MobilePdfJob): Promise<void> {
  return new Promise((resolve, reject) => {
    const bridge = window as unknown as {
      ChapterAndroid?: {
        printHtmlToPdf?: (h: string, d: string, w: number, hh: number, id: string) => void;
      };
      __chapterPdfDone?: (id: string, ok: boolean, msg: string) => void;
    };
    if (!bridge.ChapterAndroid?.printHtmlToPdf) {
      reject(new Error("当前安装包没有内置 PDF 分页引擎，请安装最新版"));
      return;
    }
    const id = `ts_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const timer = window.setTimeout(() => {
      delete bridge.__chapterPdfDone;
      reject(new Error("PDF 分页超时，换小一号纸张重试"));
    }, 240000);
    bridge.__chapterPdfDone = (rid, ok, msg) => {
      if (rid !== id) return;
      window.clearTimeout(timer);
      delete bridge.__chapterPdfDone;
      if (ok) resolve();
      else reject(new Error(msg || "PDF 写入失败"));
    };
    bridge.ChapterAndroid.printHtmlToPdf(job.htmlPath, job.destPath, job.pageWidth, job.pageHeight, id);
  });
}

function safeName(s: string): string {
  return (s || "未命名").replace(/[\\/:*?"<>|]/g, "_").slice(0, 48);
}

/* ───────── 导出编辑器 ───────── */

type ExportFormat = "docx" | "pdf" | "txt" | "html";
type ExportScope = "book" | "chapter";

interface ExportSettings {
  scope: ExportScope;
  word: {
    cover: boolean;
    toc: boolean;
    pageNumbers: boolean;
    header: boolean;
    headerChapter: boolean;
  };
  pdf: {
    cover: boolean;
    bleedMm: number;
    cropMarks: boolean;
    header: boolean;
  };
  txt: {
    title: boolean;
    author: boolean;
    chapterNo: boolean;
    separator: string;
    blankLine: boolean;
    indent: boolean;
    width: number;
    eol: "lf" | "crlf";
    bom: boolean;
  };
  html: {
    mode: "flow" | "paged";
    theme: "paper" | "light" | "dark";
    maxWidth: number;
    toc: boolean;
    cover: boolean;
    accent: string;
  };
}

const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
  scope: "book",
  word: { cover: true, toc: true, pageNumbers: true, header: true, headerChapter: true },
  pdf: { cover: true, bleedMm: 0, cropMarks: false, header: true },
  txt: {
    title: true,
    author: true,
    chapterNo: false,
    separator: "",
    blankLine: true,
    indent: false,
    width: 0,
    eol: "lf",
    bom: false,
  },
  html: { mode: "flow", theme: "paper", maxWidth: 760, toc: true, cover: true, accent: "#1b1a17" },
};

const FORMAT_TITLE: Record<ExportFormat, string> = {
  docx: "Word",
  pdf: "PDF",
  txt: "TXT",
  html: "HTML",
};

const FORMAT_HINT: Record<ExportFormat, string> = {
  docx: "docx · 可继续在 Word 里编辑，投稿和批注都认",
  pdf: "按页排好 · 印刷厂和阅读器看到的是同一版",
  txt: "纯文本 · 每一段都能直接改，不丢一个字",
  html: "单个网页 · 手机和电脑打开都不跑版",
};

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function wrapByChars(text: string, width: number): string {
  if (width <= 4) return text;
  const chars = Array.from(text);
  const lines: string[] = [];
  for (let i = 0; i < chars.length; i += width) lines.push(chars.slice(i, i + width).join(""));
  return lines.join("\n");
}

function txtBody(doc: LayoutDoc, settings: ExportSettings, titles: Record<string, string>, chapterId?: string): string {
  const s = settings.txt;
  const chapters = doc.chapters.filter((c) => !chapterId || c.chapterId === chapterId);
  const out: string[] = [];
  const sep = s.separator === "line" ? "────────" : s.separator;
  if (s.title && !chapterId) out.push(doc.cover.title.trim());
  if (s.author && !chapterId && doc.cover.author.trim()) out.push(`作者：${doc.cover.author.trim()}`);
  chapters.forEach((chapter, ci) => {
    const titleBlock = chapter.blocks.find((b) => b.kind === "title");
    const title = (titleBlock?.text || titles[chapter.chapterId] || "").trim();
    const paras = chapter.blocks.filter((b) => b.kind === "p" || b.kind === "quote").map((b) => b.text.trim()).filter(Boolean);
    const absolute = doc.chapters.findIndex((c) => c.chapterId === chapter.chapterId);
    const head = title ? (s.chapterNo ? `第 ${absolute + 1} 章  ${title}` : title) : "";
    const bodyParas = paras.map((p) => (s.indent ? `　　${p}` : p)).map((p) => (s.width > 0 ? wrapByChars(p, s.width) : p));
    const chunk = [head, ...bodyParas].filter(Boolean).join(s.blankLine ? "\n\n" : "\n");
    if (chunk) out.push(chunk);
    if (sep && ci !== chapters.length - 1) out.push(sep);
  });
  let text = out.join("\n\n");
  if (s.eol === "crlf") text = text.replace(/\n/g, "\r\n");
  if (s.bom) text = `\uFEFF${text}`;
  return text;
}

function flowHtml(doc: LayoutDoc, settings: ExportSettings, titles: Record<string, string>, chapterId?: string): string {
  const s = settings.html;
  const chapters = doc.chapters.filter((c) => !chapterId || c.chapterId === chapterId);
  const toc = s.toc && !chapterId
    ? `<nav class="toc"><b>目录</b><ol>${chapters
        .map((c) => {
          const t = c.blocks.find((b) => b.kind === "title")?.text || titles[c.chapterId] || "未命名";
          return `<li><a href="#c-${escHtml(c.chapterId)}">${escHtml(t)}</a></li>`;
        })
        .join("")}</ol></nav>`
    : "";
  const cover =
    s.cover && !chapterId
      ? `<header class="cover"><h1>${escHtml(doc.cover.title)}</h1>${
          doc.cover.subtitle ? `<p class="sub">${escHtml(doc.cover.subtitle)}</p>` : ""
        }<p class="author">${escHtml(doc.cover.author)}</p></header>`
      : "";
  const body = chapters
    .map((c) => {
      const title = c.blocks.find((b) => b.kind === "title")?.text || titles[c.chapterId] || "";
      const paras = c.blocks.filter((b) => b.kind === "p" || b.kind === "quote").map((b) => b.text.trim()).filter(Boolean);
      return `<section class="chapter" id="c-${escHtml(c.chapterId)}">${
        title ? `<h2>${escHtml(title)}</h2>` : ""
      }${paras.map((p) => `<p>${escHtml(p)}</p>`).join("")}</section>`;
    })
    .join("");
  const themes: Record<typeof s.theme, { bg: string; fg: string; soft: string; line: string }> = {
    paper: { bg: "#f7f3ea", fg: "#24221d", soft: "#6b6558", line: "#ded5c4" },
    light: { bg: "#ffffff", fg: "#1d1d1f", soft: "#666", line: "#e5e5e7" },
    dark: { bg: "#121315", fg: "#e8e6e1", soft: "#9b978f", line: "#2b2d31" },
  };
  const t = themes[s.theme];
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${escHtml(doc.cover.title)}</title>
<style>
:root{color-scheme:${s.theme === "dark" ? "dark" : "light"};}
*{box-sizing:border-box}
body{margin:0;background:${t.bg};color:${t.fg};font-family:${fontCss(doc.typography)};line-height:${doc.typography.leading};}
.article{max-width:${s.maxWidth}px;margin:0 auto;padding:56px 28px 88px;}
.cover{text-align:center;padding:72px 0 96px;border-bottom:1px solid ${t.line};margin-bottom:56px;}
.cover h1{font-size:2.4em;letter-spacing:.12em;margin:0 0 20px;}
.cover .sub{color:${t.soft};letter-spacing:.14em;}
.cover .author{color:${t.soft};letter-spacing:.2em;margin-top:24px;}
nav.toc{border:1px solid ${t.line};background:${s.theme === "paper" ? "#fffaf0" : "transparent"};padding:18px 22px;margin:0 0 48px;border-radius:8px;}
nav.toc b{font-size:.85em;letter-spacing:.12em;color:${t.soft}}
nav.toc ol{margin:10px 0 0;padding-left:20px;line-height:1.9}
a{color:${s.accent};text-decoration:none}
.chapter{margin:0 0 52px;}
.chapter h2{font-size:1.55em;line-height:1.4;margin:0 0 26px;padding-bottom:10px;border-bottom:1px solid ${t.line};}
.chapter p{font-size:1em;text-indent:${doc.typography.firstIndentEm}em;margin:0 0 .9em;}
@media(max-width:640px){.article{padding:32px 18px 64px}.cover{padding:44px 0 60px}.cover h1{font-size:1.9em}}
</style></head><body><main class="article">${cover}${toc}${body}</main></body></html>`;
}

function scopedResult(result: LayoutResult, scope: ExportScope, chapterId?: string): LayoutResult {
  if (scope !== "chapter" || !chapterId) return result;
  const pages = result.pages.filter((p) => p.chapterId === chapterId);
  return { ...result, pages, bodyPages: pages.filter((p) => !p.front && p.role !== "cover").length };
}

/* ───────── 单页画布 ───────── */

function PageCanvas({
  doc,
  page,
  scale,
  chapterTitle,
  editable,
  onPickLine,
  onDblLine,
}: {
  doc: LayoutDoc;
  page: LaidPage;
  scale: number;
  chapterTitle?: string;
  editable?: boolean;
  onPickLine?: (f: { blockId: string; paraIndex: number }, offset: number) => void;
  onDblLine?: (blockId: string, paraIndex: number) => void;
}) {
  const paper = doc.paper === "custom" ? doc.paperCustom : PAPERS[doc.paper];
  const m = doc.margin;
  const spec = doc.typography;
  const odd = (page.folio ?? 1) % 2 === 1;
  const left = page.front || odd ? m.innerMm + m.bindingMm : m.outerMm;
  const right = page.front || odd ? m.outerMm : m.innerMm + m.bindingMm;
  const w = paper.widthMm;
  const h = paper.heightMm;
  const bodyPx = (spec.sizePt * 96) / 72;

  return (
    <div
      className="ts-sheet"
      style={{
        width: `${w * (96 / 25.4) * scale}px`,
        height: `${h * (96 / 25.4) * scale}px`,
      }}
    >
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          /* 纸面外框已经是缩放后的尺寸；里面必须按未缩放的整页尺寸排版，
             否则 132mm 的正文盒会被外框提前裁掉，右边和底下各空 20%。 */
          width: `${w * (96 / 25.4)}px`,
          height: `${h * (96 / 25.4)}px`,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
          background: "#fff",
          color: "#1b1a17",
          fontFamily: fontCss(spec),
          overflow: "hidden",
        }}
      >
        {page.role === "cover" ? (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: "8mm",
              textAlign: "center",
              padding: `${m.topMm}mm ${right}mm ${m.bottomMm}mm ${left}mm`,
              boxSizing: "border-box",
            }}
          >
            {doc.cover.image ? (
              <img
                src={doc.cover.image}
                alt=""
                style={{ maxWidth: "70%", maxHeight: "44%", objectFit: "contain" }}
              />
            ) : null}
            <div style={{ fontSize: bodyPx * 2.4, letterSpacing: "0.1em", lineHeight: 1.3 }}>
              {doc.cover.title}
            </div>
            {doc.cover.subtitle ? (
              <div style={{ fontSize: bodyPx, color: "#777", letterSpacing: "0.18em" }}>
                {doc.cover.subtitle}
              </div>
            ) : null}
            <div style={{ fontSize: bodyPx * 1.1, color: "#666", letterSpacing: "0.2em" }}>
              {doc.cover.author}
            </div>
          </div>
        ) : page.role === "blank" ? null : page.role === "plate" ? (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {page.fragments[0]?.image?.src ? (
              <img
                src={page.fragments[0].image.src}
                alt=""
                style={{ maxWidth: "86%", maxHeight: "80%", objectFit: "contain" }}
              />
            ) : null}
          </div>
        ) : (
          <>
            {doc.headerFooter.enabled && !page.front && page.role !== "volume" ? (
              <div
                style={{
                  position: "absolute",
                  top: `${m.headerMm ?? 6}mm`,
                  left: `${left}mm`,
                  width: `${w - left - right}mm`,
                  fontSize: `${Math.max(8, spec.sizePt - 2)}pt`,
                  color: "#666",
                  textAlign: doc.headerFooter.oddEven ? (odd ? "right" : "left") : "left",
                  borderBottom: doc.headerFooter.showRule ? "0.2mm solid #ddd" : undefined,
                  paddingBottom: doc.headerFooter.showRule ? "0.8mm" : undefined,
                }}
              >
                {doc.headerFooter.chapterOnHeader
                  ? (chapterTitle || doc.cover.title)
                  : doc.cover.title}
              </div>
            ) : null}
            <div
              style={{
                position: "absolute",
                top: `${
                  page.role === "volume" ? m.topMm + (h - m.topMm - m.bottomMm) * 0.3 : m.topMm
                }mm`,
                left: `${left}mm`,
                width: `${w - left - right}mm`,
                height: `${h - m.topMm - m.bottomMm}mm`,
                overflow: "hidden",
                writingMode: spec.flow === "vertical-mn" ? "vertical-lr" : undefined,
              }}
            >
              {page.fragments.map((f, fi) =>
                f.kind === "image" && f.image ? (
                  <div key={`${f.blockId}_${fi}`} style={{ textAlign: "center", margin: "2mm 0 3mm", marginBottom: f.gapPx ? `${f.gapPx}px` : undefined }}>
                    <img src={f.image.src} alt="" style={{ maxWidth: "100%", maxHeight: "70vh" }} />
                  </div>
                ) : f.kind === "toc" && f.lines.length === 1 ? (
                  <div
                    key={`${f.blockId}_${fi}`}
                    style={{
                      display: "flex",
                      alignItems: "baseline",
                      gap: "0.15em",
                      fontSize: `${f.lines[0].sizePt}pt`,
                      lineHeight: `${(f.lines[0].sizePt * 1.95 * 96) / 72}px`,
                    }}
                  >
                    <span style={{ flex: "0 1 auto" }}>{f.lines[0].text.split("\u0000")[0]}</span>
                    <span
                      style={{
                        flex: "1 1 auto",
                        borderBottom: "0.3mm dotted #ccc",
                        transform: "translateY(-0.5mm)",
                      }}
                    />
                    <span style={{ fontVariantNumeric: "tabular-nums" }}>
                      {f.lines[0].text.split("\u0000")[1] ?? ""}
                    </span>
                  </div>
                ) : (
                  f.lines.map((ln, li) => (                    <div
                      key={`${f.blockId}_${li}`}
                      onMouseDown={(e) => {
                        if (!editable || !onPickLine) return;
                        e.preventDefault();
                        onPickLine({ blockId: f.blockId, paraIndex: ln.paraIndex }, ln.start);
                      }}
                      onDoubleClick={() => {
                        if (!editable || !onDblLine) return;
                        onDblLine(f.blockId, ln.paraIndex);
                      }}
                      style={{
                        fontSize: `${ln.sizePt}pt`,
                        lineHeight: `${(ln.sizePt * ln.leading * 96) / 72}px`,
                        textIndent: ln.indentEm ? `${(ln.indentEm * bodyPx)}px` : undefined,
                        textAlign:
                          ln.align === "center" ? "center" : ln.align === "right" ? "right" : "left",
                        /* 分页已经按字距算过行宽，这里只按同一数值渲染，不再额外加两端对齐字距 */
                        letterSpacing: spec.trackingEm ? `${spec.trackingEm}em` : undefined,
                        whiteSpace: "pre",
                        cursor: editable ? "text" : "default",
                        userSelect: editable ? "none" : "text",
                        marginBottom:
                          li === f.lines.length - 1 && f.gapPx ? `${f.gapPx}px` : undefined,
                      }}
                    >
                      {ln.text}
                    </div>
                  ))
                ),
              )}
            </div>
            {page.role !== "volume" && folioLabel(page, doc) ? (
              <div
                style={{
                  position: "absolute",
                  top: `${h - (m.footerMm ?? 6)}mm`,
                  left: `${left}mm`,
                  width: `${w - left - right}mm`,
                  fontSize: `${Math.max(8, spec.sizePt - 2)}pt`,
                  color: "#666",
                  textAlign:
                    doc.headerFooter.folioAlign === "left"
                      ? "left"
                      : doc.headerFooter.folioAlign === "center"
                        ? "center"
                        : doc.headerFooter.folioAlign === "right"
                          ? "right"
                          : odd
                            ? "right"
                            : "left",
                }}
              >
                {folioLabel(page, doc)}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

/* ───────── 纸面即编辑器 ───────── */

function caretFromPoint(el: HTMLElement, x: number, y: number) {
  const d = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  let range = d.caretRangeFromPoint?.(x, y) ?? null;
  if (!range && d.caretPositionFromPoint) {
    const pos = d.caretPositionFromPoint(x, y);
    if (pos) {
      range = document.createRange();
      range.setStart(pos.offsetNode, pos.offset);
      range.collapse(true);
    }
  }
  if (!range || !el.contains(range.startContainer)) return false;
  const sel = window.getSelection();
  if (!sel) return false;
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

function caretOffsetIn(el: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return 0;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer)) return 0;
  const pre = range.cloneRange();
  pre.selectNodeContents(el);
  pre.setEnd(range.startContainer, range.startOffset);
  return pre.toString().length;
}

function PageThumb({ doc, page, width = 96 }: { doc: LayoutDoc; page: LaidPage; width?: number }) {
  const paper = doc.paper === "custom" ? doc.paperCustom : PAPERS[doc.paper];
  const m = doc.margin;
  const odd = (page.folio ?? 1) % 2 === 1;
  const left = page.front || odd ? m.innerMm + m.bindingMm : m.outerMm;
  const right = page.front || odd ? m.outerMm : m.innerMm + m.bindingMm;
  const x = (left / paper.widthMm) * 100;
  const r = (right / paper.widthMm) * 100;
  const y = (m.topMm / paper.heightMm) * 100;
  const b = (m.bottomMm / paper.heightMm) * 100;
  return (
    <div
      className="ts-doc-thumb"
      style={{ width, aspectRatio: `${paper.widthMm} / ${paper.heightMm}` }}
    >
      {page.role === "cover" ? (
        <div className="ts-doc-thumb-cover">
          <i />
          <b>{doc.cover.title.slice(0, 6)}</b>
          <em>{doc.cover.author.slice(0, 8)}</em>
        </div>
      ) : page.role === "blank" ? (
        <div className="ts-doc-thumb-blank">空白</div>
      ) : page.role === "plate" ? (
        <div className="ts-doc-thumb-plate">
          {page.fragments[0]?.image?.src ? <img src={page.fragments[0].image.src} alt="" /> : null}
        </div>
      ) : (
        <div className="ts-doc-thumb-body" style={{ left: `${x}%`, right: `${r}%`, top: `${y}%`, bottom: `${b}%` }}>
          {page.fragments.slice(0, 15).map((f, fi) => {
            if (f.kind === "image") return <span key={`${f.blockId}-${fi}`} className="bar image" />;
            const text = f.lines.map((l) => l.text).join("");
            return (
              <span
                key={`${f.blockId}-${fi}`}
                className={`bar${f.kind === "title" ? " title" : ""}`}
                style={{ width: `${Math.max(22, Math.min(100, 28 + text.length * 1.35))}%` }}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function EditableFragment({
  doc,
  chapter,
  chapterId,
  fragment,
  activeKey,
  onActive,
  onCommitBlock,
  onCommitTitle,
  onSplitParagraph,
}: {
  doc: LayoutDoc;
  chapter: LayoutDoc["chapters"][number] | undefined;
  chapterId: string;
  fragment: LaidPage["fragments"][number];
  activeKey: string | null;
  onActive: (key: string | null) => void;
  onCommitBlock: (chapterId: string, blockId: string, paraIndex: number, text: string) => void;
  onCommitTitle: (chapterId: string, title: string) => void;
  onSplitParagraph?: (chapterId: string, blockId: string, paraIndex: number, before: string, after: string) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const tapRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const block = chapter?.blocks.find((b) => b.id === fragment.blockId);
  const lines = fragment.lines;
  const first = lines[0];
  const last = lines[lines.length - 1];
  const key = `${fragment.blockId}:${first?.start ?? 0}`;
  const active = activeKey === key;
  const from = first?.start ?? 0;
  const to = last?.end ?? 0;
  const text = (block?.text ?? "").slice(from, to);
  const lineHeight = first ? (first.sizePt * first.leading * 96) / 72 : 16;
  const editable = !!block && (block.kind === "title" || !!block.source);

  useEffect(() => {
    if (!ref.current) return;
    if (ref.current.contains(document.activeElement)) return;
    if (ref.current.textContent !== text) ref.current.textContent = text;
  }, [text, key]);

  if (!first || !last) return null;

  const commit = () => {
    const el = ref.current;
    if (!el || !block || !editable) return;
    const raw = (el.innerText || el.textContent || "").replace(/\u00a0/g, " ").replace(/\r/g, "");
    const clean = raw.replace(/\n+/g, " ");
    if (block.kind === "title") {
      if (clean.trim() && clean.trim() !== block.text) onCommitTitle(chapterId, clean.trim());
      return;
    }
    if (!block.source) return;
    const full = `${block.text.slice(0, from)}${clean}${block.text.slice(to)}`;
    if (full !== block.text) onCommitBlock(chapterId, block.id, block.source.paraIndex, full);
  };

  return (
    <div
      ref={ref}
      className={`ts-doc-frag-text${active ? " active" : ""}${block?.kind === "title" ? " title" : ""}`}
      contentEditable={editable}
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="false"
      tabIndex={editable ? 0 : -1}
      spellCheck={false}
      style={{
        fontSize: `${first.sizePt}pt`,
        lineHeight: `${lineHeight}px`,
        minHeight: `${lineHeight * lines.length}px`,
        textIndent: first.indentEm ? `${first.indentEm * ((first.sizePt * 96) / 72)}px` : undefined,
        textAlign: first.align === "center" ? "center" : first.align === "right" ? "right" : "left",
        letterSpacing: doc.typography.trackingEm ? `${doc.typography.trackingEm}em` : undefined,
        marginBottom: fragment.gapPx ? `${fragment.gapPx}px` : undefined,
      }}
      onFocus={() => onActive(key)}
      onBlur={commit}
      onPointerDown={(e) => {
        if (e.pointerType === "mouse") return;
        tapRef.current = { x: e.clientX, y: e.clientY, t: Date.now() };
      }}
      onPointerCancel={() => {
        tapRef.current = null;
      }}
      onPointerUp={(e) => {
        if (e.pointerType === "mouse" || !editable) return;
        const start = tapRef.current;
        tapRef.current = null;
        if (!start) return;
        const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y);
        const held = Date.now() - start.t;
        if (moved > 9 || held > 420) return;
        const el = e.currentTarget as HTMLDivElement;
        const x = e.clientX;
        const y = e.clientY;
        window.setTimeout(() => {
          const sel = window.getSelection();
          if (sel && sel.rangeCount && !sel.isCollapsed) return;
          el.focus({ preventScroll: true });
          caretFromPoint(el, x, y);
        }, 0);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.shiftKey) return;
        e.preventDefault();
        if (!editable || !onSplitParagraph || !block?.source) return;
        if (!fragment.startsHere || from !== 0 || to < block.text.length) return;
        const offset = caretOffsetIn(e.currentTarget as HTMLDivElement);
        const before = block.text.slice(0, offset);
        const after = block.text.slice(offset);
        onSplitParagraph(chapterId, block.id, block.source.paraIndex, before, after);
      }}
      onPaste={(e) => {
        e.preventDefault();
        const plain = e.clipboardData.getData("text/plain").replace(/\r?\n/g, " ");
        document.execCommand("insertText", false, plain);
      }}
    >
      {text}
    </div>
  );
}

function EditablePaper({
  doc,
  page,
  scale,
  chapterTitle,
  activeKey,
  onActive,
  onCommitBlock,
  onCommitTitle,
  onSplitParagraph,
}: {
  doc: LayoutDoc;
  page: LaidPage;
  scale: number;
  chapterTitle?: string;
  activeKey: string | null;
  onActive: (key: string | null) => void;
  onCommitBlock: (chapterId: string, blockId: string, paraIndex: number, text: string) => void;
  onCommitTitle: (chapterId: string, title: string) => void;
  onSplitParagraph?: (chapterId: string, blockId: string, paraIndex: number, before: string, after: string) => void;
}) {
  const paper = doc.paper === "custom" ? doc.paperCustom : PAPERS[doc.paper];
  const m = doc.margin;
  const spec = doc.typography;
  const odd = (page.folio ?? 1) % 2 === 1;
  const left = page.front || odd ? m.innerMm + m.bindingMm : m.outerMm;
  const right = page.front || odd ? m.outerMm : m.innerMm + m.bindingMm;
  const w = paper.widthMm;
  const h = paper.heightMm;
  const chapter = doc.chapters.find((c) => c.chapterId === page.chapterId);

  return (
    <div
      className="ts-doc-paper"
      style={{
        width: `${w * (96 / 25.4) * scale}px`,
        height: `${h * (96 / 25.4) * scale}px`,
      }}
    >
      <div
        className="ts-doc-paper-inner"
        style={{
          width: `${w * (96 / 25.4)}px`,
          height: `${h * (96 / 25.4)}px`,
          transform: `scale(${scale})`,
          fontFamily: fontCss(spec),
        }}
      >
        {page.role === "cover" ? (
          <div
            className="ts-doc-cover"
            style={{ padding: `${m.topMm}mm ${right}mm ${m.bottomMm}mm ${left}mm` }}
          >
            {doc.cover.image ? <img src={doc.cover.image} alt="" /> : null}
            <div className="title">{doc.cover.title}</div>
            {doc.cover.subtitle ? <div className="sub">{doc.cover.subtitle}</div> : null}
            <div className="author">{doc.cover.author}</div>
          </div>
        ) : page.role === "blank" ? (
          <div className="ts-doc-blank-page">
            <span>空白页</span>
          </div>
        ) : page.role === "plate" ? (
          <div className="ts-doc-plate-page">
            {page.fragments[0]?.image?.src ? <img src={page.fragments[0].image.src} alt="" /> : null}
          </div>
        ) : (
          <>
            {doc.headerFooter.enabled && !page.front && page.role !== "volume" ? (
              <div
                className="ts-doc-hf"
                style={{
                  top: `${m.headerMm ?? 6}mm`,
                  left: `${left}mm`,
                  width: `${w - left - right}mm`,
                  fontSize: `${Math.max(8, spec.sizePt - 2)}pt`,
                  textAlign: doc.headerFooter.oddEven ? (odd ? "right" : "left") : "left",
                  borderBottom: doc.headerFooter.showRule ? "0.2mm solid #ddd" : undefined,
                }}
              >
                {doc.headerFooter.chapterOnHeader ? chapterTitle || doc.cover.title : doc.cover.title}
              </div>
            ) : null}
            <div
              className="ts-doc-body"
              style={{
                top: `${page.role === "volume" ? m.topMm + (h - m.topMm - m.bottomMm) * 0.3 : m.topMm}mm`,
                left: `${left}mm`,
                width: `${w - left - right}mm`,
                height: `${h - m.topMm - m.bottomMm}mm`,
                writingMode: spec.flow === "vertical-mn" ? "vertical-lr" : undefined,
              }}
            >
              {page.fragments.map((f, fi) => {
                if (f.kind === "image" && f.image) {
                  return (
                    <div key={`${f.blockId}_${fi}`} className="ts-doc-frag-image">
                      <img src={f.image.src} alt="" />
                    </div>
                  );
                }
                if (f.kind === "toc") {
                  return (
                    <div key={`${f.blockId}_${fi}`} className="ts-doc-toc">
                      {f.lines.map((ln, li) => {
                        const [label, pageNo] = ln.text.split("\u0000");
                        return (
                          <div key={li} className="ts-doc-toc-row">
                            <span>{label}</span>
                            <i />
                            <b>{pageNo ?? ""}</b>
                          </div>
                        );
                      })}
                    </div>
                  );
                }
                return (
                  <EditableFragment
                    key={`${f.blockId}_${fi}`}
                    doc={doc}
                    chapter={chapter}
                    chapterId={page.chapterId ?? ""}
                    fragment={f}
                    activeKey={activeKey}
                    onActive={onActive}
                    onCommitBlock={onCommitBlock}
                    onCommitTitle={onCommitTitle}
                    onSplitParagraph={onSplitParagraph}
                  />
                );
              })}
            </div>
            {page.role !== "volume" && folioLabel(page, doc) ? (
              <div
                className="ts-doc-hf folio"
                style={{
                  top: `${h - (m.footerMm ?? 6)}mm`,
                  left: `${left}mm`,
                  width: `${w - left - right}mm`,
                  fontSize: `${Math.max(8, spec.sizePt - 2)}pt`,
                  textAlign:
                    doc.headerFooter.folioAlign === "left"
                      ? "left"
                      : doc.headerFooter.folioAlign === "center"
                        ? "center"
                        : doc.headerFooter.folioAlign === "right"
                          ? "right"
                          : odd
                            ? "right"
                            : "left",
                }}
              >
                {folioLabel(page, doc)}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

/* ───────── 导出编辑器 ───────── */

function ExportEditor({
  format,
  setFormat,
  doc,
  result,
  pages,
  titles,
  initialChapterId,
  onClose,
  onCommitBlock,
  onCommitTitle,
  onDeleteBlock,
  onAppendParagraph,
  onSplitParagraph,
  onAddBlank,
  onAddPlate,
  onRemoveInsert,
  onPatchTypography,
  onPatchMargin,
  onPatchPaper,
  onExport,
  busy,
  note,
  noteOk,
}: {
  format: ExportFormat;
  setFormat: (f: ExportFormat) => void;
  doc: LayoutDoc;
  result: LayoutResult;
  pages: LaidPage[];
  titles: Record<string, string>;
  initialChapterId?: string;
  onClose: () => void;
  onCommitBlock: (chapterId: string, blockId: string, paraIndex: number, text: string) => void;
  onCommitTitle: (chapterId: string, title: string) => void;
  onDeleteBlock: (chapterId: string, blockId: string, paraIndex: number) => void;
  onAppendParagraph: (chapterId: string) => void;
  onSplitParagraph: (chapterId: string, blockId: string, paraIndex: number, before: string, after: string) => void;
  onAddBlank: (pageIndex: number) => void;
  onAddPlate: (pageIndex: number, src: string) => void;
  onRemoveInsert: (pageId: string) => void;
  onPatchTypography: (patch: Partial<TypeSpec>) => void;
  onPatchMargin: (patch: Partial<MarginSpec>) => void;
  onPatchPaper: (patch: { paper?: PaperKey; paperCustom?: { widthMm: number; heightMm: number } }) => void;
  onExport: (format: ExportFormat, settings: ExportSettings, chapterId: string) => void;
  busy: boolean;
  note: string;
  noteOk: boolean;
}) {
  const firstIndex = Math.max(
    0,
    pages.findIndex((p) => p.chapterId === initialChapterId),
  );
  const [chapterId, setChapterId] = useState(initialChapterId || doc.chapters[0]?.chapterId || "");
  const [pageId, setPageId] = useState(pages[firstIndex]?.id || pages[0]?.id || "");
  const [settings, setSettings] = useState<ExportSettings>(DEFAULT_EXPORT_SETTINGS);
  const [tab, setTab] = useState<"home" | "insert" | "page" | "view" | "export">("home");
  const [railOpen, setRailOpen] = useState(() => typeof window === "undefined" || window.innerWidth > 980);
  const [optsOpen, setOptsOpen] = useState(() => typeof window !== "undefined" && window.innerWidth > 980);
  const [fitMode, setFitMode] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [fitScale, setFitScale] = useState(0.9);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLInputElement | null>(null);

  const currentPage = pages.find((p) => p.id === pageId) ?? pages[0];
  const pageIndex = currentPage ? pages.indexOf(currentPage) : 0;
  const chapter = doc.chapters.find((c) => c.chapterId === (currentPage?.chapterId || chapterId));
  const chapterTitle =
    chapter?.blocks.find((b) => b.kind === "title")?.text ||
    titles[currentPage?.chapterId || chapterId] ||
    chapter?.chapterId ||
    "未命名章节";
  const paper = doc.paper === "custom" ? doc.paperCustom : PAPERS[doc.paper];
  const pageW = paper.widthMm * (96 / 25.4);
  const pageH = paper.heightMm * (96 / 25.4);

  useEffect(() => {
    if (!pages.length) return;
    if (pages.some((p) => p.id === pageId)) return;
    const idx = pages.findIndex((p) => p.chapterId === chapterId);
    const next = pages[idx >= 0 ? idx : 0];
    setPageId(next?.id || "");
  }, [pages, pageId, chapterId]);

  useEffect(() => {
    if (!currentPage) return;
    if (currentPage.chapterId) setChapterId(currentPage.chapterId);
    setActiveKey(null);
  }, [currentPage?.id]);

  useEffect(() => {
    setFitMode(true);
  }, [currentPage?.id, format]);

  useEffect(() => {
    const t = setTimeout(() => window.dispatchEvent(new Event("resize")), 60);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    let narrow = window.innerWidth <= 980;
    const onResize = () => {
      const next = window.innerWidth <= 980;
      if (next !== narrow) {
        setRailOpen(!next);
        setOptsOpen(!next);
        narrow = next;
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => {
      const narrow = window.innerWidth <= 980;
      const w = Math.max(0, el.clientWidth - (narrow ? 44 : 56));
      const h = Math.max(0, el.clientHeight - (narrow ? 24 : 52));
      const next = narrow
        ? Math.min(1.55, w / pageW)
        : Math.max(0.3, Math.min(1.55, Math.min(w / pageW, h / pageH)));
      setFitScale(Number.isFinite(next) ? next : 0.9);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pageW, pageH, railOpen, optsOpen]);

  const scale = fitMode ? fitScale : zoom;
  const zoomPct = Math.round(scale * 100);
  const fitPageWidth = () => {
    const el = canvasRef.current;
    if (!el) return;
    const pad = window.innerWidth <= 980 ? 24 : 56;
    const next = (el.clientWidth - pad) / pageW;
    setFitMode(false);
    setZoom(Math.max(0.3, Math.min(1.6, Number(next.toFixed(2)))));
  };
  const chapterPages = pages.filter((p) => p.chapterId === (currentPage?.chapterId || chapterId));
  const firstChapterPage = pages.findIndex((p) => p.chapterId === (currentPage?.chapterId || chapterId));

  const activeBlockId = activeKey ? activeKey.slice(0, activeKey.lastIndexOf(":")) : "";
  const activeFrag = currentPage?.fragments.find((f) => `${f.blockId}:${f.lines[0]?.start ?? 0}` === activeKey);
  const activeBlock = chapter?.blocks.find((b) => b.id === activeBlockId);
  const activeFull =
    !!activeFrag &&
    activeFrag.startsHere &&
    !!activeBlock?.source &&
    (activeFrag.lines[activeFrag.lines.length - 1]?.end ?? 0) >= activeBlock.text.trimEnd().length;

  const jumpPage = (index: number) => {
    const p = pages[Math.max(0, Math.min(pages.length - 1, index))];
    if (!p) return;
    setPageId(p.id);
    if (p.chapterId) setChapterId(p.chapterId);
    setActiveKey(null);
  };

  const jumpChapter = (id: string) => {
    const idx = pages.findIndex((p) => p.chapterId === id);
    setChapterId(id);
    jumpPage(idx >= 0 ? idx : 0);
  };

  const focusFirstText = () => {
    const el = canvasRef.current?.querySelector<HTMLElement>(".ts-doc-frag-text[contenteditable='true']");
    el?.focus();
  };

  const deleteActive = () => {
    if (!activeFrag || !activeBlock?.source || !activeFull) return;
    onDeleteBlock(activeBlock.source.chapterId, activeBlock.id, activeBlock.source.paraIndex);
    setActiveKey(null);
  };

  const chooseImage = () => imageRef.current?.click();

  const overDoc: LayoutDoc = {
    ...doc,
    includeToc: format === "docx" ? settings.word.toc : doc.includeToc,
    headerFooter: {
      ...doc.headerFooter,
      enabled:
        format === "docx"
          ? settings.word.pageNumbers || settings.word.header
          : format === "pdf"
            ? settings.pdf.header
            : doc.headerFooter.enabled,
      chapterOnHeader: format === "docx" ? settings.word.headerChapter : doc.headerFooter.chapterOnHeader,
    },
    bleedMm: format === "pdf" ? Math.max(0, settings.pdf.bleedMm) : doc.bleedMm,
    cropMarks: format === "pdf" ? settings.pdf.cropMarks : doc.cropMarks,
  };

  const formatSwitch = (
    <div className="ts-doc-format-switch">
      {(Object.keys(FORMAT_TITLE) as ExportFormat[]).map((f) => (
        <button key={f} className={format === f ? "on" : ""} onClick={() => setFormat(f)}>
          {FORMAT_TITLE[f]}
        </button>
      ))}
    </div>
  );

  const ribbon =
    tab === "home" ? (
      <>
        <div className="ts-doc-rgroup">
          <span>编辑</span>
          <div>
            <button className="ribbon-btn wide" onClick={() => chapter && onAppendParagraph(chapter.chapterId)}>
              ＋ 新段
            </button>
            <button className="ribbon-btn" onClick={deleteActive} disabled={!activeFull} title="删除当前这一整段">
              删段
            </button>
            <button className="ribbon-btn ts-edit-locate" onClick={focusFirstText} title="把光标定位到本页第一段">
              定位
            </button>
          </div>
        </div>
        <div className="ts-doc-rgroup">
          <span>正文</span>
          <div className="ts-doc-typebar">
            <div className="ts-doc-mini">
              <div className="ts-doc-fontseg" role="group" aria-label="正文字体">
                {(["sans", "serif", "kai"] as const).map((f) => (
                  <button
                    key={f}
                    className={doc.typography.cjk === f ? "on" : ""}
                    onClick={() => onPatchTypography({ cjk: f })}
                  >
                    {f === "sans" ? "黑体" : f === "serif" ? "宋体" : "楷体"}
                  </button>
                ))}
              </div>
              <i>字体</i>
            </div>
            <div className="ts-doc-mini">
              <div className="ts-doc-stepper" title="正文字号，单位 pt">
                <button onClick={() => onPatchTypography({ sizePt: Math.max(7.5, Number((doc.typography.sizePt - 0.5).toFixed(1))) })}>−</button>
                <b>
                  {doc.typography.sizePt.toFixed(1)}
                  <em>pt</em>
                </b>
                <button onClick={() => onPatchTypography({ sizePt: Math.min(24, Number((doc.typography.sizePt + 0.5).toFixed(1))) })}>＋</button>
              </div>
              <i>字号</i>
            </div>
            <div className="ts-doc-mini ts-doc-leading-cell">
              <div className="ts-doc-stepper ts-doc-leading" title="行距倍数">
                <button onClick={() => onPatchTypography({ leading: Math.max(1.1, Number((doc.typography.leading - 0.05).toFixed(2))) })}>−</button>
                <b>
                  {doc.typography.leading.toFixed(2)}
                  <em>×</em>
                </b>
                <button onClick={() => onPatchTypography({ leading: Math.min(2.4, Number((doc.typography.leading + 0.05).toFixed(2))) })}>＋</button>
              </div>
              <i>行距</i>
            </div>
            <div className="ts-doc-mini ts-doc-aligncell">
              <div className="ts-doc-fontseg ts-doc-alignseg" role="group" aria-label="对齐方式">
                {(["justify", "left", "center"] as const).map((a) => (
                  <button
                    key={a}
                    className={doc.typography.align === a ? "on" : ""}
                    onClick={() => onPatchTypography({ align: a })}
                    title={a === "justify" ? "两端对齐" : a === "left" ? "左对齐" : "居中"}
                  >
                    {a === "justify" ? "两端" : a === "left" ? "左" : "中"}
                  </button>
                ))}
              </div>
              <i>对齐</i>
            </div>
          </div>
        </div>
        <div className="ts-doc-rgroup ts-doc-paragroup">
          <span>段落</span>
          <div className="ts-doc-typebar">
            <div className="ts-doc-mini">
              <div className="ts-doc-stepper" title="每段首行缩进，单位为字">
                <button onClick={() => onPatchTypography({ firstIndentEm: Math.max(0, Number((doc.typography.firstIndentEm - 0.5).toFixed(1))) })}>−</button>
                <b>
                  {doc.typography.firstIndentEm.toFixed(1)}
                  <em>字</em>
                </b>
                <button onClick={() => onPatchTypography({ firstIndentEm: Math.min(4, Number((doc.typography.firstIndentEm + 0.5).toFixed(1))) })}>＋</button>
              </div>
              <i>首行缩进</i>
            </div>
            <div className="ts-doc-mini">
              <div className="ts-doc-stepper" title="段与段之间额外留白，单位为字">
                <button onClick={() => onPatchTypography({ paraGapEm: Math.max(0, Number((doc.typography.paraGapEm - 0.25).toFixed(2))) })}>−</button>
                <b>
                  {doc.typography.paraGapEm.toFixed(2)}
                  <em>字</em>
                </b>
                <button onClick={() => onPatchTypography({ paraGapEm: Math.min(2, Number((doc.typography.paraGapEm + 0.25).toFixed(2))) })}>＋</button>
              </div>
              <i>段距</i>
            </div>
            <div className="ts-doc-mini ts-doc-trackcell">
              <div className="ts-doc-stepper" title="字与字之间的额外间距，单位为 em">
                <button onClick={() => onPatchTypography({ trackingEm: Math.max(-0.04, Number((doc.typography.trackingEm - 0.01).toFixed(2))) })}>−</button>
                <b>
                  {doc.typography.trackingEm.toFixed(2)}
                  <em>em</em>
                </b>
                <button onClick={() => onPatchTypography({ trackingEm: Math.min(0.1, Number((doc.typography.trackingEm + 0.01).toFixed(2))) })}>＋</button>
              </div>
              <i>字距</i>
            </div>
          </div>
        </div>
        <div className="ts-doc-rgroup ts-page-group">
          <span>页面</span>
          <div>
            <button className="ribbon-btn sq" onClick={() => jumpPage(pageIndex - 1)} disabled={pageIndex <= 0} title="上一页">
              ‹
            </button>
            <span className="ribbon-page">
              {pageIndex + 1}/{pages.length}
            </span>
            <button
              className="ribbon-btn sq"
              onClick={() => jumpPage(pageIndex + 1)}
              disabled={pageIndex >= pages.length - 1}
              title="下一页"
            >
              ›
            </button>
            <button className="ribbon-btn" onClick={() => onAddBlank(pageIndex)} title="在当前页后插一页空白页">
              ＋空白页
            </button>
            <button className="ribbon-btn" onClick={() => imageRef.current?.click()} title="在当前页后插一页图片">
              插图
            </button>
          </div>
        </div>
        <div className="ts-doc-rgroup ts-chapter-group">
          <span>章节</span>
          <div>
            <select className="ribbon-select" value={chapterId} onChange={(e) => jumpChapter(e.target.value)}>
              {doc.chapters.map((c) => (
                <option key={c.chapterId} value={c.chapterId}>
                  {c.blocks.find((b) => b.kind === "title")?.text || titles[c.chapterId] || "未命名"}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="ts-doc-ribbon-now" title={chapterTitle}>
          第 <b>{pageIndex + 1}</b> / {pages.length} 页 · 本章 {chapterPages.length} 页
        </div>
      </>
    ) : tab === "insert" ? (
      <>
        <div className="ts-doc-rgroup">
          <span>正文</span>
          <div>
            <button className="ribbon-btn wide" onClick={() => chapter && onAppendParagraph(chapter.chapterId)}>
              ＋ 新段落
            </button>
          </div>
        </div>
        {format !== "txt" ? (
          <>
            <div className="ts-doc-rgroup">
              <span>页面</span>
              <div>
                <button className="ribbon-btn" onClick={() => onAddBlank(pageIndex)}>
                  空白页
                </button>
                <button className="ribbon-btn" onClick={chooseImage}>
                  插图页
                </button>
              </div>
            </div>
            <div className="ts-doc-rgroup grow">
              <span>图片</span>
              <div className="ts-doc-ribbon-info">
                {doc.cover.image ? "插入当前书封作为整页插图；也可以从本地选图。" : "从本地选一张图，按整页插图排版。"}
              </div>
            </div>
          </>
        ) : (
          <div className="ts-doc-rgroup grow">
            <span>纯文本</span>
            <div className="ts-doc-ribbon-info">TXT 不插页、不管纸张，正文和章名照样在纸面上直接改。</div>
          </div>
        )}
      </>
    ) : tab === "page" ? (
      <>
        <div className="ts-doc-rgroup">
          <span>翻页</span>
          <div>
            <button className="ribbon-btn" onClick={() => jumpPage(pageIndex - 1)} disabled={pageIndex <= 0}>
              ‹ 上一页
            </button>
            <button className="ribbon-btn" onClick={() => jumpPage(pageIndex + 1)} disabled={pageIndex >= pages.length - 1}>
              下一页 ›
            </button>
          </div>
        </div>
        <div className="ts-doc-rgroup">
          <span>本章</span>
          <div>
            <button className="ribbon-btn" onClick={() => jumpPage(firstChapterPage)} disabled={firstChapterPage < 0}>
              章首页
            </button>
            <button className="ribbon-btn" onClick={() => jumpPage(firstChapterPage + chapterPages.length - 1)} disabled={!chapterPages.length}>
              章末页
            </button>
          </div>
        </div>
        {format !== "txt" ? (
          <div className="ts-doc-rgroup">
            <span>插页</span>
            <div>
              <button className="ribbon-btn" onClick={() => onAddBlank(pageIndex)}>
                加空白页
              </button>
              <button className="ribbon-btn" onClick={chooseImage}>
                加插图页
              </button>
              <button className="ribbon-btn" onClick={() => currentPage?.inserted && onRemoveInsert(currentPage.id)} disabled={!currentPage?.inserted}>
                删插页
              </button>
            </div>
          </div>
        ) : null}
        <div className="ts-doc-rgroup grow">
          <span>页码</span>
          <div className="ts-doc-ribbon-info">
            第 {pageIndex + 1} / {pages.length} 页 · {chapterPages.length} 页属于本章
          </div>
        </div>
      </>
    ) : tab === "view" ? (
      <>
        <div className="ts-doc-rgroup">
          <span>缩放</span>
          <div>
            <button className="ribbon-btn sq" onClick={() => { setFitMode(false); setZoom(Math.max(0.3, Number((scale - 0.1).toFixed(2)))); }}>
              −
            </button>
            <span className="ribbon-zoom">{zoomPct}%</span>
            <button className="ribbon-btn sq" onClick={() => { setFitMode(false); setZoom(Math.min(1.55, Number((scale + 0.1).toFixed(2)))); }}>
              ＋
            </button>
            <button className="ribbon-btn" onClick={() => setFitMode(true)}>
              适合整页
            </button>
            <button className="ribbon-btn" onClick={fitPageWidth} title="按窗口宽度把纸铺满">
              页宽
            </button>
          </div>
        </div>
        <div className="ts-doc-rgroup">
          <span>比例</span>
          <div>
            {[0.5, 0.75, 1, 1.25, 1.5].map((z) => (
              <button
                key={z}
                className={`ribbon-btn${!fitMode && Math.abs(zoom - z) < 0.01 ? " on" : ""}`}
                onClick={() => {
                  setFitMode(false);
                  setZoom(z);
                }}
              >
                {Math.round(z * 100)}%
              </button>
            ))}
          </div>
        </div>
        <div className="ts-doc-rgroup">
          <span>面板</span>
          <div>
            <button className={`ribbon-btn${railOpen ? " on" : ""}`} onClick={() => setRailOpen((v) => !v)}>
              页面缩略图
            </button>
            <button className={`ribbon-btn${optsOpen ? " on" : ""}`} onClick={() => setOptsOpen((v) => !v)}>
              导出选项
            </button>
          </div>
        </div>
      </>
    ) : (
      <>
        <div className="ts-doc-rgroup">
          <span>范围</span>
          <div>
            <button className={`ribbon-btn${settings.scope === "book" ? " on" : ""}`} onClick={() => setSettings((s) => ({ ...s, scope: "book" }))}>
              全书
            </button>
            <button className={`ribbon-btn${settings.scope === "chapter" ? " on" : ""}`} onClick={() => setSettings((s) => ({ ...s, scope: "chapter" }))}>
              当前章
            </button>
          </div>
        </div>
        <div className="ts-doc-rgroup ts-format-group">
          <span>格式</span>
          <div>{formatSwitch}</div>
        </div>
        <div className="ts-doc-rgroup">
          <span>生成</span>
          <div>
            <button
              className="ribbon-btn accent"
              onClick={() => onExport(format, settings, chapterId)}
              disabled={busy}
            >
              {busy ? "正在写…" : `导出 ${FORMAT_TITLE[format]}`}
            </button>
          </div>
        </div>
        <div className="ts-doc-rgroup grow">
          <span>提示</span>
          <div className="ts-doc-ribbon-info">{FORMAT_HINT[format]}</div>
        </div>
      </>
    );

  return createPortal(
    <div
      className={`ts-docstudio${railOpen ? "" : " rail-closed"}${optsOpen ? "" : " opts-closed"}`}
      data-format={format}
      style={{ position: "fixed", inset: 0, width: "100vw", height: "100vh" }}
    >
      <header className="ts-doc-top">
        <button className="ts-doc-back" onClick={onClose} title="关闭编辑器">
          ‹
        </button>
        <div className="ts-doc-title">
          <b>{doc.cover.title || "未命名书籍"}</b>
          <span>
            {FORMAT_TITLE[format]} 编辑器 · 第 {pageIndex + 1} / {pages.length} 页 · {chapterTitle}
          </span>
        </div>
        {formatSwitch}
        <select
          className="ts-doc-format-mobile"
          value={format}
          onChange={(e) => setFormat(e.target.value as ExportFormat)}
          aria-label="导出格式"
        >
          {(Object.keys(FORMAT_TITLE) as ExportFormat[]).map((f) => (
            <option key={f} value={f}>
              {FORMAT_TITLE[f]}
            </option>
          ))}
        </select>
        <button className="ts-doc-export" onClick={() => onExport(format, settings, chapterId)} disabled={busy}>
          {busy ? "正在写…" : `导出 ${FORMAT_TITLE[format]}`}
        </button>
      </header>

      <nav className="ts-doc-tabs">
        {(
          [
            ["home", "开始"],
            ["insert", "插入"],
            ["page", "页面"],
            ["view", "视图"],
            ["export", "导出"],
          ] as const
        ).map(([key, label]) => (
          <button key={key} className={tab === key ? "on" : ""} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </nav>

      <div className="ts-doc-ribbon">{ribbon}</div>

      <div className="ts-doc-main">
        <aside className="ts-doc-pages">
          <button className="ts-doc-rail-toggle" onClick={() => setRailOpen((v) => !v)} title={railOpen ? "收起页面栏" : "展开页面栏"}>
            {railOpen ? "‹" : "›"}
          </button>
          {railOpen ? (
            <>
              <div className="ts-doc-pages-head">
                <div>
                  <b>页面</b>
                  <span>{pages.length} 页 · {result.signatureSheets} 印张</span>
                </div>
                <button onClick={() => setRailOpen(false)} title="收起">×</button>
              </div>
              <div className="ts-doc-pages-scroll">
                {pages.map((p, i) => {
                  const prev = pages[i - 1];
                  const chapterChange =
                    i === 0 ||
                    (p.chapterId
                      ? prev?.chapterId !== p.chapterId
                      : prev?.front !== p.front || prev?.inserted !== p.inserted);
                  const groupLabel = p.chapterId
                    ? titles[p.chapterId] || "未命名章节"
                    : p.front
                      ? "卷首 · 封面 / 目录"
                      : p.inserted
                        ? "插页"
                        : "";
                  return (
                    <Fragment key={p.id}>
                      {chapterChange && groupLabel ? <div className="ts-doc-pages-sep">{groupLabel}</div> : null}
                      <button
                        className={`ts-doc-pageitem${p.id === currentPage?.id ? " on" : ""}`}
                        onClick={() => jumpPage(i)}
                        title={p.chapterId ? titles[p.chapterId] || "章节页" : p.front ? "卷首页" : "插页"}
                      >
                        <PageThumb doc={doc} page={p} width={92} />
                        <span>{i + 1}</span>
                      </button>
                    </Fragment>
                  );
                })}
              </div>
            </>
          ) : null}
        </aside>

        <main className="ts-doc-canvas" ref={canvasRef}>
          <div className="ts-doc-canvas-inner">
            {currentPage ? (
              <EditablePaper
                doc={overDoc}
                page={currentPage}
                scale={scale}
                chapterTitle={currentPage.chapterId ? titles[currentPage.chapterId] : undefined}
                activeKey={activeKey}
                onActive={setActiveKey}
                onCommitBlock={onCommitBlock}
                onCommitTitle={onCommitTitle}
                onSplitParagraph={onSplitParagraph}
              />
            ) : (
              <div className="ts-doc-empty">这本书还没有可排的页。</div>
            )}
          </div>
        </main>

        <aside className="ts-doc-opts">
          <button className="ts-doc-opt-toggle" onClick={() => setOptsOpen((v) => !v)} title={optsOpen ? "收起选项" : "展开选项"}>
            {optsOpen ? "›" : "‹"}
          </button>
          {optsOpen ? (
            <>
              <div className="ts-doc-opts-head">
                <div>
                  <b>{format === "docx" ? "Word 文档" : format === "pdf" ? "PDF 印刷" : format === "html" ? "HTML 网页" : "TXT 纯文本"}</b>
                  <span>{FORMAT_HINT[format]}</span>
                </div>
                <button onClick={() => setOptsOpen(false)} title="收起">×</button>
              </div>

              <div className="ts-doc-opts-scroll">
                {format !== "txt" ? (
                  <>
                <div className="ts-sec">页面设置</div>
                <div className="ts-field">
                  <label>纸张</label>
                  <select
                    value={doc.paper}
                    onChange={(e) => onPatchPaper({ paper: e.target.value as PaperKey })}
                  >
                    {(Object.keys(PAPERS) as PaperKey[]).map((k) => (
                      <option key={k} value={k}>
                        {PAPERS[k].label}
                      </option>
                    ))}
                  </select>
                </div>
                {doc.paper === "custom" ? (
                  <div className="ts-pair">
                    <div className="ts-field">
                      <label>宽 mm</label>
                      <input
                        type="number"
                        value={doc.paperCustom.widthMm}
                        onChange={(e) =>
                          onPatchPaper({ paperCustom: { ...doc.paperCustom, widthMm: Math.max(60, Number(e.target.value) || 148) } })
                        }
                      />
                    </div>
                    <div className="ts-field">
                      <label>高 mm</label>
                      <input
                        type="number"
                        value={doc.paperCustom.heightMm}
                        onChange={(e) =>
                          onPatchPaper({ paperCustom: { ...doc.paperCustom, heightMm: Math.max(60, Number(e.target.value) || 210) } })
                        }
                      />
                    </div>
                  </div>
                ) : null}
                <div className="ts-pair">
                  <div className="ts-field">
                    <label>天头 mm</label>
                    <input
                      type="number"
                      step="1"
                      value={doc.margin.topMm}
                      onChange={(e) => onPatchMargin({ topMm: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </div>
                  <div className="ts-field">
                    <label>地脚 mm</label>
                    <input
                      type="number"
                      step="1"
                      value={doc.margin.bottomMm}
                      onChange={(e) => onPatchMargin({ bottomMm: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </div>
                </div>
                <div className="ts-pair">
                  <div className="ts-field">
                    <label>订口 mm</label>
                    <input
                      type="number"
                      step="1"
                      value={doc.margin.innerMm}
                      onChange={(e) => onPatchMargin({ innerMm: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </div>
                  <div className="ts-field">
                    <label>切口 mm</label>
                    <input
                      type="number"
                      step="1"
                      value={doc.margin.outerMm}
                      onChange={(e) => onPatchMargin({ outerMm: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </div>
                </div>
                <div className="ts-doc-pageinfo">
                  <div>
                    <span>版心</span>
                    <b>
                      {Math.round(pageW * (25.4 / 96) - doc.margin.innerMm - doc.margin.outerMm)} ×{" "}
                      {Math.round(pageH * (25.4 / 96) - doc.margin.topMm - doc.margin.bottomMm)} mm
                    </b>
                  </div>
                  <div>
                    <span>本章</span>
                    <b>{chapterPages.length} 页 · {chapter?.blocks.filter((b) => b.kind === "p" || b.kind === "quote").reduce((n, b) => n + b.text.replace(/\s+/g, "").length, 0)} 字</b>
                  </div>
                </div>
                  </>
                ) : (
                  <div className="ts-doc-pageinfo">
                    <div>
                      <span>本章</span>
                      <b>{chapterPages.length} 页 · {chapter?.blocks.filter((b) => b.kind === "p" || b.kind === "quote").reduce((n, b) => n + b.text.replace(/\s+/g, "").length, 0)} 字</b>
                    </div>
                  </div>
                )}

                <div className="ts-sec">导出范围</div>
                <div className="ts-pair">
                  <button className={`ts-chip${settings.scope === "book" ? " on" : ""}`} onClick={() => setSettings((s) => ({ ...s, scope: "book" }))}>
                    全书
                  </button>
                  <button className={`ts-chip${settings.scope === "chapter" ? " on" : ""}`} onClick={() => setSettings((s) => ({ ...s, scope: "chapter" }))}>
                    当前章
                  </button>
                </div>

                {format === "docx" ? (
                  <>
                    <div className="ts-sec">Word 结构</div>
                    <label className="ts-check"><input type="checkbox" checked={settings.word.cover} onChange={(e) => setSettings((s) => ({ ...s, word: { ...s.word, cover: e.target.checked } }))} />带封面页</label>
                    <label className="ts-check"><input type="checkbox" checked={settings.word.toc} onChange={(e) => setSettings((s) => ({ ...s, word: { ...s.word, toc: e.target.checked } }))} />插入 Word 目录域</label>
                    <label className="ts-check"><input type="checkbox" checked={settings.word.pageNumbers} onChange={(e) => setSettings((s) => ({ ...s, word: { ...s.word, pageNumbers: e.target.checked } }))} />页脚页码</label>
                    <label className="ts-check"><input type="checkbox" checked={settings.word.header} onChange={(e) => setSettings((s) => ({ ...s, word: { ...s.word, header: e.target.checked } }))} />页眉</label>
                    <label className="ts-check"><input type="checkbox" checked={settings.word.headerChapter} onChange={(e) => setSettings((s) => ({ ...s, word: { ...s.word, headerChapter: e.target.checked } }))} />页眉显示章名</label>
                    <div className="ts-hint">这就是 Word 的纸面视图：页边、页眉、页码和分页都按当前版面走；文字直接在纸上改。</div>
                  </>
                ) : null}

                {format === "pdf" ? (
                  <>
                    <div className="ts-sec">印刷参数</div>
                    <label className="ts-check"><input type="checkbox" checked={settings.pdf.cover} onChange={(e) => setSettings((s) => ({ ...s, pdf: { ...s.pdf, cover: e.target.checked } }))} />带封面页</label>
                    <label className="ts-check"><input type="checkbox" checked={settings.pdf.header} onChange={(e) => setSettings((s) => ({ ...s, pdf: { ...s.pdf, header: e.target.checked } }))} />页眉页码</label>
                    <div className="ts-pair">
                      <div className="ts-field"><label>出血 mm</label><input type="number" step="1" value={settings.pdf.bleedMm} onChange={(e) => setSettings((s) => ({ ...s, pdf: { ...s.pdf, bleedMm: Math.max(0, Number(e.target.value) || 0) } }))} /></div>
                      <div className="ts-field"><label>裁切线</label><select value={settings.pdf.cropMarks ? "on" : "off"} onChange={(e) => setSettings((s) => ({ ...s, pdf: { ...s.pdf, cropMarks: e.target.value === "on" } }))}><option value="on">画</option><option value="off">不画</option></select></div>
                    </div>
                    <div className="ts-hint">PDF 编辑器里的页就是最终 PDF 的页；出血与裁切线只影响印刷厂那一份，不改屏幕页。</div>
                  </>
                ) : null}

                {format === "txt" ? (
                  <>
                    <div className="ts-sec">纯文本结构</div>
                    <label className="ts-check"><input type="checkbox" checked={settings.txt.title} onChange={(e) => setSettings((s) => ({ ...s, txt: { ...s.txt, title: e.target.checked } }))} />开头写书名</label>
                    <label className="ts-check"><input type="checkbox" checked={settings.txt.author} onChange={(e) => setSettings((s) => ({ ...s, txt: { ...s.txt, author: e.target.checked } }))} />开头写作者</label>
                    <label className="ts-check"><input type="checkbox" checked={settings.txt.chapterNo} onChange={(e) => setSettings((s) => ({ ...s, txt: { ...s.txt, chapterNo: e.target.checked } }))} />章名带编号</label>
                    <label className="ts-check"><input type="checkbox" checked={settings.txt.blankLine} onChange={(e) => setSettings((s) => ({ ...s, txt: { ...s.txt, blankLine: e.target.checked } }))} />段间空一行</label>
                    <label className="ts-check"><input type="checkbox" checked={settings.txt.indent} onChange={(e) => setSettings((s) => ({ ...s, txt: { ...s.txt, indent: e.target.checked } }))} />每段前缩进两格</label>
                    <div className="ts-field"><label>章间分隔</label><select value={settings.txt.separator} onChange={(e) => setSettings((s) => ({ ...s, txt: { ...s.txt, separator: e.target.value } }))}><option value="">空行</option><option value="---">---</option><option value="***">***</option><option value="line">横线</option></select></div>
                    <div className="ts-pair">
                      <div className="ts-field"><label>每行字数（0 不折）</label><input type="number" value={settings.txt.width} onChange={(e) => setSettings((s) => ({ ...s, txt: { ...s.txt, width: Math.max(0, Number(e.target.value) || 0) } }))} /></div>
                      <div className="ts-field"><label>换行</label><select value={settings.txt.eol} onChange={(e) => setSettings((s) => ({ ...s, txt: { ...s.txt, eol: e.target.value as "lf" | "crlf" } }))}><option value="lf">LF</option><option value="crlf">CRLF</option></select></div>
                    </div>
                    <label className="ts-check"><input type="checkbox" checked={settings.txt.bom} onChange={(e) => setSettings((s) => ({ ...s, txt: { ...s.txt, bom: e.target.checked } }))} />UTF-8 BOM</label>
                  </>
                ) : null}

                {format === "html" ? (
                  <>
                    <div className="ts-sec">网页版式</div>
                    <div className="ts-field"><label>输出方式</label><select value={settings.html.mode} onChange={(e) => setSettings((s) => ({ ...s, html: { ...s.html, mode: e.target.value as "flow" | "paged" } }))}><option value="flow">网页流式</option><option value="paged">分页纸面（和 PDF 同一版）</option></select></div>
                    <div className="ts-field"><label>主题</label><select value={settings.html.theme} onChange={(e) => setSettings((s) => ({ ...s, html: { ...s.html, theme: e.target.value as "paper" | "light" | "dark" } }))}><option value="paper">纸感</option><option value="light">白纸</option><option value="dark">暗色</option></select></div>
                    <div className="ts-pair">
                      <div className="ts-field"><label>正文最大宽度 px</label><input type="number" value={settings.html.maxWidth} onChange={(e) => setSettings((s) => ({ ...s, html: { ...s.html, maxWidth: Math.max(420, Number(e.target.value) || 760) } }))} /></div>
                      <div className="ts-field"><label>强调色</label><input value={settings.html.accent} onChange={(e) => setSettings((s) => ({ ...s, html: { ...s.html, accent: e.target.value } }))} /></div>
                    </div>
                    <label className="ts-check"><input type="checkbox" checked={settings.html.toc} onChange={(e) => setSettings((s) => ({ ...s, html: { ...s.html, toc: e.target.checked } }))} />生成目录</label>
                    <label className="ts-check"><input type="checkbox" checked={settings.html.cover} onChange={(e) => setSettings((s) => ({ ...s, html: { ...s.html, cover: e.target.checked } }))} />带封面头图</label>
                    <div className="ts-hint">HTML 与 PDF 共用同一套纸面编辑器；选「分页纸面」时导出的网页和 PDF 逐页对应。</div>
                  </>
                ) : null}

                <div className="ts-doc-opts-note">
                  改字会先改版面里的块，再写回 <b>chapters/*.md</b>，最后按新正文重新分页。导出的 Word / PDF / HTML 共用同一份 book.layout.json。
                </div>
              </div>
              <div className="ts-doc-opts-foot">
                <div className="ts-doc-foot-row">
                  <span>范围</span>
                  <b>{settings.scope === "book" ? "全书" : "当前章"}</b>
                </div>
                <div className="ts-doc-foot-row">
                  <span>成品</span>
                  <b>
                    {settings.scope === "book" ? pages.length : chapterPages.length} 页 ·{" "}
                    {settings.scope === "book" ? result.signatureSheets : Math.max(1, Math.ceil(chapterPages.length / 16))} 印张
                  </b>
                </div>
              </div>
            </>
          ) : null}
        </aside>
      </div>

      <footer className="ts-doc-status">
        <div className="ts-doc-status-page">
          <button onClick={() => jumpPage(pageIndex - 1)} disabled={pageIndex <= 0} title="上一页">
            ‹
          </button>
          <span>
            第 <b>{currentPage ? pageIndex + 1 : 0}</b> / {pages.length} 页
          </span>
          <button onClick={() => jumpPage(pageIndex + 1)} disabled={pageIndex >= pages.length - 1} title="下一页">
            ›
          </button>
        </div>
        <span className="ts-doc-status-chapter">{chapterTitle}</span>
        <div className="ts-doc-status-zoom">
          <button
            onClick={() => {
              setFitMode(false);
              setZoom(Math.max(0.3, Number((scale - 0.1).toFixed(2))));
            }}
            title="缩小"
          >
            −
          </button>
          <span>{zoomPct}%</span>
          <button
            onClick={() => {
              setFitMode(false);
              setZoom(Math.min(1.55, Number((scale + 0.1).toFixed(2))));
            }}
            title="放大"
          >
            ＋
          </button>
          <button className="fit" onClick={() => setFitMode(true)} title="整页放进画布">
            适合
          </button>
        </div>
        <span className={`ts-doc-note${noteOk ? "" : " bad"}`}>{note}</span>
        <span className="ts-doc-status-meta">
          {PAPERS[doc.paper].label.split(" ")[0]} · {Math.round(pageW * (25.4 / 96))}×{Math.round(pageH * (25.4 / 96))} mm · {pages.length} 页
        </span>
      </footer>

      <input
        ref={imageRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => {
            const src = String(reader.result || "");
            if (src) onAddPlate(pageIndex, src);
          };
          reader.readAsDataURL(file);
        }}
      />
    </div>,
    document.body,
  );
}

export function TypesetStudio({
  project,
  coverSrc,
  onClose,
  onProjectPatch,
}: {
  project: Project;
  coverSrc?: string;
  onClose: () => void;
  onProjectPatch?: (next: Project) => void;
}) {
  const [doc, setDoc] = useState<LayoutDoc>(() => newLayoutDoc(project, coverSrc));
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [sel, setSel] = useState(0);
  const [zoom, setZoom] = useState(() => (typeof window !== "undefined" && window.innerWidth < 900 ? 0.42 : 0.8));
  const [marginUnit, setMarginUnit] = useState<"mm" | "px">("mm");
  const [spread, setSpread] = useState(false);
  const [presets, setPresets] = useState<LayoutPreset[]>(loadPresets);
  const [presetName, setPresetName] = useState("");
  const [presetPick, setPresetPick] = useState("");
  const zoomBy = (delta: number) => setZoom((z) => Math.min(2, Math.max(0.25, Math.round((z + delta) * 100) / 100)));
  const fitStage = (asSpread = spread) => {
    const stage = stageRef.current;
    if (!stage) return;
    const availW = stage.clientWidth - 64;
    const availH = stage.clientHeight - 120;
    const wPx = paperMm.w * (96 / 25.4);
    const hPx = paperMm.h * (96 / 25.4);
    const cols = asSpread ? 2 : 1;
    setZoom(Math.min(2, Math.max(0.18, Math.min(availW / (wPx * cols + (asSpread ? 16 : 0)), availH / hPx))));
  };
  const [tab, setTab] = useState<"page" | "type" | "book">("page");
  const [editing, setEditing] = useState<{ chapterId: string; blockId: string; paraIndex: number } | null>(null);
  const [editText, setEditText] = useState("");
  const [editMode, setEditMode] = useState<"text" | "line">("text");
  const [tocSel, setTocSel] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [noteOk, setNoteOk] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat | null>(null);
  const [plateText, setPlateText] = useState("");
  const [confirmDelBody, setConfirmDelBody] = useState(false);
  const [dragId, setDragId] = useState<string>("");
  const [railOpen, setRailOpen] = useState(true);
  const [railW, setRailW] = useState(212);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const saveTimer = useRef<number | null>(null);
  const railRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const projectRef = useRef(project);
  projectRef.current = project;

  /* 打开时读 book.layout.json；老书没有就现场生成一份（先不落盘） */
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const raw = await api.layoutRead(project.path);
        let next: LayoutDoc;
        if (raw) {
          const parsed = JSON.parse(raw) as LayoutDoc;
          next = parsed.version === 3 ? parsed : newLayoutDoc(project, coverSrc);
          /* 老版面默认宋体 + Times，读起来像报纸/圣经；只迁移一次，之后用户自己选字体不再覆盖 */
          if (next.version === 3 && next.typefaceVersion !== 1 && next.typography.cjk === "serif" && next.typography.latin === "Times New Roman") {
            next.typography = { ...next.typography, cjk: "sans", latin: "Arial" };
            next.typefaceVersion = 1;
            next.revision += 1;
            next.updatedAt = Date.now();
            setDirty(true);
          }
          /* 30px 是上一版的默认值，不是用户自己选的；一次迁到 45px，避免旧书继续贴边 */
          if (
            next.version === 3 &&
            next.marginVersion !== 1 &&
            Math.abs(next.margin.topMm - 7.94) < 0.02 &&
            Math.abs(next.margin.bottomMm - 7.94) < 0.02 &&
            Math.abs(next.margin.innerMm - 7.94) < 0.02 &&
            Math.abs(next.margin.outerMm - 7.94) < 0.02
          ) {
            next.margin = { ...next.margin, topMm: 11.91, bottomMm: 11.91, innerMm: 11.91, outerMm: 11.91, headerMm: 8, footerMm: 8 };
            next.marginVersion = 1;
            next.revision += 1;
            next.updatedAt = Date.now();
            setDirty(true);
          }
        } else {
          next = newLayoutDoc(project, coverSrc);
        }
        next = syncFromProject(next, project, coverSrc);
        if (alive) {
          setDoc(next);
          setLoaded(true);
        }
      } catch {
        if (alive) {
          setDoc(syncFromProject(newLayoutDoc(project, coverSrc), project, coverSrc));
          setLoaded(true);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [project.path, coverSrc]);

  /* 版面自动落盘：动过才写，1.2s 防抖 */
  useEffect(() => {
    if (!loaded || !dirty) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(async () => {
      try {
        await api.layoutSave(project.path, JSON.stringify(doc));
        setDirty(false);
      } catch {
        /* 下次再写 */
      }
    }, 1200);
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
    };
  }, [doc, loaded, dirty, project.path]);

  const chapters = useMemo(() => chaptersAsFlow(doc, project), [doc, project]);
  const result = useMemo<LayoutResult>(
    () =>
      layoutDocument(doc, {
        chapters,
        frontPages: doc.frontPages,
        backPages: doc.backPages,
        inserts: doc.inserts,
        includeToc: doc.includeToc,
      }),
    [doc, chapters],
  );

  const pages = result.pages;
  const page = pages[Math.min(sel, pages.length - 1)];

  useEffect(() => {
    setSel((s) => Math.min(s, Math.max(0, pages.length - 1)));
  }, [pages.length]);

  /* 键盘翻页：↑↓ / PageUp PageDown，编辑弹层打开时不抢键 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing) return;
      const t = e.target as HTMLElement | null;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      const step = e.shiftKey ? 5 : 1;
      if (e.key === "ArrowDown" || e.key === "PageDown" || e.key === "ArrowRight") {
        e.preventDefault();
        setSel((s) => Math.min(pages.length - 1, s + step));
      } else if (e.key === "ArrowUp" || e.key === "PageUp" || e.key === "ArrowLeft") {
        e.preventDefault();
        setSel((s) => Math.max(0, s - step));
      } else if (e.ctrlKey && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        setZoom((z) => Math.min(2, z + 0.1));
      } else if (e.ctrlKey && e.key === "-") {
        e.preventDefault();
        setZoom((z) => Math.max(0.25, z - 0.1));
      } else if (e.ctrlKey && e.key === "0") {
        e.preventDefault();
        setZoom(0.8);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, pages.length]);
  const titles = useMemo(() => {
    const map: Record<string, string> = {};
    for (const v of project.outline.volumes)
      for (const c of v.chapters) map[c.id] = c.title;
    return map;
  }, [project]);

  const mutate = useCallback((fn: (d: LayoutDoc) => LayoutDoc) => {
    setDoc((prev) => fn(prev));
    setDirty(true);
  }, []);

  const groupKeyOf = (p: LaidPage) =>
    p.chapterId ? `ch:${p.chapterId}` : p.front ? "front" : p.inserted ? `ins:${p.id}` : "misc";
  const pageGroups = useMemo(() => {
    const groups: {
      key: string;
      title: string;
      items: { p: LaidPage; idx: number }[];
    }[] = [];
    for (let idx = 0; idx < pages.length; idx += 1) {
      const p = pages[idx];
      const key = groupKeyOf(p);
      let g = groups.find((x) => x.key === key);
      if (!g) {
        g = {
          key,
          title: p.chapterId
            ? titles[p.chapterId] ?? "未命名章节"
            : p.front
              ? "封面 / 目录 / 扉页"
              : p.inserted
                ? "插页"
                : "其他页",
          items: [],
        };
        groups.push(g);
      }
      g.items.push({ p, idx });
    }
    return groups;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, titles]);

  useEffect(() => {
    const p = pages[sel];
    if (!p) return;
    const key = groupKeyOf(p);
    setOpenGroups((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, pages]);

  useEffect(() => {
    if (!railOpen) return;
    const rail = railRef.current;
    const on = rail?.querySelector<HTMLElement>('[data-page-sel="1"]');
    if (!rail || !on) return;
    const top = on.offsetTop;
    const bottom = top + on.offsetHeight;
    if (top < rail.scrollTop + 6) rail.scrollTop = Math.max(0, top - 8);
    else if (bottom > rail.scrollTop + rail.clientHeight - 6)
      rail.scrollTop = bottom - rail.clientHeight + 8;
  }, [sel, railOpen, pageGroups]);

  useEffect(() => {
    if (stageRef.current) stageRef.current.scrollTop = 0;
  }, [sel]);

  const startRailDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const sx = e.clientX;
    const sw = railW;
    const move = (ev: PointerEvent) =>
      setRailW(Math.min(380, Math.max(168, sw + ev.clientX - sx)));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };


  useEffect(() => {
    if (sel >= pages.length) setSel(Math.max(0, pages.length - 1));
  }, [pages.length, sel]);

  useEffect(() => {
    setConfirmDelBody(false);
  }, [sel, page?.id]);

  /* 页内改字 → 回写章节正文 */
  const commitText = async () => {
    if (!editing) return;
    const nextDoc = setBlockText(doc, editing.chapterId, editing.blockId, editText.trim());
    setDoc(nextDoc);
    setDirty(true);
    const body = project.bodies[editing.chapterId] ?? "";
    const nextBody = rebuildBody(body, editing.paraIndex, editText.trim());
    const nextProject: Project = {
      ...project,
      bodies: { ...project.bodies, [editing.chapterId]: nextBody },
      outline: {
        ...project.outline,
        volumes: project.outline.volumes.map((v) => ({
          ...v,
          chapters: v.chapters.map((c) =>
            c.id === editing.chapterId
              ? {
                  ...c,
                  words: nextBody.replace(/\s+/g, "").length,
                  updatedAt: Date.now(),
                }
              : c,
          ),
        })),
      },
    };
    onProjectPatch?.(nextProject);
    try {
      const title =
        project.outline.volumes.flatMap((v) => v.chapters).find((c) => c.id === editing.chapterId)?.title ??
        "";
      await api.saveChapter(project.path, editing.chapterId, title, nextBody);
      setNoteOk(true);
      setNote("已写回《" + (title || "本章") + "》");
    } catch (e) {
      setNoteOk(false);
      setNote(errText(e));
    }
    setEditing(null);
  };

  /* 导出编辑器：改正文段落 → 立刻按新正文重排，并写回章节 */
  const saveExportBlock = async (chapterId: string, blockId: string, paraIndex: number, text: string) => {
    const nextDoc = setBlockText(doc, chapterId, blockId, text);
    setDoc(nextDoc);
    setDirty(true);
    const nextBody = rebuildBody(project.bodies[chapterId] ?? "", paraIndex, text);
    const title = project.outline.volumes.flatMap((v) => v.chapters).find((c) => c.id === chapterId)?.title ?? "";
    const nextProject: Project = {
      ...project,
      bodies: { ...project.bodies, [chapterId]: nextBody },
      outline: {
        ...project.outline,
        volumes: project.outline.volumes.map((v) => ({
          ...v,
          chapters: v.chapters.map((c) =>
            c.id === chapterId ? { ...c, words: nextBody.replace(/\s+/g, "").length, updatedAt: Date.now() } : c,
          ),
        })),
      },
    };
    onProjectPatch?.(nextProject);
    try {
      await api.saveChapter(project.path, chapterId, title, nextBody);
      setNoteOk(true);
      setNote(`已同步到《${title || "本章"}》`);
    } catch (e) {
      setNoteOk(false);
      setNote(errText(e));
    }
  };

  const saveExportTitle = async (chapterId: string, title: string) => {
    const clean = title.trim() || "未命名章节";
    setDoc((d) => ({
      ...d,
      chapters: d.chapters.map((c) => ({
        ...c,
        blocks: c.blocks.map((b) => (b.kind === "title" ? { ...b, text: clean } : b)),
      })),
      revision: d.revision + 1,
      updatedAt: Date.now(),
    }));
    setDirty(true);
    const nextProject: Project = {
      ...project,
      outline: {
        ...project.outline,
        volumes: project.outline.volumes.map((v) => ({
          ...v,
          chapters: v.chapters.map((c) => (c.id === chapterId ? { ...c, title: clean, updatedAt: Date.now() } : c)),
        })),
      },
    };
    onProjectPatch?.(nextProject);
    try {
      await api.saveChapter(project.path, chapterId, clean, project.bodies[chapterId] ?? "");
      setNoteOk(true);
      setNote(`章名已改为《${clean}》`);
    } catch (e) {
      setNoteOk(false);
      setNote(errText(e));
    }
  };

  /* 纸面编辑器里按 Enter：把当前整段拆成两段，正文一起落盘 */
  const splitExportParagraph = async (
    chapterId: string,
    _blockId: string,
    paraIndex: number,
    before: string,
    after: string,
  ) => {
    const body = project.bodies[chapterId] ?? "";
    const lines = body.replace(/\r\n/g, "\n").split("\n");
    let idx = 0;
    let lineNo = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].trim()) continue;
      if (idx === paraIndex) {
        lineNo = i;
        break;
      }
      idx += 1;
    }
    if (lineNo < 0) return;
    const left = before.replace(/\s+$/, "");
    const right = after.replace(/^\s+/, "");
    const replacement = [left, right].filter(Boolean).join("\n\n");
    if (!replacement) return;
    lines[lineNo] = replacement;
    const nextBody = lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
    const title = project.outline.volumes.flatMap((v) => v.chapters).find((c) => c.id === chapterId)?.title ?? "";
    const nextProject: Project = {
      ...project,
      bodies: { ...project.bodies, [chapterId]: nextBody },
      outline: {
        ...project.outline,
        volumes: project.outline.volumes.map((v) => ({
          ...v,
          chapters: v.chapters.map((c) =>
            c.id === chapterId ? { ...c, words: nextBody.replace(/\s+/g, "").length, updatedAt: Date.now() } : c,
          ),
        })),
      },
    };
    setDoc(syncFromProject(doc, nextProject, doc.cover.image));
    setDirty(true);
    onProjectPatch?.(nextProject);
    try {
      await api.saveChapter(project.path, chapterId, title, nextBody);
      setNoteOk(true);
      setNote(`在第 ${paraIndex + 1} 段后分出一段，已写回《${title || "本章"}》`);
    } catch (e) {
      setNoteOk(false);
      setNote(errText(e));
    }
  };

  const deleteExportBlock = async (chapterId: string, blockId: string, paraIndex: number) => {
    const nextBody = removeParagraphs(project.bodies[chapterId] ?? "", [paraIndex]);
    setDoc((d) => {
      const source = d.chapters.find((c) => c.chapterId === chapterId);
      const ch = source
        ? {
            ...source,
            blocks: source.blocks
              .filter((b) => b.id !== blockId)
              .map((b) =>
                b.source && b.source.paraIndex > paraIndex
                  ? { ...b, source: { ...b.source, paraIndex: b.source.paraIndex - 1 } }
                  : b,
              ),
          }
        : null;
      return {
        ...d,
        chapters: ch ? d.chapters.map((c) => (c.chapterId === chapterId ? ch : c)) : d.chapters,
        revision: d.revision + 1,
        updatedAt: Date.now(),
      };
    });
    setDirty(true);
    const title = project.outline.volumes.flatMap((v) => v.chapters).find((c) => c.id === chapterId)?.title ?? "";
    const nextProject: Project = {
      ...project,
      bodies: { ...project.bodies, [chapterId]: nextBody },
      outline: {
        ...project.outline,
        volumes: project.outline.volumes.map((v) => ({
          ...v,
          chapters: v.chapters.map((c) =>
            c.id === chapterId ? { ...c, words: nextBody.replace(/\s+/g, "").length, updatedAt: Date.now() } : c,
          ),
        })),
      },
    };
    onProjectPatch?.(nextProject);
    try {
      await api.saveChapter(project.path, chapterId, title, nextBody);
      setNoteOk(true);
      setNote(`删掉了一段，已写回《${title || "本章"}》`);
    } catch (e) {
      setNoteOk(false);
      setNote(errText(e));
    }
  };

  const appendExportParagraph = async (chapterId: string) => {
    const body = project.bodies[chapterId] ?? "";
    const paraIndex = body.split(/\n+/).filter((x) => x.trim()).length;
    const nextBody = body.trim() ? `${body.replace(/\s+$/, "")}\n\n` : "";
    const nextDoc: LayoutDoc = {
      ...doc,
      chapters: doc.chapters.map((c) =>
        c.chapterId === chapterId
          ? {
              ...c,
              blocks: [
                ...c.blocks,
                { id: `new-${Date.now()}`, kind: "p", text: "", source: { chapterId, paraIndex, offsetStart: 0, offsetEnd: 0 } },
              ],
            }
          : c,
      ),
      revision: doc.revision + 1,
      updatedAt: Date.now(),
    };
    setDoc(nextDoc);
    setDirty(true);
    const title = project.outline.volumes.flatMap((v) => v.chapters).find((c) => c.id === chapterId)?.title ?? "";
    const nextProject: Project = {
      ...project,
      bodies: { ...project.bodies, [chapterId]: nextBody },
      outline: {
        ...project.outline,
        volumes: project.outline.volumes.map((v) => ({
          ...v,
          chapters: v.chapters.map((c) =>
            c.id === chapterId ? { ...c, words: nextBody.replace(/\s+/g, "").length, updatedAt: Date.now() } : c,
          ),
        })),
      },
    };
    onProjectPatch?.(nextProject);
    try {
      await api.saveChapter(project.path, chapterId, title, nextBody);
      setNoteOk(true);
      setNote(`在《${title || "本章"}》末尾加了一段，直接往下写`);
    } catch (e) {
      setNoteOk(false);
      setNote(errText(e));
    }
  };

  const openEditor = (blockId: string, paraIndex: number) => {
    const ch = doc.chapters.find((c) => c.blocks.some((b) => b.id === blockId));
    if (!ch) return;
    const blk = ch.blocks.find((b) => b.id === blockId);
    if (!blk) return;
    setEditing({ chapterId: ch.chapterId, blockId, paraIndex });
    setEditText(blk.text);
    setEditMode("text");
  };

  /** 找到指定页之后第一个「真正另起一块」的位置，插页落在这儿才叫插在后面。 */
  const pageAnchorAt = (startIdx: number) => {
    for (let i = startIdx + 1; i < pages.length; i += 1) {
      const p = pages[i];
      if (p.inserted) continue;
      if (p.chapterStart && p.chapterId) return { id: p.id, chapterId: p.chapterId };
      const f0 = p.fragments[0];
      if (f0?.startsHere && p.firstBlockId) return { id: p.id, firstBlockId: p.firstBlockId };
    }
    return null;
  };
  const pageAnchor = () => pageAnchorAt(sel);

  const addDivider = (text: string) => {
    const t = text.trim();
    if (!t) return;
    const anchor = pageAnchor();
    mutate((d) => (anchor ? insertBeforePage(d, anchor, dividePage(t)) : insertAtEnd(d, dividePage(t))));
    setNoteOk(true);
    setNote(`已加扉页「${t}」`);
  };

  const addBlankAt = (index: number) => {
    const blank = blankPage();
    const anchor = pageAnchorAt(index);
    mutate((d) => (anchor ? insertBeforePage(d, anchor, blank) : insertAtEnd(d, blank)));
    setNoteOk(true);
    setNote("已加一张空白页");
  };

  const addBlankAfter = () => addBlankAt(sel);

  const addPlateAt = (index: number, src?: string) => {
    const image = src || doc.cover.image;
    if (!image) {
      setNoteOk(false);
      setNote("还没有可用的图片，先在书里设一张封面图");
      return;
    }
    const w = doc.paper === "custom" ? doc.paperCustom.widthMm : PAPERS[doc.paper].widthMm;
    const h = doc.paper === "custom" ? doc.paperCustom.heightMm : PAPERS[doc.paper].heightMm;
    const plate = platePage(image, w - doc.margin.innerMm - doc.margin.outerMm, h - doc.margin.topMm - doc.margin.bottomMm);
    const anchor = pageAnchorAt(index);
    mutate((d) => (anchor ? insertBeforePage(d, anchor, plate) : insertAtEnd(d, plate)));
    setNoteOk(true);
    setNote("已插入一张插图页");
  };

  const addPlate = () => addPlateAt(sel);

  const removeInsertAt = (pageId: string) => {
    mutate((d) => removeInsert(d, pageId));
    setNoteOk(true);
    setNote("已删除这张插页");
  };

  /** 这一页里「整段都在本页」的正文段号；跨页段落不算，避免误删下一页的字。 */
  const fullParagraphsOnPage = (): number[] => {
    if (!page?.chapterId || page.chapterStart) return [];
    const ch = doc.chapters.find((c) => c.chapterId === page.chapterId);
    if (!ch) return [];
    const rows: number[] = [];
    for (const f of page.fragments) {
      if (!f.startsHere) continue;
      if (!["p", "quote", "kicker", "caption"].includes(f.kind)) continue;
      const blk = ch.blocks.find((b) => b.id === f.blockId);
      if (!blk?.source) continue;
      const last = f.lines[f.lines.length - 1];
      if (!last) continue;
      if (last.end >= blk.text.trimEnd().length) rows.push(blk.source.paraIndex);
    }
    return Array.from(new Set(rows)).sort((a, b) => a - b);
  };

  const deleteBodyPage = async () => {
    if (!page || !page.chapterId) return;
    const rows = fullParagraphsOnPage();
    if (!rows.length) {
      setNoteOk(false);
      setNote(page.chapterStart ? "章首页不能删，先删本章正文段落" : "本页只有跨页段落，不能整段删除");
      return;
    }
    if (!confirmDelBody) {
      setConfirmDelBody(true);
      setNoteOk(false);
      setNote(`本页有 ${rows.length} 段完整正文，再按一次「删本页正文」才会真删`);
      return;
    }
    const chapterId = page.chapterId;
    const nextBody = removeParagraphs(project.bodies[chapterId] ?? "", rows);
    const nextDoc = {
      ...doc,
      chapters: doc.chapters.map((c) =>
        c.chapterId === chapterId
          ? { ...c, blocks: c.blocks.filter((b) => b.source && !rows.includes(b.source.paraIndex)) }
          : c,
      ),
      revision: doc.revision + 1,
      updatedAt: Date.now(),
    };
    setDoc(nextDoc);
    setDirty(true);
    setConfirmDelBody(false);
    const nextProject: Project = {
      ...project,
      bodies: { ...project.bodies, [chapterId]: nextBody },
      outline: {
        ...project.outline,
        volumes: project.outline.volumes.map((v) => ({
          ...v,
          chapters: v.chapters.map((c) =>
            c.id === chapterId
              ? { ...c, words: nextBody.replace(/\s+/g, "").length, updatedAt: Date.now() }
              : c,
          ),
        })),
      },
    };
    onProjectPatch?.(nextProject);
    try {
      const title = project.outline.volumes.flatMap((v) => v.chapters).find((c) => c.id === chapterId)?.title ?? "";
      await api.saveChapter(project.path, chapterId, title, nextBody);
      setNoteOk(true);
      setNote(`已删本页 ${rows.length} 段，并写回《${title || "本章"}》`);
    } catch (e) {
      setNoteOk(false);
      setNote(errText(e));
    }
  };

  const removePage = () => {
    if (!page) return;
    if (page.inserted) {
      mutate((d) => removeInsert(d, page.id));
      setNoteOk(true);
      setNote("已删除这张插页");
      return;
    }
    setNoteOk(false);
    setNote("正文页不能直接删：请到章节里删段落，或先加插页改动版面");
  };

  /** 导出编辑器：按格式选项生成，正文改动已经先写回章节 */
  const exportFromEditor = async (format: ExportFormat, settings: ExportSettings, chapterId: string) => {
    if (busy) return;
    setBusy(true);
    setNote("");
    try {
      await api.layoutSave(project.path, JSON.stringify(doc));
      setDirty(false);
      let scoped = scopedResult(result, settings.scope, chapterId);
      let targetDoc = doc;
      if (format === "docx") {
        targetDoc = {
          ...doc,
          includeToc: settings.word.toc,
          headerFooter: {
            ...doc.headerFooter,
            enabled: settings.word.pageNumbers || settings.word.header,
            chapterOnHeader: settings.word.headerChapter,
          },
        };
        if (!settings.word.cover) scoped = { ...scoped, pages: scoped.pages.filter((p) => p.role !== "cover") };
      } else if (format === "pdf") {
        targetDoc = {
          ...doc,
          bleedMm: Math.max(0, settings.pdf.bleedMm),
          cropMarks: settings.pdf.cropMarks,
          headerFooter: { ...doc.headerFooter, enabled: settings.pdf.header },
        };
        if (!settings.pdf.cover) scoped = { ...scoped, pages: scoped.pages.filter((p) => p.role !== "cover") };
      }

      const name = `${safeName(doc.cover.title)}_${FORMAT_TITLE[format]}_${pages.length}页`;
      const builtHtml =
        format === "html"
          ? settings.html.mode === "paged"
            ? pagedHtml(targetDoc, scoped, titles)
            : flowHtml(doc, settings, titles, settings.scope === "chapter" ? chapterId : undefined)
          : "";
      const builtTxt = format === "txt" ? txtBody(doc, settings, titles, settings.scope === "chapter" ? chapterId : undefined) : "";
      const printDoc = buildPrintDoc(targetDoc, scoped);
      if (format === "docx") {
        printDoc.pageNumbers = settings.word.pageNumbers;
        printDoc.headerEnabled = settings.word.header;
      }

      if (IS_ANDROID) {
        if (format === "pdf") {
          setNote("正在按页写 PDF…");
          const job = await api.printPlayoutMobile(
            builtHtml,
            `${name}.pdf`,
            doc.paper === "custom" ? doc.paperCustom.widthMm : PAPERS[doc.paper].widthMm,
            doc.paper === "custom" ? doc.paperCustom.heightMm : PAPERS[doc.paper].heightMm,
          );
          await printPdfOnAndroid(job);
          try {
            await shareFile(`file://${job.destPath}`, { mimeType: "application/pdf", title: `${name}.pdf` });
          } catch {
            /* 分享失败也保留文件 */
          }
          setNoteOk(true);
          setNote(job.destPath);
        } else if (format === "html") {
          const path = await api.bookWriteText(project.path, `${name}.html`, builtHtml);
          try {
            await shareFile(`file://${path}`, { mimeType: "text/html", title: `${name}.html` });
          } catch {
            /* 分享失败也保留文件 */
          }
          setNoteOk(true);
          setNote(path);
        } else if (format === "txt") {
          const path = await api.bookWriteText(project.path, `${name}.txt`, builtTxt);
          try {
            await shareFile(`file://${path}`, { mimeType: "text/plain", title: `${name}.txt` });
          } catch {
            /* 分享失败也保留文件 */
          }
          setNoteOk(true);
          setNote(path);
        } else {
          const path = await api.printExportToApp(printDoc, "word", `${name}.docx`);
          try {
            await shareFile(`file://${path}`, {
              mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              title: `${name}.docx`,
            });
          } catch {
            /* 分享失败也保留文件 */
          }
          setNoteOk(true);
          setNote(path);
        }
        return;
      }

      if (format === "txt") {
        const dest = await saveDialog({ defaultPath: `${name}.txt`, filters: [{ name: "纯文本", extensions: ["txt"] }] });
        if (!dest) return;
        await api.writeTextFile(dest, builtTxt);
        setNoteOk(true);
        setNote(dest);
        return;
      }
      if (format === "html") {
        const dest = await saveDialog({ defaultPath: `${name}.html`, filters: [{ name: "HTML", extensions: ["html"] }] });
        if (!dest) return;
        await api.writeTextFile(dest, builtHtml);
        setNoteOk(true);
        setNote(dest);
        return;
      }
      if (format === "docx") {
        const dest = await saveDialog({ defaultPath: `${name}.docx`, filters: [{ name: "Word", extensions: ["docx"] }] });
        if (!dest) return;
        await api.printExport(printDoc, dest, "word");
        setNoteOk(true);
        setNote(dest);
        return;
      }
      const dest = await saveDialog({ defaultPath: `${name}.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }] });
      if (!dest) return;
      await api.printPlayout(builtHtml, dest);
      setNoteOk(true);
      setNote(dest);
    } catch (e) {
      setNoteOk(false);
      setNote(errText(e));
    } finally {
      setBusy(false);
    }
  };


  const dropOnPage = (target: LaidPage) => {
    if (!dragId) return;
    const isInsert = doc.inserts.some((it) => it.page.id === dragId);
    if (isInsert) {
      if (target.inserted && target.id !== dragId) {
        mutate((d) => {
          const from = d.inserts.findIndex((it) => it.page.id === dragId);
          const to = d.inserts.findIndex((it) => it.page.id === target.id);
          if (from < 0 || to < 0) return d;
          const next = [...d.inserts];
          const [row] = next.splice(from, 1);
          next.splice(to, 0, row);
          return { ...d, inserts: next, revision: d.revision + 1, updatedAt: Date.now() };
        });
      } else {
        mutate((d) => {
          const from = d.inserts.find((it) => it.page.id === dragId);
          if (!from) return d;
          const moved: typeof from = { page: from.page };
          if (target.firstBlockId) moved.beforeBlockId = target.firstBlockId;
          else if (target.chapterId) moved.beforeChapterId = target.chapterId;
          else moved.atEnd = true;
          return {
            ...d,
            inserts: d.inserts.map((it) => (it.page.id === dragId ? moved : it)),
            revision: d.revision + 1,
            updatedAt: Date.now(),
          };
        });
      }
      setNoteOk(true);
      setNote("插页已挪到新位置");
      setDragId("");
      return;
    }
    if (!target.chapterId || target.chapterId === dragId) {
      setDragId("");
      return;
    }
    mutate((d) => {
      const from = d.chapters.findIndex((c) => c.chapterId === dragId);
      const to = d.chapters.findIndex((c) => c.chapterId === target.chapterId);
      if (from < 0 || to < 0) return d;
      const next = [...d.chapters];
      const [row] = next.splice(from, 1);
      next.splice(to, 0, row);
      return { ...d, chapters: next, revision: d.revision + 1, updatedAt: Date.now() };
    });
    setNoteOk(true);
    setNote("整章已拖到新位置");
    setDragId("");
  };

  const issues = useMemo(() => inspect(doc, project), [doc, project]);
  const spec = doc.typography;

  const setSpec = (patch: Partial<TypeSpec>) =>
    mutate((d) => ({ ...d, typography: { ...d.typography, ...patch }, revision: d.revision + 1, updatedAt: Date.now() }));
  const setMargin = (patch: Partial<MarginSpec>) =>
    mutate((d) => ({ ...d, margin: { ...d.margin, ...patch }, revision: d.revision + 1, updatedAt: Date.now() }));
  const setHf = (patch: Partial<HeaderFooterSpec>) =>
    mutate((d) => ({ ...d, headerFooter: { ...d.headerFooter, ...patch }, revision: d.revision + 1, updatedAt: Date.now() }));

  const persistPresets = (list: LayoutPreset[]) => {
    setPresets(list);
    try {
      localStorage.setItem(PRESET_KEY, JSON.stringify(list));
    } catch {
      /* 存储满也不阻断套用 */
    }
  };

  const savePreset = () => {
    const name =
      presetName.trim() ||
      `预设 ${presets.length + 1} · ${doc.paper} · ${(doc.margin.topMm * 96 / 25.4).toFixed(0)}px`;
    const item: LayoutPreset = {
      id: `preset_${Date.now().toString(36)}`,
      name,
      paper: doc.paper,
      paperCustom: { ...doc.paperCustom },
      margin: { ...doc.margin },
      typography: { ...doc.typography },
      headerFooter: { ...doc.headerFooter },
      bleedMm: doc.bleedMm ?? 0,
      cropMarks: !!doc.cropMarks,
    };
    persistPresets([item, ...presets.filter((x) => x.name !== name)].slice(0, 30));
    setPresetName("");
    setPresetPick(item.id);
    setNoteOk(true);
    setNote(`已保存预设「${name}」`);
  };

  const applyPreset = (id: string) => {
    const item = presets.find((x) => x.id === id);
    if (!item) return;
    mutate((d) => ({
      ...d,
      paper: item.paper,
      paperCustom: { ...item.paperCustom },
      margin: { ...item.margin },
      typography: { ...item.typography },
      headerFooter: { ...item.headerFooter },
      bleedMm: item.bleedMm,
      cropMarks: item.cropMarks,
      revision: d.revision + 1,
      updatedAt: Date.now(),
    }));
    setNoteOk(true);
    setNote(`已套用预设「${item.name}」`);
  };

  const removePreset = (id: string) => {
    const item = presets.find((x) => x.id === id);
    persistPresets(presets.filter((x) => x.id !== id));
    if (presetPick === id) setPresetPick("");
    if (item) {
      setNoteOk(true);
      setNote(`已删除预设「${item.name}」`);
    }
  };

  const margin45 = () => {
    setMargin({ topMm: 11.91, bottomMm: 11.91, innerMm: 11.91, outerMm: 11.91, headerMm: 8, footerMm: 8 });
    setNoteOk(true);
    setNote("页边距已重置为四边 45 px");
  };

  const marginValue = (mm: number) =>
    marginUnit === "mm" ? Number(mm.toFixed(2)) : Number((mm / MM_PER_PX).toFixed(1));
  const readMargin = (raw: string) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return marginUnit === "mm" ? Math.max(0, n) : Math.max(0, n * MM_PER_PX);
  };

  const paperMm = (() => {
    const p = doc.paper === "custom" ? doc.paperCustom : PAPERS[doc.paper];
    return { w: p.widthMm, h: p.heightMm };
  })();
  const viewScale = zoom;

  return (
    <div className="ts-root">
      <header className="ts-top">
        <button
          className="ts-back"
          onClick={async () => {
            try {
              if (dirty) await api.layoutSave(project.path, JSON.stringify(doc));
            } catch {
              /* 关掉也不拦人 */
            }
            onClose();
          }}
          title="返回"
        >
          ‹
        </button>
        <div className="ts-title">
          <strong>{doc.cover.title || project.meta.title || "未命名"}</strong>
          <span>
            {pages.length} 页 · {result.signatureSheets} 个印张 · {paperMm.w}×{paperMm.h}mm
            {dirty ? " · 未保存" : " · 已保存"}
          </span>
        </div>
        <div className="ts-top-actions">
          <button className="ts-btn" onClick={() => setZoom((z) => Math.max(0.2, z - 0.1))}>
            －
          </button>
          <button className="ts-btn" onClick={() => setZoom((z) => Math.min(1.6, z + 0.1))}>
            ＋
          </button>
          <button className="ts-btn primary" onClick={() => setExportFormat("docx")} disabled={busy}>
            导出编辑器
          </button>
        </div>
      </header>

      <div
        className="ts-main"
        style={{ "--rail-w": `${railOpen ? railW : 36}px` } as CSSProperties}
      >
        {railOpen ? (
          <aside className="ts-pages" ref={railRef}>
            <div className="ts-pages-head">
              <span>页面</span>
              <button className="ts-rail-toggle" onClick={() => setRailOpen(false)} title="收起页面栏">
                ‹
              </button>
            </div>
            {pageGroups.map((g) => {
              const open = !!openGroups[g.key];
              return (
                <section className="ts-group" key={g.key}>
                  <button
                    className={`ts-group-head${open ? " open" : ""}`}
                    onClick={() => {
                      if (open) {
                        setOpenGroups((prev) => ({ ...prev, [g.key]: false }));
                      } else {
                        setOpenGroups((prev) => ({ ...prev, [g.key]: true }));
                        setSel(g.items[0].idx);
                      }
                    }}
                    title={open ? "收起这一组页" : "展开这一组页"}
                  >
                    <b>{open ? "▾" : "▸"}</b>
                    <span className="ts-group-name">{g.title}</span>
                    <em>{g.items.length} 页</em>
                  </button>
                  {open ? (
                    <div className="ts-group-pages">
                      {g.items.map(({ p, idx }) => (
                        <button
                          key={p.id + idx}
                          data-page-sel={idx === sel ? "1" : "0"}
                          className={`ts-page-row${idx === sel ? " on" : ""}${p.front ? " front" : ""}${dragId && (dragId === p.id || dragId === p.chapterId) ? " dragging" : ""}`}
                          onClick={() => setSel(idx)}
                          draggable={!!p.inserted || !!p.chapterStart}
                          onDragStart={(e) => {
                            const id = p.inserted ? p.id : p.chapterId;
                            if (!id) {
                              e.preventDefault();
                              return;
                            }
                            setDragId(id);
                            e.dataTransfer.effectAllowed = "move";
                          }}
                          onDragOver={(e) => {
                            if (dragId) e.preventDefault();
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            dropOnPage(p);
                          }}
                          title={p.inserted ? "可拖动这张插页" : p.chapterStart ? "拖我等于整章调序" : ""}
                        >
                          <span>
                            第 {p.folio ?? p.roman ?? "—"} 页
                            {p.role === "cover" ? <em>封面</em> : null}
                            {p.role === "toc" ? <em>目录</em> : null}
                            {p.role === "volume" ? <em>卷扉页</em> : null}
                            {p.chapterStart ? <em>章首</em> : null}
                            {!p.chapterStart && p.role === "blank" ? <em>空白</em> : null}
                            {!p.chapterStart && p.role === "plate" ? <em>插图</em> : null}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </section>
              );
            })}
            <div className="ts-rail-grip" onPointerDown={startRailDrag} title="拖动调宽" />
          </aside>
        ) : (
          <aside className="ts-rail-collapsed">
            <button onClick={() => setRailOpen(true)} title="展开页面栏">
              <span>页</span>
              <b>›</b>
            </button>
          </aside>
        )}

        <main className="ts-stage" ref={stageRef}>
          <div className="ts-ops">
            <button className="ts-chip" onClick={addBlankAfter}>
              加空白页
            </button>
            <button
              className="ts-chip"
              onClick={() => {
                addDivider(plateText);
                setPlateText("");
              }}
            >
              加扉页
            </button>
            <input
              className="ts-chip-input"
              value={plateText}
              onChange={(e) => setPlateText(e.target.value)}
              placeholder="扉页文字，如：卷一"
            />
            <button className="ts-chip" onClick={addPlate}>
              插插图
            </button>
            <button className="ts-chip" onClick={removePage} disabled={!page?.inserted}>
              删插页
            </button>
            <button
              className={`ts-chip${confirmDelBody ? " danger" : ""}`}
              onClick={() => void deleteBodyPage()}
              disabled={!page || !!page.inserted || !!page.chapterStart}
              title="只删整段都在本页的正文，跨页段落不动"
            >
              {confirmDelBody ? "再按一次真删" : "删本页正文"}
            </button>
            <button
              className="ts-chip"
              onClick={() => {
                if (!page) return;
                mutate((d) => moveInsert(d, page.id, -1));
                setNoteOk(true);
                setNote("插页往前挪了一格");
              }}
              disabled={!page?.inserted}
            >
              插页上移
            </button>
            <button
              className="ts-chip"
              onClick={() => {
                if (!page) return;
                mutate((d) => moveInsert(d, page.id, 1));
                setNoteOk(true);
                setNote("插页往后挪了一格");
              }}
              disabled={!page?.inserted}
            >
              插页下移
            </button>
            <button
              className="ts-chip"
              onClick={() => {
                if (!page?.chapterId) return;
                mutate((d) => ({
                  ...d,
                  chapters: d.chapters.map((c) =>
                    c.chapterId === page.chapterId
                      ? { ...c, blocks: c.blocks.map((b) => (b.brkBefore ? { ...b, brkBefore: undefined } : b)) }
                      : c,
                  ),
                  revision: d.revision + 1,
                  updatedAt: Date.now(),
                }));
              }}
              disabled={!page?.chapterId}
            >
              清本章分页
            </button>
            <button
              className="ts-chip"
              onClick={() => {
                mutate((d) => ({ ...d, chapterRecto: !d.chapterRecto, revision: d.revision + 1, updatedAt: Date.now() }));
              }}
            >
              {doc.chapterRecto ? "章首右页：开" : "章首右页：关"}
            </button>
            <div className="ts-zoom">
              <button className="ts-chip" onClick={() => zoomBy(-0.1)} title="缩小">−</button>
              <button className="ts-chip ts-zoom-val" onClick={() => setZoom(0.8)} title="回到 80%">{Math.round(zoom * 100)}%</button>
              <button className="ts-chip" onClick={() => zoomBy(0.1)} title="放大">＋</button>
              <button className="ts-chip" onClick={() => fitStage()} title="按窗口自动适配">适页</button>
              <button
                className={`ts-chip${spread ? " on" : ""}`}
                onClick={() => { const next = !spread; setSpread(next); setTimeout(() => fitStage(next), 0); }}
                title="左右对开预览"
              >
                对开
              </button>
              <button
                className="ts-chip"
                onClick={() => {
                  savePreset();
                  setTab("type");
                }}
                title="把当前纸张、边距、字体存成预设"
              >
                存为预设
              </button>
            </div>
          </div>

          <div className={`ts-stage-center${spread ? " is-spread" : ""}`}>
            {page ? (
              <div className="ts-paper-wrap" style={{ width: paperMm.w * (96 / 25.4) * zoom * (spread ? 2 : 1) + (spread ? 16 : 0), height: paperMm.h * (96 / 25.4) * zoom }}>
                {(spread ? [page, pages[sel + 1]].filter(Boolean) : [page]).map((p, pi) => (
                  <div
                    key={p.id}
                    className="ts-sheet-slot"
                    style={{
                      width: paperMm.w * (96 / 25.4) * zoom,
                      height: paperMm.h * (96 / 25.4) * zoom,
                      marginLeft: pi === 0 ? 0 : 16,
                      outline: p.id === page.id ? "2px solid var(--accent, #3574f0)" : undefined,
                      outlineOffset: 2,
                      borderRadius: 2,
                    }}
                  >
                    <PageCanvas
                      doc={doc}
                      page={p}
                      scale={viewScale}
                      chapterTitle={p.chapterId ? titles[p.chapterId] : undefined}
                      editable
                      onPickLine={(f, offset) => {
                        void offset;
                        openEditor(f.blockId, f.paraIndex);
                      }}
                      onDblLine={(blockId, paraIndex) => openEditor(blockId, paraIndex)}
                    />
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {note ? <div className={`ts-note${noteOk ? " ok" : ""}`}>{note}</div> : null}
        </main>

        <aside className="ts-side">
          <div className="ts-tabs">
            <button className={tab === "page" ? "on" : ""} onClick={() => setTab("page")}>
              本页
            </button>
            <button className={tab === "type" ? "on" : ""} onClick={() => setTab("type")}>
              排版
            </button>
            <button className={tab === "book" ? "on" : ""} onClick={() => setTab("book")}>
              全书
            </button>
          </div>

          {tab === "page" ? (
            <div className="ts-pane">
              <div className="ts-row">
                <label>页型</label>
                <span>{page?.role ?? "—"}</span>
              </div>
              <div className="ts-row">
                <label>页码</label>
                <span>{page?.folio ?? page?.roman ?? "—"}</span>
              </div>
              <div className="ts-row">
                <label>所属章节</label>
                <span>{page?.chapterId ? titles[page.chapterId] ?? "正文" : "前置/插页"}</span>
              </div>
              <div className="ts-hint">
                点任意一行会打开这一段的编辑器，改完自动写回章节；只改行不改字的部分在「改行」页签里点。
              </div>
              <button className="ts-btn wide" onClick={() => page?.chapterId && setSel(Math.max(0, pages.findIndex((p) => p.chapterStart && p.chapterId === page.chapterId)))}>
                跳到本章第一页
              </button>
              <div className="ts-sec">本章在书里的位置</div>
              <div className="ts-export-grid">
                <button
                  className="ts-btn"
                  disabled={!page?.chapterId}
                  onClick={() => {
                    if (!page?.chapterId) return;
                    mutate((d) => {
                      const i = d.chapters.findIndex((c) => c.chapterId === page.chapterId);
                      if (i <= 0) return d;
                      const next = [...d.chapters];
                      [next[i - 1], next[i]] = [next[i], next[i - 1]];
                      return { ...d, chapters: next, revision: d.revision + 1, updatedAt: Date.now() };
                    });
                  }}
                >
                  本章上移
                </button>
                <button
                  className="ts-btn"
                  disabled={!page?.chapterId}
                  onClick={() => {
                    if (!page?.chapterId) return;
                    mutate((d) => {
                      const i = d.chapters.findIndex((c) => c.chapterId === page.chapterId);
                      if (i < 0 || i >= d.chapters.length - 1) return d;
                      const next = [...d.chapters];
                      [next[i], next[i + 1]] = [next[i + 1], next[i]];
                      return { ...d, chapters: next, revision: d.revision + 1, updatedAt: Date.now() };
                    });
                  }}
                >
                  本章下移
                </button>
              </div>
              <div className="ts-sec">本页起止</div>
              <div className="ts-export-grid">
                <button
                  className="ts-btn"
                  disabled={!page?.chapterId || !page.firstBlockId}
                  onClick={() => {
                    if (!page?.chapterId || !page.firstBlockId) return;
                    const bid = page.firstBlockId;
                    mutate((d) => ({
                      ...d,
                      chapters: d.chapters.map((c) =>
                        c.chapterId === page.chapterId
                          ? { ...c, blocks: c.blocks.map((b) => (b.id === bid ? { ...b, brkBefore: true } : b)) }
                          : c,
                      ),
                      revision: d.revision + 1,
                      updatedAt: Date.now(),
                    }));
                    setNoteOk(true);
                    setNote("已让这一页从头开始");
                  }}
                >
                  从本页分页
                </button>
                <button
                  className="ts-btn"
                  disabled={!page?.chapterId || !page.firstBlockId}
                  onClick={() => {
                    if (!page?.chapterId || !page.firstBlockId) return;
                    const bid = page.firstBlockId;
                    mutate((d) => ({
                      ...d,
                      chapters: d.chapters.map((c) =>
                        c.chapterId === page.chapterId
                          ? { ...c, blocks: c.blocks.map((b) => (b.id === bid ? { ...b, brkBefore: undefined } : b)) }
                          : c,
                      ),
                      revision: d.revision + 1,
                      updatedAt: Date.now(),
                    }));
                  }}
                >
                  取消本页分页
                </button>
              </div>
            </div>
          ) : null}

          {tab === "type" ? (
            <div className="ts-pane">
              <div className="ts-field">
                <label>纸张</label>
                <select
                  value={doc.paper}
                  onChange={(e) =>
                    mutate((d) => ({ ...d, paper: e.target.value as PaperKey, revision: d.revision + 1, updatedAt: Date.now() }))
                  }
                >
                  {(Object.keys(PAPERS) as PaperKey[]).map((k) => (
                    <option key={k} value={k}>
                      {PAPERS[k].label}
                    </option>
                  ))}
                </select>
              </div>
              {doc.paper === "custom" ? (
                <div className="ts-pair">
                  <div className="ts-field">
                    <label>宽 mm</label>
                    <input
                      type="number"
                      value={doc.paperCustom.widthMm}
                      onChange={(e) =>
                        mutate((d) => ({
                          ...d,
                          paperCustom: { ...d.paperCustom, widthMm: Number(e.target.value) || 148 },
                          revision: d.revision + 1,
                          updatedAt: Date.now(),
                        }))
                      }
                    />
                  </div>
                  <div className="ts-field">
                    <label>高 mm</label>
                    <input
                      type="number"
                      value={doc.paperCustom.heightMm}
                      onChange={(e) =>
                        mutate((d) => ({
                          ...d,
                          paperCustom: { ...d.paperCustom, heightMm: Number(e.target.value) || 210 },
                          revision: d.revision + 1,
                          updatedAt: Date.now(),
                        }))
                      }
                    />
                  </div>
                </div>
              ) : null}

              <div className="ts-pair">
                <div className="ts-field">
                  <label>字号 pt</label>
                  <input
                    type="number"
                    step="0.5"
                    value={spec.sizePt}
                    onChange={(e) => setSpec({ sizePt: Number(e.target.value) || 10.5 })}
                  />
                </div>
                <div className="ts-field">
                  <label>行距</label>
                  <input
                    type="number"
                    step="0.05"
                    value={spec.leading}
                    onChange={(e) => setSpec({ leading: Number(e.target.value) || 1.75 })}
                  />
                </div>
              </div>

              <div className="ts-pair">
                <div className="ts-field">
                  <label>首行缩进 em</label>
                  <input
                    type="number"
                    step="0.5"
                    value={spec.firstIndentEm}
                    onChange={(e) => setSpec({ firstIndentEm: Number(e.target.value) })}
                  />
                </div>
                <div className="ts-field">
                  <label>段后 em</label>
                  <input
                    type="number"
                    step="0.1"
                    value={spec.paraGapEm}
                    onChange={(e) => setSpec({ paraGapEm: Number(e.target.value) })}
                  />
                </div>
              </div>

              <div className="ts-pair">
                <div className="ts-field">
                  <label>字距 em</label>
                  <input
                    type="number"
                    step="0.01"
                    value={spec.trackingEm}
                    onChange={(e) => setSpec({ trackingEm: Math.max(-0.05, Number(e.target.value) || 0) })}
                  />
                </div>
                <div className="ts-field">
                  <label>正文对齐</label>
                  <select value={spec.align} onChange={(e) => setSpec({ align: e.target.value as TypeSpec["align"] })}>
                    <option value="justify">两端对齐</option>
                    <option value="left">左对齐</option>
                    <option value="center">居中</option>
                  </select>
                </div>
              </div>

              <div className="ts-sec">标题层级</div>
              <div className="ts-trio">
                <div className="ts-field">
                  <label>书名 / 章名</label>
                  <input
                    type="number"
                    step="0.1"
                    value={spec.titleScale ?? 2.2}
                    onChange={(e) => setSpec({ titleScale: Math.max(1, Number(e.target.value) || 2.2) })}
                  />
                </div>
                <div className="ts-field">
                  <label>小节标题</label>
                  <input
                    type="number"
                    step="0.05"
                    value={spec.headingScale ?? 1.5}
                    onChange={(e) => setSpec({ headingScale: Math.max(0.8, Number(e.target.value) || 1.5) })}
                  />
                </div>
                <div className="ts-field">
                  <label>图注</label>
                  <input
                    type="number"
                    step="0.05"
                    value={spec.captionScale ?? 0.82}
                    onChange={(e) => setSpec({ captionScale: Math.max(0.5, Number(e.target.value) || 0.82) })}
                  />
                </div>
              </div>

              <div className="ts-field">
                <label>字体</label>
                <select value={spec.cjk} onChange={(e) => setSpec({ cjk: e.target.value as TypeSpec["cjk"] })}>
                  <option value="sans">黑体（正文）</option>
                  <option value="serif">宋体</option>
                  <option value="kai">楷体</option>
                </select>
              </div>

              <div className="ts-field">
                <label>版式</label>
                <select value={spec.flow} onChange={(e) => setSpec({ flow: e.target.value as TypeSpec["flow"] })}>
                  <option value="horizontal">横排（中文）</option>
                  <option value="rtl">从右到左（维吾尔文）</option>
                  <option value="vertical-mn">竖排（蒙古文）</option>
                </select>
              </div>

              <div className="ts-sec">页边距</div>
              <div className="ts-unit-row">
                <span>单位</span>
                <button className={`ts-chip${marginUnit === "mm" ? " on" : ""}`} onClick={() => setMarginUnit("mm")}>mm</button>
                <button className={`ts-chip${marginUnit === "px" ? " on" : ""}`} onClick={() => setMarginUnit("px")}>px</button>
                <span className="ts-hint" style={{ margin: 0 }}>96dpi</span>
              </div>
              <div className="ts-pair">
                <div className="ts-field">
                  <label>上</label>
                  <input
                    type="number"
                    step={marginUnit === "mm" ? 0.5 : 1}
                    value={marginValue(doc.margin.topMm)}
                    onChange={(e) => {
                      const v = readMargin(e.target.value);
                      if (v !== null) setMargin({ topMm: v });
                    }}
                  />
                </div>
                <div className="ts-field">
                  <label>下</label>
                  <input
                    type="number"
                    step={marginUnit === "mm" ? 0.5 : 1}
                    value={marginValue(doc.margin.bottomMm)}
                    onChange={(e) => {
                      const v = readMargin(e.target.value);
                      if (v !== null) setMargin({ bottomMm: v });
                    }}
                  />
                </div>
              </div>
              <div className="ts-pair">
                <div className="ts-field">
                  <label>内侧</label>
                  <input
                    type="number"
                    step={marginUnit === "mm" ? 0.5 : 1}
                    value={marginValue(doc.margin.innerMm)}
                    onChange={(e) => {
                      const v = readMargin(e.target.value);
                      if (v !== null) setMargin({ innerMm: v });
                    }}
                  />
                </div>
                <div className="ts-field">
                  <label>外侧</label>
                  <input
                    type="number"
                    step={marginUnit === "mm" ? 0.5 : 1}
                    value={marginValue(doc.margin.outerMm)}
                    onChange={(e) => {
                      const v = readMargin(e.target.value);
                      if (v !== null) setMargin({ outerMm: v });
                    }}
                  />
                </div>
              </div>
              <div className="ts-field">
                <label>装订线</label>
                <input
                  type="number"
                  value={marginValue(doc.margin.bindingMm)}
                  onChange={(e) => {
                    const v = readMargin(e.target.value);
                    if (v !== null) setMargin({ bindingMm: v });
                  }}
                />
              </div>
              <div className="ts-pair">
                <div className="ts-field">
                  <label>页眉距顶</label>
                  <input
                    type="number"
                    value={marginValue(doc.margin.headerMm ?? 8)}
                    onChange={(e) => {
                      const v = readMargin(e.target.value);
                      if (v !== null) setMargin({ headerMm: v });
                    }}
                  />
                </div>
                <div className="ts-field">
                  <label>页脚距底</label>
                  <input
                    type="number"
                    value={marginValue(doc.margin.footerMm ?? 8)}
                    onChange={(e) => {
                      const v = readMargin(e.target.value);
                      if (v !== null) setMargin({ footerMm: v });
                    }}
                  />
                </div>
              </div>
              <div className="ts-preset-row">
                <button className="ts-btn" onClick={margin45} style={{ flex: "0 0 auto" }}>
                  四边 45px
                </button>
                <span className="ts-hint" style={{ margin: 0 }}>默认 11.91mm ≈ 45px，四边一样大</span>
              </div>

              <div className="ts-sec">页眉页脚</div>
              <label className="ts-check">
                <input type="checkbox" checked={doc.headerFooter.enabled} onChange={(e) => setHf({ enabled: e.target.checked })} />
                显示页眉 + 页码
              </label>
              <label className="ts-check">
                <input type="checkbox" checked={doc.headerFooter.chapterOnHeader} onChange={(e) => setHf({ chapterOnHeader: e.target.checked })} />
                页眉显示章名
              </label>
              <label className="ts-check">
                <input type="checkbox" checked={doc.headerFooter.oddEven} onChange={(e) => setHf({ oddEven: e.target.checked })} />
                奇偶页左右交替
              </label>
              <label className="ts-check">
                <input type="checkbox" checked={doc.headerFooter.showRule} onChange={(e) => setHf({ showRule: e.target.checked })} />
                页眉下加分隔线
              </label>
              <div className="ts-pair">
                <div className="ts-field">
                  <label>页码样式</label>
                  <select value={doc.headerFooter.folioStyle} onChange={(e) => setHf({ folioStyle: e.target.value as HeaderFooterSpec["folioStyle"] })}>
                    <option value="arabic">阿拉伯数字</option>
                    <option value="roman">罗马数字</option>
                    <option value="chinese">中文数字</option>
                  </select>
                </div>
                <div className="ts-field">
                  <label>页码位置</label>
                  <select
                    value={doc.headerFooter.folioAlign ?? "auto"}
                    onChange={(e) => setHf({ folioAlign: e.target.value as HeaderFooterSpec["folioAlign"] })}
                  >
                    <option value="auto">自动（奇右偶左）</option>
                    <option value="left">左</option>
                    <option value="center">居中</option>
                    <option value="right">右</option>
                  </select>
                </div>
              </div>
              <div className="ts-pair">
                <div className="ts-field">
                  <label>页码起始</label>
                  <input
                    type="number"
                    value={doc.headerFooter.folioStart}
                    onChange={(e) => setHf({ folioStart: Number(e.target.value) || 1 })}
                  />
                </div>
                <label className="ts-check" style={{ alignSelf: "end", marginBottom: 6 }}>
                  <input
                    type="checkbox"
                    checked={doc.chapterRecto}
                    onChange={(e) =>
                      mutate((d) => ({ ...d, chapterRecto: e.target.checked, revision: d.revision + 1, updatedAt: Date.now() }))
                    }
                  />
                  章首右页
                </label>
              </div>

              <div className="ts-sec">排版预设</div>
              <div className="ts-preset-row">
                <select value={presetPick} onChange={(e) => setPresetPick(e.target.value)}>
                  <option value="">选择预设…</option>
                  {presets.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                <button className="ts-btn" disabled={!presetPick} onClick={() => applyPreset(presetPick)}>套用</button>
                <button className="ts-btn" disabled={!presetPick} onClick={() => removePreset(presetPick)}>删除</button>
              </div>
              <div className="ts-preset-row">
                <input
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  placeholder="预设名，如：Word 窄边距"
                />
                <button className="ts-btn primary" onClick={savePreset}>存为预设</button>
              </div>
              <div className="ts-hint">预设只存纸张、页边距、字体字号行距、页眉页脚和印前设置，不存正文与页码，换书也能直接用。</div>

              <div className="ts-sec">印前</div>
              <div className="ts-pair">
                <div className="ts-field">
                  <label>出血 (mm)</label>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    value={doc.bleedMm ?? 0}
                    onChange={(e) =>
                      mutate((d) => ({ ...d, bleedMm: Math.max(0, Number(e.target.value) || 0), revision: d.revision + 1, updatedAt: Date.now() }))
                    }
                  />
                </div>
                <label className="ts-check" style={{ alignSelf: "end", marginBottom: 6 }}>
                  <input
                    type="checkbox"
                    checked={!!doc.cropMarks}
                    onChange={(e) =>
                      mutate((d) => ({
                        ...d,
                        cropMarks: e.target.checked,
                        bleedMm: e.target.checked && (d.bleedMm ?? 0) < 3 ? 3 : d.bleedMm ?? 0,
                        revision: d.revision + 1,
                        updatedAt: Date.now(),
                      }))
                    }
                  />
                  裁切线
                </label>
              </div>

              <label className="ts-check">
                <input type="checkbox" checked={doc.includeToc} onChange={(e) => mutate((d) => ({ ...d, includeToc: e.target.checked, revision: d.revision + 1, updatedAt: Date.now() }))} />
                生成目录页
              </label>
              <div className="ts-hint">{issues.length ? issues.map((i) => `· ${i.text}`).join("\n") : "体检通过，没有明显排版问题。"}</div>
            </div>
          ) : null}

          {tab === "book" ? (
            <div className="ts-pane">
              <div className="ts-field">
                <label>封面书名</label>
                <input value={doc.cover.title} onChange={(e) => mutate((d) => ({ ...d, cover: { ...d.cover, title: e.target.value }, revision: d.revision + 1, updatedAt: Date.now() }))} />
              </div>
              <div className="ts-field">
                <label>作者</label>
                <input value={doc.cover.author} onChange={(e) => mutate((d) => ({ ...d, cover: { ...d.cover, author: e.target.value }, revision: d.revision + 1, updatedAt: Date.now() }))} />
              </div>
              <div className="ts-field">
                <label>副标题</label>
                <input value={doc.cover.subtitle} onChange={(e) => mutate((d) => ({ ...d, cover: { ...d.cover, subtitle: e.target.value }, revision: d.revision + 1, updatedAt: Date.now() }))} />
              </div>
              <div className="ts-sec">跳转章节</div>
              <select value={tocSel} onChange={(e) => {
                setTocSel(e.target.value);
                const idx = pages.findIndex((p) => p.chapterStart && p.chapterId === e.target.value);
                if (idx >= 0) setSel(idx);
              }}>
                <option value="">选择章节…</option>
                {doc.chapters.map((c) => (
                  <option key={c.chapterId} value={c.chapterId}>
                    {titles[c.chapterId] ?? c.chapterId}
                  </option>
                ))}
              </select>
              <div className="ts-sec">导出</div>
              <div className="ts-export-grid">
                {(Object.keys(FORMAT_TITLE) as ExportFormat[]).map((f) => (
                  <button
                    key={f}
                    className={`ts-btn${f === "docx" ? " primary" : ""}`}
                    onClick={() => setExportFormat(f)}
                    disabled={busy}
                    title={FORMAT_HINT[f]}
                  >
                    {FORMAT_TITLE[f]} 编辑器
                  </button>
                ))}
              </div>
              <div className="ts-hint">
                四种格式都进纸面编辑器：左边翻页、中间是真实纸张、右边是导出选项。点纸上的字直接改，失焦即写回章节并重排。当前 {pages.length} 页、{result.signatureSheets} 个 16 页印张。
              </div>
            </div>
          ) : null}
        </aside>
      </div>

      {exportFormat ? (
        <ExportEditor
          format={exportFormat}
          setFormat={setExportFormat}
          doc={doc}
          result={result}
          pages={pages}
          titles={titles}
          initialChapterId={page?.chapterId || doc.chapters[0]?.chapterId}
          onClose={() => setExportFormat(null)}
          onCommitBlock={saveExportBlock}
          onCommitTitle={saveExportTitle}
          onDeleteBlock={deleteExportBlock}
          onAppendParagraph={appendExportParagraph}
          onSplitParagraph={splitExportParagraph}
          onAddBlank={addBlankAt}
          onAddPlate={addPlateAt}
          onRemoveInsert={removeInsertAt}
          onPatchTypography={setSpec}
          onPatchMargin={setMargin}
          onPatchPaper={(patch) =>
            mutate((d) => ({
              ...d,
              ...(patch.paper ? { paper: patch.paper } : {}),
              ...(patch.paperCustom ? { paperCustom: patch.paperCustom } : {}),
              revision: d.revision + 1,
              updatedAt: Date.now(),
            }))
          }
          onExport={exportFromEditor}
          busy={busy}
          note={note}
          noteOk={noteOk}
        />
      ) : null}

      {editing ? (
        <div className="backdrop" onClick={() => setEditing(null)}>
          <div className="ts-modal edit" onClick={(e) => e.stopPropagation()}>
            <h3>{titles[editing.chapterId] ?? "本章"} · 第 {editing.paraIndex + 1} 段</h3>
            <div className="ts-tabs small">
              <button className={editMode === "text" ? "on" : ""} onClick={() => setEditMode("text")}>
                改字
              </button>
              <button className={editMode === "line" ? "on" : ""} onClick={() => setEditMode("line")}>
                改行
              </button>
            </div>
            {editMode === "text" ? (
              <textarea value={editText} onChange={(e) => setEditText(e.target.value)} rows={8} />
            ) : (
              <div className="ts-lineedit">
                <p>点两行之间的位置插入断行，再点一次取消。断行只进版面，不改正文。</p>
                <div className="ts-chars">
                  {Array.from(editText).map((ch, i) => (
                    <button
                      key={i}
                      onClick={() => {
                        const ch2 = doc.chapters.find((c) => c.chapterId === editing.chapterId);
                        const blk = ch2?.blocks.find((b) => b.id === editing.blockId);
                        const cur = blk?.forcedBreaks ?? [];
                        const next = cur.includes(i + 1) ? cur.filter((x) => x !== i + 1) : [...cur, i + 1].sort((a, b) => a - b);
                        mutate((d) => ({
                          ...d,
                          chapters: d.chapters.map((c) =>
                            c.chapterId === editing.chapterId
                              ? { ...c, blocks: c.blocks.map((b) => (b.id === editing.blockId ? { ...b, forcedBreaks: next } : b)) }
                              : c,
                          ),
                          revision: d.revision + 1,
                          updatedAt: Date.now(),
                        }));
                      }}
                      className={curHas(doc, editing.chapterId, editing.blockId, i + 1) ? "cut" : ""}
                    >
                      {ch}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="ts-modal-actions">
              <button className="ts-btn" onClick={() => setEditing(null)}>
                取消
              </button>
              {editMode === "text" ? (
                <button className="ts-btn primary" onClick={commitText}>
                  保存并回写章节
                </button>
              ) : (
                <button className="ts-btn primary" onClick={() => setEditing(null)}>
                  完成
                </button>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function curHas(doc: LayoutDoc, chapterId: string, blockId: string, at: number): boolean {
  const ch = doc.chapters.find((c) => c.chapterId === chapterId);
  const blk = ch?.blocks.find((b) => b.id === blockId);
  return !!blk?.forcedBreaks?.includes(at);
}



