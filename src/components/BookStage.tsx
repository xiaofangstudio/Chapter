import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import type { BookSummary } from "../types";
import { fmtWords } from "../lib/text";
import { resolveCoverTemplate } from "../lib/coverLibrary";
import { t } from "../lib/i18n";
import { Icon } from "./Icon";
import { NovelCover } from "./NovelCover";
import { ContextMenu, type MenuItem } from "./ContextMenu";

/** 书籍厚度跟字数走：10 万字约 1.8cm 的视觉比例，100 万字到上限。 */
export function spineDepth(words: number): number {
  const raw = 8 + Math.sqrt(Math.max(0, words) / 1000) * 1.15;
  return Math.round(Math.min(52, Math.max(8, raw)));
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

/**
 * 只渲染封面 + 两条侧边的平面书。
 *
 * 之前用六个 3D 面拼一本厚书，WebView2 在背面剔除、阴影和遮罩共同作用时会
 * 裁切、上下翻面，而且每本书都要多画四层。这里改成一张平面封面，侧面用两条
 * 跟角度收放的纸边来表现厚度；视觉上仍是书，合成成本却接近一张图片。
 */
const SLOT_VISIBLE = 3.2;

interface BookObjectProps {
  book: BookSummary;
  coverUrl?: string;
  className?: string;
  /** 只有焦点书需要六个 3D 面；两侧书用单张平面封面，少画五层。 */
  detail?: boolean;
}

export const BookObject = memo(function BookObject({
  book,
  coverUrl,
  className = "",
  detail = true,
}: BookObjectProps) {
  const depth = spineDepth(book.words);
  const template = resolveCoverTemplate(book.coverStyle, book.title);
  const custom = Boolean(coverUrl);
  // 自定义封面没有模板可借书脊色，默认给一条暖棕皮革脊，避免整条发黑。
  const spine = book.spineColor || (custom ? "#6d4a33" : template.spine);
  const thin = depth < 12;

  const style = {
    "--book-w": "var(--stage-book-w, 234px)",
    "--book-h": "var(--stage-book-h, 336px)",
    "--book-depth": `${depth}px`,
    "--book-edge": `${Math.min(18, Math.max(8, Math.round(depth * 0.55)))}px`,
    "--spine-color": spine,
    "--cover-foil": template.ink,
  } as CSSProperties;

  return (
    <div
      className={`book3d flat-book ${custom ? "custom-cover" : "default-cover"}${thin ? " thin-book" : ""}${
        detail ? "" : " book-simple"
      } ${className}`.trim()}
      style={style}
    >
      <span className="bc-shadow" aria-hidden="true" />
      <div className="bc-face">
        <NovelCover
          title={book.title}
          author={book.author}
          coverUrl={coverUrl}
          template={book.coverStyle}
          className="bc-cover"
          loading={detail ? "eager" : "lazy"}
        />
        <span className="bc-sheen" aria-hidden="true" />
      </div>
      {detail && (
        <>
          <span className="bc-back" aria-hidden="true" />
          <span className="bc-top" aria-hidden="true" />
          <span className="bc-bottom" aria-hidden="true" />
          <span className="bc-spine" aria-hidden="true">
            <i className="bc-spine-title">{book.title}</i>
          </span>
          <span className="bc-pages" aria-hidden="true" />
        </>
      )}
    </div>
  );
});

interface BookStageProps {
  books: BookSummary[];
  covers: Record<string, string>;
  initialPath?: string;
  originRect?: DOMRect | null;
  onClose: () => void;
  onEnter: (book: BookSummary) => void;
  /** 长按书脊 / 点「更多」时交给外层走删除确认。 */
  onDeleteBook?: (book: BookSummary) => void;
}

interface FlightState {
  phase: "in" | "out";
  rect: DOMRect;
}

interface DragState {
  x: number;
  startPos: number;
  active: boolean;
  moved: boolean;
  captured: boolean;
  pointerId: number;
  lastX: number;
  lastT: number;
  vx: number;
}

function coverFor(book: BookSummary, covers: Record<string, string>): string | undefined {
  if (book.coverMode === "default") return undefined;
  return covers[book.path];
}

export function BookStage({ books, covers, initialPath, originRect, onClose, onEnter, onDeleteBook }: BookStageProps) {
  const initial = Math.max(
    0,
    books.findIndex((b) => b.path === initialPath),
  );
  const count = books.length;
  const maxPos = Math.max(0, count - 1);
  const [focus, setFocus] = useState(initial);
  const [detailFocus, setDetailFocus] = useState(initial);
  const [closing, setClosing] = useState(false);
  const [entering, setEntering] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [lite, setLite] = useState(false);
  // 长按书脊 / 点「更多」出的操作面板（手机上是贴底面板，电脑上是浮层菜单）
  const [bookMenu, setBookMenu] = useState<{ x: number; y: number; book: BookSummary } | null>(null);
  const pressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
  const menuSuppress = useRef(false);
  const [flight, setFlight] = useState<FlightState | null>(
    originRect ? { phase: "in", rect: originRect } : null,
  );
  const dotCount = Math.min(count, 7);
  const dotStart = count <= 7 ? 0 : Math.max(0, Math.min(focus - 3, count - 7));
  const dots = books.slice(dotStart, dotStart + dotCount);

  const focusRef = useRef(initial);
  const posRef = useRef(initial);
  const targetRef = useRef(initial);
  const velRef = useRef(0);
  const tiltRef = useRef(new Map<number, { x: number; y: number }>());
  const slotRefs = useRef(new Map<number, HTMLDivElement>());
  const tiltEls = useRef(new Map<number, HTMLDivElement>());
  const slotPaint = useRef(new Map<number, { transform: string; opacity: string; zIndex: string; pointerEvents: string }>());
  const tiltPaint = useRef(new Map<number, string>());
  const flowRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const flightRef = useRef<HTMLDivElement | null>(null);
  const sizeRef = useRef({ w: 0, h: 0 });
  const pointerRef = useRef({ x: 0, y: 0, active: false });
  const finePointerRef = useRef(false);
  const dragRef = useRef<DragState | null>(null);
  const suppressClick = useRef(false);
  const rafRef = useRef(0);
  const lastTs = useRef(0);
  const wheelIdle = useRef(0);
  const revealedRef = useRef(false);
  const revealedAt = useRef(0);
  const enteringRef = useRef(false);
  const enterRef = useRef<() => void>(() => undefined);
  const liteRef = useRef(false);
  const frameCost = useRef({ frames: 0, total: 0 });
  const detailFocusRef = useRef(initial);

  const focused = books[focus];

  /** 长按书脊 520ms 出操作面板；移动超过 10px 当作翻书拖拽，不算长按。 */
  const longPress = (book: BookSummary) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === "mouse") return;
      if (pressRef.current) window.clearTimeout(pressRef.current.timer);
      const x = e.clientX;
      const y = e.clientY;
      const timer = window.setTimeout(() => {
        pressRef.current = null;
        menuSuppress.current = true;
        window.setTimeout(() => {
          menuSuppress.current = false;
        }, 500);
        try {
          navigator.vibrate?.(12);
        } catch {
          /* 没有震动马达就算了 */
        }
        setBookMenu({ x, y, book });
      }, 520);
      pressRef.current = { timer, x, y };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const st = pressRef.current;
      if (!st) return;
      if (Math.hypot(e.clientX - st.x, e.clientY - st.y) > 10) {
        window.clearTimeout(st.timer);
        pressRef.current = null;
      }
    },
    onPointerUp: () => {
      const st = pressRef.current;
      if (st) {
        window.clearTimeout(st.timer);
        pressRef.current = null;
      }
    },
    onPointerCancel: () => {
      const st = pressRef.current;
      if (st) {
        window.clearTimeout(st.timer);
        pressRef.current = null;
      }
    },
    onPointerLeave: () => {
      const st = pressRef.current;
      if (st) {
        window.clearTimeout(st.timer);
        pressRef.current = null;
      }
    },
  });

  const menuItems = (book: BookSummary): MenuItem[] => [
    { label: t("打开这本书"), icon: "book", onClick: () => onEnter(book) },
    { label: t("删除这本书"), icon: "trash", danger: true, onClick: () => onDeleteBook?.(book) },
  ];
  const visible = useMemo(() => {
    const side = lite ? 2 : 3;
    const from = Math.max(0, focus - side);
    const to = Math.min(count, focus + side + 1);
    return books.slice(from, to).map((b, idx) => ({ b, i: from + idx }));
  }, [books, count, focus, lite]);

  /**
   * 一帧内只改 DOM 的 transform/opacity，不让 React 跟着滚动重渲染。
   * 侧面书保持竖立，只有最前面的焦点书跟随鼠标；这是 Apple Music 式
   * Cover Flow 的手感，也把每帧要写的属性压到最低。
   */
  const paint = useCallback(() => {
    const flow = flowRef.current;
    if (!flow || !count || enteringRef.current) return false;
    const w = sizeRef.current.w || flow.clientWidth || 1360;
    const h = sizeRef.current.h || flow.clientHeight || 336;
    const p = posRef.current;
    const now = performance.now();
    const since = revealedAt.current;
    const active = pointerRef.current.active;
    const px = pointerRef.current.x;
    const py = pointerRef.current.y;
    const spacing = w < 900 ? 150 : w < 1200 ? 168 : Math.min(196, Math.max(176, w * 0.122));
    const focusNow = focusRef.current;
    const vw = window.innerWidth || w;
    const vh = window.innerHeight || h;
    let tiltMoving = false;
    const slotVisible = liteRef.current ? 2.4 : SLOT_VISIBLE;

    // 只遍历当前挂着的 4–7 个槽，不再按整座书库的册数空跑。
    for (const [i, slot] of slotRefs.current) {
      const off = i - p;
      const abs = Math.abs(off);
      const last = slotPaint.current.get(i) ?? {
        transform: "",
        opacity: "",
        zIndex: "",
        pointerEvents: "",
      };

      if (abs > slotVisible) {
        if (last.opacity !== "0") {
          slot.style.opacity = "0";
          last.opacity = "0";
        }
        if (last.pointerEvents !== "none") {
          slot.style.pointerEvents = "none";
          last.pointerEvents = "none";
        }
        slotPaint.current.set(i, last);
        continue;
      }

      /* 远处的书向焦点收拢并压住转角，像 Cover Flow 一样层层叠在后面；
         不是排成一条等距直线。 */
      const distance =
        abs <= 1 ? abs * spacing : spacing + Math.max(0, abs - 1) * (spacing * 0.72);
      const x = Math.sign(off) * distance;
      const y = Math.min(8, abs * 2);
      const z = -abs * 108;
      const rot = clamp(-off * 46, -68, 68);
      const scale = 1 / (1 + abs * 0.16);
      const transform = `translate(-50%, -50%) translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, ${z.toFixed(2)}px) rotateY(${rot.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
      if (last.transform !== transform) {
        slot.style.transform = transform;
        last.transform = transform;
      }

      const zIndex = String(i === focusNow ? 74 : 70 - Math.round(abs * 8));
      if (last.zIndex !== zIndex) {
        slot.style.zIndex = zIndex;
        last.zIndex = zIndex;
      }

      const pointerEvents = revealedRef.current && abs < 2.6 ? "auto" : "none";
      if (last.pointerEvents !== pointerEvents) {
        slot.style.pointerEvents = pointerEvents;
        last.pointerEvents = pointerEvents;
      }

      let opacity = 1 - Math.min(0.58, abs * 0.11);
      if (revealedRef.current) {
        const wait = 90 + abs * 70;
        const k = clamp((now - since - wait) / 380, 0, 1);
        opacity *= 1 - Math.pow(1 - k, 3);
      } else {
        opacity = 0;
      }
      const opacityText = opacity.toFixed(3);
      if (last.opacity !== opacityText) {
        slot.style.opacity = opacityText;
        last.opacity = opacityText;
      }
      slotPaint.current.set(i, last);

      const tilt = tiltEls.current.get(i);
      if (!tilt) continue;

      // lite 模式不再给焦点书做逐帧倾斜，省掉一层 preserve-3d 的样式重算。
      if (liteRef.current || i !== focusNow) {
        const identity = "rotateX(0deg) rotateY(0deg)";
        if (tiltPaint.current.get(i) !== identity) {
          tilt.style.transform = identity;
          tiltPaint.current.set(i, identity);
        }
        if (tilt.dataset.side) {
          tilt.dataset.side = "";
          tilt.classList.remove("spine-on", "pages-on");
        }
        continue;
      }

      // 跟手基准必须是整个视口的正中心，而不是这本书自己的矩形中心。
      // 否则鼠标在屏幕正中时，书会按“偏下”的方向继续仰，永远回不到正面。
      const nx = clamp((px - vw / 2) / Math.max(230, vw * 0.25), -1.15, 1.15);
      // 上下方向与鼠标一致：鼠标在上，书的上沿向观察者抬起。
      const ny = clamp((py - vh / 2) / Math.max(150, vh * 0.38), -1.15, 1.15);
      // 中心点就是正面：鼠标回到屏幕中心时，封面必须朝前，不能残留固定侧角。
      const targetX = active ? clamp(-ny * 7.2, -9, 9) : 0;
      const targetY = active ? clamp(nx * 8.4, -12, 12) : 0;
      const cur = tiltRef.current.get(i) ?? { x: 0, y: 0 };
      const ease = 1 - Math.pow(0.8, 1.15);
      cur.x += (targetX - cur.x) * ease;
      cur.y += (targetY - cur.y) * ease;
      if (Math.abs(targetX - cur.x) > 0.035 || Math.abs(targetY - cur.y) > 0.035) tiltMoving = true;
      tiltRef.current.set(i, cur);

      const tiltTransform = `rotateX(${cur.x.toFixed(2)}deg) rotateY(${cur.y.toFixed(2)}deg)`;
      if (tiltPaint.current.get(i) !== tiltTransform) {
        tilt.style.transform = tiltTransform;
        tiltPaint.current.set(i, tiltTransform);
      }

      /* 总角度决定哪一条纸边朝向观察者；两条边互斥，避免同时贴在封面上。 */
      const totalY = rot + cur.y;
      const pageK = Math.min(1, Math.abs(Math.sin((totalY * Math.PI) / 180)));
      tilt.style.setProperty("--page-k", pageK.toFixed(3));
      const side = totalY > 3 ? "spine" : totalY < -3 ? "pages" : "";
      if (tilt.dataset.side !== side) {
        tilt.dataset.side = side;
        tilt.classList.toggle("spine-on", side === "spine");
        tilt.classList.toggle("pages-on", side === "pages");
      }
    }

    return tiltMoving;
  }, [count, maxPos]);

  const kick = useCallback(() => {
    if (rafRef.current) return;
    const tick = (ts: number) => {
      if (enteringRef.current) {
        rafRef.current = 0;
        lastTs.current = 0;
        return;
      }
      const last = lastTs.current || ts - 16.67;
      lastTs.current = ts;
      const raw = ts - last;
      const dt = clamp(raw / 16.67, 0.25, 3);

      // 自适应降级：连续一帧一帧地量真实耗时。低于约 50fps 时自动切 lite：
      // 少挂两本书、关掉焦点书逐帧倾斜和 3D 厚边，保住滑动时不掉帧。
      if (!liteRef.current && raw > 0 && raw < 80 && ts > revealedAt.current + 1200) {
        frameCost.current.frames += 1;
        frameCost.current.total += raw;
        if (frameCost.current.frames >= 42) {
          const avg = frameCost.current.total / frameCost.current.frames;
          frameCost.current.frames = 0;
          frameCost.current.total = 0;
          if (avg > 19.5) {
            liteRef.current = true;
            setLite(true);
          }
        }
      }
      const target = targetRef.current;
      const dx = target - posRef.current;
      // 手指按住时跟手要快，松手后再回到原来的柔和弹簧。
      velRef.current += dx * (dragRef.current?.active ? 0.27 : 0.1) * dt;
      velRef.current *= Math.pow(0.72, dt);
      posRef.current += velRef.current * dt;
      if (posRef.current < 0) {
        posRef.current = 0;
        velRef.current *= 0.7;
      } else if (posRef.current > maxPos) {
        posRef.current = maxPos;
        velRef.current *= 0.7;
      }
      const nearest = Math.round(posRef.current);
      if (nearest !== focusRef.current && nearest >= 0 && nearest <= maxPos) {
        focusRef.current = nearest;
        setFocus(nearest);
      }
      const tiltMoving = paint();
      const moving =
        Math.abs(targetRef.current - posRef.current) > 0.0016 || Math.abs(velRef.current) > 0.0016;
      const revealing = ts < revealedAt.current + 1050;
      if (moving || tiltMoving || revealing) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        posRef.current = targetRef.current;
        paint();
        // 3D 厚边只在停下来的那本书上挂一次。滚动途中不再一本书一本书地
        // 卸 5 个面、再装 5 个面，避免每次越过书脊都触发一轮 DOM 重建。
        if (detailFocusRef.current !== focusRef.current) {
          detailFocusRef.current = focusRef.current;
          setDetailFocus(focusRef.current);
        }
        rafRef.current = 0;
        lastTs.current = 0;
      }
    };
    lastTs.current = 0;
    rafRef.current = requestAnimationFrame(tick);
  }, [maxPos, paint]);

  const glideTo = useCallback(
    (idx: number) => {
      targetRef.current = clamp(idx, 0, maxPos);
      kick();
    },
    [kick, maxPos],
  );

  // 只有带悬浮能力的精细指针（鼠标/触控板）才做跟随倾斜。
  // 手机、平板、小窗触控都没有“鼠标位置”这个概念，封面保持正面。
  useEffect(() => {
    const mq = window.matchMedia("(hover: hover) and (pointer: fine)");
    // 部分安卓 WebView 会把触屏误报成 fine pointer；手机系统本身没有鼠标，
    // 这里再用 UA 兜一层，保证手机上封面永远正对屏幕。
    const isPhone = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
    const sync = () => {
      finePointerRef.current = mq.matches && !isPhone;
      if (!finePointerRef.current) {
        pointerRef.current.active = false;
        kick();
      }
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [kick]);

  const jumpTo = useCallback(
    (idx: number) => {
      const next = clamp(idx, 0, maxPos);
      targetRef.current = next;
      posRef.current = next;
      velRef.current = 0;
      focusRef.current = next;
      setFocus(next);
      detailFocusRef.current = next;
      setDetailFocus(next);
      paint();
      kick();
    },
    [kick, maxPos, paint],
  );

  const requestClose = useCallback(() => {
    if (closing || entering) return;
    if (!originRect) {
      onClose();
      return;
    }
    const bookEl = flowRef.current?.querySelector<HTMLElement>(".book-slot.is-focus .book3d");
    if (!bookEl) {
      onClose();
      return;
    }
    setClosing(true);
    setFlight({ phase: "out", rect: bookEl.getBoundingClientRect() });
  }, [closing, entering, onClose, originRect]);

  // 原生滚轮监听：React 的 onWheel 在部分 WebView 下会被动化，这里显式 preventDefault。
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (closing || entering) return;
      e.preventDefault();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!delta) return;
      const mult = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const step = clamp((delta * mult) / 140, -2.2, 2.2);
      targetRef.current = clamp(targetRef.current + step, 0, maxPos);
      window.clearTimeout(wheelIdle.current);
      wheelIdle.current = window.setTimeout(() => {
        targetRef.current = clamp(Math.round(targetRef.current), 0, maxPos);
        kick();
      }, 145);
      kick();
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [closing, entering, kick, maxPos]);

  useEffect(() => {
    const onResize = () => {
      const flow = flowRef.current;
      if (!flow || enteringRef.current) return;
      sizeRef.current = { w: flow.clientWidth, h: flow.clientHeight };
      paint();
      kick();
    };
    const flow = flowRef.current;
    if (flow) sizeRef.current = { w: flow.clientWidth, h: flow.clientHeight };
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    if (flow && ro) ro.observe(flow);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
    };
  }, [kick, paint]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        requestClose();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (!enteringRef.current) {
          targetRef.current = clamp(targetRef.current - 1, 0, maxPos);
          kick();
        }
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (!enteringRef.current) {
          targetRef.current = clamp(targetRef.current + 1, 0, maxPos);
          kick();
        }
      } else if (e.key === "Enter" && focused && !entering && !closing && revealed) {
        e.preventDefault();
        enterRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closing, entering, focused, kick, maxPos, requestClose, revealed]);

  // 首次进入：从工作台那张 2D 封面所在矩形飞到 3D 书的位置，落位后再显影。
  useLayoutEffect(() => {
    if (!flight || !flightRef.current) return;
    const flow = flowRef.current;
    if (flow) sizeRef.current = { w: flow.clientWidth, h: flow.clientHeight };
    paint();
    let target: DOMRect | null = null;
    if (flight.phase === "in") {
      const slot = flowRef.current?.querySelector<HTMLElement>(".book-slot.is-focus .book3d");
      target = slot?.getBoundingClientRect() ?? null;
    } else {
      target = originRect ?? null;
    }
    if (!target) {
      if (flight.phase === "in") setFlight(null);
      else onClose();
      return;
    }
    const from = flight.rect;
    const dx = target.left - from.left;
    const dy = target.top - from.top;
    const sx = target.width / Math.max(1, from.width);
    const sy = target.height / Math.max(1, from.height);
    const el = flightRef.current;
    const anim = el.animate(
      [
        { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
        { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`, opacity: 1 },
      ],
      {
        duration: flight.phase === "in" ? 520 : 440,
        easing: "cubic-bezier(0.22, 0.8, 0.24, 1)",
        fill: "forwards",
      },
    );
    anim.onfinish = () => {
      if (flight.phase === "in") {
        revealedRef.current = true;
        revealedAt.current = performance.now();
        setRevealed(true);
        window.setTimeout(() => setFlight(null), 120);
        kick();
      } else {
        onClose();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flight?.phase]);

  useEffect(() => {
    if (revealed || flight || closing) return;
    revealedRef.current = true;
    revealedAt.current = performance.now();
    setRevealed(true);
    kick();
  }, [closing, flight, kick, revealed]);

  useEffect(() => {
    if (flight?.phase !== "in") return;
    const id = window.setTimeout(() => {
      revealedRef.current = true;
      revealedAt.current = performance.now();
      setRevealed(true);
      window.setTimeout(() => setFlight(null), 120);
      kick();
    }, 860);
    return () => window.clearTimeout(id);
  }, [flight?.phase, kick]);

  // 舞台尺寸量好后再画第一帧，避免飞行目标落在未布局的位置。
  // 注意不要跟随 visible 变化同步重绘：切书时的 React 渲染已经够重，
  // 新加的侧面书让正在跑的 RAF 下一帧接上即可，避免每次聚焦都强制同步布局。
  useLayoutEffect(() => {
    const flow = flowRef.current;
    if (flow) sizeRef.current = { w: flow.clientWidth, h: flow.clientHeight };
    paint();
    kick();
  }, [paint, kick]);

  useEffect(() => {
    document.body.classList.add("stage-live");
    const onVisibility = () => {
      if (document.hidden && rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.body.classList.remove("stage-live");
      document.removeEventListener("visibilitychange", onVisibility);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      window.clearTimeout(wheelIdle.current);
    };
  }, []);

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (closing || entering) return;
    const flow = flowRef.current;
    if (!flow) return;
    if (finePointerRef.current) {
      pointerRef.current = { x: e.clientX, y: e.clientY, active: true };
    } else if (pointerRef.current.active) {
      pointerRef.current.active = false;
    }
    const drag = dragRef.current;
    if (drag?.active) {
      const now = performance.now();
      const dt = Math.max(4, now - drag.lastT);
      const inst = (e.clientX - drag.lastX) / dt;
      drag.vx = drag.vx * 0.55 + inst * 0.45;
      drag.lastX = e.clientX;
      drag.lastT = now;
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 6) {
        drag.moved = true;
        if (!drag.captured) {
          drag.captured = true;
          try {
            flow.setPointerCapture(drag.pointerId);
          } catch {
            /* 指针捕获失败时仍然可以在舞台内拖动 */
          }
        }
      }
      targetRef.current = clamp(drag.startPos - dx / 196, 0, maxPos);
    }
    kick();
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || entering || closing) return;
    velRef.current = 0;
    dragRef.current = {
      x: e.clientX,
      startPos: posRef.current,
      active: true,
      moved: false,
      captured: false,
      pointerId: e.pointerId,
      lastX: e.clientX,
      lastT: performance.now(),
      vx: 0,
    };
  };

  const endDrag = () => {
    const drag = dragRef.current;
    if (!drag?.active) return;
    dragRef.current = null;
    if (drag.captured) flowRef.current?.releasePointerCapture?.(drag.pointerId);
    if (drag.moved) {
      suppressClick.current = true;
      /*
       * 松手后的惯性：以手指真实速度做投影，并允许一次连续滑过 4 本半，
       * 慢拖仍然只吸最近一本；停顿超过 90ms 再松手不算甩动。
       */
      const idle = performance.now() - drag.lastT;
      const vx = idle > 90 ? 0 : drag.vx * Math.exp(-idle / 140);
      const glide = clamp((-vx * 260) / 196, -4.5, 4.5);
      targetRef.current = clamp(Math.round(targetRef.current + glide), 0, maxPos);
      if (Math.abs(vx) > 0.06) {
        velRef.current = clamp((-vx * 16.67) / 196, -0.55, 0.55);
      }
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 240);
      kick();
    }
  };

  const resetTilt = () => {
    pointerRef.current.active = false;
    kick();
  };

  useEffect(() => {
    const up = () => endDrag();
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * 点击封面不是直接切页面：先把当前这枚被倾斜、被转到一边的封面转正，
   * 再用同一份封面素材向观察者推近，随后页面从它后面展开。
   */
  const enter = useCallback(() => {
    if (!focused || enteringRef.current || closing) return;
    const slot = slotRefs.current.get(focusRef.current);
    const el = slot?.querySelector<HTMLElement>(".book3d");
    if (!slot || !el) return;

    const rect = el.getBoundingClientRect();
    const state = tiltRef.current.get(focusRef.current) ?? { x: 0, y: 0 };
    const rot = 0; // 焦点位置的槽位转角为 0，倾斜来自 tilt 层
    const bw = el.offsetWidth || 234;
    const bh = el.offsetHeight || 336;
    const totalY = rot + state.y;

    enteringRef.current = true;
    setEntering(true);

    const ghost = document.createElement("div");
    ghost.className = "book-enter-ghost";
    ghost.style.width = `${bw}px`;
    ghost.style.height = `${bh}px`;
    ghost.style.left = `${rect.left + rect.width / 2}px`;
    ghost.style.top = `${rect.top + rect.height / 2}px`;

    const clone = el.cloneNode(true) as HTMLElement;
    clone.style.width = `${bw}px`;
    clone.style.height = `${bh}px`;
    clone.style.setProperty("--page-k", Math.min(1, Math.abs(Math.sin((totalY * Math.PI) / 180))).toFixed(3));
    clone.classList.toggle("spine-on", totalY > 3);
    clone.classList.toggle("pages-on", totalY < -3);
    ghost.appendChild(clone);
    document.body.appendChild(ghost);

    const sx = clamp(rect.width / Math.max(1, bw), 0.74, 1.18);
    const cx = window.innerWidth / 2 - (rect.left + rect.width / 2);
    const cy = window.innerHeight * 0.5 - (rect.top + rect.height / 2);
    const anim = ghost.animate(
      [
        {
          transform: `translate(-50%, -50%) rotateX(${state.x.toFixed(2)}deg) rotateY(${totalY.toFixed(2)}deg) scale(${sx.toFixed(3)})`,
          opacity: 1,
          offset: 0,
          easing: "cubic-bezier(0.22, 0.61, 0.36, 1)",
        },
        {
          transform: `translate(-50%, -50%) translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) rotateX(0deg) rotateY(0deg) scale(1.08)`,
          opacity: 1,
          offset: 0.36,
        },
        {
          transform: `translate(-50%, -50%) translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) rotateX(0deg) rotateY(0deg) scale(1.08)`,
          opacity: 1,
          offset: 0.68,
        },
        {
          transform: `translate(-50%, -50%) translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) rotateX(0deg) rotateY(0deg) scale(1.34)`,
          opacity: 0,
          offset: 1,
          easing: "cubic-bezier(0.55, 0.06, 0.68, 0.19)",
        },
      ],
      { duration: 720, easing: "linear", fill: "forwards" },
    );

    window.setTimeout(() => onEnter(focused), 280);
    window.setTimeout(() => {
      anim.cancel();
      ghost.remove();
    }, 900);
  }, [closing, focused, onEnter]);
  enterRef.current = enter;

  /* 手机端不再使用 3D Cover Flow：整页改成平面书架，封面、封面卡和文字
     全部保持 2D，不做透视与倾斜；点选中卡再点一次即可进入。 */
  const phone = typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches;
  if (phone) {
    const openBook = (index: number) => {
      if (enteringRef.current || closing) return;
      if (index !== focusRef.current) {
        setFocus(index);
        focusRef.current = index;
        return;
      }
      enteringRef.current = true;
      setEntering(true);
      window.setTimeout(() => onEnter(books[index]), 240);
    };
    return (
      <div
        ref={stageRef}
        className={`book-focus is-phone${entering ? " entering" : ""}${closing ? " closing" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={t("书架")}
      >
        <div className="book-focus-top">
          <div className="book-focus-brand">
            <span>{t("书架")}</span>
            <em>
              {books.length} {t("本")}
            </em>
          </div>
          <button className="icon-btn" onClick={requestClose} title={t("返回工作台")}>
            <Icon name="close" size={17} />
          </button>
        </div>

        <div className="book2d-scroll">
          <div className={`book2d-grid${books.length === 1 ? " is-single" : ""}`}>
            {books.map((b, i) => (
              <button
                key={b.path}
                type="button"
                className={`book2d-card${i === focus ? " is-focus" : ""}`}
                style={{ animationDelay: `${Math.min(i, 10) * 24}ms` }}
                onClick={() => {
                  if (menuSuppress.current) return;
                  openBook(i);
                }}
                {...longPress(b)}
              >
                <span className="book2d-cover">
                  <NovelCover
                    title={b.title}
                    author={b.author}
                    coverUrl={coverFor(b, covers)}
                    template={b.coverStyle}
                    loading={i < 6 ? "eager" : "lazy"}
                  />
                </span>
                <span className="book2d-title">{b.title}</span>
                <span className="book2d-meta">
                  {b.kind === "comic"
                    ? `${b.chapterCount} ${t("话")} · ${b.comicPages ?? 0} ${t("页")}`
                    : `${b.chapterCount} ${t("章")} · ${fmtWords(b.words)} ${t("字")}`}
                </span>
              </button>
            ))}
          </div>
        </div>

        {focused && (
          <div className="book2d-detail">
            <div className="book2d-detail-text">
              <strong>{focused.title}</strong>
              <span>
                {focused.author || t("佚名")} ·{" "}
                {focused.kind === "comic"
                  ? `${focused.chapterCount} ${t("话")} · ${focused.comicPages ?? 0} ${t("页")}`
                  : `${focused.chapterCount} ${t("章")} · ${fmtWords(focused.words)} ${t("字")}`}
              </span>
            </div>
            <div className="book2d-detail-actions">
              <button
                className="icon-btn book2d-more"
                type="button"
                title={t("更多")}
                aria-label={t("更多")}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setBookMenu({ x: r.left, y: r.top, book: focused });
                }}
              >
                <Icon name="more" size={16} />
              </button>
              <button className="btn btn-primary book2d-enter" onClick={() => openBook(focus)} disabled={entering}>
                {t("进入这本书")}
                <Icon name="arrow" size={14} />
              </button>
            </div>
          </div>
        )}
        {bookMenu && (
          <ContextMenu
            x={bookMenu.x}
            y={bookMenu.y}
            items={menuItems(bookMenu.book)}
            onClose={() => setBookMenu(null)}
          />
        )}
      </div>
    );
  }

  return (
    <div
      ref={stageRef}
      className={`book-focus${entering ? " entering" : ""}${closing ? " closing" : ""}${revealed ? "" : " is-revealing"}${lite ? " is-lite" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={t("书架")}
      onPointerLeave={resetTilt}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div className="book-focus-top">
        <div className="book-focus-brand">
          <span>{t("书架")}</span>
          <em>
            {books.length} {t("本")}
          </em>
        </div>
        <span className="book-focus-welcome">{t("拖拽、滚轮或方向键切换；再点一次封面进入写作")}</span>
        <button className="icon-btn" onClick={requestClose} title={t("返回工作台")}>
          <Icon name="close" size={17} />
        </button>
      </div>

      <div
        className="book-stage-body"
        onPointerMove={onPointerMove}
        onPointerLeave={resetTilt}
      >
        <div className="book-stage-floor" aria-hidden="true" />
        {count > 1 && (
          <button
            className="book-step is-prev"
            type="button"
            disabled={focus <= 0}
            onClick={() => glideTo(focusRef.current - 1)}
            aria-label={t("上一本")}
            title={t("上一本")}
          >
            <Icon name="arrow" size={16} />
          </button>
        )}

        <div
          ref={flowRef}
          className="book-flow"
          onPointerDown={onPointerDown}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          {visible.map(({ b, i }) => {
            const isFocus = i === focus;
            return (
              <div
                key={b.path}
                ref={(el) => {
                  if (el) slotRefs.current.set(i, el);
                  else {
                    slotRefs.current.delete(i);
                    slotPaint.current.delete(i);
                  }
                }}
                data-stage-book={i}
                className={`book-slot${isFocus ? " is-focus" : ""}`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setBookMenu({ x: e.clientX, y: e.clientY, book: b });
                }}
                {...longPress(b)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (menuSuppress.current) return;
                  if (suppressClick.current) {
                    suppressClick.current = false;
                    return;
                  }
                  if (enteringRef.current || closing) return;
                  if (i === focusRef.current) void enter();
                  else glideTo(i);
                }}
              >
                <div
                  ref={(el) => {
                    if (el) tiltEls.current.set(i, el);
                    else {
                      tiltEls.current.delete(i);
                      tiltPaint.current.delete(i);
                    }
                  }}
                  className="book-tilt"
                >
                  <BookObject book={b} coverUrl={coverFor(b, covers)} detail={i === detailFocus} />
                </div>
              </div>
            );
          })}
        </div>

        {count > 1 && (
          <button
            className="book-step is-next"
            type="button"
            disabled={focus >= maxPos}
            onClick={() => glideTo(focusRef.current + 1)}
            aria-label={t("下一本")}
            title={t("下一本")}
          >
            <Icon name="arrow" size={16} />
          </button>
        )}

        {focused && (
          <div className="book-focus-info">
            <h2>{focused.title}</h2>
            <p>
              {focused.author || t("佚名")} ·{" "}
              {focused.kind === "comic"
                ? `${focused.chapterCount} ${t("话")} · ${focused.comicPages ?? 0} ${t("页")} · ${focused.comicPanels ?? 0} ${t("格")}`
                : `${focused.chapterCount} ${t("章")} · ${fmtWords(focused.words)} ${t("字")}`}
            </p>
            <div className="book-focus-meta">
              <span>
                {t("书脊厚度")} {spineDepth(focused.kind === "comic" ? (focused.comicPages ?? 0) * 400 : focused.words)}px
              </span>
              <span>
                {t("最近更新")} {new Date(focused.updatedAt).toLocaleDateString("zh-CN")}
              </span>
            </div>
          <div className="book-focus-info-actions">
            <button
              className="icon-btn book-focus-more"
              type="button"
              title={t("更多")}
              aria-label={t("更多")}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setBookMenu({ x: r.left, y: r.bottom + 6, book: focused });
              }}
            >
              <Icon name="more" size={16} />
            </button>
            <button
              className="btn btn-primary book-focus-enter"
              onClick={() => void enter()}
              disabled={entering}
            >
              {t("进入这本书")}
              <Icon name="arrow" size={14} />
            </button>
          </div>
          </div>
        )}
      </div>

      <div className="book-focus-dots" aria-label={t("书架")}>
        {dots.map((b, i) => {
          const index = dotStart + i;
          return (
            <button
              key={b.path}
              type="button"
              className={index === focus ? "on" : ""}
              onClick={() => jumpTo(index)}
              aria-label={b.title}
              aria-current={index === focus ? "true" : undefined}
              title={b.title}
            />
          );
        })}
      </div>

      {flight && focused && (
        <div
          ref={flightRef}
          className="book-flight-cover"
          style={{
            left: flight.rect.left,
            top: flight.rect.top,
            width: flight.rect.width,
            height: flight.rect.height,
          }}
          aria-hidden="true"
        >
          <NovelCover
            title={focused.title}
            author={focused.author}
            coverUrl={coverFor(focused, covers)}
            template={focused.coverStyle}
            loading="eager"
          />
        </div>
      )}
      {bookMenu && (
        <ContextMenu
          x={bookMenu.x}
          y={bookMenu.y}
          items={menuItems(bookMenu.book)}
          onClose={() => setBookMenu(null)}
        />
      )}
    </div>
  );
}
