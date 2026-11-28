/** 今日天气：先按 IP 取坐标，再走 Open-Meteo；失败时沿用上一次缓存。 */

export interface AutoWeather {
  weather: string;
  temperature: string;
  city?: string;
  at: number;
}

const CACHE_KEY = "chapter.weather.auto";
const TTL = 30 * 60 * 1000;

const WMO: Record<number, string> = {
  0: "晴",
  1: "晴间多云",
  2: "多云",
  3: "阴",
  45: "有雾",
  48: "雾凇",
  51: "小毛毛雨",
  53: "毛毛雨",
  55: "大毛毛雨",
  56: "冻毛毛雨",
  57: "强冻毛毛雨",
  61: "小雨",
  63: "中雨",
  65: "大雨",
  66: "冻雨",
  67: "强冻雨",
  71: "小雪",
  73: "中雪",
  75: "大雪",
  77: "雪粒",
  80: "小阵雨",
  81: "阵雨",
  82: "强阵雨",
  85: "小阵雪",
  86: "大阵雪",
  95: "雷阵雨",
  96: "雷阵雨伴冰雹",
  99: "强雷暴伴冰雹",
};

function readCache(): AutoWeather | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AutoWeather;
    if (!parsed.weather || !parsed.temperature) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(value: AutoWeather) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(value));
  } catch {
    /* 存不下就算了 */
  }
}

export function cachedWeather(): AutoWeather | null {
  const cached = readCache();
  if (!cached) return null;
  if (Date.now() - cached.at > TTL * 6) return null;
  return cached;
}

async function fetchJson(url: string, ms = 6500): Promise<any> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    window.clearTimeout(timer);
  }
}

async function locate(): Promise<{ lat: number; lon: number; city?: string }> {
  const providers = ["https://ipwho.is/", "https://ipapi.co/json/", "https://geolocation-db.com/json/"];
  const read = async (url: string) => {
    const data = await fetchJson(url, 4500);
    const lat = Number(data.latitude);
    const lon = Number(data.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("no coordinates");
    return { lat, lon, city: String(data.city || data.region || "") || undefined };
  };
  try {
    // 三家 IP 定位并发，谁先给出坐标用谁；单家 429 不会把首屏拖十几秒。
    return await Promise.any(providers.map(read));
  } catch {
    // 都拿不到时回到用户常用所在地（深圳），至少不把天气空着。
    return { lat: 22.5431, lon: 114.0579, city: "深圳" };
  }
}

export async function autoWeather(): Promise<AutoWeather | null> {
  try {
    const { lat, lon, city } = await locate();
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      "&current=temperature_2m,weather_code&timezone=auto";
    const data = await fetchJson(url, 8000);
    const temp = Number(data?.current?.temperature_2m);
    const code = Number(data?.current?.weather_code);
    if (!Number.isFinite(temp)) return null;
    const result: AutoWeather = {
      weather: WMO[code] ?? "多云",
      temperature: `${Math.round(temp)}`,
      city,
      at: Date.now(),
    };
    writeCache(result);
    return result;
  } catch {
    return null;
  }
}

export function needRefresh(weather: AutoWeather | null): boolean {
  return !weather || Date.now() - weather.at > TTL;
}
