/** 版本管理总开关：默认关，免得一本书随手攒出好几个 G 的历史。 */
const KEY = "chapter.git.enabled";

export function gitEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setGitEnabled(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* 隐私模式里写不进去也不该拦着人用软件 */
  }
}
