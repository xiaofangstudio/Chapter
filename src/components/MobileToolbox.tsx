import { t, tf } from "../lib/i18n";
import { Icon, type IconName } from "./Icon";

export type MobileToolAction =
  | "write"
  | "outline"
  | "bookOutline"
  | "storyMap"
  | "scenes"
  | "info"
  | "loreCards"
  | "graph"
  | "mind"
  | "worldMap"
  | "export"
  | "versions"
  | "snapshots"
  | "cover"
  | "matter"
  | "import"
  | "transfer"
  | "settings";

type ToolItem = {
  id: MobileToolAction;
  label: string;
  hint: string;
  icon: IconName;
  primary?: boolean;
};

interface Props {
  open: boolean;
  isComic: boolean;
  onClose: () => void;
  onAction: (action: MobileToolAction) => void;
}

/**
 * 手机端「创作工具台」：把电脑端所有视图和书籍工具收进一个全屏面板，
 * 不再藏在顶栏小按钮或需要先进入大纲再点二级按钮。
 */
export function MobileToolbox({ open, isComic, onClose, onAction }: Props) {
  if (!open) return null;

  const views: ToolItem[] = [
    { id: "write", label: isComic ? t("作画") : t("写作"), hint: isComic ? t("回到漫画画布") : t("回到正文编辑"), icon: isComic ? "image" : "book", primary: true },
    { id: "outline", label: t("章节大纲"), hint: t("一卡一章，拖动排序"), icon: "outline" },
    { id: "bookOutline", label: t("整书大纲"), hint: t("前言、后记与全书结构"), icon: "file" },
    { id: "storyMap", label: t("故事网"), hint: t("章节节点与剧情连线"), icon: "pin" },
    { id: "scenes", label: t("场景板"), hint: t("把一章拆成可拍摄的场景"), icon: "box" },
    { id: "info", label: t("信息栏"), hint: t("本章字数、场景与快照"), icon: "panel" },
  ];

  const lore: ToolItem[] = [
    { id: "loreCards", label: t("设定表"), hint: t("人物、地点、物品卡片"), icon: "file" },
    { id: "graph", label: t("人物关系图"), hint: t("拖动节点，长按连线"), icon: "users" },
    { id: "mind", label: t("人物思维导图"), hint: t("角色主枝与关系叶子"), icon: "users" },
    { id: "worldMap", label: t("世界观地图"), hint: t("上传地图，钉住地点"), icon: "pin" },
  ];

  const tools: ToolItem[] = [
    { id: "export", label: isComic ? t("导出画稿") : t("导出整本"), hint: isComic ? t("图片 / PDF") : t("PDF / Word，逐页排版"), icon: "export" },
    { id: "cover", label: t("封面设计"), hint: t("手绘或从图库选封面"), icon: "image" },
    { id: "matter", label: t("副文本"), hint: t("前言与后记 Markdown"), icon: "edit" },
    { id: "versions", label: t("版本与回档"), hint: t("Git 历史与本机快照"), icon: "clock" },
    { id: "snapshots", label: t("版本历史"), hint: t("立即存档或恢复"), icon: "file" },
    { id: "import", label: t("导入书稿"), hint: t("TXT / Markdown / DOCX"), icon: "download" },
    { id: "transfer", label: t("手机互传"), hint: t("与电脑局域网传书"), icon: "arrow" },
    { id: "settings", label: t("偏好设置"), hint: t("界面、写作、AI 与关于"), icon: "settings" },
  ];

  const section = (title: string, items: ToolItem[]) => (
    <section className="tools-section">
      <div className="tools-section-head">
        <h3>{title}</h3>
        <span>{tf("{count} 项", { count: items.length })}</span>
      </div>
      <div className="tools-grid">
        {items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            className={`tools-card${item.primary ? " primary" : ""}`}
            style={{ animationDelay: `${Math.min(index, 8) * 28}ms` }}
            onClick={() => onAction(item.id)}
          >
            <span className="tools-card-icon">
              <Icon name={item.icon} size={18} />
            </span>
            <span className="tools-card-text">
              <strong>{item.label}</strong>
              <small>{item.hint}</small>
            </span>
          </button>
        ))}
      </div>
    </section>
  );

  return (
    <div className="tools-overlay" role="presentation" onClick={onClose}>
      <div
        className="tools-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t("创作工具台")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tools-grip" aria-hidden="true" />
        <div className="tools-head">
          <div>
            <h2>{t("创作工具台")}</h2>
            <p>{t("电脑端的所有视图和书籍工具，都收在这里。")}</p>
          </div>
          <button type="button" className="icon-btn tools-close" onClick={onClose} aria-label={t("关闭")}>
            <Icon name="close" size={17} />
          </button>
        </div>
        <div className="tools-scroll">
          {section(t("写作与结构"), views)}
          {section(t("人物与世界观"), lore)}
          {section(t("书籍与交付"), tools)}
        </div>
      </div>
    </div>
  );
}

