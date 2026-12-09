// SPDX-FileCopyrightText: 2026 Bartosz Kuć
// SPDX-License-Identifier: MIT
//
// Daily automated check of every entry in the otwarteAPI.pl catalog.
// For each entry it sends one GET request to the entry's `url` (often the
// publisher's documentation page, not the API itself) and records whether
// the server answered. "Answered" means an HTTP status that shows the host is
// alive: 2xx, 3xx, 401, 403, 405 or 429. It does NOT mean the API returns
// correct data, and a missing answer does not prove the API is down: some
// publishers block requests from cloud servers such as GitHub's runners.
//
// Usage: node scripts/check-status.mjs <previous status.json or ""> <output file>
// Runs in GitHub Actions (.github/workflows/status.yml) and writes the result
// to the `status` branch; otwarteapi.pl reads it from there.

import { readFileSync, writeFileSync } from "node:fs";

const CATALOG = "https://otwarteapi.pl/.well-known/ai-catalog.json";
const UA = "otwarteapi-catalog-status/1.0 (+https://github.com/bartosz-kuc/otwarteapi-catalog)";
const TIMEOUT_MS = 30000;
const CONCURRENCY = 4;
const answered = (s) => (s >= 200 && s < 400) || [401, 403, 405, 429].includes(s);

const [prevPath, outPath] = process.argv.slice(2);
if (!outPath) { console.error("usage: check-status.mjs <previous.json|''> <out.json>"); process.exit(2); }
let prev = {};
try { if (prevPath) prev = JSON.parse(readFileSync(prevPath, "utf8")).entries || {}; } catch { prev = {}; }

const res = await fetch(CATALOG, { headers: { "User-Agent": UA } });
if (!res.ok) { console.error(`catalog: HTTP ${res.status}`); process.exit(1); }
const entries = (await res.json()).entries || [];
if (entries.length < 10) { console.error(`catalog: only ${entries.length} entries, refusing to write`); process.exit(1); }

async function probe(url) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" }, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
      try { await r.body?.cancel(); } catch { /* body already closed */ }
      if (answered(r.status) || attempt === 2) return { status: r.status, error: null };
    } catch (e) {
      if (attempt === 2) return { status: null, error: String(e?.name === "TimeoutError" ? "timeout" : e?.cause?.code || e?.name || "error") };
    }
    await new Promise((ok) => setTimeout(ok, 5000));
  }
}

const now = new Date();
const today = now.toISOString().slice(0, 10);
const out = {};
let i = 0;
async function worker() {
  while (i < entries.length) {
    const e = entries[i++];
    const slug = String(e.identifier || "").split(":").pop();
    if (!slug || !e.url) continue;
    const r = await probe(e.url);
    const ok = r.status != null && answered(r.status);
    out[slug] = {
      url: e.url,
      checkedAt: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
      responded: ok,
      httpStatus: r.status,
      error: r.error,
      lastResponded: ok ? today : (prev[slug] && prev[slug].lastResponded) || null,
    };
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

const sorted = Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]));
const n = Object.values(sorted).filter((x) => x.responded).length;
writeFileSync(outPath, JSON.stringify({
  generatedAt: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
  catalog: CATALOG,
  method: "One GET request per entry to its url from a GitHub Actions runner. responded = HTTP 2xx, 3xx, 401, 403, 405 or 429. This says the host answered, not that the API returns correct data; a failed check can also mean the publisher blocks cloud servers.",
  summary: { entries: Object.keys(sorted).length, responded: n },
  entries: sorted,
}, null, 1) + "\n");
console.log(`checked ${Object.keys(sorted).length} entries, ${n} responded`);
