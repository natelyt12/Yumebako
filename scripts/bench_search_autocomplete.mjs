/**
 * Benchmark measuring `fetchAutocompleteSuggestions` CPU cost and call count
 * across typing speeds (slow, fast, burst/key-repeat) and debounce settings.
 *
 * Usage: node scripts/bench_search_autocomplete.mjs
 */

import { performance } from "node:perf_hooks";
import { fetchAutocompleteSuggestions } from "../src/widgets/search/autocomplete.js";

function buildMockDataset(bookmarkCount, historyCount) {
  const words = [
    "claude",
    "chatgpt",
    "canva",
    "colab",
    "github",
    "google",
    "genshin",
    "youtube",
    "reddit",
    "spotify",
    "docs",
    "project",
  ];
  const bookmarks = Array.from({ length: bookmarkCount }, (_, i) => {
    const w = words[i % words.length];
    return {
      id: `bm-${i}`,
      title: `${w} workspace ${i}`,
      url: `https://${w}.example.com/path/${i}`,
      dateAdded: Date.now() - i * 86_400_000,
    };
  });
  const history = Array.from({ length: historyCount }, (_, i) => {
    const w = words[i % words.length];
    return {
      id: `hs-${i}`,
      title: `${w} page ${i % 120}`,
      url: `https://${w}.example.com/doc/${i % 120}?tab=${i % 5}#h=${i}`,
      visitCount: (i % 40) + 1,
      lastVisitTime: Date.now() - i * 60_000,
    };
  });
  return { bookmarks, history };
}

function installMockChrome({ bookmarks, history }, apiDelayMs = 2) {
  const stats = { bookmarkCalls: 0, historyCalls: 0 };
  globalThis.chrome = {
    bookmarks: {
      async search(query) {
        stats.bookmarkCalls += 1;
        const lower = query.toLowerCase();
        if (apiDelayMs > 0) await new Promise((r) => setTimeout(r, apiDelayMs));
        return bookmarks.filter(
          (b) =>
            b.title.toLowerCase().includes(lower) ||
            b.url.toLowerCase().includes(lower),
        );
      },
    },
    history: {
      async search({ text, maxResults }) {
        stats.historyCalls += 1;
        const lower = text.toLowerCase();
        if (apiDelayMs > 0) await new Promise((r) => setTimeout(r, apiDelayMs));
        const matched = [];
        for (const h of history) {
          if (
            h.title.toLowerCase().includes(lower) ||
            h.url.toLowerCase().includes(lower)
          ) {
            matched.push(h);
            if (matched.length >= maxResults) break;
          }
        }
        return matched;
      },
    },
  };
  return stats;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx];
}

async function benchSingleCallLatency(label, bookmarkCount, historyCount) {
  const dataset = buildMockDataset(bookmarkCount, historyCount);
  installMockChrome(dataset, 0);
  const queries = ["c", "cl", "cla", "clau", "claud", "claude", "g", "gi", "git", "ge"];
  const samples = [];

  for (let round = 0; round < 5; round++) {
    for (const q of queries) {
      const t0 = performance.now();
      await fetchAutocompleteSuggestions(q, {
        bookmarks: true,
        history: true,
        limit: 6,
      });
      samples.push(performance.now() - t0);
    }
  }

  samples.sort((a, b) => a - b);
  const p50 = percentile(samples, 0.5);
  const p95 = percentile(samples, 0.95);
  const max = samples[samples.length - 1];
  console.log(
    `[CPU/Call] ${label.padEnd(28)} | p50=${p50.toFixed(2)}ms | p95=${p95.toFixed(2)}ms | max=${max.toFixed(2)}ms`,
  );
}

async function simulateTyping({ label, intervalMs, debounceMs, text = "claude project" }) {
  const dataset = buildMockDataset(500, 5000);
  const stats = installMockChrome(dataset, 2);

  let reqSeq = 0;
  let rendered = 0;
  let discarded = 0;
  let timer = null;
  let totalCpuMs = 0;

  const trigger = (q) => {
    const run = async () => {
      const id = ++reqSeq;
      const t0 = performance.now();
      await fetchAutocompleteSuggestions(q, {
        bookmarks: true,
        history: true,
        limit: 6,
      });
      totalCpuMs += performance.now() - t0;
      if (id !== reqSeq) {
        discarded += 1;
        return;
      }
      rendered += 1;
    };

    if (debounceMs <= 0) {
      run();
    } else {
      clearTimeout(timer);
      timer = setTimeout(run, debounceMs);
    }
  };

  for (let i = 1; i <= text.length; i++) {
    trigger(text.slice(0, i));
    await new Promise((r) => setTimeout(r, intervalMs));
  }

  // Wait for in-flight / debounced tail to settle
  await new Promise((r) => setTimeout(r, debounceMs + 40));

  const totalApiCalls = stats.bookmarkCalls + stats.historyCalls;
  console.log(
    `${label.padEnd(32)} | keys=${String(text.length).padStart(2)} | apiCalls=${String(totalApiCalls).padStart(2)} | rendered=${String(rendered).padStart(2)} | discarded=${String(discarded).padStart(2)} | cpu=${totalCpuMs.toFixed(2)}ms`,
  );
}

console.log("=== 1. Chi phi CPU cho moi lan goi fetchAutocompleteSuggestions (JS) ===");
await benchSingleCallLatency("Nho (200 BM, 1k HS)", 200, 1000);
await benchSingleCallLatency("Trung binh (500 BM, 5k HS)", 500, 5000);
await benchSingleCallLatency("Lon (2k BM, 20k HS)", 2000, 20000);

console.log("\n=== 2. Mo phong go 'claude project' (14 phim) voi Chrome API ~2ms ===");
for (const [name, interval] of [
  ["Go cham (180ms/phim)", 180],
  ["Go nhanh (75ms/phim)", 75],
  ["Go cuc nhanh / giu phim (30ms)", 30],
]) {
  await simulateTyping({ label: `${name} [0ms]`, intervalMs: interval, debounceMs: 0 });
  await simulateTyping({ label: `${name} [40ms]`, intervalMs: interval, debounceMs: 40 });
}
