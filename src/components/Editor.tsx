import { useEffect, useRef, useState } from "react";
import type { CSSProperties, MutableRefObject } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import {
  checkPermission,
  installModel,
  isAvailable,
  listModels,
  onDownloadProgress,
  onError,
  onResult,
  onStateChange,
  setActiveModel,
  startListening,
  stopListening,
} from "tauri-plugin-stt-api";
import type {
  DownloadProgressEvent,
  RecognitionResult,
  SttError,
  WhisperModelInfo,
} from "tauri-plugin-stt-api";
import type { BookMeta, Chapter, ProofreadConfig, ProofreadIssue, SaveState } from "../types";
import { countWords, countWordsChunked, escapeHtml, fmtNumber, fmtTime, fmtWords, htmlToMd, mdToHtml } from "../lib/text";
import { fmtDateTime, t, tf } from "../lib/i18n";
import { isUntitledChapter, UNTITLED_CHAPTER } from "../lib/numbering";
import { api, errText } from "../lib/api";
import type { AiStatus } from "../lib/api";
import { AI_MODEL, AI_STYLES, AI_EXPANDS, aiTrouble, readExpand, writeExpand, rewriteOpts, useAiEnabled } from "../lib/aiPref";
import { recallScroll, rememberScroll } from "../lib/viewMemory";
import {
  addIgnore,
  buildIssueRanges,
  caretOffset,
  clearHighlights,
  issueAt,
  paintHighlights,
  rangeFromOffsets,
  replaceRange,
  scanProofread,
} from "../lib/proofread";
import { ProofreadDialog, ProofreadPopover } from "./ProofreadDialog";
import { FootnoteDialog } from "./FootnoteDialog";
import { Icon } from "./Icon";

interface Draft {
  id: string;
  title: string;
  text: string;
  at: number;
}

export interface EditorHandle {  flush: () => string;
  wordCount: () => number;
  insertText: (text: string) => void;
  focus: () => void;
}

/**
 * 纯文本落成稿纸段落：段落之间本来就有一个空行/缩进，
 * 所以外部连续多个空行一律只当作一个段落分隔，不再生成空段落。
 */
function paragraphsHtml(text: string): string {
  const blocks = text.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  const parts: string[] = [];
  for (const block of blocks) {
    const body = block.replace(/^\n+|\n+$/g, "");
    if (!body.trim()) continue;
    parts.push(`<p>${escapeHtml(body).replace(/\n/g, "<br>")}</p>`);
  }
  return parts.join("") || "<p><br></p>";
}

type FontChoice = "song" | "hei" | "kai" | "fang" | "custom";

const FONT_OPTIONS: { id: FontChoice; label: string; stack: string; sample: string }[] = [
  { id: "song", label: "宋体", stack: 'var(--font-serif)', sample: "一页纸，一段故事" },
  { id: "hei", label: "黑体", stack: "var(--font-ui)", sample: "一页纸，一段故事" },
  { id: "kai", label: "楷体", stack: '"KaiTi", "STKaiti", "Kaiti SC", serif', sample: "一页纸，一段故事" },
  { id: "fang", label: "仿宋", stack: '"FangSong", "STFangsong", "FangSong_GB2312", serif', sample: "一页纸，一段故事" },
];

const CUSTOM_FONT_FAMILY = "ChapterCustomFont";
const CUSTOM_FONT_STYLE = "chapter-custom-font-face";
const loadedFonts = new Map<string, string>();

function installCustomFont(dataUrl: string) {
  let style = document.getElementById(CUSTOM_FONT_STYLE) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = CUSTOM_FONT_STYLE;
    document.head.appendChild(style);
  }
  style.textContent = `@font-face{font-family:"${CUSTOM_FONT_FAMILY}";src:url("${dataUrl}");font-display:swap;}`;
  void document.fonts?.load(`1em "${CUSTOM_FONT_FAMILY}"`).catch(() => {});
}

function readFontChoice(): FontChoice {
  try {
    const raw = localStorage.getItem("chapter.editorFontFamily");
    // 1.9.6 之前默认是“宋体”，老用户第一进编辑器就会被自动存成 song；
    // 把这种历史默认迁到黑体一次，之后用户自己再选宋体仍会保留。
    const migrated = localStorage.getItem("chapter.editorFontSans") === "1";
    if (!migrated) {
      localStorage.setItem("chapter.editorFontSans", "1");
      if (!raw || raw === "song") {
        localStorage.setItem("chapter.editorFontFamily", "hei");
        return "hei";
      }
    }
    if (raw === "hei" || raw === "song" || raw === "kai" || raw === "fang" || raw === "custom") return raw;
  } catch {
    /* 本机存储不可用 */
  }
  return "hei";
}

function fileStem(path: string) {
  return path.split(/[\\/]/).pop()?.replace(/\.(ttf|otf|woff2?)$/i, "") || "自定义字体";
}

interface Props {
  chapter: Chapter;
  body: string;
  meta: BookMeta;
  bookPath: string;
  index: number;
  total: number;
  volumeTitle?: string;
  volumeId?: string;
  /** 手机上点卷名弹出的选卷列表：本章可以改挂到哪一卷。 */
  volumes?: { id: string; title: string; count: number }[];
  onSwitchVolume?: (volumeId: string) => void;

  saveState?: SaveState;
  bookWords: number;
  todayAdded: number;
  focusMode: boolean;
  proofread: ProofreadConfig;
  onProofread: (config: ProofreadConfig) => void;
  voicePad: boolean;
  voiceMarks: string[];
  onFootnotes: (footnotes: import("../types").Footnote[]) => void;
  onBody: (md: string) => void;
  onTitle: (title: string) => void;
  onSave: () => void;
  onInsertLore: () => void;
  onToggleFocus: () => void;
  apiRef: MutableRefObject<EditorHandle | null>;
  openToolsSignal?: number;
}

export function Editor({
  chapter,
  body,
  meta,
  bookPath,
  index,
  total,
  volumeTitle,
  volumeId,
  volumes = [],
  onSwitchVolume,

  saveState = "saved",
  bookWords,
  todayAdded,
  focusMode,
  proofread,
  onProofread,
  voicePad,
  voiceMarks,
  onFootnotes,
  onBody,
  onTitle,
  onSave,
  onInsertLore,
  onToggleFocus,
  apiRef,
  openToolsSignal,
}: Props) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const tapRef = useRef({ t: 0, x: 0, y: 0 });
  const aiTextRef = useRef("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const syncTimer = useRef<number | undefined>(undefined);
  const autoSaveTimer = useRef<number | undefined>(undefined);
  const titleTimer = useRef<number | undefined>(undefined);
  const recountTimer = useRef<number | undefined>(undefined);
  const recountGeneration = useRef(0);
  const lastMd = useRef(body);
  const sentMd = useRef(body);
  const lastWords = useRef(chapter.words || 0);
  const onBodyRef = useRef(onBody);
  onBodyRef.current = onBody;

  const [title, setTitle] = useState(isUntitledChapter(chapter.title) ? "" : chapter.title);
  const titleRef = useRef<HTMLInputElement>(null);
  const [empty, setEmpty] = useState(!body.trim());
  const [words, setWords] = useState(chapter.words || 0);
  const [fmt, setFmt] = useState({ bold: false, italic: false, quote: false });
  const [fontSize, setFontSize] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("chapter.editorFont"));
      return saved >= 14 && saved <= 24 ? saved : 17;
    } catch {
      return 17;
    }
  });
  const [fontChoice, setFontChoice] = useState<FontChoice>(readFontChoice);
  const [fontOpen, setFontOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  /** 顶栏「工具」按钮每次点一下就把信号 +1，用来从外面把格式坞拉起来。 */
  useEffect(() => {
    if (openToolsSignal && openToolsSignal > 0) setToolsOpen(true);
  }, [openToolsSignal]);
  const [volPick, setVolPick] = useState(false);
  const [fontErr, setFontErr] = useState("");
  const [customName, setCustomName] = useState(() => {
    try {
      return localStorage.getItem("chapter.editorFontName") || "";
    } catch {
      return "";
    }
  });
  const fontPickRef = useRef<HTMLDivElement>(null);

  const [issues, setIssues] = useState<ProofreadIssue[]>([]);
  const [proofOpen, setProofOpen] = useState(false);
  const [proofIssue, setProofIssue] = useState<ProofreadIssue | null>(null);
  const [proofAnchor, setProofAnchor] = useState({ x: 0, y: 0, w: 0, h: 0 });
  const [scanning, setScanning] = useState(false);
  const [fnOpen, setFnOpen] = useState(false);
  const fnCaret = useRef<number | null>(null);
  const proofTimer = useRef<number | undefined>(undefined);
  const proofConfigRef = useRef(proofread);
  const proofIssuesRef = useRef<ProofreadIssue[]>([]);
  const composingRef = useRef(false);
  proofConfigRef.current = proofread;
  proofIssuesRef.current = issues;

  const isPhone = typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches;
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceStopping, setVoiceStopping] = useState(false);
  const [voiceSeconds, setVoiceSeconds] = useState(0);
  const [voiceNotice, setVoiceNotice] = useState<{ text: string; warn?: boolean } | null>(null);
  const [voiceSetup, setVoiceSetup] = useState<{ models: WhisperModelInfo[] } | null>(null);
  const [voiceDownload, setVoiceDownload] = useState<{ id: string; progress: number; status: string } | null>(null);
  const voiceActiveRef = useRef(false);
  const voiceBusyRef = useRef(false);
  const voiceStoppingRef = useRef(false);
  const voiceStartedAt = useRef(0);
  const voicePreviewRef = useRef<HTMLSpanElement | null>(null);
  const voiceBufRef = useRef("");
  const voicePaintRef = useRef(0);
  const voiceAnchorRef = useRef<HTMLSpanElement | null>(null);
  const voiceRangeRef = useRef<Range | null>(null);
  const voiceNoticeTimer = useRef<number | undefined>(undefined);
  const voiceHandlerRef = useRef<(result: RecognitionResult) => void>(() => undefined);
  const voiceErrorRef = useRef<(error: SttError) => void>(() => undefined);
  const voiceStateRef = useRef<(state: "idle" | "listening" | "processing") => void>(() => undefined);

  const choice = FONT_OPTIONS.find((f) => f.id === fontChoice);
  const fontStack =
    fontChoice === "custom"
      ? `"${CUSTOM_FONT_FAMILY}", var(--font-serif)`
      : choice?.stack || "var(--font-serif)";
  const fontLabel = fontChoice === "custom" ? customName || t("自定义字体") : choice?.label || t("字体");

  useEffect(() => {
    try {
      localStorage.setItem("chapter.editorFontFamily", fontChoice);
    } catch {
      /* 本机存储不可用 */
    }
  }, [fontChoice]);

  // 每个章节重挂时都复用已读出的字体，避免几十兆的字体文件被反复 encode。
  useEffect(() => {
    if (fontChoice !== "custom") return;
    let cancelled = false;
    let path = "";
    try {
      path = localStorage.getItem("chapter.editorFontFile") || "";
    } catch {
      /* 本机存储不可用 */
    }
    if (!path) return;
    const cached = loadedFonts.get(path);
    if (cached) {
      installCustomFont(cached);
      return;
    }
    void api
      .fontData(path)
      .then((data) => {
        if (cancelled) return;
        loadedFonts.set(path, data);
        installCustomFont(data);
        setFontErr("");
      })
      .catch(() => {
        if (!cancelled) setFontErr(t("字体文件读不到了，已回退宋体"));
      });
    return () => {
      cancelled = true;
    };
  }, [fontChoice]);

  useEffect(() => {
    if (!fontOpen) return;
    const onDown = (event: PointerEvent) => {
      if (!fontPickRef.current?.contains(event.target as Node)) setFontOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [fontOpen]);

  const pickFont = (id: FontChoice) => {
    setFontErr("");
    setFontChoice(id);
    setFontOpen(false);
  };

  const uploadFont = async () => {
    setFontErr("");
    try {
      const picked = await openDialog({
        multiple: false,
        title: t("选一个字体文件"),
        filters: [{ name: t("字体"), extensions: ["ttf", "otf", "woff", "woff2"] }],
      });
      if (!picked || Array.isArray(picked)) return;
      const data = await api.fontData(picked);
      loadedFonts.set(picked, data);
      installCustomFont(data);
      const name = fileStem(picked);
      setCustomName(name);
      setFontChoice("custom");
      setFontOpen(false);
      try {
        localStorage.setItem("chapter.editorFontFile", picked);
        localStorage.setItem("chapter.editorFontName", name);
      } catch {
        /* 本机存储不可用 */
      }
    } catch (e) {
      setFontErr(String(e instanceof Error ? e.message : e));
    }
  };

  const draftKey = `chapter.drafts:${bookPath}`;
  const scrollKey = `editor:${bookPath}:${chapter.id}`;
  const [drafts, setDrafts] = useState<Draft[]>(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((d) => d && typeof d.text === "string") : [];
    } catch {
      return [];
    }
  });
  const [draftOpen, setDraftOpen] = useState(false);
  const [draftText, setDraftText] = useState("");

  useEffect(() => {
    try {
      localStorage.setItem(draftKey, JSON.stringify(drafts.slice(0, 200)));
    } catch {
      /* 本机存储不可用时不影响正文 */
    }
  }, [drafts, draftKey]);

  // 去大纲看两眼再回来，正文还停在刚才那一行。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const saved = recallScroll(scrollKey);
    const restore = () => {
      if (saved > 0) el.scrollTop = Math.min(saved, Math.max(0, el.scrollHeight - el.clientHeight));
    };
    requestAnimationFrame(() => requestAnimationFrame(restore));
    const lateRestore = window.setTimeout(restore, 180);
    const onScroll = () => rememberScroll(scrollKey, el.scrollTop);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.clearTimeout(lateRestore);
      // 卸载时 DOM 可能已经脱离布局，scrollTop 会读成 0；
      // 滚动事件已经实时保存过位置，这里只清理监听。
      el.removeEventListener("scroll", onScroll);
    };
  }, [scrollKey]);

  const addDraft = () => {
    const text = draftText.trim();
    if (!text) return;
    const first = text.split("\n").find((line) => line.trim())?.trim() || t("未命名草稿");
    const draft: Draft = {
      id: `d_${Date.now().toString(36)}`,
      title: first.replace(/^#+\s*/, "").slice(0, 32),
      text,
      at: Date.now(),
    };
    setDrafts((list) => [draft, ...list]);
    setDraftText("");
  };

  const insertDraft = (text: string) => {
    apiRef.current?.insertText(text);
    setDraftOpen(false);
    onSave();
  };

  useEffect(() => {
    try {
      localStorage.setItem("chapter.editorFont", String(fontSize));
    } catch {
      /* ignore */
    }
  }, [fontSize]);

  useEffect(() => {
    // 外部改名（书籍菜单 / 大纲墙）后同步回来；用户正在输入时不打扰光标
    if (document.activeElement !== titleRef.current) {
      setTitle(isUntitledChapter(chapter.title) ? "" : chapter.title);
    }
  }, [chapter.title]);

  // 进章节：灌入受限 Markdown，默认段落用 <p>
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.innerHTML = mdToHtml(body);
    lastMd.current = body;
    sentMd.current = body;
    lastWords.current = chapter.words || 0;
    setEmpty(!body.trim());
    if (!chapter.words && body) {
      // 旧书没有字数缓存时，等首屏稳定后再补一次扫描，避免和章节渲染抢主线程。
      const idle = window.requestIdleCallback ?? ((fn: IdleRequestCallback) => window.setTimeout(() => fn({} as IdleDeadline), 1600));
      idle(() => {
        const n = countWords(el.textContent ?? "");
        lastWords.current = n;
        setWords(n);
      });
    }
    try {
      document.execCommand("defaultParagraphSeparator", false, "p");
    } catch {
      /* 某些 WebView 不支持，不影响编辑 */
    }
    // 只在挂载时执行；切章由上层 key 重挂
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const syncNow = (notify: boolean) => {
    const el = bodyRef.current;
    if (!el) return lastMd.current;
    // 语音的临时光标 / 预览只属于屏幕，绝不能写进正文存档。
    const clean = el.cloneNode(true) as HTMLElement;
    clean.querySelectorAll(".voice-anchor, .voice-ghost").forEach((node) => node.remove());
    // 语音多次落字可能留下相邻文本节点，合并后再转 Markdown，避免被拆成多个段落。
    clean.normalize();
    const md = htmlToMd(clean);
    lastMd.current = md;
    lastWords.current = countWords(md);
    // 只是划选区、弹气泡时也会走到这里；内容没变就别惊动上层去标「未保存」。
    if (notify && md !== sentMd.current) {
      sentMd.current = md;
      onBodyRef.current(md);
    }
    return md;
  };

  /**
   * 自动保存按章节体量自适应：百万字章节全量落盘本身就是重活，
   * 不能每 1.4 秒做一次；小章节仍然保持原来的随手保存手感。
   */
  const scheduleAutoSave = () => {
    window.clearTimeout(autoSaveTimer.current);
    const size = lastMd.current.length || chapter.words || 0;
    const delay = size >= 600000 ? 12000 : size >= 250000 ? 8000 : size >= 80000 ? 3500 : 1400;
    autoSaveTimer.current = window.setTimeout(() => onSave(), delay);
  };

  useEffect(
    () => () => {
      window.clearTimeout(syncTimer.current);
      window.clearTimeout(autoSaveTimer.current);
      window.clearTimeout(titleTimer.current);
      window.clearTimeout(recountTimer.current);
    },
    [],
  );

  useEffect(() => {
    apiRef.current = {
      flush: () => {
        window.clearTimeout(syncTimer.current);
        return syncNow(true);
      },
      wordCount: () => lastWords.current,
      insertText: (text: string) => {
        const el = bodyRef.current;
        if (!el) return;
        el.focus();
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) {
          const range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
        const blocks = paragraphsHtml(text);
        document.execCommand("insertHTML", false, blocks);
        setEmpty(false);
        scheduleAutoSave();
      },
      focus: () => bodyRef.current?.focus(),
    };
    return () => {
      apiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 选区样式状态 + 专注模式打字机滚动
  useEffect(() => {
    const onSelection = () => {
      const sel = window.getSelection();
      const el = bodyRef.current;
      if (!sel || !el || !sel.anchorNode) return;
      if (sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        if (el.contains(range.startContainer)) voiceRangeRef.current = range.cloneRange();
      }
      const anchor =
        sel.anchorNode.nodeType === Node.TEXT_NODE
          ? sel.anchorNode.parentElement
          : (sel.anchorNode as Element);
      if (!anchor || !el.contains(anchor)) return;
      // 拖选时 selectionchange 一帧能来好几次；值没变就别 setState，
      // 否则每动一下鼠标都要重渲染整篇正文，拖起来又黏又顿。
      const nextBold = !!anchor.closest("strong,b");
      const nextItalic = !!anchor.closest("em,i");
      const nextQuote = !!anchor.closest("blockquote");
      setFmt((prev) =>
        prev.bold === nextBold && prev.italic === nextItalic && prev.quote === nextQuote
          ? prev
          : { bold: nextBold, italic: nextItalic, quote: nextQuote },
      );
      if (focusMode && sel.isCollapsed) {
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        const box = scrollRef.current;
        if (rect.height === 0 || !box) return;
        const cr = box.getBoundingClientRect();
        const target = cr.top + cr.height * 0.44;
        const delta = rect.top - target;
        if (Math.abs(delta) > cr.height * 0.14) {
          box.scrollBy({ top: delta, behavior: "smooth" });
        }
      }
    };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, [focusMode]);

  // 输入停顿 400ms 后扫描；输入法组合期间不打断。
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    window.clearTimeout(proofTimer.current);
    if (!proofread.enabled) {
      setIssues([]);
      setProofIssue(null);
      clearHighlights();
      return;
    }
    setScanning(true);
    proofTimer.current = window.setTimeout(() => {
      if (composingRef.current) {
        setScanning(false);
        return;
      }
      const text = el.textContent ?? "";
      const found = scanProofread(text, proofConfigRef.current);
      setIssues(found);
      const ranges = buildIssueRanges(el, found);
      paintHighlights(found, ranges);
      setScanning(false);
    }, 420);
    return () => window.clearTimeout(proofTimer.current);
  }, [body, proofread, chapter.id]);

  useEffect(() => {
    const onCompositionStart = () => {
      composingRef.current = true;
    };
    const onCompositionEnd = () => {
      composingRef.current = false;
      const el = bodyRef.current;
      if (!el || !proofConfigRef.current.enabled) return;
      window.clearTimeout(proofTimer.current);
      proofTimer.current = window.setTimeout(() => {
        const text = el.textContent ?? "";
        const found = scanProofread(text, proofConfigRef.current);
        setIssues(found);
        paintHighlights(found, buildIssueRanges(el, found));
      }, 420);
    };
    document.addEventListener("compositionstart", onCompositionStart, true);
    document.addEventListener("compositionend", onCompositionEnd, true);
    return () => {
      document.removeEventListener("compositionstart", onCompositionStart, true);
      document.removeEventListener("compositionend", onCompositionEnd, true);
      clearHighlights();
    };
  }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".proof-pop") || target?.closest(".proof-button")) return;
      setProofIssue(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const openProofAtCaret = () => {
    const el = bodyRef.current;
    if (!el) return;
    const offset = caretOffset(el);
    if (offset === null) return;
    const hit = issueAt(proofIssuesRef.current, offset);
    if (!hit) return;
    const range = rangeFromOffsets(el, hit.start, hit.end);
    if (!range) return;
    const rect = range.getBoundingClientRect();
    setProofAnchor({ x: rect.left, y: rect.top, w: rect.width, h: rect.height });
    setProofIssue(hit);
  };

  const applyProofValue = (issue: ProofreadIssue, value: string) => {
    const el = bodyRef.current;
    if (!el) return;
    if (replaceRange(el, issue, value)) {
      setProofIssue(null);
      handleInput();
      window.setTimeout(() => {
        const text = el.textContent ?? "";
        const found = scanProofread(text, proofConfigRef.current);
        setIssues(found);
        paintHighlights(found, buildIssueRanges(el, found));
      }, 420);
    }
  };

  const ignoreProofIssue = (issue: ProofreadIssue) => {
    const el = bodyRef.current;
    if (!el) return;
    onProofread(addIgnore(proofread, issue, el.textContent ?? ""));
    setProofIssue(null);
  };

  const insertFootnoteMarker = (n: number) => {
    const el = bodyRef.current;
    if (!el) return;
    const offset = fnCaret.current ?? caretOffset(el);
    if (offset === null) return;
    const range = rangeFromOffsets(el, offset, offset);
    if (!range) return;
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    el.focus();
    document.execCommand("insertHTML", false, `<sup class="fn-ref" data-fn="${n}">${n}</sup>`);
    fnCaret.current = offset + 1;
    handleInput();
    setFnOpen(false);
  };

  const handleInput = () => {
    const el = bodyRef.current;
    if (!el) return;
    setEmpty(false);
    // 打字时绝不做全章 innerText / 正则扫描；停手 0.8 秒后再更新字数。
    window.clearTimeout(recountTimer.current);
    const generation = ++recountGeneration.current;
    const huge = lastMd.current.length > 120000 || chapter.words > 120000;
    recountTimer.current = window.setTimeout(() => {
      if (huge) {
        void countWordsChunked(el).then((n) => {
          if (generation !== recountGeneration.current) return;
          lastWords.current = n;
          setWords(n);
          setEmpty(false);
        });
        return;
      }
      const text = el.textContent ?? "";
      const n = countWords(text);
      if (generation !== recountGeneration.current) return;
      lastWords.current = n;
      setWords(n);
      setEmpty(!text.trim());
    }, 800);
    scheduleAutoSave();
  };

  const run = (cmd: string, value?: string) => {
    const el = bodyRef.current;
    if (!el) return;
    el.focus();
    document.execCommand(cmd, false, value);
    handleInput();
  };

  const toggleQuote = () => {
    if (fmt.quote) run("formatBlock", "p");
    else run("formatBlock", "blockquote");
  };

  const showVoiceNotice = (text: string, warn = false) => {
    window.clearTimeout(voiceNoticeTimer.current);
    setVoiceNotice({ text, warn });
    voiceNoticeTimer.current = window.setTimeout(() => setVoiceNotice(null), warn ? 5200 : 2800);
  };

  /** 语音落点：优先当前可见光标，其次点麦克风前的最后光标。 */
  const voiceCaretRange = (): Range | null => {
    const el = bodyRef.current;
    if (!el) return null;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && sel.anchorNode && el.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      if (el.contains(range.startContainer)) return range.cloneRange();
    }
    const saved = voiceRangeRef.current;
    if (saved && el.contains(saved.startContainer) && el.contains(saved.endContainer)) {
      return saved.cloneRange();
    }
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    return range;
  };

  /** 手机听写时点正文换落点：只移动选区，不重新拉起输入法键盘。 */
  const voicePointRange = (x: number, y: number): Range | null => {
    const el = bodyRef.current;
    const doc = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    };
    let range = doc.caretRangeFromPoint?.(x, y) ?? null;
    if (!range) {
      const pos = doc.caretPositionFromPoint?.(x, y);
      if (pos) {
        range = document.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        range.collapse(true);
      }
    }
    if (!range || !el?.contains(range.startContainer)) return null;
    return range;
  };

  const clearVoiceAnchor = () => {
    const anchor = voiceAnchorRef.current;
    voiceAnchorRef.current = null;
    if (anchor?.isConnected) anchor.remove();
  };

  /** 手机收着键盘时也能看见“下一句从哪落”：一条不占字数的细光标。 */
  const moveVoiceAnchor = (range: Range) => {
    clearVoiceAnchor();
    const anchor = document.createElement("span");
    anchor.className = "voice-anchor";
    anchor.setAttribute("contenteditable", "false");
    anchor.setAttribute("aria-hidden", "true");
    const insert = range.cloneRange();
    insert.collapse(true);
    insert.insertNode(anchor);
    const after = document.createRange();
    after.setStartAfter(anchor);
    after.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(after);
    voiceRangeRef.current = after.cloneRange();
    voiceAnchorRef.current = anchor;
  };

  /** 把语音文字并进光标所在的文本节点，避免每次落字都新开一个段落。 */
  const insertVoiceText = (range: Range, text: string): Range => {
    const caret = document.createRange();
    const putIn = (node: Text, offset: number) => {
      node.insertData(offset, text);
      caret.setStart(node, offset + text.length);
      caret.collapse(true);
    };
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      putIn(range.startContainer as Text, range.startOffset);
      return caret;
    }
    const host = range.startContainer as Element;
    const offset = range.startOffset;
    let next = offset < host.childNodes.length ? host.childNodes[offset] : null;
    let prev = offset > 0 ? host.childNodes[offset - 1] : null;
    if (next?.nodeType === Node.ELEMENT_NODE && (next as Element).classList.contains("voice-anchor")) {
      next = next.nextSibling;
    }
    if (prev?.nodeType === Node.ELEMENT_NODE && (prev as Element).classList.contains("voice-anchor")) {
      prev = prev.previousSibling;
    }
    if (next?.nodeType === Node.TEXT_NODE) {
      putIn(next as Text, 0);
      return caret;
    }
    if (prev?.nodeType === Node.TEXT_NODE) {
      const node = prev as Text;
      putIn(node, node.textContent?.length ?? 0);
      return caret;
    }
    if (prev) {
      const walker = document.createTreeWalker(prev, NodeFilter.SHOW_TEXT);
      let last: Text | null = null;
      while (walker.nextNode()) last = walker.currentNode as Text;
      if (last) {
        putIn(last, last.textContent?.length ?? 0);
        return caret;
      }
    }
    const node = document.createTextNode(text);
    range.insertNode(node);
    caret.setStartAfter(node);
    caret.collapse(true);
    return caret;
  };

  const setCaretAt = (range: Range) => {
    const sel = window.getSelection();
    if (!sel) return;
    const next = range.cloneRange();
    sel.removeAllRanges();
    sel.addRange(next);
    voiceRangeRef.current = next.cloneRange();
  };

  const reanchorAt = (range: Range) => {
    if (!isPhone || !voiceActiveRef.current) return;
    moveVoiceAnchor(range);
  };

  const setCaretAfter = (node: Node) => {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.setStartAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    voiceRangeRef.current = range.cloneRange();
  };

  /** 手机连续听写时，每次落字/标点后重新插回光标线，下一段仍看得见落点。 */
  const reanchorAfter = (node: Node) => {
    if (!isPhone || !voiceActiveRef.current) return;
    const range = document.createRange();
    range.setStartAfter(node);
    range.collapse(true);
    moveVoiceAnchor(range);
  };

  const dropVoicePreview = (withInput: boolean) => {
    const span = voicePreviewRef.current;
    voicePreviewRef.current = null;
    if (!span?.isConnected) {
      clearVoiceAnchor();
      return;
    }
    const text = span.textContent ?? "";
    if (text) {
      const node = document.createTextNode(text);
      span.replaceWith(node);
      clearVoiceAnchor();
      setCaretAfter(node);
    } else {
      span.remove();
      clearVoiceAnchor();
    }
    if (withInput) {
      setEmpty(false);
      handleInput();
    }
  };

  const updateVoicePreview = (text: string) => {
    const el = bodyRef.current;
    if (!el) return;
    const span = voicePreviewRef.current;
    if (span?.isConnected) {
      // 识别中间结果一秒能来十几次，每次都改正文会反复重排几十万字的稿子——
      // 按 120ms 合并一次，最后一次 final 由 insertVoiceFinal 直接落字。
      voiceBufRef.current = text;
      const now = performance.now();
      setEmpty(false);
      if (now - voicePaintRef.current < 120) return;
      voicePaintRef.current = now;
      span.textContent = text;
      return;
    }
    const range = voiceCaretRange();
    if (!range) return;
    range.deleteContents();
    const next = document.createElement("span");
    next.className = "voice-ghost";
    next.setAttribute("contenteditable", "false");
    next.textContent = text;
    range.insertNode(next);
    voicePreviewRef.current = next;
    setCaretAfter(next);
    setEmpty(false);
  };

  const insertVoiceFinal = (text: string) => {
    const clean = text.trim();
    if (!clean) {
      dropVoicePreview(true);
      return;
    }
    const span = voicePreviewRef.current;
    if (span?.isConnected) {
      const node = document.createTextNode(clean);
      span.replaceWith(node);
      voicePreviewRef.current = null;
      clearVoiceAnchor();
      setCaretAfter(node);
      reanchorAfter(node);
      setEmpty(false);
      handleInput();
      return;
    }
    const range = voiceCaretRange();
    if (!range) return;
    range.deleteContents();
    const caret = insertVoiceText(range, clean);
    clearVoiceAnchor();
    setCaretAt(caret);
    reanchorAt(caret);
    setEmpty(false);
    handleInput();
  };

  const insertVoiceMark = (mark: string) => {
    dropVoicePreview(true);
    const range = voiceCaretRange();
    if (!range) return;
    range.deleteContents();
    const caret = insertVoiceText(range, mark);
    clearVoiceAnchor();
    setCaretAt(caret);
    reanchorAt(caret);
    setEmpty(false);
    handleInput();
  };

  const insertVoiceBreak = () => {
    dropVoicePreview(true);
    const range = voiceCaretRange();
    if (!range) return;
    range.deleteContents();
    const br = document.createElement("br");
    range.insertNode(br);
    setCaretAfter(br);
    reanchorAfter(br);
    setEmpty(false);
    handleInput();
    bodyRef.current?.blur();
  };

  const deleteVoiceBefore = () => {
    if (voicePreviewRef.current) dropVoicePreview(true);
    const anchor = voiceAnchorRef.current;
    const range = voiceCaretRange();
    if (!range) return;
    if (!range.collapsed) {
      range.deleteContents();
    } else {
      const node = range.startContainer;
      const offset = range.startOffset;
      let target: Text | null = null;
      let cut = 0;
      if (node.nodeType === Node.TEXT_NODE) {
        if (offset > 0) {
          target = node as Text;
          cut = offset - 1;
        } else {
          // 光标线插在文末时会留下一个空文本节点，往前跳过光标线再删。
          let prev: ChildNode | null = node.previousSibling;
          if (prev === anchor) prev = anchor?.previousSibling ?? null;
          if (prev?.nodeType === Node.TEXT_NODE && prev.textContent) {
            target = prev as Text;
            cut = prev.textContent.length - 1;
          }
        }
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        let prev: ChildNode | null = (node as Element).childNodes[offset - 1] ?? null;
        if (prev === anchor) prev = anchor?.previousSibling ?? null;
        if (prev?.nodeType === Node.TEXT_NODE && prev.textContent) {
          target = prev as Text;
          cut = prev.textContent.length - 1;
        } else if (prev) {
          prev.remove();
        }
      }
      if (target) target.deleteData(cut, 1);
    }
    clearVoiceAnchor();
    if (isPhone && voiceActiveRef.current) {
      range.collapse(true);
      moveVoiceAnchor(range);
    }
    setEmpty(false);
    handleInput();
    bodyRef.current?.blur();
  };

  const beginVoice = async () => {
    if (voiceBusyRef.current || voiceActiveRef.current) return;
    voiceBusyRef.current = true;
    setVoiceBusy(true);
    try {
      const availability = await isAvailable();
      if (!availability.available) {
        const catalog = await listModels(false);
        const installed = catalog.models.filter((m) => m.installed);
        if (installed.length > 0) {
          // 已装多个模型时，沿用它当前选中的那个；没有标记才退到推荐/最小。
          const current = installed.find((m) => m.id === catalog.active);
          await setActiveModel((current ?? installed.find((m) => m.recommended) ?? installed[0]).id);
        } else if (catalog.models.length > 0) {
          const useful = catalog.models.filter(
            (m) => !m.advanced && !m.language && (m.id === "tiny" || m.id === "base" || m.id === "small"),
          );
          setVoiceSetup({ models: useful.length ? useful : catalog.models.filter((m) => !m.advanced) });
          showVoiceNotice("先装一个本地语音包，之后完全离线。");
          return;
        } else {
          showVoiceNotice(availability.reason || "这台设备的系统语音识别不可用。", true);
          return;
        }
      }

      const permission = await checkPermission();
      const listenConfig = {
        language: "zh-CN",
        interimResults: true,
        continuous: true,
        maxDuration: 180000,
      };
      if (permission.microphone !== "granted") {
        if (isPhone) {
          // 第一次先让系统弹授权；授权完成后用户再点一次麦克风即可。
          try {
            await startListening(listenConfig);
          } catch {
            /* Kotlin 在弹窗后立即 reject，这里只关心系统授权框已经出现 */
          }
          showVoiceNotice("第一次用要允许麦克风。点「允许」后，再点一次麦克风。", true);
          return;
        }
      }

      const saved = voiceCaretRange();
      if (saved) {
        voiceRangeRef.current = saved;
        moveVoiceAnchor(saved);
      }
      // 手机端先收键盘，避免输入法与语音转写抢同一个插入点。
      if (isPhone) (document.activeElement as HTMLElement | null)?.blur();
      await startListening(listenConfig);
      voiceStartedAt.current = Date.now();
      voiceActiveRef.current = true;
      voiceStoppingRef.current = false;
      setVoiceActive(true);
      setVoiceStopping(false);
      setVoiceSeconds(0);
      showVoiceNotice(isPhone ? "正在听。点正文换落点，再点麦克风结束。" : "正在录音，说完再点一次麦克风落字。");
    } catch (e) {
      dropVoicePreview(true);
      showVoiceNotice(`语音没开起来：${errText(e)}`, true);
    } finally {
      voiceBusyRef.current = false;
      setVoiceBusy(false);
    }
  };

  const endVoice = async () => {
    if (!voiceActiveRef.current || voiceStoppingRef.current) return;
    voiceStoppingRef.current = true;
    setVoiceStopping(true);
    try {
      await stopListening();
    } catch (e) {
      voiceActiveRef.current = false;
      voiceStoppingRef.current = false;
      setVoiceActive(false);
      setVoiceStopping(false);
      dropVoicePreview(true);
      showVoiceNotice(`没能收尾：${errText(e)}`, true);
    }
  };

  const toggleVoice = () => {
    if (voiceActiveRef.current) void endVoice();
    else void beginVoice();
  };

  const installVoicePack = async (id: string) => {
    setVoiceDownload({ id, progress: 0, status: "downloading" });
    try {
      await installModel(id);
      await setActiveModel(id);
      setVoiceDownload({ id, progress: 100, status: "complete" });
      setVoiceSetup(null);
      showVoiceNotice("语音包已装好，再点麦克风就能听写。");
    } catch (e) {
      setVoiceDownload({ id, progress: 0, status: "error" });
      showVoiceNotice(`语音包没装上：${errText(e)}`, true);
    }
  };

  voiceHandlerRef.current = (result: RecognitionResult) => {
    const text = (result.transcript ?? "").trim();
    if (!result.isFinal) {
      if (text) updateVoicePreview(text);
      return;
    }
    if (text) insertVoiceFinal(text);
    else dropVoicePreview(true);
    if (voiceStoppingRef.current) {
      voiceActiveRef.current = false;
      voiceStoppingRef.current = false;
      setVoiceActive(false);
      setVoiceStopping(false);
    }
  };

  voiceErrorRef.current = (error: SttError) => {
    const keep = error.code === "NO_SPEECH";
    if (!keep) {
      voiceActiveRef.current = false;
      voiceStoppingRef.current = false;
      setVoiceActive(false);
      setVoiceStopping(false);
      dropVoicePreview(true);
    }
    const map: Record<string, string> = {
      NO_SPEECH: "没听清，再说一遍。",
      NOT_AVAILABLE: "这台设备没有系统语音服务。",
      PERMISSION_DENIED: "没有麦克风权限，去系统设置里放行。",
      SPEECH_PERMISSION_DENIED: "语音识别权限被拒绝。",
      NETWORK_ERROR: "语音服务需要网络，当前连不上。",
      AUDIO_ERROR: "麦克风被别的程序占着。",
      ALREADY_LISTENING: "已经在听了。",
      CANCELLED: "这次收听已取消。",
      TIMEOUT: "长时间没听到声音，已停下。",
      BUSY: "语音服务正忙，稍后再试。",
    };
    showVoiceNotice(map[error.code] || error.message || "语音识别出错。", true);
  };

  voiceStateRef.current = (state) => {
    if (state === "listening") {
      voiceActiveRef.current = true;
      setVoiceActive(true);
      return;
    }
    if (state === "idle" && voiceActiveRef.current) {
      dropVoicePreview(true);
      voiceActiveRef.current = false;
      voiceStoppingRef.current = false;
      setVoiceActive(false);
      setVoiceStopping(false);
    }
  };

  useEffect(() => {
    let alive = true;
    const unlisteners: Array<() => void> = [];
    const keep = (p: Promise<() => void>) => {
      void p.then((fn) => {
        if (alive) unlisteners.push(fn);
        else fn();
      });
    };
    keep(onResult((result) => voiceHandlerRef.current(result)));
    keep(onError((error) => voiceErrorRef.current(error)));
    keep(onStateChange((event) => voiceStateRef.current(event.state)));
    return () => {
      alive = false;
      unlisteners.forEach((fn) => fn());
      window.clearTimeout(voiceNoticeTimer.current);
      if (voiceActiveRef.current) void stopListening().catch(() => undefined);
    };
    // 语音事件只注册一次，回调走 ref，避免每次输入重挂监听。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!voiceActive) return;
    const timer = window.setInterval(() => {
      setVoiceSeconds(Math.floor((Date.now() - voiceStartedAt.current) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [voiceActive]);

  useEffect(() => {
    if (!voiceSetup) return;
    let unlisten: (() => void) | undefined;
    void onDownloadProgress((event: DownloadProgressEvent) => {
      if (!event.modelId) return;
      setVoiceDownload((prev) => {
        if (!prev || prev.id !== event.modelId) return prev;
        return {
          id: prev.id,
          progress: event.status === "complete" ? 100 : Math.round(event.progress ?? prev.progress),
          status: event.status,
        };
      });
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [voiceSetup]);

  // 手机端自绘选区气泡：原生 ActionMode 那几个剪切/复制 + Ctrl 快捷键太丑，也不好按。
  const [selBar, setSelBar] = useState<{ top: number; left: number } | null>(null);
  const selBarRef = useRef<HTMLDivElement>(null);
  // 选区两端的拖拽手柄：按住能往外拉/往里收，像系统原生的那两条
  const [selHandles, setSelHandles] = useState<{ sx: number; sy: number; sh: number; ex: number; ey: number; eh: number } | null>(null);

  // 查找替换：只作用于当前章，不走系统弹窗
  const [findOpen, setFindOpen] = useState(false);
  const [findQ, setFindQ] = useState("");
  const [replQ, setReplQ] = useState("");
  const [findTotal, setFindTotal] = useState(0);
  const [findAt, setFindAt] = useState(0);
  const findInputRef = useRef<HTMLInputElement>(null);

  // AI 改写：气泡里第五项，设置里能关；模型文件不随安装包走。
  const [aiOn] = useAiEnabled();
  const [aiSheet, setAiSheet] = useState(false);
  const [aiStyle, setAiStyle] = useState<string>("keep");
  const [aiExpand, setAiExpand] = useState<number>(readExpand);
  const [aiNeed, setAiNeed] = useState(false);
  // 真推理：模型装没装、正在流式吐字、这一轮的结果
  const [aiInfo, setAiInfo] = useState<AiStatus | null>(null);
  const [aiOut, setAiOut] = useState("");
  const [aiPhase, setAiPhase] = useState<"idle" | "run" | "done">("idle");
  const [aiErr, setAiErr] = useState("");
  const [aiDl, setAiDl] = useState<{
    got: number;
    total: number;
    speed?: number;
    shards?: number;
    shardsDone?: number;
    parallel?: number;
  } | null>(null);
  const aiRangeRef = useRef<Range | null>(null);
  const aiBufRef = useRef("");

  // 气泡宽度是自适应的，渲染出来再按真实宽度往屏幕里收一次，别把「复制」顶出左边
  useEffect(() => {
    if (!selBar) return;
    const el = selBarRef.current;
    if (!el) return;
    const half = el.offsetWidth / 2 + 8;
    const left = Math.min(Math.max(selBar.left, half), window.innerWidth - half);
    if (Math.abs(left - selBar.left) > 1) setSelBar({ top: selBar.top, left });
  }, [selBar]);
  const [clipTip, setClipTip] = useState("");
  const clipTipTimer = useRef<number | undefined>(undefined);

  const flashClip = (text: string) => {
    setClipTip(text);
    window.clearTimeout(clipTipTimer.current);
    clipTipTimer.current = window.setTimeout(() => setClipTip(""), 1600);
  };

  const placeSelBar = (range: Range) => {
    const rect = range.getBoundingClientRect();
    const half = 158;
    const left = Math.min(Math.max(rect.left + rect.width / 2, half + 8), window.innerWidth - half - 8);
    const top = Math.max(rect.top - 52, 60);
    setSelBar({ top, left });
    // 手柄落在选区首行左端、末行右端，跟着选区实时走
    const rects = range.getClientRects();
    const first = rects[0] ?? rect;
    const last = rects[rects.length - 1] ?? first;
    const clampX = (v: number) => Math.min(Math.max(v, 14), window.innerWidth - 14);
    setSelHandles({
      sx: clampX(first.left),
      sy: first.top,
      sh: Math.max(first.height, 16),
      ex: clampX(last.right),
      ey: last.top,
      eh: Math.max(last.height, 16),
    });
  };

  /** 手指/鼠标所在位置对应的字符点，不扩词，拖手柄时按字走 */
  const caretAt = (x: number, y: number): { node: Node; offset: number } | null => {
    const el = bodyRef.current;
    if (!el) return null;
    const doc = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    };
    // 手柄和气泡就压在字符上，命中的会是它们自己；取点前先让它们隐身，取完立刻恢复
    const overlays = Array.from(document.querySelectorAll<HTMLElement>(".sel-quick, .sel-handle"));
    overlays.forEach((o) => (o.style.visibility = "hidden"));
    const pointAt = (px: number, py: number): { node: Node; offset: number } | null => {
      let r: Range | null = null;
      let fallback: { offsetNode: Node; offset: number } | null = null;
      try {
        r = doc.caretRangeFromPoint?.(px, py) ?? null;
        if (!r) fallback = doc.caretPositionFromPoint?.(px, py) ?? null;
      } catch {
        return null;
      }
      let node: Node | null = r ? r.startContainer : null;
      let offset = r ? r.startOffset : 0;
      if (!node && fallback) {
        node = fallback.offsetNode;
        offset = fallback.offset;
      }
      if (!node || !el.contains(node)) return null;
      if (node.nodeType === Node.TEXT_NODE) {
        const len = (node.textContent ?? "").length;
        return { node, offset: Math.min(Math.max(offset, 0), len) };
      }
      return { node, offset: 0 };
    };
    try {
      const direct = pointAt(x, y);
      if (direct && direct.node.nodeType === Node.TEXT_NODE) return direct;
      // 点在行距、段距这类空隙里时，WebView 会把落点丢到段落开头。
      // 在触点上下探几像素，取最近的一行真文字，光标才会留在手指那一格。
      const probes = [0, -8, 8, -16, 16, -24, 24];
      for (const dy of probes) {
        const p = pointAt(x, y + dy);
        if (p && p.node.nodeType === Node.TEXT_NODE) return p;
      }
      // WebView 在行距、段距、段末空白上会把落点丢到整段（常见是开头）。
      // 这时不能信它给的 offset，按手指坐标在最近段落里逐字量矩形，算真正的字缝。
      const screenPointAt = (): Element | null => {
        const hit = document.elementFromPoint(x, y) as Element | null;
        if (!hit) return null;
        if (el.contains(hit)) return hit;
        return null;
      };
      const host =
        direct && direct.node.nodeType === Node.ELEMENT_NODE
          ? (direct.node as Element)
          : screenPointAt();
      if (host) {
        let block = (host.closest?.("p, h1, h2, h3, h4, li, blockquote") as Element | null) ?? null;
        // 点在正文大容器上：在附近找一个段落，别去扫整章几十万字。
        if (!block || block === el) {
          const blocks = Array.from(el.querySelectorAll<HTMLElement>("p, h1, h2, h3, h4, li, blockquote"));
          let bestD = Infinity;
          for (const b of blocks) {
            const r = b.getBoundingClientRect();
            if (!r.width && !r.height) continue;
            const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
            const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
            const d = dy * 4 + dx;
            if (d < bestD) {
              bestD = d;
              block = b;
            }
          }
        }
        if (block) {
          const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
          let best: { node: Node; offset: number; score: number } | null = null;
          let n = walker.nextNode();
          while (n) {
            const t = n as Text;
            const len = t.textContent?.length ?? 0;
            for (let i = 0; i < len; i += 1) {
              const ch = document.createRange();
              ch.setStart(t, i);
              ch.setEnd(t, i + 1);
              const rects = ch.getClientRects();
              for (let k = 0; k < rects.length; k += 1) {
                const r = rects[k];
                if (!r.width && !r.height) continue;
                const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
                const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
                // 先贴到手指所在那一行，再在这一行里选最近的字缝
                const score = dy * 5 + dx + Math.abs(y - (r.top + r.bottom) / 2) * 0.2;
                if (!best || score < best.score) {
                  const offset = x >= r.left + r.width / 2 ? i + 1 : i;
                  best = { node: t, offset, score };
                }
              }
            }
            n = walker.nextNode();
          }
          if (best) return { node: best.node, offset: best.offset };
        }
      }
      return null;
    } finally {
      overlays.forEach((o) => (o.style.visibility = ""));
    }
  };

  const startHandleDrag = (end: "start" | "end") => (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const cur = sel.getRangeAt(0);
    if (cur.collapsed) return;
    const anchor =
      end === "start"
        ? { node: cur.endContainer, offset: cur.endOffset }
        : { node: cur.startContainer, offset: cur.startOffset };
    const move = (cx: number, cy: number) => {
      const p = caretAt(cx, cy);
      if (!p) return;
      // 拖过头时两端自动对调，跟系统选区一样，不会卡住不动
      const probe = document.createRange();
      probe.setStart(anchor.node, anchor.offset);
      probe.collapse(true);
      let cmp = 0;
      try {
        cmp = probe.comparePoint(p.node, p.offset);
      } catch {
        cmp = end === "start" ? 1 : -1;
      }
      const before = cmp >= 0 ? anchor : p;
      const after = cmp >= 0 ? p : anchor;
      if (before.node === after.node && before.offset === after.offset) return;
      const r = document.createRange();
      try {
        r.setStart(before.node, before.offset);
        r.setEnd(after.node, after.offset);
      } catch {
        return;
      }
      if (r.collapsed) return;
      const s = window.getSelection();
      s?.removeAllRanges();
      s?.addRange(r);
      placeSelBar(r);
    };
    const onTouchMove = (ev: TouchEvent) => {
      ev.preventDefault();
      const t = ev.touches[0];
      if (t) move(t.clientX, t.clientY);
    };
    const onMouseMove = (ev: MouseEvent) => move(ev.clientX, ev.clientY);
    const finish = () => {
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", finish);
      window.removeEventListener("touchcancel", finish);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", finish);
    };
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", finish);
    window.addEventListener("touchcancel", finish);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", finish);
  };

  // 气泡收了，手柄跟着收
  useEffect(() => {
    if (!selBar) setSelHandles(null);
  }, [selBar]);

  // 换章：把上一章残留的选区、气泡、手柄和临时 user-select 全清掉。
  // 不清的话气泡会钉在旧坐标上盖住新正文，长按就再也弹不出来了。
  useEffect(() => {
    setSelBar(null);
    setSelHandles(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      /* 老 WebView 偶发抛错，忽略 */
    }
    const b = bodyRef.current;
    if (b) (b.style as CSSStyleDeclaration & { webkitUserSelect?: string }).webkitUserSelect = "";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapter.id]);

  // 滚动、改窗口大小时，气泡和两端手柄跟着选区重新落位，不然一滚动就飘走
  const selBarOn = !!selBar;
  useEffect(() => {
    if (!selBarOn) return;
    let raf = 0;
    const follow = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const s = window.getSelection();
        if (s && s.rangeCount > 0 && !s.isCollapsed) placeSelBar(s.getRangeAt(0));
      });
    };
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selBarOn]);

  const wordRangeAt = (x: number, y: number): Range | null => {
    const point = caretAt(x, y);
    if (!point) return null;
    const node = point.node;
    if (node.nodeType !== Node.TEXT_NODE) {
      // 点在空段落或图片上：整段选中
      const host = (node as Element).closest?.("p, h2, h3, blockquote, li") ?? node;
      const r = document.createRange();
      r.selectNodeContents(host);
      return r;
    }
    const text = node.textContent ?? "";
    const offset = Math.min(Math.max(point.offset, 0), text.length);
    const wordy = (c: string) => /[\p{L}\p{N}_]/u.test(c);
    let start = offset;
    let end = offset;
    let guard = 0;
    while (start > 0 && wordy(text[start - 1]) && guard++ < 6) start--;
    guard = 0;
    while (end < text.length && wordy(text[end]) && guard++ < 6) end++;
    if (start === end) {
      start = 0;
      end = text.length;
    }
    const r = document.createRange();
    r.setStart(node, start);
    r.setEnd(node, end);
    return r;
  };

  // ---- 查找替换（当前章） ----
  const collectHits = (q: string): Range[] => {
    const el = bodyRef.current;
    const out: Range[] = [];
    if (!el || !q) return out;
    const needle = q.toLowerCase();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const text = node.textContent ?? "";
      const lower = text.toLowerCase();
      let i = lower.indexOf(needle);
      while (i >= 0) {
        const r = document.createRange();
        r.setStart(node, i);
        r.setEnd(node, i + needle.length);
        out.push(r);
        if (out.length >= 2000) return out;
        i = lower.indexOf(needle, i + needle.length);
      }
      node = walker.nextNode();
    }
    return out;
  };

  const findStep = (dir: 1 | -1) => {
    const hits = collectHits(findQ);
    setFindTotal(hits.length);
    if (!hits.length) {
      setFindAt(0);
      return;
    }
    let cur = -1;
    const s = window.getSelection();
    if (s && s.rangeCount > 0) {
      const probe = s.getRangeAt(0);
      cur = hits.findIndex((h) => {
        try {
          return probe.compareBoundaryPoints(Range.START_TO_START, h) === 0;
        } catch {
          return false;
        }
      });
    }
    const idx = cur < 0 ? (dir > 0 ? 0 : hits.length - 1) : (cur + dir + hits.length) % hits.length;
    const r = hits[idx];
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
    const host = (r.startContainer.parentElement as HTMLElement | null) ?? null;
    host?.scrollIntoView({ block: "center", behavior: "smooth" });
    setFindAt(idx + 1);
  };

  const findReplaceOne = () => {
    const q = findQ;
    if (!q) return;
    const s = window.getSelection();
    if (!s || s.rangeCount === 0 || s.isCollapsed || s.toString().toLowerCase() !== q.toLowerCase()) {
      findStep(1);
      return;
    }
    const r = s.getRangeAt(0);
    r.deleteContents();
    const tn = document.createTextNode(replQ);
    r.insertNode(tn);
    const after = document.createRange();
    after.setStartAfter(tn);
    after.collapse(true);
    s.removeAllRanges();
    s.addRange(after);
    handleInput();
    findStep(1);
  };

  const findReplaceAll = () => {
    if (!findQ) return;
    const hits = collectHits(findQ);
    if (!hits.length) return;
    for (let i = hits.length - 1; i >= 0; i--) {
      const r = hits[i];
      r.deleteContents();
      r.insertNode(document.createTextNode(replQ));
    }
    handleInput();
    setFindTotal(0);
    setFindAt(0);
  };

  const openFind = () => {
    setFindOpen(true);
    window.setTimeout(() => findInputRef.current?.focus(), 30);
  };

  const onBodyContextMenu = (e: React.MouseEvent) => {
    // 电脑端和手机一样：右键/长按都出自绘气泡，不再走 WebView 自带菜单。
    e.preventDefault();
    if (voiceActiveRef.current) return;
    const sel = window.getSelection();
    const el = bodyRef.current;
    if (!sel || !el) return;
    if (sel.rangeCount > 0 && !sel.isCollapsed && el.contains(sel.getRangeAt(0).startContainer)) {
      placeSelBar(sel.getRangeAt(0));
      return;
    }
    const range = wordRangeAt(e.clientX, e.clientY);
    if (!range) {
      setSelBar(null);
      return;
    }
    sel.removeAllRanges();
    sel.addRange(range);
    placeSelBar(range);
  };

  const selSelectedText = () => {
    const sel = window.getSelection();
    const el = bodyRef.current;
    if (!sel || !el || sel.rangeCount === 0 || sel.isCollapsed) return "";
    if (!el.contains(sel.getRangeAt(0).startContainer)) return "";
    return sel.toString();
  };

  const writeClipboard = async (text: string) => {
    try {
      const clip = await import("@tauri-apps/plugin-clipboard-manager");
      await clip.writeText(text);
      return true;
    } catch {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    }
  };

  const readClipboard = async (): Promise<string | null> => {
    try {
      const clip = await import("@tauri-apps/plugin-clipboard-manager");
      const text = await clip.readText();
      return text ?? null;
    } catch {
      try {
        return await navigator.clipboard.readText();
      } catch {
        return null;
      }
    }
  };

  const selCopy = async () => {
    const text = selSelectedText();
    setSelBar(null);
    if (!text) return;
    if ((await writeClipboard(text)) === false) flashClip(t("复制失败，请再试一次"));
  };

  const selCut = async () => {
    const text = selSelectedText();
    if (!text) {
      setSelBar(null);
      return;
    }
    const ok = await writeClipboard(text);
    document.execCommand("delete");
    setSelBar(null);
    handleInput();
    if (!ok) flashClip(t("复制失败，只删掉了选中的字"));
  };

  const selPaste = async () => {
    setSelBar(null);
    const text = await readClipboard();
    if (text) insertPlain(text);
    else flashClip(t("没读到剪贴板内容"));
  };

  const selAll = () => {
    const el = bodyRef.current;
    if (!el) return;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    placeSelBar(range);
  };

  const openAiSheet = () => {
    if (!selSelectedText()) return;
    aiTextRef.current = selSelectedText();
    // 记住这一段的原始范围，等会儿「用这段替换」要原位换回去
    const s = window.getSelection();
    aiRangeRef.current = s && s.rangeCount > 0 ? s.getRangeAt(0).cloneRange() : null;
    aiBufRef.current = "";
    setAiOut("");
    setAiPhase("idle");
    setAiErr("");
    setAiNeed(false);
    api.aiStatus().then(setAiInfo).catch(() => setAiInfo(null));
    // 先把键盘收掉，不然抽屉会被键盘顶到看不见的地方
    (document.activeElement as HTMLElement | null)?.blur?.();
    setSelBar(null);
    setAiSheet(true);
  };

  // 流式回来的字先攒在 ref 里，按 120ms 刷一次界面。
  // 关键：这段是直接写 DOM 文本，不走 setState——否则每 80ms 重渲染一次整个 Editor，
  // 几十万字的稿子会直接卡成幻灯片（改写到一半、语音落字之后点哪都没反应就是这个原因）。
  const aiLiveRef = useRef<HTMLParagraphElement | null>(null);
  const aiCountRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!aiSheet || aiPhase !== "run") return;
    const timer = window.setInterval(() => {
      const t = aiBufRef.current;
      const live = aiLiveRef.current;
      if (live && live.textContent !== t) live.textContent = t || "…";
      if (aiCountRef.current) aiCountRef.current.textContent = String(t.replace(/\s/g, "").length);
    }, 120);
    return () => window.clearInterval(timer);
  }, [aiSheet, aiPhase]);

  useEffect(() => {
    if (!aiSheet) return;
    let alive = true;
    const un = listen<{ text: string }>("ai:delta", (e) => {
      aiBufRef.current += e.payload?.text ?? "";
    });
    const un2 = listen<{ got: number; total: number; speed?: number; shards?: number; shardsDone?: number; parallel?: number }>("ai:download", (e) => {
      if (alive) setAiDl(e.payload);
    });
    return () => {
      alive = false;
      un.then((f) => f()).catch(() => {});
      un2.then((f) => f()).catch(() => {});
    };
  }, [aiSheet]);

  const runAiRewrite = async () => {
    if (aiPhase === "run") return;
    const info = aiInfo ?? (await api.aiStatus().catch(() => null));
    setAiInfo(info);
    if (!info || info.mode === "none") {
      setAiNeed(true);
      return;
    }
    setAiNeed(false);
    setAiErr("");
    setAiOut("");
    aiBufRef.current = "";
    setAiPhase("run");
    try {
      const style = AI_STYLES.find((s) => s.key === aiStyle);
      const out = await api.aiRewrite(aiTextRef.current, aiStyle, style?.hint ?? "", rewriteOpts());
      aiBufRef.current = out;
      setAiOut(out);
      setAiPhase("done");
    } catch (e) {
      const msg = errText(e);
      if (msg.includes("已取消")) {
        setAiPhase("idle");
        aiBufRef.current = "";
        setAiOut("");
      } else {
        // 模型常常是“写了一半才断的”：这段半成品留着，让用户能接着改、直接用，
        // 而不是清空重来、只丢一句“再试一次”。
        const partial = aiBufRef.current;
        aiBufRef.current = partial;
        setAiOut(partial);
        setAiErr(aiTrouble(msg, partial));
        setAiPhase(partial.trim() ? "done" : "idle");
      }
    }
  };

  const aiStop = async () => {
    await api.aiCancel().catch(() => {});
    setAiPhase("idle");
  };

  const aiApply = () => {
    const el = bodyRef.current;
    const r = aiRangeRef.current;
    const text = aiBufRef.current.trim();
    if (!el || !r || !text) return;
    if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) {
      setAiErr(t("原文位置变了，这段请手动复制过去"));
      return;
    }
    el.focus();
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
    // AI 给的是网文短段：先落第一段，后面的接成 <p>，别塞 <br> 把正文结构弄乱
    const paras = text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
    if (paras.length <= 1) {
      document.execCommand("insertText", false, text);
    } else {
      document.execCommand("insertText", false, paras[0]);
      const node = window.getSelection()?.anchorNode ?? null;
      const host = node?.nodeType === 3 ? node.parentElement : (node as HTMLElement | null);
      const p = host?.closest("p") ?? null;
      if (p) {
        let anchor: HTMLElement = p;
        for (const seg of paras.slice(1)) {
          const np = document.createElement("p");
          np.textContent = seg;
          anchor.after(np);
          anchor = np;
        }
      }
    }
    handleInput();
    aiRangeRef.current = null;
    setAiSheet(false);
  };

  const aiDownload = async () => {
    if (aiDl && aiDl.total && aiDl.got < aiDl.total) return;
    setAiDl({ got: 0, total: 0 });
    try {
      await api.aiDownloadModel();
      const info = await api.aiStatus();
      setAiInfo(info);
      setAiNeed(false);
      flashClip(t("模型装好了"));
    } catch (e) {
      const msg = errText(e);
      setAiErr(msg.includes("已取消") ? t("已暂停，再点一次从断点接着下。") : msg);
    } finally {
      setAiDl(null);
    }
  };

  // 任意按键（含 Esc / Ctrl+C）先把气泡收掉，别让它挡在稿纸上。
  useEffect(() => {
    if (!selBar) return;
    const onKey = () => setSelBar(null);
    const onDown = (e: MouseEvent) => {
      if (isPhone) return; // 手机上交给 touchstart，避免和自绘长按抢同一次手势
      const el = e.target as Element | null;
      if (el?.closest?.(".sel-quick, .sel-handle")) return;
      setSelBar(null);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
    };
  }, [selBar]);

  useEffect(() => {
    if (!isPhone) return;
    const onSel = () => {
      const text = selSelectedText();
      if (!text) setSelBar(null);
    };
    const onTouch = (e: TouchEvent) => {
      const el = bodyRef.current;
      const target = e.target as Node | null;
      if (el && target && !el.contains(target) && !(target as Element).closest?.(".sel-quick, .sel-handle")) setSelBar(null);
    };
    document.addEventListener("selectionchange", onSel);
    document.addEventListener("touchstart", onTouch, true);
    return () => {
      document.removeEventListener("selectionchange", onSel);
      document.removeEventListener("touchstart", onTouch, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPhone]);

  // 原生长按会拉起 WebView 自己的 ActionMode（剪切/复制/粘贴 + Ctrl 标签），样式没法改。
  // 手机上自己接管正文的触摸：轻点落光标、上下拖滚动、长按选词并弹自绘气泡。
  useEffect(() => {
    if (!isPhone) return;
    // 正文可能是异步挂上来的，监听挂 document，命中时再判断是不是正文里的手指。
    const inBody = (t: EventTarget | null) => {
      const b = bodyRef.current;
      return !!(b && t instanceof Node && b.contains(t));
    };
    let start: { x: number; y: number; t: number; top: number } | null = null;
    let moved = false;
    let longPressed = false;
    let timer = 0;
    let lastY = 0;
    let lastT = 0;
    let speed = 0;
    let raf = 0;

    const stopFling = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };

    const fling = () => {
      const box = scrollRef.current;
      if (!box || Math.abs(speed) < 0.06) {
        raf = 0;
        return;
      }
      box.scrollTop -= speed * 12;
      speed *= 0.9;
      raf = requestAnimationFrame(fling);
    };

    const stop = () => {
      window.clearTimeout(timer);
      timer = 0;
    };

    const restoreSelect = () => {
      const b = bodyRef.current;
      if (b) (b.style as CSSStyleDeclaration & { webkitUserSelect?: string }).webkitUserSelect = "";
    };

    const onStart = (ev: TouchEvent) => {
      if (!inBody(ev.target)) return;
      if (voiceActiveRef.current || ev.touches.length !== 1) return;
      const target = ev.target as HTMLElement | null;
      if (target?.closest?.(".fn-ref")) return;
      // 长按期间先把原生选择关掉，系统 ActionMode 就不会抢在我们前面弹出来
      const box0 = bodyRef.current;
      if (box0) (box0.style as CSSStyleDeclaration & { webkitUserSelect?: string }).webkitUserSelect = "none";
      const t = ev.touches[0];
      start = { x: t.clientX, y: t.clientY, t: performance.now(), top: scrollRef.current?.scrollTop ?? 0 };
      moved = false;
      longPressed = false;
      speed = 0;
      lastY = t.clientY;
      lastT = performance.now();
      stopFling();
      ev.preventDefault();
      stop();
      timer = window.setTimeout(() => {
        timer = 0;
        if (!start || moved) return;
        const range = wordRangeAt(start.x, start.y);
        if (!range) return;
        longPressed = true;
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        placeSelBar(range);
      }, 420);
    };

    const onMove = (ev: TouchEvent) => {
      if (!start) return;
      const t = ev.touches[0];
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) > 8) {
        moved = true;
        stop();
      }
      if (!moved) return;
      const box = scrollRef.current;
      if (box) box.scrollTop = start.top - dy;
      const now = performance.now();
      const dt = Math.max(8, now - lastT);
      speed = (t.clientY - lastY) / dt;
      lastY = t.clientY;
      lastT = now;
      ev.preventDefault();
    };

    const onEnd = () => {
      restoreSelect();
      if (!start) return;
      const s = start;
      start = null;
      stop();
      if (moved) {
        if (Math.abs(speed) > 0.06) raf = requestAnimationFrame(fling);
        return;
      }
      const box = bodyRef.current;
      if (!box) return;
      // 长按已经选出整词并弹出气泡了，松手别再挪光标、也别把选区收掉。
      // 只看 longPressed，不看按住时长：420–700ms 的按压以前会被这里误判成轻点。
      if (longPressed) {
        longPressed = false;
        return;
      }
      // 轻点必须落在手指那一格字上：不再借用 wordRangeAt 的词范围，
      // 否则会把光标折叠到词的第一个字；点中行间空隙时 even 会掉到段首。
      box.focus({ preventScroll: true });
      // touchstart 被 preventDefault 过，WebView 不会自己拉输入法；喊原生补一刀。
      (window as unknown as { ChapterAndroid?: { showKeyboard?: () => void } }).ChapterAndroid?.showKeyboard?.();
      const point = caretAt(s.x, s.y);
      // 只认落在文字节点里的落点；点在空白、图片、段间距上时保持原光标不动，
      // 绝不替用户把光标搬到段首。
      if (point) {
        const caret = document.createRange();
        caret.setStart(point.node, point.offset);
        caret.collapse(true);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(caret);
      }
      setSelBar(null);
      window.setTimeout(openProofAtCaret, 0);
    };

    const onCancel = () => {
      restoreSelect();
      start = null;
      longPressed = false;
      stop();
    };

    document.addEventListener("touchstart", onStart, { passive: false });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", onCancel);
    // 长按在部分 WebView 上仍会拉起系统菜单，contextmenu 这一层再拦一次。
    const onCtx = (ev: Event) => {
      if (!inBody(ev.target)) return;
      ev.preventDefault();
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed) placeSelBar(sel.getRangeAt(0));
    };
    document.addEventListener("contextmenu", onCtx, true);
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onCancel);
      document.removeEventListener("contextmenu", onCtx, true);
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPhone]);

  /**
   * 往正文里落一段纯文本。
   * 直接 insertHTML 一串 <p> 时，WebView 会顺手塞几个空段落进来，
   * 粘一大段就变成一串空行；所以这里把光标所在的段落就地切成「前段 + 粘贴段 + 后段」。
   */
  const insertPlain = (text: string) => {
    const el = bodyRef.current;
    if (!el) return;
    el.focus();
    const lines = text
      .replace(/\r\n?/g, "\n")
      .split(/\n{2,}/)
      .map((s) => s.replace(/^\n+|\n+$/g, ""))
      .filter((s) => s.trim());
    const sel = window.getSelection();
    if (!lines.length) return;

    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    if (range && el.contains(range.startContainer)) {
      const anchor =
        range.startContainer.nodeType === Node.ELEMENT_NODE
          ? (range.startContainer as Element)
          : range.startContainer.parentElement;
      const block = anchor?.closest("p, li, blockquote, h1, h2, h3");
      if (block && block.parentElement && block !== el) {
        const pre = document.createRange();
        pre.setStart(block, 0);
        pre.setEnd(range.startContainer, range.startOffset);
        const post = document.createRange();
        post.setStart(range.endContainer, range.endOffset);
        if (block.lastChild) post.setEndAfter(block.lastChild);
        else post.setEnd(block, 0);
        const head = pre.toString();
        const tail = post.toString();
        const esc = (s: string) => escapeHtml(s).replace(/\n/g, "<br>");
        const html = [
          `<p>${esc(head + lines[0])}</p>`,
          ...lines.slice(1, -1).map((p) => `<p>${esc(p)}</p>`),
          `<p>${esc(lines[lines.length - 1] + tail)}</p>`,
        ].join("");
        const tmp = document.createElement("div");
        tmp.innerHTML = html;
        const parts = Array.from(tmp.children) as HTMLElement[];
        const target = parts[parts.length - 1];
        const offset = lines[lines.length - 1].length;
        block.replaceWith(...Array.from(tmp.childNodes));
        // 光标落在刚粘完那段之后，接着写就行
        const caret = document.createRange();
        caret.selectNodeContents(target);
        caret.collapse(true);
        let rest = offset;
        const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
        let node: Node | null = walker.nextNode();
        while (node) {
          const len = node.textContent?.length ?? 0;
          if (rest <= len) {
            caret.setStart(node, rest);
            break;
          }
          rest -= len;
          node = walker.nextNode();
        }
        const live = window.getSelection();
        live?.removeAllRanges();
        live?.addRange(caret);
        handleInput();
        return;
      }
    }

    document.execCommand("insertHTML", false, paragraphsHtml(text));
    handleInput();
  };

  const onPaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    insertPlain(text);
  };

  /** 手机底部常驻的撤回/回退：直接走 WebView 自己的编辑历史。 */
  const execHistory = (cmd: "undo" | "redo") => {
    const el = bodyRef.current;
    if (!el) return;
    el.focus();
    try {
      document.execCommand(cmd, false);
    } catch {
      /* 个别 WebView 不给撤消就走自己的输入同步，不弹任何东西 */
    }
    handleInput();
  };

  const commitTitle = (value: string) => {    window.clearTimeout(titleTimer.current);
    titleTimer.current = window.setTimeout(() => onTitle(value.trim() || UNTITLED_CHAPTER), 380);
  };

  const goalPct =
    meta.targetWords > 0 ? Math.min(100, Math.round((bookWords / meta.targetWords) * 100)) : 0;

  return (
    <>
      <div className={`editor-toolbar${toolsOpen ? " mobile-open" : ""}`}>
        {isPhone && (
          <button className="tbtn editor-sheet-close" title={t("完成")} onClick={() => setToolsOpen(false)}>
            <Icon name="close" size={16} />
          </button>
        )}
        <div className="tb-group">
          <button
            className={`tbtn${fmt.bold ? " on" : ""}`}
            title="加粗 Ctrl+B"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => run("bold")}
          >
            <Icon name="bold" size={16} />
          </button>
          <button
            className={`tbtn${fmt.italic ? " on" : ""}`}
            title="斜体 Ctrl+I"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => run("italic")}
          >
            <Icon name="italic" size={16} />
          </button>
          <button
            className={`tbtn${fmt.quote ? " on" : ""}`}
            title={t("引用段落")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={toggleQuote}
          >
            <Icon name="quote" size={16} />
          </button>
          <button
            className="tbtn"
            title={t("插入分隔线")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => run("insertHorizontalRule")}
          >
            <Icon name="hr" size={16} />
          </button>
        </div>
        <span className="divider-v" />
        <div className="tb-group">
          <button className="tbtn" title={t("插入设定引用")} onClick={onInsertLore}>
            <Icon name="users" size={16} />
            <span>{t("设定")}</span>
          </button>
          <button
            className={`tbtn${draftOpen ? " on" : ""}`}
            title={t("草稿箱")}
            onClick={() => setDraftOpen((v) => !v)}
          >
            <Icon name="file" size={16} />
            <span>{t("草稿箱")}</span>
            {drafts.length > 0 && <b className="draft-count">{drafts.length}</b>}
          </button>
          <button
            className={`tbtn proof-button${proofIssue ? " on" : ""}`}
            title={t("本书词库与校对")}
            onClick={() => setProofOpen(true)}
          >
            <Icon name="check" size={15} />
            <span>{t("校对")}</span>
            {(issues.length > 0 || scanning) && (
              <b className="proof-count">{scanning ? "…" : issues.length}</b>
            )}
          </button>
          <button
            className="tbtn"
            title={t("章内脚注")}
            onMouseDown={() => {
              fnCaret.current = caretOffset(bodyRef.current ?? document.body);
            }}
            onClick={() => setFnOpen(true)}
          >
            <Icon name="book" size={15} />
            <span>{t("脚注")}</span>
            {(chapter.footnotes?.length ?? 0) > 0 && <b className="proof-count">{chapter.footnotes!.length}</b>}
          </button>
          <button
            className={`tbtn voice-btn${voiceActive ? " on" : ""}${voiceStopping ? " is-stopping" : ""}`}
            title={voiceActive ? t("停止语音并落字") : t("语音输入")}
            aria-pressed={voiceActive}
            disabled={voiceBusy}
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
            onClick={toggleVoice}
          >
            <Icon name="mic" size={15} />
            <span>
              {voiceBusy
                ? t("准备…")
                : voiceStopping
                  ? t("转写…")
                  : voiceActive
                    ? `${Math.floor(voiceSeconds / 60)}:${String(voiceSeconds % 60).padStart(2, "0")}`
                    : t("语音")}
            </span>
          </button>
          <button className={`tbtn${findOpen ? " on" : ""}`} title={t("查找与替换（Ctrl+F）")} onClick={openFind}>
            <Icon name="search" size={15} />
            <span>{t("查找")}</span>
          </button>
        </div>
        <span className="grow" />
        <div className="font-picker" ref={fontPickRef}>
          <button
            className={`tbtn font-family-btn${fontOpen ? " on" : ""}`}
            title={t("正文字体")}
            onClick={() => setFontOpen((v) => !v)}
          >
            <Icon name="type" size={14} />
            <span>{fontLabel}</span>
            <Icon name="chevron" size={10} className="font-chevron" />
          </button>
          {fontOpen && (
            <div className="font-pop" role="dialog" aria-label={t("正文字体")}>
              <div className="font-pop-head">
                <b>{t("正文字体")}</b>
                <em>{t("只影响写作区，不改变导出排版")}</em>
              </div>
              {FONT_OPTIONS.map((f) => (
                <button
                  key={f.id}
                  className={`font-row${fontChoice === f.id ? " on" : ""}`}
                  onClick={() => pickFont(f.id)}
                >
                  <span className="font-row-name">{f.label}</span>
                  <span className="font-row-sample" style={{ fontFamily: f.stack }}>
                    {f.sample}
                  </span>
                  {fontChoice === f.id && <Icon name="check" size={13} />}
                </button>
              ))}
              <div className="font-pop-sep" />
              <button className={`font-row${fontChoice === "custom" ? " on" : ""}`} onClick={() => void uploadFont()}>
                <span className="font-row-name">{customName || t("上传字体")}</span>
                <span className="font-row-sample custom">
                  {customName ? t("已载入本地字体") : t("TTF / OTF / WOFF")}
                </span>
                {fontChoice === "custom" ? <Icon name="check" size={13} /> : <Icon name="file" size={13} />}
              </button>
              {fontErr && <p className="font-err">{fontErr}</p>}
            </div>
          )}
        </div>
        <span className="font-step" title={t("正文基准字号")}>
          <button
            className="tbtn font-btn"
            title={t("字号小一点")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setFontSize((n) => Math.max(14, n - 1))}
            disabled={fontSize <= 14}
          >
            A−
          </button>
          <span>{fontSize}</span>
          <button
            className="tbtn font-btn"
            title={t("字号大一点")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setFontSize((n) => Math.min(24, n + 1))}
            disabled={fontSize >= 24}
          >
            A+
          </button>
        </span>
        <span className="divider-v" />
        <button className="tbtn" title={t("专注模式（隐藏所有面板）")} onClick={onToggleFocus}>
          <Icon name="focus" size={16} />
          <span>{t("专注")}</span>
        </button>
      </div>


      {findOpen && (
        <div className="find-bar" role="search" aria-label={t("查找与替换")}>
          <Icon name="search" size={14} className="find-lead" />
          <input
            ref={findInputRef}
            className="find-input"
            value={findQ}
            spellCheck={false}
            placeholder={t("查找")}
            onChange={(e) => {
              setFindQ(e.target.value);
              setFindTotal(collectHits(e.target.value).length);
              setFindAt(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                findStep(e.shiftKey ? -1 : 1);
              } else if (e.key === "Escape") {
                setFindOpen(false);
              }
            }}
          />
          <em className="find-count">
            {findQ ? (findTotal > 0 ? `${findAt} / ${findTotal}` : t("没有")) : t("本章")}
          </em>
          <button type="button" className="find-ic" aria-label={t("上一个")} title={t("上一个")} onClick={() => findStep(-1)}>
            ↑
          </button>
          <button type="button" className="find-ic" aria-label={t("下一个")} title={t("下一个")} onClick={() => findStep(1)}>
            ↓
          </button>
          <input
            className="find-input find-repl"
            value={replQ}
            spellCheck={false}
            placeholder={t("替换为")}
            onChange={(e) => setReplQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                findReplaceOne();
              } else if (e.key === "Escape") {
                setFindOpen(false);
              }
            }}
          />
          <button type="button" className="find-btn" onClick={findReplaceOne}>
            {t("替换")}
          </button>
          <button type="button" className="find-btn on" onClick={findReplaceAll}>
            {t("全部替换")}
          </button>
          <button type="button" className="icon-btn find-close" aria-label={t("关闭")} onClick={() => setFindOpen(false)}>
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      <div className="paper-scroll" ref={scrollRef}>
        <article className="paper" style={{ "--editor-font": `${fontSize}px` } as CSSProperties}>
          {isPhone && (
            <div className={`editor-mobile-meta save-${saveState}`}>
              <button
                type="button"
                className="vol-chip"
                disabled={volumes.length === 0}
                onClick={() => setVolPick(true)}
                title={t("选择本章所在卷")}
              >
                <span className="vol-chip-text">
                  {volumeTitle || tf("第 {index} / {total} 章", { index: index + 1, total })}
                </span>
                <Icon name="chevron" size={11} />
              </button>
              <span className="editor-mobile-facts">
                {saveState === "saving" ? t("保存中") : saveState === "dirty" ? t("未保存") : t("已保存")}
                <i>·</i>
                <b>{fmtNumber(words)}</b> {t("字")}
              </span>
              <button type="button" className="ed-find-btn" aria-label={t("查找与替换")} onClick={openFind}>
                <Icon name="search" size={15} />
              </button>
            </div>
          )}
          <input
            className={`ch-title${title.length > 18 ? " is-long" : ""}`}
            ref={titleRef}
            value={title}
            spellCheck={false}
            placeholder={t(UNTITLED_CHAPTER)}
            onChange={(e) => {
              setTitle(e.target.value);
              commitTitle(e.target.value);
            }}
            onBlur={() => {
              window.clearTimeout(titleTimer.current);
              onTitle(title.trim() || UNTITLED_CHAPTER);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                bodyRef.current?.focus();
              }
            }}
          />
          <div className="ch-subline">
            {!isPhone && (
              <>
                <span>
                  {tf("第 {index} / {total} 章", { index: index + 1, total })}
                </span>
                <span className="dot" />
                <span>{tf("{count} 个场景", { count: chapter.scenes.length })}</span>
                <span className="dot" />
              </>
            )}
            <span>{t("上次更新")} {fmtDateTime(chapter.updatedAt)}</span>
          </div>
          <div className="body-wrap">
            <div
              ref={bodyRef}
              className="body"
              contentEditable={!(isPhone && voiceActive)}
              role="textbox"
              aria-multiline="true"
              suppressContentEditableWarning
              spellCheck={false}
              style={{ fontFamily: fontStack }}
              onInput={handleInput}
              onPointerDown={(e) => {
                if (e.pointerType === "touch") tapRef.current = { t: Date.now(), x: e.clientX, y: e.clientY };
                // 边听边换落点：把上一段预览落成正文，后面的字从新光标开始。
                if (voicePreviewRef.current) dropVoicePreview(true);
                if (voiceActiveRef.current && isPhone) {
                  e.preventDefault();
                  const range = voicePointRange(e.clientX, e.clientY);
                  if (range) {
                    moveVoiceAnchor(range);
                    (document.activeElement as HTMLElement | null)?.blur();
                  }
                }
              }}
              onPointerUp={(e) => {
                /* 安卓 WebView 有时把落点点到段首：轻点后按真实坐标把光标钉回指头位置。 */
                if (e.pointerType !== "touch" || !isPhone) return;
                const down = tapRef.current;
                if (Date.now() - down.t > 320) return;
                const x = e.clientX || down.x;
                const y = e.clientY || down.y;
                window.setTimeout(() => {
                  const sel = window.getSelection();
                  const el = bodyRef.current;
                  if (!sel || !el || sel.rangeCount === 0 || !sel.isCollapsed) return;
                  const p = caretAt(x, y);
                  if (!p) return;
                  const r = document.createRange();
                  r.setStart(p.node, p.offset);
                  r.collapse(true);
                  sel.removeAllRanges();
                  sel.addRange(r);
                }, 0);
              }}
              onClick={(e) => {
                if (voiceActiveRef.current) return;
                const target = e.target as HTMLElement;
                if (target.closest(".fn-ref")) {
                  setFnOpen(true);
                  return;
                }
                window.setTimeout(openProofAtCaret, 0);
              }}
              onPaste={onPaste}
              data-own-context="1"
              onContextMenu={onBodyContextMenu}
              onBlur={() => {
                onSave();
              }}
              onMouseUp={(e) => {
                // 电脑端拖选完就出气泡，不用再补一次右键；手机端仍按长按/双击出
                if (!isPhone) {
                  const s = window.getSelection();
                  if (s && s.rangeCount > 0 && !s.isCollapsed) {
                    const r = s.getRangeAt(0);
                    window.setTimeout(() => placeSelBar(r), 0);
                  }
                  return;
                }
                // 双击选词、三击选段之后直接把气泡带出来
                if (e.detail >= 2) {
                  window.setTimeout(() => {
                    const s = window.getSelection();
                    if (s && s.rangeCount > 0 && !s.isCollapsed) placeSelBar(s.getRangeAt(0));
                  }, 0);
                }
              }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
                  e.preventDefault();
                  openFind();
                  return;
                }
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  onSave();
                }
              }}
            />
            {empty && <div className="body-placeholder" style={{ fontFamily: fontStack }}>{t("从这里开始写……")}</div>}
          </div>
          {proofIssue && (
            <ProofreadPopover
              issue={proofIssue}
              anchor={proofAnchor}
              onReplace={(value) => applyProofValue(proofIssue, value)}
              onIgnore={() => ignoreProofIssue(proofIssue)}
              onClose={() => setProofIssue(null)}
              onOpenDictionary={() => {
                setProofIssue(null);
                setProofOpen(true);
              }}
            />
          )}
        </article>
      </div>

      {isPhone && voicePad && voiceActive && (
        <div className={`voice-pad${voiceActive ? " is-listening" : ""}`} role="toolbar" aria-label={t("常用标点")}>
          {voiceMarks.map((mark) => (
            <button
              key={mark}
              type="button"
              className="voice-pad-key"
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => insertVoiceMark(mark)}
            >
              {mark}
            </button>
          ))}
          <button
            type="button"
            className="voice-pad-key voice-pad-action"
            aria-label={t("换行")}
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
            onClick={insertVoiceBreak}
          >
            ↵
          </button>
          <button
            type="button"
            className="voice-pad-key voice-pad-action"
            aria-label={t("退格")}
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
            onClick={deleteVoiceBefore}
          >
            ⌫
          </button>
        </div>
      )}

      {voiceNotice && (
        <div className={`voice-notice${voiceNotice.warn ? " warn" : ""}`} role="status">
          <span className={voiceActive ? "voice-live-dot" : ""} />
          {voiceNotice.text}
        </div>
      )}

      {isPhone && volPick && (
        <div className="sheet-scrim" onMouseDown={(e) => e.target === e.currentTarget && setVolPick(false)}>
          <div className="sheet-card" role="dialog" aria-modal="true" aria-label={t("本章所在卷")}>
            <header>
              <b>{t("本章所在卷")}</b>
              <button className="icon-btn" onClick={() => setVolPick(false)} title={t("关闭")}>
                <Icon name="close" size={16} />
              </button>
            </header>
            <div className="sheet-list">
              {volumes.map((v) => (
                <button
                  key={v.id}
                  className={`sheet-row${v.id === volumeId ? " on" : ""}`}
                  onClick={() => {
                    if (v.id !== volumeId) onSwitchVolume?.(v.id);
                    setVolPick(false);
                  }}
                >
                  <span>{v.title}</span>
                  <em>{tf("{count} 章", { count: v.count })}</em>
                  {v.id === volumeId && <Icon name="check" size={15} />}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      <footer className="statusbar">
        <span className="status-chip status-words">
          {t("本章")} <b>{fmtNumber(words)}</b> {t("字")}
        </span>
        <span className="status-chip">
          {t("今日")} <b>+{fmtNumber(todayAdded)}</b> {t("字")}
        </span>
        <span className="status-chip">
          {t("全书")} <b>{fmtWords(bookWords)}</b> {t("字")}
        </span>
        <span className="status-chip">
          {t("目标")} <b>{goalPct}%</b>
        </span>
        <span className="grow" />
        <span style={{ color: "var(--text-4)" }}>Ctrl+S {t("保存")}</span>
      </footer>

      {isPhone && (
        <div className="editor-flipbar" role="toolbar" aria-label={t("撤回与回退")}>
          <button
            className="flip-btn"
            title={t("撤回")}
            aria-label={t("撤回")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => execHistory("undo")}
          >
            <Icon name="undo" size={19} />
          </button>
          <button
            className="flip-btn"
            title={t("回退")}
            aria-label={t("回退")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => execHistory("redo")}
          >
            <Icon name="redo" size={19} />
          </button>
        </div>
      )}


      {selBar && selHandles && (
        <>
          <div
            className="sel-handle"
            data-handle="start"
            aria-hidden="true"
            style={{ left: selHandles.sx, top: selHandles.sy + selHandles.sh }}
            onMouseDown={startHandleDrag("start")}
            onTouchStart={startHandleDrag("start")}
          >
            <i />
          </div>
          <div
            className="sel-handle"
            data-handle="end"
            aria-hidden="true"
            style={{ left: selHandles.ex, top: selHandles.ey + selHandles.eh }}
            onMouseDown={startHandleDrag("end")}
            onTouchStart={startHandleDrag("end")}
          >
            <i />
          </div>
        </>
      )}

      {selBar && (
        <div
          className="sel-quick"
          ref={selBarRef}
          style={{ top: selBar.top, left: selBar.left }}
          role="toolbar"
          aria-label={t("选区操作")}
          onMouseDown={(e) => e.preventDefault()}
          onTouchStart={(e) => e.preventDefault()}
        >
          <button onClick={() => void selCopy()} title={t("复制")}>
            <Icon name="copy" size={16} />
            <span>{t("复制")}</span>
          </button>
          <button onClick={() => void selPaste()} title={t("粘贴")}>
            <Icon name="paste" size={16} />
            <span>{t("粘贴")}</span>
          </button>
          <button onClick={selAll} title={t("全选")}>
            <Icon name="selectall" size={16} />
            <span>{t("全选")}</span>
          </button>
          <button onClick={() => void selCut()} title={t("剪切")}>
            <Icon name="cut" size={16} />
            <span>{t("剪切")}</span>
          </button>
          {aiOn && (
            <button className="sel-ai" onClick={openAiSheet} title={t("AI 改写")}>
              <Icon name="spark" size={16} />
              <span>{t("AI 改写")}</span>
            </button>
          )}
        </div>
      )}

      {aiSheet && (
        <div
          className="ai-sheet-layer"
          onMouseDown={(e) => e.target === e.currentTarget && setAiSheet(false)}
        >
          <div className="ai-sheet" role="dialog" aria-modal="true" aria-label={t("AI 改写")}>
            <header>
              <div>
                <b>{t("AI 改写")}</b>
                <em>{AI_MODEL.name}</em>
              </div>
              <button className="icon-btn" aria-label={t("关闭")} onClick={() => setAiSheet(false)}>
                <Icon name="close" size={15} />
              </button>
            </header>
            <div className="ai-sheet-body">
              <div className="ai-status">
                <span className="ai-dot" />
                <span>{t("本机运行 · 正文不上传")}</span>
                <em>{(AI_MODEL.sizeMb / 1024).toFixed(1)}GB</em>
              </div>
              {aiTextRef.current && (
                <figure className="ai-snip">
                  <figcaption>
                    {t("选中的这一段")} · {aiTextRef.current.length} {t("字")}
                  </figcaption>
                  <blockquote>
                    {aiTextRef.current.length > 88 ? `${aiTextRef.current.slice(0, 88)}…` : aiTextRef.current}
                  </blockquote>
                </figure>
              )}
              {aiPhase === "idle" && (
                <>
                  <div className="ai-style-head">{t("改写风格")}</div>
                  <div className="ai-styles" role="group" aria-label={t("改写风格")}>
                    {AI_STYLES.map((s) => (
                      <button
                        key={s.key}
                        type="button"
                        className={`ai-style${aiStyle === s.key ? " on" : ""}`}
                        aria-pressed={aiStyle === s.key}
                        onClick={() => setAiStyle(s.key)}
                      >
                        {t(s.label)}
                      </button>
                    ))}
                  </div>
                  {aiStyle === "expand" && (
                    <div className="ai-expand-row">
                      <span className="ai-expand-label">{t("扩到多长")}</span>
                      <div className="ai-expands" role="group" aria-label={t("扩写长度")}>
                        {AI_EXPANDS.map((x) => (
                          <button
                            key={x.value}
                            type="button"
                            className={`ai-expand${aiExpand === x.value ? " on" : ""}`}
                            aria-pressed={aiExpand === x.value}
                            onClick={() => {
                              setAiExpand(x.value);
                              writeExpand(x.value);
                            }}
                          >
                            {x.label}
                          </button>
                        ))}
                      </div>
                      <em className="ai-expand-hint">
                        {t("约")} {Math.round(aiTextRef.current.length * aiExpand)} {t("字")}
                      </em>
                    </div>
                  )}
                  <p className="ai-note">
                    {t(AI_STYLES.find((s) => s.key === aiStyle)?.hint ?? "只改选中的这一段")}
                  </p>
                </>
              )}
              {(aiPhase !== "idle" || aiOut) && (
                <div className={`ai-out${aiPhase === "run" ? " live" : ""}`}>
                  <div className="ai-out-head">
                    <span>
                      {aiPhase === "run"
                        ? t("正在改写")
                        : aiErr
                          ? t("写了一半，可以直接用")
                          : t("改写结果")}
                    </span>
                    <em>
                      {aiPhase === "run" ? (
                        <span ref={aiCountRef}>0</span>
                      ) : (
                        aiOut.replace(/\s/g, "").length
                      )}{" "}
                      {t("字")}
                    </em>
                  </div>
                  {aiPhase === "run" ? (
                    <p className="ai-out-text" ref={aiLiveRef}>
                      {""}
                    </p>
                  ) : (
                    <textarea
                      className="ai-out-text ai-out-edit"
                      value={aiOut}
                      spellCheck={false}
                      aria-label={t("改写结果，可直接修改")}
                      onChange={(e) => {
                        setAiOut(e.target.value);
                        aiBufRef.current = e.target.value;
                      }}
                    />
                  )}
                </div>
              )}
              {aiErr && <p className="ai-err">{aiErr}</p>}
              {aiNeed && !aiErr && (
                <div className="ai-need">
                  <p>{t("还没配置 AI：可以绑定自己电脑上的，也可以让这台手机下载官方 AI（约 0.5GB）。")}</p>
                  {isPhone ? (
                    <span className="ai-need-tip">{t("打开「设置 › AI」，选一种方式，配好回来就能改写。")}</span>
                  ) : aiInfo?.supported === false ? (
                    <span className="ai-need-tip">{t("这台设备暂时跑不了本机改写，请在电脑上装。")}</span>
                  ) : (
                    <div className="ai-need-dl">
                      <button className="ai-need-btn" onClick={aiDownload} disabled={!!aiDl}>
                        {aiDl
                          ? aiDl.total > 0
                            ? `${Math.floor((aiDl.got / aiDl.total) * 100)}%${aiDl.speed ? ` · ${(aiDl.speed / 1048576).toFixed(1)} MB/s` : ""}`
                            : t("连接模型源…")
                          : t("下载模型（约 0.5GB）")}
                      </button>
                      {aiDl && (
                        <div className="ai-need-bar" aria-label={t("下载进度")}>
                          <i
                            style={{
                              width: `${aiDl.total > 0 ? Math.min(100, (aiDl.got / aiDl.total) * 100) : 2}%`,
                            }}
                          />
                        </div>
                      )}
                      {aiDl?.total ? (
                        <span className="ai-need-meta">
                          {`${(aiDl.got / 1048576).toFixed(0)} / ${(aiDl.total / 1048576).toFixed(0)} MB`}
                          {aiDl.shards ? ` · ${aiDl.shardsDone ?? 0}/${aiDl.shards} 片 · ${aiDl.parallel ?? 8} 路` : ""}
                        </span>
                      ) : null}
                    </div>
                  )}
                </div>
              )}
            </div>
            <footer>
              {aiPhase === "run" ? (
                <button className="btn btn-ghost" onClick={aiStop}>{t("停下")}</button>
              ) : aiPhase === "done" ? (
                <>
                  <button className="btn btn-ghost" onClick={runAiRewrite}>{t("再写一次")}</button>
                  <button className="btn btn-primary" onClick={aiApply}>
                    {aiErr ? t("用这半段替换") : t("用这段替换")}
                  </button>
                </>
              ) : (
                <button className="btn btn-primary" onClick={runAiRewrite}>
                  {aiNeed ? t("已经装好，再试一次") : t("改写这段")}
                </button>
              )}
            </footer>
          </div>
        </div>
      )}

      {isPhone && clipTip && <div className="sel-tip">{clipTip}</div>}

      {voiceSetup && (
        <div className="voice-setup-layer" onMouseDown={(e) => e.target === e.currentTarget && !voiceDownload && setVoiceSetup(null)}>
          <div className="voice-setup-card" role="dialog" aria-modal="true" aria-label={t("本地语音包")}>
            <header>
              <div>
                <b>{t("先装一个本地语音包")}</b>
                <em>{t("桌面端本地转写，正文不出这台电脑。装好后再点麦克风。")}</em>
              </div>
              <button
                className="icon-btn"
                aria-label={t("关闭")}
                disabled={voiceDownload?.status === "downloading"}
                onClick={() => setVoiceSetup(null)}
              >
                <Icon name="close" size={15} />
              </button>
            </header>
            <div className="voice-model-list">
              {voiceSetup.models.map((model) => {
                const downloading = voiceDownload?.id === model.id && voiceDownload.status === "downloading";
                const done = voiceDownload?.id === model.id && voiceDownload.status === "complete";
                return (
                  <button
                    key={model.id}
                    className={`voice-model${model.id === "base" ? " recommended" : ""}`}
                    disabled={Boolean(voiceDownload && voiceDownload.status === "downloading")}
                    onClick={() => void installVoicePack(model.id)}
                  >
                    <span>
                      <b>
                        {model.id === "tiny" ? t("小号") : model.id === "base" ? t("标准") : t("高精度")}
                        <i>{model.sizeMb} MB</i>
                      </b>
                      <em>
                        {model.id === "tiny"
                          ? t("最快，适合旧电脑；中文精度一般。")
                          : model.id === "base"
                            ? t("中文听写够用，下载 142 MB。")
                            : t("更准，但更吃内存和等待时间。")}
                      </em>
                    </span>
                    <strong>{done ? t("已装好") : downloading ? `${voiceDownload?.progress ?? 0}%` : t("下载")}</strong>
                  </button>
                );
              })}
            </div>
            {voiceDownload?.status === "downloading" && (
              <div className="voice-progress" aria-label={t("下载进度")}>
                <i style={{ width: `${voiceDownload.progress}%` }} />
              </div>
            )}
            {voiceDownload?.status === "error" && (
              <p className="voice-setup-err">{t("下载失败，检查网络后再点一次。")}</p>
            )}
            <footer>
              <span>{t("只下一次；模型存在 App 数据目录，卸载 Chapter 才会清掉。")}</span>
              <button className="btn btn-ghost" disabled={voiceDownload?.status === "downloading"} onClick={() => setVoiceSetup(null)}>
                {t("先不装")}
              </button>
            </footer>
          </div>
        </div>
      )}

      {draftOpen && (
        <aside className="draft-drawer" aria-label={t("草稿箱")}>
          <header>
            <div>
              <b>{t("草稿箱")}</b>
              <em>{tf("只存在这台电脑 · {count} 条", { count: drafts.length })}</em>
            </div>
            <button className="icon-btn" title={t("关闭")} onClick={() => setDraftOpen(false)}>
              <Icon name="close" size={15} />
            </button>
          </header>
          <div className="draft-new">
            <textarea
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              placeholder={t("把还没想好放哪儿的段落先丢进来……")}
              rows={5}
              spellCheck={false}
            />
            <div>
              <span>{t("不会自动进正文，确认后再放。")}</span>
              <button className="btn btn-primary btn-sm" onClick={addDraft} disabled={!draftText.trim()}>
                <Icon name="plus" size={12} />
                {t("存为草稿")}
              </button>
            </div>
          </div>
          <div className="draft-list">
            {drafts.length === 0 && <p className="draft-empty">{t("还没有草稿。写一段，先存着。")}</p>}
            {drafts.map((d) => (
              <article className="draft-card" key={d.id}>
                <header>
                  <b>{d.title}</b>
                  <span>{fmtTime(d.at)}</span>
                </header>
                <p>{d.text}</p>
                <footer>
                  <button className="btn btn-outline btn-sm" onClick={() => insertDraft(d.text)}>
                    <Icon name="arrow" size={12} />
                    {t("放进正文")}
                  </button>
                  <button
                    className="draft-del"
                    title={t("删除草稿")}
                    onClick={() => setDrafts((list) => list.filter((x) => x.id !== d.id))}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </footer>
              </article>
            ))}
          </div>
        </aside>
      )}
      {proofOpen && (
        <ProofreadDialog
          config={proofread}
          issues={issues}
          onClose={() => setProofOpen(false)}
          onSave={(next) => {
            onProofread(next);
            setProofOpen(false);
          }}
          onReplace={(issue, value) => {
            applyProofValue(issue, value);
            setProofOpen(false);
          }}
          onIgnore={(issue) => {
            ignoreProofIssue(issue);
            setProofOpen(false);
          }}
          onRescan={() => {
            const el = bodyRef.current;
            if (!el) return;
            const found = scanProofread(el.textContent ?? "", proofConfigRef.current);
            setIssues(found);
            paintHighlights(found, buildIssueRanges(el, found));
          }}
        />
      )}
      {fnOpen && (
        <FootnoteDialog
          footnotes={chapter.footnotes ?? []}
          onClose={() => setFnOpen(false)}
          onSave={(next) => {
            onFootnotes(next);
            setFnOpen(false);
          }}
          onInsert={insertFootnoteMarker}
        />
      )}
    </>
  );
}
