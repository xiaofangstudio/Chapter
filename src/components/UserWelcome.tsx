import { companionDays } from "../lib/welcome";
import { greetingForHour, weatherEmoji, type LocalProfile } from "../lib/profile";
import { getUiLanguage, t, tf } from "../lib/i18n";
import { isStyledLanguage } from "../lib/i18n-style";
import { isScriptLanguage, scriptText } from "../lib/i18n-script";

export function UserAvatar({
  profile,
  size = 48,
  className = "",
}: {
  profile: LocalProfile;
  size?: number;
  className?: string;
}) {
  const rawName = profile.name.trim() || "小方工作室";
  const lang = getUiLanguage();
  const name = isScriptLanguage(lang) ? scriptText(lang, rawName) : rawName;
  return (
    <span
      className={`user-avatar${className ? ` ${className}` : ""}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {profile.avatar ? (
        <img src={profile.avatar} alt="" />
      ) : (
        <i style={{ fontSize: Math.round(size * 0.42) }}>{Array.from(name)[0] || "·"}</i>
      )}
    </span>
  );
}

const CN_DIGITS = "零一二三四五六七八九";

function chineseNumber(value: number): string {
  if (value < 10) return CN_DIGITS[value];
  if (value < 20) return `十${value % 10 ? CN_DIGITS[value % 10] : ""}`;
  if (value < 100) {
    return `${CN_DIGITS[Math.floor(value / 10)]}十${value % 10 ? CN_DIGITS[value % 10] : ""}`;
  }
  return String(value);
}

/** 鲁迅/文言里不写 19°C，写成十九度。 */
function styledTemperature(raw: string): string {
  const n = Number(raw.replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(n)) return raw;
  const rounded = Math.round(n);
  return `${chineseNumber(Math.abs(rounded))}度`;
}

/** 本地作者名片 + 时间问候 + 天气温度 + 陪你第几天。 */
export function UserWelcome({
  profile,
  variant = "hero",
}: {
  profile: LocalProfile;
  variant?: "hero" | "workbench";
}) {
  const ui = getUiLanguage();
  const name = profile.name.trim() || "小方工作室";
  const shownName = isScriptLanguage(ui) ? scriptText(ui, name) : name;
  const rawWeather = profile.weather.trim() || "晴朗";
  const weather = ui === "zh" || isStyledLanguage(ui) ? rawWeather : t(rawWeather);
  const tempRaw = profile.temperature.trim() || "14";
  const temp = /[°℃]/.test(tempRaw) || /度$/.test(tempRaw) ? tempRaw : `${tempRaw}°C`;
  const shownTemp = isStyledLanguage(ui) ? styledTemperature(tempRaw) : temp;
  const hour = new Date().getHours();
  const days = companionDays();
  const showAvatar = profile.showAvatar !== false;
  const comma = ui === "zh" || ui === "zhTW" || ui === "ja" || ui === "cat" || ui === "luxun" || ui === "wenyan" ? "，" : ", ";
  const greeting = t(greetingForHour(hour));

  return (
    <div className={`user-welcome user-welcome-${variant}${showAvatar ? "" : " user-welcome-no-avatar"}`}>
      {showAvatar && <UserAvatar profile={profile} size={variant === "hero" ? 54 : 42} />}
      <div className="user-welcome-copy">
        <div className="user-welcome-line">
          <strong>{greeting}{comma}{shownName}</strong>
          <span className="user-welcome-emoji">{weatherEmoji(weather, hour)}</span>
        </div>
        <span className="user-welcome-sub">
          {tf("今天天气{weather}，{temp}", { weather, temp: shownTemp })}
          <i>·</i>
          {tf("Chapter 陪你第 {days} 天", { days })}
        </span>
      </div>
    </div>
  );
}
