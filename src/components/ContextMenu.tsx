import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon";

export interface MenuItem {
  label?: string;
  icon?: IconName;
  danger?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  shortcut?: string;
  /** separator 分隔线，label 分组标题，children 二级菜单。 */
  type?: "separator" | "label";
  children?: MenuItem[];
}

function MenuList({
  items,
  onClose,
  minWidth,
}: {
  items: MenuItem[];
  onClose: () => void;
  minWidth: number;
}) {
  const [openSub, setOpenSub] = useState<number | null>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const [flip, setFlip] = useState(false);

  useEffect(() => {
    if (openSub === null) {
      setFlip(false);
      return;
    }
    const node = subRef.current;
    if (!node) return;
    const r = node.getBoundingClientRect();
    setFlip(r.right > window.innerWidth - 8);
  }, [openSub]);

  return (
    <div className="menu-list">
      {items.map((it, i) => {
        if (it.type === "separator") return <div key={`sep-${i}`} className="menu-sep" role="separator" />;
        if (it.type === "label" || (!it.label && it.children)) {
          return (
            <div key={`group-${i}`} className="menu-group-label">
              {it.label}
            </div>
          );
        }
        const hasChildren = !!it.children?.length;
        if (it.disabled) {
          return (
            <button key={`${it.label}-${i}`} className="menu-item" disabled role="menuitem">
              {it.icon && <Icon name={it.icon} size={15} />}
              <span>{it.label}</span>
              {it.shortcut && <em className="menu-shortcut">{it.shortcut}</em>}
            </button>
          );
        }
        return (
          <div
            className="menu-item-wrap"
            key={`${it.label}-${i}`}
            onMouseEnter={() => hasChildren && setOpenSub(i)}
          >
            <button
              className={`menu-item${it.danger ? " danger" : ""}${hasChildren ? " has-sub" : ""}${
                openSub === i ? " is-open" : ""
              }`}
              role="menuitem"
              aria-haspopup={hasChildren ? "menu" : undefined}
              aria-expanded={hasChildren ? openSub === i : undefined}
              onClick={(e) => {
                e.stopPropagation();
                if (hasChildren) {
                  setOpenSub((v) => (v === i ? null : i));
                  return;
                }
                onClose();
                it.onClick?.();
              }}
            >
              {it.icon && <Icon name={it.icon} size={15} />}
              <span>{it.label}</span>
              {it.shortcut && <em className="menu-shortcut">{it.shortcut}</em>}
              {hasChildren && <Icon name="chevron" size={12} className="menu-sub-caret" />}
            </button>
            {hasChildren && openSub === i && (
              <div
                ref={subRef}
                className={`menu menu-sub${flip ? " flip" : ""}`}
                style={{ minWidth: Math.max(148, minWidth - 20) }}
                onMouseDown={(e) => e.stopPropagation()}
                onContextMenu={(e) => e.preventDefault()}
              >
                <MenuList items={it.children!} onClose={onClose} minWidth={minWidth} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ContextMenu({
  x,
  y,
  items,
  onClose,
  minWidth = 190,
}: {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
  minWidth?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const prevFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    prevFocus.current = document.activeElement as HTMLElement | null;
    const el = ref.current;
    el?.querySelector<HTMLButtonElement>(".menu-item:not(:disabled)")?.focus({ preventScroll: true });
    return () => {
      const back = prevFocus.current;
      if (back && document.contains(back)) back.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const close = () => onClose();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "Tab") {
        onClose();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const el = ref.current;
      if (!el) return;
      const list = Array.from(el.querySelectorAll<HTMLButtonElement>(".menu-item:not(:disabled)"));
      if (!list.length) return;
      e.preventDefault();
      const at = list.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        e.key === "ArrowDown"
          ? list[(at + 1 + list.length) % list.length]
          : list[(at - 1 + list.length) % list.length];
      next?.focus();
    };
    const id = window.setTimeout(() => {
      document.addEventListener("mousedown", close);
      document.addEventListener("keydown", key);
    }, 0);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", key);
    };
  }, [onClose]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const flipped = document.documentElement.dataset.lang === "upside";
    // 整页 180° 旋转后，鼠标坐标是“视觉坐标”，菜单 left/top 是“布局坐标”。
    // 两者在倒悬模式下互为镜像，不能直接沿用 clientX/clientY。
    let left = flipped ? window.innerWidth - x - rect.width : x;
    let top = flipped ? window.innerHeight - y - rect.height : y;
    if (left + rect.width > window.innerWidth - 12) left = window.innerWidth - rect.width - 12;
    if (top + rect.height > window.innerHeight - 12) top = window.innerHeight - rect.height - 12;
    if (top < 10) top = 10;
    el.style.left = `${Math.max(10, left)}px`;
    el.style.top = `${Math.max(10, top)}px`;
  }, [x, y]);

  return createPortal(
    <>
      <div
        className="menu-scrim"
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        onTouchStart={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      <div
        ref={ref}
        className="menu"
        role="menu"
        aria-label="menu"
        style={{ left: x, top: y, minWidth }}
        onMouseDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <MenuList items={items} onClose={onClose} minWidth={minWidth} />
      </div>
    </>,
    document.body,
  );
}
