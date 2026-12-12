"use strict";
/** חילוץ קישורים מהודעות - כדי להציע להציג אותם כקישורים לחיצים. */

const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
const HREF_RE = /href\s*=\s*["'](https?:\/\/[^"']+)["']/gi;
const MAX_LINKS = 15;

function unescapeHtml(s) {
  return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'");
}

/** תווית שמראה לאן הקישור מוביל באמת (האתר + תחילת הנתיב), כדי שלא יוטעו. */
function label(url) {
  try {
    const u = new URL(url);
    let path = u.pathname.replace(/\/+$/, "");
    if (path.length > 30) path = path.slice(0, 30) + "…";
    return (u.host.toLowerCase().replace(/^www\./, "") + path) || url.slice(0, 50);
  } catch {
    return url.slice(0, 50);
  }
}

/** [{url, label}] - קישורים ייחודיים (http/https בלבד) מטקסט רגיל ומ-HTML. */
function extract(...texts) {
  const seen = new Set(), out = [];
  for (const text of texts) {
    if (!text) continue;
    const cands = [...text.matchAll(HREF_RE)].map((m) => m[1]).concat([...text.matchAll(URL_RE)].map((m) => m[0]));
    for (let url of cands) {
      url = unescapeHtml(url).replace(/[.,;:!?]+$/, "");
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      try { if (!new URL(url).host) continue; } catch { continue; }
      seen.add(url);
      out.push({ url, label: label(url) });
      if (out.length >= MAX_LINKS) return out;
    }
  }
  return out;
}

module.exports = { extract, label };
