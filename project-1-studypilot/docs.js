// Document helpers: PDF text extraction, chunking, keyword search over notes,
// and the quote check the critic uses ("is this quote really in the file?").

export const MAX_DOC_CHARS = 60_000;

export async function pdfToText(base64) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(Buffer.from(base64, 'base64')));
  const { text } = await extractText(pdf, { mergePages: false });
  return text.map((t, i) => `[page ${i + 1}]\n${t}`).join('\n\n');
}

// Lowercase, straighten quotes/dashes, collapse whitespace: PDFs and models both
// mangle these, and a quote shouldn't fail over an en dash.
export function norm(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[‘’‚‛`]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/[*_#|>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True if `quote` appears in `text` (after normalising). Short quotes are not evidence. */
export function quoteFound(quote, text) {
  const q = norm(quote).replace(/^\.+|\.+$|…/g, '').trim();
  if (q.length < 8) return false;
  const t = norm(text);
  if (t.includes(q)) return true;
  // Models sometimes join two lines with "..." — accept if every piece is present in order.
  const pieces = q.split(/\s*\.\.\.\s*/).filter((p) => p.length >= 6);
  if (pieces.length > 1) {
    let at = 0;
    for (const p of pieces) { const i = t.indexOf(p, at); if (i < 0) return false; at = i + p.length; }
    return true;
  }
  return false;
}

/** Split notes into ~700-char chunks on paragraph boundaries, each tagged with an id. */
export function chunk(doc, size = 700) {
  const paras = String(doc.text).split(/\n\s*\n/);
  const out = [];
  let buf = '', page = 1;
  const push = () => { if (buf.trim()) out.push({ id: `${doc.id}:${out.length + 1}`, doc: doc.name, page, text: buf.trim() }); buf = ''; };
  for (const p of paras) {
    const m = p.match(/\[page (\d+)\]/);
    if (m) { push(); page = Number(m[1]); }
    if (buf.length + p.length > size) push();
    buf += (buf ? '\n\n' : '') + p;
  }
  push();
  return out;
}

const STOP = new Set('the a an and or of to in on for with is are was were be by as at it this that from into how what why when which their there these those your you can will not but if then than so do does did have has had about over under more most such each other'.split(' '));
const words = (s) => norm(s).match(/[a-z0-9][a-z0-9'-]*/g)?.filter((w) => w.length > 2 && !STOP.has(w)) || [];

/** Keyword search (TF-IDF style) over chunks. Good enough for one student's notes. */
export function searchChunks(chunks, query, k = 6) {
  const q = [...new Set(words(query))];
  if (!q.length) return chunks.slice(0, k);
  const df = Object.fromEntries(q.map((w) => [w, chunks.filter((c) => words(c.text).includes(w)).length]));
  const scored = chunks.map((c) => {
    const ws = words(c.text);
    let score = 0;
    for (const w of q) {
      const tf = ws.filter((x) => x === w).length;
      if (tf) score += (1 + Math.log(tf)) * Math.log(1 + chunks.length / (df[w] || 1));
    }
    return { c, score };
  });
  return scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, k).map((s) => s.c);
}
