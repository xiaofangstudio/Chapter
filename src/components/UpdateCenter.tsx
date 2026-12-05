import { useEffect, useState } from "react";
import { api, errText, type UpdateInfo } from "../lib/api";
import "./update.css";

type Phase = "hidden" | "tip" | "page" | "downloading" | "ready" | "error";

function isPhoneUA() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}
function isMac() {
  return /Mac OS X|Macintosh/i.test(navigator.userAgent);
}
function isLinux() {
  return /Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent);
}

function pickUrl(info: UpdateInfo): string {
  const d = info.downloads ?? {};
  if (isPhoneUA()) return d.android ?? "";
  if (isMac()) return d.macosArm || d.macos || "";
  if (isLinux()) return d.linux ?? "";
  return d.windows || d.windowsArm || "";
}

export function UpdateCenter() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [phase, setPhase] = useState<Phase>("hidden");
  const [progress, setProgress] = useState("");
  const [err, setErr] = useState("");
  const [path, setPath] = useState("");

  useEffect(() => {
    let alive = true;
    // 启动后等一下再查，别和首屏抢网络和帧
    const timer = window.setTimeout(async () => {
      try {
        const got = await api.updateCheck();
        if (!alive || !got) return;
        const ignored = await api.updateIgnored().catch(() => "");
        if (ignored && ignored === got.version) return;
        setInfo(got);
        setPhase("tip");
      } catch {
        /* 没网就当没有更新 */
      }
    }, 6000);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, []);

  const ignore = async () => {
    if (info) await api.updateIgnore(info.version).catch(() => undefined);
    setPhase("hidden");
  };

  const start = async () => {
    if (!info) return;
    const url = pickUrl(info);
    if (!url) {
      setErr("这个版本还没放对应平台的安装包");
      setPhase("error");
      return;
    }
    if (isPhoneUA()) {
      window.open(url, "_blank");
      return;
    }
    setPhase("downloading");
    setProgress("连接中…");
    try {
      const saved = await api.updateDownload(url);
      setPath(saved);
      setPhase("ready");
    } catch (e) {
      setErr(errText(e));
      setPhase("error");
    }
  };

  const install = async () => {
    try {
      await api.updateInstall(path);
    } catch (e) {
      setErr(errText(e));
      setPhase("error");
    }
  };

  if (phase === "hidden" || !info) return null;

  if (phase === "tip") {
    return (
      <div className="upd-tip" role="status">
        <div className="upd-tip-txt">
          <b>Chapter {info.version}</b>
          <span>有新版本，要不要看看改了什么</span>
        </div>
        <button className="upd-btn ghost" onClick={ignore}>
          忽略
        </button>
        <button className="upd-btn" onClick={() => setPhase("page")}>
          查看
        </button>
      </div>
    );
  }

  return (
    <div className="upd-page">
      <div className="upd-card">
        <div className="upd-badge">可用更新</div>
        <h1>
          Chapter <span>{info.version}</span>
        </h1>
        <p className="upd-sub">
          {info.date ? `${info.date} 发布 · ` : ""}你现在用的是旧版本
        </p>
        <div className="upd-notes">
          {info.notes ? info.notes.split("\n").filter(Boolean).map((line, i) => <p key={i}>{line}</p>) : <p>这个小版本主要是修问题、提速度。</p>}
        </div>

        {phase === "downloading" && (
          <div className="upd-progress">
            <span className="upd-spin" />
            <em>{progress}</em>
          </div>
        )}
        {phase === "ready" && <div className="upd-ok">下载好了，点下面开始安装，软件会自己关掉。</div>}
        {phase === "error" && <div className="upd-err">{err}</div>}

        <div className="upd-actions">
          {phase === "ready" ? (
            <button className="upd-btn primary big" onClick={install}>
              立即安装
            </button>
          ) : (
            <button className="upd-btn primary big" onClick={start} disabled={phase === "downloading"}>
              {isPhoneUA() ? "去下载" : phase === "downloading" ? "正在下载…" : "下载并安装"}
            </button>
          )}
          <button className="upd-btn ghost" onClick={() => setPhase("tip")} disabled={phase === "downloading"}>
            稍后
          </button>
          <button className="upd-btn ghost" onClick={ignore} disabled={phase === "downloading"}>
            忽略这个版本
          </button>
        </div>
      </div>
    </div>
  );
}
