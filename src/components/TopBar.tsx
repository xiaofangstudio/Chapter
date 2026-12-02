import { useEffect, useState } from "react";
import type { BookMeta, SaveState, ViewKind } from "../types";
import { t } from "../lib/i18n";
import { Icon } from "./Icon";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { NovelCover } from "./NovelCover";

interface Props {
  meta: BookMeta;
  coverUrl?: string;
  saveState: SaveState;
  view: ViewKind;
  loreMode: "cards" | "graph" | "map" | "mind";
  panel: boolean;
  theme: "light" | "dark";
  onView: (v: ViewKind) => void;
  onWorldMap: () => void;
  onTogglePanel: () => void;
  onTools: () => void;
  onToggleSidebar?: () => void;
  onToggleTheme: () => void;
  onSettings: () => void;
  onExport: () => void;
  onSnapshots: () => void;
  onVersions: () => void;
  onImport: () => void;
  onTransfer: () => void;
  onSearch: () => void;
  onNameCheck: () => void;
  onFormatTools: () => void;
  onBack: () => void;
  onBookSettings: () => void;
  onMatter: () => void;
  onPickCover: () => void;
  onDeleteBook: () => void;
}

export function TopBar(props: Props) {
  const {
    meta,
    coverUrl,
    saveState,
    view,
    loreMode,
    panel,
    theme,
    onView,
    onWorldMap,
    onTogglePanel,
    onTools,
    onToggleSidebar,
    onToggleTheme,
    onSettings,
    onExport,
    onSnapshots,
    onVersions,
    onImport,
    onTransfer,
    onSearch,
    onNameCheck,
    onFormatTools,
    onBack,
    onBookSettings,
    onMatter,
    onPickCover,
    onDeleteBook,
  } = props;

  const [more, setMore] = useState<{ x: number; y: number } | null>(null);
  const [outlineMenu, setOutlineMenu] = useState<{ x: number; y: number } | null>(null);
  const isPhone = typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches;

  // 切到别的视图后，挂在按钮下面的“章节/整书大纲”菜单应当收起来，
  // 否则它会和编辑器里的字体面板、正文叠在一起，看起来像两个弹窗打架。
  useEffect(() => {
    // 从“大纲”进入章节/整书大纲时菜单可以继续存在；
    // 一旦离开大纲类视图（写作/设定/世界观），就把菜单收掉。
    if (view !== "outline" && view !== "bookOutline") setOutlineMenu(null);
    setMore(null);
  }, [view]);

  const items: MenuItem[] = [
    ...(isPhone
      ? [
          { label: t("创作工具台"), icon: "outline" as const, onClick: onTools },
          { label: t("展开信息栏"), icon: "panel" as const, onClick: onTogglePanel },
        ]
      : [{ label: panel ? t("收起信息栏") : t("展开信息栏"), icon: "panel" as const, onClick: onTogglePanel }]),
    { label: t("偏好设置"), icon: "settings", onClick: onSettings },
    { label: theme === "light" ? t("切到夜幕") : t("切到夕阳"), icon: theme === "light" ? "moon" : "sun", onClick: onToggleTheme },
    { label: t("设置封面…"), icon: "image", onClick: onPickCover },
    { label: t("导出…"), icon: "export", onClick: onExport },
    { label: t("书籍设置…"), icon: "edit", onClick: onBookSettings },
    { label: t("副文本 · Markdown…"), icon: "file", onClick: onMatter },
    { label: t("导入书稿…"), icon: "download", onClick: onImport },
    { label: t("手机互传…"), icon: "arrow", onClick: onTransfer },
    { label: t("全书检索替换"), icon: "search" as const, onClick: onSearch },
    { label: t("人名/称谓统一"), icon: "users" as const, onClick: onNameCheck },
    { label: t("版本与回档"), icon: "clock" as const, onClick: onVersions },
    { label: t("版本历史"), icon: "file", onClick: onSnapshots },
    { label: t("回到书籍详情"), icon: "book", onClick: onBack },
    { label: t("移到回收站"), icon: "trash", danger: true, onClick: onDeleteBook },
  ];

  return (
    <header className={`topbar${view === "write" ? " is-write" : ""}`}>
      <div className="topbar-left">
        <button className="icon-btn topbar-back" title={t("返回")} onClick={onBack}>
          <Icon name="chevron" size={18} />
        </button>
        <button className="icon-btn topbar-nav-toggle" title={t("目录")} onClick={onToggleSidebar}>
          <Icon name="outline" size={17} />
        </button>
        <div className="book-chip">
          <NovelCover
            title={meta.title}
            author={meta.author}
            coverUrl={coverUrl}
            template={meta.coverStyle}
            compact
            loading="eager"
          />
        </div>
        <span className="topbar-title">{meta.title || "未命名"}</span>
        <span className={`save-dot ${saveState}`}>
          <i />
          {saveState === "saving"
            ? t("保存中")
            : saveState === "dirty"
              ? t("未保存")
              : t("已保存")}
        </span>
        <button className="icon-btn topbar-search" title={t("全书检索替换")} onClick={onSearch}>
          <Icon name="search" size={17} />
        </button>
        <button className="icon-btn topbar-format" title={t("工具")} onClick={onFormatTools}>
          <Icon name="typeT" size={17} />
        </button>
        <button
          className="icon-btn"
          title={t("书籍菜单")}
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setMore({ x: r.left, y: r.bottom + 4 });
          }}
        >
          <Icon name="more" size={16} />
        </button>
      </div>

      <div className="topbar-center">
        <button className={`seg-btn${view === "write" ? " on" : ""}`} onClick={() => onView("write")} title={meta.kind === "comic" ? t("作画") : t("写作")}>
          <Icon name={meta.kind === "comic" ? "image" : "book"} size={14} />
          <span className="seg-label">{meta.kind === "comic" ? t("作画") : t("写作")}</span>
        </button>
        <button
          className={`seg-btn${view === "outline" || view === "bookOutline" ? " on" : ""}`}
          title={t("大纲")}
          onClick={(e) => {
            if (view === "outline" || view === "bookOutline") {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setOutlineMenu({ x: r.left, y: r.bottom + 6 });
              return;
            }
            setOutlineMenu(null);
            onView("outline");
          }}
        >
          <Icon name="outline" size={14} />
          <span className="seg-label">{t("大纲")}</span>
          <Icon name="chevron" size={11} className="seg-caret" />
        </button>
        <button
          className={`seg-btn${view === "lore" && loreMode !== "map" ? " on" : ""}`}
          onClick={() => onView("lore")}
          title={t("设定")}
        >
          <Icon name="users" size={14} />
          <span className="seg-label">{t("设定")}</span>
        </button>
        <button
          className={`seg-btn${view === "lore" && loreMode === "map" ? " on" : ""}`}
          onClick={onWorldMap}
          title={t("世界观")}
        >
          <Icon name="pin" size={14} />
          <span className="seg-label">{t("世界观")}</span>
        </button>
      </div>

      <div className="topbar-right">
        <button className="icon-btn" title={t("手机互传")} onClick={onTransfer}>
          <Icon name="arrow" size={17} />
        </button>
        <button
          className={`icon-btn${panel ? " on" : ""}`}
          title={panel ? t("收起信息栏") : t("展开信息栏")}
          onClick={onTogglePanel}
        >
          <Icon name="panel" size={17} />
        </button>
        <button className="btn btn-primary btn-sm topbar-export" onClick={onExport} style={{ margin: "0 4px" }}>
          <Icon name="export" size={14} />
          {t("导出")}
        </button>
        <button
          className="icon-btn topbar-theme"
          title={theme === "light" ? t("切到夜幕") : t("切到夕阳")}
          onClick={onToggleTheme}
        >
          <Icon name={theme === "light" ? "moon" : "sun"} size={17} />
        </button>
        <button
          className="icon-btn topbar-settings"
          title={t("偏好设置")}
          onClick={onSettings}
        >
          <Icon name="settings" size={17} />
        </button>
      </div>

      {outlineMenu && (
        <ContextMenu
          x={outlineMenu.x}
          y={outlineMenu.y}
          minWidth={196}
          onClose={() => setOutlineMenu(null)}
          items={[
            {
              label: t("章节大纲"),
              icon: "outline",
              onClick: () => onView("outline"),
            },
            {
              label: t("整书大纲"),
              icon: "file",
              onClick: () => onView("bookOutline"),
            },
          ]}
        />
      )}

      {more && (
        <ContextMenu x={more.x} y={more.y} items={items} onClose={() => setMore(null)} minWidth={186} />
      )}
    </header>
  );
}

