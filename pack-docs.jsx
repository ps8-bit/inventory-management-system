/* แพ็คสินค้า — shipping documents for one order (ใบปะหน้า / ที่อยู่) + cancel.

   Extends the existing pack flow (packQueue / MPackOrder / PackQueue) with what
   the packer needs at the packing table:
     • the label file the owner attached (Shopee/Lazada/Flash slip — JPEG or PDF),
       viewable and printable;
     • the recipient (from the order's label when it was made with ขาย + จัดส่ง,
       else the order's own fields) with a printable 100×150 address label;
     • for the owner only: ยกเลิก + คืนสต็อก (cancelOrdersAndRestock in data.jsx),
       for an order the customer cancelled.

   Files live in table order_files (supabase/packer-role.sql), one row per order
   id, fetched on demand — never in realtime or backups. Attaching needs the
   "sell" capability (the people who create orders); a packer only views/prints.
   Both forks render <PackShipDocs> so desktop and mobile can't diverge. */

const { useState: useStatePD, useEffect: useEffectPD, useRef: useRefPD } = React;

const ORDER_FILE_MAX_PDF = 1.5 * 1024 * 1024;
const ORDER_FILE_TYPES = {
  "image/jpeg":      /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/,
  "application/pdf": /^data:application\/pdf;base64,[A-Za-z0-9+/=]+$/
};

/* ── storage ── */
function _pdDb() { return typeof sb !== "undefined" && sb; }
/* Only a real JPEG/PDF data URL may reach the DOM or a blob: a crafted
   "text/html" payload opened as a same-origin blob would run script. */
function safeOrderFile(f) {
  if (!f || !ORDER_FILE_TYPES[f.type] || !ORDER_FILE_TYPES[f.type].test(String(f.dataUrl || ""))) return null;
  return f;
}
const _orderFileCache = {};   // id → { at: updated_at, file }
async function loadOrderFileMeta(id) {
  if (!_pdDb() || !id) return null;
  const { data, error } = await sb.from("order_files").select("name, type, updated_at").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data || null;
}
async function loadOrderFile(id) {
  const meta = await loadOrderFileMeta(id);
  if (!meta) { delete _orderFileCache[id]; return null; }
  const c = _orderFileCache[id];
  if (c && c.at === meta.updated_at) return c.file;
  const { data, error } = await sb.from("order_files").select("name, type, data_url, updated_at").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);   // not cached → the retry button works
  const file = data ? safeOrderFile({ name: data.name, type: data.type, dataUrl: data.data_url }) : null;
  _orderFileCache[id] = { at: data ? data.updated_at : null, file };
  return file;
}
async function saveOrderFile(id, file) {
  if (!_pdDb()) return { error: "ไม่ได้เชื่อมต่อฐานข้อมูล" };
  delete _orderFileCache[id];
  if (!file) {
    const { data, error } = await sb.from("order_files").delete().eq("id", id).select("id");
    if (error) return { error: error.message };
    return (data && data.length) ? { ok: true } : { error: "ไม่มีสิทธิ์ลบไฟล์" };
  }
  if (!safeOrderFile(file)) return { error: "ไฟล์ไม่ถูกต้อง" };
  file = await nameOrderFileByOrderNo(file);
  const { data, error } = await sb.from("order_files")
    .upsert({ id, name: file.name || "", type: file.type, data_url: file.dataUrl, updated_at: new Date().toISOString() })
    .select("id");
  if (error) return { error: /row-level security/i.test(error.message) ? "ไม่มีสิทธิ์แนบไฟล์" : error.message };
  return (data && data.length) ? { ok: true } : { error: "ไม่มีสิทธิ์แนบไฟล์" };
}
/* A marketplace PDF label is stored under its own order number ("261006VVEJ5G05.pdf"),
   so a downloaded / shared / batch-printed file says which order it is. Every
   label upload passes through saveOrderFile, so this is the one place. A label
   whose number can't be read keeps the name it was uploaded with. */
async function nameOrderFileByOrderNo(file) {
  if (!file || file.type !== "application/pdf") return file;
  try {
    const c = await extractLabelCodes(file);
    const no = c && String(c.orderNo || "").replace(/[^0-9A-Za-z_-]+/g, "");
    if (no) return { ...file, name: no + ".pdf" };
  } catch (e) {}
  return file;
}
/* Images → 1600px JPEG (canvas JPEG encoding works everywhere incl. iOS Safari,
   which can't encode WebP); PDFs kept as-is under the size cap. */
async function readOrderFile(file) {
  if (!file) return null;
  const asDataUrl = (f) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(new Error("อ่านไฟล์ไม่ได้")); fr.readAsDataURL(f); });
  if (file.type && file.type.startsWith("image/")) {
    if (file.size > 15 * 1024 * 1024) throw new Error("รูปใหญ่เกิน 15 MB");
    const src = await asDataUrl(file);
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("เปิดรูปภาพไม่ได้")); i.src = src; });
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return { dataUrl: c.toDataURL("image/jpeg", 0.85), name: file.name, type: "image/jpeg" };
  }
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    if (file.size > ORDER_FILE_MAX_PDF) throw new Error("ไฟล์ PDF ใหญ่เกิน 1.5 MB");
    const dataUrl = String(await asDataUrl(file)).replace(/^data:[^;]*;/, "data:application/pdf;");
    return { dataUrl, name: file.name, type: "application/pdf" };
  }
  throw new Error("รองรับเฉพาะรูปภาพหรือ PDF");
}
function openOrderFile(file) {
  const f = safeOrderFile(file);
  if (!f) return;
  const bin = atob(f.dataUrl.split(",")[1] || "");
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const blob = new Blob([arr], { type: f.type });
  // iOS: a blob opened in a new tab / downloaded REPLACES the installed app's page,
  // and closing the PDF reloads the app — show it in the in-app viewer instead.
  if (typeof isIOSDevice === "function" && isIOSDevice()) {
    openFileViewer(blob, f.name || (f.type === "application/pdf" ? "label.pdf" : "label.jpg"));
    return;
  }
  const url = URL.createObjectURL(blob);
  // Pop-ups are often blocked (installed PWA, in-app browsers, some phones), and
  // the CSP forbids framing a blob — so when the new tab is refused, download
  // the file instead; the phone/PC then opens it in its own viewer to print.
  const w = window.open(url, "_blank");
  if (!w) {
    const a = document.createElement("a");
    a.href = url;
    a.download = f.name || (f.type === "application/pdf" ? "label.pdf" : "label.jpg");
    document.body.appendChild(a); a.click(); a.remove();
    window.dispatchEvent(new CustomEvent("ims-toast", { detail: "ดาวน์โหลดใบปะหน้าแล้ว — เปิดไฟล์เพื่อพิมพ์" }));
  }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* In-app viewer for a PDF / image (iOS). Opening the file any "native" way
   makes the installed app navigate to it and reload when it's closed; the share
   sheet works but reads as "save", not "view". So the pages are drawn here with
   pdf.js, over the app, and "พิมพ์ / แชร์" hands the file to the share sheet from
   a fresh tap (AirPrint, Save to Files, label-printer apps). Back closes it. */
let _fvClose = null;
function openFileViewer(blob, filename) {
  if (_fvClose) _fvClose(true);
  const name = String(filename || "file");
  const isPdf = blob.type === "application/pdf" || /\.pdf$/i.test(name);
  const urls = [];
  const wrap = document.createElement("div");
  wrap.setAttribute("role", "dialog");
  wrap.setAttribute("aria-modal", "true");
  wrap.setAttribute("aria-label", name);
  wrap.style.cssText = "position:fixed;inset:0;z-index:2147482000;background:#2b2b2b;display:flex;flex-direction:column;color:#fff;font-family:inherit";
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;align-items:center;gap:8px;padding:calc(8px + env(safe-area-inset-top)) 10px 8px;background:#1c1c1c;flex:none";
  const mkBtn = (text, primary) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = text;
    b.style.cssText = "min-height:44px;padding:0 14px;border-radius:10px;font-size:15px;font-weight:700;font-family:inherit;white-space:nowrap;" +
      (primary ? "border:none;background:var(--accent,#f60);color:#fff" : "border:1px solid rgba(255,255,255,.3);background:transparent;color:#fff");
    return b;
  };
  const closeBtn = mkBtn("✕ ปิด");
  const title = document.createElement("div");
  title.textContent = name;
  title.style.cssText = "flex:1;min-width:0;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.85";
  const shareBtn = mkBtn("พิมพ์ / แชร์", true);
  bar.append(closeBtn, title, shareBtn);
  const body = document.createElement("div");
  body.style.cssText = "flex:1;overflow:auto;-webkit-overflow-scrolling:touch;padding:12px 10px calc(16px + env(safe-area-inset-bottom));display:flex;flex-direction:column;align-items:center;gap:12px";
  const status = document.createElement("div");
  status.textContent = "กำลังเปิดไฟล์…";
  status.style.cssText = "font-size:14px;opacity:.8;padding:24px";
  body.appendChild(status);
  wrap.append(bar, body);
  document.body.appendChild(wrap);

  // Tap a page to zoom 2× (the app shell blocks pinch-zoom); tap again to fit.
  let zoomed = false;
  const addPage = (src) => {
    const img = document.createElement("img");
    img.src = src; img.alt = "";
    img.style.cssText = "width:100%;max-width:900px;background:#fff;box-shadow:0 2px 10px rgba(0,0,0,.4);display:block;flex:none";
    img.onclick = () => {
      zoomed = !zoomed;
      body.querySelectorAll("img").forEach(i => { i.style.width = zoomed ? "200%" : "100%"; i.style.maxWidth = zoomed ? "none" : "900px"; });
      body.style.alignItems = zoomed ? "flex-start" : "center";
    };
    body.appendChild(img);
  };
  let closed = false, pushed = false;
  const onPop = () => teardown();
  const teardown = () => {
    if (closed) return;
    closed = true; _fvClose = null;
    window.removeEventListener("popstate", onPop);
    wrap.remove();
    urls.forEach(u => URL.revokeObjectURL(u));
  };
  const close = (keepEntry) => {
    if (closed) return;
    const ours = pushed && history.state && history.state.__imsFileView;
    teardown();
    if (ours && !keepEntry) history.back();
  };
  _fvClose = close;
  try {
    if (!(history.state && history.state.__imsFileView)) history.pushState({ ...(history.state || {}), __imsFileView: 1 }, "");
    pushed = true; window.addEventListener("popstate", onPop);
  } catch (e) {}
  closeBtn.onclick = () => close(false);
  shareBtn.onclick = () => {
    let file = null;
    try { file = new File([blob], name, { type: blob.type || (isPdf ? "application/pdf" : "image/jpeg") }); } catch (e) {}
    if (file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file] }).catch(() => {});
    } else if (typeof deliverFile === "function") deliverFile(blob, name);
  };

  (async () => {
    try {
      if (!isPdf) {
        const u = URL.createObjectURL(blob); urls.push(u);
        status.remove(); addPage(u);
        return;
      }
      const lib = await _loadPdfJs();
      lib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + "pdf.worker.min.js";
      const doc = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise;
      try {
        const n = doc.numPages;
        // Sharp on a retina phone without blowing iOS's canvas budget.
        const target = Math.min(1400, Math.round(Math.min(body.clientWidth - 20, 900) * Math.min(window.devicePixelRatio || 1, 2)));
        for (let i = 1; i <= n && !closed; i++) {
          status.textContent = `กำลังเปิดหน้า ${i}/${n}…`;
          const page = await doc.getPage(i);
          const base = page.getViewport({ scale: 1 });
          const vp = page.getViewport({ scale: target / base.width });
          const c = document.createElement("canvas");
          c.width = Math.round(vp.width); c.height = Math.round(vp.height);
          const g = c.getContext("2d");
          g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
          await page.render({ canvasContext: g, viewport: vp }).promise;
          const pb = await new Promise(res => c.toBlob(res, "image/jpeg", 0.9));
          c.width = c.height = 0;   // free the canvas now (iOS keeps it otherwise)
          if (closed) break;
          const u = URL.createObjectURL(pb); urls.push(u);
          addPage(u);
          body.appendChild(status);
        }
        status.textContent = n > 1 ? `${n} หน้า` : "";
        if (n <= 1) status.remove();
      } finally { doc.destroy(); }
    } catch (e) {
      status.textContent = "เปิดไฟล์ไม่ได้ — กด \"พิมพ์ / แชร์\" เพื่อเปิดด้วยแอปอื่น";
    }
  })();
}

/* Save the file to the device. Phones (iOS especially) ignore <a download> on
   a blob inside an installed PWA, so where the browser can share files we open
   the share sheet — "บันทึกรูปภาพ" / "บันทึกไปยังไฟล์" — else a plain download. */
async function downloadOrderFile(file, fallbackName) {
  const f = safeOrderFile(file);
  if (!f) return;
  const ext = f.type === "application/pdf" ? ".pdf" : ".jpg";
  let name = String(f.name || fallbackName || "file").replace(/[\/:*?"<>|]+/g, "_");
  if (!/\.(pdf|jpe?g)$/i.test(name)) name = name.replace(/\.[a-z0-9]{1,5}$/i, "") + ext;
  const bin = atob(f.dataUrl.split(",")[1] || "");
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const blob = new Blob([arr], { type: f.type });
  if (typeof isIOSDevice === "function" && isIOSDevice()) { deliverFile(blob, name); return; }
  const phone =(typeof _pdIsPhone === "function") ? _pdIsPhone() : /Android|iPhone|iPad/i.test(navigator.userAgent);
  if (phone && typeof File === "function" && navigator.canShare) {
    try {
      const fileObj = new File([blob], name, { type: f.type });
      if (navigator.canShare({ files: [fileObj] })) { await navigator.share({ files: [fileObj] }); return; }
    } catch (e) {
      if (e && e.name === "AbortError") return;   // user closed the share sheet
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  window.dispatchEvent(new CustomEvent("ims-toast", { detail: "ดาวน์โหลด " + name + " แล้ว" }));
}

/* ── codes on the attached label ── order number + tracking, read from the file
   itself so the order can be found by the marketplace number and marked shipped.
   A marketplace PDF (Shopee "Order No. 261006VVEJ5G05", tracking TH…) carries a
   real text layer, so it is read as TEXT — exact, no OCR. A photo falls back to
   decoding its barcodes / QR (the same codes, printed). pdf.js is loaded lazily,
   only when a PDF label is opened; both scripts as plain <script> tags so pdf.js
   runs its "fake worker" on the main thread (CSP only allows blob:/self workers). */
const PDFJS_BASE = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/";
// sha384 SRI for each file (same rule as the <script> tags in the HTML): a changed
// CDN file is refused instead of running with the user's session.
const PDFJS_SRI = {
  "pdf.min.js": "sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e",
  "pdf.worker.min.js": "sha384-SnzOobpRMLXZ52iJvZm/C0fYw0OQemTXzTjIsdsfMcrCtCEe9qgzxTd3RSklO5x2"
};
let _pdfjsP = null;
function _loadPdfJs() {
  if (window.pdfjsLib && window.pdfjsWorker) return Promise.resolve(window.pdfjsLib);
  if (_pdfjsP) return _pdfjsP;
  const add = (file) => new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = PDFJS_BASE + file; s.integrity = PDFJS_SRI[file]; s.crossOrigin = "anonymous";
    s.onload = res; s.onerror = () => rej(new Error("โหลดตัวอ่าน PDF ไม่ได้"));
    document.head.appendChild(s);
  });
  _pdfjsP = add("pdf.min.js")
    .then(() => add("pdf.worker.min.js"))
    .then(() => window.pdfjsLib)
    .catch(e => { _pdfjsP = null; throw e; });
  return _pdfjsP;
}
async function _pdfText(dataUrl) {
  const lib = await _loadPdfJs();
  lib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + "pdf.worker.min.js";
  const bin = atob(dataUrl.split(",")[1] || "");
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const doc = await lib.getDocument({ data: arr, isEvalSupported: false }).promise;
  let out = "";
  for (let n = 1; n <= Math.min(doc.numPages, 2); n++) {
    // Rebuild lines from positions: Thai comes back glyph-by-glyph, so items on
    // one baseline are glued, with a space only where there is a visible gap.
    const tc = await (await doc.getPage(n)).getTextContent();
    let lastY = null, lastEnd = null;
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;   // pdf.js adds its own zero-width " " items
      // A lone Thai vowel/tone mark has no width — glue it, keep the base glyph's end.
      if (lastY !== null && /^[ัิ-ฺ็-๎-]+$/.test(it.str)) { out += it.str; continue; }
      const x = it.transform[4], y = it.transform[5], size = Math.abs(it.transform[3]) || 8;
      if (lastY === null || Math.abs(y - lastY) > size * 0.5) out += (lastY === null ? "" : "\n");
      else if (x - lastEnd > size * 0.25) out += " ";
      out += it.str;
      lastY = y; lastEnd = x + (it.width || 0);
    }
    out += "\n";
  }
  doc.destroy();
  return out;
}
async function _imageCodes(dataUrl) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = dataUrl; });
  if ("BarcodeDetector" in window) {
    try { return (await new BarcodeDetector().detect(img)).map(b => b.rawValue); } catch (e) {}
  }
  if (window.ZXing && window.ZXing.MultiFormatReader) {
    // ZXing decodes one code per pass: decode, blank that code's area, repeat.
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext("2d"); g.drawImage(img, 0, 0);
    const reader = new ZXing.MultiFormatReader();
    const hints = new Map([[ZXing.DecodeHintType.TRY_HARDER, true]]);
    const found = [];
    for (let k = 0; k < 4; k++) {
      try {
        const src = new ZXing.HTMLCanvasElementLuminanceSource(c);
        const r = reader.decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(src)), hints);
        found.push(r.getText());
        const pts = r.getResultPoints().map(p => [p.getX(), p.getY()]);
        const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
        g.fillStyle = "#fff";
        g.fillRect(Math.min(...xs) - 40, Math.min(...ys) - 40, Math.max(...xs) - Math.min(...xs) + 80, Math.max(...ys) - Math.min(...ys) + 80);
      } catch (e) { break; }
    }
    return found;
  }
  return [];
}
const LABEL_TRACK_RE = /\b(TH[0-9A-Z]{10,16}|SPX[0-9A-Z]{8,}|[A-Z]{2}\d{9}TH|JNT[0-9A-Z]{8,}|LEX[0-9A-Z]{8,}|KER[0-9A-Z]{8,}|\d{12,15})\b/;
const SHOPEE_ORDER_RE = /\b(\d{6}[0-9A-Z]{8})\b/;
/* Mac-made PDFs store Thai tone marks as private-use glyphs (U+F70A…) — map them
   back so a name reads "ผู้รับ", not "ผูรับ". */
const THAI_PUA = { "\uF70A": "\u0E48", "\uF70B": "\u0E49", "\uF70C": "\u0E4A", "\uF70D": "\u0E4B", "\uF70E": "\u0E4C",
  "\uF705": "\u0E48", "\uF706": "\u0E49", "\uF707": "\u0E4A", "\uF708": "\u0E4B", "\uF709": "\u0E4C",
  "\uF710": "\u0E31", "\uF711": "\u0E34", "\uF712": "\u0E35", "\uF713": "\u0E47", "\uF701": "\u0E34", "\uF702": "\u0E35", "\uF703": "\u0E36", "\uF704": "\u0E37" };
function fixThaiPua(s) { return String(s || "").replace(/[\uF700-\uF71F]/g, c => THAI_PUA[c] || "").replace(/ํา/g, "ำ"); }
/* Shopee: "ผู้รับ (TO)" / "ผู้ส่ง (FROM)" headers, then the recipient's name on the
   next line and their address after it (up to the line with the 5-digit postcode,
   at most 3 lines, stopping at NOTE / the shop's own block). Only a short,
   address-free line is accepted as a name. */
function _labelRecipient(text) {
  const out = { name: "", addr: "", phone: "" };
  const lines = fixThaiPua(text).split(/\n/).map(l => l.trim()).filter(Boolean);
  const i = lines.findIndex(l => /\(FROM\)/i.test(l));
  if (i < 0) return out;
  const shop = String((window.__storeName || "PS Tactical")).toLowerCase();
  const stop = (l) => l.toLowerCase() === shop || /^(NOTE|SPEED|DROP|PICKUP)/i.test(l) || /\((TO|FROM)\)/i.test(l);
  for (let j = i + 1; j < Math.min(lines.length, i + 3); j++) {
    const l = lines[j];
    if (stop(l)) continue;
    if (l.length > 40 || /\d{3,}|ตำบล|อำเภอ|จังหวัด/.test(l)) break;
    out.name = l; break;
  }
  // Two-column layout, read in mixed order: the line after the name is the
  // SENDER's (shop's) address; the recipient's address follows "NOTE" and runs
  // up to the shop-name line. Take that block, ending at its postcode.
  const n = lines.findIndex((l, k) => k > i && /^NOTE\b/i.test(l));
  if (n < 0) return out;
  const parts = [];
  for (let k = n + 1; k < lines.length && parts.length < 4; k++) {
    const l = lines[k];
    if (stop(l)) break;
    const ph = l.match(/(?:\+?66|0)\d[\d\s-]{7,11}\d/);
    if (ph && !out.phone && l.replace(ph[0], "").trim().length < 3) { out.phone = ph[0].replace(/[\s-]/g, ""); continue; }
    parts.push(l);
  }
  let last = -1;
  parts.forEach((l, k) => { if (/\b\d{5}\b/.test(l)) last = k; });
  if (last >= 0) out.addr = parts.slice(0, last + 1).join(" ").replace(/\s+/g, " ").replace(/,\s*,/g, ",").trim();
  return out;
}
/* Classify raw text/codes → { orderNo, tracking, platform, name } (any may be ""). */
function parseLabelCodes(text, codes) {
  const who = _labelRecipient(text);
  const name = who.name;
  const t = String(text || "").toUpperCase();
  const all = [t, ...(codes || []).map(c => String(c).toUpperCase().trim())].join("\n");
  let platform = /SHOPEE/.test(t) ? "Shopee" : /LAZADA/.test(t) ? "Lazada" : /TIKTOK/.test(t) ? "TikTok" : "";
  let orderNo = "";
  const labelled = t.match(/ORDER\s*(?:NO\.?|ID|NUMBER)?\s*[:.]?\s*((?=[0-9A-Z]*\d)[0-9A-Z]{8,20})\b/);
  if (labelled) orderNo = labelled[1];
  if (!orderNo) { const m = all.match(SHOPEE_ORDER_RE); if (m) { orderNo = m[1]; platform = platform || "Shopee"; } }
  let tracking = "";
  for (const s of [...(codes || []).map(c => String(c).toUpperCase().trim()), ...t.split(/\s+/)]) {
    if (s === orderNo) continue;
    const m = s.match(LABEL_TRACK_RE);
    if (m && m[1] !== orderNo) { tracking = m[1]; break; }
  }
  return { orderNo, tracking, platform, name, addr: who.addr, phone: who.phone };
}
async function extractLabelCodes(file) {
  const f = safeOrderFile(file);
  if (!f) return null;
  if (f.type === "application/pdf") {
    const r = parseLabelCodes(await _pdfText(f.dataUrl), []);
    if (r.orderNo || r.tracking) return r;
    return null;
  }
  const codes = await _imageCodes(f.dataUrl);
  const r = parseLabelCodes("", codes);
  return (r.orderNo || r.tracking) ? r : null;
}

function isLabelPlaceholderName(n) { return ["ดูใบปะหน้า", "ลูกค้า", "—", "-", ""].includes(String(n || "").trim()); }
/* The name to SHOW for an order: a recipient edited on the pack screen (shipTo)
   wins over the name the order was created with — the queue cards used to keep
   showing "ลูกค้า -" after the address card had been corrected. */
function packCustomerName(o) {
  const t = o && o.shipTo && String(o.shipTo.name || "").trim();
  return t || (o && o.customer) || "";
}
/* "ลูกค้า <name>" + the marketplace order number, for the pack queue rows. */
function PackOrderWho({ order }) {
  const who = packCustomerName(order);
  const placeholder = isLabelPlaceholderName(who);
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 2 }}>
      <span>{placeholder ? (order.platformOrderNo ? "ลูกค้า —" : (who || "—")) : "ลูกค้า " + who}</span>
      {order.platformOrderNo && <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color: "var(--muted)" }}>
        {order.platform && typeof ChannelMark === "function" && <ChannelMark channel={order.platform} size={15}/>}
        <span className="mono">{order.platformOrderNo}</span>
      </span>}
    </span>
  );
}

/* Pack queue split by selling platform — Shopee / Lazada / TikTok / Facebook…
   Each tile: orders, pieces, and how long the oldest one has waited, so staff can
   see which platform's cut-off is closest. Tapping a tile filters the queue. */
function packPlatformOf(o) {
  const v = String((o && (o.platform || o.channel)) || "").trim();
  // The label reader says "TikTok", the channel list "TikTok Shop" — one platform.
  if (v === "TikTok") return "TikTok Shop";
  return (!v || v === "ฉลาก") ? "อื่นๆ" : v;
}
/* The order's platform as a chip; for those who may sell, a button that moves
   the order to another platform (setOrderPlatform). Used by both pack forks. */
function PackPlatformEdit({ order, pushToast, size }) {
  const [open, setOpen] = useStatePD(false);
  const [busy, setBusy] = useStatePD(false);
  const busyRef = useRefPD(false);
  const pf = packPlatformOf(order);
  const face = <>{typeof ChannelMark === "function" && <ChannelMark channel={pf} size={size || 22}/>}{pf}</>;
  if (typeof canDo !== "function" || !canDo("sell") || typeof setOrderPlatform !== "function") return <span className="pq-chan">{face}</span>;
  const close = () => { if (!busyRef.current) setOpen(false); };
  const choose = async (c) => {
    if (busyRef.current) return;
    if (c.name === pf) { setOpen(false); return; }
    busyRef.current = true; setBusy(true);
    let res;
    try { res = await setOrderPlatform(order, c.id, pf); }
    catch (e) { res = { ok: false, error: "แก้แพลตฟอร์มไม่สำเร็จ: " + (e.message || e) }; }
    busyRef.current = false; setBusy(false);
    if (!res.ok) { pushToast({ msg: res.error, type: "error" }); return; }
    setOpen(false);
    pushToast(`ย้าย ${order.id} ไป ${res.name} แล้ว` + (res.queued ? " — จะซิงค์เมื่อออนไลน์" : ""));
  };
  return (
    <>
      <button type="button" className="pq-chan pf-edit" onClick={() => setOpen(true)} title="แก้แพลตฟอร์ม" aria-label={`แพลตฟอร์ม ${pf} — แตะเพื่อแก้`}>
        {face}<Icons.Edit size={13}/>
      </button>
      {open && ReactDOM.createPortal(
        <>
          <div className="drawer-backdrop" style={{ zIndex: 400 }} onClick={close}/>
          <div className="modal" role="dialog" aria-modal="true" aria-label="แก้แพลตฟอร์ม" style={{ width: "min(440px, calc(100vw - 24px))", zIndex: 401 }}
            onKeyDown={e => { if (e.key === "Escape") close(); }}>
            <div className="modal-head">
              <div>
                <h3>แก้แพลตฟอร์ม</h3>
                <div style={{ fontSize: 13, color: "var(--muted)", marginTop: 4 }}><span className="mono">{order.id}</span> · สต็อกไม่เปลี่ยน ยอดขายจะย้ายไปแพลตฟอร์มใหม่</div>
              </div>
              <button type="button" className="btn btn-ghost btn-icon" onClick={close} aria-label="ปิด"><Icons.X/></button>
            </div>
            <div className="modal-body pf-list">
              {CHANNEL_LIST.map(c => (
                <button key={c.id} type="button" className={"pf-opt" + (c.name === pf ? " is-on" : "")} aria-pressed={c.name === pf} disabled={busy} onClick={() => choose(c)}>
                  <ChannelMark channel={c.name} size={28}/><span>{c.name}</span>{c.name === pf && <Icons.Check size={16}/>}
                </button>
              ))}
            </div>
          </div>
        </>, document.body)}
    </>
  );
}
function _packOrderMs(o) {
  const iso = o.dateIso || "";
  if (!iso) return NaN;
  return Date.parse(iso + "T" + (/^\d{1,2}:\d{2}/.test(o.ts || "") ? String(o.ts).slice(0, 5).padStart(5, "0") : "00:00") + ":00+07:00");
}
function _packAge(ms) {
  if (!isFinite(ms)) return "";
  const h = (Date.now() - ms) / 3600000;
  if (h < 1) return Math.max(1, Math.round(h * 60)) + " นาที";
  if (h < 48) return Math.floor(h) + " ชม.";
  return Math.floor(h / 24) + " วัน";
}
/* An order still in the pack queue from before today (Bangkok date) is late —
   it missed its same-day dispatch. Returns days waited (1+) or 0. */
function packLateDays(o) {
  const iso = String((o && o.dateIso) || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return 0;
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  if (iso >= today) return 0;
  return Math.round((Date.parse(today) - Date.parse(iso)) / 86400000);
}
function PackLateBadge({ order, compact }) {
  const d = packLateDays(order);
  if (!d) return null;
  return (
    <span title="ออร์เดอร์ค้างข้ามวัน — รีบแพ็คส่ง" style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: compact ? "1px 7px" : "2px 8px", borderRadius: 999,
      background: "var(--danger)", color: "#fff", fontSize: compact ? 10.5 : 11, fontWeight: 700, whiteSpace: "nowrap", fontFamily: "var(--font-sans, inherit)" }}>
      ⚠ ส่งล่าช้า · ค้าง {d} วัน
    </span>
  );
}
function packPlatformSummary(rows) {
  const m = new Map();
  (rows || []).forEach(r => {
    const k = packPlatformOf(r.o);
    const g = m.get(k) || { name: k, orders: 0, pieces: 0, oldest: Infinity, late: 0 };
    g.orders++; if (packLateDays(r.o)) g.late++; g.pieces += Number((r.totals && r.totals.need) || 0);
    const t = _packOrderMs(r.o); if (isFinite(t) && t < g.oldest) g.oldest = t;
    m.set(k, g);
  });
  return [...m.values()].sort((a, b) => (a.oldest - b.oldest) || (b.orders - a.orders));
}
function PackPlatformBar({ rows, value, onChange, mobile }) {
  const groups = packPlatformSummary(rows);
  if (groups.length < 1) return null;
  const allPieces = groups.reduce((n, g) => n + g.pieces, 0);
  const allLate = groups.reduce((n, g) => n + g.late, 0);
  const Clock = () => (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>
    </svg>
  );
  // One card: icon + name / big order count + pieces / oldest-wait pill (+ late).
  const card = ({ key, name, icon, tint, orders, pieces, oldest, late }) => {
    const on = key === "" ? !value : value === key;
    return (
      <button key={key || "_all"} type="button" className={"pp-card" + (on ? " is-on" : "")} aria-pressed={on}
        aria-label={`${name}: ${orders} ออร์เดอร์ ${pieces} ชิ้น`} onClick={() => onChange(on || key === "" ? "" : key)}
        style={{ "--pp-tint": tint }}>
        {icon}
        <span className="pp-main">
          <span className="pp-name">{name}</span>
          <span className="pp-sub tnum">{orders} ออร์เดอร์ · {pieces} ชิ้น</span>
          {(isFinite(oldest) || late > 0) && (
            <span className="pp-foot">
              {isFinite(oldest) && <span className="pp-pill"><Clock/> รอนานสุด {_packAge(oldest)}</span>}
              {late > 0 && <span className="pp-late">⚠ ส่งล่าช้า {late}</span>}
            </span>
          )}
        </span>
        {on && <span className="pp-check pp-check-corner" aria-hidden="true"><Icons.Check size={13}/></span>}
      </button>
    );
  };
  // Mobile: a stacked list — one 56px+ row per platform, check mark on the chosen one.
  if (mobile) {
    const item = ({ key, name, icon, tint, orders, pieces, oldest, late }) => {
      const on = key === "" ? !value : value === key;
      return (
        <button key={key || "_all"} type="button" className={"pp-item" + (on ? " is-on" : "")} aria-pressed={on}
          onClick={() => onChange(on || key === "" ? "" : key)} style={{ "--pp-tint": tint }}>
          {icon}
          <span className="pp-item-main">
            <span className="pp-item-name">{name}</span>
            <span className="pp-item-sub tnum">{orders} ออร์เดอร์ · {pieces} ชิ้น</span>
          </span>
          <span className="pp-item-side">
            {late > 0 && <span className="pp-late">⚠ ล่าช้า {late}</span>}
            {isFinite(oldest) && <span className="pp-pill"><Clock/> รอนานสุด {_packAge(oldest)}</span>}
            {on && <span className="pp-check" aria-hidden="true"><Icons.Check size={14}/></span>}
          </span>
        </button>
      );
    };
    return (
      <div className="pp-list" role="group" aria-label="กรองตามแพลตฟอร์ม">
        {item({ key: "", name: "ทุกแพลตฟอร์ม", icon: <span className="pp-icon pp-icon-all pp-icon-lg"><Icons.Grid size={18}/></span>,
          tint: "var(--accent)", orders: rows.length, pieces: allPieces, oldest: NaN, late: allLate })}
        {groups.map(g => {
          const m = (typeof channelMark === "function") ? channelMark(g.name) : null;
          return item({ key: g.name, name: g.name,
            icon: (typeof MarkTile === "function" && m) ? <MarkTile m={m} size={36}/> : <span className="pp-icon pp-icon-lg"/>,
            tint: (m && m.bg) || "var(--accent)", orders: g.orders, pieces: g.pieces, oldest: g.oldest, late: g.late });
        })}
      </div>
    );
  }
  return (
    <div className="pp-row" role="group" aria-label="กรองตามแพลตฟอร์ม">
      {card({ key: "", name: "ทุกแพลตฟอร์ม", icon: <span className="pp-icon pp-icon-all pp-icon-xl"><Icons.Grid size={22}/></span>,
        tint: "var(--accent)", orders: rows.length, pieces: allPieces, oldest: NaN, late: allLate })}
      {groups.map(g => {
        const m = (typeof channelMark === "function") ? channelMark(g.name) : null;
        return card({ key: g.name, name: g.name,
          icon: (typeof MarkTile === "function" && m) ? <MarkTile m={m} size={48}/> : <span className="pp-icon pp-icon-xl"/>,
          tint: (m && m.bg) || "var(--accent)", orders: g.orders, pieces: g.pieces, oldest: g.oldest, late: g.late });
      })}
    </div>
  );
}

/* Fill in order number + tracking for every order that has a label attached but
   none recorded yet — so the tracking list shows them without each order being
   opened in แพ็คสินค้า. One file at a time (each is a ~250 KB fetch + parse); an
   order is tried once per session, so a label with no readable codes isn't
   re-downloaded on every orders refresh. Writers only (same gate as attaching). */
const _codesTried = new Set();
let _codesRunning = false;
async function backfillLabelCodes(orders) {
  if (_codesRunning || !_pdDb() || typeof setOrderField !== "function") return 0;
  if (typeof canDo === "function" && !canDo("sell")) return 0;
  _codesRunning = true;
  let n = 0;
  try {
    if (!_orderFileIds) await refreshOrderFileIds();
    const ids = _orderFileIds || new Set();
    const todo = (orders || []).filter(o => o && ids.has(o.id) && (!o.platformOrderNo || isLabelPlaceholderName(o.customer) || !(packRecipientFor(o) || {}).addr) && !_codesTried.has(o.id));
    for (const o of todo) {
      _codesTried.add(o.id);
      let c = null;
      try { c = await extractLabelCodes(await loadOrderFile(o.id)); } catch (e) { continue; }
      if (!c) continue;
      const ch = {};
      if (c.orderNo) ch.platformOrderNo = c.orderNo;
      if (c.platform && !o.platform) ch.platform = c.platform;
      if (c.tracking && !o.tracking) ch.tracking = c.tracking;
      if (c.name && isLabelPlaceholderName(o.customer)) ch.customer = c.name;
      if (c.addr && !(o.shipTo && o.shipTo.addr) && !(packRecipientFor(o) || {}).addr) ch.shipTo = { name: c.name || "", phone: c.phone || "", addr: c.addr };
      if (Object.keys(ch).length) { setOrderField(o.id, ch); n++; }
    }
  } finally { _codesRunning = false; }
  return n;
}

/* ── attachments ── many photos/PDFs per order (order_attachments,
   supabase/order-attachments.sql). Unlike the single label slot above, the
   packer may add them too — e.g. a photo of the packed parcel as evidence. */
const ATTACH_ROLES = ["admin", "manager", "staff", "packer"];
function canAddOrderAttachment() {
  const role = (typeof currentRoleId === "function") ? currentRoleId() : "viewer";
  return ATTACH_ROLES.includes(role);
}
function canDeleteOrderAttachment(a) {
  const u = window.__currentUser || {};
  return ["admin", "manager", "staff"].includes(u.role) || (a && a.createdBy && a.createdBy === u.id);
}
async function loadOrderAttachments(orderId) {
  if (!_pdDb() || !orderId) return [];
  const { data, error } = await sb.from("order_attachments")
    .select("id, name, type, data_url, created_by, created_by_name, created_at")
    .eq("order_id", orderId).order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data || []).map(r => {
    const f = safeOrderFile({ name: r.name, type: r.type, dataUrl: r.data_url });
    return f ? { ...f, id: r.id, createdBy: r.created_by, createdByName: r.created_by_name, createdAt: r.created_at } : null;
  }).filter(Boolean);
}
async function addOrderAttachment(orderId, file) {
  if (!_pdDb()) return { error: "ไม่ได้เชื่อมต่อฐานข้อมูล" };
  if (!safeOrderFile(file)) return { error: "ไฟล์ไม่ถูกต้อง" };
  const by = (window.__currentUser && window.__currentUser.name) || "";
  const { data, error } = await sb.from("order_attachments")
    .insert({ order_id: orderId, name: file.name || "", type: file.type, data_url: file.dataUrl, created_by_name: by })
    .select("id");
  if (error) return { error: /row-level security/i.test(error.message) ? "ไม่มีสิทธิ์แนบไฟล์" : error.message };
  return (data && data.length) ? { ok: true } : { error: "ไม่มีสิทธิ์แนบไฟล์" };
}
async function deleteOrderAttachment(id) {
  if (!_pdDb()) return { error: "ไม่ได้เชื่อมต่อฐานข้อมูล" };
  const { data, error } = await sb.from("order_attachments").delete().eq("id", id).select("id");
  if (error) return { error: error.message };
  return (data && data.length) ? { ok: true } : { error: "ไม่มีสิทธิ์ลบไฟล์" };
}

/* Files of cancelled/deleted orders (called from cancelOrdersAndRestock). */
async function deleteOrderDocs(ids) {
  const list = (ids || []).filter(Boolean);
  if (!_pdDb() || !list.length) return;
  list.forEach(id => { delete _orderFileCache[id]; });
  await sb.from("order_files").delete().in("id", list);
  await sb.from("order_attachments").delete().in("order_id", list);
  refreshOrderFileIds().catch(() => {});
}

/* A label/attachment change is stamped on the order (override `docsMark`, which
   syncs live): other devices reload the file and the order-alert watcher reports
   it to the packers ("ใบปะหน้า / ไฟล์แนบ" field). order_files itself has no feed. */
function markOrderDocs(orderId, what) {
  if (!orderId || typeof setOrderField !== "function") return;
  setOrderField(orderId, { docsMark: what + "|" + new Date().toISOString() });
}
function useOrderDocsMark(orderId) {
  const read = () => {
    const ov = (typeof loadOrderOverrides === "function") ? loadOrderOverrides() : {};
    return (ov && ov[orderId] && ov[orderId].docsMark) || "";
  };
  const [mark, setMark] = useStatePD(read);
  useEffectPD(() => {
    const h = () => setMark(read());
    h();
    window.addEventListener("ims-orders-change", h);
    return () => window.removeEventListener("ims-orders-change", h);
  }, [orderId]);
  return mark;
}

/* Photos sent with the order (สั่งแพ็คใหม่ → "โน้ตและรูปถึงคนแพ็ค") shown as one
   strip right under the order note, so the packer sees note + pictures together
   instead of scrolling to the attachments card at the bottom. Read-only view of
   the same order_attachments rows; add/delete stays in PackAttachments. */
function PackNotePhotos({ orderId }) {
  const docsMark = useOrderDocsMark(orderId);
  const [list, setList] = useStatePD([]);
  useEffectPD(() => {
    let alive = true;
    loadOrderAttachments(orderId).then(l => { if (alive) setList(l); }).catch(() => {});
    return () => { alive = false; };
  }, [orderId, docsMark]);
  if (!list.length) return null;
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--accent)", marginBottom: 6 }}>🖼 รูปแนบ ({list.length}) — แตะเพื่อดูเต็ม</div>
      <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 2 }}>
        {list.map(a => (
          <button key={a.id} type="button" onClick={() => openOrderFile(a)} aria-label={"เปิด " + (a.name || "รูปแนบ")}
            style={{ flex: "none", width: 92, height: 92, padding: 0, border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden", background: "#fff", cursor: "pointer" }}>
            {a.type === "application/pdf"
              ? <span style={{ display: "grid", placeItems: "center", height: "100%", fontSize: 11, fontWeight: 700, color: "#333" }}>📄 PDF</span>
              : <img src={a.dataUrl} alt={a.name || "รูปแนบ"} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}/>}
          </button>
        ))}
      </div>
    </div>
  );
}

/* Persistent "this order was edited" marker on the pack list. Two sources:
   the order's own `editMark` (synced — every device, incl. the editor's and one
   that was closed at the time) and this device's live alert (covers edits from
   clients that don't stamp yet). Cleared PER DEVICE: ตรวจสอบแล้ว, or opening the
   order on a device that has no alert card for it. */
const PACK_EDIT_ACK_KEY = "ims_pack_edit_ack_v1";
function _packEditAcks() { try { return JSON.parse(localStorage.getItem(PACK_EDIT_ACK_KEY) || "{}") || {}; } catch (e) { return {}; } }
function ackPackEdit(orderId) {
  const m = _packEditAcks();
  m[orderId] = Date.now();
  // keep it small: drop acks older than 14 days
  const cut = Date.now() - 14 * 86400000;
  Object.keys(m).forEach(k => { if (m[k] < cut) delete m[k]; });
  try { localStorage.setItem(PACK_EDIT_ACK_KEY, JSON.stringify(m)); } catch (e) {}
  window.dispatchEvent(new CustomEvent("ims-order-alerts-change"));
}
function packEditInfo(order) {
  if (!order) return null;
  const al = (typeof loadOrderAlerts === "function" ? loadOrderAlerts() : []).find(a => a.id === order.id && a.kind === "edit");
  if (al) return { at: al.at, by: "", what: [...(al.diff || []).map(d => d.sku + " " + d.from + "→" + d.to), ...(al.fields || []).map(f => f.label)], alert: true };
  const m = order.editMark;
  if (!m || !m.at) return null;
  if ((_packEditAcks()[order.id] || 0) >= m.at) return null;
  return { at: m.at, by: m.by || "", what: m.what || [], alert: false };
}
function usePackEditTick() {
  const [, bump] = useStatePD(0);
  useEffectPD(() => {
    const h = () => bump(x => x + 1);
    window.addEventListener("ims-order-alerts-change", h);
    window.addEventListener("ims-orders-change", h);
    return () => { window.removeEventListener("ims-order-alerts-change", h); window.removeEventListener("ims-orders-change", h); };
  }, []);
}
function PackEditFlag({ order }) {
  usePackEditTick();
  const e = packEditInfo(order);
  if (!e) return null;
  const time = e.at ? new Date(e.at).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" }) : "";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 4, alignSelf: "flex-start", maxWidth: "100%", padding: "2px 9px", borderRadius: 999, background: "var(--warning)", color: "#fff", fontSize: 11.5, fontWeight: 700, lineHeight: 1.4 }}>
      ✏️ มีการแก้ไข{time ? " " + time : ""}{e.by ? " โดย " + e.by : ""}{e.what.length ? " · " + e.what.join(", ") : ""} — ตรวจก่อนแพ็ค
    </span>
  );
}
// Rendered inside an opened order: seeing it counts as checked on THIS device,
// unless an alert card is waiting here (then ตรวจสอบแล้ว clears both).
function PackEditSeen({ order }) {
  useEffectPD(() => {
    const e = packEditInfo(order);
    if (e && !e.alert) ackPackEdit(order.id);
  }, [order && order.id, order && order.editMark && order.editMark.at]);
  return null;
}

function PackAttachments({ orderId, pushToast, card, mobile, unified }) {
  const docsMark = useOrderDocsMark(orderId);
  const [list, setList] = useStatePD([]);
  const [state, setState] = useStatePD("loading");   // loading | ok | error
  const [busy, setBusy] = useStatePD("");
  const [rev, setRev] = useStatePD(0);
  const inputRef = useRefPD(null);
  const camRef = useRefPD(null);     // mobile ถ่ายรูป — opens the camera directly
  const [over, setOver] = useStatePD(false);   // desktop drag-and-drop highlight
  const canAdd = canAddOrderAttachment();

  useEffectPD(() => {
    let alive = true;
    setState("loading");
    loadOrderAttachments(orderId)
      .then(l => { if (alive) { setList(l); setState("ok"); } })
      .catch(() => { if (alive) setState("error"); });
    return () => { alive = false; };
  }, [orderId, rev, docsMark]);

  const pick = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    let ok = 0;
    for (let i = 0; i < files.length; i++) {
      setBusy(`กำลังอัปโหลด ${i + 1}/${files.length}…`);
      try {
        const res = await addOrderAttachment(orderId, await readOrderFile(files[i]));
        if (res.error) pushToast(`${files[i].name}: ${res.error}`); else ok++;
      } catch (err) { pushToast(`${files[i].name}: ${err.message || "แนบไฟล์ไม่สำเร็จ"}`); }
    }
    setBusy("");
    if (ok) { pushToast(`แนบไฟล์แล้ว ${ok} ไฟล์`); setRev(x => x + 1); markOrderDocs(orderId, "เพิ่มไฟล์แนบ " + ok + " ไฟล์"); }
  };
  const remove = async (a) => {
    if (!confirm(`ลบไฟล์ "${a.name || "ไฟล์แนบ"}"?`)) return;
    setBusy("กำลังลบ…");
    const res = await deleteOrderAttachment(a.id);
    setBusy("");
    if (res.error) pushToast(res.error); else { pushToast("ลบไฟล์แล้ว"); setRev(x => x + 1); markOrderDocs(orderId, "ลบไฟล์แนบ"); }
  };

  if (mobile || unified) {
    const onDrop = (e) => { e.preventDefault(); setOver(false); if (canAdd && e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) pick({ target: { files: e.dataTransfer.files, value: "" } }); };
    return (
      <section className="sd-card">
        <div className="sd-head">
          <span className="sd-head-icon"><Icons.Image size={20}/></span>
          <span className="sd-title">{mobile ? "รูป / ไฟล์แนบ" : "รูปและไฟล์แนบ"}{list.length ? ` (${list.length})` : ""}</span>
          {!mobile && canAdd && <button type="button" className="sd-btn-sm sd-btn-sm-plain" disabled={!!busy} onClick={() => inputRef.current && inputRef.current.click()}><Icons.Plus size={15}/> เพิ่มรูป / ไฟล์</button>}
        </div>
        <div className="sd-hint" style={{ marginTop: -4 }}>แนบภาพสินค้าที่แพ็คแล้ว หรือเอกสารเพิ่มเติม</div>
        <input ref={inputRef} type="file" multiple accept="image/*,application/pdf" style={{ display: "none" }} onChange={pick}/>
        <input ref={camRef} type="file" accept="image/*" capture="environment" style={{ display: "none" }} onChange={pick}/>
        {busy && <div className="sd-muted">{busy}</div>}
        {state === "loading" ? <div className="sd-muted">กำลังโหลด…</div>
          : state === "error" ? <div className="sd-error">โหลดไฟล์ไม่ได้ <button type="button" className="sd-link" onClick={() => setRev(x => x + 1)}>ลองใหม่</button></div>
          : !list.length ? (!mobile && canAdd
            ? <button type="button" className={"sd-drop" + (over ? " is-over" : "")} disabled={!!busy}
                onClick={() => inputRef.current && inputRef.current.click()}
                onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
                <Icons.Up size={26}/>
                <span className="sd-drop-title">ลากไฟล์มาวางที่นี่ หรือ<span className="sd-drop-link">เลือกไฟล์</span></span>
                <span className="sd-hint">รองรับรูปภาพและ PDF · แนบได้หลายไฟล์</span>
              </button>
            : <div className="sd-muted">{canAdd ? "ยังไม่มีไฟล์แนบ" : "ไม่มีไฟล์แนบ"}</div>)
          : (
            <div className="sd-thumbs">
              {list.map(a => (
                <div key={a.id} className="sd-thumb">
                  <button type="button" className="sd-thumb-open" onClick={() => openOrderFile(a)} aria-label={"เปิด " + (a.name || "ไฟล์แนบ")}>
                    {a.type === "application/pdf"
                      ? <span className="sd-thumb-pdf"><span className="sd-file-badge">PDF</span><span className="sd-thumb-name">{a.name}</span></span>
                      : <img src={a.dataUrl} alt={a.name || "ไฟล์แนบ"}/>}
                  </button>
                  <div className="sd-thumb-bar">
                    <span className="sd-thumb-by">{a.createdByName || "—"}</span>
                    <button type="button" className="sd-thumb-act" aria-label="ดาวน์โหลด" onClick={() => downloadOrderFile(a, "ไฟล์แนบ-" + orderId)}><Icons.Download size={15}/></button>
                    {canDeleteOrderAttachment(a) && <button type="button" className="sd-thumb-act sd-danger" aria-label="ลบ" disabled={!!busy} onClick={() => remove(a)}><Icons.Trash size={15}/></button>}
                  </div>
                </div>
              ))}
            </div>
          )}
        {canAdd && mobile && (
          <div className="sd-grid2">
            <button type="button" className="sd-btn sd-btn-outline" disabled={!!busy} onClick={() => camRef.current && camRef.current.click()}><Icons.Camera size={18}/> ถ่ายรูป</button>
            <button type="button" className="sd-btn sd-btn-outline" disabled={!!busy} onClick={() => inputRef.current && inputRef.current.click()}><Icons.Plus size={18}/> เพิ่มไฟล์</button>
          </div>
        )}
      </section>
    );
  }

  return (
    <div {...card} style={{ ...card.style, flexBasis: "100%" }}>
      <div className="row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        <strong style={{ fontSize: 13 }}>รูป / ไฟล์แนบ{list.length ? ` (${list.length})` : ""}</strong>
        {canAdd && <button className="btn btn-sm" disabled={!!busy} onClick={() => inputRef.current && inputRef.current.click()}><Icons.Camera size={13}/> เพิ่มรูป/ไฟล์</button>}
      </div>
      <input ref={inputRef} type="file" multiple accept="image/*,application/pdf" style={{ display: "none" }} onChange={pick}/>
      {busy && <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>{busy}</div>}
      {state === "loading" ? <div style={{ fontSize: 12, color: "var(--muted)" }}>กำลังโหลด…</div>
        : state === "error" ? <div style={{ fontSize: 12, color: "var(--danger)" }}>โหลดไฟล์ไม่ได้ <button className="btn btn-ghost btn-sm" onClick={() => setRev(x => x + 1)}>ลองใหม่</button></div>
        : !list.length ? <div style={{ fontSize: 12, color: "var(--muted)" }}>{canAdd ? "ยังไม่มีไฟล์ — ถ่ายรูปกล่องที่แพ็คแล้ว หรือแนบรูป/PDF ได้หลายไฟล์" : "ไม่มีไฟล์แนบ"}</div>
        : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))", gap: 8 }}>
            {list.map(a => (
              <div key={a.id} style={{ position: "relative", border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden", background: "#fff" }}>
                <button onClick={() => openOrderFile(a)} title={`${a.name}${a.createdByName ? " · " + a.createdByName : ""}`}
                  style={{ display: "block", width: "100%", aspectRatio: "1", padding: 0, border: 0, background: "transparent", cursor: "pointer" }}>
                  {a.type === "application/pdf"
                    ? <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", fontSize: 11, color: "#333", padding: 4, wordBreak: "break-all" }}><span style={{ fontSize: 26 }}>📄</span>{a.name}</div>
                    : <img src={a.dataUrl} alt={a.name || "ไฟล์แนบ"} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}/>}
                </button>
                <div style={{ display: "flex", alignItems: "center", gap: 4, padding: "2px 2px 2px 6px" }}>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 10.5, color: "#555", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{a.createdByName || "—"}</span>
                  <button onClick={() => downloadOrderFile(a, "ไฟล์แนบ-" + orderId)} title="ดาวน์โหลด"
                    style={{ flexShrink: 0, width: 32, height: 28, display: "grid", placeItems: "center", border: 0, borderRadius: 6, background: "var(--accent-soft)", color: "var(--accent)", cursor: "pointer", padding: 0 }}>
                    <Icons.Download size={14}/>
                  </button>
                </div>
                {canDeleteOrderAttachment(a) && (
                  <button className="btn btn-sm btn-ghost" disabled={!!busy} onClick={() => remove(a)} title="ลบ"
                    style={{ position: "absolute", top: 4, right: 4, padding: 4, background: "rgba(255,255,255,.9)", color: "var(--danger)" }}>
                    <Icons.Trash size={12}/>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
    </div>
  );
}

/* Which orders already have a label file — ids only (no payload), so every
   queue row can show "มีใบปะหน้า" / "แนบใบปะหน้า" without loading files. */
let _orderFileIds = null;
let _orderFileWatchers = 0, _orderFileTimer = null, _orderFileVis = null;   // one poller for every chip on screen
async function refreshOrderFileIds() {
  if (!_pdDb()) return;
  // Recent files only: a queue order is days old, and an unbounded select would
  // silently stop at PostgREST's 1000-row cap as the table grows.
  const since = new Date(Date.now() - 90 * 86400000).toISOString();
  const { data, error } = await sb.from("order_files").select("id").gte("updated_at", since);
  if (error) return;
  _orderFileIds = new Set((data || []).map(r => r.id));
  window.dispatchEvent(new CustomEvent("ims-order-files-change"));
}
function useOrderFileIds() {
  const [, bump] = useStatePD(0);
  useEffectPD(() => {
    const h = () => bump(x => x + 1);
    window.addEventListener("ims-order-files-change", h);
    // order_files has no realtime feed: re-read when a queue mounts, when the app
    // comes back to the foreground, and once a minute while it's on screen, so a
    // label attached on another device shows up without restarting the app.
    const refresh = () => { if (document.visibilityState !== "hidden") refreshOrderFileIds().catch(() => {}); };
    _orderFileWatchers++;
    if (_orderFileWatchers === 1) {
      refresh();
      _orderFileTimer = setInterval(refresh, 60000);
      document.addEventListener("visibilitychange", refresh);
      _orderFileVis = refresh;
    }
    return () => {
      window.removeEventListener("ims-order-files-change", h);
      if (--_orderFileWatchers === 0) {
        clearInterval(_orderFileTimer);
        document.removeEventListener("visibilitychange", _orderFileVis);
      }
    };
  }, []);
  return _orderFileIds || new Set();
}
/* Inline status for a queue row: label file + address at a glance, and for the
   people who attach, an obvious "แนบใบปะหน้า" call to action. */
function PackDocChip({ order, onOpen }) {
  const ids = useOrderFileIds();
  const has = ids.has(order.id);
  const r = packRecipientFor(order) || {};
  const canAttach = typeof canDo !== "function" || canDo("sell");
  const chip = (bg, fg, text) => <span style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "2px 8px", borderRadius: 999, background: bg, color: fg, fontSize: 11, fontWeight: 600, whiteSpace: "nowrap" }}>{text}</span>;
  return (
    <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", marginTop: 4 }} onClick={onOpen ? (e) => { e.stopPropagation(); onOpen(); } : undefined}>
      {has ? chip("var(--success-soft)", "var(--success)", "📎 มีใบปะหน้า")
        : canUploadOrderFile() ? chip("var(--accent-soft)", "var(--accent)", "📎 แนบใบปะหน้า")
        : null}
      {r.addr ? chip("var(--info-soft)", "var(--info)", "📍 มีที่อยู่")
        : (!has && canAttach) ? chip("var(--surface-2)", "var(--muted)", "＋ ที่อยู่") : null}
    </span>
  );
}

/* Who may attach/replace a label file: everyone who can sell, plus the packer —
   the owner wants the packer to be able to photograph / upload the slip too.
   Deleting a file stays with sell roles (RLS: order_files delete excludes packer). */
function canUploadOrderFile() {
  if (typeof canDo !== "function") return true;
  if (canDo("sell")) return true;
  return typeof canOpenPage === "function" && canOpenPage("pack");
}

/* ── recipient ── the label made by ขาย + จัดส่ง carries the address; an order
   cut via ตัดสต็อก only has a name/phone. */
function packRecipientFor(order) {
  if (!order) return null;
  const labels = (typeof loadLabels === "function") ? loadLabels() : [];
  const idOf = (l) => (typeof orderIdForLabel === "function") ? orderIdForLabel(l) : (l.soId || l.id);
  const lab = labels.find(l => idOf(l) === order.id);
  const r = (lab && lab.recipient) || {};
  const locality = (typeof formatRecipientLocality === "function") ? formatRecipientLocality(r) : [r.tambon, r.amphoe, r.province, r.postal].filter(Boolean).join(" ");
  const addr = [r.addr1, r.addr2, locality].filter(Boolean).join(" ").trim();
  // An address typed on the pack screen (order override `shipTo`) wins.
  const t = order.shipTo || {};
  // fromLabel = taken from a replaced label: a field it lacked (Shopee masks the
  // phone) must not fall back to the OLD label's recipient.
  return {
    name: t.name || (t.fromLabel ? "" : r.name) || order.customer || "",
    phone: t.phone || (t.fromLabel ? "" : (r.phone || order.phone)) || "",
    addr: t.addr || addr,
    // Street / locality kept apart so the printed label can break between them.
    addrLines: t.addr ? [t.addr] : [[r.addr1, r.addr2].filter(Boolean).join(" "), locality].map(s => (s || "").trim()).filter(Boolean),
    cod: (lab && Number(lab.cod)) || 0,
    carrier: order.carrier || (lab && lab.carrier) || "",
    hasLabel: !!lab
  };
}

/* Copy for the emergency hand-written / other-app label. navigator.clipboard is
   missing or refused on some phones (non-secure context, in-app browsers), so fall
   back to a hidden textarea + execCommand, and SAY when both fail — the old button
   swallowed the error and staff thought they had copied. */
function copyPackText(text, what, pushToast) {
  const t = String(text || "").trim();
  if (!t) return;
  const ok = () => pushToast && pushToast("คัดลอก" + (what || "") + "แล้ว");
  const legacy = () => {
    try {
      const ta = document.createElement("textarea");
      ta.value = t; ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;";
      document.body.appendChild(ta); ta.focus(); ta.select(); ta.setSelectionRange(0, t.length);
      const done = document.execCommand("copy"); ta.remove();
      if (done) ok(); else throw new Error("copy");
    } catch (e) { pushToast && pushToast("คัดลอกไม่ได้ — กดค้างที่ข้อความเพื่อเลือกแล้วคัดลอกเอง"); }
  };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(ok, legacy);
  else legacy();
}

/* ── printing (same in-page technique as labels.jsx printLabels) ── */
function _escPD(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function _printPDHtml(innerHtml, size, beforePrint) {
  const w = (size && size.w) || 100, h = (size && size.h) || 150;
  ["__pdPrintRoot", "__pdPrintStyle"].forEach(id => { const el = document.getElementById(id); if (el) el.remove(); });
  const root = document.createElement("div");
  root.id = "__pdPrintRoot";
  root.innerHTML = innerHtml;
  document.body.appendChild(root);
  const style = document.createElement("style");
  style.id = "__pdPrintStyle";
  // Thermal heads render thin strokes grey/broken: pure black, medium+ weights,
  // no anti-alias tinting, and the Thai font FIRST in the stack (iOS fallback).
  style.textContent =
    "#__pdPrintRoot{display:none}" +
    "@page{size:" + w + "mm " + h + "mm;margin:" + ((size && size.margin) || 0) + "mm}" +
    "@media print{html,body{margin:0!important;padding:0!important;background:#fff!important}" +
    // The phone shell pins html/body to the screen (height:100%; overflow:hidden),
    // which clipped a multi-page print/PDF to its FIRST page — let it flow.
    "html,body{height:auto!important;min-height:0!important;overflow:visible!important;position:static!important}" +
    "body>*{display:none!important}body>#__pdPrintRoot{display:block!important}" +
    "#__pdPrintRoot,#__pdPrintRoot *{letter-spacing:normal!important;color:#000!important;font-family:'IBM Plex Sans Thai','Sarabun','Leelawadee UI',Tahoma,sans-serif;" +
      "text-rendering:geometricPrecision;-webkit-font-smoothing:none;-webkit-print-color-adjust:exact;print-color-adjust:exact}}";
  document.head.appendChild(style);
  const cleanup = () => { try { root.remove(); style.remove(); } catch (e) {} window.removeEventListener("afterprint", cleanup); };
  window.addEventListener("afterprint", cleanup);
  const imgs = Array.from(root.querySelectorAll("img"));
  // Wait for the web font too — printing before it lands falls back to a thin system face.
  const fontsReady = (document.fonts && document.fonts.ready) ? document.fonts.ready.catch(() => {}) : Promise.resolve();
  Promise.all([fontsReady, ...imgs.map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }))])
    .then(() => { if (beforePrint) { try { beforePrint(root); } catch (e) {} } })
    .then(() => setTimeout(() => { try { window.focus(); window.print(); } catch (e) {} }, 60));
  setTimeout(cleanup, 60000);
}

/* Paper for the printed ใบปะหน้า — remembered per device (it follows the printer). */
const PACK_LABEL_SIZES = [
  { id: "100x150", label: "100 × 150 มม.", w: 100, h: 150 },
  { id: "75x100",  label: "75 × 100 มม.",  w: 75,  h: 100 }
];
function packLabelSize() {
  let id = "";
  try { id = localStorage.getItem("ims_pack_label_size") || ""; } catch (e) {}
  return PACK_LABEL_SIZES.find(s => s.id === id) || PACK_LABEL_SIZES[0];
}
function setPackLabelSize(id) {
  try { localStorage.setItem("ims_pack_label_size", id); } catch (e) {}
  window.dispatchEvent(new CustomEvent("ims-pack-label-size"));
}

/* What the printed ใบปะหน้า shows — set by the owner, stored in the shared
   store settings (store_settings.main.packLabel) so every device prints alike.
   The recipient block is always printed. */
const PACK_LABEL_FIELDS = [
  { group: "หัวใบ",  items: [["header", "หมายเลข Label / เลขออร์เดอร์"]] },
  { group: "ผู้ส่ง",  items: [["sender", "แสดงผู้ส่ง"], ["senderName", "ชื่อ"], ["senderAddr", "ที่อยู่"], ["senderPhone", "เบอร์โทร"]] },
  { group: "ผู้รับ",  items: [["recvPhone", "เบอร์โทร"], ["cod", "เก็บเงินปลายทาง (COD)"], ["carrier", "ขนส่ง"]] },
  { group: "สินค้า", items: [["items", "แสดงรายการสินค้า"], ["itemSku", "รหัส (SKU)"], ["itemName", "ชื่อสินค้า"], ["itemQty", "จำนวน"]] },
  { group: "โน้ต",   items: [["notes", "โน้ตเตือนพนักงาน (ออร์เดอร์ + ช่อง)"]] },
  { group: "พิมพ์รวม", items: [["packList", "แนบหน้ารายการแพ็คต่อท้ายใบปะหน้าแต่ละออร์เดอร์"]] }
];
const PACK_LABEL_DEFAULT = { header: true, sender: true, senderName: true, senderAddr: true, senderPhone: true,
  recvPhone: true, cod: true, carrier: true, items: true, itemSku: true, itemName: true, itemQty: true, notes: true, packList: false };
function packLabelConfig() {
  let st = window._DB_STORE;
  if (!st) { try { st = JSON.parse(localStorage.getItem("ims_store") || "null"); } catch (e) {} }
  return { ...PACK_LABEL_DEFAULT, ...((st && st.packLabel) || {}) };
}
function canEditPackLabel() {
  const u = window.__currentUser;
  return !!u && (u.role === "admin" || u.role === "manager");
}
/* Merge into the FULL store blob (never write packLabel alone — the row holds
   sender/shop info too), then announce it so the shells' store state follows. */
async function savePackLabelConfig(next) {
  let base = window._DB_STORE;
  if (!base) { try { base = JSON.parse(localStorage.getItem("ims_store") || "null"); } catch (e) {} }
  const prevStore = window._DB_STORE;
  const store = { ...(typeof DEFAULT_STORE !== "undefined" ? DEFAULT_STORE : {}), ...(base || {}), packLabel: next };
  window._DB_STORE = store;
  try { localStorage.setItem("ims_store", JSON.stringify(store)); } catch (e) {}
  window.dispatchEvent(new CustomEvent("ims-store-change"));
  const res = window.dbSaveStoreSettings ? await dbSaveStoreSettings(store).catch(e => ({ error: e.message })) : { ok: true };
  if (res && res.error) {
    window._DB_STORE = prevStore;
    try { if (prevStore) localStorage.setItem("ims_store", JSON.stringify(prevStore)); } catch (e) {}
    window.dispatchEvent(new CustomEvent("ims-store-change"));
    return { error: res.error };
  }
  return { ok: true };
}

/* Reminders for whoever packs this parcel: the order's own note, then each
   shelf note (packLocNote) for the shelves this order picks from, once each. */
function packLabelNotes(order, lines) {
  const out = [];
  // Owner's order note first — it's the instruction for THIS parcel.
  const own = (order && typeof packOrderNote === "function") ? packOrderNote(order.id) : null;
  if (own) out.push({ tag: "โน้ตออร์เดอร์", text: own.text });
  if (order && order.note) out.push({ tag: "หมายเหตุออร์เดอร์", text: String(order.note) });
  const seen = new Set();
  (lines || []).forEach(l => {
    if (!l || !l.loc || seen.has(l.loc)) return;
    seen.add(l.loc);
    const n = (typeof packLocNote === "function") ? packLocNote(l.loc) : null;
    if (n && n.text) out.push({ tag: "ช่อง " + ((l.parts && l.parts.pos) || l.loc), text: n.text });
  });
  return out;   // [{ tag, text }] — text may hold line breaks
}

/* Layout: หมายเลข Label + order no. │ ผู้ส่ง │ ผู้รับ (big) │ สินค้าที่ต้องแพ็ค.
   Sizes are in pt and scaled for the 75×100 roll, with a floor so nothing
   drops below what a 203-dpi thermal head prints legibly. */
function buildPackLabelHtml(order, lines, size, cfgOverride, recipOverride) {
  const small = size.w < 100;
  const pt = (n) => Math.max(small ? 8 : 9, Math.round(n * (small ? 0.8 : 1) * 2) / 2) + "pt";
  const pad = small ? 4 : 5.5;
  const rule = `border-top:${small ? 0.35 : 0.45}mm solid #000;margin:${small ? 2 : 2.8}mm 0`;
  const cap = `font-size:${pt(9)};font-weight:700;margin-bottom:${small ? 0.6 : 1}mm`;
  const s = (typeof storeSenderTemplate === "function") ? storeSenderTemplate() : {};
  const r = recipOverride || packRecipientFor(order) || {};
  const ref = (typeof orderShortId === "function") ? orderShortId(order) : order.id;
  const all = (lines || []).filter(l => l && (Number(l.qty) || 0) > 0);
  const maxRows = small ? 4 : 9;
  const shown = all.length > maxRows ? all.slice(0, maxRows - 1) : all;
  // Many item rows = less room: start the notes smaller so they, not the
  // address, give way (fitPackLabel shrinks them further via --nfit).
  const busy = shown.length >= (small ? 3 : 5);
  const noteBase = small ? (busy ? pt(8.5) : pt(9.5)) : (busy ? pt(9.5) : pt(10.5));
  // Never print a note below 7pt (a 203-dpi thermal head smears anything
  // smaller) — past that, fitPackLabel cuts lines instead of shrinking.
  const noteMin = Math.min(1, 7 / parseFloat(noteBase));
  const pcs = all.reduce((n, l) => n + (Number(l.qty) || 0), 0);
  let addrLines = (r.addrLines && r.addrLines.length) ? r.addrLines : [r.addr].filter(Boolean);
  // A typed one-line address: start the locality (แขวง/ตำบล/ต.) on its own line.
  if (addrLines.length === 1) {
    const m = /\s(?=(?:แขวง|ตำบล|ต\.))/.exec(addrLines[0]);
    if (m && m.index > 0) addrLines = [addrLines[0].slice(0, m.index), addrLines[0].slice(m.index + 1)];
  }
  const one = "white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
  const c = cfgOverride || packLabelConfig();
  // Recipient text scales by --fit; a long address shrinks until the label fits.
  const fit = (n) => `calc(${pt(n)} * var(--fit,1))`;
  const showSender = c.sender && ((c.senderName && s.name) || (c.senderAddr && (s.addr1 || s.addr2)) || (c.senderPhone && s.phone));
  const showItems = c.items && (c.itemSku || c.itemName || c.itemQty) && all.length > 0;
  const notes = c.notes ? packLabelNotes(order, lines) : [];
  // The last visible text column takes the free width; qty stays pinned right.
  const flexCol = c.itemName ? "name" : "sku";
  return (
    `<div class="__pdLbl" data-nmin="${noteMin.toFixed(2)}" style="width:${size.w}mm;height:${size.h}mm;box-sizing:border-box;padding:${pad}mm;display:flex;flex-direction:column;overflow:hidden;line-height:1.3;font-weight:500">` +
      // header
      (c.header ? `<div style="display:flex;justify-content:space-between;align-items:baseline;gap:2mm">` +
        `<span style="font-size:${pt(9)};font-weight:700;white-space:nowrap">หมายเลข Label</span>` +
        `<span style="font-size:${pt(14)};font-weight:700;${one}">${_escPD(ref)}</span></div>` +
      `<div style="${rule}"></div>` : "") +
      // sender
      (showSender ? `<div style="${cap}">ผู้ส่ง</div>` +
      (c.senderName && s.name ? `<div style="font-size:${pt(12)};font-weight:700">${_escPD(s.name)}</div>` : "") +
      (c.senderAddr ? [s.addr1, s.addr2].filter(Boolean).map(a => `<div style="font-size:${pt(10)}">${_escPD(a)}</div>`).join("") : "") +
      (c.senderPhone && s.phone ? `<div style="font-size:${pt(10)}">โทร. ${_escPD(s.phone)}</div>` : "") +
      `<div style="${rule}"></div>` : "") +
      // recipient
      `<div style="${cap}">ผู้รับ</div>` +
      `<div style="font-size:${fit(19)};font-weight:700;line-height:1.25">${_escPD(r.name)}</div>` +
      addrLines.map(a => `<div style="font-size:${fit(13)};line-height:1.4;margin-top:0.6mm">${_escPD(a)}</div>`).join("") +
      (c.recvPhone && r.phone ? `<div style="font-size:${fit(14)};font-weight:700;margin-top:${small ? 0.8 : 1.4}mm">โทร. ${_escPD(r.phone)}</div>` : "") +
      (c.cod && r.cod > 0 ? `<div style="border:0.6mm solid #000;padding:1.2mm;margin-top:2mm;font-size:${pt(15)};font-weight:700;text-align:center">เก็บเงินปลายทาง ฿${_escPD(r.cod.toLocaleString())}</div>` : "") +
      (c.carrier && r.carrier ? `<div style="font-size:${pt(10)};font-weight:700;margin-top:1mm">ขนส่ง: ${_escPD(r.carrier)}</div>` : "") +
      // items
      (showItems ? `<div style="${rule}"></div>` +
      `<div style="${cap};display:flex;justify-content:space-between;gap:2mm"><span>สินค้าที่ต้องแพ็ค</span>` +
        `<span style="white-space:nowrap">${all.length} รายการ · รวม ${pcs} ชิ้น</span></div>` +
      shown.map(l =>
        `<div style="display:flex;gap:1.5mm;align-items:baseline;font-size:${pt(10.5)};margin-top:0.5mm">` +
          (c.itemSku ? `<span style="font-weight:700;${flexCol === "sku" ? "flex:1;min-width:0;" + one : "white-space:nowrap"}">${_escPD(l.sku || (c.itemName ? "" : l.name || ""))}</span>` : "") +
          (c.itemName ? `<span style="flex:1;min-width:0;${one}">${_escPD(l.name || "")}</span>` : "") +
          (!c.itemSku && !c.itemName ? `<span style="flex:1"></span>` : "") +
          (c.itemQty ? `<span style="font-weight:700;white-space:nowrap">× ${_escPD(l.qty)}</span>` : "") + `</div>`).join("") +
      (shown.length < all.length ? `<div style="font-size:${pt(10)};font-weight:700;margin-top:0.5mm">… และอีก ${all.length - shown.length} รายการ</div>` : "") : "") +
      // notes — boxed so they read as a warning, not part of the address
      // One block per note: a black tag (ออร์เดอร์ / ช่อง A) on its own line, the
      // text below at full width with its own line breaks kept. Side-by-side
      // squeezed long shelf tags and split Thai words on the 75×100 roll; the
      // 1.5 line-height keeps stacked Thai tone marks from touching.
      (notes.length ? `<div style="border:0.7mm solid #000;border-radius:1mm;padding:${small ? "0.8mm 1.4mm" : "1.2mm 1.8mm"};margin-top:${small ? 1.2 : 2}mm">` +
        notes.map((n, i) =>
          `<div class="__pdNB" style="${i ? `margin-top:${small ? 0.8 : 1.2}mm;padding-top:${small ? 0.8 : 1.2}mm;border-top:0.3mm dashed #000;` : ""}">` +
            `<span style="display:inline-block;background:#000;color:#fff;font-size:${pt(9)};font-weight:700;padding:0.3mm 1.4mm;border-radius:0.8mm;line-height:1.35">${_escPD(n.tag)}</span>` +
            // --nfit shrinks the NOTES first (fitPackLabel) so the address never pays
            // for a long note; blank lines are dropped on paper only.
            // Each line is its own .__pdNL so fitPackLabel can drop trailing lines
            // when even a shrunk note won't fit beside a long item list.
            `<div style="font-size:calc(${noteBase} * var(--nfit,1));font-weight:700;line-height:1.35;margin-top:${small ? 0.3 : 0.5}mm;word-break:break-word">` +
              String(n.text).replace(/\n\s*\n+/g, "\n").split("\n").map(t => `<div class="__pdNL">${_escPD(t) || "&nbsp;"}</div>`).join("") +
            `</div>` +
          `</div>`).join("") +
        `<div class="__pdNMore" style="display:none;font-size:${pt(8.5)};font-weight:700;margin-top:0.6mm">… ดูโน้ตเต็มในแอป</div>` +
      `</div>` : "") +
    `</div>`);
}
/* The page that follows an order's ใบปะหน้า in a batch when "แนบรายการแพ็ค" is
   on: every pick line (shelf · SKU · name · qty) with a tick box, at the label's
   own size so it prints on the same roll. A longer list shrinks its rows to
   stay on ONE page (down to a 6.5pt floor a thermal head still prints); only
   past that cap does it continue on more pages (หน้า 1/2 …). Notes go last.
   Returns an array of page html strings. */
function buildPackListPages(order, lines, size, thumbs) {
  const small = size.w < 100;
  const all = (lines || []).filter(l => l && (Number(l.qty) || 0) > 0);
  const per = small ? 6 : 10;
  const chunks = [];
  for (let i = 0; i < all.length; i += per) chunks.push(all.slice(i, i + per));
  if (!chunks.length) chunks.push([]);
  return chunks.map((rows, k) => _packListPageHtml(order, all, rows, size, k, chunks.length, thumbs || {}));
}
/* Product photos for the pack list → small JPEG data URIs keyed by sku. Stored
   images are a mix of huge data: URIs and remote CDN urls; a 240 px thumbnail
   keeps the PDF small, and a data: src is the only kind the SVG rasteriser can
   draw. A photo that won't load (no CORS, gone) is just left out. */
const _packThumbCache = {};
async function packListThumbs(lines) {
  let imgs = (typeof loadProductImages === "function") ? (loadProductImages() || {}) : {};
  // The full photo set loads in the background and can take ~30 s after the app
  // opens (hundreds of rows, some multi-hundred-KB) — printing before that gave
  // a pack list with no photos. Until it lands, read just this order's rows.
  const loaded = window._DB_PRODUCT_IMAGES && Object.keys(window._DB_PRODUCT_IMAGES).length;
  if (!loaded && typeof sb !== "undefined" && sb) {
    const want = [...new Set((lines || []).map(l => l && l.sku).filter(Boolean))].map(s => "img:" + s);
    if (want.length) {
      try {
        const { data } = await sb.from("app_state").select("key, value").in("key", want);
        if (data && data.length) {
          imgs = { ...imgs };
          data.forEach(r => { if (r && typeof r.value === "string" && r.value) imgs[r.key.slice(4)] = r.value; });
        }
      } catch (e) {}
    }
  }
  const out = {};
  await Promise.all((lines || []).map(async (l) => {
    // Same lookup as the A4 ใบรายการแพ็คสินค้า, so both sheets show the same photo.
    const sku = l && l.sku;
    const src = sku && ((typeof resolveProductImage === "function") ? resolveProductImage(sku, imgs) : imgs[sku]);
    if (!src) return;
    if (_packThumbCache[sku + "|" + src.length]) { out[sku] = _packThumbCache[sku + "|" + src.length]; return; }
    try {
      const load = (u) => new Promise((res, rej) => {
        const i = new Image();
        if (!/^data:/.test(u)) i.crossOrigin = "anonymous";
        i.onload = () => res(i); i.onerror = rej;
        setTimeout(rej, 8000);
        i.src = u;
      });
      // The 168 px thumbnail is enough for this ≤240 px draw and saves egress;
      // a photo without one falls back to the original.
      const th = (typeof productThumbUrl === "function") ? productThumbUrl(src) : src;
      const im = th !== src ? await load(th).catch(() => load(src)) : await load(src);
      const k = Math.min(1, 240 / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k));
      const g = c.getContext("2d");
      g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(im, 0, 0, c.width, c.height);
      out[sku] = _packThumbCache[sku + "|" + src.length] = c.toDataURL("image/jpeg", 0.85);
      c.width = c.height = 0;
    } catch (e) {}
  }));
  return out;
}
/* Black-and-white platform mark for printed sheets (thermal heads print no
   colour): drawn inline so it needs no asset and rasterises with the page.
   Shopee bag, Facebook "f", LINE bubble; anything else gets its letter tile. */
function _platformMarkSvg(platform, mm) {
  const m = (typeof channelMark === "function") ? channelMark(platform) : null;
  const id = String((m && m.name) || platform || "").toLowerCase();
  const wrap = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${mm}mm" height="${mm}mm" style="display:block;flex:none">${body}</svg>`;
  const txt = (t, size, y) => `<text x="12" y="${y}" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-weight="700" font-size="${size}" fill="#fff">${_escPD(t)}</text>`;
  if (id.includes("shopee")) return wrap(
    `<path d="M8 7.5V7a4 4 0 0 1 8 0v.5" fill="none" stroke="#000" stroke-width="1.8" stroke-linecap="round"/>` +
    `<path d="M3.6 7.5h16.8l-1.3 13.1a2 2 0 0 1-2 1.8H6.9a2 2 0 0 1-2-1.8z" fill="#000"/>` + txt("S", 11, 19));
  if (id.includes("facebook")) return wrap(`<circle cx="12" cy="12" r="11" fill="#000"/>` +
    `<path d="M13.4 22.9v-7.6h2.5l.4-3h-2.9v-1.9c0-.9.3-1.5 1.5-1.5h1.5V6.2a20 20 0 0 0-2.2-.1c-2.2 0-3.7 1.3-3.7 3.8v2.3H8v3h2.5v7.6z" fill="#fff"/>`);
  if (id.includes("line")) return wrap(`<path d="M12 2.5c-5.8 0-10.5 3.8-10.5 8.5 0 4.2 3.7 7.7 8.8 8.4.9.2.7.9.6 2-.1.7.4.9 1 .5 3.4-2.2 10.6-6.3 10.6-10.9 0-4.7-4.7-8.5-10.5-8.5z" fill="#000"/>` + txt("LINE", 5.6, 13));
  const short = (m && /^[A-Z0-9]+$/.test(m.short)) ? m.short : "OT";
  return wrap(`<rect x="1" y="1" width="22" height="22" rx="6" fill="#000"/>` + txt(short, short.length > 2 ? 7 : 9.5, 15.5));
}
/* "ตึกพาณิชย์ › ชั้น 1 › A" → "ชั้น 1 › A": the floor matters (A exists on more
   than one), the building rarely does and costs the row its width. */
function _packListShelf(loc) {
  const segs = String(loc || "").split("›").map(x => x.trim()).filter(Boolean);
  return segs.length > 2 ? segs.slice(1).join(" › ") : segs.join(" › ");
}
function _packListPageHtml(order, all, shown, size, k, nPages, thumbs) {
  const small = size.w < 100;
  const pt = (n) => Math.max(small ? 8 : 9, Math.round(n * (small ? 0.8 : 1) * 2) / 2) + "pt";
  const pad = small ? 4 : 5.5;
  const rule = `border-top:${small ? 0.35 : 0.45}mm solid #000;margin:${small ? 1.6 : 2.2}mm 0`;
  const one = "white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
  const ref = (typeof orderShortId === "function") ? orderShortId(order) : order.id;
  const r = packRecipientFor(order) || {};
  const pcs = all.reduce((n, l) => n + (Number(l.qty) || 0), 0);
  const notes = k === nPages - 1 ? packLabelNotes(order, all) : [];
  // Row density: full size up to 4 (75×100) / 6 (100×150) rows, then scaled
  // down so up to 6 / 10 rows still fit on this one page.
  const d = Math.max(0.6, Math.min(1, (small ? 4 : 6) / Math.max(1, shown.length)));
  const fit = (n) => `calc(${Math.max(6.5, Math.round(n * (small ? 0.8 : 1) * d * 2) / 2)}pt * var(--fit,1))`;
  const ph = ((small ? 9 : 13) * d).toFixed(1);
  const bx = ((small ? 3 : 3.6) * Math.max(0.8, d)).toFixed(1);
  const box = `display:inline-block;width:${bx}mm;height:${bx}mm;border:0.35mm solid #000;flex:none`;
  // Every block above and including the rows has a FIXED height in mm, so where
  // a photo sits never depends on font metrics. On phones the photos are painted
  // onto the canvas at positions measured in the page (iOS drops <img> from the
  // rasterised SVG); with content-sized rows, the page's and the rasteriser's
  // slightly different line heights drifted every photo further off its frame.
  const rpad = (small ? 0.7 : 1) * d;
  const rowH = (Number(ph) + 2 * rpad + 0.2).toFixed(2);   // + the dashed separator
  const fixed = (mm) => `height:${mm}mm;box-sizing:border-box;overflow:hidden;flex:none`;
  return (
    `<div class="__pdLbl" data-nmin="0.7" style="width:${size.w}mm;height:${size.h}mm;box-sizing:border-box;padding:${pad}mm;overflow:hidden;line-height:1.3;font-weight:500">` +
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:2mm;${fixed(small ? 5 : 6.4)}">` +
        `<span style="font-size:${pt(13)};font-weight:700;white-space:nowrap">รายการแพ็ค${nPages > 1 ? `<span style="font-size:${pt(9)}"> หน้า ${k + 1}/${nPages}</span>` : ""}</span>` +
        `<span style="font-size:${pt(13)};font-weight:700;${one}">${_escPD(ref)}</span></div>` +
      // Marketplace orders: the platform's own order no. — what the packer matches
      // against the platform label / app, which never shows our SO id.
      // Platform mark + name on every order; marketplace orders add their order no.
      ((pf) => pf ? `<div style="display:flex;align-items:center;gap:1.6mm;margin-top:1mm;font-size:${pt(11)};font-weight:700;min-width:0;${fixed(small ? 4.8 : 6)}">` +
        _platformMarkSvg(pf, small ? 4.5 : 5.5) + `<span style="${one}">${_escPD(pf)}${order.platformOrderNo ? " · คำสั่งซื้อ " + _escPD(order.platformOrderNo) : ""}</span></div>` : "")(
        (typeof packPlatformOf === "function") ? packPlatformOf(order) : (order.channel || "")) +
      (r.name ? `<div style="font-size:${pt(10)};margin-top:0.6mm;line-height:${small ? 4 : 4.8}mm;${one};${fixed(small ? 4 : 4.8)}">ผู้รับ: ${_escPD(r.name)}</div>` : "") +
      `<div style="${rule}"></div>` +
      `<div style="display:flex;justify-content:space-between;align-items:center;font-size:${pt(9)};font-weight:700;margin-bottom:0.8mm;${fixed(small ? 4 : 4.6)}"><span>ช่อง · สินค้า</span><span>${all.length} รายการ · รวม ${pcs} ชิ้น</span></div>` +
      (all.length ? shown.map((l, i) =>
        `<div style="display:flex;gap:1.6mm;align-items:center;font-size:${fit(10.5)};padding:${rpad.toFixed(2)}mm 0;${fixed(rowH)};${i ? "border-top:0.2mm dashed #000;" : ""}">` +
          `<span style="${box}"></span>` +
          (thumbs[l.sku]
            ? `<img src="${thumbs[l.sku]}" alt="" style="width:${ph}mm;height:${ph}mm;flex:none;object-fit:cover;border:0.2mm solid #000;border-radius:1mm;display:block">`
            : `<span style="width:${ph}mm;height:${ph}mm;flex:none;box-sizing:border-box;border:0.2mm dashed #000;border-radius:1mm;font-size:${fit(7)};display:flex;align-items:center;justify-content:center;text-align:center;line-height:1.1">ไม่มีรูป</span>`) +
          `<div style="flex:1;min-width:0">` +
            `<div style="display:flex;gap:1.4mm;align-items:baseline"><span style="font-weight:700;white-space:nowrap">${_escPD(l.sku || "")}</span>` +
            (l.loc && l.loc !== "-" ? `<span style="font-size:${fit(8.5)};${one}">ช่อง ${_escPD(_packListShelf(l.loc))}</span>` : "") + `</div>` +
            (l.name && l.name !== l.sku ? `<div style="font-size:${fit(9.5)};${one}">${_escPD(l.name)}</div>` : "") +
          `</div>` +
          `<span style="font-size:${fit(13)};font-weight:700;white-space:nowrap">× ${_escPD(l.qty)}</span>` +
        `</div>`).join("")
        : `<div style="font-size:${pt(10)}">ไม่มีรายการสินค้าในระบบ — ดูในแอป</div>`) +
      (k < nPages - 1 ? `<div style="font-size:${pt(10)};font-weight:700;margin-top:0.8mm;text-align:right">ต่อหน้าถัดไป →</div>` : "") +
      (notes.length ? `<div style="border:0.6mm solid #000;border-radius:1mm;padding:1mm 1.6mm;margin-top:${small ? 1.4 : 2}mm">` +
        notes.map((n, i) => `<div class="__pdNB" style="font-size:calc(${pt(9.5)} * var(--nfit,1));font-weight:700;${i ? "margin-top:0.8mm;" : ""}word-break:break-word">` +
          `${_escPD(n.tag)}: ` + String(n.text).replace(/\n\s*\n+/g, "\n").split("\n").map(t => `<span class="__pdNL">${_escPD(t)} </span>`).join("") + `</div>`).join("") +
        `<div class="__pdNMore" style="display:none;font-size:${pt(8.5)};font-weight:700">… ดูโน้ตเต็มในแอป</div></div>` : "") +
    `</div>`);
}
/* Phones (iOS Safari, Android Chrome, the installed PWA) ignore @page size:
   the print sheet lays the label out on A4/Letter and the printer app shrinks
   it, so it comes out smaller than the roll. There we build an exact-size PDF
   instead — the same proven path as the mobile ฉลาก screen (labelsToPDF) — and
   the phone's PDF viewer prints it at true size. */
function _pdIsPhone() {
  return document.documentElement.getAttribute("data-mobile") === "1"
    || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
}
function _pdToast(msg) { window.dispatchEvent(new CustomEvent("ims-toast", { detail: msg })); }
async function _pdLabelPdf(html, size, name) {
  if (typeof labelsToPDF !== "function" || !window.jspdf) return false;
  // Lay out off-screen at real size in Sarabun — the face the rasteriser embeds —
  // so the fit measurement matches what lands in the PDF.
  const host = document.createElement("div");
  host.setAttribute("style", "position:fixed;left:-10000px;top:0;background:#fff;color:#000;letter-spacing:normal;font-family:'Sarabun','Leelawadee UI',Tahoma,sans-serif");
  host.innerHTML = html;
  document.body.appendChild(host);
  try {
    try { await document.fonts.ready; } catch (e) {}
    const lbl = host.firstElementChild;
    if (!lbl) return false;
    if (lbl.classList.contains("__pdLbl")) fitPackLabel(host);
    return await labelsToPDF([lbl], size, name, _pdToast);
  } finally { host.remove(); }
}
function printOrderAddress(order, lines, sizeId) {
  const size = PACK_LABEL_SIZES.find(x => x.id === sizeId) || packLabelSize();
  const html = buildPackLabelHtml(order, lines, size);
  if (_pdIsPhone()) {
    _pdToast("กำลังสร้างไฟล์ใบปะหน้า " + size.w + "×" + size.h + " มม.…");
    _pdLabelPdf(html, size, (order && order.id) || "label").then(ok => { if (!ok) _printPDHtml(html, size, fitPackLabel); });
    return;
  }
  _printPDHtml(html, size, fitPackLabel);
}
/* ใบรายการแพ็ค — an A4 check sheet the packer prints and ticks by hand: one
   block per order, in the order given (every line with its photo, shelf, qty
   and a tick box, the order's total pieces, the same reminders the label
   prints). Lines come from packLinesForOrder, so the
   shelf is the one the sale actually debited — same as the screen. A4 is the
   phone print sheet's default paper, so no exact-size PDF path is needed. */
function buildPackChecklistHtml(orders, sheetNo) {
  const list = (orders || []).filter(Boolean).map(o => ({
    o, lines: ((typeof packLinesForOrder === "function") ? packLinesForOrder(o) : []).filter(l => (Number(l.qty) || 0) > 0)
  }));
  const pcsOf = (ls) => ls.reduce((n, l) => n + (Number(l.qty) || 0), 0);
  const allPcs = list.reduce((n, x) => n + pcsOf(x.lines), 0);
  const shelf = (l) => {
    if (!l.loc || l.loc === "-") return "—";
    const p = l.parts || {};
    const path = [p.building, p.floor].filter(Boolean).map(_escPD).join(" › ");
    return `<b>${_escPD(p.pos || l.loc)}</b>${path ? `<div style="font-size:8.5pt">${path}</div>` : ""}`;
  };
  const box = `<span style="display:inline-block;width:4.2mm;height:4.2mm;border:0.35mm solid #000;border-radius:0.6mm;vertical-align:middle"></span>`;
  const imgs = (typeof loadProductImages === "function") ? loadProductImages() : {};
  const photo = (sku) => {
    const url = (typeof resolveProductImage === "function") ? resolveProductImage(sku, imgs) : "";
    // 16 mm on paper is well served by the 168 px thumbnail (Supabase egress);
    // a photo without one falls back to the original.
    const th = (url && typeof productThumbUrl === "function") ? productThumbUrl(url) : url;
    const fb = th !== url ? ` data-full="${_escPD(url)}" onerror="this.onerror=null;this.src=this.dataset.full"` : "";
    return url
      ? `<img src="${_escPD(th)}"${fb} alt="" style="width:16mm;height:16mm;object-fit:cover;border:0.2mm solid #000;border-radius:1mm;display:block">`
      : `<div style="width:16mm;height:16mm;border:0.2mm dashed #000;border-radius:1mm;font-size:7pt;display:flex;align-items:center;justify-content:center">ไม่มีรูป</div>`;
  };
  const th = "text-align:left;font-size:9.5pt;font-weight:700;padding:1.4mm 1.6mm;border-bottom:0.45mm solid #000";
  const td = "font-size:10.5pt;padding:1.6mm;border-bottom:0.2mm solid #000;vertical-align:middle";
  const num = "text-align:right;white-space:nowrap";
  const table = (rows) =>
    `<table style="width:100%;border-collapse:collapse;margin-top:1.5mm">` +
      `<thead><tr><th style="${th};width:6mm">✓</th><th style="${th};width:6mm">#</th><th style="${th};width:17mm">รูป</th><th style="${th}">รหัส (SKU)</th><th style="${th}">ชื่อสินค้า</th><th style="${th}">ตำแหน่ง</th>` +
      `<th style="${th};${num}">จำนวน</th></tr></thead><tbody>` +
      rows.map((l, i) =>
        `<tr style="page-break-inside:avoid"><td style="${td}">${box}</td><td style="${td}">${i + 1}</td><td style="${td}">${photo(l.sku)}</td>` +
        `<td style="${td};font-weight:700;white-space:nowrap">${_escPD(l.sku)}</td><td style="${td}">${_escPD(l.name)}</td>` +
        `<td style="${td};white-space:nowrap">${shelf(l)}</td>` +
        `<td style="${td};${num};font-size:13pt;font-weight:700">${_escPD(l.qty)}</td></tr>`).join("") +
      `</tbody></table>`;
  const pfOf = (o) => (typeof packPlatformOf === "function") ? packPlatformOf(o) : (o.platform || o.channel || "อื่นๆ");
  const byPf = Object.entries(list.reduce((m, x) => { const k = pfOf(x.o); m[k] = (m[k] || 0) + 1; return m; }, {}));
  const now = new Date().toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" });
  const head =
    `<div style="display:flex;justify-content:space-between;align-items:flex-end;gap:4mm;border-bottom:0.6mm solid #000;padding-bottom:2mm">` +
      `<div><div style="font-size:17pt;font-weight:700">ใบรายการแพ็คสินค้า</div><div style="font-size:9.5pt">PS TACTICAL · พิมพ์ ${_escPD(now)}</div>` +
        (sheetNo ? `<div style="font-size:10pt;font-weight:700;margin-top:0.5mm">เลขที่ใบ ${_escPD(sheetNo)}</div>` : "") + `</div>` +
      `<div style="text-align:right"><div style="font-size:11pt;font-weight:700">${list.length} ออร์เดอร์ · รวม ${allPcs} ชิ้น</div>` +
        (byPf.length > 1 ? `<div style="font-size:9.5pt;margin-top:0.5mm">${byPf.map(([k, n]) => _escPD(k) + " " + n).join(" · ")}</div>` : "") + `</div>` +
    `</div>`;
  const blocks = list.map(({ o, lines }, oi) => {
    const ref = (typeof orderShortId === "function") ? orderShortId(o) : o.id;
    const pf = pfOf(o);
    const who = (typeof isLabelPlaceholderName === "function" && isLabelPlaceholderName(o.customer)) ? "" : (o.customer || "");
    const notes = packLabelNotes(o, lines);
    const meta = [o.platformOrderNo ? "คำสั่งซื้อ " + o.platformOrderNo : "", o.carrier ? "ขนส่ง " + o.carrier : ""].filter(Boolean);
    return `<div style="margin-top:5mm;border:0.45mm solid #000;border-radius:1.5mm;padding:2.5mm 3mm;page-break-inside:avoid">` +
      `<div style="display:flex;justify-content:space-between;align-items:baseline;gap:3mm">` +
        `<div style="font-size:13pt;font-weight:700">${list.length > 1 ? (oi + 1) + ". " : ""}` +
          `<span style="display:inline-block;border:0.6mm solid #000;font-size:11pt;padding:0 2mm;border-radius:1mm;margin-right:1.5mm">${_escPD(pf)}</span>${_escPD(ref)}${who ? " · " + _escPD(who) : ""}</div>` +
        `<div style="font-size:12pt;font-weight:700;white-space:nowrap">${lines.length} รายการ · ${pcsOf(lines)} ชิ้น</div></div>` +
      (meta.length ? `<div style="font-size:9.5pt">${meta.map(_escPD).join(" · ")}</div>` : "") +
      (lines.length ? table(lines) : `<div style="font-size:10pt;margin-top:1.5mm">— ไม่มีรายการสินค้าในระบบ (ดูใบปะหน้า) —</div>`) +
      (notes.length ? `<div style="margin-top:2mm;border:0.45mm dashed #000;padding:1.5mm 2mm;font-size:10pt;font-weight:700;white-space:pre-line">` +
        notes.map(n => `📌 ${_escPD(n.tag)}: ${_escPD(n.text)}`).join("\n") + `</div>` : "") +
      `<div style="display:flex;gap:6mm;margin-top:3mm;font-size:9.5pt">` +
        ["ผู้หยิบ", "ผู้แพ็ค", "ผู้ตรวจ"].map(t => `<span style="flex:1">${t} ________________</span>`).join("") +
      `</div></div>`;
  }).join("");
  return `<div style="width:100%;box-sizing:border-box;line-height:1.35;font-weight:500">${head}${blocks}</div>`;
}
/* Every print gets its own sheet number, printed on the page AND used as the
   saved PDF's file name (browsers name it after document.title), so two
   sheets never overwrite / get confused and staff can tell which run an
   order was already on: ใบรายการแพ็ค_PL-20261012-115530-K7_3ออร์เดอร์_SO-1_SO-2_SO-3 */
function packChecklistSheetNo() {
  const d = new Date(), z = (n) => String(n).padStart(2, "0");
  const rnd = Math.random().toString(36).slice(2, 4).toUpperCase();
  return `PL-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}-${rnd}`;
}
function packChecklistFileName(list, sheetNo) {
  const clean = (v) => String(v || "").replace(/[\\/:*?"<>|#%\s]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  const ids = list.map(o => clean((typeof orderShortId === "function") ? orderShortId(o) : o.id)).filter(Boolean);
  let tail = ids.slice(0, 6).join("_");
  if (ids.length > 6) tail += `_และอีก${ids.length - 6}`;
  return `ใบรายการแพ็ค_${sheetNo}_${list.length}ออร์เดอร์${tail ? "_" + tail : ""}`.slice(0, 150);
}
function printPackChecklist(orders, pushToast) {
  const list = (orders || []).filter(Boolean);
  if (!list.length) { (pushToast || _pdToast)("ไม่มีออร์เดอร์ให้พิมพ์"); return; }
  const sheetNo = packChecklistSheetNo();
  const prevTitle = document.title;
  let restored = false;
  const restore = () => { if (restored) return; restored = true; document.title = prevTitle; window.removeEventListener("afterprint", restore); };
  document.title = packChecklistFileName(list, sheetNo);
  window.addEventListener("afterprint", restore);
  setTimeout(restore, 120000);   // afterprint never fires on some phones
  _printPDHtml(buildPackChecklistHtml(list, sheetNo), { w: 210, h: 297, margin: 10 });
}

/* Preview first, then print — opened from ANY order list (pack queue + packed,
   Outbound, Tracking, mobile). Self-mounting (its own root on <body>) so no
   shell has to host it; _printPDHtml hides every other body child on paper,
   this overlay included. The paper is laid out at real A4 width and zoomed
   down to fit a phone, so what's on screen is what prints. */
let _pclRoot = null, _pclHost = null, _pclClose = null;
function openPackChecklist(orders, pushToast) {
  const list = (orders || []).filter(Boolean);
  if (!list.length) { (pushToast || _pdToast)("ไม่มีออร์เดอร์ให้เปิด"); return; }
  // Every line + photo is built at once — hundreds of orders can stall a phone.
  if (list.length > 100 && !confirm(`เปิดใบรายการ ${list.length} ออร์เดอร์?
จำนวนมากอาจใช้เวลาสักครู่ (เลือกเฉพาะบางออร์เดอร์ได้)`)) return;
  if (!_pclHost) {
    _pclHost = document.createElement("div");
    _pclHost.id = "__pclHost";
    document.body.appendChild(_pclHost);
    _pclRoot = ReactDOM.createRoot(_pclHost);
  }
  if (_pclClose) _pclClose(true);   // reopening replaces the open one (keeps its history entry)
  // The phone's back button must close the sheet, not change the screen under
  // it — same same-URL history entry as openProductImageViewer.
  let closed = false, pushed = false;
  // See openPackLabelBatch: a pop back onto our own entry = a layer above closed.
  const onPop = () => { if (history.state && history.state.__imsPackList) return; teardown(); };
  const teardown = () => {
    if (closed) return;
    closed = true; _pclClose = null;
    window.removeEventListener("popstate", onPop);
    _pclRoot.render(null);
  };
  const close = (keepEntry) => {
    if (closed) return;
    const ours = pushed && history.state && history.state.__imsPackList;
    teardown();
    if (ours && !keepEntry) history.back();
  };
  _pclClose = close;
  const reuse = !!(history.state && history.state.__imsPackList);
  try {
    if (!reuse) history.pushState({ ...(history.state || {}), __imsPackList: 1 }, "");
    pushed = true; window.addEventListener("popstate", onPop);
  } catch (e) {}
  _pclRoot.render(<PackChecklistPreview key={Date.now()} orders={list} pushToast={pushToast} onClose={() => close(false)}/>);
}
function PackChecklistPreview({ orders, pushToast, onClose }) {
  const boxRef = useRefPD(null);
  const [zoom, setZoom] = useStatePD(1);
  // Product photos (cloud img:* rows, Woo catalog) and shelves load in the
  // BACKGROUND after start-up — a sheet opened early showed "ไม่มีรูป" while
  // the print a moment later had them. Rebuild whenever that data lands.
  const [rev, setRev] = useStatePD(0);
  useEffectPD(() => {
    const evs = ["ims-images-change", "ims-woo-catalog-change", "ims-products-change", "ims-product-locs-change", "ims-labels-change"];
    let t = 0;
    const bump = () => { clearTimeout(t); t = setTimeout(() => setRev(r => r + 1), 150); };
    evs.forEach(ev => window.addEventListener(ev, bump));
    return () => { clearTimeout(t); evs.forEach(ev => window.removeEventListener(ev, bump)); };
  }, []);
  const html = React.useMemo(() => buildPackChecklistHtml(orders), [orders, rev]);
  const pcs = React.useMemo(() => orders.reduce((n, o) => n + packLinesForOrder(o).reduce((m, l) => m + (Number(l.qty) || 0), 0), 0), [orders, rev]);
  useEffectPD(() => {
    const fit = () => { const w = boxRef.current ? boxRef.current.clientWidth - 24 : 794; setZoom(Math.min(1, Math.max(0.3, w / 794))); };
    fit();
    const esc = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("resize", fit);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("resize", fit); window.removeEventListener("keydown", esc); };
  }, []);
  return (
    <div role="dialog" aria-modal="true" aria-label="ใบรายการแพ็คสินค้า" onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: "max(12px, env(safe-area-inset-top)) 12px max(12px, env(safe-area-inset-bottom))" }}>
      <div onClick={e => e.stopPropagation()}
        style={{ width: "100%", maxWidth: 860, height: "100%", maxHeight: "100%", display: "flex", flexDirection: "column", background: "var(--surface)", color: "var(--fg)", borderRadius: 14, overflow: "hidden", boxShadow: "var(--shadow-lg)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", borderBottom: "1px solid var(--line, var(--border))" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>ใบรายการแพ็คสินค้า</div>
            <div style={{ fontSize: 12, color: "var(--muted)" }}>{orders.length} ออร์เดอร์ · รวม {pcs} ชิ้น</div>
          </div>
          <button className="btn btn-primary" onClick={() => printPackChecklist(orders, pushToast)}><Icons.Print size={15}/> พิมพ์</button>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="ปิด"><Icons.X size={16}/></button>
        </div>
        <div ref={boxRef} style={{ flex: 1, overflow: "auto", background: "var(--surface-2)", padding: 12, WebkitOverflowScrolling: "touch" }}>
          <div style={{ zoom, width: 794, margin: "0 auto", background: "#fff", color: "#000", padding: 38, boxSizing: "border-box", borderRadius: 4, boxShadow: "0 1px 4px rgba(0,0,0,.15)",
            fontFamily: "'IBM Plex Sans Thai','Sarabun','Leelawadee UI',Tahoma,sans-serif", letterSpacing: "normal" }}
            dangerouslySetInnerHTML={{ __html: html }}/>
        </div>
      </div>
    </div>
  );
}

/* Shrink the recipient block step by step until nothing spills off the paper
   (floor 55% — still bigger than the sender/item text at that point). The
   root is display:none on screen, so measure it off-screen at real size. */
function fitPackLabel(root) {
  const lbl = root.querySelector(".__pdLbl");
  if (!lbl) return;
  const prev = root.getAttribute("style") || "";
  // Keep the caller's font while measuring — the PDF path lays out in Sarabun.
  root.setAttribute("style", "display:block;position:fixed;left:-10000px;top:0;font-family:" + (root.style.fontFamily || "'IBM Plex Sans Thai','Sarabun',Tahoma,sans-serif"));
  const over = () => lbl.scrollHeight > lbl.clientHeight + 1;
  // Start from the full note every time (the same node can be re-fitted).
  const nls = Array.from(lbl.querySelectorAll(".__pdNL"));
  const more = lbl.querySelector(".__pdNMore");
  const blocks = Array.from(lbl.querySelectorAll(".__pdNB"));
  nls.forEach(n => { n.style.display = ""; });
  blocks.forEach(b => { b.style.display = ""; });
  if (more) { more.style.display = "none"; more.style.marginTop = "0.6mm"; more.textContent = "… ดูโน้ตเต็มในแอป"; }
  // 1) Notes give way first (down to the 7pt floor) — the recipient is what the courier reads.
  let nf = 1;
  lbl.style.setProperty("--nfit", "1");
  const nmin = Math.max(0.6, parseFloat(lbl.getAttribute("data-nmin")) || 0.6);
  while (over() && nf - 0.05 >= nmin - 0.001) {
    nf = Math.round((nf - 0.05) * 100) / 100;
    lbl.style.setProperty("--nfit", String(nf));
  }
  // 2) Still too long (many items + long note): drop the note's last lines and
  //    say so — the full note is in the app. At least one line always stays.
  for (let k = nls.length - 1; over() && k >= 1; k--) {
    nls[k].style.display = "none";
    if (more) more.style.display = "block";
  }
  //    Even one line won't fit: collapse the box to a single pointer line, so the
  //    packer still knows there IS a note — never at the address's expense.
  if (over() && blocks.length && more) {
    blocks.forEach(b => { b.style.display = "none"; });
    more.style.display = "block";
    more.style.marginTop = "0";
    more.textContent = "มีโน้ตถึงคนแพ็ค — ดูในแอป";
  }
  // 3) Only then shrink the recipient block.
  let f = 1;
  lbl.style.setProperty("--fit", "1");
  while (lbl.scrollHeight > lbl.clientHeight + 1 && f > 0.55) {
    f = Math.round((f - 0.05) * 100) / 100;
    lbl.style.setProperty("--fit", String(f));
  }
  root.setAttribute("style", prev);
}
function printOrderFile(file) {
  const f = safeOrderFile(file);
  if (!f) return;
  if (f.type === "application/pdf") { openOrderFile(f); return; }
  const size = packLabelSize();
  const img = `<img src="${_escPD(f.dataUrl)}" style="width:${size.w}mm;height:${size.h}mm;object-fit:contain;display:block">`;
  if (_pdIsPhone() && window.jspdf) {
    // Same @page problem on phones: put the photo on an exact-size PDF page.
    const im = new Image();
    im.onload = () => {
      try {
        const { jsPDF } = window.jspdf;
        const pdf = new jsPDF({ unit: "mm", format: [size.w, size.h], orientation: "portrait" });
        const k = Math.min(size.w / im.naturalWidth, size.h / im.naturalHeight);
        const w = im.naturalWidth * k, h = im.naturalHeight * k;
        pdf.addImage(f.dataUrl, (/png/i.test(f.type) ? "PNG" : "JPEG"), (size.w - w) / 2, (size.h - h) / 2, w, h, undefined, "FAST");
        savePdf(pdf, String(f.name || "label").replace(/\.[a-z0-9]+$/i, "").replace(/[/\\:*?"<>|]/g, "_") + "_" + size.id + ".pdf");
      } catch (e) { _printPDHtml(img, size); }
    };
    im.onerror = () => _printPDHtml(img, size);
    im.src = f.dataUrl;
    return;
  }
  _printPDHtml(img, size);
}

/* ── พิมพ์ใบปะหน้ารวม ── every attached label (order_files) of a list of orders,
   grouped by platform, printed in ONE run: a multi-page print on desktop, an
   exact-size multi-page PDF on phones (same @page problem as printOrderFile).
   Each PDF page is rasterised with pdf.js at ~300 dpi so barcodes stay
   scannable; a landscape page is turned to fit the portrait roll. "Printed"
   is remembered per device only — it is a convenience, not shared state. */
/* Kept PER ACCOUNT (owner's rule): two people sharing one phone/PC each see only
   what THEY printed. Keyed by the signed-in user's id; the old shared key
   (ims_label_printed_v1, one list per device) is dropped, not inherited, since
   it can't be told whose prints it held. */
const LABEL_PRINTED_KEY = "ims_label_printed_v2";
function _labelPrintedKey() {
  const u = window.__currentUser || {};
  const who = String(u.id || u.email || "").trim();
  return who ? LABEL_PRINTED_KEY + ":" + who : "";
}
function labelPrintedMap() {
  const k = _labelPrintedKey();
  if (!k) return {};
  try { return JSON.parse(localStorage.getItem(k) || "{}") || {}; } catch (e) { return {}; }
}
function markLabelsPrinted(ids) {
  const k = _labelPrintedKey();
  if (!k) return;
  const m = labelPrintedMap(), now = Date.now(), cutoff = now - 30 * 86400000;
  Object.keys(m).forEach(id => { if (!(m[id] > cutoff)) delete m[id]; });
  (ids || []).forEach(id => { m[id] = now; });
  try { localStorage.setItem(k, JSON.stringify(m)); } catch (e) {}
  try { localStorage.removeItem("ims_label_printed_v1"); } catch (e) {}
}
function _loadImg(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("เปิดรูปไม่ได้")); i.src = src; });
}
/* Draw onto a white canvas, rotated 90° when the source is landscape and the
   paper is portrait (or the other way round). */
function _labelCanvasFrom(src, sw, sh, portrait) {
  const rotate = portrait ? sw > sh * 1.05 : sh > sw * 1.05;
  const c = document.createElement("canvas");
  c.width = rotate ? sh : sw; c.height = rotate ? sw : sh;
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  if (rotate) { g.translate(c.width, 0); g.rotate(Math.PI / 2); }
  g.drawImage(src, 0, 0, sw, sh);
  return c;
}
async function _orderFilePages(file, size) {
  const f = safeOrderFile(file);
  if (!f) return [];
  const portrait = size.h >= size.w;
  if (f.type !== "application/pdf") {
    const im = await _loadImg(f.dataUrl);
    const c = _labelCanvasFrom(im, im.naturalWidth, im.naturalHeight, portrait);
    // A real label photo is ~1000 px+ (readOrderFile keeps up to 1600). Far less
    // is usually a screenshot / product picture put in the label slot by mistake.
    const page = { dataUrl: c.toDataURL("image/jpeg", 0.92), fmt: "JPEG", w: c.width, h: c.height,
      lowRes: Math.min(im.naturalWidth, im.naturalHeight) < 500 };
    c.width = c.height = 0;
    return [page];
  }
  const lib = await _loadPdfJs();
  lib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + "pdf.worker.min.js";
  const bin = atob(f.dataUrl.split(",")[1] || "");
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const doc = await lib.getDocument({ data: arr, isEvalSupported: false }).promise;
  const out = [];
  try {
    for (let n = 1; n <= Math.min(doc.numPages, 4); n++) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      // ~300 dpi, but never a canvas over 2400 px on its long side (phone memory).
      const scale = Math.min(300 / 72, 2400 / Math.max(base.width, base.height));
      const vp = page.getViewport({ scale });
      const c = document.createElement("canvas");
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const g = c.getContext("2d");
      g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      const r = _labelCanvasFrom(c, c.width, c.height, portrait);
      out.push({ dataUrl: r.toDataURL("image/png"), fmt: "PNG", w: r.width, h: r.height });
      // iOS Safari keeps a canvas's memory until it is shrunk — a long batch of
      // 300-dpi pages otherwise hits its canvas budget and renders blank.
      c.width = c.height = 0; r.width = r.height = 0;
    }
  } finally { doc.destroy(); }
  return out;
}
function _labelBatchName(groupName, count) {
  const d = new Date(), z = (n) => String(n).padStart(2, "0");
  const clean = String(groupName || "").replace(/[\\/:*?"<>|#%\s]+/g, "-");
  return `ใบปะหน้า_${clean}_${count}ใบ_${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`;
}
/* Fetch + rasterise, 3 files at a time. onProgress(done, total).
   An order with NO attached file but an address in the system (Facebook / LINE /
   walk-in — no marketplace label exists) gets the system's own ใบปะหน้า
   (buildPackLabelHtml, the same one พิมพ์ที่อยู่ prints) when `addrFallback`.
   A file that exists but won't load is a failure, never swapped for the address
   label — the attached one may carry the courier's barcode.
   Returns { pages:[{dataUrl,fmt,w,h} | {html}], okIds, failed:[order], fromAddr } in list order. */
async function collectOrderLabelPages(orders, size, onProgress, opts) {
  const addrFallback = !opts || opts.addrFallback !== false;
  const packList = !!(opts && opts.packList);
  const res = new Array(orders.length);
  let next = 0, done = 0;
  const work = async () => {
    while (next < orders.length) {
      const i = next++;
      const o = orders[i];
      try {
        const file = await loadOrderFile(o.id);
        if (file) res[i] = { o, pages: await _orderFilePages(file, size) };
        else if (addrFallback && (packRecipientFor(o) || {}).addr) {
          const lines = (typeof packLinesForOrder === "function") ? packLinesForOrder(o) : [];
          res[i] = { o, pages: [{ html: buildPackLabelHtml(o, lines, size) }], addr: true };
        } else res[i] = { o, pages: [] };
      } catch (e) { res[i] = { o, pages: [] }; }
      // "แนบรายการแพ็ค": the order's pick list right behind its own label page(s).
      // No product lines in the system → no page (nothing to list; a platform
      // label carries its own item table).
      const lines = packList && res[i].pages.length && (typeof packLinesForOrder === "function")
        ? packLinesForOrder(o).filter(l => l && (Number(l.qty) || 0) > 0) : [];
      if (lines.length) {
        const thumbs = await packListThumbs(lines);
        buildPackListPages(o, lines, size, thumbs).forEach(html => res[i].pages.push({ html }));
      }
      done++;
      if (onProgress) onProgress(done, orders.length);
    }
  };
  await Promise.all([work(), work(), work()]);
  const pages = [], okIds = [], failed = [];
  let fromAddr = 0;
  const lowRes = [];
  res.forEach(r => {
    if (!r.pages.length) { failed.push(r.o); return; }
    pages.push(...r.pages); okIds.push(r.o.id);
    if (r.addr) fromAddr++;
    if (r.pages.some(p => p.lowRes)) lowRes.push(r.o);
  });
  return { pages, okIds, failed, fromAddr, lowRes };
}
/* A generated address label → PNG at the label's size, laid out off-screen in
   Sarabun and fitted first (the same steps as _pdLabelPdf), via labels.jsx's
   iOS-safe rasteriser. */
async function _addrLabelPng(html, size) {
  if (typeof rasterizeLabel !== "function") throw new Error("ไม่มีตัวแปลงฉลาก");
  // The rasteriser lays the label out in the Sarabun files it embeds (labels.jsx
  // ensureSarabunFaceCss). Photos are painted at positions measured HERE, so this
  // layout must use those exact font files: Google's Sarabun (the page's) has
  // different line metrics, and on iPhone it may not even be loaded yet — either
  // way every painted photo drifted off its row. Same files under a private name.
  const faceCss = (typeof ensureSarabunFaceCss === "function") ? await ensureSarabunFaceCss() : "";
  if (faceCss && !document.getElementById("__lpMeasureFont")) {
    const st = document.createElement("style");
    st.id = "__lpMeasureFont";
    st.textContent = faceCss.replace(/font-family:"Sarabun"/g, 'font-family:"__LPSarabun"');
    document.head.appendChild(st);
  }
  const fam = faceCss ? "'__LPSarabun'," : "";
  if (faceCss) { try { await Promise.all(["400 16px __LPSarabun", "700 16px __LPSarabun"].map(f => document.fonts.load(f))); } catch (e) {} }
  const host = document.createElement("div");
  host.setAttribute("style", `position:fixed;left:-10000px;top:0;background:#fff;color:#000;letter-spacing:normal;font-family:${fam}'Sarabun','Leelawadee UI',Tahoma,sans-serif`);
  host.innerHTML = html;
  document.body.appendChild(host);
  try {
    try { await document.fonts.ready; } catch (e) {}
    const lbl = host.firstElementChild;
    const mm = (typeof MM_TO_PX !== "undefined") ? MM_TO_PX : 96 / 25.4;
    const wPx = Math.round(size.w * mm), hPx = Math.round(size.h * mm), scale = 4;
    // Lay out at the rasteriser's exact pixel box, then fit.
    lbl.style.width = wPx + "px"; lbl.style.height = hPx + "px";
    fitPackLabel(host);
    // iOS Safari leaves <img> out when it rasterises an SVG foreignObject (even
    // data: URIs), so the pack list's product photos came out blank on iPhone.
    // Measure each photo where the layout put it, then paint it onto the canvas
    // ourselves after the rasterise — identical on every browser.
    const base = lbl.getBoundingClientRect();
    const k = wPx / (base.width || wPx);
    const photos = Array.from(lbl.querySelectorAll("img")).map(im => {
      const r = im.getBoundingClientRect();
      return { src: im.getAttribute("src"), x: (r.left - base.left) * k, y: (r.top - base.top) * k, w: r.width * k, h: r.height * k };
    }).filter(p => p.src && p.w > 0 && p.h > 0);
    // Only the painted copy may show. Swap each <img> for an empty box of the
    // same size: rasterizeLabel DROPS any <img> not yet decoded (on iPhone a
    // freshly inserted data: image isn't), and a dropped photo collapsed its
    // slot so the row's text slid left under the painted photo.
    if (photos.length) lbl.querySelectorAll("img").forEach(im => {
      const ph = document.createElement("span");
      ph.style.cssText = im.style.cssText;
      ph.style.visibility = "hidden";
      ph.style.boxSizing = "content-box";
      im.replaceWith(ph);
    });
    const png = await rasterizeLabel(lbl, wPx, hPx, scale);
    if (!photos.length) return png;
    return await _paintPhotos(png, photos, scale, mm);
  } finally { host.remove(); }
}
async function _paintPhotos(png, photos, scale, mm) {
  const load = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  const bg = await load(png);
  const c = document.createElement("canvas");
  c.width = bg.naturalWidth; c.height = bg.naturalHeight;
  const g = c.getContext("2d");
  g.drawImage(bg, 0, 0);
  for (const p of photos) {
    let im;
    try { im = await load(p.src); } catch (e) { continue; }
    const x = p.x * scale, y = p.y * scale, w = p.w * scale, h = p.h * scale;
    // object-fit: cover — crop the source to the box's aspect.
    const s = Math.max(w / im.naturalWidth, h / im.naturalHeight);
    const sw = w / s, sh = h / s;
    const rad = Math.min(w, h, 1 * mm * scale);
    g.save();
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, w, h, rad); else g.rect(x, y, w, h);
    g.clip();
    g.fillStyle = "#fff"; g.fillRect(x, y, w, h);
    g.drawImage(im, (im.naturalWidth - sw) / 2, (im.naturalHeight - sh) / 2, sw, sh, x, y, w, h);
    g.restore();
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, w, h, rad); else g.rect(x, y, w, h);
    g.lineWidth = Math.max(1, 0.2 * mm * scale); g.strokeStyle = "#000"; g.stroke();
  }
  const out = c.toDataURL("image/png");
  c.width = c.height = 0;
  return out;
}
/* Returns how many pages went out (phone PDF may drop a page that won't rasterise). */
async function printLabelPages(pages, size, name) {
  if (_pdIsPhone() && window.jspdf) {
    const { jsPDF } = window.jspdf;
    const orient = size.w > size.h ? "landscape" : "portrait";
    const pdf = new jsPDF({ unit: "mm", format: [size.w, size.h], orientation: orient });
    let added = 0;
    for (const p of pages) {
      let img = p;
      if (p.html) {
        try { img = { dataUrl: await _addrLabelPng(p.html, size), fmt: "PNG", w: size.w, h: size.h }; }
        catch (e) { console.error("[label-batch] address label", e); continue; }
      }
      if (added) pdf.addPage([size.w, size.h], orient);
      const k = Math.min(size.w / img.w, size.h / img.h);
      const w = img.w * k, h = img.h * k;
      pdf.addImage(img.dataUrl, img.fmt, (size.w - w) / 2, (size.h - h) / 2, w, h, undefined, "FAST");
      added++;
    }
    if (added) savePdf(pdf, name + ".pdf");
    return added;
  }
  const html = pages.map((p, i) =>
    `<div class="__plbPg" style="width:${size.w}mm;height:${size.h}mm;display:flex;align-items:center;justify-content:center;overflow:hidden;${i < pages.length - 1 ? "break-after:page;page-break-after:always;" : ""}">` +
      (p.html ? p.html : `<img src="${_escPD(p.dataUrl)}" alt="" style="max-width:100%;max-height:100%;object-fit:contain;display:block">`) + `</div>`).join("");
  // The browser's "Save as PDF" names the file after document.title.
  const prevTitle = document.title;
  let restored = false;
  const restore = () => { if (restored) return; restored = true; document.title = prevTitle; window.removeEventListener("afterprint", restore); };
  document.title = name;
  window.addEventListener("afterprint", restore);
  setTimeout(restore, 120000);
  // Fit every generated label (fitPackLabel handles one .__pdLbl per root): show
  // the hidden print root off-screen so each page can be measured, then hide it.
  _printPDHtml(html, size, (root) => {
    const pgs = Array.from(root.querySelectorAll(".__plbPg")).filter(pg => pg.querySelector(".__pdLbl"));
    if (!pgs.length) return;
    root.setAttribute("style", "display:block;position:fixed;left:-10000px;top:0");
    pgs.forEach(pg => fitPackLabel(pg));
    root.removeAttribute("style");
  });
  return pages.length;
}

/* Self-mounting dialog (same pattern as openPackChecklist), so any order list on
   either fork can open it. `preset` = a platform name to highlight. */
let _plbRoot = null, _plbHost = null, _plbClose = null;
function openPackLabelBatch(orders, pushToast, preset) {
  const list = (orders || []).filter(Boolean);
  if (!list.length) { (pushToast || _pdToast)("ไม่มีออร์เดอร์"); return; }
  if (!_plbHost) {
    _plbHost = document.createElement("div");
    _plbHost.id = "__plbHost";
    document.body.appendChild(_plbHost);
    _plbRoot = ReactDOM.createRoot(_plbHost);
  }
  if (_plbClose) _plbClose(true);
  let closed = false, pushed = false;
  // Back landing on OUR entry means a layer above (the iPhone PDF viewer) just
  // closed — stay open; only a pop below our entry closes the dialog.
  const onPop = () => { if (history.state && history.state.__imsLabelBatch) return; teardown(); };
  const teardown = () => {
    if (closed) return;
    closed = true; _plbClose = null;
    window.removeEventListener("popstate", onPop);
    _plbRoot.render(null);
  };
  const close = (keepEntry) => {
    if (closed) return;
    const ours = pushed && history.state && history.state.__imsLabelBatch;
    teardown();
    if (ours && !keepEntry) history.back();
  };
  _plbClose = close;
  try {
    if (!(history.state && history.state.__imsLabelBatch)) history.pushState({ ...(history.state || {}), __imsLabelBatch: 1 }, "");
    pushed = true; window.addEventListener("popstate", onPop);
  } catch (e) {}
  _plbRoot.render(<PackLabelBatch key={Date.now()} orders={list} preset={preset || ""} pushToast={pushToast || _pdToast} onClose={() => close(false)}/>);
}
function PackLabelBatch({ orders, preset, pushToast, onClose }) {
  const ids = useOrderFileIds();
  const [sizeId, setSizeId] = useStatePD(() => packLabelSize().id);
  const [onlyNew, setOnlyNew] = useStatePD(false);
  // No file attached but the system has the address (Facebook / LINE …) → print
  // the system's own ใบปะหน้า for it. Remembered per device.
  const [useAddr, setUseAddr] = useStatePD(() => { try { return localStorage.getItem("ims_label_batch_addr") !== "0"; } catch (e) { return true; } });
  const [busy, setBusy] = useStatePD(null);        // null | { key, done, total }
  const [printedRev, setPrintedRev] = useStatePD(0);
  const [warn, setWarn] = useStatePD("");
  const size = PACK_LABEL_SIZES.find(s => s.id === sizeId) || PACK_LABEL_SIZES[0];
  const printed = React.useMemo(() => labelPrintedMap(), [printedRev]);
  useEffectPD(() => {
    const esc = (e) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [busy]);

  // Platform groups in queue order; the preset platform first.
  const groups = React.useMemo(() => {
    const m = new Map();
    orders.forEach(o => {
      const k = packPlatformOf(o);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(o);
    });
    const arr = [...m.entries()].map(([name, os]) => ({ name, orders: os }));
    if (preset) arr.sort((a, b) => (b.name === preset) - (a.name === preset));
    return arr;
  }, [orders, preset]);
  const hasAddr = React.useMemo(() => {
    const m = {};
    orders.forEach(o => { m[o.id] = !!(packRecipientFor(o) || {}).addr; });
    return m;
  }, [orders]);
  const stat = (os) => {
    const withFile = os.filter(o => ids.has(o.id));
    const withAddr = os.filter(o => !ids.has(o.id) && hasAddr[o.id]);
    const printable = useAddr ? os.filter(o => ids.has(o.id) || hasAddr[o.id]) : withFile;
    const todo = onlyNew ? printable.filter(o => !printed[o.id]) : printable;
    const pset = new Set(printable.map(o => o.id));
    return { withFile, withAddr, printable, todo, missing: os.filter(o => !pset.has(o.id)), done: printable.filter(o => printed[o.id]).length };
  };
  const allStat = stat(orders);

  const run = async (key, name, todo) => {
    if (busy || !todo.length) return;
    if (todo.length > 80 && !confirm(`พิมพ์ใบปะหน้า ${todo.length} ใบในครั้งเดียว?\nจำนวนมากอาจใช้เวลาสักครู่`)) return;
    setBusy({ key, done: 0, total: todo.length });
    let r;
    try {
      r = await collectOrderLabelPages(todo, size, (d, t) => setBusy({ key, done: d, total: t }), { addrFallback: useAddr, packList: packLabelConfig().packList });
      if (r.pages.length) {
        if (sizeId !== packLabelSize().id) setPackLabelSize(sizeId);
        r.sent = await printLabelPages(r.pages, size, _labelBatchName(name, r.okIds.length));
      }
    } catch (e) { setBusy(null); pushToast("เตรียมใบปะหน้าไม่สำเร็จ: " + (e.message || e)); return; }
    setBusy(null);
    if (!r.pages.length || !r.sent) { pushToast("เปิดใบปะหน้าไม่ได้ — ลองใหม่อีกครั้ง"); return; }
    markLabelsPrinted(r.okIds);
    setPrintedRev(x => x + 1);
    const short = (o) => (typeof orderShortId === "function") ? orderShortId(o) : o.id;
    const lost = r.pages.length - r.sent;
    pushToast(`${name}: เตรียมใบปะหน้า ${r.okIds.length} ออร์เดอร์ (${r.sent} หน้า)` + (r.fromAddr ? ` (จากที่อยู่ในระบบ ${r.fromAddr})` : "") +
      (r.failed.length ? ` · เปิดไม่ได้ ${r.failed.length} (${r.failed.slice(0, 3).map(short).join(", ")}${r.failed.length > 3 ? "…" : ""})` : "") +
      (lost > 0 ? ` · สร้างไม่สำเร็จ ${lost} ใบ` : ""));
    // Say it in the dialog too — a toast is gone before anyone reads the ids.
    setWarn(r.lowRes.length
      ? `รูปที่แนบความละเอียดต่ำ ${r.lowRes.length} ใบ — อาจไม่ใช่ใบปะหน้า (เช่น รูปสินค้า/ภาพหน้าจอ) ตรวจก่อนแปะ: ${r.lowRes.slice(0, 6).map(short).join(", ")}${r.lowRes.length > 6 ? "…" : ""}`
      : "");
  };

  const row = (key, name, st, icon) => {
    const running = busy && busy.key === key;
    return (
      <div key={key} style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px", borderRadius: 12, border: "1px solid var(--line, var(--border))", background: key === "_all" ? "var(--surface-2)" : "var(--surface)" }}>
        {icon}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 14.5 }}>{name}</div>
          <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.5 }}>
            แนบไฟล์ <b className="tnum" style={{ color: "var(--fg)" }}>{st.withFile.length}</b>
            {useAddr && st.withAddr.length > 0 && <> · จากที่อยู่ <b className="tnum" style={{ color: "var(--fg)" }}>{st.withAddr.length}</b></>}
            {st.done > 0 && <> · พิมพ์แล้ว <span className="tnum">{st.done}</span></>}
            {st.missing.length > 0 && <> · <span style={{ color: "var(--warning, var(--danger))" }}>ไม่มีใบปะหน้า <span className="tnum">{st.missing.length}</span></span></>}
          </div>
        </div>
        <button className={"btn" + (key === "_all" || !st.todo.length ? "" : " btn-primary")} disabled={!!busy || !st.todo.length}
          onClick={() => run(key, name, st.todo)} style={{ minHeight: 40, whiteSpace: "nowrap", opacity: st.todo.length ? 1 : 0.5 }}>
          {running ? `กำลังเตรียม ${busy.done}/${busy.total}`
            : st.todo.length ? <><Icons.Print size={15}/> พิมพ์ {st.todo.length} ใบ</>
            : (onlyNew && st.printable.length ? "พิมพ์ครบแล้ว" : "ไม่มีใบปะหน้า")}
        </button>
      </div>
    );
  };
  const missingAll = allStat.missing;

  return (
    <div role="dialog" aria-modal="true" aria-label="พิมพ์ใบปะหน้ารวม" onClick={() => { if (!busy) onClose(); }}
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: "max(12px, env(safe-area-inset-top)) 12px max(12px, env(safe-area-inset-bottom))" }}>
      <div onClick={e => e.stopPropagation()}
        style={{ width: "100%", maxWidth: 560, maxHeight: "100%", display: "flex", flexDirection: "column", background: "var(--surface)", color: "var(--fg)", borderRadius: 14, overflow: "hidden", boxShadow: "var(--shadow-lg)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", borderBottom: "1px solid var(--line, var(--border))" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>พิมพ์ใบปะหน้ารวม</div>
            <div style={{ fontSize: 12, color: "var(--muted)" }}>ใบปะหน้าที่แนบไว้ แยกตามแพลตฟอร์ม · {orders.length} ออร์เดอร์</div>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose} disabled={!!busy} aria-label="ปิด"><Icons.X size={16}/></button>
        </div>
        <div style={{ flex: 1, overflow: "auto", padding: 14, display: "flex", flexDirection: "column", gap: 10, WebkitOverflowScrolling: "touch" }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span style={{ fontSize: 12.5, color: "var(--muted)" }}>ขนาดกระดาษ</span>
            {PACK_LABEL_SIZES.map(s => (
              <button key={s.id} type="button" className={"btn btn-sm" + (s.id === sizeId ? " btn-primary" : "")} disabled={!!busy} onClick={() => setSizeId(s.id)}>{s.label}</button>
            ))}
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, cursor: "pointer", minHeight: 32 }}>
            <input type="checkbox" checked={onlyNew} disabled={!!busy} onChange={e => setOnlyNew(e.target.checked)} style={{ width: 18, height: 18 }}/>
            เฉพาะใบที่ฉันยังไม่เคยพิมพ์ (บัญชีนี้ บนเครื่องนี้)
          </label>
          <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13, cursor: "pointer", minHeight: 32, lineHeight: 1.5 }}>
            <input type="checkbox" checked={useAddr} disabled={!!busy} style={{ width: 18, height: 18, marginTop: 1, flex: "none" }}
              onChange={e => { setUseAddr(e.target.checked); try { localStorage.setItem("ims_label_batch_addr", e.target.checked ? "1" : "0"); } catch (x) {} }}/>
            <span>ออร์เดอร์ที่ไม่ได้แนบไฟล์ ให้พิมพ์ใบปะหน้าจากที่อยู่ในระบบแทน<br/><span style={{ fontSize: 11.5, color: "var(--muted)" }}>เช่น Facebook / LINE ที่ไม่มีใบปะหน้าจากแพลตฟอร์ม</span></span>
          </label>
          <div style={{ fontSize: 12.5, color: "var(--muted)", lineHeight: 1.5 }}>
            หน้ารายการแพ็คต่อท้ายแต่ละออร์เดอร์: <b style={{ color: "var(--fg)" }}>{packLabelConfig().packList ? "เปิด" : "ปิด"}</b> · เปลี่ยนได้ที่ ⚙ ตั้งค่าใบปะหน้า
          </div>
          {groups.length > 1 && row("_all", "ทุกแพลตฟอร์ม", allStat, <span className="pp-icon pp-icon-all pp-icon-lg"><Icons.Grid size={18}/></span>)}
          {groups.map(g => {
            const m = (typeof channelMark === "function") ? channelMark(g.name) : null;
            const icon = (typeof MarkTile === "function" && m) ? <MarkTile m={m} size={36}/> : <span className="pp-icon pp-icon-lg"/>;
            return row(g.name, g.name, stat(g.orders), icon);
          })}
          {warn && (
            <div role="alert" style={{ fontSize: 12.5, lineHeight: 1.6, padding: "8px 10px", borderRadius: 10, background: "var(--warning-soft, var(--danger-soft))", color: "var(--warning, var(--danger))", fontWeight: 600 }}>⚠ {warn}</div>
          )}
          {missingAll.length > 0 && (
            <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.6, padding: "8px 10px", borderRadius: 10, background: "var(--surface-2)" }}>
              ไม่มีใบปะหน้าและไม่มีที่อยู่: <span className="mono">{missingAll.slice(0, 8).map(o => (typeof orderShortId === "function") ? orderShortId(o) : o.id).join(", ")}{missingAll.length > 8 ? ` และอีก ${missingAll.length - 8}` : ""}</span>
            </div>
          )}
          <div style={{ fontSize: 11.5, color: "var(--muted)", lineHeight: 1.6 }}>
            {_pdIsPhone() ? "มือถือ: ระบบสร้างไฟล์ PDF ขนาดตรงกับกระดาษ — เปิดไฟล์แล้วสั่งพิมพ์" : "คอมพิวเตอร์: เปิดหน้าต่างพิมพ์ทีเดียวทุกใบ — เลือกเครื่องพิมพ์ฉลาก หรือ \"บันทึกเป็น PDF\""}
          </div>
        </div>
      </div>
    </div>
  );
}


/* ONE shop-wide setting for every printed ใบปะหน้า — opened from the แพ็คสินค้า
   page header (desktop PackQueue + mobile MPack), never per order. Shows a live
   preview with sample data so the owner sees the effect before printing. */
const PACK_LABEL_SAMPLE = {
  order: { id: "SO-20261007-001", note: "ของแตกง่าย ห่อบับเบิ้ล 2 ชั้น" },
  lines: [{ sku: "PST-001", name: "กระเป๋าอเนกประสงค์", qty: 1 }, { sku: "AFG-OT33-BK", name: "เสื้อยืดแทคติคอล สีดำ L", qty: 2 }],
  recip: { name: "คุณสมชาย ใจดี", phone: "080-000-0000", addrLines: ["99/12 หมู่ 3 ซอยสุขใจ ถนนประชาอุทิศ", "แขวงทุ่งครุ เขตทุ่งครุ กรุงเทพมหานคร 10140"], cod: 0, carrier: "Flash Express" }
};
function PackLabelSettings({ pushToast, mobile, onClose }) {
  const [cfg, setCfg] = useStatePD(() => packLabelConfig());
  const [paper, setPaper] = useStatePD(() => packLabelSize().id);
  const canEdit = canEditPackLabel();
  // Taps used to be DROPPED while a save was in flight (`if (saving) return`),
  // so ticking two boxes quickly kept only the first. Now every tap applies at
  // once and the saves run one after another, each writing the latest config;
  // a rejected save reverts to the last config the server accepted.
  const cfgRef = useRefPD(cfg), savedRef = useRefPD(cfg);
  const chainRef = useRefPD(Promise.resolve()), pendingRef = useRefPD(0);
  useEffectPD(() => {
    // Another device's change — but never over taps still waiting to save.
    const h = () => { if (pendingRef.current) return; const c = packLabelConfig(); cfgRef.current = savedRef.current = c; setCfg(c); };
    window.addEventListener("ims-store-change", h);
    return () => window.removeEventListener("ims-store-change", h);
  }, []);
  const toggle = (k) => {
    if (!canEdit) return;
    const next = { ...cfgRef.current, [k]: !cfgRef.current[k] };
    cfgRef.current = next; setCfg(next);
    pendingRef.current++;
    chainRef.current = chainRef.current.then(async () => {
      try {
        if (cfgRef.current !== next) return;   // a later tap saves the combined config
        const res = await savePackLabelConfig(next);
        if (res.error) {
          cfgRef.current = savedRef.current; setCfg(savedRef.current);
          if (pushToast) pushToast({ msg: "บันทึกการตั้งค่าใบปะหน้าไม่สำเร็จ — ตรวจสอบสิทธิ์", type: "error" });
        } else savedRef.current = next;
      } finally { pendingRef.current--; }
    });
  };
  const size = PACK_LABEL_SIZES.find(z => z.id === paper) || PACK_LABEL_SIZES[0];
  const html = buildPackLabelHtml(PACK_LABEL_SAMPLE.order, PACK_LABEL_SAMPLE.lines, size, cfg, PACK_LABEL_SAMPLE.recip);
  const pxPerMm = 3.78, scale = Math.min(1, (mobile ? 200 : 230) / (size.w * pxPerMm));
  return (
    <div className={mobile ? "m-card" : "card"} style={{ padding: 16, marginBottom: mobile ? 12 : 0 }}>
      <div className="row" style={{ justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
        <strong style={{ fontSize: 15 }}>⚙ ตั้งค่าใบปะหน้า</strong>
        {onClose && <button className="btn btn-sm btn-ghost" onClick={onClose}><Icons.X size={14}/></button>}
      </div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 12 }}>
        ตั้งครั้งเดียว ใช้กับใบปะหน้าทุกใบ ทุกเครื่อง · ชื่อและที่อยู่ผู้รับแสดงเสมอ
        {!canEdit && " · เฉพาะผู้ดูแล/ผู้จัดการแก้ไขได้"}
      </div>
      <div style={{ display: "flex", gap: 20, flexWrap: "wrap", alignItems: "flex-start" }}>
        <div style={{ flex: "1 1 240px", minWidth: 220 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 4 }}>ขนาดกระดาษ <span style={{ fontWeight: 400, color: "var(--muted)" }}>(ของเครื่องนี้)</span></div>
          <div className="row" style={{ gap: 6, marginBottom: 12 }}>
            {PACK_LABEL_SIZES.map(z => (
              <button key={z.id} className={"btn btn-sm" + (paper === z.id ? " btn-primary" : "")} onClick={() => { setPaper(z.id); setPackLabelSize(z.id); }}>{z.label}</button>
            ))}
          </div>
          {PACK_LABEL_FIELDS.map(g => (
            <div key={g.group} style={{ marginBottom: 10 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 4 }}>{g.group}</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px" }}>
                {g.items.map(([k, label]) => {
                  const off = !canEdit || (g.group === "ผู้ส่ง" && k !== "sender" && !cfg.sender) || (g.group === "สินค้า" && k !== "items" && !cfg.items);
                  return (
                    <label key={k} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: mobile ? 14 : 13, cursor: off ? "default" : "pointer", opacity: off && canEdit ? 0.45 : 1, minHeight: mobile ? 34 : 0 }}>
                      <input type="checkbox" checked={!!cfg[k]} disabled={off} onChange={() => toggle(k)} style={{ width: 17, height: 17 }}/> {label}
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <div style={{ flex: "0 0 auto", margin: mobile ? "0 auto" : 0 }}>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>ตัวอย่าง (ข้อมูลสมมติ)</div>
          <div style={{ width: size.w * pxPerMm * scale, height: size.h * pxPerMm * scale, overflow: "hidden", boxShadow: "var(--elev-2, 0 2px 10px rgba(0,0,0,.15))", background: "#fff" }}>
            <div style={{ transform: `scale(${scale})`, transformOrigin: "0 0", color: "#000", background: "#fff", fontFamily: "'IBM Plex Sans Thai','Sarabun',Tahoma,sans-serif", letterSpacing: "normal" }}
              dangerouslySetInnerHTML={{ __html: html }}/>
          </div>
        </div>
      </div>
    </div>
  );
}

/* One tap → print this order's label: the attached file if there is one, else
   the 100×150 address label. Used per parcel in the หยิบรวม sort step. */
function PackLabelButton({ order, lines, pushToast }) {
  const [busy, setBusy] = useStatePD(false);
  const go = async () => {
    setBusy(true);
    let file = null;
    try { file = await loadOrderFile(order.id); } catch (e) { pushToast("โหลดใบปะหน้าไม่ได้ — ลองใหม่"); setBusy(false); return; }
    setBusy(false);
    if (file) { printOrderFile(file); return; }
    const r = packRecipientFor(order) || {};
    if (r.addr) { printOrderAddress(order, lines); return; }
    pushToast("ออร์เดอร์นี้ยังไม่มีใบปะหน้าหรือที่อยู่");
  };
  return <button className="btn btn-sm" disabled={busy} onClick={go}><Icons.Print size={13}/> {busy ? "กำลังโหลด…" : "พิมพ์ใบปะหน้า"}</button>;
}

/* ── UI ── */
function PackShipDocs({ order, lines, pushToast, mobile, onCancelled }) {
  const [file, setFile] = useStatePD(null);
  const [state, setState] = useStatePD("loading");   // loading | none | ok | error
  const [busy, setBusy] = useStatePD(false);
  const [rev, setRev] = useStatePD(0);
  const inputRef = useRefPD(null);
  const canAttach = typeof canDo !== "function" || canDo("sell");
  const canUpload = canUploadOrderFile();
  const canCancel = typeof canDeleteData === "function" && canDeleteData();
  const r = packRecipientFor(order) || {};
  const [edit, setEdit] = useStatePD(null);   // null | { name, phone, addr, paste }
  const [paper, setPaper] = useStatePD(() => packLabelSize().id);
  useEffectPD(() => {
    const h = () => setPaper(packLabelSize().id);
    window.addEventListener("ims-pack-label-size", h);
    return () => window.removeEventListener("ims-pack-label-size", h);
  }, []);
  const startEdit = () => setEdit({ name: r.name || "", phone: r.phone || "", addr: r.addr || "", paste: "" });
  const splitPaste = () => {
    const p = (typeof parseRecipientBlob === "function") ? parseRecipientBlob(edit.paste) : null;
    if (!p) { pushToast("แยกที่อยู่ไม่ได้ — กรอกเองได้เลย"); return; }
    setEdit(e => ({ ...e, paste: "", name: p.name || e.name, phone: p.phone || e.phone, addr: [p.addr1, p.addr2].filter(Boolean).join(" ") || e.addr }));
  };
  const saveAddr = () => {
    if (typeof setOrderField !== "function") return;
    const nm = edit.name.trim();
    // customer too: search, tracking and the จัดส่ง list read it, not shipTo.
    setOrderField(order.id, { shipTo: { name: nm, phone: edit.phone.trim(), addr: edit.addr.trim() }, shipToAt: new Date().toISOString(), ...(nm ? { customer: nm } : {}) });
    setEdit(null);
    pushToast("บันทึกที่อยู่แล้ว");
  };

  /* Read order number + tracking off the label once it's loaded, and keep them on
     the order (overrides) so search / tracking / ship-status use the real numbers. */
  const [codes, setCodes] = useStatePD(null);   // null | "reading" | {orderNo,tracking,platform} | "none"
  /* Write what the label says onto the order. `replaced` = this device just swapped
     the label file: the new label then OVERWRITES customer / address / tracking
     (otherwise only empty fields are filled). Gated on canUpload — the same people
     who may change the file — so a packer without the sell cap no longer swaps the
     label while the order keeps the old name and address. */
  const applyLabelCodes = (c, replaced) => {
    if (!c || !canUpload || typeof setOrderField !== "function") return;
    const o = ((typeof buildOrders === "function") ? buildOrders() : []).find(x => x.id === order.id) || order;
    const st = o.shipTo || {};
    const ch = {};
    if (c.orderNo && c.orderNo !== o.platformOrderNo) ch.platformOrderNo = c.orderNo;
    if (c.platform && (replaced ? c.platform !== o.platform : !o.platform)) ch.platform = c.platform;
    if (c.tracking && (replaced ? c.tracking !== o.tracking : !o.tracking)) ch.tracking = c.tracking;
    if (c.name && (replaced ? c.name !== o.customer : isLabelPlaceholderName(o.customer))) ch.customer = c.name;
    if (replaced) {
      // A typed/old shipTo outranks the label in packRecipientFor, so replace it
      // whole whenever the new label carries any recipient detail.
      if ((c.addr || c.name) && (c.addr !== (st.addr || "") || (c.name || "") !== (st.name || "") || (c.phone || "") !== (st.phone || "")))
        ch.shipTo = { name: c.name || "", phone: c.phone || "", addr: c.addr || "", fromLabel: true };
    } else if (c.addr && !st.addr && !(packRecipientFor(o) || {}).addr) {
      ch.shipTo = { name: c.name || "", phone: c.phone || "", addr: c.addr };
    }
    if (Object.keys(ch).length) setOrderField(order.id, ch);
  };
  useEffectPD(() => {
    if (!file) { setCodes(null); return; }
    let alive = true;
    setCodes("reading");
    extractLabelCodes(file)
      .then(c => {
        if (!alive) return;
        setCodes(c || "none");
        applyLabelCodes(c, false);
      })
      .catch(() => { if (alive) setCodes("none"); });
    return () => { alive = false; };
  }, [file]);
  const shipped = order.status === "shipped" || order.status === "delivered";
  const markShipped = () => {
    if (typeof setOrderField !== "function") return;
    const c = codes && typeof codes === "object" ? codes : {};
    const ch = { status: "shipped", shippedAt: new Date().toISOString() };
    if (c.tracking && !order.tracking) ch.tracking = c.tracking;
    setOrderField(order.id, ch);
    pushToast("จัดส่งแล้ว — " + (c.orderNo || order.platformOrderNo || order.id));
  };

  useEffectPD(() => {
    let alive = true;
    setState("loading");
    loadOrderFile(order.id)
      .then(f => { if (alive) { setFile(f); setState(f ? "ok" : "none"); } })
      .catch(() => { if (alive) setState("error"); });
    return () => { alive = false; };
  }, [order.id, rev, order.docsMark]);   // docsMark: another device replaced the label

  const pick = async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    setBusy(true);
    try {
      const data = await readOrderFile(f);
      const res = await saveOrderFile(order.id, data);
      if (res.error) pushToast("แนบไฟล์ไม่สำเร็จ: " + res.error);
      else {
        const hadFile = !!file;
        // Read the NEW file right here instead of via the [file] effect + a ref:
        // the reload / docsMark re-render could cancel that effect and the
        // replace-overwrite was silently lost (old name + address stayed).
        // Any label the user uploads by hand wins — also after deleting the old
        // one first (no file at that moment), which is the other way to "change" it.
        let c = null;
        try { c = await extractLabelCodes(data); applyLabelCodes(c, true); } catch (_) {}
        pushToast(!c || !(c.name || c.addr)
          ? (hadFile ? "เปลี่ยนใบปะหน้าแล้ว" : "แนบใบปะหน้าแล้ว") + " — อ่านที่อยู่จากไฟล์ไม่ได้ ตรวจที่อยู่ผู้รับด้วย"
          : (hadFile ? "เปลี่ยนใบปะหน้าแล้ว" : "แนบใบปะหน้าแล้ว")); setRev(x => x + 1); refreshOrderFileIds().catch(() => {}); markOrderDocs(order.id, hadFile ? "เปลี่ยนใบปะหน้า" : "แนบใบปะหน้า");
      }
    } catch (err) { pushToast(err.message || "แนบไฟล์ไม่สำเร็จ"); }
    setBusy(false);
  };
  const remove = async () => {
    if (!confirm("ลบใบปะหน้าที่แนบไว้?")) return;
    setBusy(true);
    const res = await saveOrderFile(order.id, null);
    setBusy(false);
    if (res.error) pushToast(res.error); else { pushToast("ลบไฟล์แล้ว"); setRev(x => x + 1); refreshOrderFileIds().catch(() => {}); markOrderDocs(order.id, "ลบใบปะหน้า"); }
  };
  const cancel = async () => {
    const pcs = (lines || []).reduce((n, l) => n + (Number(l.qty) || 0), 0);
    const note = (typeof askText === "function")
      ? await askText(`ยกเลิกออร์เดอร์ ${order.id}?`, "ลูกค้ายกเลิก", { label: "เหตุผล (ไม่บังคับ)", message: `สินค้า ${pcs} ชิ้นจะถูกคืนเข้าตำแหน่งเดิม`, okLabel: "ยกเลิก + คืนสต็อก" })
      : (confirm(`ยกเลิกออร์เดอร์ ${order.id}? สินค้า ${pcs} ชิ้นจะถูกคืนเข้าตำแหน่งเดิม`) ? "ลูกค้ายกเลิก" : null);
    if (note === null) return;
    setBusy(true);
    const res = (typeof cancelOrdersAndRestock === "function") ? await cancelOrdersAndRestock([order], note) : { ok: false };
    setBusy(false);
    if (res.blocked) { pushToast("ไม่มีสิทธิ์ยกเลิกออร์เดอร์"); return; }
    if (!res.ok) return;
    if (res.restocked && res.restocked.length) {
      if (typeof clearPackEntry === "function") clearPackEntry(order.id);
      pushToast(`ยกเลิก ${order.id} — คืนสต็อก ${res.pieces} ชิ้น` + (res.locError ? " (ปรับตำแหน่งไม่สำเร็จ: " + res.locError + ")" : ""));
      if (onCancelled) onCancelled();
    } else {
      pushToast("ออร์เดอร์นี้ไม่ได้ตัดสต็อกผ่านระบบ หรือคืนสต็อกไปแล้ว — ยกเลิกที่หน้าจัดส่งสินค้าแทน");
    }
  };

  const card = mobile ? { className: "m-card", style: { padding: 14, marginTop: 12 } } : { className: "card", style: { padding: 14 } };
  const btn = "btn btn-sm";

  /* One layout for both forks. Mobile: one column (label file, recipient,
     attachments) with full-width 44px actions; desktop: a "เอกสารและการจัดส่ง"
     panel, label + recipient side by side, actions in one row. Cancel sits apart. */
  {
    const copyBtn = (text, what) => (
      <button type="button" className="sd-icon-btn" aria-label={"คัดลอก" + what} onClick={() => copyPackText(text, what, pushToast)}><Icons.Copy size={17}/></button>
    );
    return (
      <div className={"sd-stack" + (mobile ? "" : " is-desktop")}>
        {!mobile && (
          <div className="sd-panel-head">
            <div>
              <div className="sd-panel-title">เอกสารและการจัดส่ง</div>
              <div className="sd-hint">จัดการใบปะหน้า ที่อยู่ผู้รับ และหลักฐานการแพ็ค</div>
            </div>
            {shipped
              ? <span className="sd-chip-ok"><Icons.Check size={15}/> จัดส่งแล้ว</span>
              // Same rule as before the redesign: only once the label was read or the
              // order is packed — never as a shortcut that skips packing.
              : canAttach && ((codes && typeof codes === "object") || order.status === "packed") && <button type="button" className="sd-btn-sm sd-btn-sm-ok" onClick={markShipped}><Icons.Truck size={15}/> ส่งให้ขนส่งแล้ว</button>}
          </div>
        )}
        <div className="sd-cols">
        {/* ใบปะหน้าที่แนบ */}
        <section className="sd-card">
          <div className="sd-head">
            <span className="sd-head-icon"><Icons.File size={20}/></span>
            <span className="sd-title">ใบปะหน้าที่แนบ</span>
          </div>
          <input ref={inputRef} type="file" accept="image/*,application/pdf" style={{ display: "none" }} onChange={pick}/>
          {state === "loading" ? <div className="sd-muted">กำลังโหลด…</div>
            : state === "error" ? <div className="sd-error">โหลดไฟล์ไม่ได้ <button type="button" className="sd-link" onClick={() => setRev(x => x + 1)}>ลองใหม่</button></div>
            : !file ? (
              <>
                <div className="sd-muted">{busy ? "กำลังอัปโหลด…" : "ยังไม่มีไฟล์แนบ"}</div>
                {!busy && <div className="sd-hint">{canUpload ? "แนบรูปหรือ PDF ใบปะหน้าจากช่องทางขาย" : "ใช้ที่อยู่ด้านล่างแทน"}</div>}
                {canUpload && <button type="button" className="sd-btn sd-btn-outline" disabled={busy} onClick={() => inputRef.current && inputRef.current.click()}><Icons.Plus size={18}/> แนบใบปะหน้า</button>}
              </>
            ) : (
              <>
                <div className="sd-file">
                  {file.type === "application/pdf"
                    ? <span className="sd-file-badge">PDF</span>
                    : <img className="sd-file-thumb" src={file.dataUrl} alt="ใบปะหน้า"/>}
                  <span className="sd-file-name">{file.name || "ใบปะหน้า"}</span>
                </div>
                {codes === "reading" && <div className="sd-hint">กำลังอ่านเลขคำสั่งซื้อจากใบปะหน้า…</div>}
                {codes && typeof codes === "object" && (codes.orderNo || codes.tracking) && (
                  <div className="sd-codes">
                    {codes.orderNo && (
                      <div className="sd-code-row">
                        <span className="sd-code-label">{codes.platform && typeof ChannelMark === "function" ? <ChannelMark channel={codes.platform} size={18}/> : null}เลขคำสั่งซื้อ</span>
                        <span className="sd-code-val mono">{codes.orderNo}</span>
                        {copyBtn(codes.orderNo, "เลขคำสั่งซื้อ")}
                      </div>
                    )}
                    {codes.tracking && (
                      <div className="sd-code-row">
                        <span className="sd-code-label"><Icons.Box size={17}/>เลขพัสดุ</span>
                        <span className="sd-code-val mono">{codes.tracking}</span>
                        {copyBtn(codes.tracking, "เลขพัสดุ")}
                      </div>
                    )}
                  </div>
                )}
                {mobile ? (
                  <div className="sd-grid2">
                    <button type="button" className="sd-btn sd-btn-outline" onClick={() => printOrderFile(file)}><Icons.Print size={17}/> พิมพ์</button>
                    <button type="button" className="sd-btn sd-btn-outline" onClick={() => openOrderFile(file)}><Icons.Eye size={17}/> เปิดดู</button>
                    <button type="button" className="sd-btn sd-btn-outline" onClick={() => downloadOrderFile(file, "ใบปะหน้า-" + order.id)}><Icons.Download size={17}/> ดาวน์โหลด</button>
                    {canUpload && <button type="button" className="sd-btn sd-btn-outline" disabled={busy} onClick={() => inputRef.current && inputRef.current.click()}><Icons.Refresh size={17}/> เปลี่ยนไฟล์</button>}
                  </div>
                ) : (
                  <div className="sd-actions">
                    <button type="button" className="sd-abtn" onClick={() => openOrderFile(file)}><Icons.Eye size={15}/> เปิดดู</button>
                    <button type="button" className="sd-abtn" onClick={() => downloadOrderFile(file, "ใบปะหน้า-" + order.id)}><Icons.Download size={15}/> ดาวน์โหลด</button>
                    <button type="button" className="sd-abtn is-primary" onClick={() => printOrderFile(file)}><Icons.Print size={15}/> พิมพ์</button>
                    {(canUpload || canAttach) && <span className="sd-sep"/>}
                    {canUpload && <button type="button" className="sd-abtn" disabled={busy} onClick={() => inputRef.current && inputRef.current.click()}><Icons.File size={15}/> เปลี่ยนไฟล์</button>}
                    {canAttach && <button type="button" className="sd-abtn is-danger" aria-label="ลบไฟล์ใบปะหน้า" title="ลบไฟล์" disabled={busy} onClick={remove}><Icons.Trash size={15}/></button>}
                  </div>
                )}
                {mobile && (shipped || canAttach) ? (
                  <div className="sd-row-split">
                    {shipped
                      ? <span className="sd-status sd-status-ok"><Icons.Check size={15}/> จัดส่งแล้ว</span>
                      : canAttach && ((codes && typeof codes === "object") || order.status === "packed") ? <button type="button" className="sd-btn sd-btn-ghost-ok" onClick={markShipped}><Icons.Truck size={17}/> ส่งให้ขนส่งแล้ว</button> : <span/>}
                    {canAttach && <button type="button" className="sd-icon-btn sd-danger" aria-label="ลบไฟล์ใบปะหน้า" disabled={busy} onClick={remove}><Icons.Trash size={17}/></button>}
                  </div>
                ) : null}
              </>
            )}
        </section>

        {/* ที่อยู่ผู้รับ */}
        <section className="sd-card">
          <div className="sd-head">
            <span className="sd-head-icon"><Icons.Pin size={20}/></span>
            <span className="sd-title">ที่อยู่ผู้รับ</span>
            {canAttach && !edit && <button type="button" className="sd-btn-sm" onClick={startEdit}><Icons.Edit size={15}/> {r.addr ? "แก้ไข" : "เพิ่มที่อยู่"}</button>}
            {!mobile && !edit && <button type="button" className="sd-btn-sm sd-btn-sm-plain" disabled={!r.name && !r.addr} onClick={() => copyPackText([r.name, r.phone, r.addr].filter(Boolean).join("\n"), "ที่อยู่ทั้งหมด", pushToast)}><Icons.Copy size={15}/> คัดลอกทั้งหมด</button>}
          </div>
          {edit ? (
            <div className="sd-form">
              <textarea className="sd-input" rows={3} value={edit.paste} onChange={e => setEdit({ ...edit, paste: e.target.value })} placeholder="วางที่อยู่ทั้งก้อนจากแชท/Shopee แล้วกด แยกอัตโนมัติ"/>
              <button type="button" className="sd-btn sd-btn-outline" disabled={!edit.paste.trim()} onClick={splitPaste}>แยกอัตโนมัติ</button>
              <input className="sd-input" value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} placeholder="ชื่อผู้รับ"/>
              <input className="sd-input" value={edit.phone} inputMode="tel" onChange={e => setEdit({ ...edit, phone: e.target.value })} placeholder="เบอร์โทร"/>
              <textarea className="sd-input" rows={3} value={edit.addr} onChange={e => setEdit({ ...edit, addr: e.target.value })} placeholder="ที่อยู่ ตำบล อำเภอ จังหวัด รหัสไปรษณีย์"/>
              <div className="sd-grid2">
                <button type="button" className="sd-btn sd-btn-outline-plain" onClick={() => setEdit(null)}>ยกเลิก</button>
                <button type="button" className="sd-btn sd-btn-primary" disabled={!edit.name.trim() && !edit.addr.trim()} onClick={saveAddr}>บันทึกที่อยู่</button>
              </div>
            </div>
          ) : (
            <>
              <div className="sd-field">
                <span className="sd-name">{r.name || "—"}</span>
                {r.name && copyBtn(r.name, "ชื่อ")}
              </div>
              {r.phone && (
                <div className="sd-field">
                  <span className="sd-phone"><Icons.Phone size={17}/><span className="mono">{r.phone}</span></span>
                  {copyBtn(r.phone, "เบอร์โทร")}
                </div>
              )}
              <div className="sd-field">
                <span className={"sd-addr" + (r.addr ? "" : " is-empty")}>{r.addr || (canAttach ? "ยังไม่มีที่อยู่ — กด เพิ่มที่อยู่ หรือแนบไฟล์ใบปะหน้า" : "ไม่มีที่อยู่ — ใช้ไฟล์ใบปะหน้าที่แนบ")}</span>
                {r.addr && copyBtn(r.addr, "ที่อยู่")}
              </div>
              {(r.cod > 0 || r.carrier) && <div className="sd-hint">{r.carrier}{r.cod > 0 ? ` · COD ฿${r.cod.toLocaleString()}` : ""}</div>}
              {mobile && (
                <button type="button" className="sd-btn sd-btn-outline" disabled={!r.name && !r.addr} onClick={() => copyPackText([r.name, r.phone, r.addr].filter(Boolean).join("\n"), "ที่อยู่ทั้งหมด", pushToast)}>
                  <Icons.Clipboard size={18}/> คัดลอกข้อมูลทั้งหมด
                </button>
              )}
              <div className="sd-divider"/>
              <div className="sd-print-row">
                <label className="sd-label" htmlFor={"sd-paper-" + order.id}>ขนาดใบปะหน้า</label>
                <select id={"sd-paper-" + order.id} className="sd-input" value={paper} onChange={e => { setPaper(e.target.value); setPackLabelSize(e.target.value); }}>
                  {PACK_LABEL_SIZES.map(z => <option key={z.id} value={z.id}>{z.label}</option>)}
                </select>
                <button type="button" className="sd-btn sd-btn-outline" disabled={!r.addr} onClick={() => printOrderAddress(order, lines, paper)}>
                  <Icons.Print size={18}/> พิมพ์ใบปะหน้า
                </button>
              </div>
            </>
          )}
        </section>
        </div>

        <PackAttachments orderId={order.id} pushToast={pushToast} card={card} mobile={mobile} unified/>

        {canCancel && (
          <div className="sd-cancel-row">
            <button type="button" className="sd-cancel" disabled={busy} onClick={cancel}>
              {mobile ? <Icons.X size={16}/> : <Icons.Trash size={16}/>} ยกเลิกออร์เดอร์และคืนสต็อก
            </button>
            {!mobile && <span className="sd-hint">กรณีลูกค้ายกเลิกคำสั่งซื้อ</span>}
          </div>
        )}
      </div>
    );
  }

}

/* ── สั่งแพ็คใหม่ — ONE page: products + label/address + send ──
   The owner's ask: "จบที่หน้าเดียว ง่ายและเร็ว". Everything the packer needs is
   chosen here and committed through the existing sale choke point
   (commitIssueOrder → stock, shelves, history, order in the pack queue), then
   the label file / pasted address are attached to that order. Used by the
   desktop แพ็คสินค้า page (modal) and mobile (view "pack-new"). */
function PackNewOrder({ onClose, pushToast, mobile, addTo, user }) {
  // addTo = an order already in the pack queue → "เพิ่มรายการ" mode: same picker,
  // no label/address/channel step (the order has them), commit through
  // addItemsToPackOrder so only the ADDED lines are cut from stock.
  const [q, setQ] = useStatePD("");
  const [cart, setCart] = useStatePD([]);            // [{ key, type, sku?, id?, name, qty, items? }]
  const [file, setFile] = useStatePD(null);
  const [paste, setPaste] = useStatePD("");
  const [ch, setCh] = useStatePD(() => (typeof lastIssueChannel === "function" && lastIssueChannel()) || "other");
  const [busy, setBusy] = useStatePD(false);
  const sendingRef = useRefPD(false);   // sync latch: this commit moves stock
  const [pnOver, setPnOver] = useStatePD(false);   // desktop drag-and-drop highlight
  const inputRef = useRefPD(null);
  // Owner's note + extra photos for the packer, saved onto the new order right
  // after it is created — same stores as the pack screen's โน้ตออร์เดอร์ and
  // ไฟล์แนบ, so nothing has to be added a second time there.
  const [note, setNote] = useStatePD("");
  const [extras, setExtras] = useStatePD([]);         // [{ name, type, dataUrl }]
  const extraRef = useRefPD(null);
  const canNote = typeof canEditPackLocNotes === "function" && canEditPackLocNotes();
  const canExtra = canAddOrderAttachment();
  // เซ็ตด่วน — saved ชุดสินค้า shown as one-tap shortcuts. A tap drops the set's
  // items into the cart as ORDINARY sku lines, so each can be re-counted or
  // removed for this order; the order is then cut exactly like hand-picked lines.
  const [, setSetsTick] = useStatePD(0);
  useEffectPD(() => {
    const h = () => setSetsTick(t => t + 1);
    window.addEventListener("ims-bundles-change", h);
    return () => window.removeEventListener("ims-bundles-change", h);
  }, []);
  const [setFlash, setSetFlash] = useStatePD("");
  const [savingSet, setSavingSet] = useStatePD(false);
  // bundles RLS: only admin/manager may write — never offer a button the DB rejects.
  const canSaveSet = typeof createBundle === "function" && ["admin", "manager"].includes(String((window.__currentUser && window.__currentUser.role) || ""));

  const lq = q.trim().toLowerCase();
  const avail = (sku) => (typeof getEffectiveQty === "function" ? getEffectiveQty(sku) : ((PRODUCTS.find(p => p.sku === sku) || {}).qty || 0));
  // Always a full, scrollable list — typing only narrows it. Every word must
  // match (any order), so "ชุดเกราะ m" finds "ชุดเกราะ 55GEAR FCSK 3.0 [M]".
  // In-stock first; capped at 1000 rows (thumbnails are lazy).
  const words = lq.split(/\s+/).filter(Boolean);
  const match = (text) => { const t = String(text || "").toLowerCase(); return words.every(w => t.includes(w)); };
  // Sets live in their own เซ็ตด่วน row (not in this list); a search also finds a
  // set by any SKU inside it.
  const sets = ((typeof loadBundles === "function" ? loadBundles() : []) || [])
    .filter(b => b && Array.isArray(b.items) && b.items.length && match(b.name + " " + b.items.map(i => i.sku).join(" ")));
  const allHits = PRODUCTS.filter(p => match((p.name || "") + " " + p.sku + " " + (p.cat || "")))
    .map(p => ({ key: "s:" + p.sku, type: "sku", sku: p.sku, name: p.name, stock: avail(p.sku) }))
    .sort((a, b) => (b.stock > 0) - (a.stock > 0));
  const hits = allHits.slice(0, 1000);
  // A tap on the list only ADDS a product. A row already in the cart is never
  // bumped from here — brushing it while scrolling silently raised the qty and the
  // packer packed that wrong count. Quantity changes only via the cart's −/＋.
  const [flashKey, setFlashKey] = useStatePD("");
  const add = (h) => {
    if (cart.some(x => x.key === h.key)) {
      setFlashKey(h.key);
      setTimeout(() => setFlashKey(k => (k === h.key ? "" : k)), 1400);
      return;
    }
    setCart(c => c.some(x => x.key === h.key) ? c : [...c, { ...h, qty: 1 }]);
  };
  // Tap a set → its items join the cart as editable sku lines. A sku already in
  // the cart gets the set's quantity added (the set button is a deliberate tap,
  // not the scroll-brush the product list guards against).
  const addSet = (b) => {
    const picks = [], missing = [];
    (b.items || []).forEach(ci => {
      const p = PRODUCTS.find(x => x.sku === ci.sku);
      const n = Math.max(0, Math.round(Number(ci.qty) || 0));
      if (!p) { missing.push(ci.sku); return; }
      if (n) picks.push({ p, n });
    });
    if (!picks.length) { pushToast(`เซ็ต "${b.name}" ไม่มีสินค้าที่ใช้ได้` + (missing.length ? ` (ไม่พบ ${missing.join(", ")})` : "")); return; }
    setCart(c => {
      const next = c.slice();
      picks.forEach(({ p, n }) => {
        const key = "s:" + p.sku;
        const i = next.findIndex(x => x.key === key);
        if (i >= 0) next[i] = Object.assign({}, next[i], { qty: next[i].qty + n });
        else next.push({ key, type: "sku", sku: p.sku, name: p.name, stock: avail(p.sku), qty: n, fromSet: b.name });
      });
      return next;
    });
    setSetFlash(b.id);
    setTimeout(() => setSetFlash(k => (k === b.id ? "" : k)), 1200);
    pushToast(`เพิ่มเซ็ต "${b.name}" ${picks.length} รายการ — ปรับจำนวนหรือลบได้ในรายการที่เลือก` + (missing.length ? ` · ไม่พบ ${missing.join(", ")}` : ""));
  };
  // Save the current cart as a new set (one bundle row via createBundle — never
  // the full-list saveBundles, which diffs-and-deletes).
  const saveSet = async () => {
    if (savingSet || !canSaveSet) return;
    const qtyBySku = new Map();
    cart.forEach(x => {
      if (x.type === "bundle") (x.items || []).forEach(ci => { if (ci.sku) qtyBySku.set(ci.sku, (qtyBySku.get(ci.sku) || 0) + (Number(ci.qty) || 0) * x.qty); });
      else if (x.sku) qtyBySku.set(x.sku, (qtyBySku.get(x.sku) || 0) + x.qty);
    });
    const items = [];
    qtyBySku.forEach((qty, sku) => { if (qty > 0) items.push({ sku, qty }); });
    if (!items.length) return;
    const name = typeof askText === "function"
      ? await askText("บันทึกเป็นเซ็ต", "", { label: "ชื่อเซ็ต", placeholder: "เช่น ชุดเสื้อ + กางเกง ไซส์ M", okLabel: "บันทึกเซ็ต",
          message: `${items.length} รายการ · ${items.reduce((s, it) => s + it.qty, 0)} ชิ้น — ครั้งหน้ากดเซ็ตนี้ สินค้าทั้งหมดจะเข้ารายการในครั้งเดียว แล้วปรับต่อได้` })
      : null;
    const nm = String(name || "").trim();
    if (!nm) return;
    const price = items.reduce((s, it) => { const p = PRODUCTS.find(x => x.sku === it.sku); return s + (p ? (Number(p.price) || 0) * it.qty : 0); }, 0);
    setSavingSet(true);
    let res = null;
    try { res = await createBundle({ name: nm, desc: "บันทึกจากหน้าสั่งแพ็ค", price, items }); }
    catch (e) { res = { ok: false, error: "บันทึกเซ็ตไม่สำเร็จ: " + (e.message || e) }; }
    setSavingSet(false);
    pushToast(res && res.ok ? `บันทึกเซ็ต "${nm}" แล้ว — กดใช้ได้จากแถบเซ็ตด่วน` : ((res && res.error) || "บันทึกเซ็ตไม่สำเร็จ"));
  };
  const setQty = (key, n) => setCart(c => n <= 0 ? c.filter(x => x.key !== key) : c.map(x => x.key === key ? { ...x, qty: n } : x));

  // Stock check per sku (bundles expanded) — never let a send drive stock negative.
  const need = {};
  cart.forEach(x => {
    if (x.type === "bundle") (x.items || []).forEach(ci => { need[ci.sku] = (need[ci.sku] || 0) + (Number(ci.qty) || 0) * x.qty; });
    else need[x.sku] = (need[x.sku] || 0) + x.qty;
  });
  const short = Object.keys(need).filter(sku => need[sku] > avail(sku));

  const parsed = paste.trim() && typeof parseRecipientBlob === "function" ? parseRecipientBlob(paste) : null;
  const shipTo = paste.trim()
    ? (parsed ? { name: parsed.name || "", phone: parsed.phone || "", addr: [parsed.addr1, parsed.addr2].filter(Boolean).join(" ") || paste.trim() }
              : { name: "", phone: "", addr: paste.trim() })
    : null;
  const canSend = cart.length > 0 && !short.length && (addTo ? true : !!(file || shipTo)) && !busy;

  const pick = async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try { setFile(await readOrderFile(f)); } catch (err) { pushToast(err.message || "แนบไฟล์ไม่สำเร็จ"); }
  };

  const sec = { fontSize: 13, fontWeight: 700, margin: "4px 0 8px" };
  const setsRow = (sets.length > 0 || (!lq && canSaveSet)) ? (
    <div className="pn-sets">
      <div className="pn-sets-head">เซ็ตด่วน <span>กดแล้วสินค้าทั้งเซ็ตเข้ารายการ · ปรับต่อได้</span></div>
      {sets.length > 0 ? (
        <div className="pn-sets-row">
          {sets.map(b => {
            const av = typeof bundleAvail === "function" ? bundleAvail(b) : 0;
            return (
              <button key={b.id} type="button" className={"pn-set" + (setFlash === b.id ? " is-flash" : "") + (av <= 0 ? " is-short" : "")} onClick={() => addSet(b)} aria-label={"ใส่เซ็ต " + b.name}>
                <span className="pn-set-name">{b.name}</span>
                <span className="pn-set-sub">{b.items.length} รายการ · {av > 0 ? `พอ ${av} เซ็ต` : "ของบางชิ้นหมด"}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="pn-sets-empty">ยังไม่มีเซ็ต — เลือกสินค้าที่ส่งด้วยกันบ่อยๆ แล้วกด <b>บันทึกเป็นเซ็ต</b> ใต้รายการที่เลือก</div>
      )}
    </div>
  ) : null;
  const saveSetBtn = (canSaveSet && cart.length > 0) ? (
    <button type="button" className="btn btn-sm pn-save-set" onClick={saveSet} disabled={savingSet}>
      <Icons.Plus size={14}/> {savingSet ? "กำลังบันทึก…" : "บันทึกเป็นเซ็ต"}
    </button>
  ) : null;
  const fromSetTag = (x) => x.fromSet ? <span className="pn-from-set">จากเซ็ต {x.fromSet}</span> : null;
  const pickExtras = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    for (const f of files) {
      try { const r = await readOrderFile(f); setExtras(x => [...x, r]); }
      catch (err) { pushToast(`${f.name}: ${err.message || "แนบไฟล์ไม่สำเร็จ"}`); }
    }
  };
  const extrasBlock = (!addTo && (canNote || canExtra)) ? (
    <div className="pn-extras" style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: mobile ? 0 : 6 }}>
      <div className={mobile ? undefined : "pn-label"} style={mobile ? sec : undefined}>{mobile ? "3. " : ""}โน้ตและรูปถึงคนแพ็ค <span style={{ fontWeight: 400, color: "var(--muted)", fontSize: 12 }}>(ไม่บังคับ)</span></div>
      {canNote && (
        <textarea className="input" rows={3} value={note} maxLength={500} onChange={e => setNote(e.target.value)}
          placeholder={"รายละเอียดงานของออร์เดอร์นี้ เช่น ปักชื่อ ATHIP T. / กรุ๊ปเลือด Rh.B\nขึ้นเฉพาะออร์เดอร์นี้ ในหน้าแพ็คและบนใบปะหน้า"}
          style={{ width: "100%", fontSize: 14, resize: "vertical" }}/>
      )}
      {canExtra && (
        <>
          <input ref={extraRef} type="file" accept="image/*,application/pdf" multiple style={{ display: "none" }} onChange={pickExtras}/>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {extras.map((f, i) => (
              <div key={i} style={{ position: "relative", width: 64, height: 64, borderRadius: 10, overflow: "hidden", border: "1px solid var(--border)", background: "var(--surface-2)", display: "grid", placeItems: "center" }}>
                {f.type === "application/pdf"
                  ? <span style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)" }}>PDF</span>
                  : <img src={f.dataUrl} alt={f.name || ""} style={{ width: "100%", height: "100%", objectFit: "cover" }}/>}
                <button type="button" aria-label="เอารูปออก" onClick={() => setExtras(x => x.filter((_, j) => j !== i))}
                  style={{ position: "absolute", top: 2, right: 2, width: 22, height: 22, borderRadius: 999, border: "none", background: "rgba(0,0,0,.6)", color: "#fff", cursor: "pointer", display: "grid", placeItems: "center", padding: 0 }}><Icons.X size={12}/></button>
              </div>
            ))}
            <button type="button" className="btn btn-sm" onClick={() => extraRef.current && extraRef.current.click()} style={{ height: 64, padding: "0 14px" }}>
              <Icons.Plus size={14}/> รูปเพิ่มเติม
            </button>
          </div>
        </>
      )}
    </div>
  ) : null;

  // Leaving by mistake (backdrop click, ✕, ยกเลิก, back) must not silently throw
  // away the cart, label, address, note and photos. Blocked while sending.
  const requestClose = () => {
    if (busy || sendingRef.current) return;
    const dirty = cart.length || file || paste.trim() || note.trim() || extras.length;
    if (dirty && !confirm("ปิดหน้านี้? ข้อมูลที่เลือก/พิมพ์ไว้ (สินค้า ใบปะหน้า ที่อยู่ โน้ต รูป) จะหายทั้งหมด")) return;
    onClose();
  };

  const sendAdd = async () => {
    if (!canSend || typeof addItemsToPackOrder !== "function" || sendingRef.current) return;
    sendingRef.current = true;
    setBusy(true);
    const lines = cart.map(x => x.type === "bundle"
      ? { type: "bundle", id: x.id, name: x.name, items: x.items, qty: x.qty }
      : { type: "sku", sku: x.sku, name: x.name, qty: x.qty, loc: (typeof defaultPickLoc === "function") ? defaultPickLoc(PRODUCTS.find(p => p.sku === x.sku)) : "" });
    let res = null;
    try { res = await addItemsToPackOrder(addTo, lines, (user && user.name) || ""); }
    catch (e) { res = { ok: false, error: "เพิ่มรายการไม่สำเร็จ: " + (e.message || e) }; }
    sendingRef.current = false;
    setBusy(false);
    if (!res || !res.ok) { if (res && res.error) pushToast(res.error); return; }
    if (res.locError) pushToast("ตัดสต็อกแล้ว แต่ปรับตำแหน่งไม่สำเร็จ: " + res.locError);
    pushToast(`เพิ่ม ${res.lineCount} รายการ (${res.pieces} ชิ้น) เข้า ${addTo.id} แล้ว`);
    onClose();
  };

  const send = async () => {
    if (addTo) return sendAdd();
    if (!canSend || typeof commitIssueOrder !== "function" || sendingRef.current) return;
    sendingRef.current = true;
    setBusy(true);
    window.__packPromptSkip = true;                      // this page already covers the popup
    const lines = cart.map(x => x.type === "bundle"
      ? { type: "bundle", id: x.id, name: x.name, items: x.items, qty: x.qty, ch }
      : { type: "sku", sku: x.sku, name: x.name, qty: x.qty, ch, loc: (typeof defaultPickLoc === "function") ? defaultPickLoc(PRODUCTS.find(p => p.sku === x.sku)) : "" });
    let id = null;
    try {
      // Only the warnings get through (shelf update failed / order waiting to sync);
      // the routine "ตัดสต็อก …" success line is replaced by our own toast below.
      const warn = (m) => { if (/ไม่สำเร็จ|ออนไลน์|ยังไม่ได้/.test(String(m))) pushToast(m); };
      id = await commitIssueOrder({ lines, customer: (shipTo && shipTo.name) || (file ? "ดูใบปะหน้า" : "ลูกค้า"), ship: { phone: shipTo ? shipTo.phone : "" } }, warn);
    } catch (e) { pushToast("สร้างออร์เดอร์ไม่สำเร็จ: " + (e.message || e)); }
    setTimeout(() => { window.__packPromptSkip = false; }, 1500);
    if (!id) { sendingRef.current = false; setBusy(false); return; }
    try { if (typeof rememberIssueChannel === "function") rememberIssueChannel(ch); } catch (e) {}
    if (shipTo && typeof setOrderField === "function") setOrderField(id, { shipTo });
    if (file) {
      const res = await saveOrderFile(id, file);
      if (res.error) pushToast("สร้างออร์เดอร์แล้ว แต่แนบไฟล์ไม่สำเร็จ: " + res.error + " — แนบใหม่ได้ที่หน้าแพ็คสินค้า");
      refreshOrderFileIds().catch(() => {});
    }
    if (note.trim() && canNote && typeof setPackOrderNote === "function") {
      const r = await setPackOrderNote(id, note, (user && user.name) || (window.__currentUser && window.__currentUser.name) || "");
      if (!r || !r.ok) pushToast("สร้างออร์เดอร์แล้ว แต่บันทึกโน้ตไม่สำเร็จ — เพิ่มใหม่ได้ที่หน้าแพ็คสินค้า");
    }
    let extraFail = 0;
    for (const f of extras) {
      const r = await addOrderAttachment(id, f);
      if (r.error) extraFail++;
    }
    if (extraFail) pushToast(`สร้างออร์เดอร์แล้ว แต่แนบรูปไม่สำเร็จ ${extraFail} ไฟล์ — แนบใหม่ได้ที่หน้าแพ็คสินค้า`);
    setBusy(false);
    pushToast(`ส่งให้คนแพ็คแล้ว — ${id}`);
    onClose();
  };

  const body = (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div>
        {addTo && (
          <div style={{ padding: "10px 12px", borderRadius: 10, background: "var(--info-soft)", color: "var(--info)", fontSize: 12.5, lineHeight: 1.6, marginBottom: 10 }}>
            เพิ่มสินค้าเข้าออร์เดอร์ <b className="mono">{addTo.id}</b>{addTo.customer ? " · " + addTo.customer : ""}<br/>
            ระบบจะตัดสต็อกเฉพาะรายการที่เพิ่ม และขึ้นป้าย <b>เพิ่มใหม่</b> ให้คนแพ็คเห็น
          </div>
        )}
        <div style={sec}>{addTo ? "สินค้าที่จะเพิ่ม" : "1. สินค้าที่ต้องแพ็ค"}</div>
        <input className="input" value={q} onChange={e => setQ(e.target.value)} placeholder="🔍 พิมพ์ชื่อสินค้า หรือ SKU" style={{ width: "100%", fontSize: 15, padding: "12px 14px" }}/>
        {setsRow}
        <div style={{ fontSize: 11, color: "var(--muted)", margin: "6px 2px 4px" }}>
          {lq ? `พบ ${allHits.length} รายการ` : `สินค้าทั้งหมด ${allHits.length} รายการ — เลื่อนเลือก หรือพิมพ์ค้นหา`}{allHits.length > hits.length ? ` (แสดง ${hits.length} — พิมพ์เพิ่มเพื่อกรอง)` : ""}
        </div>
        {hits.length > 0 && (
          <div style={{ border: "1px solid var(--border)", borderRadius: 12, overflowY: "auto", maxHeight: mobile ? 300 : 260, overscrollBehavior: "contain" }}>
            {hits.map(h => (
              <button key={h.key} onClick={() => add(h)} disabled={h.stock <= 0}
                style={{ display: "flex", width: "100%", gap: 10, alignItems: "center", padding: "10px 12px", border: "none", borderBottom: "1px solid var(--border)", background: "var(--surface)", color: "var(--fg)", textAlign: "left", fontFamily: "inherit", cursor: h.stock > 0 ? "pointer" : "not-allowed", opacity: h.stock > 0 ? 1 : 0.5 }}>
                {h.type === "sku" && typeof ProductImageThumb === "function" ? <ProductImageThumb sku={h.sku} size={48}/> : <span style={{ width: 48, textAlign: "center", fontSize: 22 }}>📦</span>}
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: 13.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.type === "bundle" ? "ชุด: " : ""}{h.name}</span>
                  {/* The SKU is how lookalikes (…-RH vs …-LH) are told apart — never cut it off. */}
                  {h.sku && <span className="mono" style={{ display: "block", fontSize: 13, fontWeight: 700, color: "var(--fg-2)", overflowWrap: "anywhere", lineHeight: 1.3 }}>{h.sku}</span>}
                  <span style={{ fontSize: 12, color: "var(--muted)" }}>{h.sku ? "" : "ชุดสินค้า · "}เหลือ {h.stock}</span>
                </span>
                {(() => { const inCart = cart.find(c => c.key === h.key); return inCart
                  ? <span style={{ fontSize: 12, color: "var(--success)", background: "var(--success-soft)", borderRadius: 999, padding: "2px 9px", fontWeight: 700, whiteSpace: "nowrap" }}>✓ เลือกแล้ว ×{inCart.qty}</span>
                  : <span style={{ fontSize: 20, color: "var(--accent)", fontWeight: 700 }}>＋</span>; })()}
              </button>
            ))}
          </div>
        )}
        {cart.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
            {cart.map(x => (
              <div key={x.key} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 12, background: flashKey === x.key ? "var(--warning-soft)" : "var(--surface-2)", outline: flashKey === x.key ? "2px solid var(--warning)" : "none", transition: "background .2s" }}>
                {x.type === "sku" && typeof ProductImageThumb === "function" ? <ProductImageThumb sku={x.sku} size={44} radius={8} zoom caption={x.sku + (x.name ? " · " + x.name : "")}/> : <span style={{ width: 44, textAlign: "center", fontSize: 22 }}>📦</span>}
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: 13.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.type === "bundle" ? "ชุด: " : ""}{x.name}</span>
                  {x.type === "sku" && <span className="mono" style={{ display: "block", fontSize: 13, fontWeight: 700, color: "var(--fg-2)", overflowWrap: "anywhere", lineHeight: 1.3 }}>{x.sku}</span>}
                  {fromSetTag(x)}
                  {flashKey === x.key && <span style={{ display: "block", fontSize: 11.5, color: "var(--warning)", fontWeight: 700 }}>อยู่ในรายการแล้ว — ใช้ − / ＋ เพื่อเปลี่ยนจำนวน</span>}
                </span>
                <button className="btn btn-sm" style={{ width: 34, height: 34, justifyContent: "center", fontSize: 18 }} onClick={() => setQty(x.key, x.qty - 1)}>−</button>
                <span className="tnum" style={{ width: 26, textAlign: "center", fontSize: 17, fontWeight: 700 }}>{x.qty}</span>
                <button className="btn btn-sm" style={{ width: 34, height: 34, justifyContent: "center", fontSize: 18 }} onClick={() => setQty(x.key, x.qty + 1)}>＋</button>
              </div>
            ))}
            {short.length > 0 && <div style={{ fontSize: 12, color: "var(--danger)" }}>สต็อกไม่พอ: {short.join(", ")}</div>}
            {saveSetBtn && <div style={{ display: "flex", justifyContent: "flex-end" }}>{saveSetBtn}</div>}
          </div>
        )}
      </div>

      {!addTo && <div>
        <div style={sec}>2. ใบปะหน้า หรือ ที่อยู่ <span style={{ fontWeight: 400, color: "var(--muted)" }}>(อย่างใดอย่างหนึ่ง)</span></div>
        <input ref={inputRef} type="file" accept="image/*,application/pdf" style={{ display: "none" }} onChange={pick}/>
        {file ? (
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", borderRadius: 12, background: "var(--success-soft)", color: "var(--success)", fontWeight: 600, fontSize: 14 }}>
            ✓ {file.name}
            <button className="btn btn-sm btn-ghost" style={{ marginLeft: "auto" }} onClick={() => setFile(null)}>เปลี่ยน</button>
          </div>
        ) : (
          <button onClick={() => inputRef.current && inputRef.current.click()}
            style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: 14, borderRadius: 12, border: "2px dashed var(--accent)", background: "var(--accent-soft)", color: "var(--accent)", fontSize: 15, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
            📎 แนบใบปะหน้า <span style={{ fontWeight: 400, fontSize: 12 }}>(ถ่ายรูป / รูป / PDF)</span>
          </button>
        )}
        <textarea className="input" rows={3} value={paste} onChange={e => setPaste(e.target.value)}
          placeholder="📋 หรือวางที่อยู่ทั้งก้อนตรงนี้ (ชื่อ เบอร์ ที่อยู่) — ระบบแยกให้เอง"
          style={{ width: "100%", marginTop: 8, fontSize: 14, resize: "vertical" }}/>
        {shipTo && (shipTo.name || shipTo.phone) && (
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>✓ ผู้รับ: <b style={{ color: "var(--fg)" }}>{shipTo.name || "—"}</b> {shipTo.phone}</div>
        )}
      </div>}

      {extrasBlock}

      {!addTo && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <span style={{ fontSize: 12, color: "var(--muted)" }}>ช่องทาง:</span>
        {(typeof CHANNEL_LIST !== "undefined" ? CHANNEL_LIST : []).map(c => (
          <button key={c.id} onClick={() => setCh(c.id)}
            style={{ padding: "4px 10px", borderRadius: 999, fontSize: 12, cursor: "pointer", fontFamily: "inherit", border: "1px solid " + (ch === c.id ? "var(--fg)" : "var(--border)"), background: ch === c.id ? "var(--fg)" : "transparent", color: ch === c.id ? "var(--surface)" : "var(--fg-2)" }}>{c.name}</button>
        ))}
      </div>}
    </div>
  );
  const sendBtn = (
    <button onClick={send} disabled={!canSend}
      style={{ width: "100%", padding: 16, borderRadius: 14, border: "none", background: canSend ? "var(--accent)" : "var(--surface-2)", color: canSend ? "#fff" : "var(--muted)", fontSize: 17, fontWeight: 800, cursor: canSend ? "pointer" : "not-allowed", fontFamily: "inherit" }}>
      {busy ? "กำลังส่ง…" : cart.length === 0 ? "เลือกสินค้าก่อน"
        : addTo ? (short.length ? "สต็อกไม่พอ" : `เพิ่มเข้าออร์เดอร์ (${cart.reduce((s, x) => s + x.qty, 0)}) ✓`)
        : !(file || shipTo) ? "แนบใบปะหน้าหรือวางที่อยู่" : "ส่งให้คนแพ็ค ✓"}
    </button>
  );

  if (mobile) {
    return (
      <>
        <div className="m-topbar">
          <button className="m-back" onClick={requestClose}><Icons.Chev size={16} style={{ transform: "rotate(180deg)" }}/></button>
          <div className="m-title-sub">{addTo ? "เพิ่มรายการ " + addTo.id : "สั่งแพ็คใหม่"}</div>
          <span style={{ width: 30 }}/>
        </div>
        <div className="m-content" style={{ paddingTop: 10 }}>
          {body}
          <div style={{ marginTop: 18 }}>{sendBtn}</div>
        </div>
      </>
    );
  }
  // Desktop: two columns (① products · ② shipping), status + actions in the footer.
  const pieces = cart.reduce((s, x) => s + x.qty, 0);
  const status = busy ? { tone: "info", title: "กำลังส่ง…", sub: "กำลังตัดสต็อกและสร้างออร์เดอร์" }
    : cart.length === 0 ? { tone: "muted", title: "ยังไม่ได้เลือกสินค้า", sub: addTo ? "เลือกสินค้าที่จะเพิ่มเข้าออร์เดอร์" : "เลือกสินค้าและเพิ่มข้อมูลจัดส่งเพื่อดำเนินการ" }
    : short.length ? { tone: "danger", title: "สต็อกไม่พอ", sub: short.join(", ") }
    : (!addTo && !(file || shipTo)) ? { tone: "warn", title: `เลือกแล้ว ${cart.length} รายการ · ${pieces} ชิ้น`, sub: "แนบใบปะหน้า หรือวางที่อยู่ผู้รับก่อนส่ง" }
    : { tone: "ok", title: `พร้อมส่ง ${cart.length} รายการ · ${pieces} ชิ้น`, sub: addTo ? "ระบบจะตัดสต็อกเฉพาะรายการที่เพิ่ม" : "กดสร้างรายการแพ็คเพื่อส่งให้คนแพ็ค" };
  const [over, setOver] = [pnOver, setPnOver];
  const onDrop = (e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) pick({ target: { files: [f], value: "" } }); };
  return (
    <>
      <div className="drawer-backdrop" onClick={requestClose} style={{ zIndex: 90 }}/>
      <div className="modal pn-modal" role="dialog" aria-modal="true" aria-label={addTo ? "เพิ่มรายการ" : "สั่งแพ็คใหม่"} style={{ zIndex: 91 }}>
        <div className="pn-head">
          <span className="pn-head-icon"><Icons.Box size={24}/></span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="pn-title">{addTo ? <>เพิ่มรายการ <span className="mono">{addTo.id}</span></> : "สั่งแพ็คใหม่"}</div>
            <div className="pn-sub">{addTo ? ((addTo.customer ? addTo.customer + " · " : "") + "ระบบจะตัดสต็อกเฉพาะรายการที่เพิ่ม") : "เลือกสินค้าและเพิ่มข้อมูลจัดส่ง"}</div>
          </div>
          <button type="button" className="pn-close" onClick={requestClose} aria-label="ปิด"><Icons.X size={20}/></button>
        </div>

        <div className={"pn-body" + (addTo ? " is-single" : "")}>
          {/* ① products */}
          <section className="pn-col">
            <div className="pn-step"><span className="pn-step-n">1</span>{addTo ? "เลือกสินค้าที่จะเพิ่ม" : "เลือกสินค้าที่ต้องแพ็ค"}</div>
            <div className="search pn-search">
              <Icons.Search size={16}/>
              <input value={q} onChange={e => setQ(e.target.value)} placeholder="ค้นหาชื่อสินค้า หรือ SKU" aria-label="ค้นหาสินค้า" autoFocus/>
              {q && <Icons.X size={14} style={{ cursor: "pointer", color: "var(--muted)" }} onClick={() => setQ("")}/>}
            </div>
            {setsRow}
            <div className="pn-count">
              {lq ? `พบ ${allHits.length} รายการ` : `สินค้าทั้งหมด ${allHits.length} รายการ`}{allHits.length > hits.length ? ` (แสดง ${hits.length} — พิมพ์เพิ่มเพื่อกรอง)` : ""}
            </div>
            <div className="pn-list">
              {hits.map(h => {
                const inCart = cart.find(c => c.key === h.key);
                return (
                  <div key={h.key} className={"pn-item" + (h.stock <= 0 ? " is-out" : "")}>
                    {h.type === "sku" && typeof ProductImageThumb === "function" ? <ProductImageThumb sku={h.sku} size={44}/> : <span className="pn-thumb">📦</span>}
                    <span className="pn-item-main">
                      <span className="pn-item-name">{h.type === "bundle" ? "ชุด: " : ""}{h.name}</span>
                      {h.sku && <span className="pn-item-sku mono">{h.sku}</span>}
                      <span className="pn-item-sub">{h.sku ? "" : "ชุดสินค้า · "}คงเหลือ {h.stock}</span>
                    </span>
                    {inCart && <span className="pn-incart tnum">{inCart.qty}</span>}
                    <button type="button" className="pn-add" disabled={h.stock <= 0} onClick={() => add(h)} aria-label={"เพิ่ม " + h.name}><Icons.Plus size={18}/></button>
                  </div>
                );
              })}
              {hits.length === 0 && <div className="pn-empty-list">ไม่พบสินค้า</div>}
            </div>
            <div className="pn-cart">
              <div className="pn-cart-head">สินค้าที่เลือก <span className="pn-badge tnum">{cart.length}</span>{saveSetBtn && <span style={{ marginLeft: "auto" }}>{saveSetBtn}</span>}</div>
              {cart.length === 0 ? (
                <div className="pn-cart-empty">
                  {typeof IllusEmpty === "function" ? <img className="illus-empty-img" src={illusSrc("packing")} alt="" width="80" height="80" style={{ width: 80, height: 80 }}/> : <Icons.Cart size={30}/>}
                  <b>ยังไม่ได้เลือกสินค้า</b>
                  <span>กด + เพื่อเพิ่มสินค้าในรายการ</span>
                </div>
              ) : (
                <div className="pn-cart-list">
                  {cart.map(x => (
                    <div key={x.key} className="pn-cart-row">
                      {x.type === "sku" && typeof ProductImageThumb === "function" ? <ProductImageThumb sku={x.sku} size={40} radius={8} zoom caption={x.sku + (x.name ? " · " + x.name : "")}/> : <span className="pn-thumb">📦</span>}
                      <span className="pn-cart-name">
                        {x.type === "bundle" ? "ชุด: " : ""}{x.name}
                        {x.type === "sku" && <span className="pn-item-sku mono">{x.sku}</span>}
                        {fromSetTag(x)}
                      </span>
                      <button type="button" className="pn-qty" onClick={() => setQty(x.key, x.qty - 1)} aria-label="ลดจำนวน">−</button>
                      <span className="tnum pn-qty-n">{x.qty}</span>
                      <button type="button" className="pn-qty" onClick={() => setQty(x.key, x.qty + 1)} aria-label="เพิ่มจำนวน">＋</button>
                    </div>
                  ))}
                  {short.length > 0 && <div style={{ fontSize: 12.5, color: "var(--danger)" }}>สต็อกไม่พอ: {short.join(", ")}</div>}
                </div>
              )}
            </div>
          </section>

          {/* ② shipping */}
          {!addTo && (
            <section className="pn-col">
              <div className="pn-step"><span className="pn-step-n">2</span>ข้อมูลจัดส่ง</div>
              <div className="pn-hint">แนบใบปะหน้า หรือกรอกที่อยู่ อย่างใดอย่างหนึ่ง</div>
              <input ref={inputRef} type="file" accept="image/*,application/pdf" style={{ display: "none" }} onChange={pick}/>
              {file ? (
                <div className="pn-file">
                  <span className="sd-file-badge" style={file.type === "application/pdf" ? undefined : { background: "var(--info)" }}>{file.type === "application/pdf" ? "PDF" : "IMG"}</span>
                  <span className="pn-file-name">{file.name}</span>
                  <button type="button" className="btn btn-sm" onClick={() => inputRef.current && inputRef.current.click()}>เปลี่ยน</button>
                  <button type="button" className="btn btn-sm btn-ghost" style={{ color: "var(--danger)" }} onClick={() => setFile(null)} aria-label="เอาไฟล์ออก"><Icons.Trash size={14}/></button>
                </div>
              ) : (
                <button type="button" className={"pn-drop" + (over ? " is-over" : "")} onClick={() => inputRef.current && inputRef.current.click()}
                  onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
                  <Icons.Up size={30}/>
                  <span className="pn-drop-title">แนบใบปะหน้า</span>
                  <span className="pn-drop-sub">ถ่ายรูป / รูปภาพ / PDF — ลากมาวางได้</span>
                  <span className="pn-drop-btn">เลือกไฟล์</span>
                </button>
              )}
              <div className="pn-or"><span>หรือ</span></div>
              <label className="pn-label" htmlFor="pn-paste">ที่อยู่ผู้รับ</label>
              <textarea id="pn-paste" className="input pn-textarea" rows={4} value={paste} onChange={e => setPaste(e.target.value)} placeholder="วางชื่อ เบอร์โทร และที่อยู่ผู้รับที่นี่"/>
              <div className="pn-hint">ระบบจะแยกข้อมูลให้อัตโนมัติ</div>
              {shipTo && (shipTo.name || shipTo.phone) && (
                <div className="pn-parsed"><Icons.Check size={14}/> ผู้รับ: <b>{shipTo.name || "—"}</b> {shipTo.phone}</div>
              )}
              <div className="pn-label" style={{ marginTop: 6 }}>ช่องทางขาย</div>
              <div className="pn-chips" role="radiogroup" aria-label="ช่องทางขาย">
                {(typeof CHANNEL_LIST !== "undefined" ? CHANNEL_LIST : []).map(c => (
                  <button key={c.id} type="button" role="radio" aria-checked={ch === c.id} className={"pn-chip" + (ch === c.id ? " is-on" : "")} onClick={() => setCh(c.id)}>
                    {typeof ChannelMark === "function" && <ChannelMark channel={c.id} size={20}/>}
                    <span>{c.name}</span>
                    {ch === c.id && <span className="pn-chip-check"><Icons.Check size={11}/></span>}
                  </button>
                ))}
              </div>
              {extrasBlock}
            </section>
          )}
        </div>

        <div className="pn-foot">
          <div className={"pn-status is-" + status.tone}>
            <span className="pn-status-icon">{status.tone === "ok" ? <Icons.Check size={16}/> : status.tone === "danger" || status.tone === "warn" ? <Icons.Warn size={16}/> : "i"}</span>
            <span><b>{status.title}</b><span>{status.sub}</span></span>
          </div>
          <button type="button" className="btn pn-btn" onClick={requestClose} disabled={busy}>ยกเลิก</button>
          <button type="button" className="btn btn-accent pn-btn" disabled={!canSend} onClick={send}>
            {busy ? "กำลังส่ง…" : addTo ? "เพิ่มเข้าออร์เดอร์" : "สร้างรายการแพ็ค"}
          </button>
        </div>
      </div>
    </>
  );
}
function MPackNew({ ctx }) { return <PackNewOrder mobile pushToast={ctx.pushToast} onClose={ctx.back}/>; }
/* Mobile เพิ่มรายการ (view "pack-add", params.id) — the order is re-read live so a
   stale route can't add to an order another device already packed. */
function MPackAdd({ ctx }) {
  const id = (ctx.route.params && ctx.route.params.id) || "";
  const all = (typeof buildOrders === "function") ? buildOrders() : loadOrders();
  const order = (all || []).find(o => o.id === id && o.status === "picking") || null;
  if (!order) {
    return (
      <>
        <div className="m-topbar">
          <button className="m-back" onClick={ctx.back}><Icons.Chev size={16} style={{ transform: "rotate(180deg)" }}/></button>
          <div className="m-title-sub">เพิ่มรายการ</div>
        </div>
        <div className="m-content" style={{ padding: 28, textAlign: "center", color: "var(--muted)", fontSize: 13 }}>ออร์เดอร์นี้ไม่ได้อยู่ในคิวแพ็คแล้ว</div>
      </>
    );
  }
  return <PackNewOrder mobile addTo={order} user={ctx.user} pushToast={ctx.pushToast} onClose={ctx.back}/>;
}

/* "มีการเพิ่มรายการ" banner — shown on the pick list (phone + desktop) and the
   queue rows, so a packer who already started never misses the extra lines. */
function PackAddedBanner({ order, compact }) {
  const a = (typeof packOrderAdds === "function") ? packOrderAdds(order) : null;
  if (!a) return null;
  if (compact) {
    return <div style={{ display: "inline-block", marginTop: 4, fontSize: 10.5, fontWeight: 700, color: "#fff", background: "var(--info)", borderRadius: 999, padding: "1px 8px" }}>＋ มีการเพิ่มรายการ +{a.pieces} ชิ้น</div>;
  }
  return (
    <div style={{ marginTop: 10, padding: "8px 10px", background: "var(--info-soft)", borderLeft: "4px solid var(--info)", borderRadius: 8, fontSize: 12, lineHeight: 1.55 }}>
      <div style={{ fontWeight: 700, color: "var(--info)" }}>＋ มีการเพิ่มรายการ +{a.pieces} ชิ้น{a.times > 1 ? ` (${a.times} ครั้ง)` : ""}</div>
      <div style={{ color: "var(--fg)" }}>{a.names.join(", ")}</div>
      <div style={{ color: "var(--muted)", fontSize: 11 }}>ล่าสุด {a.when}{a.by ? " · โดย " + a.by : ""}</div>
    </div>
  );
}

/* ── "ส่งให้คนแพ็ค" — shown right after a sale creates an order ──
   The owner asked for the simplest possible path: no hunting for a button on
   another page. The moment a sale is confirmed (any fork, any sell screen —
   they all go through appendOrder), this asks once: attach the label or paste
   the address for the packer, or skip. Mounted in both shells (app.jsx /
   MobileApp). Never shown to a role that can't sell (the packer). */
function PackSendPrompt({ pushToast, mobile }) {
  const [order, setOrder] = useStatePD(null);        // { id }
  const [file, setFile] = useStatePD(null);          // saved file meta { name, type, dataUrl }
  const [addrMode, setAddrMode] = useStatePD(false);
  const [paste, setPaste] = useStatePD("");
  const [savedAddr, setSavedAddr] = useStatePD(null);
  const [busy, setBusy] = useStatePD(false);
  const inputRef = useRefPD(null);

  useEffectPD(() => {
    const h = (e) => {
      const d = (e && e.detail) || {};
      if (!d.id || (d.status && d.status !== "picking")) return;     // already shipped → not for the packer
      if (window.__packPromptSkip) return;                             // sent from สั่งแพ็คใหม่ — already attached
      if (typeof canDo === "function" && !canDo("sell")) return;
      setTimeout(() => {                                               // let the sale screen close first
        // ขาย + จัดส่ง already typed the full address (its label exists by now) —
        // asking for it again is noise.
        const known = packRecipientFor({ id: d.id }) || {};
        if (known.addr) return;
        setOrder({ id: d.id }); setFile(null); setAddrMode(false); setPaste(""); setSavedAddr(null);
      }, 400);
    };
    window.addEventListener("ims-order-created", h);
    return () => window.removeEventListener("ims-order-created", h);
  }, []);
  if (!order) return null;

  const pick = async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    setBusy(true);
    try {
      const data = await readOrderFile(f);
      const res = await saveOrderFile(order.id, data);
      if (res.error) pushToast("แนบไฟล์ไม่สำเร็จ: " + res.error);
      else { setFile(data); refreshOrderFileIds().catch(() => {}); }
    } catch (err) { pushToast(err.message || "แนบไฟล์ไม่สำเร็จ"); }
    setBusy(false);
  };
  const saveAddress = () => {
    const text = paste.trim();
    if (!text) return;
    const p = (typeof parseRecipientBlob === "function") ? parseRecipientBlob(text) : null;
    const shipTo = p
      ? { name: p.name || "", phone: p.phone || "", addr: [p.addr1, p.addr2].filter(Boolean).join(" ") || text }
      : { name: "", phone: "", addr: text };
    if (typeof setOrderField === "function") setOrderField(order.id, { shipTo });
    setSavedAddr(shipTo); setAddrMode(false); setPaste("");
  };
  const close = () => {
    if (file || savedAddr) pushToast("ส่งให้คนแพ็คแล้ว — ดูได้ที่หน้าแพ็คสินค้า");
    setOrder(null);
  };

  const big = (bg, fg) => ({ width: "100%", display: "flex", alignItems: "center", gap: 12, padding: "16px 16px", borderRadius: 14, border: "none", background: bg, color: fg, fontSize: 16, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", textAlign: "left" });
  const done = { display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", borderRadius: 12, background: "var(--success-soft)", color: "var(--success)", fontSize: 14, fontWeight: 600 };

  return (
    <>
      <div onClick={close} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 300 }}/>
      <div style={{
        position: "fixed", zIndex: 301, background: "var(--surface)", boxShadow: "var(--shadow-lg)",
        ...(mobile
          ? { left: 0, right: 0, bottom: 0, borderRadius: "20px 20px 0 0", padding: "18px 16px calc(18px + env(safe-area-inset-bottom))", maxHeight: "88vh", overflowY: "auto" }
          : { left: "50%", top: "50%", transform: "translate(-50%,-50%)", width: 440, maxWidth: "calc(100vw - 32px)", borderRadius: 18, padding: 22, maxHeight: "90vh", overflowY: "auto" })
      }}>
        <div style={{ fontSize: 19, fontWeight: 800 }}>ส่งให้คนแพ็ค</div>
        <div style={{ fontSize: 13, color: "var(--muted)", margin: "2px 0 16px" }}>ออร์เดอร์ <span className="mono">{order.id}</span> — แนบใบปะหน้าหรือที่อยู่ให้คนแพ็คพิมพ์</div>
        <input ref={inputRef} type="file" accept="image/*,application/pdf" style={{ display: "none" }} onChange={pick}/>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {file ? (
            <div style={done}>✓ แนบใบปะหน้าแล้ว <span style={{ fontWeight: 400, fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file.name}</span></div>
          ) : (
            <button style={big("var(--accent)", "#fff")} disabled={busy} onClick={() => inputRef.current && inputRef.current.click()}>
              <span style={{ fontSize: 24 }}>📎</span>
              <span>{busy ? "กำลังอัปโหลด…" : "แนบใบปะหน้า"}<div style={{ fontSize: 12, fontWeight: 400, opacity: 0.9 }}>ถ่ายรูป / เลือกรูป / ไฟล์ PDF</div></span>
            </button>
          )}

          {savedAddr ? (
            <div style={done}>✓ บันทึกที่อยู่แล้ว <span style={{ fontWeight: 400, fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{savedAddr.name || savedAddr.addr}</span></div>
          ) : addrMode ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <textarea className="input" autoFocus rows={4} value={paste} onChange={e => setPaste(e.target.value)} placeholder="วางที่อยู่ทั้งก้อน (ชื่อ เบอร์ ที่อยู่) จากแชท/Shopee" style={{ fontSize: 15 }}/>
              <button style={{ ...big("var(--fg)", "var(--surface)"), justifyContent: "center", padding: 14 }} disabled={!paste.trim()} onClick={saveAddress}>บันทึกที่อยู่</button>
            </div>
          ) : (
            <button style={big("var(--surface-2)", "var(--fg)")} onClick={() => setAddrMode(true)}>
              <span style={{ fontSize: 24 }}>📍</span>
              <span>วางที่อยู่ผู้รับ<div style={{ fontSize: 12, fontWeight: 400, color: "var(--muted)" }}>คัดลอกจากแชทแล้ววาง ระบบแยกชื่อ/เบอร์ให้</div></span>
            </button>
          )}
        </div>

        <button onClick={close} style={{ marginTop: 16, width: "100%", padding: 14, borderRadius: 12, border: "1px solid var(--border)", background: "transparent", color: (file || savedAddr) ? "var(--fg)" : "var(--muted)", fontSize: 15, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>
          {(file || savedAddr) ? "เสร็จ" : "ข้าม (แนบทีหลังได้ที่หน้าแพ็คสินค้า)"}
        </button>
      </div>
    </>
  );
}

Object.assign(window, {
  loadOrderFile, saveOrderFile, readOrderFile, safeOrderFile, openOrderFile, openFileViewer, nameOrderFileByOrderNo, openPackLabelBatch, markLabelsPrinted,
  packRecipientFor, printOrderAddress, printPackChecklist, openPackChecklist, buildPackChecklistHtml, packLabelConfig, savePackLabelConfig, PackLabelSettings, canEditPackLabel, printOrderFile, PackShipDocs, extractLabelCodes, parseLabelCodes, backfillLabelCodes, isLabelPlaceholderName, packCustomerName, PackOrderWho, fixThaiPua, PackPlatformBar, packPlatformOf, PackPlatformEdit, packLateDays, PackLateBadge, PackDocChip, refreshOrderFileIds, canUploadOrderFile, PackSendPrompt, PackNewOrder, markOrderDocs, PackEditFlag, PackEditSeen, ackPackEdit, packEditInfo, useOrderDocsMark, MPackNew, MPackAdd, PackAddedBanner,
  loadOrderAttachments, addOrderAttachment, deleteOrderAttachment, PackAttachments, PackNotePhotos,
  deleteOrderDocs, PackLabelButton, downloadOrderFile
});
