/**
 * Local-only autocomplete provider querying Chrome bookmarks and history.
 * Never sends search queries to external autocomplete endpoints.
 */

// Số lượng gợi ý autocomplete tối đa mặc định và giới hạn cho phép
export const DEFAULT_AUTOCOMPLETE_LIMIT = 6;
export const MIN_AUTOCOMPLETE_LIMIT = 1;
export const MAX_AUTOCOMPLETE_LIMIT = 10;

/**
 * Build a local Chrome MV3 favicon URL for a suggestion, or null outside extension runtime.
 * @param {string} pageUrl
 * @param {number} [size=32]
 * @returns {string|null}
 */
export function getFaviconUrl(pageUrl, size = 32) {
  if (
    !pageUrl ||
    typeof chrome === "undefined" ||
    !chrome?.runtime?.id ||
    typeof chrome?.runtime?.getURL !== "function"
  ) {
    return null;
  }
  const url = new URL(chrome.runtime.getURL("/_favicon/"));
  url.searchParams.set("pageUrl", pageUrl);
  url.searchParams.set("size", String(size));
  return url.toString();
}

/**
 * Strip protocol and trailing slash for compact suggestion display.
 * @param {string} rawUrl
 * @returns {string}
 */
export function formatDisplayUrl(rawUrl) {
  if (typeof rawUrl !== "string") return "";
  return rawUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

function normalizeDedupKey(rawUrl) {
  return String(rawUrl || "").trim().replace(/\/+$/, "").toLowerCase();
}

function getGroupKey(item) {
  try {
    const parsed = new URL(item.url);
    const basePath = `${parsed.origin}${parsed.pathname}`
      .replace(/\/+$/, "")
      .toLowerCase();
    const normTitle = (item.title || "").trim().toLowerCase();
    return `${basePath}::${normTitle}`;
  } catch {
    return normalizeDedupKey(item.url);
  }
}

function isHttpUrl(rawUrl) {
  return typeof rawUrl === "string" && /^https?:\/\//i.test(rawUrl.trim());
}

function scoreMatch(item, lowerQuery, now = Date.now()) {
  const title = (item.title || "").toLowerCase();
  const display = (item.displayUrl || "").toLowerCase();
  const hostNoWww = display.replace(/^www\./, "");
  let score = item.source === "bookmark" ? 18 : 0;

  if (title === lowerQuery) score += 90;
  else if (title.startsWith(lowerQuery)) score += 55;
  else if (title.includes(` ${lowerQuery}`)) score += 40;
  else if (title.includes(lowerQuery)) score += 20;

  if (display.startsWith(lowerQuery) || hostNoWww.startsWith(lowerQuery)) {
    score += 50;
  } else if (display.includes(lowerQuery)) {
    score += 18;
  }

  // Slight preference for shallow/root URLs over deep sub-paths on the same host.
  const slashIdx = hostNoWww.indexOf("/");
  const pathRest = slashIdx === -1 ? "" : hostNoWww.slice(slashIdx + 1);
  if (!pathRest || (!pathRest.includes("/") && pathRest.length <= 12)) {
    score += 10;
  }

  if (typeof item.visitCount === "number" && item.visitCount > 0) {
    score += Math.min(32, Math.log2(item.visitCount + 1) * 5.5);

    if (typeof item.lastVisitTime === "number" && item.lastVisitTime > 0) {
      const ageHours = Math.max(0, (now - item.lastVisitTime) / 3600000);
      if (ageHours < 1) score += 24;
      else if (ageHours < 24) score += 18;
      else if (ageHours < 168) score += 11;
      else if (ageHours < 720) score += 5;
    }
  }
  return score;
}

// Thời gian giữ cache bookmarks/history trong bộ nhớ (ms)
const CACHE_TTL_MS = 60_000;
const HISTORY_CACHE_LIMIT = 1500;

let cachedChromeRef = null;
let cachedBookmarks = null;
let cachedBookmarksAt = 0;
let bookmarksWarmPromise = null;
let cachedHistory = null;
let cachedHistoryAt = 0;
let historyWarmPromise = null;

function ensureCacheScope() {
  const ref = typeof chrome !== "undefined" ? chrome : null;
  if (ref !== cachedChromeRef) {
    cachedChromeRef = ref;
    cachedBookmarks = null;
    cachedBookmarksAt = 0;
    bookmarksWarmPromise = null;
    cachedHistory = null;
    cachedHistoryAt = 0;
    historyWarmPromise = null;
  }
}

function flattenBookmarkTree(nodes, out) {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes) {
    if (isHttpUrl(node?.url)) {
      out.push({
        id: `bm:${node.id || node.url}`,
        title: (node.title || "").trim() || formatDisplayUrl(node.url),
        url: node.url,
        displayUrl: formatDisplayUrl(node.url),
        source: "bookmark",
        visitCount: 0,
        lastVisitTime: node.dateAdded || 0,
      });
    }
    if (Array.isArray(node?.children)) {
      flattenBookmarkTree(node.children, out);
    }
  }
}

/**
 * Preload bookmarks and recent history into memory (e.g. on search focus)
 * so subsequent keystrokes filter in <1ms without queuing Chrome History SQLite scans.
 *
 * @param {Object} [options]
 * @param {boolean} [options.bookmarks=false]
 * @param {boolean} [options.history=false]
 * @returns {Promise<void>}
 */
export async function warmAutocompleteCache(options = {}) {
  const { bookmarks = false, history = false } = options;
  ensureCacheScope();
  const now = Date.now();
  const tasks = [];

  if (
    bookmarks &&
    typeof chrome !== "undefined" &&
    typeof chrome?.bookmarks?.getTree === "function" &&
    (!cachedBookmarks || now - cachedBookmarksAt > CACHE_TTL_MS)
  ) {
    if (!bookmarksWarmPromise) {
      bookmarksWarmPromise = (async () => {
        try {
          const tree = await chrome.bookmarks.getTree();
          const flat = [];
          flattenBookmarkTree(tree, flat);
          cachedBookmarks = flat;
          cachedBookmarksAt = Date.now();
        } catch {
          cachedBookmarks = null;
        } finally {
          bookmarksWarmPromise = null;
        }
      })();
    }
    tasks.push(bookmarksWarmPromise);
  }

  if (
    history &&
    typeof chrome !== "undefined" &&
    typeof chrome?.history?.search === "function" &&
    (!cachedHistory || now - cachedHistoryAt > CACHE_TTL_MS)
  ) {
    if (!historyWarmPromise) {
      historyWarmPromise = (async () => {
        try {
          const items = await chrome.history.search({
            text: "",
            startTime: 0,
            maxResults: HISTORY_CACHE_LIMIT,
          });
          if (Array.isArray(items)) {
            cachedHistory = items
              .filter((entry) => isHttpUrl(entry?.url))
              .map((entry) => ({
                id: `hs:${entry.id || entry.url}`,
                title: (entry.title || "").trim() || formatDisplayUrl(entry.url),
                url: entry.url,
                displayUrl: formatDisplayUrl(entry.url),
                source: "history",
                visitCount: entry.visitCount || 0,
                lastVisitTime: entry.lastVisitTime || 0,
              }));
            cachedHistoryAt = Date.now();
          }
        } catch {
          cachedHistory = null;
        } finally {
          historyWarmPromise = null;
        }
      })();
    }
    tasks.push(historyWarmPromise);
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

function filterCachedItems(items, query, maxItems) {
  const lower = query.toLowerCase();
  const matched = [];
  for (const item of items) {
    if (
      item.title.toLowerCase().includes(lower) ||
      item.url.toLowerCase().includes(lower)
    ) {
      matched.push(item);
      if (matched.length >= maxItems) break;
    }
  }
  return matched;
}

async function queryBookmarks(query, maxResults) {
  ensureCacheScope();
  if (bookmarksWarmPromise) await bookmarksWarmPromise;
  const bookmarkCap = Math.max(maxResults * 6, 40);
  if (cachedBookmarks && Date.now() - cachedBookmarksAt <= CACHE_TTL_MS) {
    return filterCachedItems(cachedBookmarks, query, bookmarkCap);
  }

  if (typeof chrome === "undefined" || typeof chrome?.bookmarks?.search !== "function") {
    return [];
  }
  try {
    const items = await chrome.bookmarks.search(query);
    if (!Array.isArray(items)) return [];
    const results = [];
    for (const entry of items) {
      if (!isHttpUrl(entry?.url)) continue;
      results.push({
        id: `bm:${entry.id || entry.url}`,
        title: (entry.title || "").trim() || formatDisplayUrl(entry.url),
        url: entry.url,
        displayUrl: formatDisplayUrl(entry.url),
        source: "bookmark",
        visitCount: 0,
        lastVisitTime: entry.dateAdded || 0,
      });
      if (results.length >= bookmarkCap) break;
    }
    return results;
  } catch {
    return [];
  }
}

async function queryHistory(query, maxResults) {
  ensureCacheScope();
  if (historyWarmPromise) await historyWarmPromise;
  const historyCap = Math.max(maxResults * 4, 24);
  if (cachedHistory && Date.now() - cachedHistoryAt <= CACHE_TTL_MS) {
    return filterCachedItems(cachedHistory, query, historyCap);
  }

  if (typeof chrome === "undefined" || typeof chrome?.history?.search !== "function") {
    return [];
  }
  try {
    const items = await chrome.history.search({
      text: query,
      startTime: 0,
      maxResults: historyCap,
    });
    if (!Array.isArray(items)) return [];
    return items
      .filter((entry) => isHttpUrl(entry?.url))
      .map((entry) => ({
        id: `hs:${entry.id || entry.url}`,
        title: (entry.title || "").trim() || formatDisplayUrl(entry.url),
        url: entry.url,
        displayUrl: formatDisplayUrl(entry.url),
        source: "history",
        visitCount: entry.visitCount || 0,
        lastVisitTime: entry.lastVisitTime || 0,
      }));
  } catch {
    return [];
  }
}

/**
 * Fetch and rank local autocomplete suggestions from bookmarks and/or history.
 *
 * @param {string} query
 * @param {Object} [options]
 * @param {boolean} [options.bookmarks=false]
 * @param {boolean} [options.history=false]
 * @param {number} [options.limit=6]
 * @returns {Promise<Array<{ id: string, title: string, url: string, displayUrl: string, source: "bookmark"|"history", count: number }>>}
 */
export async function fetchAutocompleteSuggestions(query, options = {}) {
  const {
    bookmarks = false,
    history = false,
    limit = DEFAULT_AUTOCOMPLETE_LIMIT,
  } = options;
  const trimmed = typeof query === "string" ? query.trim() : "";
  if (!trimmed || (!bookmarks && !history)) {
    return [];
  }

  const parsedLimit = Number(limit);
  const safeLimit = Number.isFinite(parsedLimit)
    ? Math.max(
        MIN_AUTOCOMPLETE_LIMIT,
        Math.min(MAX_AUTOCOMPLETE_LIMIT, Math.floor(parsedLimit)),
      )
    : DEFAULT_AUTOCOMPLETE_LIMIT;

  const [bookmarkItems, historyItems] = await Promise.all([
    bookmarks ? queryBookmarks(trimmed, safeLimit) : Promise.resolve([]),
    history ? queryHistory(trimmed, safeLimit) : Promise.resolve([]),
  ]);

  const byUrl = new Map();
  for (const item of [...bookmarkItems, ...historyItems]) {
    const key = normalizeDedupKey(item.url);
    if (!key) continue;
    const existing = byUrl.get(key);
    if (!existing) {
      byUrl.set(key, item);
    } else if (existing.source !== "bookmark" && item.source === "bookmark") {
      // Preserve visit metadata while prioritizing bookmark badge
      byUrl.set(key, {
        ...item,
        visitCount: existing.visitCount,
        lastVisitTime: existing.lastVisitTime,
      });
    }
  }

  // Group repeated entries sharing the same origin + pathname + title (e.g. docs/pages differing only by #hash or ?query)
  const grouped = new Map();
  for (const item of byUrl.values()) {
    const groupKey = getGroupKey(item);
    const existing = grouped.get(groupKey);
    if (!existing) {
      grouped.set(groupKey, { ...item, count: 1 });
      continue;
    }
    const nextCount = existing.count + 1;
    const preferIncoming =
      (existing.source !== "bookmark" && item.source === "bookmark") ||
      (existing.source === item.source &&
        (item.lastVisitTime || 0) > (existing.lastVisitTime || 0));
    const chosen = preferIncoming ? item : existing;
    grouped.set(groupKey, {
      ...chosen,
      visitCount: Math.max(existing.visitCount || 0, item.visitCount || 0),
      lastVisitTime: Math.max(existing.lastVisitTime || 0, item.lastVisitTime || 0),
      count: nextCount,
    });
  }

  const now = Date.now();
  const lowerQuery = trimmed.toLowerCase();
  const scored = Array.from(grouped.values()).map((item) => ({
    ...item,
    score: scoreMatch(item, lowerQuery, now),
  }));
  return scored
    .sort((a, b) => {
      const diff = b.score - a.score;
      if (diff !== 0) return diff;
      return (b.lastVisitTime || 0) - (a.lastVisitTime || 0);
    })
    .slice(0, safeLimit)
    .map(({ id, title, url, displayUrl, source, count, score }) => ({
      id,
      title,
      url,
      displayUrl,
      source,
      count,
      score,
    }));
}
