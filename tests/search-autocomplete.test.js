import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_AUTOCOMPLETE_LIMIT,
  MAX_AUTOCOMPLETE_LIMIT,
  MIN_AUTOCOMPLETE_LIMIT,
  fetchAutocompleteSuggestions,
  formatDisplayUrl,
  getFaviconUrl,
} from "../src/widgets/search/autocomplete.js";

test("formatDisplayUrl strips http/https schemes and trailing slashes", () => {
  assert.equal(formatDisplayUrl("https://github.com/user/repo/"), "github.com/user/repo");
  assert.equal(formatDisplayUrl("http://localhost:3000/"), "localhost:3000");
});

test("getFaviconUrl builds Chrome _favicon URL when runtime is available", () => {
  const originalChrome = globalThis.chrome;
  globalThis.chrome = {
    runtime: {
      id: "ext-id",
      getURL: (path) => `chrome-extension://ext-id${path}`,
    },
  };
  try {
    assert.equal(
      getFaviconUrl("https://github.com/user/repo", 32),
      "chrome-extension://ext-id/_favicon/?pageUrl=https%3A%2F%2Fgithub.com%2Fuser%2Frepo&size=32",
    );
  } finally {
    globalThis.chrome = originalChrome;
  }
});

test("fetchAutocompleteSuggestions merges, deduplicates, and prioritizes bookmarks", async () => {
  const originalChrome = globalThis.chrome;
  globalThis.chrome = {
    bookmarks: {
      async search() {
        return [
          { id: "b1", title: "GitHub Dashboard", url: "https://github.com/" },
          { id: "b2", title: "Bookmarklet", url: "javascript:alert(1)" },
        ];
      },
    },
    history: {
      async search() {
        return [
          { id: "h1", title: "GitHub", url: "https://github.com", visitCount: 25, lastVisitTime: 200 },
          { id: "h2", title: "GitHub Docs", url: "https://docs.github.com/en", visitCount: 5, lastVisitTime: 100 },
        ];
      },
    },
  };

  try {
    const results = await fetchAutocompleteSuggestions("git", {
      bookmarks: true,
      history: true,
      limit: 5,
    });
    assert.equal(results.length, 2);
    assert.equal(results[0].source, "bookmark");
    assert.equal(results[0].url, "https://github.com/");
    assert.equal(results[1].source, "history");
    assert.equal(results[1].url, "https://docs.github.com/en");
  } finally {
    globalThis.chrome = originalChrome;
  }
});

test("fetchAutocompleteSuggestions returns empty array when disabled or blank", async () => {
  assert.deepEqual(
    await fetchAutocompleteSuggestions("   ", { bookmarks: true, history: true }),
    [],
  );
  assert.deepEqual(
    await fetchAutocompleteSuggestions("g", { bookmarks: false, history: false }),
    [],
  );
});

test("fetchAutocompleteSuggestions respects and clamps limit option", async () => {
  const originalChrome = globalThis.chrome;
  const manyBookmarks = Array.from({ length: 15 }, (_, idx) => ({
    id: `b${idx}`,
    title: `Git Item ${idx}`,
    url: `https://example.com/git/${idx}`,
  }));
  globalThis.chrome = {
    bookmarks: {
      async search() {
        return manyBookmarks;
      },
    },
  };

  try {
    const limited = await fetchAutocompleteSuggestions("git", {
      bookmarks: true,
      limit: 3,
    });
    assert.equal(limited.length, 3);

    const clampedLow = await fetchAutocompleteSuggestions("git", {
      bookmarks: true,
      limit: 0,
    });
    assert.equal(clampedLow.length, MIN_AUTOCOMPLETE_LIMIT);

    const clampedHigh = await fetchAutocompleteSuggestions("git", {
      bookmarks: true,
      limit: 99,
    });
    assert.equal(clampedHigh.length, MAX_AUTOCOMPLETE_LIMIT);

    const fallbackDefault = await fetchAutocompleteSuggestions("git", {
      bookmarks: true,
      limit: Number.NaN,
    });
    assert.equal(fallbackDefault.length, DEFAULT_AUTOCOMPLETE_LIMIT);
  } finally {
    globalThis.chrome = originalChrome;
  }
});

test("fetchAutocompleteSuggestions groups repeated history entries with same path and title", async () => {
  const originalChrome = globalThis.chrome;
  globalThis.chrome = {
    history: {
      async search() {
        return [
          {
            id: "h1",
            title: "Project Report - Google Docs",
            url: "https://docs.google.com/document/d/abc/edit?tab=t.0#heading=h.1",
            visitCount: 5,
            lastVisitTime: 100,
          },
          {
            id: "h2",
            title: "Project Report - Google Docs",
            url: "https://docs.google.com/document/d/abc/edit?tab=t.0#heading=h.2",
            visitCount: 3,
            lastVisitTime: 300,
          },
          {
            id: "h3",
            title: "Project Report - Google Docs",
            url: "https://docs.google.com/document/d/abc/edit?usp=sharing",
            visitCount: 2,
            lastVisitTime: 200,
          },
          {
            id: "h4",
            title: "Project Chat",
            url: "https://www.facebook.com/messages/t/123",
            visitCount: 1,
            lastVisitTime: 150,
          },
        ];
      },
    },
  };

  try {
    const results = await fetchAutocompleteSuggestions("project", {
      history: true,
      limit: 6,
    });
    assert.equal(results.length, 2);
    assert.equal(results[0].count, 3);
    assert.equal(
      results[0].url,
      "https://docs.google.com/document/d/abc/edit?tab=t.0#heading=h.2",
    );
    assert.equal(results[1].count, 1);
  } finally {
    globalThis.chrome = originalChrome;
  }
});

test("fetchAutocompleteSuggestions prioritizes frequent recent history over unvisited bookmarks", async () => {
  const originalChrome = globalThis.chrome;
  const now = Date.now();
  globalThis.chrome = {
    bookmarks: {
      async search() {
        return [
          {
            id: "b1",
            title: "Canva",
            url: "https://www.canva.com",
            dateAdded: now - 1000,
          },
        ];
      },
    },
    history: {
      async search() {
        return [
          {
            id: "h1",
            title: "Claude",
            url: "https://claude.ai/new",
            visitCount: 40,
            lastVisitTime: now - 60_000,
          },
        ];
      },
    },
  };

  try {
    const results = await fetchAutocompleteSuggestions("c", {
      bookmarks: true,
      history: true,
      limit: 6,
    });
    assert.equal(results.length, 2);
    assert.equal(results[0].url, "https://claude.ai/new");
    assert.equal(results[1].url, "https://www.canva.com");
  } finally {
    globalThis.chrome = originalChrome;
  }
});
