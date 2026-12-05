const txt = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

/** Reads a pasted product list: one product per line, "name count" (count at the end, after a space, comma, tab,
 *  colon or dash). Lines with no count are still loaded, with count 0, and reported. */
export function parseList(text) {
  const items = [], noCount = [], seen = new Map();
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim();
    if (!line) continue;
    const m = /^(.*?\S)\s*(?:[,;:\t|]|\s[-–x×]|\s)\s*(\d{1,6})\s*(?:pcs|pc|units?)?\.?$/i.exec(line);
    let name = m ? m[1] : line, count = m ? Number(m[2]) : 0;
    name = txt(name.replace(/[\s,;:|–-]+$/, ""), 120);
    if (!name) continue;
    if (!m) noCount.push(name);
    const k = name.toLowerCase();
    if (seen.has(k)) { items[seen.get(k)].count += count; continue; } // the same name twice: counts added up
    seen.set(k, items.length); items.push({ name, count });
  }
  return { items, noCount };
}
