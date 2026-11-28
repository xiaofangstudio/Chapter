import { useEffect, useMemo, useRef, useState } from "react";
import type { TransferSnapshot } from "../types";
import { api, errText } from "../lib/api";
import { collectAppData, applyAppData, clearAppData } from "../lib/appdata";
import { Icon } from "./Icon";

function fmtBytes(n: number): string {
  if (!n || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

function splitPair(url: string): { apiBase: string; display: string } | null {
  try {
    const u = new URL(url);
    // 电脑端二维码走 /t/{token}；旧配对页与手工粘贴可能仍然给 /pair/{token}。
    const m = u.pathname.match(/\/(?:pair|t)\/([^/]+)\/?$/);
    if (!m) return null;
    return {
      apiBase: `${u.origin}/api/${m[1]}`,
      display: `${u.host}/t/${m[1]}`,
    };
  } catch {
    return null;
  }
}

function phaseLabel(phase: string): string {
  return (
    {
      waiting: "等待电脑配对",
      ready: "等待电脑确认方向",
      preparing: "电脑正在准备书稿",
      transferring: "正在传输",
      applying: "正在写入手机",
      done: "已完成",
      error: "出错了",
    }[phase] || phase
  );
}

export function PhonePairPage({
  url,
  bookPath,
  onClose,
  onImported,
}: {
  url: string;
  bookPath?: string | null;
  onClose: () => void;
  onImported: (path: string, full?: boolean) => void;
}) {
  const pair = useMemo(() => splitPair(url), [url]);
  const [snap, setSnap] = useState<TransferSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [imported, setImported] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState(false);
  const pairedOnce = useRef(false);

  useEffect(() => {
    if (!pair) {
      setError("这个二维码不是 Chapter 配对地址");
      return;
    }
    let alive = true;
    const run = async () => {
      try {
        const state = await api.syncHttpState(`${pair.apiBase}/state`);
        if (!alive) return;
        setSnap(state);
        setError("");
        if (!state.device && !pairedOnce.current) {
          pairedOnce.current = true;
          let manifest: unknown = null;
          if (!state.full && bookPath) {
            manifest = await api.syncManifest(bookPath).catch(() => null);
          }
          const next = await api.syncHttpPair(`${pair.apiBase}/pair`, {
            name: "Chapter 手机",
            platform: "android",
            model: "Android",
            appVersion: "chapter-app/1.9.10",
            manifest,
          });
          if (alive) setSnap(next);
        }
      } catch (e) {
        if (alive) setError(errText(e));
      }
    };
    void run();
    const timer = window.setInterval(() => void run(), 1200);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [bookPath, pair]);

  const directionText = snap?.direction === "phone_to_pc" ? "手机 → 电脑" : "电脑 → 手机";
  const comparison = snap?.comparison;
  const count =
    snap?.direction === "phone_to_pc"
      ? comparison?.changedPhoneToPc ?? 0
      : comparison?.changedPcToPhone ?? 0;
  const bytes =
    snap?.direction === "phone_to_pc"
      ? comparison?.changedBytesPhoneToPc ?? 0
      : comparison?.changedBytesPcToPhone ?? 0;

  const receive = async () => {
    if (!pair || busy || !snap) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.syncHttpImport(`${pair.apiBase}/download`);
      const parsed = JSON.parse(result) as { path: string; full?: boolean; appData?: string | null };
      if (parsed.appData) applyAppData(parsed.appData, !!parsed.full);
      else if (parsed.full) clearAppData();
      await api
        .syncHttpReceived(`${pair.apiBase}/received`, true, null)
        .catch(() => undefined);
      setImported(parsed.path);
      onImported(parsed.path, !!parsed.full);
    } catch (e) {
      const message = errText(e);
      await api
        .syncHttpReceived(`${pair.apiBase}/received`, false, message)
        .catch(() => undefined);
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (!pair || busy || !snap) return;
    if (!snap.full && !bookPath) {
      setError("先在 Chapter 里打开要传的那本书，再扫码配对。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const data = snap.full ? await api.exportFullPackage(collectAppData()) : await api.exportChapterpack(bookPath!);
      await api.syncHttpUpload(`${pair.apiBase}/upload`, data);
      setUploaded(true);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="backdrop transfer-phone phone-pair">
      <div className="modal glass phone-pair-modal" role="dialog" aria-modal="true">
        <div className="modal-head transfer-head">
          <div>
            <span className="transfer-eyebrow">CHAPTER / LOCAL TRANSFER</span>
            <h3>{imported ? "已经收进手机" : uploaded ? "已经传给电脑" : snap ? phaseLabel(snap.phase) : "正在连接电脑"}</h3>
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭">
            <Icon name="close" size={16} />
          </button>
        </div>

        <div className="phone-pair-body">
          {!pair ? (
            <p className="phone-pair-error">{error || "二维码地址不完整"}</p>
          ) : (
            <>
              <div className="phone-pair-route">
                <span>本次方向</span>
                <b>{directionText}</b>
                <em>{snap?.full ? "整台设备 · 全部书稿，不选书" : snap?.book?.title || "等待电脑选书"}</em>
              </div>

              {snap?.full ? (
                <div className="phone-pair-grid">
                  <div>
                    <span>传输方式</span>
                    <b>整台镜像 · 全量替换</b>
                  </div>
                  <div>
                    <span>接收端</span>
                    <b>先清空，再完整复制</b>
                  </div>
                </div>
              ) : (
              <div className="phone-pair-grid">
                <div>
                  <span>比较结果</span>
                  <b>
                    {comparison
                      ? `电脑较新 ${comparison.pcNewer + comparison.pcOnly} · 手机较新 ${comparison.phoneNewer + comparison.phoneOnly}`
                      : "正在读取"}
                  </b>
                </div>
                <div>
                  <span>这次要传</span>
                  <b>
                    {comparison
                      ? count === 0
                        ? "完全一致 · 可全量重传"
                        : `${count} 项 · ${fmtBytes(bytes)}`
                      : "—"}
                  </b>
                </div>
              </div>
              )}

              {(snap?.phase === "preparing" || snap?.phase === "transferring" || busy) && (
                <div className="phone-pair-progress is-indeterminate">
                  <span />
                </div>
              )}

              {error && <p className="phone-pair-error">{error}</p>}

              {snap?.phase === "ready" && (
                <p className="phone-pair-note">等电脑确认传输。</p>
              )}

              {snap?.phase === "transferring" && snap.direction === "pc_to_phone" && !imported && (
                <button className="btn btn-primary phone-pair-action" disabled={busy} onClick={() => void receive()}>
                  {busy ? "正在接收…" : "接收电脑书稿"}
                </button>
              )}

              {snap?.phase === "transferring" && snap.direction === "phone_to_pc" && !uploaded && (
                <>
                  <button
                    className="btn btn-primary phone-pair-action"
                    disabled={busy}
                    onClick={() => void send()}
                  >
                    {busy ? "正在打包并上传…" : "把手机书稿传给电脑"}
                  </button>
                  <p className="phone-pair-note">{snap.full ? "把整台书库与全站数据打包上传；电脑会先清空再完整接收。" : "把当前这本书打包上传。"}</p>
                </>
              )}

              {uploaded && (
                <p className="phone-pair-note ok">
                  手机书稿已经写到电脑。等电脑端落盘完成，就可以在电脑上的 Chapter 打开这本书。
                </p>
              )}

              {snap?.phase === "transferring" && snap.direction === "pc_to_phone" && busy && (
                <p className="phone-pair-note">正在接收，保持屏幕亮着，不要切走 Wi-Fi。</p>
              )}

              {imported && (
                <p className="phone-pair-note ok">
                  {snap?.full
                    ? "整台书库已经替换成电脑那边的版本。回书架就能看到全部书稿。"
                    : `书稿已经写进手机书库。可以关闭这里，回书架打开《${snap?.book?.title || "这本书"}》。`}
                </p>
              )}

              <p className="phone-pair-url">{pair.display}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
