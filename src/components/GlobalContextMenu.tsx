import { useEffect, useState } from "react";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { t } from "../lib/i18n";

type Editable = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

function editableTarget(target: EventTarget | null): Editable | null {
  if (!(target instanceof HTMLElement)) return null;
  const el = target.closest("input, textarea, [contenteditable='true']") as Editable | null;
  if (!el) return null;
  if (el instanceof HTMLInputElement && (el.disabled || el.readOnly)) return null;
  if (el instanceof HTMLTextAreaElement && (el.disabled || el.readOnly)) return null;
  return el;
}

/**
 * 全站唯一的原生右键接管层。
 * 非输入区：只阻止网页菜单，不抢各组件自己的业务菜单。
 * 输入区：给自绘的剪切/复制/粘贴/全选，不再弹出 WebView 的原生菜单。
 */
export function GlobalContextMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);

  useEffect(() => {
    const suppress = (event: MouseEvent) => {
      // 捕获阶段先掐掉原生菜单；组件自己的 onContextMenu 仍会正常触发。
      event.preventDefault();
    };
    const openTextMenu = (event: MouseEvent) => {
      const el = editableTarget(event.target);
      if (!el) return;
      // 正文编辑器自己画选区气泡和两端手柄，这里不再抢一份系统式菜单盖上去
      if ((event.target as HTMLElement | null)?.closest?.("[data-own-context]")) return;
      event.preventDefault();
      const read = () => {
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          return el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0);
        }
        return String(window.getSelection() ?? "");
      };
      const replace = (text: string) => {
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          const start = el.selectionStart ?? 0;
          const end = el.selectionEnd ?? start;
          el.setRangeText(text, start, end, "end");
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.focus({ preventScroll: true });
          return;
        }
        document.execCommand("insertText", false, text);
        el.focus({ preventScroll: true });
      };
      const canPaste = !!(navigator.clipboard && navigator.clipboard.readText);
      setMenu({
        x: event.clientX,
        y: event.clientY,
        items: [
          {
            label: t("剪切"),
            shortcut: "Ctrl+X",
            onClick: () => {
              if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
                const start = el.selectionStart ?? 0;
                const end = el.selectionEnd ?? start;
                const text = el.value.slice(start, end);
                if (text) {
                  void navigator.clipboard?.writeText(text).catch(() => undefined);
                  el.setRangeText("", start, end, "end");
                  el.dispatchEvent(new Event("input", { bubbles: true }));
                }
              } else {
                document.execCommand("cut");
              }
            },
          },
          {
            label: t("复制"),
            shortcut: "Ctrl+C",
            onClick: () => {
              const text = read();
              if (text) void navigator.clipboard?.writeText(text).catch(() => undefined);
            },
          },
          { type: "separator" },
          {
            label: t("粘贴"),
            shortcut: "Ctrl+V",
            disabled: !canPaste,
            onClick: () => {
              void navigator.clipboard
                .readText()
                .then((text) => text && replace(text))
                .catch(() => undefined);
            },
          },
          {
            label: t("全选"),
            shortcut: "Ctrl+A",
            onClick: () => {
              if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.select();
              else document.execCommand("selectAll");
            },
          },
        ],
      });
    };

    document.addEventListener("contextmenu", suppress, true);
    document.addEventListener("contextmenu", openTextMenu);
    return () => {
      document.removeEventListener("contextmenu", suppress, true);
      document.removeEventListener("contextmenu", openTextMenu);
    };
  }, []);

  if (!menu) return null;
  return <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />;
}
