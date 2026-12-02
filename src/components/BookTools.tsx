import { useEffect, useMemo, useState } from "react";
import { t, tf } from "../lib/i18n";
import { api, errText } from "../lib/api";
import { gitEnabled, setGitEnabled } from "../lib/gitPref";
import type { GitCommit, GitStatus } from "../types";
import { Icon } from "./Icon";
import { Modal } from "./Modals";

export interface ToolChapter {
  id: string;
  title: string;
  volume: string;
  body: string;
}

/* 只在本地做字符串/正则匹配，不调任何模型：替换是自己写的，检查是给人看的。 */

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface Hit {
  id: string;
  title: string;
  volume: string;
  snippet: string;
  index: number;
}

function makeRe(query: string, regex: boolean, caseSensitive: boolean) {
  const src = regex ? query : escapeRe(query);
  return new RegExp(src, caseSensitive ? "gu" : "giu");
}

function snippetOf(body: string, start: number, len: number) {
  const from = Math.max(0, start - 16);
  const to = Math.min(body.length, start + len + 24);
  const text = body.slice(from, to).replace(/\s+/g, " ");
  return `${from > 0 ? "…" : ""}${text}${to < body.length ? "…" : ""}`;
}

export function SearchReplace({
  chapters,
  activeId,
  onClose,
  onOpenChapter,
  onApply,
}: {
  chapters: ToolChapter[];
  activeId?: string;
  onClose: () => void;
  onOpenChapter: (id: string) => void;
  onApply: (next: { id: string; body: string }[], replaced: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [regex, setRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [onlyHere, setOnlyHere] = useState(false);

  const scope = useMemo(
    () => (onlyHere && activeId ? chapters.filter((c) => c.id === activeId) : chapters),
    [chapters, onlyHere, activeId],
  );

  const { hits, total, err } = useMemo(() => {
    const q = query.trim();
    if (!q) return { hits: [] as Hit[], total: 0, err: "" };
    let re: RegExp;
    try {
      re = makeRe(q, regex, caseSensitive);
    } catch {
      return { hits: [] as Hit[], total: 0, err: t("正则写错了") };
    }
    const out: Hit[] = [];
    let n = 0;
    for (const c of scope) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(c.body))) {
        n += 1;
        if (m[0].length === 0) {
          re.lastIndex += 1;
          continue;
        }
        if (out.length < 400) {
          out.push({
            id: c.id,
            title: c.title,
            volume: c.volume,
            snippet: snippetOf(c.body, m.index, m[0].length),
            index: m.index,
          });
        }
      }
    }
    return { hits: out, total: n, err: "" };
  }, [query, regex, caseSensitive, scope]);

  const doReplace = () => {
    const q = query.trim();
    if (!q) return;
    let re: RegExp;
    try {
      re = makeRe(q, regex, caseSensitive);
    } catch {
      return;
    }
    const next: { id: string; body: string }[] = [];
    let replaced = 0;
    for (const c of scope) {
      re.lastIndex = 0;
      const body = regex
        ? c.body.replace(re, (...args) => {
            replaced += 1;
            // 支持 $1 这类分组引用，交给原生实现再走一遍
            return expansion(replacement, args);
          })
        : c.body.replace(re, () => {
            replaced += 1;
            return replacement;
          });
      if (body !== c.body) next.push({ id: c.id, body });
    }
    onApply(next, replaced);
  };

  return (
    <Modal
      title={t("全书检索替换")}
      subtitle={tf("{count} 章在范围内 · 纯本地匹配，不走网络", { count: scope.length })}
      wide
      compact
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>
            {t("关闭")}
          </button>
          <button className="btn btn-primary" disabled={!query.trim() || total === 0} onClick={doReplace}>
            {t("全部替换")}
            {total > 0 ? ` · ${total}` : ""}
          </button>
        </>
      }
    >
      <div className="sr-form">
        <label className="sr-field">
          <span>{t("查找")}</span>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("人名、词、正则…")}
          />
        </label>
        <label className="sr-field">
          <span>{t("替换为")}</span>
          <input
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            placeholder={t("留空即删除")}
          />
        </label>
      </div>

      <div className="sr-toggles">
        <button className={`sr-toggle${regex ? " on" : ""}`} onClick={() => setRegex((v) => !v)}>
          {t("正则")}
        </button>
        <button
          className={`sr-toggle${caseSensitive ? " on" : ""}`}
          onClick={() => setCaseSensitive((v) => !v)}
        >
          {t("区分大小写")}
        </button>
        <button className={`sr-toggle${onlyHere ? " on" : ""}`} onClick={() => setOnlyHere((v) => !v)}>
          {t("仅本章")}
        </button>
        <span className="sr-count">
          {err ? err : total > 0 ? tf("共 {n} 处", { n: total }) : t("没有匹配")}
        </span>
      </div>

      <div className="sr-list">
        {hits.map((h, i) => (
          <button key={`${h.id}-${h.index}-${i}`} className="sr-hit" onClick={() => onOpenChapter(h.id)}>
            <em>
              {h.volume} · {h.title}
            </em>
            <span>{h.snippet}</span>
          </button>
        ))}
        {total > hits.length && (
          <div className="sr-more">{tf("只列出前 {n} 处，替换仍会处理全部", { n: hits.length })}</div>
        )}
      </div>
    </Modal>
  );
}

/** $1 $& 这类替换引用，交给原生 String.replace 的分组语义。 */
function expansion(template: string, args: unknown[]) {
  const groups = args.slice(0, -2) as string[];
  return template.replace(/\$(\$|&|\d{1,2})/g, (_, key: string) => {
    if (key === "$") return "$";
    if (key === "&") return groups[0] ?? "";
    const idx = Number(key);
    return groups[idx] ?? "";
  });
}

/* ── 人名/称谓统一 ── */

interface Variant {
  canonical: string;
  variant: string;
  count: number;
  chapters: string[];
}

const CJK = /^[\u4e00-\u9fa5]+$/;

export function NameCheck({
  chapters,
  names,
  onClose,
  onOpenChapter,
}: {
  chapters: ToolChapter[];
  names: string[];
  onClose: () => void;
  onOpenChapter: (id: string) => void;
}) {
  const [running, setRunning] = useState(true);

  useEffect(() => {
    const timer = window.setTimeout(() => setRunning(false), 0);
    return () => window.clearTimeout(timer);
  }, []);

  const report = useMemo(() => {
    const canon = Array.from(new Set(names.map((n) => n.trim()).filter((n) => n.length >= 2)));
    const freq = new Map<string, { count: number; chapters: Set<string> }>();

    // 只切中文连续段，再滑窗口取 2–4 字，避免把标点和数字算进候选。
    for (const c of chapters) {
      for (const run of c.body.split(/[^\u4e00-\u9fa5]+/)) {
        if (!run) continue;
        for (let len = 2; len <= 4; len++) {
          for (let i = 0; i + len <= run.length; i++) {
            const token = run.slice(i, i + len);
            const slot = freq.get(token) ?? { count: 0, chapters: new Set<string>() };
            slot.count += 1;
            if (slot.chapters.size < 6) slot.chapters.add(c.title);
            freq.set(token, slot);
          }
        }
      }
    }

    const variants: Variant[] = [];
    const known = new Set(canon);
    for (const base of canon) {
      if (!CJK.test(base)) continue;
      for (const [token, info] of freq) {
        if (token === base || known.has(token) || token.length !== base.length) continue;
        let diff = 0;
        for (let i = 0; i < token.length; i++) {
          if (token[i] !== base[i]) {
            diff += 1;
            if (diff > 1) break;
          }
        }
        if (diff === 1 && info.count >= 1) {
          variants.push({
            canonical: base,
            variant: token,
            count: info.count,
            chapters: Array.from(info.chapters),
          });
        }
      }
    }
    variants.sort((a, b) => b.count - a.count);

    // 高频但没进设定库的短词，用来捞漏收的角色/地名。
    const missing: { token: string; count: number; chapters: string[] }[] = [];
    for (const [token, info] of freq) {
      if (info.count < 6 || token.length < 2) continue;
      if (known.has(token)) continue;
      let covered = false;
      for (const base of canon) {
        if (base.includes(token) || token.includes(base)) {
          covered = true;
          break;
        }
      }
      if (covered) continue;
      missing.push({ token, count: info.count, chapters: Array.from(info.chapters) });
    }
    missing.sort((a, b) => b.count - a.count);

    const used = canon
      .map((name) => ({ name, count: freq.get(name)?.count ?? 0 }))
      .sort((a, b) => b.count - a.count);

    return { variants: variants.slice(0, 40), missing: missing.slice(0, 24), used };
  }, [chapters, names]);

  return (
    <Modal
      title={t("人名 / 称谓统一")}
      subtitle={t("只提示不改稿；按设定库里的名字去找近形写法，确认后自己改")}
      wide
      compact
      onClose={onClose}
      actions={
        <button className="btn btn-primary" onClick={onClose}>
          {t("知道了")}
        </button>
      }
    >
      {running ? (
        <div className="nc-loading">{t("正在扫全书…")}</div>
      ) : (
        <>
          <div className="nc-block">
            <b>{t("设定库里出现过的名字")}</b>
            <div className="nc-chips">
              {report.used.length === 0 && <span className="nc-empty">{t("设定库还没有人物")}</span>}
              {report.used.map((u) => (
                <span key={u.name} className="nc-chip">
                  {u.name}
                  <em>{u.count}</em>
                </span>
              ))}
            </div>
          </div>

          <div className="nc-block">
            <b>{t("疑似同一人的另一种写法")}</b>
            {report.variants.length === 0 ? (
              <span className="nc-empty">{t("没发现近形写法")}</span>
            ) : (
              <div className="nc-list">
                {report.variants.map((v) => (
                  <div key={`${v.canonical}-${v.variant}`} className="nc-row">
                    <span>
                      「{v.variant}」<i>→</i>「{v.canonical}」
                    </span>
                    <em>
                      {v.count} {t("次")} · {v.chapters.slice(0, 2).join(" / ")}
                    </em>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="nc-block">
            <b>{t("高频但没进设定库的词")}</b>
            <div className="nc-chips">
              {report.missing.length === 0 && (
                <span className="nc-empty">{t("暂无可疑词（章字数太少时不会有结果）")}</span>
              )}
              {report.missing.map((m) => (
                <span key={m.token} className="nc-chip ghost">
                  {m.token}
                  <em>{m.count}</em>
                </span>
              ))}
            </div>
            <p className="nc-hint">{t("这些可能是漏收的角色或地名，去「设定」里补一条就行。")}</p>
          </div>

          <div className="nc-block">
            <b>{t("跳去核对")}</b>
            <div className="nc-links">
              {chapters.slice(0, 12).map((c) => (
                <button key={c.id} className="nc-link" onClick={() => onOpenChapter(c.id)}>
                  <Icon name="book" size={13} />
                  {c.volume} · {c.title}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}

/* ───────────────── 版本与回档 ───────────────── */

export function VersionsSheet({
  bookPath,
  onClose,
  onRestored,
}: {
  bookPath: string;
  onClose: () => void;
  onRestored: () => void;
}) {
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [history, setHistory] = useState<GitCommit[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmHash, setConfirmHash] = useState<string | null>(null);
  const [on, setOn] = useState(() => gitEnabled());

  const load = async () => {
    try {
      const st = await api.gitStatus(bookPath);
      setStatus(st);
      setHistory(st.isRepo ? await api.gitHistory(bookPath) : []);
    } catch (e) {
      setError(errText(e));
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookPath]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
      setNotice(ok);
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const switchRow = (
    <div className="sr-switch">
      <div>
        <b>{t("Git 版本管理")}</b>
        <span>{on ? t("已开启 · 存一版才留一版") : t("已关闭 · 不建仓库、不留历史")}</span>
      </div>
      <button
        className={`set-switch${on ? " on" : ""}`}
        role="switch"
        aria-checked={on}
        aria-label={t("Git 版本管理")}
        onClick={() => {
          const next = !on;
          setGitEnabled(next);
          setOn(next);
        }}
      >
        <i />
      </button>
    </div>
  );

  return (
    <Modal title={t("版本与回档")} subtitle={t("每存一版都留一份完整稿，写坏了随时回来")} compact onClose={onClose}>
      {switchRow}
      {!on ? (
        <div className="sr-block">
          <p className="sr-hint">
            {t("默认关着：一本书的历史攒久了能到好几个 G。要回档就上面打开，再给这本书开一次版本管理。")}
          </p>
        </div>
      ) : !status ? (
        <div className="sr-empty">{error || t("正在检查 Git 环境…")}</div>
      ) : !status.installed ? (
        <div className="sr-empty">{t("这台机器还没装 Git，装上之后才能存版本。桌面端设置里可以一键打开下载页。")}</div>
      ) : !status.isRepo ? (
        <div className="sr-block">
          <p className="sr-hint">{t("这本书还没开版本管理，开启后每次存档都留一版，不联网、不上传。")}</p>
          <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void run(() => api.gitInit(bookPath), t("版本管理已开启"))}>
            <Icon name="check" size={14} />
            {t("开启版本管理")}
          </button>
        </div>
      ) : (
        <>
          <div className="sr-row">
            <span className="sr-line">
              {status.branch} · {status.dirty ? t("有未存档改动") : t("已存档")}
            </span>
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void run(() => api.gitSnapshot(bookPath, message), t("已存一版"))}>
              <Icon name="check" size={14} />
              {t("保存当前进度")}
            </button>
          </div>
          <input
            className="input"
            value={message}
            maxLength={80}
            placeholder={t("这一版说明（可留空）")}
            onChange={(e) => setMessage(e.target.value)}
          />
          {notice && <p className="sr-hint">{notice}</p>}
          {error && <p className="sr-warn">{error}</p>}
          <div className="sr-results">
            {history.length === 0 && <div className="sr-empty">{t("还没有版本，先点「保存当前进度」。")}</div>}
            {history.map((h) => (
              <div className="sr-hit" key={h.hash}>
                <div className="sr-hit-main">
                  <b>{h.subject || t("未命名存档")}</b>
                  <span className="sr-hit-sub">
                    {h.date} · {h.short}
                  </span>
                </div>
                {confirmHash === h.hash ? (
                  <div className="sr-hit-actions">
                    <button className="btn btn-ghost btn-xs" onClick={() => setConfirmHash(null)}>
                      {t("取消")}
                    </button>
                    <button
                      className="btn btn-primary btn-xs"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await api.gitRestore(bookPath, h.hash);
                          onRestored();
                        }, t("已回到这一版（回档前自动存了一版）"))
                      }
                    >
                      {t("确认回档")}
                    </button>
                  </div>
                ) : (
                  <button className="btn btn-ghost btn-xs" onClick={() => setConfirmHash(h.hash)}>
                    {t("回到这一版")}
                  </button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}
