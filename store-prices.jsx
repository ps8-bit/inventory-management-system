/* ═══════════════════════════════════════════════════════════════════
   ราคาหน้าร้าน — storefront price list (2026-12-17)
   Staff check the walk-in shop price by name / SKU / barcode scan, and print
   small price tags (name + price + Code 128 barcode of the SKU) to stick on
   the product. Only the owner (admin) can set prices — data + rules live in
   data.jsx (loadStorePrices / setStorePrices / printPriceTags) and the DB gate
   in supabase/store-prices-owner-only.sql.
   Desktop: StorePricePage (nav id "storeprice"). Mobile: MStorePrice (view
   "storeprice", reached from เพิ่มเติม and the home search row).
   ═══════════════════════════════════════════════════════════════════ */

const { useState: useStateSP, useEffect: useEffectSP, useRef: useRefSP, useMemo: useMemoSP } = React;

/* Re-render on any shop-price change (own save, another device, reload). */
function useStorePricesSP() {
  const [map, setMap] = useStateSP(() => loadStorePrices());
  useEffectSP(() => {
    const on = () => setMap(loadStorePrices());
    window.addEventListener("ims-store-prices-change", on);
    return () => window.removeEventListener("ims-store-prices-change", on);
  }, []);
  return map;
}
/* Re-render when the catalog changes (new SKU, rename, photo). */
function useProductsTickSP() {
  const [, setT] = useStateSP(0);
  useEffectSP(() => {
    const on = () => setT(t => t + 1);
    const evs = ["ims-products-change", "ims-stock-adj-change"];
    evs.forEach(e => window.addEventListener(e, on));
    return () => evs.forEach(e => window.removeEventListener(e, on));
  }, []);
}

/* Search + filter. An empty query lists the whole catalog by name. */
function storePriceRows(q, filter, map) {
  const lq = String(q || "").trim();
  let list = lq
    ? (typeof searchProductsForLocation === "function" ? searchProductsForLocation(lq, 100000).hits : [])
    : PRODUCTS.slice().sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "th"));
  if (filter === "priced") list = list.filter(p => storePriceOf(p.sku, map) !== null);
  if (filter === "unpriced") list = list.filter(p => storePriceOf(p.sku, map) === null);
  return list;
}
function storePriceCounts(map) {
  let priced = 0;
  PRODUCTS.forEach(p => { if (storePriceOf(p.sku, map) !== null) priced++; });
  return { all: PRODUCTS.length, priced, unpriced: PRODUCTS.length - priced };
}
/* Exact SKU (= barcode) match for a scan or Enter. */
function storePriceExact(code) {
  const s = scanToSku(code).toLowerCase();
  return s ? PRODUCTS.find(p => String(p.sku || "").toLowerCase() === s) || null : null;
}
/* Staff only ever see products the owner has priced — an unpriced SKU is not
   something they can quote. The owner sees everything, to fill the gaps. */
const SP_NO_PRICE_MSG = "สินค้านี้ยังไม่มีราคาหน้าร้าน — สอบถามเจ้าของร้าน";
function spUserName() {
  const u = window.__currentUser;
  return (u && (u.name || u.email)) || "";
}
function spAgo(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  return d.toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit" });
}

/* Tag mode, remembered per device: ป้ายราคา (with the shop price) or ป้ายสินค้า
   (no price — name + barcode + SKU, stuck on stock so a picker can check the
   piece; owner request 2026-12-21). A stock tag needs no shop price, so in that
   mode staff see and print the WHOLE catalog, not only priced SKUs. */
const SP_TAG_MODE_LS = "ims_tag_no_price";
function spLoadNoPrice() { try { return localStorage.getItem(SP_TAG_MODE_LS) === "1"; } catch (e) { return false; } }
function useTagModeSP() {
  const [noPrice, setNP] = useStateSP(spLoadNoPrice);
  const set = (v) => { try { localStorage.setItem(SP_TAG_MODE_LS, v ? "1" : "0"); } catch (e) {} setNP(!!v); };
  return [noPrice, set];
}
const spTagWord = (noPrice) => noPrice ? "ป้ายสินค้า" : "ป้ายราคา";
const SP_BY_STOCK = "ตามจำนวนในสต็อก";
/* One tag per piece in stock (at least 1, at most 200). */
const spStockCopies = (p) => Math.max(1, Math.min(200, Math.floor(Number(p && p.qty) || 0)));

function TagModeToggle({ value, onChange, mobile }) {
  if (mobile) return (
    <div className="m-chips-scroll" style={{ marginBottom: 0 }}>
      <button type="button" className={"m-chip" + (!value ? " on" : "")} onClick={() => onChange(false)}>ป้ายราคา</button>
      <button type="button" className={"m-chip" + (value ? " on" : "")} onClick={() => onChange(true)}>ป้ายสินค้า (ไม่มีราคา)</button>
    </div>
  );
  return (
    <div className="seg">
      <button className={!value ? "on" : ""} onClick={() => onChange(false)}>ป้ายราคา</button>
      <button className={value ? "on" : ""} onClick={() => onChange(true)}>ป้ายสินค้า (ไม่มีราคา)</button>
    </div>
  );
}

/* Ask how many tags per product, then print. One question for a batch. */
async function spPrintWithCopies(products, pushToast, single, noPrice) {
  if (!products.length) return;
  let copies = 1, byStock = false;
  const size = priceTagSize(), per = priceTagPerPage(size), word = priceTagPageWord(size);
  const what = spTagWord(noPrice);
  if (typeof askForm === "function") {
    const r = await askForm({
      title: single ? `พิมพ์${what}` : `พิมพ์${what} ${products.length} รายการ`,
      message: (noPrice ? "ไม่มีราคา — ชื่อสินค้า + บาร์โค้ด + SKU สำหรับแปะสินค้าในสต็อก\n" : "")
        + `ขนาดป้าย ${size.label} — เปลี่ยนได้ที่ปุ่มขนาดป้าย` + (per > 1 ? ` · 1 ${word} = ${per} ดวง${single ? "" : " (สินค้าทุกตัวเรียงต่อกันในแผ่นเดียวกัน)"}` : ""),
      // One product on a sheet/row size starts at a full page — 1 would print
      // one tag and leave the rest of the label blank. A stock tag can instead
      // go one per piece in stock.
      fields: [{ key: "n", label: single ? "จำนวนป้าย" : "จำนวนป้ายต่อสินค้า", value: String(single ? per : 1), type: "number",
        options: noPrice ? [SP_BY_STOCK] : undefined }],
      okLabel: "พิมพ์"
    });
    if (!r) return;
    byStock = noPrice && r.n === SP_BY_STOCK;
    copies = Math.max(1, Math.min(200, parseInt(r.n, 10) || 1));
  }
  printPriceTags(products.map(p => ({ sku: p.sku, name: p.name, copies: byStock ? spStockCopies(p) : copies })), pushToast, { noPrice: !!noPrice });
}

/* Owner bulk actions — shared by both forks. */
async function spBulkCopyOnline(products, pushToast) {
  const withPrice = products.filter(p => Number(p.price) > 0);
  if (!withPrice.length) { pushToast("สินค้าที่เลือกไม่มีราคาขายออนไลน์ให้คัดลอก"); return false; }
  const patch = {};
  withPrice.forEach(p => { patch[p.sku] = Number(p.price); });
  const r = await setStorePrices(patch, spUserName());
  if (r.ok) pushToast(r.count ? `ตั้งราคาหน้าร้านจากราคาออนไลน์ ${r.count} รายการ` : "ราคาตรงกับราคาออนไลน์อยู่แล้ว");
  return r.ok;
}
async function spBulkSetPrice(products, pushToast) {
  if (typeof askForm !== "function") return false;
  const r = await askForm({
    title: `ตั้งราคาหน้าร้าน ${products.length} รายการ`,
    message: "ใช้ราคาเดียวกันกับทุกรายการที่เลือก",
    fields: [{ key: "v", label: "ราคาหน้าร้าน (บาท)", value: "", placeholder: "เช่น 390" }],
    okLabel: "บันทึก"
  });
  if (!r) return false;
  const v = parseStorePriceInput(r.v);
  if (v === undefined || v === null) { pushToast("ราคาไม่ถูกต้อง"); return false; }
  const patch = {};
  products.forEach(p => { patch[p.sku] = v; });
  const res = await setStorePrices(patch, spUserName());
  if (res.ok) pushToast(`ตั้งราคา ฿${fmtStorePrice(v)} ให้ ${res.count} รายการ`);
  return res.ok;
}
async function spBulkClear(products, pushToast) {
  if (typeof askForm !== "function") return false;
  const r = await askForm({ title: `ลบราคาหน้าร้าน ${products.length} รายการ?`, message: "สินค้าเหล่านี้จะกลับเป็น \"ยังไม่ตั้งราคา\"", fields: [], okLabel: "ลบราคา" });
  if (!r) return false;
  const patch = {};
  products.forEach(p => { patch[p.sku] = null; });
  const res = await setStorePrices(patch, spUserName());
  if (res.ok) pushToast(`ลบราคาหน้าร้าน ${res.count} รายการ`);
  return res.ok;
}
async function spEditOne(p, pushToast) {
  if (typeof askForm !== "function") return;
  const cur = storePriceOf(p.sku);
  const r = await askForm({
    title: "ราคาหน้าร้าน",
    message: p.name + "\n" + p.sku + (Number(p.price) > 0 ? `\nราคาขายออนไลน์ ฿${fmtStorePrice(p.price)}` : ""),
    fields: [{ key: "v", label: "ราคาหน้าร้าน (บาท) — เว้นว่าง = ลบราคา", value: cur === null ? "" : String(cur), placeholder: "เช่น 390", required: false }],
    okLabel: "บันทึก"
  });
  if (!r) return;
  const v = parseStorePriceInput(r.v);
  if (v === undefined) { pushToast("ราคาไม่ถูกต้อง — ใส่ตัวเลข เช่น 390 หรือ 89.50"); return; }
  const res = await setStorePrices({ [p.sku]: v }, spUserName());
  if (res.ok && res.count) pushToast(v === null ? "ลบราคาหน้าร้านแล้ว" : `บันทึกราคา ฿${fmtStorePrice(v)} แล้ว`);
}

/* Tag size picker — one per device, remembered. */
function TagSizePicker({ value, onChange, mobile }) {
  // Most-printed sizes first. Read once per mount so the list doesn't jump
  // under the finger; it reorders the next time the picker opens.
  const [sizes] = useStateSP(() => (typeof priceTagSizesByUse === "function" ? priceTagSizesByUse() : PRICE_TAG_SIZES));
  const rowRef = useRefSP(null);
  // The chosen size can sit off-screen in the chip row — bring it into view.
  useEffectSP(() => {
    const row = rowRef.current;
    const on = row && row.querySelector(".m-chip.on");
    if (on) row.scrollLeft += on.getBoundingClientRect().left - row.getBoundingClientRect().left - 12;
  }, [value]);
  // Fifteen sizes don't fit a segmented control on desktop — a dropdown does.
  if (!mobile) return (
    <select className="input" value={value} onChange={e => { setPriceTagSize(e.target.value); onChange(e.target.value); }}
      style={{ width: "auto", padding: "6px 10px", fontSize: 13 }}>
      {sizes.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
    </select>
  );
  return (
    <div ref={rowRef} className="m-chips-scroll" style={{ marginBottom: 0 }}>
      {sizes.map(s => (
        <button key={s.id} type="button" className={"m-chip" + (value === s.id ? " on" : "")}
          onClick={() => { setPriceTagSize(s.id); onChange(s.id); }}>{s.label}</button>
      ))}
    </div>
  );
}

/* Inline price box for the owner (desktop table). Commits on Enter / blur,
   Esc reverts. Shows the saved value again if the write is rolled back. */
function StorePriceInput({ sku, value, pushToast }) {
  const [txt, setTxt] = useStateSP(value === null ? "" : String(value));
  const [busy, setBusy] = useStateSP(false);
  const focused = useRefSP(false);
  useEffectSP(() => { if (!focused.current) setTxt(value === null ? "" : String(value)); }, [value]);
  const commit = async () => {
    const v = parseStorePriceInput(txt);
    if (v === undefined) { pushToast("ราคาไม่ถูกต้อง — ใส่ตัวเลข เช่น 390 หรือ 89.50"); setTxt(value === null ? "" : String(value)); return; }
    if (v === value) return;
    setBusy(true);
    const r = await setStorePrices({ [sku]: v }, spUserName());
    setBusy(false);
    if (!r.ok) setTxt(value === null ? "" : String(value));
  };
  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 4, border: "1px solid var(--border)", borderRadius: 8, padding: "0 8px", background: "var(--surface)", opacity: busy ? 0.6 : 1, width: 130 }}>
      <span style={{ color: "var(--muted)", fontSize: 13 }}>฿</span>
      <input value={txt} inputMode="decimal" placeholder="ยังไม่ตั้ง" disabled={busy}
        onChange={e => setTxt(e.target.value.replace(/[^\d.,]/g, ""))}
        onFocus={e => { focused.current = true; e.target.select(); }}
        onBlur={() => { focused.current = false; commit(); }}
        onKeyDown={e => {
          if (e.key === "Enter") e.target.blur();
          if (e.key === "Escape") { setTxt(value === null ? "" : String(value)); setTimeout(() => e.target.blur(), 0); }
        }}
        style={{ border: "none", outline: "none", background: "transparent", width: "100%", padding: "7px 0", fontSize: 15, fontWeight: 700, color: "var(--fg)", fontFamily: "inherit", textAlign: "right" }}/>
    </div>
  );
}

/* ─────────────────────────── DESKTOP ─────────────────────────── */
function StorePricePage({ pushToast, focus }) {
  useProductsTickSP();
  const map = useStorePricesSP();
  const images = typeof useProductImages === "function" ? useProductImages() : {};
  const [q, setQ] = useStateSP("");
  const [filter, setFilter] = useStateSP("all");
  const [showN, setShowN] = useStateSP(60);
  const [sel, setSel] = useStateSP(() => new Set());
  const [spot, setSpot] = useStateSP(null);
  const [camOpen, setCamOpen] = useStateSP(false);
  const [sizeId, setSizeId] = useStateSP(() => priceTagSize().id);
  const [noPrice, setNoPrice] = useTagModeSP();
  const inputRef = useRefSP(null);
  const owner = canEditStorePrices();
  // Staff see only priced SKUs — except for stock tags, which need no price.
  const seeAll = owner || noPrice;
  const what = spTagWord(noPrice);

  useEffectSP(() => { inputRef.current && inputRef.current.focus(); }, []);
  useEffectSP(() => { if (focus && focus.sku) { setQ(focus.sku); setSpot(focus.sku); } }, [focus && focus.n]);
  useEffectSP(() => { setShowN(60); }, [q, filter]);

  const rows = storePriceRows(q, owner ? filter : noPrice ? "all" : "priced", map);
  const counts = storePriceCounts(map);
  const shown = rows.slice(0, showN);
  const selProducts = PRODUCTS.filter(p => sel.has(p.sku));
  const allShownSel = shown.length > 0 && shown.every(p => sel.has(p.sku));
  const toggle = (sku) => setSel(s => { const n = new Set(s); n.has(sku) ? n.delete(sku) : n.add(sku); return n; });
  const toggleAllShown = () => setSel(s => { const n = new Set(s); if (allShownSel) shown.forEach(p => n.delete(p.sku)); else shown.forEach(p => n.add(p.sku)); return n; });

  const resolveScan = (code) => {
    setCamOpen(false);
    const p = storePriceExact(code);
    if (!p) { if (typeof playScanErrorBeep === "function") playScanErrorBeep(); pushToast("ไม่พบสินค้า: " + String(code || "").trim()); return; }
    if (!seeAll && storePriceOf(p.sku) === null) { if (typeof playScanErrorBeep === "function") playScanErrorBeep(); pushToast(SP_NO_PRICE_MSG); return; }
    if (typeof playScanBeep === "function") playScanBeep();
    setQ(p.sku); setSpot(p.sku);
  };
  const onEnter = () => {
    const ex = storePriceExact(q);
    if (ex && !seeAll && storePriceOf(ex.sku) === null) { if (typeof playScanErrorBeep === "function") playScanErrorBeep(); pushToast(SP_NO_PRICE_MSG); return; }
    if (ex) { setSpot(ex.sku); if (typeof playScanBeep === "function") playScanBeep(); return; }
    if (rows.length === 1) setSpot(rows[0].sku);
  };
  const spotP = spot ? PRODUCTS.find(p => p.sku === spot) : null;

  const tab = (id, label, n) => (
    <button className={filter === id ? "on" : ""} onClick={() => setFilter(id)}>{label} <span className="tnum" style={{ opacity: 0.6, marginLeft: 2 }}>{n}</span></button>
  );

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="page-head">
        <div>
          <h1 className="page-title">ราคาหน้าร้าน</h1>
          <div className="page-sub">เช็คราคาขายหน้าร้านด้วยชื่อ / SKU / สแกนบาร์โค้ด และพิมพ์ป้ายราคา หรือป้ายสินค้าไม่มีราคาพร้อมบาร์โค้ดติดสินค้า{owner ? " — คลิกช่องราคาเพื่อแก้ไข" : ""}</div>
        </div>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
          <div style={{ flex: "1 1 320px", display: "flex", alignItems: "center", gap: 10, padding: "11px 14px", background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10 }}>
            <Icons.Search size={16} style={{ color: "var(--muted)", flexShrink: 0 }}/>
            <input ref={inputRef} value={q} onChange={e => { setQ(e.target.value); setSpot(null); }}
              onKeyDown={e => { if (e.key === "Enter") onEnter(); }}
              placeholder="พิมพ์ชื่อสินค้า / SKU หรือยิงบาร์โค้ดด้วยเครื่องสแกน..."
              style={{ flex: 1, border: "none", outline: "none", background: "transparent", fontSize: 15, color: "var(--fg)", fontFamily: "inherit" }}/>
            {q && <button className="btn btn-ghost btn-icon" title="ล้างคำค้น" onClick={() => { setQ(""); setSpot(null); inputRef.current && inputRef.current.focus(); }}><Icons.X size={14}/></button>}
          </div>
          <button className="btn" onClick={() => setCamOpen(true)}><Icons.Camera size={14}/> สแกนด้วยกล้อง</button>
        </div>
        <div className="row" style={{ gap: 12, marginTop: 12, flexWrap: "wrap" }}>
          {owner ? (
            <div className="seg">
              {tab("all", "ทั้งหมด", counts.all)}
              {tab("priced", "ตั้งราคาแล้ว", counts.priced)}
              {tab("unpriced", "ยังไม่ตั้งราคา", counts.unpriced)}
            </div>
          ) : noPrice ? (
            <span style={{ fontSize: 13, color: "var(--muted)" }}>สินค้าทั้งหมด <b className="tnum" style={{ color: "var(--fg)" }}>{counts.all}</b> รายการ</span>
          ) : (
            <span style={{ fontSize: 13, color: "var(--muted)" }}>สินค้าที่มีราคาหน้าร้าน <b className="tnum" style={{ color: "var(--fg)" }}>{counts.priced}</b> รายการ</span>
          )}
          <div className="spacer"/>
          <TagModeToggle value={noPrice} onChange={setNoPrice}/>
          <span style={{ fontSize: 12, color: "var(--muted)" }}>ขนาดป้าย</span>
          <TagSizePicker value={sizeId} onChange={setSizeId}/>
        </div>
      </div>

      {/* Price check spotlight — what a scan or an exact SKU lands on. */}
      {spotP && (() => {
        const p = spotP;
        const price = storePriceOf(p.sku, map);
        const ent = storePriceEntry(p.sku, map);
        const url = typeof resolveProductImage === "function" ? resolveProductImage(p.sku, images) : "";
        return (
          <div className="card" style={{ padding: 18, display: "grid", gridTemplateColumns: "150px 1fr auto", gap: 20, alignItems: "center", borderColor: "var(--accent)" }}>
            <div style={{ width: 150, height: 150, borderRadius: 14, background: "#fff", border: "1px solid var(--border)", display: "grid", placeItems: "center", overflow: "hidden" }}>
              {url ? <img src={url} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }}/> : <Icons.Box size={44} style={{ color: "var(--muted)", opacity: 0.4 }}/>}
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 17, fontWeight: 700, lineHeight: 1.4 }}>{p.name}</div>
              <div className="mono" style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>{p.sku}</div>
              <div style={{ marginTop: 10, fontSize: 11, fontWeight: 600, color: "var(--muted)", letterSpacing: "0.06em" }}>ราคาหน้าร้าน</div>
              {price !== null
                ? <div className="tnum" style={{ fontSize: 44, fontWeight: 800, lineHeight: 1.1, color: "var(--accent)" }}>฿{fmtStorePrice(price)}</div>
                : <div style={{ fontSize: 20, fontWeight: 700, color: "var(--warning)", marginTop: 4 }}>ยังไม่ได้ตั้งราคาหน้าร้าน</div>}
              <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
                {owner && Number(p.price) > 0 && <>ราคาออนไลน์ ฿{fmtStorePrice(p.price)}</>}
                {ent && ent.at && <>{owner && Number(p.price) > 0 ? " · " : ""}อัปเดต {spAgo(ent.at)}{ent.by ? " โดย " + ent.by : ""}</>}
              </div>
            </div>
            <div className="stack" style={{ gap: 10, alignItems: "center" }}>
              <Barcode value={p.sku} height={44}/>
              <div className="row" style={{ gap: 8 }}>
                {owner && <button className="btn" onClick={() => spEditOne(p, pushToast)}><Icons.Edit size={13}/> แก้ราคา</button>}
                <button className="btn btn-primary" disabled={price === null && !noPrice} onClick={() => spPrintWithCopies([p], pushToast, true, noPrice)}><Icons.Print size={13}/> พิมพ์{what}</button>
                <button className="btn btn-ghost btn-icon" title="ปิด" onClick={() => setSpot(null)}><Icons.X size={14}/></button>
              </div>
            </div>
          </div>
        );
      })()}

      {sel.size > 0 && (
        <div className="card row" style={{ padding: "10px 14px", gap: 10, flexWrap: "wrap", background: "var(--surface-2)" }}>
          <span style={{ fontWeight: 600, fontSize: 13 }}>เลือก {sel.size} รายการ</span>
          <button className="btn btn-sm btn-ghost" onClick={() => setSel(new Set())}>ล้าง</button>
          <div className="spacer"/>
          {owner && <button className="btn btn-sm" onClick={async () => { if (await spBulkSetPrice(selProducts, pushToast)) setSel(new Set()); }}><Icons.Edit size={13}/> ตั้งราคาเดียวกัน</button>}
          {owner && <button className="btn btn-sm" onClick={async () => { if (await spBulkCopyOnline(selProducts, pushToast)) setSel(new Set()); }}><Icons.Refresh size={13}/> ใช้ราคาออนไลน์</button>}
          {owner && <button className="btn btn-sm" onClick={async () => { if (await spBulkClear(selProducts, pushToast)) setSel(new Set()); }}><Icons.Trash size={13}/> ลบราคา</button>}
          <button className="btn btn-sm btn-primary" onClick={() => spPrintWithCopies(selProducts, pushToast, false, noPrice)}><Icons.Print size={13}/> พิมพ์{what}</button>
        </div>
      )}

      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <table className="t">
          <thead><tr>
            <th style={{ width: 1 }}><input type="checkbox" checked={allShownSel} onChange={toggleAllShown} aria-label="เลือกทั้งหมดที่แสดง"/></th>
            <th>สินค้า</th>
            <th className="t-num">ราคาหน้าร้าน</th>
            {owner && <th className="t-num">ราคาออนไลน์</th>}
            <th className="t-num">คงเหลือ</th>
            <th style={{ width: 1 }}/>
          </tr></thead>
          <tbody>
            {shown.length === 0 && (
              <tr><td colSpan={owner ? 6 : 5} style={{ textAlign: "center", padding: 36, color: "var(--muted)", fontSize: 13 }}>
                {q.trim() ? `ไม่พบสินค้า "${q}"${seeAll ? "" : " ที่มีราคาหน้าร้าน"}` : ((owner && filter === "priced") || !seeAll) ? "ยังไม่มีสินค้าที่ตั้งราคาหน้าร้าน" : "ไม่มีสินค้า"}
              </td></tr>
            )}
            {shown.map(p => {
              const price = storePriceOf(p.sku, map);
              const url = typeof resolveProductImage === "function" ? resolveProductImage(p.sku, images) : "";
              const eq = typeof getEffectiveQty === "function" ? getEffectiveQty(p.sku) : (p.qty || 0);
              return (
                <tr key={p.sku} style={spot === p.sku ? { background: "var(--accent-soft, var(--surface-2))" } : undefined}>
                  <td><input type="checkbox" checked={sel.has(p.sku)} onChange={() => toggle(p.sku)} aria-label={"เลือก " + p.sku}/></td>
                  <td style={{ cursor: "pointer" }} onClick={() => setSpot(p.sku)}>
                    <div className="row" style={{ gap: 10, minWidth: 0 }}>
                      <div style={{ width: 40, height: 40, borderRadius: 8, background: "#fff", border: "1px solid var(--border)", overflow: "hidden", display: "grid", placeItems: "center", flexShrink: 0 }}>
                        {url ? <ProductPhotoImg url={url} style={{ width: "100%", height: "100%", objectFit: "cover" }}/> : <Icons.Box size={16} style={{ color: "var(--muted)", opacity: 0.5 }}/>}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 500, fontSize: 13, lineHeight: 1.35, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{p.name}</div>
                        <div className="t-mono" style={{ fontSize: 11, color: "var(--muted)" }}>{p.sku}</div>
                      </div>
                    </div>
                  </td>
                  <td className="t-num">
                    {owner
                      ? <StorePriceInput sku={p.sku} value={price} pushToast={pushToast}/>
                      : price !== null
                        ? <span className="tnum" style={{ fontSize: 16, fontWeight: 700, color: "var(--accent)" }}>฿{fmtStorePrice(price)}</span>
                        : <span style={{ fontSize: 12, color: "var(--muted)" }}>ยังไม่ตั้งราคา</span>}
                  </td>
                  {owner && <td className="t-num" style={{ color: "var(--muted)" }}>{Number(p.price) > 0 ? "฿" + fmtStorePrice(p.price) : "—"}</td>}
                  <td className="t-num tnum">{eq}</td>
                  <td>
                    <button className="btn btn-sm btn-ghost" title={price === null && !noPrice ? "ยังไม่ได้ตั้งราคาหน้าร้าน" : "พิมพ์" + what} disabled={price === null && !noPrice}
                      onClick={() => spPrintWithCopies([p], pushToast, true, noPrice)}><Icons.Print size={13}/></button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length > shown.length && (
          <div style={{ padding: 12, textAlign: "center", borderTop: "1px solid var(--border)" }}>
            <button className="btn btn-sm" onClick={() => setShowN(n => n + 60)}>ดูเพิ่ม ({rows.length - shown.length} รายการ)</button>
          </div>
        )}
      </div>

      {camOpen && typeof CameraScanner === "function" && <CameraScanner onScan={resolveScan} onClose={() => setCamOpen(false)}/>}
    </div>
  );
}

/* ─────────────────────────── MOBILE ─────────────────────────── */
function MStorePriceSheet({ p, onClose, pushToast, owner, map, noPrice, setNoPrice }) {
  const images = typeof useProductImages === "function" ? useProductImages() : {};
  const [sizeId, setSizeId] = useStateSP(() => priceTagSize().id);
  const tagSize = PRICE_TAG_SIZES.find(s => s.id === sizeId) || priceTagSize();
  const per = priceTagPerPage(tagSize), word = priceTagPageWord(tagSize);
  // Starts at one full sheet/row; picking another size resets to its full page.
  const [copies, setCopies] = useStateSP(() => per);
  const pickSize = (id) => { setSizeId(id); setCopies(priceTagPerPage(PRICE_TAG_SIZES.find(s => s.id === id))); };
  const pages = Math.ceil(copies / per), blanks = pages * per - copies;
  const price = storePriceOf(p.sku, map);
  const ent = storePriceEntry(p.sku, map);
  const url = typeof resolveProductImage === "function" ? resolveProductImage(p.sku, images) : "";
  const canPrint = price !== null || noPrice;
  const stockN = spStockCopies(p);
  return (
    <>
      <div className="m-sheet-backdrop" onClick={onClose}/>
      <div className="m-sheet" style={{ maxHeight: "90%" }}>
        <div className="m-sheet-grabber"/>
        <div className="m-sheet-head">
          <div style={{ minWidth: 0 }}>
            <h3>ราคาหน้าร้าน</h3>
            <div className="mono" style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>{p.sku}</div>
          </div>
          <button className="m-action" onClick={onClose} aria-label="ปิด"><Icons.X size={14}/></button>
        </div>
        <div className="m-sheet-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <div style={{ width: 96, height: 96, borderRadius: 12, background: "#fff", border: "1px solid var(--border)", overflow: "hidden", display: "grid", placeItems: "center", flexShrink: 0 }}>
              {url ? <img src={url} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }}/> : <Icons.Box size={30} style={{ color: "var(--muted)", opacity: 0.45 }}/>}
            </div>
            <div style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.4, minWidth: 0 }}>{p.name}</div>
          </div>
          <div style={{ textAlign: "center", padding: "14px 10px", borderRadius: 14, background: "var(--surface-2)", border: "1px solid var(--border)" }}>
            {price !== null
              ? <div className="tnum" style={{ fontSize: 46, fontWeight: 800, lineHeight: 1.05, color: "var(--accent)" }}>฿{fmtStorePrice(price)}</div>
              : <div style={{ fontSize: 18, fontWeight: 700, color: "var(--warning)" }}>ยังไม่ได้ตั้งราคาหน้าร้าน</div>}
            <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>
              {owner && Number(p.price) > 0 && <>ราคาออนไลน์ ฿{fmtStorePrice(p.price)}</>}
              {ent && ent.at && <>{owner && Number(p.price) > 0 ? " · " : ""}อัปเดต {spAgo(ent.at)}</>}
            </div>
          </div>
          <div style={{ textAlign: "center" }}>
            <Barcode value={p.sku} height={46}/>
          </div>
          <div>
            <div style={{ fontSize: 13, marginBottom: 6 }}>แบบป้าย</div>
            <TagModeToggle value={noPrice} onChange={setNoPrice} mobile/>
          </div>
          {canPrint && (
            <div>
              <div style={{ fontSize: 13, marginBottom: 6 }}>ขนาดป้าย</div>
              <TagSizePicker value={sizeId} onChange={pickSize} mobile/>
            </div>
          )}
          {canPrint && (
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span style={{ fontSize: 13, flex: 1 }}>จำนวนป้าย</span>
                <button className="m-action" aria-label="ลด" onClick={() => setCopies(c => Math.max(1, c - 1))}>−</button>
                <span className="tnum" style={{ minWidth: 28, textAlign: "center", fontWeight: 700, fontSize: 16 }}>{copies}</span>
                <button className="m-action" aria-label="เพิ่ม" onClick={() => setCopies(c => Math.min(200, c + 1))}>+</button>
              </div>
              {per > 1 && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 12, color: blanks ? "var(--warning)" : "var(--muted)", flex: 1, minWidth: 0 }}>
                    {pages} {word} · {word}ละ {per} ดวง{blanks ? ` · ว่าง ${blanks} ช่อง` : " · เต็มพอดี"}
                  </span>
                  {blanks > 0
                    ? <button type="button" className="m-chip on" onClick={() => setCopies(Math.min(200, pages * per))}>เติมให้เต็ม{word}</button>
                    : <button type="button" className="m-chip" onClick={() => setCopies(c => Math.min(200, c + per))}>+1 {word}</button>}
                </div>
              )}
              {noPrice && Number(p.qty) > 0 && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
                  <span style={{ fontSize: 12, color: "var(--muted)", flex: 1 }}>คงเหลือในสต็อก {Number(p.qty)} ชิ้น</span>
                  <button type="button" className={"m-chip" + (copies === stockN ? " on" : "")} onClick={() => setCopies(stockN)}>1 ป้าย / ชิ้น ({stockN})</button>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="m-sheet-foot" style={{ display: "flex", gap: 8 }}>
          {owner && <button className="m-btn-big" style={{ flex: 1, background: "var(--surface-2)", color: "var(--fg)" }} onClick={() => spEditOne(p, pushToast)}><Icons.Edit size={15}/> แก้ราคา</button>}
          <button className="m-btn-big" style={{ flex: 1.4, opacity: canPrint ? 1 : 0.5 }} disabled={!canPrint}
            onClick={() => printPriceTags([{ sku: p.sku, name: p.name, copies }], pushToast, { size: sizeId, noPrice })}><Icons.Print size={15}/> พิมพ์{spTagWord(noPrice)}</button>
        </div>
      </div>
    </>
  );
}

function MStorePrice({ ctx }) {
  useProductsTickSP();
  const map = useStorePricesSP();
  const images = typeof useProductImages === "function" ? useProductImages() : {};
  const [q, setQ] = useStateSP("");
  const [filter, setFilter] = useStateSP("all");
  const [showN, setShowN] = useStateSP(40);
  const [camOpen, setCamOpen] = useStateSP(false);
  const [open, setOpen] = useStateSP(null);
  const [selecting, setSelecting] = useStateSP(false);
  const [sel, setSel] = useStateSP(() => new Set());
  const [sizeId, setSizeId] = useStateSP(() => priceTagSize().id);
  const [noPrice, setNoPrice] = useTagModeSP();
  const owner = canEditStorePrices();
  const seeAll = owner || noPrice;
  const pushToast = ctx.pushToast;

  useEffectSP(() => () => setCamOpen(false), []);
  useEffectSP(() => { setShowN(40); }, [q, filter]);

  const rows = storePriceRows(q, owner ? filter : noPrice ? "all" : "priced", map);
  const counts = storePriceCounts(map);
  const shown = rows.slice(0, showN);
  const selProducts = PRODUCTS.filter(p => sel.has(p.sku));
  const toggle = (sku) => setSel(s => { const n = new Set(s); n.has(sku) ? n.delete(sku) : n.add(sku); return n; });
  const endSelect = () => { setSelecting(false); setSel(new Set()); };

  const onScan = (code) => {
    setCamOpen(false);
    const p = storePriceExact(code);
    if (!p) { if (typeof playScanErrorBeep === "function") playScanErrorBeep(); pushToast("ไม่พบสินค้า: " + String(code || "").trim()); return; }
    if (!seeAll && storePriceOf(p.sku) === null) { if (typeof playScanErrorBeep === "function") playScanErrorBeep(); pushToast(SP_NO_PRICE_MSG); return; }
    if (typeof playScanBeep === "function") playScanBeep();
    setOpen(p.sku);
  };
  const openP = open ? PRODUCTS.find(p => p.sku === open) : null;

  const chip = (id, label, n) => (
    <button className={"m-chip" + (filter === id ? " on" : "")} onClick={() => setFilter(id)}>{label} {n}</button>
  );

  return (
    <>
      <div className="m-topbar">
        <button className="m-back" onClick={ctx.back}><Icons.Chev size={16} style={{ transform: "rotate(180deg)" }}/></button>
        <div className="m-title-sub">ราคาหน้าร้าน</div>
        <button className="m-action" aria-label={selecting ? "เลิกเลือก" : "เลือกหลายรายการ"} onClick={() => selecting ? endSelect() : setSelecting(true)}
          style={selecting ? { background: "var(--accent)", color: "#fff" } : undefined}><Icons.Check size={16}/></button>
        <button className="m-action" aria-label="สแกนบาร์โค้ด" onClick={() => setCamOpen(true)}><Icons.Camera size={16}/></button>
      </div>
      <div className="m-content">
        <div className="m-search">
          <Icons.Search size={16} style={{ color: "var(--muted)" }}/>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="ชื่อสินค้า / SKU / สแกนบาร์โค้ด..."
            onKeyDown={e => { if (e.key === "Enter") { const ex = storePriceExact(q); if (ex && !seeAll && storePriceOf(ex.sku) === null) pushToast(SP_NO_PRICE_MSG); else if (ex) setOpen(ex.sku); else if (rows.length === 1) setOpen(rows[0].sku); } }}/>
          {q && <button onClick={() => setQ("")} aria-label="ล้าง" style={{ border: "none", background: "none", color: "var(--muted)", cursor: "pointer", padding: 2, display: "grid", placeItems: "center" }}><Icons.X size={14}/></button>}
        </div>
        <div style={{ marginBottom: 8 }}>
          <TagModeToggle value={noPrice} onChange={setNoPrice} mobile/>
        </div>
        {owner ? (
          <div className="m-chips-scroll" style={{ marginBottom: 8 }}>
            {chip("all", "ทั้งหมด", counts.all)}
            {chip("priced", "ตั้งราคาแล้ว", counts.priced)}
            {chip("unpriced", "ยังไม่ตั้งราคา", counts.unpriced)}
          </div>
        ) : noPrice ? (
          <div style={{ fontSize: 12, color: "var(--muted)", margin: "0 2px 8px" }}>สินค้าทั้งหมด <b className="tnum" style={{ color: "var(--fg)" }}>{counts.all}</b> รายการ</div>
        ) : (
          <div style={{ fontSize: 12, color: "var(--muted)", margin: "0 2px 8px" }}>สินค้าที่มีราคาหน้าร้าน <b className="tnum" style={{ color: "var(--fg)" }}>{counts.priced}</b> รายการ</div>
        )}
        {selecting && (
          <div style={{ marginBottom: 8 }}>
            <div style={{ fontSize: 11, color: "var(--muted)", margin: "0 2px 6px" }}>ขนาด{spTagWord(noPrice)}</div>
            <TagSizePicker value={sizeId} onChange={setSizeId} mobile/>
          </div>
        )}

        {shown.length === 0 ? (
          <div className="m-card" style={{ padding: "28px 16px", textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
            {q.trim() ? `ไม่พบสินค้า "${q}"${seeAll ? "" : " ที่มีราคาหน้าร้าน"}` : ((owner && filter === "priced") || !seeAll) ? "ยังไม่มีสินค้าที่ตั้งราคาหน้าร้าน" : "ไม่มีสินค้า"}
          </div>
        ) : shown.map(p => {
          const price = storePriceOf(p.sku, map);
          const url = typeof resolveProductImage === "function" ? resolveProductImage(p.sku, images) : "";
          const on = sel.has(p.sku);
          return (
            <button key={p.sku} className="m-card" onClick={() => selecting ? toggle(p.sku) : setOpen(p.sku)}
              style={{ display: "flex", gap: 10, alignItems: "center", width: "100%", textAlign: "left", cursor: "pointer", fontFamily: "inherit", padding: 10, borderColor: on ? "var(--accent)" : undefined }}>
              {selecting && (
                <span style={{ width: 22, height: 22, borderRadius: 6, border: "2px solid " + (on ? "var(--accent)" : "var(--border)"), background: on ? "var(--accent)" : "transparent", color: "#fff", display: "grid", placeItems: "center", flexShrink: 0 }}>
                  {on && <Icons.Check size={13}/>}
                </span>
              )}
              <div style={{ width: 56, height: 56, borderRadius: 10, overflow: "hidden", background: "#fff", border: "1px solid var(--border)", flexShrink: 0, display: "grid", placeItems: "center" }}>
                {url ? <ProductPhotoImg url={url} style={{ width: "100%", height: "100%", objectFit: "cover" }}/> : <Icons.Box size={20} style={{ color: "var(--muted)", opacity: 0.5 }}/>}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.35, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{p.name}</div>
                <div className="mono" style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>{p.sku}</div>
              </div>
              <div style={{ textAlign: "right", flexShrink: 0 }}>
                {price !== null
                  ? <div className="tnum" style={{ fontSize: 17, fontWeight: 800, color: "var(--accent)" }}>฿{fmtStorePrice(price)}</div>
                  : <div style={{ fontSize: 11, color: "var(--muted)" }}>ยังไม่ตั้งราคา</div>}
              </div>
            </button>
          );
        })}
        {rows.length > shown.length && (
          <button className="m-btn-big" style={{ background: "var(--surface-2)", color: "var(--fg)", marginBottom: 12 }} onClick={() => setShowN(n => n + 40)}>
            ดูเพิ่ม ({rows.length - shown.length} รายการ)
          </button>
        )}
      </div>

      {selecting && sel.size > 0 && (
        <div className="m-bulk-bar">
          <span style={{ width: 26, height: 26, borderRadius: 999, background: "var(--accent)", color: "#fff", display: "grid", placeItems: "center", fontSize: 12, fontWeight: 600 }} className="tnum">{sel.size}</span>
          <span style={{ fontSize: 12, flex: 1 }}>เลือก {sel.size} รายการ</span>
          {owner && <button className="m-action" title="ตั้งราคาเดียวกัน" aria-label="ตั้งราคาเดียวกัน" style={{ background: "rgba(255,255,255,0.15)", color: "white", width: 36, height: 36 }} onClick={async () => { if (await spBulkSetPrice(selProducts, pushToast)) endSelect(); }}><Icons.Edit size={14}/></button>}
          {owner && <button className="m-action" title="ใช้ราคาออนไลน์" aria-label="ใช้ราคาออนไลน์" style={{ background: "rgba(255,255,255,0.15)", color: "white", width: 36, height: 36 }} onClick={async () => { if (await spBulkCopyOnline(selProducts, pushToast)) endSelect(); }}><Icons.Refresh size={14}/></button>}
          <button className="m-action" title={"พิมพ์" + spTagWord(noPrice)} aria-label={"พิมพ์" + spTagWord(noPrice)} style={{ background: "var(--accent)", color: "white", width: 36, height: 36 }} onClick={() => spPrintWithCopies(selProducts, pushToast, false, noPrice)}><Icons.Print size={14}/></button>
        </div>
      )}

      {openP && <MStorePriceSheet p={openP} map={map} owner={owner} noPrice={noPrice} setNoPrice={setNoPrice} pushToast={pushToast} onClose={() => setOpen(null)}/>}
      {camOpen && typeof CameraScanner === "function" && <CameraScanner onScan={onScan} onClose={() => setCamOpen(false)}/>}
    </>
  );
}

Object.assign(window, { StorePricePage, MStorePrice });
