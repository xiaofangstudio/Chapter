import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BookMeta, Chapter, Outline } from "../types";
import { fmtWords } from "../lib/text";
import { fmtDateTime, t } from "../lib/i18n";
import { chapterDisplayNames } from "../lib/numbering";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { Icon } from "./Icon";
import { Logo } from "./Logo";
import { NovelCover } from "./NovelCover";

interface Props {
  meta: BookMeta;
  outline: Outline;
  coverUrl?: string;
  activeId: string | null;
  theme: "light" | "dark";
  comicPages?: number;
  comicPanels?: number;
  comicBalloons?: number;
  onBack: () => void;
  onSelectChapter: (id: string) => void;
  onBookSettings: () => void;
  onMatter: () => void;
  onPickCover: () => void;
  onToggleTheme: () => void;
  onSettings: () => void;
  onTools?: () => void;
  onAddVolume: () => void;
  onAddChapter?: (volumeId: string) => void;
  onRenameChapter?: (id: string) => void;
  onDeleteChapter?: (id: string) => void;
  onMoveChapter?: (id: string, toVolumeId: string, beforeId: string | null) => void;
  onRenameVolume?: (id: string) => void;
  onDeleteVolume?: (id: string) => void;
  onMoveVolume?: (fromId: string, toId: string) => void;
  // 书籍级删除：入口在"更多"面板与作品资料页，真正的二次确认由外层弹窗负责
  onDeleteBook?: () => void;
}

export function BookIntroPage(props: Props) {
  const { meta, outline, coverUrl, activeId, theme } = props;
  const flat = useMemo(
    () => outline.volumes.flatMap((v) => v.chapters.map((c) => ({ ...c, volumeId: v.id }))),
    [outline],
  );
  const total = useMemo(() => flat.reduce((n, c) => n + (c.words ?? 0), 0), [flat]);
  const chapterNames = useMemo(() => chapterDisplayNames(outline), [outline]);
  const indexedFlat = useMemo(() => {
    const rows: { ch: Chapter; volumeId: string; volumeTitle: string; volumeNo: number; no: number; localNo: number }[] = [];
    let no = 0;
    outline.volumes.forEach((vol, vi) => {
      vol.chapters.forEach((ch, ci) => {
        no += 1;
        rows.push({
          ch,
          volumeId: vol.id,
          volumeTitle: vol.title || `${t("第")}${vi + 1}${t("卷")}`,
          volumeNo: vi + 1,
          no,
          localNo: ci + 1,
        });
      });
    });
    return rows;
  }, [outline]);
  const comic = meta.kind === "comic";
  const volumeOfActive =
    outline.volumes.find((v) => v.chapters.some((c) => c.id === activeId))?.id ??
    outline.volumes[0]?.id ??
    null;
  const [openVolume, setOpenVolume] = useState<string | null>(volumeOfActive);
  const [mobileTab, setMobileTab] = useState<"chapters" | "info">("chapters");
  // 手机默认只看当前所在的那一卷；分卷面板不再把全部卷和章节数堆在一个原生下拉里。
  const [mobileVolume, setMobileVolume] = useState<string>(volumeOfActive ?? outline.volumes[0]?.id ?? "");
  const phoneView = typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches;
  // 右下角浮动笔：在当前选中的卷里新建一章。桌面端跟随当前打开的章节所在卷。
  const fabVolumeId = phoneView
    ? mobileVolume || volumeOfActive || outline.volumes[0]?.id || null
    : volumeOfActive || outline.volumes[0]?.id || null;
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [q, setQ] = useState("");
  const [sortDesc, setSortDesc] = useState(true);
  const [moreOpen, setMoreOpen] = useState(false);
  const [chapterMenu, setChapterMenu] = useState<{
    x: number;
    y: number;
    ch: Chapter;
    volumeId: string;
  } | null>(null);
  const [volumeMenu, setVolumeMenu] = useState<{
    x: number;
    y: number;
    volumeId: string;
  } | null>(null);
  const [dragChapter, setDragChapter] = useState<{ id: string; from: string } | null>(null);
  const [dragVolume, setDragVolume] = useState<string | null>(null);
  const [dropVolume, setDropVolume] = useState<string | null>(null);
  const justDragged = useRef(false);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const [compactHead, setCompactHead] = useState(false);

  useEffect(() => {
    if (openVolume && !outline.volumes.some((v) => v.id === openVolume)) {
      setOpenVolume(outline.volumes[0]?.id ?? null);
    }
  }, [openVolume, outline.volumes]);

  const resumeId =
    (activeId && flat.some((c) => c.id === activeId) ? activeId : null) ??
    (meta.lastChapterId && flat.some((c) => c.id === meta.lastChapterId) ? meta.lastChapterId : null) ??
    flat[0]?.id ??
    null;

  useEffect(() => {
    if (!outline.volumes.some((v) => v.id === mobileVolume)) {
      setMobileVolume(outline.volumes[0]?.id ?? "");
    }
  }, [mobileVolume, outline.volumes]);

  useEffect(() => {
    const root = pageRef.current;
    if (!root) return;
    const hero = root.querySelector<HTMLElement>(".intro-hero");
    if (!hero) return;
    let timer = 0;
    const update = () => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        const top = root.getBoundingClientRect().top;
        const bar = root.querySelector<HTMLElement>(".intro-top");
        const barH = bar?.getBoundingClientRect().height ?? 52;
        setCompactHead(hero.getBoundingClientRect().bottom <= top + barH + 6);
      }, 24);
    };
    root.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      root.removeEventListener("scroll", update);
      if (timer) clearTimeout(timer);
    };
  }, []);

  const mobileRows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return indexedFlat
      .filter((row) => row.volumeId === mobileVolume)
      .filter((row) => !needle || `${chapterNames.get(row.ch.id) ?? row.ch.title} ${row.ch.summary} ${row.volumeTitle}`.toLowerCase().includes(needle))
      .sort((a, b) => (sortDesc ? b.no - a.no : a.no - b.no));
  }, [indexedFlat, mobileVolume, q, sortDesc]);

  const chapterMenuItems = (ch: Chapter, volumeId: string): MenuItem[] => {
    const targets = outline.volumes.filter((v) => v.id !== volumeId);
    const volume = outline.volumes.find((v) => v.id === volumeId);
    const siblings = volume?.chapters ?? [];
    const at = siblings.findIndex((row) => row.id === ch.id);
    const prev = at > 0 ? siblings[at - 1] : null;
    const next = at >= 0 && at < siblings.length - 1 ? siblings[at + 1] : null;
    const afterNext = next ? siblings[at + 2] ?? null : null;
    return [
      { label: t("打开这一章"), icon: "book", shortcut: "Enter", onClick: () => props.onSelectChapter(ch.id) },
      { label: t("重命名章节"), icon: "edit", onClick: () => props.onRenameChapter?.(ch.id) },
      { type: "separator" },
      {
        label: t("在本卷内移动"),
        icon: "grip",
        children: [
          {
            label: t("上移一章"),
            disabled: !prev || !props.onMoveChapter,
            onClick: () => prev && props.onMoveChapter?.(ch.id, volumeId, prev.id),
          },
          {
            label: t("下移一章"),
            disabled: !next || !props.onMoveChapter,
            onClick: () => next && props.onMoveChapter?.(ch.id, volumeId, afterNext?.id ?? null),
          },
        ],
      },
      {
        label: t("移动到其他卷"),
        icon: "folder",
        children: targets.length
          ? targets.map((v) => ({
              label: v.title || t("未命名卷"),
              onClick: () => props.onMoveChapter?.(ch.id, v.id, null),
            }))
          : [{ label: t("没有其他卷"), disabled: true }],
      },
      {
        label: t("移到本卷末尾"),
        icon: "arrow",
        disabled: !props.onMoveChapter,
        onClick: () => props.onMoveChapter?.(ch.id, volumeId, null),
      },
      { type: "separator" },
      {
        label: t("删除这一章"),
        icon: "trash",
        danger: true,
        shortcut: "Del",
        onClick: () => props.onDeleteChapter?.(ch.id),
      },
    ];
  };

  const volumeMenuItems = (volId: string, index: number): MenuItem[] => {
    const prev = outline.volumes[index - 1];
    const next = outline.volumes[index + 1];
    return [
      { type: "label", label: t("卷操作") },
      { label: t("在本卷新建一章"), icon: "plus", onClick: () => props.onAddChapter?.(volId) },
      { label: t("重命名本卷"), icon: "edit", onClick: () => props.onRenameVolume?.(volId) },
      { type: "separator" },
      {
        label: t("移动位置"),
        icon: "grip",
        children: [
          {
            label: t("上移一卷"),
            disabled: !prev || !props.onMoveVolume,
            onClick: () => prev && props.onMoveVolume?.(volId, prev.id),
          },
          {
            label: t("下移一卷"),
            disabled: !next || !props.onMoveVolume,
            onClick: () => next && props.onMoveVolume?.(volId, next.id),
          },
        ],
      },
      { type: "separator" },
      {
        label: t("删除本卷"),
        icon: "trash",
        danger: true,
        onClick: () => props.onDeleteVolume?.(volId),
      },
    ];
  };

  return (
    <div className={`book-intro${compactHead ? " has-compact-head" : ""}`} ref={pageRef}>
      <header className="intro-top">
        <button className="icon-btn intro-back" title={t("回到书架")} onClick={props.onBack}>
          <Icon name="chevron" size={17} />
        </button>
        <div className="intro-brand">
          <Logo size={22} className="logo" />
          <span>Chapter</span>
          <em>·</em>
          <b>{t("作品介绍")}</b>
        </div>
        <div className="spacer" />
        <button className="intro-more-btn" onClick={() => setMoreOpen(true)}>
          {t("更多")}
        </button>
        <button
          className="icon-btn"
          title={theme === "light" ? t("切到夜幕") : t("切到夕阳")}
          onClick={props.onToggleTheme}
        >
          <Icon name={theme === "light" ? "moon" : "sun"} size={17} />
        </button>
        <button className="icon-btn" title={t("偏好设置")} onClick={props.onSettings}>
          <Icon name="settings" size={17} />
        </button>
      </header>

      <main className="intro-main">
        <section className="intro-hero">
          <button
            className="intro-cover"
            title={t("更换封面")}
            onClick={props.onPickCover}
          >
            <NovelCover
              title={meta.title}
              author={meta.author}
              coverUrl={coverUrl}
              template={meta.coverStyle}
              loading="eager"
            />
            <span className="intro-cover-kind">
              {coverUrl ? t("自定义封面") : t("默认封面")}
            </span>
            <span className="intro-cover-shade">
              <Icon name="image" size={14} />
              {t("更换封面")}
            </span>
          </button>

          <div className="intro-info">
            <div className="intro-mobile-status">
              <span>{flat.length ? t("连载中") : t("未开始")}</span>
              <em>{t("上次更新")} {fmtDateTime(meta.updatedAt)}</em>
            </div>
            <div className="intro-kicker">
              <span>{comic ? "COMIC" : "NOVEL"}</span>
              <i />
              <span>{outline.volumes.length} {t("卷")}</span>
              <i />
              <span>{flat.length} {comic ? t("话") : t("章")}</span>
            </div>
            <h1>{meta.title || t("未命名")}</h1>
            <p className="intro-byline">
              <span>{t("笔名")} · <b>{meta.author || t("佚名")}</b></span>
              <span className="dot">·</span>
              <span>{t("上次更新")} {fmtDateTime(meta.updatedAt)}</span>
            </p>
            <p className={`intro-desc${meta.description ? "" : " empty"}`}>
              {meta.description || t("还没有简介，点「书籍设置」写一段。")}
            </p>
            <div className="intro-stats">
              {comic ? (
                <>
                  <span>
                    <b>{props.comicPages ?? 0}</b>
                    {t("页")}
                  </span>
                  <span>
                    <b>{flat.length}</b>
                    {t("话")}
                  </span>
                  <span>
                    <b>{props.comicPanels ?? 0}</b>
                    {t("格")}
                  </span>
                  <span>
                    <b>{props.comicBalloons ?? 0}</b>
                    {t("气泡")}
                  </span>
                </>
              ) : (
                <>
                  <span>
                    <b>{fmtWords(total)}</b>
                    {t("字")}
                  </span>
                  <span>
                    <b>{flat.length}</b>
                    {comic ? t("话") : t("章")}
                  </span>
                  <span>
                    <b>{outline.volumes.length}</b>
                    {t("卷")}
                  </span>
                  <span>
                    <b>{meta.targetWords ? `${Math.min(100, Math.round((total / meta.targetWords) * 100))}%` : "0%"}</b>
                    {t("完成")}
                  </span>
                </>
              )}
            </div>
            <div className="intro-actions">
              <button
                className="btn btn-primary btn-lg"
                disabled={!resumeId}
                onClick={() => resumeId && props.onSelectChapter(resumeId)}
              >
                <Icon name={comic ? "image" : "edit"} size={16} />
                {comic
                  ? activeId
                    ? t("继续画")
                    : t("开始画")
                  : activeId
                    ? t("继续写")
                    : t("开始写")}
              </button>
              <button className="btn btn-outline btn-lg" onClick={props.onBookSettings}>
                <Icon name="edit" size={15} />
                {t("书籍设置")}
              </button>
              <button className="btn btn-ghost btn-lg" onClick={props.onMatter}>
                <Icon name="file" size={15} />
                {t("副文本")}
              </button>
              <button className="btn btn-ghost btn-lg" onClick={props.onPickCover}>
                <Icon name="image" size={15} />
                {t("更换封面")}
              </button>
            </div>
          </div>
        </section>

        <section className="intro-mobile-sheet">
          <div className="intro-m-tabs">
            <div className="intro-m-tabgroup">
              <button className={mobileTab === "chapters" ? "on" : ""} onClick={() => setMobileTab("chapters")}>
                {t("章节管理")}
              </button>
              <button className={mobileTab === "info" ? "on" : ""} onClick={() => setMobileTab("info")}>
                {t("作品资料")}
              </button>
            </div>
            <button
              className={`intro-m-search-toggle${searchOpen ? " on" : ""}`}
              aria-label={t("搜索章节")}
              onClick={() => setSearchOpen((v) => !v)}
            >
              <Icon name={searchOpen ? "close" : "search"} size={18} />
            </button>
          </div>

          {mobileTab === "chapters" ? (
            <>
              <div className={`intro-m-sticky${compactHead ? " on" : ""}`}>
                <div className="intro-m-bookline">
                  <span className="intro-m-mini-cover">
                    <NovelCover
                      title={meta.title}
                      author={meta.author}
                      coverUrl={coverUrl}
                      template={meta.coverStyle}
                      compact
                      loading="lazy"
                    />
                  </span>
                  <span className="intro-m-booktext">
                    <b>{meta.title || t("未命名")}</b>
                    <span>{fmtWords(total)} {t("字")} · {meta.author || t("佚名")}</span>
                    <span>{t("上次更新")} {fmtDateTime(meta.updatedAt)}</span>
                  </span>
                </div>
                <div className="intro-m-tools">
                  <button
                    type="button"
                    className="intro-m-volume"
                    aria-haspopup="dialog"
                    aria-expanded={volumeOpen}
                    onClick={() => setVolumeOpen(true)}
                  >
                    <span>
                      {outline.volumes.find((v) => v.id === mobileVolume)?.title || t("选择分卷")}
                    </span>
                    <Icon name="chevron" size={13} />
                  </button>
                  <button className="intro-m-sort" onClick={() => setSortDesc((v) => !v)}>
                    {sortDesc ? t("倒序") : t("正序")}
                  </button>
                  <button
                    type="button"
                    className="intro-m-add-volume"
                    title={t("新建一卷")}
                    aria-label={t("新建一卷")}
                    onClick={props.onAddVolume}
                  >
                    <Icon name="plus" size={16} />
                  </button>
                </div>
              </div>

              {searchOpen && (
                <label className="intro-m-search">
                  <Icon name="search" size={16} />
                  <input
                    autoFocus
                    value={q}
                    placeholder={t("搜章节或卷名")}
                    onChange={(e) => setQ(e.target.value)}
                  />
                  {q && (
                    <button type="button" aria-label={t("清空搜索")} onClick={() => setQ("")}>
                      <Icon name="close" size={14} />
                    </button>
                  )}
                </label>
              )}

              <div className="intro-m-list">
                {mobileRows.length === 0 ? (
                  <div className="intro-m-empty">
                    <b>{q ? t("没有匹配的章节") : t("这一卷还是空的")}</b>
                    <span>
                      {q
                        ? t("换个关键词试试。")
                        : comic
                          ? t("点右下角，在本卷新建一话。")
                          : t("点右下角，在本卷新建一章。")}
                    </span>
                  </div>
                ) : (
                  mobileRows.map((row) => (
                    <button
                      key={row.ch.id}
                      className={`intro-m-chapter${row.ch.id === activeId ? " current" : ""}`}
                      onClick={() => props.onSelectChapter(row.ch.id)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setChapterMenu({ x: e.clientX, y: e.clientY, ch: row.ch, volumeId: row.volumeId });
                      }}
                    >
                      <span className="intro-m-chapter-main">
                        <b>{chapterNames.get(row.ch.id) ?? row.ch.title}</b>
                        <em>{fmtWords(row.ch.words ?? 0)} {t("字")}</em>
                        <em className="intro-m-chapter-date">{t("上次更新")} {fmtDateTime(row.ch.updatedAt)}</em>
                      </span>
                      <span className={`intro-m-state${row.ch.words > 0 ? " saved" : ""}`}>
                        {row.ch.words > 0 ? t("已保存") : t("待写")}
                      </span>
                      <Icon name="chevron" size={14} />
                    </button>
                  ))
                )}
              </div>
            </>
          ) : (
            <div className="intro-m-info">
              <div className="intro-m-desc">
                <h3>{t("作品简介")}</h3>
                <p>{meta.description || t("还没有简介，去书籍设置写一段。")}</p>
              </div>
              <div className="intro-m-meta">
                <span><b>{outline.volumes.length}</b>{t("卷")}</span>
                <span><b>{flat.length}</b>{comic ? t("话") : t("章")}</span>
                <span><b>{meta.targetWords ? `${Math.min(100, Math.round((total / meta.targetWords) * 100))}%` : "0%"}</b>{t("完成")}</span>
              </div>
              <div className="intro-m-info-actions">
                <button className="btn btn-outline" onClick={props.onBookSettings}>
                  <Icon name="edit" size={15} />{t("书籍设置")}
                </button>
                <button className="btn btn-outline" onClick={props.onMatter}>
                  <Icon name="file" size={15} />{t("副文本")}
                </button>
                <button className="btn btn-outline" onClick={props.onPickCover}>
                  <Icon name="image" size={15} />{t("更换封面")}
                </button>
                <button className="btn btn-ghost" onClick={props.onSettings}>
                  <Icon name="settings" size={15} />{t("偏好设置")}
                </button>
                {props.onDeleteBook && (
                  <button className="btn btn-ghost intro-m-delete" onClick={props.onDeleteBook}>
                    <Icon name="trash" size={15} />{t("删除这本书")}
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        {/* 挂到 body 上：这页本身是滚动容器还带入场动画，留在里面 fixed 会跟着滚走。 */}
        {createPortal(
          <button
            className="intro-fab"
            disabled={!fabVolumeId || !props.onAddChapter}
            title={comic ? t("在本卷新建一话") : t("在本卷新建一章")}
            aria-label={comic ? t("在本卷新建一话") : t("在本卷新建一章")}
            onClick={() => {
              if (fabVolumeId) props.onAddChapter?.(fabVolumeId);
            }}
          >
            <Icon name={comic ? "image" : "edit"} size={22} />
          </button>,
          document.body,
        )}

        <section className="intro-catalog">
          <div className="intro-catalog-head">
            <div>
              <h2>{t("目录")}</h2>
              <p>{t("展开一卷，只看见这一卷的章节。")}</p>
            </div>
            <button
              className="intro-volume-add"
              title={t("新建一卷")}
              aria-label={t("新建一卷")}
              onClick={props.onAddVolume}
            >
              <Icon name="plus" size={17} />
            </button>
          </div>

          {outline.volumes.length === 0 ? (
            <div className="intro-catalog-empty">
              <p>{t("这本书还没有卷。")}</p>
              <button className="btn btn-primary btn-sm" onClick={props.onAddVolume}>
                <Icon name="plus" size={14} />
                {t("新建第一卷")}
              </button>
            </div>
          ) : (
            <div className="volume-stack">
              {outline.volumes.map((vol, vi) => {
                const open = openVolume === vol.id;
                const firstIndex = outline.volumes
                  .slice(0, vi)
                  .reduce((n, v) => n + v.chapters.length, 0);
                return (
                  <article
                    className={`intro-volume${open ? " open" : ""}${
                      dropVolume === vol.id ? " drop-on" : ""
                    }${dragVolume === vol.id ? " dragging-volume" : ""}`}
                    key={vol.id}
                    onDragOver={(e) => {
                      if (!dragChapter && !dragVolume) return;
                      e.preventDefault();
                      e.stopPropagation();
                      setDropVolume(vol.id);
                      if (dragChapter && openVolume !== vol.id) setOpenVolume(vol.id);
                    }}
                    onDragLeave={(e) => {
                      const next = e.relatedTarget as Node | null;
                      if (next && e.currentTarget.contains(next)) return;
                      setDropVolume((v) => (v === vol.id ? null : v));
                    }}
                    onDrop={(e) => {
                      if (!dragChapter && !dragVolume) return;
                      e.preventDefault();
                      e.stopPropagation();
                      if (dragChapter) {
                        props.onMoveChapter?.(dragChapter.id, vol.id, null);
                        setOpenVolume(vol.id);
                      } else if (dragVolume && dragVolume !== vol.id && props.onMoveVolume) {
                        props.onMoveVolume(dragVolume, vol.id);
                        setOpenVolume(vol.id);
                      }
                      setDragChapter(null);
                      setDragVolume(null);
                      setDropVolume(null);
                      justDragged.current = true;
                      window.setTimeout(() => {
                        justDragged.current = false;
                      }, 60);
                    }}
                  >
                    <button
                      className="intro-volume-head"
                      onClick={() => {
                        if (justDragged.current) return;
                        setOpenVolume(open ? null : vol.id);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setVolumeMenu({ x: e.clientX, y: e.clientY, volumeId: vol.id });
                      }}
                      draggable
                      onDragStart={(e) => {
                        setDragVolume(vol.id);
                        justDragged.current = true;
                        e.dataTransfer.effectAllowed = "move";
                        try {
                          e.dataTransfer.setData("application/x-chapter-volume", vol.id);
                          e.dataTransfer.setData("text/plain", vol.id);
                        } catch {
                          /* ignore */
                        }
                      }}
                      onDragEnd={() => {
                        setDragVolume(null);
                        setDropVolume(null);
                        window.setTimeout(() => {
                          justDragged.current = false;
                        }, 60);
                      }}
                      aria-expanded={open}
                    >
                      <span className="intro-volume-grip" aria-hidden="true">
                        <Icon name="grip" size={13} />
                      </span>
                      <span className="intro-volume-no">{String(vi + 1).padStart(2, "0")}</span>
                      <span className="intro-volume-name">
                        <b>{vol.title || `${t("第")}${vi + 1}${t("卷")}`}</b>
                        <em>
                          {vol.chapters.length} {comic ? t("话") : t("章")}
                        </em>
                      </span>
                      <span className="intro-volume-line" />
                      <Icon name="chevron" size={14} className="intro-volume-caret" />
                    </button>
                    <div className="intro-volume-fold" aria-hidden={!open}>
                      <div className="intro-volume-inner">
                        {vol.chapters.length === 0 ? (
                          <div className="intro-chapter-empty">{comic ? t("这一卷还没有画布，去作画页新建一话。") : t("这一卷还没有章节，去写作页新建一章。")}</div>
                        ) : (
                          vol.chapters.map((ch, ci) => (
                            <button
                              key={ch.id}
                              className={`intro-chapter${ch.id === activeId ? " current" : ""}${
                                dragChapter?.id === ch.id ? " is-drag-source" : ""
                              }${dropVolume === vol.id && dragChapter ? " drop-slot" : ""}`}
                              onClick={() => {
                                if (justDragged.current) return;
                                props.onSelectChapter(ch.id);
                              }}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setChapterMenu({ x: e.clientX, y: e.clientY, ch, volumeId: vol.id });
                              }}
                              draggable
                              onDragStart={(e) => {
                                setDragChapter({ id: ch.id, from: vol.id });
                                justDragged.current = true;
                                e.dataTransfer.effectAllowed = "move";
                                try {
                                  e.dataTransfer.setData("application/x-chapter-id", ch.id);
                                  e.dataTransfer.setData("text/plain", ch.id);
                                } catch {
                                  /* ignore */
                                }
                              }}
                              onDragEnd={() => {
                                setDragChapter(null);
                                setDropVolume(null);
                                window.setTimeout(() => {
                                  justDragged.current = false;
                                }, 60);
                              }}
                              onDragOver={(e) => {
                                if (!dragChapter || dragChapter.id === ch.id) return;
                                e.preventDefault();
                                e.stopPropagation();
                                setDropVolume(vol.id);
                                if (openVolume !== vol.id) setOpenVolume(vol.id);
                              }}
                              onDrop={(e) => {
                                if (!dragChapter || dragChapter.id === ch.id) return;
                                e.preventDefault();
                                e.stopPropagation();
                                props.onMoveChapter?.(dragChapter.id, vol.id, ch.id);
                                setOpenVolume(vol.id);
                                setDragChapter(null);
                                setDropVolume(null);
                                justDragged.current = true;
                                window.setTimeout(() => {
                                  justDragged.current = false;
                                }, 60);
                              }}
                            >
                              <span className="intro-chapter-handle" aria-hidden="true">
                                <Icon name="grip" size={12} />
                              </span>
                              <span className="intro-chapter-no">
                                {String(firstIndex + ci + 1).padStart(2, "0")}
                              </span>
                              <span className="intro-chapter-main">
                                <b>{chapterNames.get(ch.id) ?? ch.title}</b>
                                <em>{ch.summary || t("还没有摘要")}</em>
                              </span>
                              <span className="intro-chapter-words">
                                {comic ? t("打开画布") : `${fmtWords(ch.words ?? 0)} ${t("字")}`}
                              </span>
                              <Icon name="arrow" size={14} />
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>

      {volumeOpen && (
        <div className="intro-sheet-layer">
          <button className="intro-sheet-scrim" aria-label={t("关闭")} onClick={() => setVolumeOpen(false)} />
          <div className="intro-sheet intro-volume-sheet" role="dialog" aria-modal="true">
            <div className="intro-sheet-head">
              <b>{t("选择分卷")}</b>
              <button aria-label={t("关闭")} onClick={() => setVolumeOpen(false)}>
                <Icon name="close" size={16} />
              </button>
            </div>
            {outline.volumes.map((vol, vi) => (
              <button
                key={vol.id}
                className={`intro-volume-option${mobileVolume === vol.id ? " on" : ""}`}
                onClick={() => {
                  setMobileVolume(vol.id);
                  setVolumeOpen(false);
                }}
              >
                <span>{vol.title || `${t("第")}${vi + 1}${t("卷")}`}</span>
                {mobileVolume === vol.id && <Icon name="check" size={16} />}
              </button>
            ))}
          </div>
        </div>
      )}

      {moreOpen && (
        <div className="intro-sheet-layer">
          <button className="intro-sheet-scrim" aria-label={t("关闭")} onClick={() => setMoreOpen(false)} />
          <div className="intro-sheet" role="dialog" aria-modal="true">
            <div className="intro-sheet-head">
              <b>{t("更多")}</b>
              <button aria-label={t("关闭")} onClick={() => setMoreOpen(false)}>
                <Icon name="close" size={16} />
              </button>
            </div>
            <button onClick={() => { setMoreOpen(false); props.onBookSettings(); }}>
              <Icon name="edit" size={17} />{t("书籍设置")}
            </button>
            {props.onTools && (
              <button onClick={() => { setMoreOpen(false); props.onTools?.(); }}>
                <Icon name="outline" size={17} />{t("创作工具台")}
              </button>
            )}
            <button onClick={() => { setMoreOpen(false); props.onMatter(); }}>
              <Icon name="file" size={17} />{t("副文本")}
            </button>
            <button onClick={() => { setMoreOpen(false); props.onPickCover(); }}>
              <Icon name="image" size={17} />{t("更换封面")}
            </button>
            <button onClick={() => { setMoreOpen(false); props.onToggleTheme(); }}>
              <Icon name={theme === "dark" ? "sun" : "moon"} size={17} />
              {theme === "dark" ? t("切到浅色") : t("切到深色")}
            </button>
            <button onClick={() => { setMoreOpen(false); props.onSettings(); }}>
              <Icon name="settings" size={17} />{t("偏好设置")}
            </button>
            {props.onDeleteBook && (
              <button
                className="danger"
                onClick={() => {
                  setMoreOpen(false);
                  props.onDeleteBook?.();
                }}
              >
                <Icon name="trash" size={17} />{t("删除这本书")}
              </button>
            )}
            <button className="intro-sheet-cancel" onClick={() => setMoreOpen(false)}>{t("取消")}</button>
          </div>
        </div>
      )}

      {chapterMenu && (
        <ContextMenu
          x={chapterMenu.x}
          y={chapterMenu.y}
          items={chapterMenuItems(chapterMenu.ch, chapterMenu.volumeId)}
          onClose={() => setChapterMenu(null)}
        />
      )}
      {volumeMenu && (
        <ContextMenu
          x={volumeMenu.x}
          y={volumeMenu.y}
          items={volumeMenuItems(
            volumeMenu.volumeId,
            Math.max(0, outline.volumes.findIndex((v) => v.id === volumeMenu.volumeId)),
          )}
          onClose={() => setVolumeMenu(null)}
        />
      )}
    </div>
  );
}
