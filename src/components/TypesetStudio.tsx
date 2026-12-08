/**
 * 排版工作台：真分页预览 + 页级增删调序 + 页内改字改行。
 *
 * 预览里的每一行都是引擎算出来的，导出 PDF 用的是同一份页。
 * 页内改字会写回 chapters/*.md，并同步更新内存里的 project。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { shareFile } from "@choochmeque/tauri-plugin-sharekit-api";
import { api, errText } from "../lib/api";
import type { MobilePdfJob } from "../lib/api";
import type { Project } from "../types";
import {
  PAPERS,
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
          inset: 0,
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
                  top: `${Math.max(1.5, (m.topMm - 3) / 2)}mm`,
                  left: `${left}mm`,
                  width: `${w - left - right}mm`,
                  fontSize: `${Math.max(8, spec.sizePt - 2)}pt`,
                  color: "#666",
                  textAlign: odd ? "right" : "left",
                  borderBottom: "0.2mm solid #ddd",
                  paddingBottom: "0.8mm",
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
                        /* 不要在行内再加字距：分页已按行宽算好，letter-spacing 会把末字推出正文盒，右侧就被裁 */
                        letterSpacing: undefined,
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
                  top: `${h - m.bottomMm + 5}mm`,
                  left: `${left}mm`,
                  width: `${w - left - right}mm`,
                  fontSize: `${Math.max(8, spec.sizePt - 2)}pt`,
                  color: "#666",
                  textAlign: odd ? "right" : "left",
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

/* ───────── 主组件 ───────── */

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
  const [spread, setSpread] = useState(false);
  const [presets, setPresets] = useState<LayoutPreset[]>(loadPresets);
  const [presetName, setPresetName] = useState("");
  const [presetPick, setPresetPick] = useState("");
  const zoomBy = (delta: number) => setZoom((z) => Math.min(2, Math.max(0.25, Math.round((z + delta) * 100) / 100)));
  const fitStage = () => {
    const stage = stageRef.current;
    if (!stage) return;
    const availW = stage.clientWidth - 64;
    const availH = stage.clientHeight - 120;
    const wPx = paperMm.w * (96 / 25.4);
    const hPx = paperMm.h * (96 / 25.4);
    const cols = spread ? 2 : 1;
    setZoom(Math.min(2, Math.max(0.18, Math.min(availW / (wPx * cols + (spread ? 24 : 0)), availH / hPx))));
  };
  const [tab, setTab] = useState<"page" | "type" | "book">("page");
  const [editing, setEditing] = useState<{ chapterId: string; blockId: string; paraIndex: number } | null>(null);
  const [editText, setEditText] = useState("");
  const [editMode, setEditMode] = useState<"text" | "line">("text");
  const [tocSel, setTocSel] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [noteOk, setNoteOk] = useState(false);
  const [exOpen, setExOpen] = useState(false);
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

  const openEditor = (blockId: string, paraIndex: number) => {
    const ch = doc.chapters.find((c) => c.blocks.some((b) => b.id === blockId));
    if (!ch) return;
    const blk = ch.blocks.find((b) => b.id === blockId);
    if (!blk) return;
    setEditing({ chapterId: ch.chapterId, blockId, paraIndex });
    setEditText(blk.text);
    setEditMode("text");
  };

  /** 找到当前页之后第一个「真正另起一块」的位置，插页落在这儿才叫插在后面。 */
  const pageAnchor = () => {
    for (let i = sel + 1; i < pages.length; i += 1) {
      const p = pages[i];
      if (p.inserted) continue;
      if (p.chapterStart && p.chapterId) return { id: p.id, chapterId: p.chapterId };
      const f0 = p.fragments[0];
      if (f0?.startsHere && p.firstBlockId) return { id: p.id, firstBlockId: p.firstBlockId };
    }
    return null;
  };

  const addDivider = (text: string) => {
    const t = text.trim();
    if (!t) return;
    const anchor = pageAnchor();
    mutate((d) => (anchor ? insertBeforePage(d, anchor, dividePage(t)) : insertAtEnd(d, dividePage(t))));
    setNoteOk(true);
    setNote(`已加扉页「${t}」`);
  };

  const addBlankAfter = () => {
    const blank = blankPage();
    const anchor = pageAnchor();
    mutate((d) => (anchor ? insertBeforePage(d, anchor, blank) : insertAtEnd(d, blank)));
    setNoteOk(true);
    setNote("已加一张空白页");
  };

  const addPlate = () => {
    const src = doc.cover.image;
    if (!src) {
      setNoteOk(false);
      setNote("还没有可用的图片，先在书里设一张封面图");
      return;
    }
    const w = doc.paper === "custom" ? doc.paperCustom.widthMm : PAPERS[doc.paper].widthMm;
    const h = doc.paper === "custom" ? doc.paperCustom.heightMm : PAPERS[doc.paper].heightMm;
    const plate = platePage(src, w - doc.margin.innerMm - doc.margin.outerMm, h - doc.margin.topMm - doc.margin.bottomMm);
    const anchor = pageAnchor();
    mutate((d) => (anchor ? insertBeforePage(d, anchor, plate) : insertAtEnd(d, plate)));
    setNoteOk(true);
    setNote("已插入一张插图页");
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

  const exportFile = async (kind: "pdf" | "docx" | "html" | "txt") => {
    if (busy) return;
    setBusy(true);
    setNote("");
    try {
      /* 先落盘版面：另一台设备读到的是这次导出的同一份页 */
      await api.layoutSave(project.path, JSON.stringify(doc));
      setDirty(false);
      const html = pagedHtml(doc, result, titles);
      const name = `${safeName(doc.cover.title)}_${pages.length}页`;
      if (IS_ANDROID) {
        if (kind === "pdf") {
          setNote("正在按页写 PDF…");
          const job = await api.printPlayoutMobile(
            html,
            `${name}.pdf`,
            doc.paper === "custom" ? doc.paperCustom.widthMm : PAPERS[doc.paper].widthMm,
            doc.paper === "custom" ? doc.paperCustom.heightMm : PAPERS[doc.paper].heightMm,
          );
          await printPdfOnAndroid(job);
          try {
            await shareFile(`file://${job.destPath}`, { mimeType: "application/pdf", title: `${name}.pdf` });
          } catch {
            /* 分享打不开也不影响已落盘 */
          }
          setNoteOk(true);
          setNote(job.destPath);
        } else if (kind === "html") {
          const path = await api.bookWriteText(project.path, `${name}.html`, html);
          try {
            await shareFile(`file://${path}`, { mimeType: "text/html", title: `${name}.html` });
          } catch {
            /* 分享失败也保留文件 */
          }
          setNoteOk(true);
          setNote(path);
        } else if (kind === "txt") {
          const path = await api.printExportToApp(buildPrintDoc(doc, result), "txt", `${name}.txt`);
          try {
            await shareFile(`file://${path}`, { mimeType: "text/plain", title: `${name}.txt` });
          } catch {
            /* 分享失败也保留文件 */
          }
          setNoteOk(true);
          setNote(path);
        } else {
          const path = await api.printExportToApp(buildPrintDoc(doc, result), "word", `${name}.docx`);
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
      if (kind === "txt") {
        const dest = await saveDialog({
          defaultPath: `${name}.txt`,
          filters: [{ name: "纯文本", extensions: ["txt"] }],
        });
        if (!dest) return;
        await api.printExport(buildPrintDoc(doc, result), dest, "txt");
        setNoteOk(true);
        setNote(dest);
        return;
      }
      if (kind === "docx") {
        const dest = await saveDialog({
          defaultPath: `${name}.docx`,
          filters: [{ name: "Word", extensions: ["docx"] }],
        });
        if (!dest) return;
        await api.printExport(buildPrintDoc(doc, result), dest, "word");
        setNoteOk(true);
        setNote(dest);
        return;
      }
      const dest = await saveDialog({
        defaultPath: `${name}.${kind}`,
        filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
      });
      if (!dest) return;
      if (kind === "pdf") await api.printPlayout(html, dest);
      else await api.writeTextFile(dest, html);
      setNoteOk(true);
      setNote(dest);
    } catch (e) {
      setNoteOk(false);
      setNote(errText(e));
    } finally {
      setBusy(false);
    }
  };

  /** 拖动页码条：插页可以拖到任意页前；章首页拖着走等于整章调序。 */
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

  const margin30 = () => {
    setMargin({ topMm: 7.94, bottomMm: 7.94, innerMm: 7.94, outerMm: 7.94 });
    setNoteOk(true);
    setNote("页边距已重置为四边 30 px");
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
          <button className="ts-btn primary" onClick={() => setExOpen(true)} disabled={busy}>
            导出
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
              <button className="ts-chip" onClick={fitStage} title="按窗口自动适配">适页</button>
              <button
                className={`ts-chip${spread ? " on" : ""}`}
                onClick={() => { setSpread((s) => !s); setTimeout(fitStage, 0); }}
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
              <div className="ts-paper-wrap" style={{ width: paperMm.w * (96 / 25.4) * zoom * (spread ? 2 : 1), height: paperMm.h * (96 / 25.4) * zoom }}>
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

              <div className="ts-field">
                <label>对齐</label>
                <select value={spec.align} onChange={(e) => setSpec({ align: e.target.value as TypeSpec["align"] })}>
                  <option value="justify">两端对齐</option>
                  <option value="left">左对齐</option>
                  <option value="center">居中</option>
                </select>
              </div>

              <div className="ts-sec">页边距 (mm)</div>
              <div className="ts-pair">
                <div className="ts-field">
                  <label>上</label>
                  <input type="number" value={doc.margin.topMm} onChange={(e) => setMargin({ topMm: Number(e.target.value) })} />
                </div>
                <div className="ts-field">
                  <label>下</label>
                  <input type="number" value={doc.margin.bottomMm} onChange={(e) => setMargin({ bottomMm: Number(e.target.value) })} />
                </div>
              </div>
              <div className="ts-pair">
                <div className="ts-field">
                  <label>内侧</label>
                  <input type="number" value={doc.margin.innerMm} onChange={(e) => setMargin({ innerMm: Number(e.target.value) })} />
                </div>
                <div className="ts-field">
                  <label>外侧</label>
                  <input type="number" value={doc.margin.outerMm} onChange={(e) => setMargin({ outerMm: Number(e.target.value) })} />
                </div>
              </div>
              <div className="ts-pair">
                <div className="ts-field">
                  <label>装订线</label>
                  <input type="number" value={doc.margin.bindingMm} onChange={(e) => setMargin({ bindingMm: Number(e.target.value) })} />
                </div>
                <div className="ts-field">
                  <label>页码起始</label>
                  <input
                    type="number"
                    value={doc.headerFooter.folioStart}
                    onChange={(e) => setHf({ folioStart: Number(e.target.value) || 1 })}
                  />
                </div>
              </div>
              <div className="ts-preset-row">
                <button className="ts-btn" onClick={margin30} style={{ flex: "0 0 auto" }}>
                  四边 30px
                </button>
                <span className="ts-hint" style={{ margin: 0 }}>默认就是 7.94mm ≈ 30px，别再留 22mm</span>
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
                <input type="checkbox" checked={doc.headerFooter.enabled} onChange={(e) => setHf({ enabled: e.target.checked })} />
                页眉 + 页码
              </label>
              <label className="ts-check">
                <input type="checkbox" checked={doc.headerFooter.chapterOnHeader} onChange={(e) => setHf({ chapterOnHeader: e.target.checked })} />
                页眉显示章名
              </label>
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
                <button className="ts-btn primary" onClick={() => exportFile("docx")} disabled={busy}>Word（主交付）</button>
                <button className="ts-btn" onClick={() => exportFile("txt")} disabled={busy}>TXT 纯文本</button>
                <button className="ts-btn" onClick={() => exportFile("pdf")} disabled={busy}>PDF</button>
                <button className="ts-btn" onClick={() => exportFile("html")} disabled={busy}>HTML</button>
              </div>
              <div className="ts-hint">
                导出用的是当前这份分页结果：{pages.length} 页，{result.signatureSheets} 个 16 页印张。电脑和手机读同一份 book.layout.json。Word 是主交付，TXT 兜底；PDF 只给印刷厂。
              </div>
            </div>
          ) : null}
        </aside>
      </div>

      {exOpen ? (
        <div className="backdrop" onClick={() => setExOpen(false)}>
          <div className="ts-modal" onClick={(e) => e.stopPropagation()}>
            <h3>导出《{doc.cover.title}》</h3>
            <p>
              已排好 {pages.length} 页 · {paperMm.w}×{paperMm.h}mm · {result.signatureSheets} 个印张
            </p>
            <div className="ts-export-grid">
              <button className="ts-btn primary" onClick={() => exportFile("docx")} disabled={busy}>
                Word（主交付）
              </button>
              <button className="ts-btn" onClick={() => exportFile("txt")} disabled={busy}>
                TXT（实在不行用这个）
              </button>
              <button className="ts-btn" onClick={() => exportFile("pdf")} disabled={busy}>
                印刷级 PDF
              </button>
              <button className="ts-btn" onClick={() => exportFile("html")} disabled={busy}>
                分页 HTML
              </button>
            </div>
            {note ? <div className={`ts-note${noteOk ? " ok" : ""}`}>{note}</div> : null}
            <button className="ts-btn wide" onClick={() => setExOpen(false)}>
              关闭
            </button>
          </div>
        </div>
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

