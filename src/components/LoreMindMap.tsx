import { useMemo, useState } from "react";
import type { Lore, LoreEntry, LoreRelation } from "../types";
import { LORE_KINDS, RELATION_KINDS } from "../types";
import { t, tf } from "../lib/i18n";
import { Icon } from "./Icon";

interface Props {
  lore: Lore;
  onEdit: (entry: LoreEntry) => void;
  onAdd: () => void;
  onOpenGraph: () => void;
}

function relLabel(relation: LoreRelation): string {
  if (relation.label?.trim()) return relation.label.trim();
  return RELATION_KINDS.find((k) => k.key === relation.kind)?.label ?? "关系";
}

function relColor(relation: LoreRelation): string {
  return RELATION_KINDS.find((k) => k.key === (relation.kind ?? "other"))?.color ?? "#7a746b";
}

function entryKindLabel(entry: LoreEntry): string {
  return LORE_KINDS.find((k) => k.key === entry.kind)?.label ?? "设定";
}

/**
 * 人物思维导图：以“人物”为根，每个角色是一根主枝，
 * 角色之间的关系是枝上的叶子。纯 DOM 布局，手机可整页滚动、
 * 节点可点开编辑，不依赖 canvas 拖拽或双指缩放。
 */
export function LoreMindMap({ lore, onEdit, onAdd, onOpenGraph }: Props) {
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const characters = useMemo(
    () =>
      [...lore.entries]
        .filter((e) => e.kind === "character")
        .sort((a, b) => Number(!!b.crown) - Number(!!a.crown)),
    [lore.entries],
  );
  const byId = useMemo(
    () => new Map(lore.entries.map((e) => [e.id, e])),
    [lore.entries],
  );
  const relations = lore.relations ?? [];

  const branches = characters.map((character) => {
    const links = relations
      .filter((r) => r.from === character.id || r.to === character.id)
      .map((r) => {
        const otherId = r.from === character.id ? r.to : r.from;
        return { relation: r, other: byId.get(otherId) };
      })
      .filter((x): x is { relation: LoreRelation; other: LoreEntry } => !!x.other);
    return { character, links };
  });

  return (
    <div className="mindmap-wrap">
      <div className="mindmap-head">
        <p className="mindmap-count">
          {tf("共 {count} 个人物", { count: characters.length })}
          {" · "}
          {t("点节点直接改设定")}
        </p>
        <div className="mindmap-actions">
          <button type="button" className="btn btn-outline" onClick={onOpenGraph}>
            <Icon name="users" size={14} />
            {t("去关系图谱连线")}
          </button>
          <button type="button" className="btn btn-primary" onClick={onAdd}>
            <Icon name="plus" size={14} />
            {t("新增人物")}
          </button>
        </div>
      </div>

      {characters.length === 0 ? (
        <div className="mindmap-empty">
          <div className="mindmap-empty-mark">人</div>
          <h3>{t("还没有人物")}</h3>
          <p>{t("先建一个主角，思维导图会自动把他放在根上；其余角色和关系会向外长出来。")}</p>
          <button type="button" className="btn btn-primary" onClick={onAdd}>
            <Icon name="plus" size={14} />
            {t("新增第一个人物")}
          </button>
        </div>
      ) : (
        <div className="mindmap-canvas">
          <div className="mindmap-root" role="note">
            <span className="mindmap-root-dot" />
            <strong>{t("人物")}</strong>
            <small>{characters.length}</small>
          </div>
          <div className="mindmap-trunk">
            {branches.map(({ character, links }, index) => {
              const isFolded = !!folded[character.id];
              return (
                <section
                  className={`mindmap-branch${character.crown ? " is-lead" : ""}`}
                  key={character.id}
                  style={{ animationDelay: `${Math.min(index, 10) * 40}ms` }}
                >
                  <span className="mindmap-stem" aria-hidden="true" />
                  <div className="mindmap-node-row">
                    <button type="button" className="mindmap-node" onClick={() => onEdit(character)}>
                      <span className="mindmap-avatar">
                        {character.portrait ? (
                          <img src={character.portrait} alt="" draggable={false} />
                        ) : (
                          <b>{Array.from(character.name)[0] ?? "？"}</b>
                        )}
                      </span>
                      <span className="mindmap-node-text">
                        <span className="mindmap-node-name">
                          {character.crown && <span className="mindmap-crown">♛</span>}
                          {character.name || t("未命名")}
                        </span>
                        <span className="mindmap-node-meta">
                          {entryKindLabel(character)}
                          {character.fields[0]?.v ? ` · ${character.fields[0].v}` : ""}
                          {links.length > 0 ? ` · ${tf("{count} 条关系", { count: links.length })}` : ""}
                        </span>
                      </span>
                      <span className="mindmap-node-more" aria-hidden="true">
                        <Icon name="chevron" size={13} />
                      </span>
                    </button>
                    {links.length > 0 && (
                      <button
                        type="button"
                        className="mindmap-fold"
                        onClick={() => setFolded((f) => ({ ...f, [character.id]: !f[character.id] }))}
                        aria-expanded={!isFolded}
                      >
                        {isFolded ? t("展开") : t("收起")}
                      </button>
                    )}
                  </div>
                  {links.length > 0 && !isFolded && (
                    <div className="mindmap-leaves">
                      {links.map(({ relation, other }) => (
                        <button
                          type="button"
                          className="mindmap-leaf"
                          key={relation.id}
                          onClick={() => onEdit(other)}
                          title={`${character.name} · ${relLabel(relation)} · ${other.name}`}
                        >
                          <span
                            className="mindmap-rel"
                            style={{ color: relColor(relation), borderColor: `${relColor(relation)}55` }}
                          >
                            {relLabel(relation)}
                          </span>
                          <span className="mindmap-leaf-name">{other.name || t("未命名")}</span>
                          <span className="mindmap-leaf-kind">{entryKindLabel(other)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {links.length === 0 && (
                    <div className="mindmap-leaf-empty">
                      {t("还没有关系。")}
                      <button type="button" className="link" onClick={onOpenGraph}>
                        {t("去图谱拉一条线")}
                      </button>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
