export const PINNED_BOOK_KEY = "chapter.pinnedBook";

/** 全局只保留一本置顶书：极简书架与工作台共用同一个 key。 */
export function readPinnedBook(): string {
  try {
    return localStorage.getItem(PINNED_BOOK_KEY) || "";
  } catch {
    return "";
  }
}

export function writePinnedBook(path: string): void {
  try {
    if (path) localStorage.setItem(PINNED_BOOK_KEY, path);
    else localStorage.removeItem(PINNED_BOOK_KEY);
  } catch {
    // 本地存储不可用时，置顶只在本次会话内生效。
  }
}

export function sortBooksWithPin<T extends { path: string }>(books: T[], pin: string): T[] {
  if (!pin) return books;
  const index = books.findIndex((b) => b.path === pin);
  if (index <= 0) return books;
  const pinned = books[index];
  return [pinned, ...books.slice(0, index), ...books.slice(index + 1)];
}
