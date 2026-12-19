/* Tracking & courier admin page + customer self-service lookup view */

const { useState: useStateTrk, useEffect: useEffectTrk, useRef: useRefTrk, useMemo: useMemoTrk } = React;

const ORDERS_KEY = "ims_orders_overrides";

/* Override writes the server hasn't confirmed yet ({ id: entry }, localStorage).
   A status edit (แพ็คเสร็จ, ส่งแล้ว, an address…) used to be fire-and-forget: on
   weak Wi-Fi the merge failed silently, the next cloud reload replaced the local
   map, and a packed order dropped back into รอแพ็ค on every device. Now each
   write stays here until the merge succeeds, is laid over the server map on
   read, and is retried on reconnect / foreground. */
const ORDERS_PENDING_KEY = "ims_order_overrides_pending";
function _loadOverridePending() {
  try { const o = JSON.parse(localStorage.getItem(ORDERS_PENDING_KEY) || "{}"); return (o && typeof o === "object") ? o : {}; }
  catch { return {}; }
}
function _saveOverridePending(p) {
  try { Object.keys(p).length ? localStorage.setItem(ORDERS_PENDING_KEY, JSON.stringify(p)) : localStorage.removeItem(ORDERS_PENDING_KEY); } catch (e) {}
}

function loadOrderOverrides() {
  // Cloud-synced map (app_state key 'order_overrides') is source of truth once
  // dbInit has hydrated it; localStorage is only an offline fallback / seed.
  let base;
  if (window._DB_ORDER_OVERRIDES && typeof window._DB_ORDER_OVERRIDES === "object") base = window._DB_ORDER_OVERRIDES;
  else { try { base = JSON.parse(localStorage.getItem(ORDERS_KEY) || "{}"); } catch { base = {}; } }
  const pending = _loadOverridePending();
  const ids = Object.keys(pending);
  if (!ids.length) return base;
  // Unconfirmed local writes win over a (possibly older) server copy.
  const m = { ...base };
  // A pending CLEAR (clearOrderOverride) empties the entry instead of merging.
  ids.forEach(id => { m[id] = (pending[id] && pending[id].__clear) ? {} : { ...(base[id] || {}), ...pending[id] }; });
  return m;
}

let _overrideFailToasted = false;
async function _pushOverride(id, entry, fullMap) {
  if (typeof dbMergeState !== "function") return false;
  let res;
  const send = (entry && entry.__clear) ? {} : entry;
  try { res = await dbMergeState("order_overrides", { [id]: send }); } catch (e) { res = { error: String(e) }; }
  if (res === null && typeof dbSaveState === "function") {
    try { const r = await dbSaveState("order_overrides", fullMap || loadOrderOverrides()); res = (r && r.error) ? r : { ok: true }; }
    catch (e) { res = { error: String(e) }; }
  }
  if (res && res.ok) {
    const p = _loadOverridePending();
    // Only clear if nothing newer was written for this order meanwhile.
    if (p[id] && JSON.stringify(p[id]) === JSON.stringify(entry)) { delete p[id]; _saveOverridePending(p); }
    return true;
  }
  if (res && res.error && /row-level security|permission/i.test(res.error)) {
    // A refusal won't fix itself by retrying — drop it and say so.
    const p = _loadOverridePending(); delete p[id]; _saveOverridePending(p);
    window.dispatchEvent(new CustomEvent("ims-toast", { detail: "ไม่มีสิทธิ์บันทึกสถานะออร์เดอร์ " + id }));
    return true;
  }
  if (!_overrideFailToasted) {
    _overrideFailToasted = true;
    window.dispatchEvent(new CustomEvent("ims-toast", { detail: "⚠️ สถานะออร์เดอร์ยังไม่ถึงเซิร์ฟเวอร์ — จะส่งซ้ำอัตโนมัติเมื่อเน็ตกลับมา" }));
  }
  return false;
}
let _overrideFlushing = false;
async function flushOrderOverridePending() {
  if (_overrideFlushing || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
  const p = _loadOverridePending();
  const ids = Object.keys(p);
  if (!ids.length) return;
  _overrideFlushing = true;
  let ok = 0;
  try { for (const id of ids) { if (await _pushOverride(id, p[id])) ok++; } }
  finally { _overrideFlushing = false; }
  if (ok && !Object.keys(_loadOverridePending()).length) _overrideFailToasted = false;
}
window.addEventListener("online", () => { flushOrderOverridePending(); });
window.addEventListener("focus", () => { flushOrderOverridePending(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") flushOrderOverridePending(); });
setTimeout(() => { flushOrderOverridePending(); }, 8000);   // after dbInit, for a relaunch with leftovers

function setOrderField(id, changes) {
  if (typeof markOrderTouched === "function") markOrderTouched(id);
  const prev = loadOrderOverrides();
  const entry = { ...prev[id], ...changes };
  // Every way an order becomes shipped/delivered (bulk status, slip scan, …)
  // gets its time stamped HERE: the nightly backup purges an order's files 3
  // days after shippedAt, so a "shipped" without it kept them forever (287
  // orders on 2026-10-12). An existing stamp is never moved.
  const nowIso = new Date().toISOString();
  if ((entry.status === "shipped" || entry.status === "delivered") && !entry.shippedAt) entry.shippedAt = nowIso;
  if (entry.status === "delivered" && !entry.deliveredAt) entry.deliveredAt = nowIso;
  // Fresh object reference so React state setters (setO/setOverrides) re-render.
  const m = { ...prev, [id]: entry };
  window._DB_ORDER_OVERRIDES = m;
  try { localStorage.setItem(ORDERS_KEY, JSON.stringify(m)); } catch (e) {}
  const p = _loadOverridePending(); p[id] = entry; _saveOverridePending(p);
  // Sync only THIS order's entry via a server-side merge, so a concurrent edit to
  // a different order on another device isn't clobbered (the old whole-map upsert
  // was last-write-wins). Falls back to the whole-map save if the merge RPC isn't
  // deployed yet (see supabase/merge-app-state.sql).
  _pushOverride(id, entry, m);
  window.dispatchEvent(new CustomEvent("ims-orders-change"));
}

// Wipe the override entry for an order id when that id is (re)born — a new order
// or a re-created label reusing a previously-DELETED SO number would otherwise
// inherit the old {deleted:true} tombstone (+ stale status/carrier edits) and be
// invisible in Outbound/Tracking/badges while still shown to the customer. Clears
// to {} via merge (no whole-map race); no-op for a fresh id with no prior override.
function clearOrderOverride(id) {
  if (!id) return;
  const prev = loadOrderOverrides();
  if (!prev[id] || !Object.keys(prev[id]).length) return; // nothing stale to clear
  if (typeof markOrderTouched === "function") markOrderTouched(id);
  // Goes through the same pending queue as setOrderField: a clear that failed
  // offline used to be lost, and the old {deleted:true} tombstone came back from
  // the server and hid the re-created order. Now it retries until it lands.
  const marker = { __clear: 1 };
  const pend = _loadOverridePending(); pend[id] = marker; _saveOverridePending(pend);
  const m = { ...prev, [id]: {} };
  window._DB_ORDER_OVERRIDES = m;
  try { localStorage.setItem(ORDERS_KEY, JSON.stringify(m)); } catch (e) {}
  _pushOverride(id, marker, m);
  window.dispatchEvent(new CustomEvent("ims-orders-change"));
}

// A label's order id = its SO number, unless it's an auto-generated placeholder
// ("ฉลากใหม่ N"), in which case the label's own id is used. Single source of truth
// shared by labelToOrder / saveOrderEdit / recoverOrphanedOrders so the id rule
// can never drift between them (a drift would orphan a shipment from its edits).
function orderIdForLabel(l) {
  return (l.soId && !/^ฉลากใหม่/.test(l.soId)) ? l.soId : l.id;
}

// Resolve a carrier string to its CARRIERS entry (color/icon), format-agnostically.
// Empty/unknown carriers return {} so they don't accidentally match the first entry.
function carrierMetaFor(carrier) {
  const key = (carrier || "").toLowerCase().split(" ")[0];
  return (key && CARRIERS.find(c => c.name.toLowerCase().includes(key))) || {};
}

// Orders preserved when their source label was deleted (so they survive in ติดตามพัสดุ)
const PRESERVED_KEY = "ims_preserved_orders";
function loadPreservedOrders() {
  try { return Object.values(JSON.parse(localStorage.getItem(PRESERVED_KEY) || "{}")); }
  catch { return []; }
}
function savePreservedOrder(order) {
  try {
    const m = JSON.parse(localStorage.getItem(PRESERVED_KEY) || "{}");
    m[order.id] = order;
    localStorage.setItem(PRESERVED_KEY, JSON.stringify(m));
    window.dispatchEvent(new CustomEvent("ims-orders-change"));
  } catch (e) {}
  // Also persist to Supabase orders table so the track-lookup Edge Function
  // (used by anonymous customers) can find it even after the source label is gone.
  if (typeof dbUpsertOrders === "function") {
    dbUpsertOrders([order]).catch(() => {});
  }
}
// Sync all unsynced preserved orders to Supabase — called after auth is confirmed.
function syncPreservedOrdersToDb() {
  if (typeof dbUpsertOrders !== "function") return;
  const all = loadPreservedOrders();
  if (!all.length) return;
  dbUpsertOrders(all).catch(() => {});
}

// Full order edit: writes every editable field as an override, recomputes the
// Thai date display, and (for label-derived orders) mirrors name/phone/carrier/
// tracking back onto the underlying label so the คิวฉลาก stays in sync.
// Shared by the desktop drawer and the mobile editor.
function saveOrderEdit(order, fields) {
  const f = { ...fields };
  if (f.dateIso !== undefined) f.date = f.dateIso ? isoToThai(f.dateIso) : "";
  if (f.items !== undefined) f.items = parseInt(f.items) || 0;
  setOrderField(order.id, f);
  if (order.__fromLabel && typeof loadLabels === "function" && typeof saveLabels === "function") {
    const all = loadLabels();
    const next = all.map(l => {
      if (orderIdForLabel(l) !== order.id) return l;
      const recipient = { ...l.recipient };
      if (f.customer !== undefined) recipient.name = f.customer;
      if (f.phone !== undefined) recipient.phone = f.phone;
      return {
        ...l,
        recipient,
        carrier: f.carrier !== undefined ? f.carrier : l.carrier,
        tracking: f.tracking !== undefined ? f.tracking : l.tracking,
      };
    });
    saveLabels(next);
  }
}

// Phase B — a delete must REALLY remove the shipment from Supabase, not just hide
// it locally: the customer track page (track-lookup Edge Function) reads the
// `labels` and `orders` tables directly and knows nothing about order_overrides.
// RLS lets only admin/manager delete, so staff is blocked up front (matches the
// orders/labels DELETE policy) — we never leave a half-deleted row.
// NOTE: we delete labels directly and DO NOT route through saveLabels(), because
// saveLabels preserves any tracked label into the orders table (so the customer
// page keeps showing it) — the exact opposite of a delete.
async function deleteOrdersFromDb(ids) {
  // Capability, not a raw role test: an admin can revoke ลบข้อมูล from manager
  // in ผู้ใช้งานและสิทธิ์, and this is the choke point every delete button funnels
  // through (desktop Outbound + Tracking, mobile MOutbound + MTracking).
  const allowed = typeof canDeleteData === "function"
    ? canDeleteData()
    : ["admin", "manager"].indexOf((window.__currentUser && window.__currentUser.role) || "staff") !== -1;
  if (!allowed) return { blocked: true };

  const idSet = new Set(ids);
  const labels = (typeof loadLabels === "function") ? loadLabels() : [];
  const delLabelIds = new Set(labels.filter(l => idSet.has(orderIdForLabel(l))).map(l => l.id));

  // A real error (network throw / DB error) means the delete didn't persist and
  // must be retried. A 0-row PERMISSION_OR_MISSING for admin/manager just means the
  // row wasn't in the cloud (already gone) — NOT a failure.
  const isFail = (r) => r && r.error && r.error !== "PERMISSION_OR_MISSING";
  const failedLabelIds = [];
  const failedOrderIds = [];

  // 1. Hard-delete the underlying label(s) from the cloud. Capture failures so we
  //    don't report success on a delete that silently didn't happen (offline / DB
  //    error) — that would leave the shipment live on the customer page while hiding
  //    it from staff via the tombstone.
  for (const lid of delLabelIds) {
    if (typeof dbDeleteLabel !== "function") break;
    const r = await dbDeleteLabel(lid).catch(e => ({ error: String(e) }));
    if (isFail(r)) failedLabelIds.push(lid);
  }
  // Remove them locally too, bypassing saveLabels' preserve-snapshot path.
  if (delLabelIds.size) {
    const next = labels.filter(l => !delLabelIds.has(l.id));
    try { localStorage.setItem("ims_labels", JSON.stringify(next)); } catch (e) {}
    window._DB_LABELS = next;
    window.dispatchEvent(new CustomEvent("ims-labels-change"));
  }
  // 2. Remove any orders-table row the customer page reads — including rows a
  //    previous saveLabels preserve had pushed up for this shipment.
  for (const id of ids) {
    if (typeof dbDeleteOrder !== "function") break;
    const r = await dbDeleteOrder(id).catch(e => ({ error: String(e) }));
    if (isFail(r)) failedOrderIds.push(id);
  }
  // 3. Drop local preserved copies so they can't re-sync the order back up.
  try {
    const m = JSON.parse(localStorage.getItem(PRESERVED_KEY) || "{}");
    let changed = false;
    ids.forEach(id => { if (m[id]) { delete m[id]; changed = true; } });
    if (changed) localStorage.setItem(PRESERVED_KEY, JSON.stringify(m));
  } catch (e) {}

  // Queue any real failures for automatic retry when back online, so the row can't
  // stay live on the customer page while staff think it's gone.
  if (typeof enqueueOfflineWrite === "function") {
    if (failedLabelIds.length) enqueueOfflineWrite("delete-label", failedLabelIds);
    if (failedOrderIds.length) enqueueOfflineWrite("delete-order", failedOrderIds);
  }
  const failedIds = [...new Set([...failedOrderIds, ...failedLabelIds])];
  return { ok: failedIds.length === 0, failedIds };
}

// One-time recovery: any entry in ims_orders_overrides whose source label was
// deleted before the preservation logic existed is rescued into ims_preserved_orders.
// Runs once at page load — safe to repeat, guarded by migration flag.
(function recoverOrphanedOrders() {
  try {
    if (localStorage.getItem("ims_orphan_migration_v1")) return;
    const overrides = loadOrderOverrides();
    const currentLabelIds = new Set(
      (typeof loadLabels === "function" ? loadLabels() : []).map(orderIdForLabel)
    );
    const baseIds = new Set((OUTBOUND || []).map(o => o.id));
    const preserved = JSON.parse(localStorage.getItem(PRESERVED_KEY) || "{}");
    let changed = false;
    Object.entries(overrides).forEach(([id, data]) => {
      if (currentLabelIds.has(id) || baseIds.has(id) || preserved[id] || data.deleted) return;
      // Orphaned override — reconstruct a minimal order row so tracking shows it
      preserved[id] = {
        id,
        channel:  data.channel  || "ฉลาก",
        customer: data.customer || "—",
        phone:    data.phone    || "",
        status:   data.status   || "shipped",
        carrier:  data.carrier  || "",
        tracking: data.tracking || "",
        items:    typeof data.items === "number" ? data.items : 0,
        dateIso:  data.dateIso  || "",
        date:     data.date     || "",
        ts:       data.ts       || "",
        __fromLabel: false,
        __recovered: true,
      };
      changed = true;
    });
    if (changed) localStorage.setItem(PRESERVED_KEY, JSON.stringify(preserved));
    localStorage.setItem("ims_orphan_migration_v1", "1");
  } catch (e) {}
})();

// Turn a label (คิวฉลาก) into an order-shaped row so the shop's real shipments
// show up on the tracking page. OUTBOUND is empty for this shop — labels ARE the
// shipments. Tracking/carrier saved by the slip scanner live on the label.
function labelToOrder(l) {
  const id = orderIdForLabel(l);
  // Bangkok calendar date, not a raw UTC slice (a label made 00:00–06:59 Bangkok
  // would otherwise be filed under yesterday, disagreeing with the labels queue).
  const dateIso = (typeof bangkokDateOf === "function") ? bangkokDateOf(l.created_at) : (l.created_at || "").slice(0, 10);
  return {
    id,
    channel: "ฉลาก",
    customer: (l.recipient && l.recipient.name) || "ไม่ระบุชื่อ",
    phone: (l.recipient && l.recipient.phone) || "",
    status: l.tracking ? "shipped" : "packed",
    carrier: l.carrier || "",
    tracking: l.tracking || "",
    items: (l.items || []).length,
    dateIso,
    date: dateIso ? isoToThai(dateIso) : "",
    ts: "",
    __fromLabel: true,
  };
}

// Thai phone -> "national significant number" for format-agnostic matching:
// strip non-digits, drop the +66 country code and any leading zero, so a stored
// "+66 81 552 0917" and a typed "081-552-0917" compare equal.
function phoneNSN(s) {
  let d = String(s || "").replace(/\D/g, "");
  if (d.startsWith("66")) d = d.slice(2);
  return d.replace(/^0+/, "");
}

// Orders made from an attached label have no real name ("ดูใบปะหน้า"); once the
// marketplace number has been read off that label, show it instead.
const LABEL_PLACEHOLDER_NAMES = ["ดูใบปะหน้า", "ลูกค้า", ""];
function orderCustomerText(o) {
  const name = String((o && o.customer) || "").trim();
  if (o && o.platformOrderNo && LABEL_PLACEHOLDER_NAMES.includes(name)) return (o.platform ? o.platform + " " : "") + o.platformOrderNo;
  return name;
}

// Does an order match a customer's free-text query (phone / name / tracking / id)?
// Phone is matched format-agnostically; name matches as a full substring OR when
// every typed word appears in the stored name (handles reversed order, titles,
// and extra spaces). Shared by the customer lookup; mirrored in the track-lookup
// Edge Function so anon customers get identical results.
function orderMatchesQuery(o, raw) {
  const ql = String(raw || "").trim().toLowerCase();
  if (ql.length < 3) return false;
  const digits = ql.replace(/\D/g, "");
  if (digits.length >= 4) {
    const stored = String(o.phone || "").replace(/\D/g, "");
    if (stored.includes(digits)) return true;
    const ns = phoneNSN(stored), nq = phoneNSN(digits);
    if (ns && nq && ns.includes(nq)) return true;
  }
  const name = String(o.customer || "").toLowerCase().replace(/\s+/g, " ");
  if (name.includes(ql)) return true;
  const toks = ql.split(/\s+/).filter(t => t.length >= 2);
  if (toks.length && toks.every(t => name.includes(t))) return true;
  if (ql.length >= 4) {
    if (String(o.tracking || "").toLowerCase().includes(ql)) return true;
    if (String(o.id || "").toLowerCase().includes(ql)) return true;
  }
  return false;
}

/* Synchronous merged order list (labels-as-shipments + preserved + DB-cache,
   with overrides applied) for non-hook callers like badge counts. Mirrors
   useOrders' merge exactly: loadOrders() reads the same orders-table rows that
   useOrders fetches asynchronously (window._DB_ORDERS cache), so sync consumers
   (badges, search, notifications) see the same set as Tracking/MOutbound. */
/* A sale (mobile ตัดสต็อก, ขาย + จัดส่ง on both forks) writes an `orders` row AND
   a label under the same id, and the label copy wins the dedupe below. The label
   alone said "packed" and had no lineItems, so those orders never reached the
   pack queue and lost the shelf each line was debited from. Fold the row's
   detail into the label copy: lineItems (with .loc / .ch) always; the row's
   status only for orders minted from ORDER_ROW_STATUS_SINCE on, so years of old
   sales already shown as พร้อมส่ง don't all drop back into รอแพ็ค. A tracking
   number on the label still means shipped. */
const ORDER_ROW_STATUS_SINCE = Date.parse("2026-10-13T00:00:00+07:00");
function _orderIdTime(id) {
  const m = /^SO-([0-9A-Z]+)[0-9A-Z]{2}$/.exec(String(id || ""));
  const t = m ? parseInt(m[1], 36) : NaN;
  return Number.isFinite(t) ? t : 0;
}
function _labelOrderWithRow(lo, row) {
  if (!row) return lo;
  const out = { ...lo };
  ["lineItems", "deductions", "isBundle", "bundleName", "shipTo", "codAmount", "note"].forEach(k => {
    if (row[k] !== undefined && row[k] !== null && row[k] !== "") out[k] = row[k];
  });
  if (!lo.tracking && row.status && _orderIdTime(row.id) >= ORDER_ROW_STATUS_SINCE) out.status = row.status;
  return out;
}
function _labelOrders(rows) {
  const byId = {};
  (rows || []).forEach(r => { if (r && r.id) byId[r.id] = r; });
  return (typeof loadLabels === "function" ? loadLabels() : []).map(l => {
    const lo = labelToOrder(l);
    return _labelOrderWithRow(lo, byId[lo.id]);
  });
}

function buildOrders() {
  const overrides = loadOrderOverrides();
  const out = [];
  const seen = new Set();
  const rows = (typeof loadOrders === "function" ? loadOrders() : []);
  const sources = [
    OUTBOUND,
    _labelOrders(rows),
    loadPreservedOrders(),
    rows,
  ];
  for (const src of sources) {
    for (const o of src) {
      if (seen.has(o.id)) continue;
      seen.add(o.id);
      out.push({ ...o, ...(overrides[o.id] || {}) });
    }
  }
  return out.filter(o => !o.deleted);
}

function useOrders() {
  const [overrides, setO] = useStateTrk(() => loadOrderOverrides());
  const [labelsTick, bumpLabels] = useStateTrk(0);
  const [dbOrders, setDbOrders] = useStateTrk(null); // orders synced to Supabase (e.g. preserved on another device)
  const dbTimer = useRefTrk(null);

  // Load the Supabase orders table so preserved/recovered shipments synced from
  // ANY device show up here too — local labels + localStorage alone miss them.
  // Debounced: a slip scan can fire many ims-orders-change events in a row
  // (one per parcel) — coalesce them into a single fetch.
  const reloadDbOrders = () => {
    if (typeof dbLoadOrders !== "function") return;
    if (dbTimer.current) clearTimeout(dbTimer.current);
    dbTimer.current = setTimeout(() => {
      dbLoadOrders().then(rows => { if (Array.isArray(rows)) setDbOrders(rows); }).catch(() => {});
    }, 250);
  };

  useEffectTrk(() => {
    const lh = () => bumpLabels(v => v + 1);
    const oh = () => { setO(loadOrderOverrides()); reloadDbOrders(); };
    window.addEventListener("ims-orders-change", oh);
    window.addEventListener("ims-labels-change", lh);
    // Push any local preserved orders up to Supabase, then pull the merged set down.
    if (typeof syncPreservedOrdersToDb === "function") syncPreservedOrdersToDb();
    reloadDbOrders();
    return () => {
      window.removeEventListener("ims-orders-change", oh);
      window.removeEventListener("ims-labels-change", lh);
      if (dbTimer.current) clearTimeout(dbTimer.current);
    };
  }, []);

  // Merge OUTBOUND + label-derived + preserved + remote orders, deduped by id with
  // user overrides applied. Memoized so typing in the tracking filter (which lives
  // in the same component) doesn't re-parse localStorage on every keystroke.
  return useMemoTrk(() => {
    const out = [];
    const seen = new Set();
    const sources = [
      OUTBOUND,
      _labelOrders(dbOrders || (typeof loadOrders === "function" ? loadOrders() : [])),
      loadPreservedOrders(),
      dbOrders || [],
    ];
    for (const src of sources) {
      for (const o of src) {
        if (seen.has(o.id)) continue;
        seen.add(o.id);
        out.push({ ...o, ...(overrides[o.id] || {}) });
      }
    }
    return out.filter(o => !o.deleted);
  }, [overrides, labelsTick, dbOrders]);
}

/* Status pipeline order */
const TRACK_STAGES = [
  { id: "picking",   label: "กำลังจัดเตรียม", icon: Icons.Box },
  { id: "packed",    label: "พร้อมส่ง",       icon: Icons.Pkg },
  { id: "shipped",   label: "ส่งให้ขนส่ง",     icon: Icons.Truck },
  { id: "delivered", label: "ถึงปลายทาง",     icon: Icons.Door }
];

const stageIndex = (status) => TRACK_STAGES.findIndex(s => s.id === status);

/* Build + download a CSV of order rows. UTF-8 BOM so Excel reads Thai correctly;
   every field quoted with embedded quotes doubled so commas/newlines are safe. */
function exportOrdersCsv(rows, filename) {
  const stageLabel = (s) => (TRACK_STAGES.find(t => t.id === s) || {}).label || s || "";
  const headers = ["เลขออร์เดอร์", "ลูกค้า", "เบอร์โทร", "ช่องทาง", "จำนวน", "ขนส่ง", "เลขพัสดุ", "สถานะ", "วันที่"];
  const esc = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
  const lines = [headers.map(esc).join(",")];
  rows.forEach(o => {
    lines.push([o.id, o.customer, o.phone, o.channel, o.items, o.carrier, o.tracking, stageLabel(o.status), o.date || o.dateIso]
      .map(esc).join(","));
  });
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

/* ============ ADMIN: Tracking page ============ */

function TrackingPage({ pushToast, store, focus }) {
  const orders = useOrders();
  const [q, setQ] = useStateTrk("");
  const [statusFilter, setStatusFilter] = useStateTrk("all");
  const [shareOpen, setShareOpen] = useStateTrk(false);
  const [edit, setEdit] = useStateTrk(null);
  const [selected, setSelected] = useStateTrk({});
  const [bulkMenu, setBulkMenu] = useStateTrk(null);
  const [bulkConfirm, setBulkConfirm] = useStateTrk(null);
  const [slipOpen, setSlipOpen] = useStateTrk(false);
  const [sortDir, setSortDir] = useStateTrk("desc"); // วันที่: desc = ใหม่สุดก่อน

  /* Arrived here from the global search / notifications with one order id
     (goTo("tracking", { orderId })) → open that order's drawer. This is the only
     per-order detail view in the desktop app, which is why order hits route here.
     The nonce is remembered so a re-render (orders refresh on every labels/DB
     event) can't re-open the drawer after the user closed it, while a later
     arrival of the order — the list loads async — still opens it once. */
  const focusDoneRef = useRefTrk(null);
  useEffectTrk(() => {
    if (!focus || !focus.orderId || focusDoneRef.current === focus.n) return;
    const hit = orders.find(o => o.id === focus.orderId);
    if (hit) {
      focusDoneRef.current = focus.n;
      setQ("");
      setStatusFilter("all");
      setEdit(hit);
      return;
    }
    /* Not in THIS screen's list. The search overlay reads the synchronous
       orders cache (buildOrders), while this page's useOrders only counts
       orders-table rows once dbLoadOrders() succeeds — so a failed/pending
       fetch makes a hit clickable here but unfindable. Never fall through
       silently (that is the bug being fixed): search for the id so the user
       sees the query and the table's honest "not found" state. The nonce is
       NOT stamped, so the drawer still opens if the rows arrive later. */
    setStatusFilter("all");
    setQ(focus.orderId);
  }, [focus && focus.n, orders]);

  // Read order no. + tracking off attached labels that haven't been read yet.
  useEffectTrk(() => {
    if (typeof backfillLabelCodes !== "function") return;
    backfillLabelCodes(orders).then(n => { if (n) pushToast(`อ่านเลขคำสั่งซื้อจากใบปะหน้าแล้ว ${n} ออร์เดอร์`); }).catch(() => {});
  }, [orders.length]);
  const shipOne = (o) => {
    setOrderField(o.id, { status: "shipped", shippedAt: new Date().toISOString() });
    pushToast(`${o.platformOrderNo || o.id} — ส่งให้ขนส่งแล้ว`);
  };

  const filtered = orders.filter(o => {
    if (statusFilter !== "all" && o.status !== statusFilter) return false;
    if (q) {
      const ql = q.toLowerCase();
      const match = (o.id + " " + o.customer + " " + o.phone + " " + o.tracking + " " + o.carrier + " " + (o.platformOrderNo || "")).toLowerCase().includes(ql);
      if (!match) return false;
    }
    return true;
  });

  // Sort by date/time. Orders with no date sort to the bottom (desc) / top (asc).
  const sorted = [...filtered].sort((a, b) => {
    const ka = (a.dateIso || "") + " " + (a.ts || "");
    const kb = (b.dateIso || "") + " " + (b.ts || "");
    if (ka === kb) return 0;
    if (ka < kb) return sortDir === "asc" ? -1 : 1;
    return sortDir === "asc" ? 1 : -1;
  });
  const toggleSort = () => setSortDir(d => d === "asc" ? "desc" : "asc");

  const filteredIds = filtered.map(o => o.id);
  const selectedIds = Object.keys(selected).filter(k => selected[k]);
  const selectedCount = selectedIds.length;
  const allFilteredSelected = filteredIds.length > 0 && filteredIds.every(id => selected[id]);
  const someFilteredSelected = !allFilteredSelected && filteredIds.some(id => selected[id]);

  const toggleOne = (id) => setSelected(s => {
    const n = { ...s };
    if (n[id]) delete n[id]; else n[id] = true;
    return n;
  });
  const toggleAll = () => {
    if (allFilteredSelected) {
      setSelected(s => { const n = { ...s }; filteredIds.forEach(id => delete n[id]); return n; });
    } else {
      setSelected(s => { const n = { ...s }; filteredIds.forEach(id => { n[id] = true; }); return n; });
    }
  };
  const clearSelection = () => { setSelected({}); setBulkMenu(null); };

  const bulkStatus = (status) => {
    const stageLabel = TRACK_STAGES.find(s => s.id === status)?.label || status;
    setBulkConfirm({
      title: "ยืนยันการแก้ไขสถานะ",
      description: `อัปเดตสถานะของ ${selectedCount} ออร์เดอร์เป็น \"${stageLabel}\"`,
      count: selectedCount,
      changes: [{ label: "สถานะ", from: "หลายสถานะ", to: stageLabel }],
      action: "อัปเดต",
      onConfirm: () => {
        selectedIds.forEach(id => setOrderField(id, { status }));
        recordChange({
          entity: "order", action: "bulk-update",
          summary: `เปลี่ยนสถานะ ${selectedCount} ออร์เดอร์เป็น ยลยสถานะ: ${stageLabel}`,
          count: selectedCount,
          changes: [{ label: "สถานะใหม่", to: stageLabel }],
          note: `ออร์เดอร์: ${selectedIds.join(", ")}`
        });
        pushToast(`อัปเดตสถานะ ${selectedCount} ออร์เดอร์`);
        setBulkConfirm(null);
        clearSelection();
      }
    });
  };
  const bulkCarrier = (carrier) => {
    setBulkConfirm({
      title: "ยืนยันการเปลี่ยนขนส่ง",
      description: `เปลี่ยนขนส่งของ ${selectedCount} ออร์เดอร์`,
      count: selectedCount,
      changes: [{ label: "ขนส่ง", from: "หลายราย", to: carrier }],
      action: "อัปเดต",
      onConfirm: () => {
        selectedIds.forEach(id => setOrderField(id, { carrier }));
        recordChange({
          entity: "order", action: "bulk-update",
          summary: `เปลี่ยนขนส่ง ${selectedCount} ออร์เดอร์เป็น ${carrier}`,
          count: selectedCount,
          changes: [{ label: "ขนส่งใหม่", to: carrier }],
          note: `ออร์เดอร์: ${selectedIds.join(", ")}`
        });
        pushToast(`เปลี่ยนขนส่ง ${selectedCount} ออร์เดอร์`);
        setBulkConfirm(null);
        clearSelection();
      }
    });
  };
  const bulkDelete = () => {
    setBulkConfirm({
      title: "ยืนยันการลบออร์เดอร์",
      description: `ลบ ${selectedCount} ออร์เดอร์ออกจากระบบติดตาม — จะหายจากตารางและหน้าลูกค้า`,
      count: selectedCount,
      action: "ลบออร์เดอร์",
      danger: true,
      onConfirm: async () => {
        const res = await deleteOrdersFromDb(selectedIds);
        if (res.blocked) {
          pushToast("ลบไม่ได้ — เฉพาะแอดมิน/ผู้จัดการเท่านั้น");
          setBulkConfirm(null);
          return;
        }
        // Tombstone too, so other devices hide it instantly via the synced
        // order_overrides even before the labels/orders deletes reach them.
        selectedIds.forEach(id => setOrderField(id, { deleted: true }));
        recordChange({
          entity: "order", action: "bulk-delete",
          summary: `ลบ ${selectedCount} ออร์เดอร์จากระบบ`,
          count: selectedCount,
          note: `ออร์เดอร์: ${selectedIds.join(", ")}`
        });
        pushToast((res && res.ok === false && res.failedIds && res.failedIds.length)
          ? `ลบแล้ว — ${res.failedIds.length} รายการจะลบให้เสร็จเมื่อกลับมาออนไลน์`
          : `ลบ ${selectedCount} ออร์เดอร์แล้ว`);
        setBulkConfirm(null);
        clearSelection();
      }
    });
  };

  const counts = {
    total: orders.length,
    waiting: orders.filter(o => !o.tracking || o.tracking === "").length,
    shipped: orders.filter(o => o.status === "shipped" || o.status === "delivered").length,
    delivered: orders.filter(o => o.status === "delivered").length
  };

  return (
    <div className="stack" style={{ gap: 24 }}>
      <div className="page-head">
        <div>
          <h1 className="page-title">ติดตามพัสดุ</h1>
          <div className="page-sub">ระบุเลขพัสดุและขนส่งของออร์เดอร์ที่จัดส่ง ลูกค้าใช้ลิงก์เดียวกันค้นหาเองได้</div>
        </div>
        <div className="row">
          {canDo("exportData") && <button className="btn" onClick={() => {
            if (!sorted.length) { pushToast("ไม่มีออร์เดอร์ให้ส่งออก"); return; }
            exportOrdersCsv(sorted, `tracking-${TODAY_ISO}.csv`);
            pushToast(`ส่งออก ${sorted.length} ออร์เดอร์`);
          }}><Icons.Pkg size={14}/> ส่งออก CSV</button>}
          {typeof openPackChecklist === "function" && (() => {
            // Only ticked rows the current filter still shows — the count must match the sheet.
            const picked = sorted.filter(o => selected[o.id]);
            return <button className="btn" onClick={() => openPackChecklist(picked.length ? picked : sorted, pushToast)}>
              <Icons.Print size={14}/> {picked.length ? `พิมพ์ใบรายการ (${picked.length})` : `พิมพ์ใบรายการทั้งหมด (${sorted.length})`}
            </button>;
          })()}
          <button className="btn btn-primary" onClick={() => setSlipOpen(true)}><Icons.Camera size={14}/> สแกนสลิป</button>
          <button className="btn btn-accent" onClick={() => setShareOpen(true)}><Icons.Copy size={14}/> ลิงก์ค้นหาของลูกค้า</button>
        </div>
      </div>

      <div className="grid-3">
        <SmallStat label="ออร์เดอร์ทั้งหมด" value={counts.total} tone="info" hint="ในระบบติดตาม"/>
        <SmallStat label="รอใส่เลขพัสดุ" value={counts.waiting} tone={counts.waiting > 0 ? "warning" : "success"} hint={counts.waiting > 0 ? "ต้องเพิ่มเลขพัสดุ" : "ครบถ้วน"}/>
        <SmallStat label="ส่งให้ขนส่งแล้ว" value={counts.shipped} tone="success" hint={`ถึงปลายทาง ${counts.delivered} ออร์เดอร์`}/>
      </div>

      <div className="card" style={{ padding: 14 }}>
        <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
          <div className="search" style={{ width: 380 }}>
            <Icons.Search size={14}/>
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="ค้นหาออร์เดอร์ ลูกค้า โทรศัพท์ เลขพัสดุ"/>
            {q && <Icons.X size={13} style={{ cursor: "pointer", color: "var(--muted)" }} onClick={() => setQ("")}/>}
          </div>
          <div className="seg">
            <button className={statusFilter === "all" ? "on" : ""} onClick={() => setStatusFilter("all")}>ทุกสถานะ</button>
            {TRACK_STAGES.map(s => (
              <button key={s.id} className={statusFilter === s.id ? "on" : ""} onClick={() => setStatusFilter(s.id)}>{s.label}</button>
            ))}
          </div>
        </div>
      </div>

      {/* Bulk action bar */}
      {selectedCount > 0 && (
        <div style={{
          position: "sticky", top: 70, zIndex: 9,
          background: "var(--fg)", color: "oklch(0.99 0.003 250)",
          padding: "10px 18px",
          borderRadius: 14,
          display: "flex", alignItems: "center", gap: 12,
          boxShadow: "var(--shadow-lg)",
          animation: "modalin 0.18s cubic-bezier(0.2, 0.8, 0.3, 1)"
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ width: 28, height: 28, borderRadius: 999, background: "oklch(0.99 0.003 250)", color: "var(--fg)", display: "grid", placeItems: "center", fontSize: 13, fontWeight: 600 }} className="tnum">{selectedCount}</span>
            <span style={{ fontSize: 13, fontWeight: 500 }}>เลือก {selectedCount} ออร์เดอร์</span>
            <button onClick={clearSelection} style={{ background: "transparent", border: "none", color: "oklch(0.85 0.005 250)", fontSize: 12, cursor: "pointer", textDecoration: "underline" }}>ล้างการเลือก</button>
          </div>
          <div className="spacer"/>
          <div className="row" style={{ gap: 6, position: "relative" }}>
            <BulkBtn icon={<Icons.Truck size={13}/>} label="อัปเดตสถานะ" onClick={() => setBulkMenu(bulkMenu === "status" ? null : "status")}/>
            <BulkBtn icon={<Icons.Tag size={13}/>}   label="เปลี่ยนขนส่ง" onClick={() => setBulkMenu(bulkMenu === "carrier" ? null : "carrier")}/>
            {canDo("exportData") && <BulkBtn icon={<Icons.Pkg size={13}/>}   label="ส่งออก" onClick={() => {
              const rows = sorted.filter(o => selected[o.id]);
              if (!rows.length) return;
              exportOrdersCsv(rows, `tracking-selected-${TODAY_ISO}.csv`);
              pushToast(`ส่งออก ${rows.length} ออร์เดอร์`);
            }}/>}
            {canDeleteData() && <BulkBtn icon={<Icons.Trash size={13}/>} label="ลบ" onClick={bulkDelete} danger/>}

            {bulkMenu === "status" && (
              <BulkPopover onClose={() => setBulkMenu(null)} title="เปลี่ยนสถานะเป็น">
                {TRACK_STAGES.map(s => {
                  const I = s.icon;
                  return (
                    <button key={s.id} className="popover-item" onClick={() => bulkStatus(s.id)}>
                      <I size={13} style={{ color: "var(--muted)" }}/>
                      <span style={{ flex: 1 }}>{s.label}</span>
                    </button>
                  );
                })}
              </BulkPopover>
            )}

            {bulkMenu === "carrier" && (
              <BulkPopover onClose={() => setBulkMenu(null)} title="เปลี่ยนขนส่งเป็น">
                {CARRIERS.map(c => (
                  <button key={c.id} className="popover-item" onClick={() => bulkCarrier(c.name)}>
                    <CarrierMark carrier={c.name} size={16}/>
                    <span style={{ flex: 1 }}>{c.name}</span>
                  </button>
                ))}
              </BulkPopover>
            )}
          </div>
        </div>
      )}

      <div className="card card-tight">
        <table className="t">
          <thead><tr>
            <th style={{ width: 36 }}>
              <span
                className={"check" + (allFilteredSelected || someFilteredSelected ? " on" : "")}
                onClick={toggleAll}
                style={someFilteredSelected && !allFilteredSelected ? { background: "var(--accent-soft)", borderColor: "var(--accent)" } : {}}
              />
            </th>
            <th>ออร์เดอร์</th>
            <th>ลูกค้า</th>
            <th>ขนส่ง</th>
            <th>เลขพัสดุ</th>
            <th>สถานะ</th>
            <th onClick={toggleSort} style={{ cursor: "pointer", userSelect: "none", whiteSpace: "nowrap" }} title="คลิกเพื่อสลับลำดับวันที่">
              วันที่ <span style={{ color: "var(--accent)" }}>{sortDir === "asc" ? "↑" : "↓"}</span>
            </th>
            <th style={{ width: 1 }}/>
          </tr></thead>
          <tbody>
            {sorted.map(o => {
              const carrierMeta = carrierMetaFor(o.carrier);
              const idx = stageIndex(o.status);
              const stageLabel = TRACK_STAGES[idx]?.label || o.status;
              const isSelected = !!selected[o.id];
              return (
                <tr key={o.id} style={{ cursor: "pointer", background: isSelected ? "var(--accent-soft)" : undefined }}>
                  <td onClick={(e) => { e.stopPropagation(); toggleOne(o.id); }}>
                    <span className={"check" + (isSelected ? " on" : "")}/>
                  </td>
                  <td className="t-mono" style={{ color: "var(--fg)", fontWeight: 500 }} onClick={() => setEdit(o)}>
                    {o.id}
                    {o.platformOrderNo && orderCustomerText(o) === o.customer && <div style={{ fontSize: 11, color: "var(--muted)", fontWeight: 400, marginTop: 2 }}>{o.platform || "คำสั่งซื้อ"} {o.platformOrderNo}</div>}
                  </td>
                  <td onClick={() => setEdit(o)}>
                    <div style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 6 }}>{o.platform && <ChannelMark channel={o.platform} size={18}/>}<span>{orderCustomerText(o)}</span></div>
                    <div className="mono" style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>{o.phone}</div>
                  </td>
                  <td onClick={() => setEdit(o)}>
                    {o.carrier ? (
                      <CarrierMark carrier={o.carrier} label/>
                    ) : <span style={{ color: "var(--faint)", fontSize: 12 }}>—</span>}
                  </td>
                  <td onClick={() => setEdit(o)}>
                    {o.tracking ? (
                      <span className="mono" style={{ fontSize: 12, color: "var(--fg)", fontWeight: 500 }}>{o.tracking}</span>
                    ) : (
                      <span className="badge badge-warning"><span className="dot"/>ยังไม่ได้ระบุ</span>
                    )}
                  </td>
                  <td onClick={() => setEdit(o)}>
                    <span className={"badge " + (idx === 3 ? "badge-success" : idx === 2 ? "badge-info" : idx === 1 ? "badge-info" : "badge-warning")}>
                      <span className="dot"/>{stageLabel}
                    </span>
                  </td>
                  <td style={{ fontSize: 12, color: "var(--muted)" }} onClick={() => setEdit(o)}>{o.date} {o.ts}</td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    {(o.status === "picking" || o.status === "packed") && canDo("sell") && (
                      <button className="btn btn-sm" title="ส่งให้ขนส่งแล้ว" onClick={(e) => { e.stopPropagation(); shipOne(o); }} style={{ marginRight: 6 }}>
                        <Icons.Truck size={13}/> ส่งแล้ว
                      </button>
                    )}
                    {typeof openPackChecklist === "function" && <Icons.Print size={14} style={{ color: "var(--muted)", cursor: "pointer", verticalAlign: "middle", marginRight: 10 }} onClick={(e) => { e.stopPropagation(); openPackChecklist([o], pushToast); }} aria-label="ใบรายการสินค้า"/>}
                    <Icons.Edit size={14} style={{ color: "var(--muted)", cursor: "pointer", verticalAlign: "middle" }} onClick={() => setEdit(o)}/>
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr><td colSpan="8" style={{ textAlign: "center", padding: 48, color: "var(--muted)", fontSize: 13 }}>
                ไม่พบออร์เดอร์
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="card" style={{ padding: 16, display: "flex", gap: 14, alignItems: "flex-start" }}>
        <div style={{ width: 36, height: 36, borderRadius: 10, background: "var(--info-soft)", color: "var(--info)", display: "grid", placeItems: "center", flexShrink: 0 }}>
          <Icons.Help size={18}/>
        </div>
        <div style={{ fontSize: 12, color: "var(--fg-2)", lineHeight: 1.5 }}>
          <div style={{ fontWeight: 600, color: "var(--fg)", fontSize: 13, marginBottom: 4 }}>วิธีให้ลูกค้าใช้งาน</div>
          ส่งลิงก์ <strong style={{ color: "var(--accent)" }}>ค้นหาของลูกค้า</strong> ไปทาง LINE, SMS หรือแนบในอีเมลยืนยันคำสั่งซื้อ ลูกค้าใส่เบอร์โทรเต็มหรือเลขพัสดุเพื่อดูสถานะพัสดุของตัวเองได้โดยไม่ต้องเข้าสู่ระบบ
        </div>
      </div>

      {edit && <OrderEditDrawer order={edit} onClose={() => setEdit(null)} pushToast={pushToast}/>}
      {shareOpen && <ShareLinkModal store={store} onClose={() => setShareOpen(false)} pushToast={pushToast}/>}
      {slipOpen && <SlipScanModal onClose={() => setSlipOpen(false)} pushToast={pushToast}/>}
      <ConfirmDialog open={!!bulkConfirm} {...(bulkConfirm || {})} onCancel={() => setBulkConfirm(null)}/>
    </div>
  );
}

function BulkBtn({ icon, label, onClick, danger }) {
  return (
    <button
      onClick={onClick}
      style={{
        display: "inline-flex", alignItems: "center", gap: 6,
        padding: "6px 10px",
        background: danger ? "oklch(0.42 0.16 25)" : "oklch(0.3 0.01 250)",
        color: "oklch(0.99 0.003 250)",
        border: "none",
        borderRadius: 8,
        fontSize: 12, fontWeight: 500,
        cursor: "pointer",
        fontFamily: "inherit"
      }}
    >
      {icon} {label}
    </button>
  );
}

function BulkPopover({ title, onClose, children }) {
  const ref = useRefTrk(null);
  useEffectTrk(() => {
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
    setTimeout(() => document.addEventListener("mousedown", h), 0);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  return (
    <div ref={ref} style={{
      position: "absolute",
      top: "calc(100% + 8px)",
      right: 0,
      background: "var(--surface)",
      color: "var(--fg)",
      border: "1px solid var(--border)",
      borderRadius: 12,
      boxShadow: "var(--shadow-lg)",
      padding: 6,
      minWidth: 220,
      zIndex: 30,
      animation: "modalin 0.14s ease-out"
    }}>
      <div style={{ padding: "6px 10px 4px", fontSize: 11, color: "var(--muted)", fontWeight: 500 }}>{title}</div>
      {children}
    </div>
  );
}

/* ============ ORDER EDIT DRAWER (tracking + carrier) ============ */

function OrderEditDrawer({ order, onClose, pushToast }) {
  const [customer, setCustomer] = useStateTrk(order.customer || "");
  const [phone, setPhone] = useStateTrk(order.phone || "");
  const [channel, setChannel] = useStateTrk(order.channel || "");
  const [items, setItems] = useStateTrk(order.items != null ? String(order.items) : "");
  const [dateIso, setDateIso] = useStateTrk(order.dateIso || "");
  const [ts, setTs] = useStateTrk(order.ts || "");
  const [carrier, setCarrier] = useStateTrk(order.carrier || "");
  const [tracking, setTracking] = useStateTrk(order.tracking || "");
  const [status, setStatus] = useStateTrk(order.status);
  const [confirmOpen, setConfirmOpen] = useStateTrk(false);

  const STATUS_LABEL = Object.fromEntries(TRACK_STAGES.map(s => [s.id, s.label]));
  const itemsNum = parseInt(items) || 0;
  const changes = [
    customer !== (order.customer || "") && { label: "ชื่อลูกค้า / ผู้รับ", from: order.customer || "—", to: customer || "—" },
    phone !== (order.phone || "") && { label: "เบอร์โทร", from: order.phone || "—", to: phone || "—" },
    channel !== (order.channel || "") && { label: "ช่องทาง", from: order.channel || "—", to: channel || "—" },
    itemsNum !== (order.items || 0) && { label: "จำนวนรายการ", from: String(order.items || 0), to: String(itemsNum) },
    dateIso !== (order.dateIso || "") && { label: "วันที่", from: order.dateIso ? isoToThai(order.dateIso) : "—", to: dateIso ? isoToThai(dateIso) : "—" },
    ts !== (order.ts || "") && { label: "เวลา", from: order.ts || "—", to: ts || "—" },
    carrier !== (order.carrier || "") && { label: "ผู้ให้บริการขนส่ง", from: order.carrier || "", to: carrier || "—" },
    tracking !== (order.tracking || "") && { label: "เลขพัสดุ", from: order.tracking || "", to: tracking || "—" },
    status !== order.status && { label: "สถานะการจัดส่ง", from: STATUS_LABEL[order.status], to: STATUS_LABEL[status] }
  ].filter(Boolean);

  const requestSave = () => {
    if (changes.length === 0) { onClose(); return; }
    setConfirmOpen(true);
  };

  const doSave = () => {
    saveOrderEdit(order, { customer, phone, channel, items: itemsNum, dateIso, ts, carrier, tracking, status });
    recordChange({
      entity: "order",
      entityId: order.id,
      action: "update",
      summary: `แก้ไขข้อมูลออร์เดอร์ ${order.id}`,
      changes
    });
    pushToast(`อัปเดต ${order.id} แล้ว`);
    setConfirmOpen(false);
    onClose();
  };

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose}/>
      <div className="drawer">
        <div className="drawer-head">
          <div>
            <div className="eyebrow">แก้ไขข้อมูลจัดส่ง</div>
            <div className="mono" style={{ fontSize: 16, fontWeight: 600, marginTop: 2 }}>{order.id}</div>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}><Icons.X/></button>
        </div>
        <div className="drawer-body">
          <OrderChangeBanner orderId={order.id}/>
          <div className="eyebrow" style={{ marginBottom: 8 }}>ข้อมูลลูกค้า / ออร์เดอร์</div>
          <div className="stack" style={{ gap: 10, marginBottom: 18 }}>
            <div className="field">
              <label>ชื่อลูกค้า / ผู้รับ</label>
              <input className="input" value={customer} onChange={e => setCustomer(e.target.value)} placeholder="ชื่อผู้รับ"/>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div className="field">
                <label>เบอร์โทร</label>
                <input className="input" value={phone} onChange={e => setPhone(e.target.value)} placeholder="08xxxxxxxx" style={{ fontFamily: "IBM Plex Mono, monospace" }}/>
              </div>
              <div className="field">
                <label>ช่องทาง</label>
                <input className="input" value={channel} onChange={e => setChannel(e.target.value)} placeholder="เช่น ฉลาก, Shopee" list="trk-channels"/>
                <datalist id="trk-channels">{(typeof CHANNELS !== "undefined" ? CHANNELS : []).map(c => <option key={c.id || c.name} value={c.name}/>)}</datalist>
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
              <div className="field">
                <label>จำนวนรายการ</label>
                <input className="input" type="number" min="0" value={items} onChange={e => setItems(e.target.value)} placeholder="0"/>
              </div>
              <div className="field">
                <label>วันที่</label>
                <input className="input" type="date" value={dateIso} onChange={e => setDateIso(e.target.value)}/>
              </div>
              <div className="field">
                <label>เวลา</label>
                <input className="input" type="time" value={ts} onChange={e => setTs(e.target.value)}/>
              </div>
            </div>
          </div>

          <div className="eyebrow" style={{ marginBottom: 8 }}>ขนส่ง</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginBottom: 18 }}>
            {CARRIERS.map(c => (
              <button
                key={c.id}
                onClick={() => setCarrier(c.name)}
                className="btn"
                style={{
                  justifyContent: "flex-start",
                  padding: "10px 12px",
                  background: carrier === c.name ? "var(--accent-soft)" : "var(--surface)",
                  borderColor: carrier === c.name ? "var(--accent)" : "var(--border)"
                }}
              >
                <CarrierMark carrier={c.name} size={18}/>
                <span style={{ fontSize: 12, fontWeight: 500 }}>{c.name}</span>
                {carrier === c.name && <Icons.Check size={12} style={{ marginLeft: "auto", color: "var(--accent)" }}/>}
              </button>
            ))}
          </div>

          <div className="field" style={{ marginBottom: 18 }}>
            <label>เลขพัสดุ / Tracking Number</label>
            <input
              className="input"
              value={tracking}
              onChange={e => setTracking(e.target.value)}
              placeholder="เช่น TH8842919012"
              style={{ fontFamily: "IBM Plex Mono, monospace", fontSize: 14, letterSpacing: "0.04em" }}
            />
            <span className="hint">รหัสที่ขนส่งให้สำหรับติดตามพัสดุ</span>
          </div>

          <div className="eyebrow" style={{ marginBottom: 8 }}>สถานะการจัดส่ง</div>
          <div className="stack" style={{ gap: 6 }}>
            {TRACK_STAGES.map((s, i) => {
              const I = s.icon;
              const isCurrent = s.id === status;
              return (
                <div
                  key={s.id}
                  onClick={() => setStatus(s.id)}
                  style={{
                    padding: 12,
                    background: isCurrent ? "var(--accent-soft)" : "var(--surface-2)",
                    border: "1px solid " + (isCurrent ? "var(--accent)" : "var(--border)"),
                    borderRadius: 10,
                    cursor: "pointer",
                    display: "flex", alignItems: "center", gap: 10
                  }}
                >
                  <span className={"check" + (isCurrent ? " on" : "")}/>
                  <div style={{ width: 28, height: 28, borderRadius: 8, background: "var(--surface)", display: "grid", placeItems: "center", color: isCurrent ? "var(--accent)" : "var(--muted)" }}>
                    <I size={14}/>
                  </div>
                  <span style={{ fontSize: 13, fontWeight: 500 }}>{s.label}</span>
                  <span style={{ fontSize: 11, color: "var(--muted)", marginLeft: "auto" }}>ขั้นที่ {i + 1}</span>
                </div>
              );
            })}
          </div>

          {tracking && carrier && (
            <div style={{ marginTop: 18, padding: 12, background: "var(--success-soft)", color: "var(--success)", borderRadius: 10, fontSize: 12 }}>
              <div className="row" style={{ gap: 8 }}>
                <Icons.Check size={14}/>
                <span><strong>พร้อมแชร์ให้ลูกค้า</strong> — ลูกค้าค้นหาด้วยเบอร์ <span className="mono" style={{ color: "var(--fg)" }}>{phone || order.phone}</span> จะเห็นเลข <span className="mono" style={{ color: "var(--fg)" }}>{tracking}</span></span>
              </div>
            </div>
          )}

          {typeof OrderHistory === "function" && (
            <>
              <div className="eyebrow" style={{ margin: "22px 0 8px" }}>ประวัติออร์เดอร์ / งานที่สั่ง</div>
              <OrderHistory order={order}/>
            </>
          )}
        </div>
        <div className="drawer-foot">
          <button className="btn" onClick={onClose}>ยกเลิก</button>
          <button className="btn btn-primary" onClick={requestSave} disabled={changes.length === 0} style={changes.length === 0 ? { opacity: 0.5, cursor: "not-allowed" } : {}}>
            <Icons.Check size={14}/> บันทึก{changes.length > 0 ? ` (${changes.length} เปลี่ยน)` : ""}
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={confirmOpen}
        title="ยืนยันการแก้ไขข้อมูลจัดส่ง"
        description={`การเปลี่ยนแปลงนี้จะมีผลกับออร์เดอร์ ${order.id}`}
        changes={changes}
        action="บันทึก"
        onConfirm={doSave}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}

/* ============ SLIP SCANNER (AI OCR + fuzzy customer match) ============ */

// Downscale a captured photo to a JPEG base64 string (48MP phone photos are far
// bigger than the model needs and slow to upload). Returns base64 + a preview URL.
async function slipFileToBase64(file, maxDim = 2048, quality = 0.92) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  canvas.getContext("2d").drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  return { base64: dataUrl.split(",")[1], dataUrl };
}

// Map a free-text courier name (TH or EN, possibly garbled) onto a known CARRIER.
function slipMatchCarrier(courier) {
  if (!courier) return "";
  const s = courier.toLowerCase();
  const table = [
    { keys: ["flash", "แฟลช"],                              name: "Flash Express" },
    { keys: ["kex", "kerry", "เคอรี", "เคอร์รี"],            name: "KEX" },
    { keys: ["j&t", "jt", "j and t", "เจแอนด์ที", "เจแอนด"], name: "J&T Express" },
    { keys: ["ไปรษณีย", "thai post", "thailand post", "ems"], name: "Thai Post (EMS)" },
    { keys: ["ninja", "นินจา"],                             name: "Ninja Van" },
    { keys: ["shopee", "ช้อปปี้", "spx"],                   name: "Shopee Express" },
    { keys: ["best", "เบสท์"],                              name: "Best Express" },
  ];
  for (const m of table) if (m.keys.some(k => s.includes(k))) return m.name;
  return courier.trim();
}

/* ── Slip ↔ customer matching ──
   The scanner used to accept a match only when the AI echoed a pending label's
   name byte-for-byte, or the slip phone was a raw substring of it, and it only
   looked at the label queue. So a ตัดสต็อก order (no label), a "คุณ"/extra-space
   name, a +66 or masked phone, or a slip whose tracking was already saved (LINE
   bot / a second scan) all fell through to "สร้างลูกค้าใหม่" — a duplicate.
   Matching is now done locally on normalised keys, against labels AND orders. */
const SLIP_TITLE_RE = /^(?:คุณ|นางสาว|นาง|นาย|น\.ส\.?|ด\.ช\.?|ด\.ญ\.?|mrs?\.?|ms\.?|miss)\s*/i;
const SLIP_PLACEHOLDER_NAMES = ["ลูกค้าใหม่", "(ลูกค้าใหม่)", "ไม่ระบุชื่อ"];

// "คุณ สมชาย  ใจดี" and "สมชาย ใจดี" → the same key (titles, spaces, dots dropped).
function slipNameKey(s) {
  let t = String(s || "").toLowerCase().replace(/[\s​]+/g, " ").trim();
  if (SLIP_PLACEHOLDER_NAMES.includes(t)) return "";
  for (let i = 0; i < 3; i++) {
    const n = t.replace(SLIP_TITLE_RE, "").trim();
    if (n === t) break;
    t = n;
  }
  return t.replace(/[\s.]+/g, "");
}

// 3 = same name, 2 = one name contains the other (first name only, nickname
// added), 0 = different. Containment alone is never enough to match.
function slipNameScore(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 3;
  const s = a.length <= b.length ? a : b, l = s === a ? b : a;
  return s.length >= 3 && l.includes(s) ? 2 : 0;
}

// 3 = same number in any format (+66 / dashes / leading 0), 1 = a masked slip
// number ("08x-xxx-5678") whose visible tail matches, 0 = no evidence.
function slipPhoneScore(slipPhone, candPhone) {
  const a = phoneNSN(slipPhone), b = phoneNSN(candPhone);
  if (a.length >= 8 && b.length >= 8) return a === b ? 3 : 0;
  // Tail from the raw digits — phoneNSN would eat a masked "…0000" tail.
  const ra = String(slipPhone || "").replace(/\D/g, ""), rb = String(candPhone || "").replace(/\D/g, "");
  if (ra.length >= 4 && rb.length >= 9 && rb.endsWith(ra.slice(-4))) return 1;
  return 0;
}

// Best unused candidate for one parcel, or null. Accepted at score ≥ 3: same
// name, same phone, or name-contains + masked-phone tail.
function slipPickCandidate(p, cands, used) {
  const keys = [slipNameKey(p.extracted_name_from_slip), slipNameKey(p.matched_customer_name)].filter(Boolean);
  let best = null;
  for (const c of cands) {
    if (used.has(c.key)) continue;
    const ck = slipNameKey(c.name);
    const ns = keys.reduce((m, k) => Math.max(m, slipNameScore(k, ck)), 0);
    const ps = slipPhoneScore(p.customer_phone, c.phone);
    const score = ns + ps;
    if (score >= 3 && (!best || score > best.score)) best = { c, score, ns, ps };
  }
  return best;
}

function slipMatchReason(m) {
  const n = m.ns === 3 ? "ชื่อตรง" : m.ns === 2 ? "ชื่อใกล้เคียง" : "";
  const p = m.ps === 3 ? "เบอร์ตรง" : m.ps === 1 ? "เบอร์ 4 ตัวท้ายตรง" : "";
  return [n, p].filter(Boolean).join(" + ");
}

const slipTrackKey = (s) => String(s || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();

function SlipScanModal({ onClose, pushToast }) {
  // Match targets = every known shipment with a recipient: labels (คิวฉลาก) AND
  // orders that never got a label (desktop ตัดสต็อก writes only an order).
  // `tracking` is the effective one (label, else the order's override).
  const candidates = useMemoTrk(() => {
    const labels = (typeof loadLabels === "function" ? loadLabels() : []) || [];
    const orders = (typeof buildOrders === "function" ? buildOrders() : []) || [];
    const byId = new Map(orders.map(o => [o.id, o]));
    const overrides = (typeof loadOrderOverrides === "function" ? loadOrderOverrides() : {}) || {};
    const digits = (s) => String(s || "").replace(/\D/g, "");
    const usable = (name, phone) => !!(slipNameKey(name) || digits(phone).length >= 9);
    const out = [];
    const seen = new Set();
    for (const l of labels) {
      const rcp = l.recipient || {};
      const oid = orderIdForLabel(l);
      seen.add(oid);
      if (overrides[oid] && overrides[oid].deleted) continue;
      const o = byId.get(oid);
      const name = String(rcp.name || "").trim();
      const phone = digits(rcp.phone || (o && o.phone));
      if (!usable(name, phone)) continue;
      out.push({
        key: "L:" + l.id, kind: "label", id: l.id, orderId: oid, soId: l.soId || "",
        name: name || "ไม่ระบุชื่อ", phone, recipient: rcp,
        tracking: String(l.tracking || (o && o.tracking) || "").trim(),
      });
    }
    for (const o of orders) {
      if (o.__fromLabel || seen.has(o.id)) continue;
      const name = String(o.customer || "").trim();
      const phone = digits(o.phone);
      if (!usable(name, phone)) continue;
      out.push({
        key: "O:" + o.id, kind: "order", id: o.id, orderId: o.id, soId: o.id,
        name: name || "ไม่ระบุชื่อ", phone, recipient: null,
        tracking: String(o.tracking || "").trim(),
      });
    }
    return out;
  }, []);
  // Shipments still waiting for a tracking number — what a parcel should land on.
  const pendingLabels = useMemoTrk(() => candidates.filter(c => !c.tracking), [candidates]);
  const shippedCands = useMemoTrk(() => candidates.filter(c => c.tracking), [candidates]);
  const trackIndex = useMemoTrk(() => {
    const m = new Map();
    for (const c of shippedCands) m.set(slipTrackKey(c.tracking), c);
    return m;
  }, [shippedCands]);

  const [step, setStep] = useStateTrk("capture"); // capture | loading | result | error | done
  const [previews, setPreviews] = useStateTrk([]); // one dataUrl per slip image, in scan order
  const [statusMsg, setStatusMsg] = useStateTrk("");
  const [rows, setRows] = useStateTrk([]); // one row per detected parcel (across every slip)
  const [failed, setFailed] = useStateTrk([]); // [{ name, error }] slips that could not be read
  const [errMsg, setErrMsg] = useStateTrk("");
  const [saved, setSaved] = useStateTrk([]); // summary shown on the success screen
  const fileRef = useRefTrk(null);        // camera (capture)
  const galleryRef = useRefTrk(null);     // import from photo library / files (multiple)
  const busyRef = useRefTrk(false);       // one scan batch at a time
  const SLIP_MAX = 20;

  // Read ONE slip image → its parcels. Throws a user-facing message on failure.
  const readSlip = async (file, session) => {
    const { base64, dataUrl } = await slipFileToBase64(file);
    const res = await fetch(SUPABASE_FUNC_URL + "/extract-slip", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + session.access_token },
      body: JSON.stringify({
        image_base64: base64,
        mime_type: "image/jpeg",
        pending_customers: pendingLabels.filter(l => slipNameKey(l.name)).map(l => ({ name: l.name, phone: l.phone })),
      }),
    });
    let json = {};
    try { json = await res.json(); } catch (_) {}
    if (!res.ok || !json.success) throw new Error(json.error || `เกิดข้อผิดพลาด (${res.status})`);
    return { dataUrl, parcels: Array.isArray(json.parcels) ? json.parcels : [] };
  };

  // Scan one or more slip images, in order, and APPEND their parcels to the
  // rows already on screen (so "เพิ่มสลิป" keeps earlier results + edits).
  const runScan = async (fileList) => {
    if (busyRef.current) return;
    const files = Array.from(fileList || []).filter(f => f && (!f.type || f.type.startsWith("image/")));
    if (!files.length) return;
    const take = files.slice(0, SLIP_MAX);
    if (files.length > SLIP_MAX) pushToast(`เลือกได้ครั้งละ ${SLIP_MAX} รูป — อ่าน ${SLIP_MAX} รูปแรก`);
    busyRef.current = true;
    const hadRows = rows.length > 0;
    setStep("loading");
    setErrMsg("");
    try {
      const { data: { session } } = await authGetSession();
      if (!session) { setErrMsg("กรุณาเข้าสู่ระบบใหม่"); setStep("error"); return; }

      const read = []; // [{ slip, parcels }]
      const bad = [];
      let slipNo = previews.length;
      for (let i = 0; i < take.length; i++) {
        setStatusMsg(take.length > 1 ? `AI กำลังอ่านสลิป ${i + 1}/${take.length}…` : "AI กำลังอ่านสลิป…");
        try {
          const { dataUrl, parcels } = await readSlip(take[i], session);
          setPreviews(ps => ps.concat(dataUrl));
          read.push({ slip: slipNo++, parcels });
        } catch (e) {
          bad.push({ name: take[i].name || `รูปที่ ${i + 1}`, error: e.message || "อ่านสลิปไม่สำเร็จ" });
        }
      }
      if (bad.length) setFailed(f => f.concat(bad));
      if (!read.length && !hadRows) {
        setErrMsg(bad.length === 1 ? bad[0].error : `อ่านไม่สำเร็จทั้ง ${bad.length} รูป — ${bad[0].error}`);
        setStep("error");
        return;
      }

      // Shipments already claimed by rows on screen, and tracking numbers already
      // listed — the same slip photographed twice must not create a second order.
      const used = new Set(rows.filter(r => r.labelId && r.labelId !== "__new__").map(r => r.labelId));
      const listed = new Set(rows.map(r => slipTrackKey(r.tracking)).filter(Boolean));
      const added = [];
      for (const { slip, parcels } of read) {
        for (const p of parcels) {
          const row = buildRow(p, used, slip);
          const tk = slipTrackKey(row.tracking);
          if (tk && !row.already && listed.has(tk)) { row.dupInBatch = true; row.include = false; row.labelId = ""; }
          if (row.labelId && row.labelId !== "__new__" && row.include) used.add(row.labelId);
          if (tk) listed.add(tk);
          added.push(row);
        }
      }
      setRows(rs => rs.concat(added));
      if (hadRows && bad.length) pushToast(`อ่านไม่สำเร็จ ${bad.length} รูป`);
      setStep("result");
    } catch (e) {
      setErrMsg(e.message || "อ่านสลิปไม่สำเร็จ");
      setStep(hadRows ? "result" : "error");
    } finally {
      busyRef.current = false;
    }
  };

  // A masked slip number ("08x-xxx-5678") must never replace a known full one.
  const bestPhone = (slip, known) => String(slip || "").replace(/\D/g, "").length >= 9 ? slip : (known || slip || "");

  // One detected parcel → one editable row. `used` = pending shipments already
  // claimed in this batch (two parcels never land on the same shipment).
  const buildRow = (p, used, slip) => {
        const base = {
          slip,
          extractedName: p.extracted_name_from_slip || "",
          confidence: p.confidence_score || 0,
          courierRaw: p.courier || "",
          carrier: slipMatchCarrier(p.courier),
          tracking: p.tracking_number || "",
          include: true,
          matchReason: "", known: null, already: null, dupInBatch: false,
        };
        // 1. This tracking number is already saved (LINE bot, an earlier scan) —
        //    recognise it instead of creating a second customer for it.
        const dup = trackIndex.get(slipTrackKey(p.tracking_number));
        if (dup && slipTrackKey(p.tracking_number)) {
          return { ...base, already: dup, labelId: "", newName: "", phone: bestPhone(p.customer_phone, dup.phone), include: false };
        }
        // 2. A shipment still waiting for its tracking number.
        const m = slipPickCandidate(p, pendingLabels, used);
        if (m) {
          return { ...base, labelId: m.c.key, matchReason: slipMatchReason(m), newName: "", phone: bestPhone(p.customer_phone, m.c.phone) };
        }
        // 3. Nothing pending, but a past customer matches — a new shipment for
        //    that SAME customer: their system name/phone/address, not the OCR guess.
        const k = slipPickCandidate(p, shippedCands, new Set());
        if (k) {
          return { ...base, labelId: "__new__", known: k.c, matchReason: slipMatchReason(k),
                   newName: k.c.name, phone: bestPhone(p.customer_phone, k.c.phone) };
        }
        // 4. Genuinely new.
        return { ...base, labelId: "__new__", newName: p.extracted_name_from_slip || "", phone: p.customer_phone || "" };
  };

  const onPick = (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = ""; // picking the same photo again must still fire onChange
    if (files.length) runScan(files);
  };

  const resetScan = () => { setStep("capture"); setPreviews([]); setRows([]); setFailed([]); };

  const setRow = (i, patch) => setRows(rs => rs.map((r, idx) => idx === i ? { ...r, ...patch } : r));

  // A row applies if it has a tracking number and either matches an existing
  // label or is set to create a new customer (with a name).
  const rowReady = (r) => r.include && !r.already && r.tracking.trim() && (
    (r.labelId && r.labelId !== "__new__") ||
    (r.labelId === "__new__" && (r.newName || "").trim())
  );
  const applicable = rows.filter(rowReady);

  const applyAll = () => {
    if (!applicable.length) return;
    try {
      const all = (typeof loadLabels === "function" ? loadLabels() : []);
      const existingUpdates = {}; // existing labelId -> { tracking, carrier }
      const newLabels = [];
      const senderTemplate = (all[0] && all[0].sender) ? { ...all[0].sender } : { name: "", addr1: "", addr2: "", phone: "" };

      const summary = applicable.map((r, i) => {
        const tracking = r.tracking.trim();
        const phone = (r.phone || "").replace(/\D/g, "");
        if (r.labelId === "__new__") {
          // Create a brand-new label + order from the slip data. A recognised past
          // customer keeps their address from the earlier label.
          const id = "LBL-SCAN-" + Date.now() + "-" + i;
          const soId = "SO-" + Math.random().toString(36).slice(2, 8).toUpperCase();
          const name = (r.newName || "").trim();
          const prev = (r.known && r.known.recipient) || {};
          newLabels.push({
            id, soId,
            sender: senderTemplate,
            recipient: { ...prev, name, addr1: prev.addr1 || "", addr2: prev.addr2 || "", phone: phone || String(prev.phone || "") },
            carrier: r.carrier || "Flash Express",
            tracking,
            cod: 0, weight: "0.5 kg", items: [],
          });
          setOrderField(soId, { carrier: r.carrier, tracking, status: "shipped", phone });
          recordChange({
            entity: "order", entityId: soId, action: "create",
            summary: (r.known ? `สแกนสลิป — ออร์เดอร์ใหม่ของลูกค้าเดิม ${name}` : `สแกนสลิป — สร้างลูกค้าใหม่ ${name}`).trim(),
            changes: [{ label: "เลขพัสดุ", to: tracking }, { label: "ขนส่ง", to: r.carrier || "—" }],
          });
          return { name: name || "(ลูกค้าใหม่)", tracking, carrier: r.carrier, phone, isNew: !r.known };
        }
        // Existing shipment → update its tracking + carrier (+ phone if added) and
        // mirror onto the order. An order with no label is updated through its override.
        const c = pendingLabels.find(l => l.key === r.labelId);
        if (!c) return null;
        const soId = c.orderId;
        const name = c.name || r.extractedName || "";
        if (c.kind === "label") existingUpdates[c.id] = { tracking, carrier: r.carrier, phone };
        if (soId) setOrderField(soId, { carrier: r.carrier, tracking, status: "shipped", ...(phone ? { phone } : {}) });
        recordChange({
          entity: "order", entityId: soId || r.labelId, action: "update",
          summary: `สแกนสลิป — ใส่เลขพัสดุ ${name}`.trim(),
          changes: [{ label: "เลขพัสดุ", to: tracking }, { label: "ขนส่ง", to: r.carrier || "—" }],
        });
        return { name, tracking, carrier: r.carrier, phone, isNew: false };
      }).filter(Boolean);

      const updated = all.map(l => existingUpdates[l.id]
        ? {
            ...l,
            tracking: existingUpdates[l.id].tracking,
            carrier: existingUpdates[l.id].carrier || l.carrier,
            recipient: existingUpdates[l.id].phone
              ? { ...l.recipient, phone: existingUpdates[l.id].phone }
              : l.recipient,
          }
        : l).concat(newLabels);
      if (typeof saveLabels === "function") saveLabels(updated);

      pushToast(`บันทึกเลขพัสดุ ${summary.length} ชิ้นแล้ว`);
      setSaved(summary);
      setStep("done");
    } catch (e) {
      setErrMsg("บันทึกไม่สำเร็จ: " + (e.message || e));
      setStep("error");
    }
  };

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose}/>
      <div className="modal" style={{ width: "min(580px, 94vw)" }}>
        <div className="modal-head">
          <div>
            <h3>สแกนสลิปขนส่ง</h3>
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>ถ่ายรูปสลิป/ใบเสร็จ — AI อ่านได้ทุกพัสดุในใบเดียว แล้วจับคู่ลูกค้าจากชื่อ/เบอร์ในระบบให้อัตโนมัติ</div>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}><Icons.X/></button>
        </div>
        <div className="modal-body" style={{ maxHeight: "62vh", overflowY: "auto" }}>
          <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={onPick} style={{ display: "none" }}/>
          <input ref={galleryRef} type="file" accept="image/*" multiple onChange={onPick} style={{ display: "none" }}/>

          {step === "capture" && (
            <div style={{ textAlign: "center", padding: "20px 0" }}>
              <div style={{ width: 64, height: 64, borderRadius: 16, background: "var(--accent-soft)", color: "var(--accent)", display: "grid", placeItems: "center", margin: "0 auto 16px" }}>
                <Icons.Camera size={28}/>
              </div>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>สแกนสลิปขนส่ง</div>
              <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 18, lineHeight: 1.5 }}>
                จับคู่กับ <strong style={{ color: "var(--fg)" }}>{pendingLabels.length}</strong> ออร์เดอร์/ฉลากที่รอใส่เลขพัสดุ<br/>
                ถ่ายรูปหรือเลือกรูปสลิปจากเครื่อง — ให้เห็นชื่อผู้รับ เบอร์โทร และเลขพัสดุชัดเจน<br/>
                เลือกได้หลายรูปพร้อมกัน (สูงสุด {SLIP_MAX} รูป)
              </div>
              <div className="row" style={{ gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                <button className="btn btn-primary" onClick={() => fileRef.current?.click()} style={{ padding: "10px 18px" }}>
                  <Icons.Camera size={15}/> ถ่ายรูป
                </button>
                <button className="btn" onClick={() => galleryRef.current?.click()} style={{ padding: "10px 18px" }}>
                  <Icons.Scan size={15}/> เลือกรูปจากเครื่อง (หลายรูป)
                </button>
              </div>
            </div>
          )}

          {step === "loading" && (
            <div style={{ textAlign: "center", padding: "32px 0" }}>
              {previews.length > 0 && <img src={previews[previews.length - 1]} alt="" style={{ maxWidth: 200, maxHeight: 200, borderRadius: 12, marginBottom: 16, border: "1px solid var(--border)" }}/>}
              <div className="row" style={{ justifyContent: "center", gap: 10, color: "var(--muted)", fontSize: 13 }}>
                <style>{`@keyframes slipspin{to{transform:rotate(360deg)}}`}</style>
                <span style={{ width: 16, height: 16, border: "2px solid var(--border)", borderTopColor: "var(--accent)", borderRadius: "50%", animation: "slipspin 0.7s linear infinite", display: "inline-block" }}/> {statusMsg}
              </div>
            </div>
          )}

          {step === "error" && (
            <div style={{ textAlign: "center", padding: "24px 0" }}>
              <div style={{ width: 56, height: 56, borderRadius: 14, background: "var(--danger-soft)", color: "var(--danger)", display: "grid", placeItems: "center", margin: "0 auto 14px" }}>
                <Icons.X size={26}/>
              </div>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 6 }}>อ่านสลิปไม่สำเร็จ</div>
              <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 18 }}>{errMsg}</div>
              <button className="btn" onClick={resetScan}>ลองใหม่</button>
            </div>
          )}

          {step === "done" && (
            <div style={{ padding: "20px 0" }}>
              <div style={{ textAlign: "center", marginBottom: 18 }}>
                <div style={{ width: 56, height: 56, borderRadius: 14, background: "var(--success-soft)", color: "var(--success)", display: "grid", placeItems: "center", margin: "0 auto 12px" }}>
                  <Icons.Check size={28}/>
                </div>
                <div style={{ fontSize: 15, fontWeight: 600 }}>บันทึกสำเร็จ {saved.length} ชิ้น</div>
                <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>เลขพัสดุถูกบันทึกลงฉลาก (คิวฉลาก) และออร์เดอร์แล้ว</div>
              </div>
              <div className="stack" style={{ gap: 8 }}>
                {saved.map((s, i) => (
                  <div key={i} className="row" style={{ gap: 10, padding: 10, background: "var(--surface-2)", borderRadius: 10, alignItems: "center" }}>
                    <Icons.Check size={14} style={{ color: "var(--success)", flexShrink: 0 }}/>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row" style={{ gap: 6 }}>
                        <span style={{ fontSize: 13, fontWeight: 500 }}>{s.name || "—"}</span>
                        {s.isNew && <span className="badge badge-info" style={{ fontSize: 10 }}>ใหม่</span>}
                      </div>
                      <div className="row" style={{ gap: 6, fontSize: 12, color: "var(--muted)" }}>
                        <span>{s.carrier || "—"}</span><span>·</span><span className="mono">{s.tracking}</span>
                        {!s.phone && <span style={{ color: "var(--danger)", fontWeight: 600 }}>· * ตรวจไม่พบเบอร์</span>}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {step === "result" && (
            <div className="stack" style={{ gap: 14 }}>
              <div className="row" style={{ gap: 14, alignItems: "center" }}>
                {previews.length > 0 && (
                  <div className="row" style={{ gap: 6, flexShrink: 0, maxWidth: "50%", overflowX: "auto" }}>
                    {previews.map((src, si) => (
                      <div key={si} style={{ position: "relative", flexShrink: 0 }}>
                        <img src={src} alt="" style={{ width: previews.length > 1 ? 48 : 64, height: previews.length > 1 ? 48 : 64, objectFit: "cover", borderRadius: 10, border: "1px solid var(--border)", display: "block" }}/>
                        {previews.length > 1 && <span style={{ position: "absolute", left: 3, top: 3, fontSize: 10, fontWeight: 700, padding: "0 5px", borderRadius: 6, background: "rgba(0,0,0,.65)", color: "#fff" }}>{si + 1}</span>}
                      </div>
                    ))}
                  </div>
                )}
                <div style={{ fontSize: 13 }}>
                  พบ <strong style={{ color: "var(--fg)" }}>{rows.length}</strong> พัสดุ{previews.length > 1 ? <> จาก <strong style={{ color: "var(--fg)" }}>{previews.length}</strong> สลิป</> : "ในสลิปนี้"}
                  {rows.length > 0 && <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>ตรวจสอบการจับคู่ แก้ไขได้ก่อนบันทึก</div>}
                </div>
              </div>

              {failed.length > 0 && (
                <div style={{ fontSize: 12, padding: "8px 10px", borderRadius: 8, background: "var(--danger-soft)", color: "var(--fg)", lineHeight: 1.5 }}>
                  <strong>อ่านไม่สำเร็จ {failed.length} รูป</strong> — ลองถ่ายใหม่ให้ชัดแล้วกด "เพิ่มสลิป"
                  {failed.map((f, fi) => <div key={fi} style={{ color: "var(--muted)" }}>• {f.name}: {f.error}</div>)}
                </div>
              )}

              {rows.length === 0 && (
                <div style={{ padding: 24, textAlign: "center", background: "var(--surface-2)", borderRadius: 10, fontSize: 13, color: "var(--muted)" }}>
                  ไม่พบพัสดุในสลิป — ลองถ่ายให้ชัดและใกล้ขึ้น
                  <div style={{ marginTop: 12 }}><button className="btn btn-sm" onClick={resetScan}>ถ่ายใหม่</button></div>
                </div>
              )}

              {rows.map((r, i) => {
                const conf = r.confidence || 0;
                const tone = conf >= 0.85 ? "success" : conf >= 0.6 ? "warning" : "danger";
                return (
                  <div key={i} style={{
                    padding: 12, borderRadius: 10,
                    background: r.include ? "var(--surface-2)" : "var(--surface)",
                    border: "1px solid " + (r.include ? "var(--border)" : "var(--border)"),
                    opacity: r.include ? 1 : 0.55,
                  }}>
                    <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
                      <div className="row" style={{ gap: 8 }}>
                        <span className="badge badge-info" style={{ fontSize: 11 }}>#{i + 1}</span>
                        {previews.length > 1 && <span className="badge" style={{ fontSize: 11 }}>สลิป {r.slip + 1}</span>}
                        <span style={{ fontSize: 13, fontWeight: 500 }}>{r.extractedName || "ไม่ทราบชื่อ"}</span>
                      </div>
                      <label className="row" style={{ gap: 6, cursor: "pointer", fontSize: 12, color: "var(--muted)" }}>
                        <input type="checkbox" checked={r.include} onChange={e => setRow(i, { include: e.target.checked })}/>
                        บันทึก
                      </label>
                    </div>

                    {r.already ? (
                      <div style={{ fontSize: 12, padding: "8px 10px", marginBottom: 8, borderRadius: 8, background: "var(--success-soft)", color: "var(--fg)", lineHeight: 1.5 }}>
                        <strong>บันทึกเลขพัสดุนี้แล้ว</strong> — {r.already.name}{r.already.phone ? " · " + r.already.phone : ""}
                        {r.already.orderId ? " · " + (typeof orderShortId === "function" ? orderShortId({ id: r.already.orderId }) : r.already.orderId) : ""}
                        <div style={{ color: "var(--muted)" }}>ไม่ต้องบันทึกซ้ำ</div>
                      </div>
                    ) : (<>
                    {r.dupInBatch && (
                      <div style={{ fontSize: 12, padding: "8px 10px", marginBottom: 8, borderRadius: 8, background: "var(--warning-soft)", color: "var(--fg)", lineHeight: 1.5 }}>
                        <strong>เลขพัสดุนี้ซ้ำกับรายการก่อนหน้า</strong> — น่าจะเป็นสลิปเดียวกันถ่ายซ้ำ จึงไม่บันทึกให้ (ติ๊ก "บันทึก" ถ้าต้องการจริง)
                      </div>
                    )}
                    <div className="row" style={{ justifyContent: "space-between", marginBottom: 4, gap: 6 }}>
                      <span className="eyebrow">จับคู่ลูกค้า</span>
                      {r.labelId === "__new__"
                        ? (r.known
                            ? <span className="badge badge-success" style={{ fontSize: 11 }}><span className="dot"/>ลูกค้าเดิม · {r.matchReason}</span>
                            : <span className="badge badge-info" style={{ fontSize: 11 }}><span className="dot"/>สร้างลูกค้าใหม่</span>)
                        : r.labelId
                          ? <span className={"badge badge-" + (r.matchReason ? "success" : tone)} style={{ fontSize: 11 }}><span className="dot"/>{r.matchReason || "เลือกแล้ว"}</span>
                          : <span className="badge badge-danger" style={{ fontSize: 11 }}><span className="dot"/>ยังไม่เลือก</span>}
                    </div>
                    <select className="input" value={r.labelId} onChange={e => setRow(i, { labelId: e.target.value })} style={{ width: "100%", marginBottom: 8 }}>
                      <option value="">— ข้าม (ไม่บันทึก) —</option>
                      <option value="__new__">{r.known ? "➕ ออร์เดอร์ใหม่ของ " + r.known.name : "➕ สร้างลูกค้าใหม่จากสลิป"}</option>
                      {pendingLabels.length > 0 && <option disabled>──── รอใส่เลขพัสดุ ────</option>}
                      {pendingLabels.map(l => (
                        <option key={l.key} value={l.key}>{l.name}{l.phone ? " · " + l.phone : ""}{l.orderId ? " · " + (typeof orderShortId === "function" ? orderShortId({ id: l.orderId }) : l.orderId) : ""}</option>
                      ))}
                    </select>
                    </>)}

                    {!r.already && r.labelId === "__new__" && (
                      <input className="input" value={r.newName} onChange={e => setRow(i, { newName: e.target.value })}
                        placeholder="ชื่อลูกค้าใหม่" style={{ width: "100%", marginBottom: 8, fontSize: 13 }}/>
                    )}

                    {/* Phone — editable; flag when the slip had none */}
                    <div style={{ marginBottom: 8 }}>
                      {!(r.phone || "").trim() && (
                        <div style={{ fontSize: 11, color: "var(--danger)", fontWeight: 600, marginBottom: 4 }}>* ตรวจไม่พบเบอร์ — กรุณากรอกเอง</div>
                      )}
                      <input className="input" value={r.phone} onChange={e => setRow(i, { phone: e.target.value })}
                        placeholder="เบอร์โทรผู้รับ"
                        style={{ width: "100%", fontFamily: "IBM Plex Mono, monospace", fontSize: 13, borderColor: !(r.phone || "").trim() ? "var(--danger)" : undefined }}/>
                    </div>

                    <div className="row" style={{ gap: 6 }}>
                      <select className="input" value={r.carrier} onChange={e => setRow(i, { carrier: e.target.value })} style={{ flex: "0 0 44%" }}>
                        <option value="">ขนส่ง…</option>
                        {CARRIERS.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                      </select>
                      <input className="input" value={r.tracking} onChange={e => setRow(i, { tracking: e.target.value })}
                        placeholder="เลขพัสดุ" style={{ flex: 1, fontFamily: "IBM Plex Mono, monospace", fontSize: 13, letterSpacing: "0.03em" }}/>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="modal-foot" style={{ flexWrap: "wrap" }}>
          {step === "done" ? (
            <button className="btn btn-primary" onClick={onClose} style={{ marginLeft: "auto" }}>
              <Icons.Check size={14}/> เสร็จสิ้น
            </button>
          ) : (
            <>
              <button className="btn" onClick={onClose}>ยกเลิก</button>
              {step === "result" && (
                <>
                  <button className="btn" onClick={() => fileRef.current?.click()} title="ถ่ายสลิปเพิ่ม">
                    <Icons.Camera size={14}/> ถ่ายเพิ่ม
                  </button>
                  <button className="btn" onClick={() => galleryRef.current?.click()} title="เลือกรูปสลิปเพิ่ม (หลายรูปได้)">
                    <Icons.Plus size={14}/> เพิ่มสลิป
                  </button>
                </>
              )}
              {step === "result" && rows.length > 0 && (
                <button className="btn btn-primary" onClick={applyAll} disabled={!applicable.length} style={!applicable.length ? { opacity: 0.5, cursor: "not-allowed" } : {}}>
                  <Icons.Check size={14}/> บันทึกเลขพัสดุ ({applicable.length})
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

/* ============ SHARE LINK MODAL ============ */

function ShareLinkModal({ store, onClose, pushToast }) {
  const [dateMode, setDateMode] = useStateTrk("all"); // all | today | custom
  const [customDate, setCustomDate] = useStateTrk(TODAY_ISO);
  const [copied, setCopied] = useStateTrk(false);

  const dateForUrl =
    dateMode === "today" ? (typeof todayIso === "function" ? todayIso() : TODAY_ISO) :
    dateMode === "custom" ? customDate :
    null;

  const base = window.location.origin + window.location.pathname;
  const url = base + "#track" + (dateForUrl ? "/" + dateForUrl : "");

  // Count orders for the chosen date (live preview)
  const orders = useOrders();
  const matchingCount =
    !dateForUrl ? orders.length :
    orders.filter(o => o.dateIso === dateForUrl).length;

  // Reset copied flag whenever the URL changes
  useEffectTrk(() => { setCopied(false); }, [url]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      pushToast("คัดลอกลิงก์แล้ว");
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      pushToast("กรุณาคัดลอกลิงก์ด้วยตัวเอง");
    }
  };

  const openPreview = () => window.open(url, "_blank", "noopener");

  // Print the tracking QR at A6 so it can go on a poster / parcel. Uses the real
  // qrSvgMarkup encoder (icons.jsx) so the printed code actually scans to `url`.
  const printQr = () => {
    const svg = (typeof qrSvgMarkup === "function") ? qrSvgMarkup(url, 480) : "";
    const w = window.open("", "_blank", "width=520,height=720");
    if (!w) { pushToast("เบราว์เซอร์บล็อกหน้าต่างพิมพ์"); return; }
    // Same-origin popup: the store name is admin-typed text, so escape it (see escHtml).
    const name = escHtml((store && store.name) || "คลังพร้อมส่ง");
    w.document.write(`<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><title>QR ${name}</title>
      <style>
        @page { size: A6; margin: 6mm; }
        html,body { margin:0; padding:0; }
        body { font-family:'IBM Plex Sans Thai',system-ui,sans-serif; text-align:center; padding:8mm 6mm; color:#111; }
        h1 { font-size:18px; margin:0 0 5mm; }
        .qr { width:72mm; height:72mm; margin:0 auto 4mm; }
        .qr svg { width:100%; height:100%; display:block; }
        .hint { font-size:13px; color:#444; margin-bottom:3mm; }
        .url { font-family:'IBM Plex Mono',monospace; font-size:10px; word-break:break-all; color:#666; }
      </style></head>
      <body onload="window.focus();window.print();">
        <h1>${name}</h1>
        <div class="qr">${svg}</div>
        <div class="hint">สแกนเพื่อติดตามพัสดุของคุณ</div>
        <div class="url">${escHtml(url)}</div>
      </body></html>`);
    w.document.close();
  };

  const dateLabel =
    dateMode === "today" ? `วันนี้ (${isoToThai(typeof todayIso === "function" ? todayIso() : TODAY_ISO)})` :
    dateMode === "custom" ? isoToThai(customDate) :
    "ทุกออร์เดอร์";

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose}/>
      <div className="modal" style={{ width: 580 }}>
        <div className="modal-head">
          <div>
            <h3>ลิงก์ค้นหาของลูกค้า</h3>
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>ส่งลิงก์นี้ให้ลูกค้าเพื่อให้ค้นหาสถานะพัสดุของตัวเอง</div>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}><Icons.X/></button>
        </div>
        <div className="modal-body">

          {/* Date scope picker */}
          <div className="eyebrow" style={{ marginBottom: 10 }}>ขอบเขตของลิงก์</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, marginBottom: 10 }}>
            <DateModeBtn icon={<Icons.Pkg size={14}/>}     label="ทุกออร์เดอร์" sub="ไม่จำกัดวัน" active={dateMode === "all"}    onClick={() => setDateMode("all")}/>
            <DateModeBtn icon={<Icons.Dot size={14}/>}     label="วันนี้"       sub={isoToThai(typeof todayIso === "function" ? todayIso() : TODAY_ISO)} active={dateMode === "today"}  onClick={() => setDateMode("today")}/>
            <DateModeBtn icon={<Icons.Calendar size={14}/>}label="ระบุวัน"     sub={dateMode === "custom" ? isoToThai(customDate) : "เลือกวันที่"} active={dateMode === "custom"} onClick={() => setDateMode("custom")}/>
          </div>

          {dateMode === "custom" && (
            <div style={{ padding: 12, background: "var(--surface-2)", borderRadius: 12, marginBottom: 14, border: "1px solid var(--border)" }}>
              <div className="row" style={{ gap: 10, alignItems: "center" }}>
                <Icons.Calendar size={16} style={{ color: "var(--muted)" }}/>
                <input
                  type="date"
                  value={customDate}
                  onChange={e => setCustomDate(e.target.value)}
                  className="input"
                  style={{ flex: 1, padding: "8px 12px", fontSize: 14 }}
                />
                <span style={{ fontSize: 12, color: "var(--muted)" }}>{isoToThai(customDate)}</span>
              </div>
              <div className="row" style={{ gap: 4, marginTop: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 11, color: "var(--muted)", marginRight: 4 }}>เลือกด่วน:</span>
                {[
                  { iso: (typeof todayIso === "function" ? todayIso() : TODAY_ISO), label: "วันนี้" },
                  { iso: "2026-05-18", label: "เมื่อวาน" },
                  { iso: "2026-05-16", label: "16 พ.ค." }
                ].map(d => (
                  <button key={d.iso} className={"btn btn-sm" + (customDate === d.iso ? " btn-primary" : "")} style={{ padding: "3px 9px", fontSize: 11 }} onClick={() => setCustomDate(d.iso)}>{d.label}</button>
                ))}
              </div>
            </div>
          )}

          <div style={{ marginBottom: 12, fontSize: 12, color: "var(--muted)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span>ลิงก์นี้ครอบคลุม: <strong style={{ color: "var(--fg)" }}>{dateLabel}</strong></span>
            <span><strong className="tnum" style={{ color: "var(--fg)" }}>{matchingCount}</strong> ออร์เดอร์</span>
          </div>

          {/* URL row */}
          <div style={{ padding: 14, background: "var(--surface-2)", borderRadius: 14, marginBottom: 16 }}>
            <div className="eyebrow" style={{ marginBottom: 8 }}>ลิงก์ของคุณ</div>
            <div style={{ display: "flex", gap: 8 }}>
              <div className="mono" style={{
                flex: 1,
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: 10,
                padding: "10px 14px",
                fontSize: 12,
                color: "var(--fg)",
                wordBreak: "break-all",
                userSelect: "all"
              }}>{url}</div>
              <button className="btn btn-primary" onClick={copy} style={{ flexShrink: 0 }}>
                {copied ? <><Icons.Check size={14}/> คัดลอกแล้ว</> : <><Icons.Copy size={14}/> คัดลอก</>}
              </button>
            </div>
          </div>

          {/* QR + tips */}
          <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: 18, marginBottom: 18, alignItems: "center" }}>
            <div style={{ background: "white", border: "1px solid var(--border)", borderRadius: 12, padding: 10 }}>
              <QR value={url} size={120}/>
            </div>
            <div>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>QR Code สำหรับโปสเตอร์หรือซองพัสดุ</div>
              <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.5 }}>
                พิมพ์ QR ไว้บนซองสินค้าหรือใส่ในข้อความขอบคุณ ลูกค้าสแกนแล้วเข้าหน้าค้นหาได้ทันที — ไม่ต้องล็อกอิน
              </div>
              <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={printQr}><Icons.Print size={12}/> พิมพ์ QR ขนาด A6</button>
            </div>
          </div>

          <div className="eyebrow" style={{ marginBottom: 8 }}>ตัวอย่างข้อความที่ส่งให้ลูกค้า</div>
          <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, padding: 14, fontSize: 13, lineHeight: 1.7 }}>
            สวัสดีค่ะ {dateForUrl ? "ออร์เดอร์ที่จัดส่งวัน" + isoToThai(dateForUrl) : "ออร์เดอร์ของคุณจาก"} <strong>{store?.name || "คลังพร้อมส่ง"}</strong> 🎉<br/>
            ติดตามสถานะพัสดุของคุณได้ที่:<br/>
            <span className="mono" style={{ color: "var(--accent)", fontSize: 12 }}>{url}</span><br/>
            กรอกเบอร์โทรเต็ม หรือเลขพัสดุ / เลขออร์เดอร์ เพื่อดูสถานะการจัดส่งได้ตลอด 24 ชม.
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={openPreview}><Icons.Eye size={14}/> ดูตัวอย่างหน้าจริง</button>
          <button className="btn btn-primary" onClick={copy}>
            {copied ? <><Icons.Check size={14}/> คัดลอกแล้ว</> : <><Icons.Copy size={14}/> คัดลอกลิงก์</>}
          </button>
        </div>
      </div>
    </>
  );
}

function DateModeBtn({ icon, label, sub, active, onClick }) {
  return (
    <button
      onClick={onClick}
      className="btn"
      style={{
        flexDirection: "column",
        alignItems: "flex-start",
        gap: 4,
        padding: "10px 12px",
        background: active ? "var(--accent-soft)" : "var(--surface)",
        borderColor: active ? "var(--accent)" : "var(--border)",
        lineHeight: 1.2
      }}
    >
      <span style={{ display: "flex", alignItems: "center", gap: 6, color: active ? "var(--accent)" : "var(--fg-2)" }}>
        {icon}
        <span style={{ fontSize: 12, fontWeight: 600, color: active ? "var(--accent)" : "var(--fg)" }}>{label}</span>
        {active && <Icons.Check size={11} style={{ marginLeft: "auto" }}/>}
      </span>
      <span style={{ fontSize: 10, color: "var(--muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", width: "100%" }}>{sub}</span>
    </button>
  );
}

/* ============ CUSTOMER LOOKUP (public, no login) ============ */

/* The customer page's branding. An anonymous customer has no store settings on
   the device, so it used to paint DEFAULT_STORE — "ชื่อร้านค้า / คลังสินค้า" and no
   phone — until store-info answered. Now: staff copy → the last good public copy
   cached here → a neutral skeleton (`_ready: false`), never the placeholder. */
const PUBLIC_STORE_KEY = "ims_public_store_v1";
function _publicStoreFrom(src, ready) {
  return { ...DEFAULT_STORE, ...src, sender: { ...DEFAULT_STORE.sender, ...(src && src.sender) }, _ready: ready };
}
function initialPublicStore() {
  if (window._DB_STORE && window._DB_STORE.name) return _publicStoreFrom(window._DB_STORE, true);
  try {
    const own = JSON.parse(localStorage.getItem("ims_store") || "null");
    if (own && own.name) return _publicStoreFrom(own, true);
  } catch (e) {}
  try {
    const c = JSON.parse(localStorage.getItem(PUBLIC_STORE_KEY) || "null");
    if (c && c.name) return _publicStoreFrom({ name: c.name, logo: c.logo || null, tagline: c.tagline || "", sender: { phone: c.phone || "" } }, true);
  } catch (e) {}
  return _publicStoreFrom({ name: "" }, false);
}
// "tel:" target for a shop phone as typed ("02-555 0188", "+66 81…"); "" when
// there is no usable number, so callers hide the line instead of a dead link.
function storeTelHref(phone) {
  const d = String(phone || "").replace(/[^\d+]/g, "");
  return d.length >= 3 ? "tel:" + d : "";
}
function StoreHelpPhone({ store }) {
  const phone = String((store && store.sender && store.sender.phone) || "").trim();
  const href = storeTelHref(phone);
  if (!href) return null;
  return <a className="lnk" href={href}>{phone}</a>;
}

function CustomerLookup() {
  const [store, setStore] = useStateTrk(() => initialPublicStore());

  // Public store branding — anon customers have no localStorage copy of the store
  // settings, so fetch the public-safe fields (name/logo/tagline/phone, no address)
  // from the store-info Edge Function so the page shows real branding, not defaults.
  // The answer is cached (PUBLIC_STORE_KEY) so the next visit paints it instantly.
  useEffectTrk(() => {
    const settle = () => setStore(prev => (prev._ready ? prev : { ...prev, _ready: true }));
    if (typeof SUPABASE_FUNC_URL !== "string") { settle(); return; }
    fetch(SUPABASE_FUNC_URL + "/store-info")
      .then(r => r.json())
      .then(j => {
        if (!(j && j.success && j.store && j.store.name)) { settle(); return; }
        const pub = { name: j.store.name, logo: j.store.logo || null, tagline: j.store.tagline || "", phone: j.store.phone || "" };
        try { localStorage.setItem(PUBLIC_STORE_KEY, JSON.stringify(pub)); } catch (e) {} // quota (big logo) — just no cache
        setStore(prev => ({
          ...prev,
          name: pub.name,
          logo: pub.logo || prev.logo,
          tagline: pub.tagline || prev.tagline,
          sender: { ...prev.sender, phone: pub.phone || prev.sender?.phone },
          _ready: true,
        }));
      })
      .catch(settle);
  }, []);

  const [q, setQ] = useStateTrk("");
  const [searched, setSearched] = useStateTrk(false);
  const [selected, setSelected] = useStateTrk(null);
  const [overrides, setOverrides] = useStateTrk(() => loadOrderOverrides());
  const inputRef = useRefTrk(null);

  // Parse date from URL hash (#track/2026-05-19)
  const parseDateFromHash = () => {
    const parts = window.location.hash.replace("#", "").split("/");
    const candidate = parts[1];
    if (candidate && /^\d{4}-\d{2}-\d{2}$/.test(candidate)) return candidate;
    return null;
  };
  const [dateFilter, setDateFilter] = useStateTrk(() => parseDateFromHash());
  // #track/<tracking or order no.> — a link the shop can send so the customer lands
  // straight on their parcel. Only a plain number is accepted (no free text).
  const hashQuery = () => {
    const part = window.location.hash.replace("#", "").split("/")[1] || "";
    let v = ""; try { v = decodeURIComponent(part).trim(); } catch (e) {}
    return (!/^d{4}-d{2}-d{2}$/.test(v) && /^[A-Za-z0-9-]{6,40}$/.test(v)) ? v : "";
  };

  const [dbOrders, setDbOrders] = useStateTrk(null); // null = not loaded yet
  // Only a signed-in staff device has real local order data. An anonymous
  // customer's browser holds nothing useful — loadLabels() even falls back to
  // SAMPLE_LABELS — and an in-app browser (Facebook/LINE) can keep a stale copy
  // from an old visit, so for them the track-lookup function is the only source.
  const [hasSession, setHasSession] = useStateTrk(false);
  const [dbLabels, setDbLabels] = useStateTrk(null);  // shipments from the label queue
  const [, bumpLabelsCL] = useStateTrk(0);

  useEffectTrk(() => {
    const hq = hashQuery();
    if (hq) { setQ(hq); setSearched(true); lastQueryRef.current = hq; runLookup(hq, false); }
    else inputRef.current?.focus();
    const h = () => setOverrides(loadOrderOverrides());
    window.addEventListener("ims-orders-change", h);
    const lh = () => bumpLabelsCL(v => v + 1);
    window.addEventListener("ims-labels-change", lh);
    const hh = () => setDateFilter(parseDateFromHash());
    window.addEventListener("hashchange", hh);

    // Sync any preserved orders to Supabase once auth is available so the
    // track-lookup Edge Function can serve them to anonymous customers too.
    syncPreservedOrdersToDb();

    // Direct table reads are for signed-in staff only. Anonymous customers are
    // served by the track-lookup Edge Function (server-side filtering, masked
    // phones); the old anon read downloaded EVERY order — names, phones,
    // addresses — into any visitor's browser. (orders' anon SELECT policy is
    // being dropped to match: supabase/realtime-live-stock.sql.)
    if (window.sb) window.sb.auth.getSession().then(({ data }) => {
      if (!data || !data.session) return;
      setHasSession(true);
      window.sb.from("orders")
        .select("*")
        .order("created_at", { ascending: false })
        .then(({ data, error }) => {
          if (!error && data) {
            setDbOrders(data.map(row => ({
              id: row.id, channel: row.channel || "", customer: row.customer || "",
              phone: row.phone || "", status: row.status || "picking",
              carrier: row.carrier || "", tracking: row.tracking || "",
              items: row.item_count ?? 0, isBundle: row.is_bundle || false,
              bundleName: row.bundle_name || "", note: row.note || "",
              dateIso: row.date_iso || (typeof bangkokDateOf === "function" ? bangkokDateOf(row.created_at) : row.created_at?.slice(0, 10)) || "",
              date: isoToThai(row.date_iso || (typeof bangkokDateOf === "function" ? bangkokDateOf(row.created_at) : row.created_at?.slice(0, 10)) || ""),
              ts: row.created_at
                ? new Date(row.created_at).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })
                : ""
            })));
          }
        });

      // Load shipments from the label queue (so customers can track label-only orders).
      // Returns [] for anon unless the labels table allows anon read.
      window.sb.from("labels").select("data").then(({ data, error }) => {
        if (!error && data) setDbLabels(data.map(r => r.data).filter(Boolean));
      });
    }).catch(() => {});

    return () => {
      window.removeEventListener("ims-orders-change", h);
      window.removeEventListener("ims-labels-change", lh);
      window.removeEventListener("hashchange", hh);
    };
  }, []);

  // Use real Supabase orders when loaded, fall back to bundled OUTBOUND demo data
  const baseOrders = dbOrders !== null ? dbOrders : OUTBOUND;
  // Merge in label-queue shipments (local labels + any loaded from Supabase), deduped.
  const labelObjs = [];
  const labelSeen = new Set();
  [(typeof loadLabels === "function" ? loadLabels() : []), dbLabels || []].forEach(arr =>
    arr.forEach(l => { if (l && l.id && !labelSeen.has(l.id)) { labelSeen.add(l.id); labelObjs.push(l); } }));
  const orderSeen = new Set(baseOrders.map(o => o.id));
  const labelOrders = labelObjs.map(labelToOrder).filter(o => {
    if (orderSeen.has(o.id)) return false; orderSeen.add(o.id); return true;
  });
  // Include orders whose source label was deleted — they exist only in localStorage /
  // Supabase orders table; they must not be lost from the customer-facing search.
  const preservedSeen = new Set(orderSeen);
  const preservedOrders = loadPreservedOrders().filter(o => {
    if (preservedSeen.has(o.id)) return false; preservedSeen.add(o.id); return true;
  });
  const orders = hasSession
    ? [...baseOrders, ...labelOrders, ...preservedOrders].map(o => ({ ...o, ...(overrides[o.id] || {}) }))
    : [];
  const dateFilteredOrders = dateFilter ? orders.filter(o => o.dateIso === dateFilter) : orders;

  // Results from the public track-lookup Edge Function (works for anon customers
  // who have no direct DB access). Server-side filtered + phone-masked.
  const [apiResults, setApiResults] = useStateTrk(null);
  const lookupSeqRef = useRefTrk(0);
  const lastQueryRef = useRefTrk("");
  const autoOpenRef = useRefTrk(""); // last query|id auto-opened

  // `refresh` = a background re-check of a search already on screen: a failure
  // keeps what is shown instead of blanking it to "not found".
  const runLookup = (query, refresh) => {
    if (query.length < 3 || typeof SUPABASE_FUNC_URL !== "string") return;
    const seq = ++lookupSeqRef.current; // a slower, older response must not win
    fetch(SUPABASE_FUNC_URL + "/track-lookup", {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    })
      .then(r => r.json())
      .then(j => {
        if (seq !== lookupSeqRef.current) return;
        if (j && j.success && Array.isArray(j.results)) {
          setApiResults(j.results.map(o => ({ ...o, date: o.dateIso ? isoToThai(o.dateIso) : "", ts: "" })));
        } else if (!refresh) setApiResults([]);
      })
      .catch(() => { if (seq === lookupSeqRef.current && !refresh) setApiResults([]); });
  };

  const search = () => {
    setSearched(true);
    setSelected(null);
    setApiResults(null);
    const query = q.trim();
    lastQueryRef.current = query;
    autoOpenRef.current = "";
    runLookup(query, false);
  };

  // The Facebook / LINE / Instagram in-app browsers don't reload a page the
  // customer opens again: they restore the old one from memory (bfcache) or keep
  // the WebView alive in the background, so the status from the first visit stayed
  // on screen while a normal browser fetched the current one. Re-check whenever
  // the page comes back.
  useEffectTrk(() => {
    let hiddenAt = 0;
    const refresh = () => {
      setOverrides(loadOrderOverrides());
      if (lastQueryRef.current) runLookup(lastQueryRef.current, true);
    };
    const onShow = (e) => { if (e.persisted) refresh(); };
    const onVis = () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (hiddenAt && Date.now() - hiddenAt > 10000) refresh();
      hiddenAt = 0;
    };
    window.addEventListener("pageshow", onShow);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pageshow", onShow);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  const clearDateFilter = () => {
    setDateFilter(null);
    window.history.replaceState(null, "", window.location.pathname + "#track");
  };

  const matches = useMemoTrk(() => {
    if (!searched || !q.trim()) return [];
    const local = dateFilteredOrders.filter(o => orderMatchesQuery(o, q));
    // The Edge Function's row is the current server state (overrides applied), so
    // it REPLACES a local copy of the same order — the local one may be stale (a
    // device that hasn't synced, an in-app browser's old cache). Keyed by id, not
    // id|tracking: a tracking number added since would otherwise show the order twice.
    const api = (apiResults || []).filter(o => !(dateFilter && o.dateIso && o.dateIso !== dateFilter));
    // One order can come back as several rows (one per box) — keep them all.
    const apiIds = new Set(api.map(o => o.id));
    const merged = [...local.filter(o => !apiIds.has(o.id)), ...api];
    return groupCustomerOrders(merged);
  }, [q, searched, overrides, dateFilter, apiResults, hasSession, dbOrders, dbLabels]);

  // One order found → open it straight away (once per search, so ค้นหาใหม่ stays on the list).
  useEffectTrk(() => {
    if (!searched || apiResults === null || matches.length !== 1) return;
    const key = lastQueryRef.current + "|" + matches[0].id;
    if (autoOpenRef.current === key) return;
    autoOpenRef.current = key;
    setSelected(matches[0]);
  }, [matches, searched, apiResults]);

  // Show the open order from the latest results, so a refresh updates the detail
  // view too instead of leaving the snapshot taken when it was tapped.
  if (selected) {
    const current = matches.find(o => o.id === selected.id) || selected;
    return <CustomerOrderDetail order={current} store={store} onBack={() => setSelected(null)}/>;
  }

  const isToday = dateFilter === (typeof todayIso === "function" ? todayIso() : TODAY_ISO);
  const searching = matches.length === 0 && apiResults === null && q.trim().length >= 3;
  // The no-results box carries its own help line, so the footer's copy is hidden then.
  const noResults = searched && matches.length === 0 && !searching;

  return (
    <div className="auth-page trk-search" style={{ alignItems: "flex-start", paddingTop: 60, paddingBottom: 40 }}>
      <div style={{ width: "100%", maxWidth: 640 }}>
        {/* Branded header */}
        <div style={{ textAlign: "center", marginBottom: 32 }}>
          {!store._ready ? (
            /* Neutral skeleton while store-info loads on a first visit — never the settings placeholder. */
            <>
              <div aria-hidden="true" style={{ width: 56, height: 56, borderRadius: 8, background: "var(--surface-2)", margin: "0 auto 14px" }}/>
              <div aria-hidden="true" style={{ width: 200, maxWidth: "60%", height: 26, borderRadius: 8, background: "var(--surface-2)", margin: "8px auto 4px" }}/>
            </>
          ) : (
            <>
              {(store.logo || store.name) && (
                <div style={{ display: "inline-flex", alignItems: "center", gap: 14, marginBottom: 14 }}>
                  <StoreLogoMark store={store} size={56}/>
                </div>
              )}
              {store.name && <h1 style={{ fontSize: 26, fontWeight: 700, letterSpacing: "-0.02em", margin: "8px 0 4px" }}>{store.name}</h1>}
            </>
          )}
          <div style={{ fontSize: 13, color: "var(--muted)" }}>ติดตามสถานะพัสดุของคุณได้ตลอด 24 ชม.</div>
        </div>

        {/* Date scope banner */}
        {dateFilter && (
          <div style={{
            background: isToday ? "linear-gradient(135deg, var(--accent), oklch(0.45 0.22 252))" : "linear-gradient(135deg, var(--fg), oklch(0.16 0.01 250))",
            color: "white",
            borderRadius: 14,
            padding: "14px 18px",
            marginBottom: 16,
            display: "flex", alignItems: "center", gap: 14,
            boxShadow: "0 12px 28px oklch(0.3 0.1 252 / 0.18)"
          }}>
            <div style={{ width: 40, height: 40, borderRadius: 10, background: "oklch(1 0 0 / 0.2)", display: "grid", placeItems: "center", flexShrink: 0 }}>
              <Icons.Calendar size={18}/>
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 11, opacity: 0.8, letterSpacing: "0.06em", textTransform: "uppercase" }}>สรุปการจัดส่งประจำวัน</div>
              <div style={{ fontSize: 17, fontWeight: 600, letterSpacing: "-0.01em", marginTop: 1 }}>
                {isToday ? "วันนี้ · " : ""}{isoToThai(dateFilter)}
              </div>
              <div style={{ fontSize: 12, opacity: 0.85, marginTop: 2 }}>
                {!hasSession ? "ค้นหาด้วยเบอร์โทรเต็มหรือเลขพัสดุด้านล่าง" : dateFilteredOrders.length === 0 ? "ไม่มีออร์เดอร์ในวันนี้" : `${dateFilteredOrders.length} ออร์เดอร์ในวันที่นี้ — ค้นหาด้วยเบอร์โทรเต็มหรือเลขพัสดุด้านล่าง`}
              </div>
            </div>
            <button onClick={clearDateFilter} className="btn btn-sm" style={{ background: "oklch(1 0 0 / 0.15)", color: "white", border: "1px solid oklch(1 0 0 / 0.2)", flexShrink: 0 }}>
              ดูทุกวัน
            </button>
          </div>
        )}

        <div className="auth-card" style={{ maxWidth: 640 }}>
          <div style={{ marginBottom: 20 }}>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, letterSpacing: "-0.02em" }}>ค้นหาพัสดุของคุณ</h2>
            <div style={{ fontSize: 13, color: "var(--muted)", marginTop: 4 }}>กรอก <strong>เบอร์โทรเต็ม</strong> หรือ <strong>เลขพัสดุ / เลขออร์เดอร์</strong></div>
          </div>

          <form onSubmit={(e) => { e.preventDefault(); search(); }}>
            <div style={{ display: "flex", gap: 8 }}>
              <div className="search" style={{ flex: 1, width: "auto", padding: "12px 16px" }}>
                <Icons.Search size={16}/>
                <input
                  ref={inputRef}
                  value={q}
                  onChange={e => setQ(e.target.value)}
                  placeholder="เช่น 081-552-0917 หรือเลขพัสดุ"
                  style={{ fontSize: 15 }}
                />
                {q && <Icons.X size={14} style={{ cursor: "pointer", color: "var(--muted)" }} onClick={() => { setQ(""); setSearched(false); inputRef.current?.focus(); }}/>}
              </div>
              <button type="submit" className="btn btn-accent" disabled={!q.trim()} style={{ padding: "12px 22px", fontSize: 14 }}>
                ค้นหา
              </button>
            </div>
          </form>

          {!searched && (
            <div style={{ marginTop: 18 }}>
              <div className="eyebrow" style={{ marginBottom: 10 }}>ตัวอย่างรูปแบบการค้นหา</div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {/* Mock format hints only — must NOT expose real customer data on this public page */}
                {[
                  { icon: <Icons.Search size={11}/>, text: "08X-XXX-XXXX" },
                  { icon: <Icons.Search size={11}/>, text: "เลขพัสดุ / เลขออร์เดอร์" },
                ].map(s => (
                  <span key={s.text} className="btn btn-sm" style={{ cursor: "default", opacity: 0.7 }}>
                    {s.icon} {s.text}
                  </span>
                ))}
              </div>
            </div>
          )}

          {searched && (
            <div style={{ marginTop: 24 }}>
              {searching ? (
                <div style={{ padding: 36, textAlign: "center", background: "var(--surface-2)", borderRadius: 14, fontSize: 13, color: "var(--muted)" }}>
                  กำลังค้นหา…
                </div>
              ) : matches.length === 0 ? (
                <div style={{ padding: 36, textAlign: "center", background: "var(--surface-2)", borderRadius: 14 }}>
                  <Icons.Search size={32} style={{ color: "var(--muted)", opacity: 0.5, marginBottom: 10 }}/>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>ไม่พบพัสดุที่ตรงกับ "{q}"{dateFilter && " ในวันที่ " + isoToThai(dateFilter)}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 6, lineHeight: 1.5 }}>
                    กรอกเบอร์โทรให้ครบทุกหลัก หรือเลขพัสดุ / เลขออร์เดอร์แบบเต็ม
                    {/* tel: link — the old href="#" changed the hash and dropped the customer on the staff login. */}
                    {storeTelHref(store.sender?.phone) && <><br/>หากต้องการความช่วยเหลือ ติดต่อ <StoreHelpPhone store={store}/></>}
                  </div>
                  {dateFilter && (
                    <button className="btn btn-sm" style={{ marginTop: 14 }} onClick={clearDateFilter}>
                      <Icons.Refresh size={12}/> ค้นหาในทุกวัน
                    </button>
                  )}
                </div>
              ) : (
                <>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 10 }}>พบพัสดุ <strong style={{ color: "var(--fg)" }}>{matches.length}</strong> รายการที่ตรงกับ "{q}"{dateFilter && ` (วันที่ ${isoToThai(dateFilter)})`}</div>
                  <div className="stack" style={{ gap: 10 }}>
                    {matches.map(o => <CustomerOrderCard key={o.id} order={o} onOpen={() => setSelected(o)}/>)}
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <div style={{ marginTop: 28, textAlign: "center", fontSize: 12, color: "var(--muted)" }}>
          {!noResults && storeTelHref(store.sender?.phone) && <div>หากต้องการความช่วยเหลือ ติดต่อ <StoreHelpPhone store={store}/></div>}
          {store.name && <div style={{ marginTop: 8 }}>© {new Date().getFullYear()} {store.name}</div>}
        </div>
      </div>
    </div>
  );
}

/* Rows for one order → the boxes it shipped in. track-lookup returns one row per
   (id, tracking), and one tracking field may hold several numbers ("TH1, TH2"), so
   both become separate shipments. `shipmentStatus` is where a future carrier API /
   webhook result lands; nothing sets it today. */
function groupCustomerOrders(rows) {
  const byId = new Map();
  (rows || []).forEach(o => {
    if (!o || !o.id) return;
    let g = byId.get(o.id);
    if (!g) { g = { ...o, shipments: [] }; byId.set(o.id, g); }
    if (!g.shippedAt && o.shippedAt) g.shippedAt = o.shippedAt;
    if (!g.deliveredAt && o.deliveredAt) g.deliveredAt = o.deliveredAt;
    const nums = typeof splitTrackingNumbers === "function" ? splitTrackingNumbers(o.tracking) : (o.tracking ? [o.tracking] : []);
    nums.forEach(t => {
      if (g.shipments.some(s => s.tracking.toUpperCase() === t.toUpperCase())) return;
      g.shipments.push({ carrier: o.carrier || "", tracking: t, status: o.status, shipmentStatus: o.shipmentStatus || "" });
    });
    if (!g.carrier && o.carrier) g.carrier = o.carrier;
  });
  return [...byId.values()];
}

// The order's headline stage = its least-advanced box, so one box still on the
// truck never makes the whole order read "จัดส่งสำเร็จ".
function customerOrderStage(order) {
  const ships = order.shipments || [];
  if (!ships.length) return shipmentStageIndex(order.status, "");
  return Math.min(...ships.map(s => shipmentStageIndex(s.status || order.status, s.shipmentStatus)));
}

function CustomerOrderCard({ order, onOpen }) {
  const idx = customerOrderStage(order);
  const stage = SHIPMENT_STAGES[idx];
  const first = order.shipments[0];
  const cfg = resolveCarrier(first ? first.carrier : order.carrier);
  return (
    <button onClick={onOpen} className="trk-result">
      {cfg ? <CarrierLogo cfg={cfg} size={40}/> : <span className="trk-result-ph"><Icons.Box size={18}/></span>}
      <span style={{ flex: 1, minWidth: 0 }}>
        <span className="trk-result-id">{order.id}</span>
        <span className="trk-result-sub">
          {order.shipments.length > 1 ? order.shipments.length + " พัสดุ" : (first ? first.tracking : "ยังไม่มีเลขพัสดุ")}
          {order.date ? " · " + order.date : ""}
        </span>
      </span>
      <span className={"trk-pill" + (idx >= 2 ? " is-ship" : "")}>{stage.label}</span>
      <Icons.Chev size={14} style={{ color: "var(--muted)", flexShrink: 0 }}/>
    </button>
  );
}

function trkCopyText(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(() => true, () => false);
  // LINE / older in-app WebViews: no async clipboard — fall back to a selection copy.
  try {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy"); document.body.removeChild(ta);
    return Promise.resolve(ok);
  } catch (e) { return Promise.resolve(false); }
}

// ISO timestamp → "12 ต.ค. 2567 10:30 น." (Asia/Bangkok). Empty for anything unparseable.
function trkDateTime(iso, withTime) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  const d = new Date(t + 7 * 3600 * 1000);
  const day = isoToThai(d.toISOString().slice(0, 10));
  return withTime ? day + " " + d.toISOString().slice(11, 16) + " น." : day;
}

const TrkCopyIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/></svg>
);
const TrkOutIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>
);

/* The selected box: carrier card (logo, name, number + copy) and the orange button. */
function CustomerShipment({ shipment, ctaRef }) {
  const link = carrierTrackLink(shipment.carrier, shipment.tracking);
  const cfg = link.cfg;
  const num = link.tracking || shipment.tracking;
  const [copied, setCopied] = useStateTrk(false);
  const copy = () => trkCopyText(num).then(ok => { if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1800); } });
  const name = cfg ? (cfg.ctaName || cfg.name) : "ขนส่ง";
  return (
    <>
      <section className="trk-card trk-carrier-card">
        <div className="trk-carrier">
          {cfg && <CarrierLogo cfg={cfg} size={52}/>}
          <div style={{ minWidth: 0 }}>
            <div className="trk-carrier-name">{cfg ? cfg.name : "ยังไม่ระบุขนส่ง"}</div>
            <div className="trk-label">บริษัทขนส่งสินค้า</div>
          </div>
        </div>
        <div className="trk-numbox">
          <div style={{ minWidth: 0 }}>
            <div className="trk-label">หมายเลขพัสดุ</div>
            <div className="trk-num">{num}</div>
          </div>
          <button type="button" className={"trk-copy" + (copied ? " is-ok" : "")} onClick={copy} aria-label="คัดลอกเลขพัสดุ" title="คัดลอกเลขพัสดุ">
            {copied ? <Icons.Check size={18}/> : <TrkCopyIcon/>}
          </button>
        </div>
        {copied && <div className="trk-copied" role="status">คัดลอกเลขพัสดุแล้ว</div>}
      </section>

      {link.url ? (
        <>
          {!link.deepLink && (
            <div className="trk-hint-box">เว็บไซต์ {name} ไม่รองรับการกรอกเลขอัตโนมัติ — กดปุ่มด้านล่าง ระบบจะคัดลอกเลขให้ แล้ววางในช่องค้นหาของ {name}</div>
          )}
          <a ref={ctaRef} className="trk-cta" href={link.url} target="_blank" rel="noopener noreferrer"
            onClick={() => { if (!link.deepLink) trkCopyText(num); }}>
            <span aria-hidden="true">🚚</span> ติดตามพัสดุกับ {name} <TrkOutIcon/>
          </a>
          <div className="trk-cta-note">กดเพื่อตรวจสอบสถานะล่าสุดจากบริษัทขนส่ง</div>
        </>
      ) : (
        <div className="trk-hint-box">นำเลขพัสดุด้านบนไปตรวจสอบที่เว็บไซต์หรือแอปของ {cfg ? cfg.name : "บริษัทขนส่ง"}</div>
      )}
    </>
  );
}

function CustomerOrderDetail({ order, store, onBack }) {
  const idx = customerOrderStage(order);
  const ships = order.shipments || [];
  const hasHelpPhone = !!storeTelHref(store.sender?.phone);
  const [pick, setPick] = useStateTrk(0);
  const cur = ships[Math.min(pick, ships.length - 1)] || null;
  const delivered = SHIPMENT_STAGES[idx].id === "delivered";
  const preparing = !ships.length && idx < 2;
  const shippedOn = trkDateTime(order.shippedAt, false);
  const deliveredOn = trkDateTime(order.deliveredAt, false);

  // Sticky mobile CTA: only while the in-page button is scrolled out of view.
  const ctaRef = useRefTrk(null);
  const [showSticky, setShowSticky] = useStateTrk(false);
  useEffectTrk(() => {
    const el = ctaRef.current;
    if (!el || typeof IntersectionObserver !== "function") return;
    const io = new IntersectionObserver(([e]) => setShowSticky(!e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [order.id, pick]);
  const curLink = cur ? carrierTrackLink(cur.carrier, cur.tracking) : null;

  const pill = delivered ? { cls: "is-ok", text: "จัดส่งสำเร็จแล้ว", icon: <Icons.Check size={14} stroke={2.6}/> }
    : preparing ? { cls: "is-wait", text: "กำลังเตรียมจัดส่ง", icon: <Icons.History size={14}/> }
    : { cls: "is-ship", text: idx >= 2 ? SHIPMENT_STAGES[idx].label + (idx === 2 ? "แล้ว" : "") : SHIPMENT_STAGES[idx].label, icon: <Icons.Truck size={14}/> };
  const dateLine = delivered && deliveredOn ? "รับสินค้าเมื่อ " + deliveredOn
    : idx >= 2 && shippedOn ? "จัดส่งเมื่อ " + shippedOn
    : order.date ? "สั่งซื้อเมื่อ " + order.date : "";

  // Timeline: the shop's three steps collapse into one once handed over (as the
  // reference design shows), then every carrier stage. Only real stamps get a date.
  const stepFrom = idx >= 2 ? 2 : 0;
  const stepTime = (id) => id === "handed_over" ? trkDateTime(order.shippedAt, true) : id === "delivered" ? trkDateTime(order.deliveredAt, true) : "";

  return (
    <div className={"trk-page" + (curLink && curLink.url ? " has-sticky" : "")}>
      <header className="trk-bar">
        <div className="trk-bar-in">
          <span className="trk-wordmark"><b>PS</b> <i>TACTICAL</i></span>
        </div>
      </header>
      <div className="trk-wrap">
        <button onClick={onBack} className="trk-back"><span aria-hidden="true">←</span> กลับไปค้นหาออเดอร์</button>

        <div className="trk-head">
          <div style={{ minWidth: 0 }}>
            <div className="trk-label">คำสั่งซื้อ</div>
            <div className="trk-order-id">{order.id}</div>
          </div>
          <div className="trk-head-r">
            <span className={"trk-pill2 " + pill.cls}>{pill.icon}{pill.text}</span>
            {dateLine && <div className="trk-head-date">{dateLine}</div>}
          </div>
        </div>

        {preparing || !cur ? (
          <section className="trk-card trk-empty">
            <div className="trk-empty-ic"><Icons.Box size={40}/></div>
            {preparing ? <>
              <div className="trk-empty-t">ร้านค้ากำลังเตรียมจัดส่ง</div>
              <div className="trk-empty-s">เรากำลังแพ็คสินค้าให้คุณ<br/>เมื่อจัดส่งแล้วจะแสดงเลขพัสดุที่นี่ทันที</div>
            </> : <>
              {/* Marked shipped but no number saved yet — never contradict the pill. */}
              <div className="trk-empty-t">ร้านส่งพัสดุแล้ว</div>
              <div className="trk-empty-s">เลขพัสดุจะแสดงที่นี่ทันที<br/>เมื่อร้านบันทึกเลขพัสดุเรียบร้อย</div>
            </>}
          </section>
        ) : (
          <CustomerShipment key={cur.tracking} shipment={cur} ctaRef={ctaRef}/>
        )}

        {ships.length > 1 && (
          <section className="trk-boxes">
            <h3 className="trk-h">พัสดุทั้งหมด ({ships.length} กล่อง)</h3>
            {ships.map((s, i) => {
              const cfg = resolveCarrier(s.carrier);
              return (
                <button key={s.tracking} type="button" className={"trk-box" + (i === pick ? " is-sel" : "")} aria-pressed={i === pick}
                  onClick={() => { setPick(i); window.scrollTo({ top: 0, behavior: "smooth" }); }}>
                  {cfg && <CarrierLogo cfg={cfg} size={40}/>}
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span className="trk-box-n">พัสดุที่ {i + 1} จาก {ships.length}</span>
                    <span className="trk-box-c">{cfg ? cfg.name : "ขนส่ง"}</span>
                    <span className="trk-box-t">{s.tracking}</span>
                  </span>
                  <Icons.Chev size={16} style={{ color: "#9a9a9a", flexShrink: 0 }}/>
                </button>
              );
            })}
          </section>
        )}

        <section className="trk-card">
          <h3 className="trk-h" style={{ marginTop: 0 }}>สถานะการจัดส่ง</h3>
          <ol className="trk-steps">
            {SHIPMENT_STAGES.slice(stepFrom).map((s, j) => {
              const i = j + stepFrom;
              const done = i <= idx;
              const time = done ? stepTime(s.id) : "";
              return (
                <li key={s.id} className={"trk-step" + (done ? " is-done" : "") + (i === idx ? " is-cur" : "")}>
                  <span className="trk-step-dot">{done ? <Icons.Check size={14} stroke={2.8}/> : null}</span>
                  <span>
                    <span className="trk-step-l">{s.id === "handed_over" && done ? "ส่งให้ขนส่งแล้ว" : s.label}</span>
                    {time && <span className="trk-step-t">{time}</span>}
                  </span>
                </li>
              );
            })}
          </ol>
          {idx >= 2 && !delivered && (
            <div className="trk-note">สถานะระหว่างทางและการนำจ่ายดูได้ล่าสุดจากปุ่ม “ติดตามพัสดุ” ด้านบน</div>
          )}
        </section>

        {hasHelpPhone && (
          <div className="trk-help">มีคำถามเพิ่มเติม ติดต่อ {store.name || "ร้านค้า"} <StoreHelpPhone store={store}/></div>
        )}
      </div>

      {curLink && curLink.url && (
        <div className={"trk-sticky" + (showSticky ? " is-on" : "")} aria-hidden={!showSticky}>
          <a className="trk-cta" href={curLink.url} target="_blank" rel="noopener noreferrer" tabIndex={showSticky ? 0 : -1}
            onClick={() => { if (!curLink.deepLink) trkCopyText(curLink.tracking); }}>
            <span aria-hidden="true">🚚</span> ติดตามพัสดุกับ {curLink.cfg.ctaName || curLink.cfg.name} <TrkOutIcon/>
          </a>
        </div>
      )}
    </div>
  );
}

/* ============ ORDER ALERTS — "check this order carefully" ============
   When an order arrives from ANOTHER device, or someone else edits / cancels one
   that is still waiting (รอแพ็ค / พร้อมส่ง), every device that works orders shows
   a sticky alert telling staff to re-check the goods, with exactly what changed.

   Only REMOTE changes alert: the realtime reloads in supabase.jsx dispatch their
   change events with detail.remote, and local writers fire the plain event — on
   which the watcher silently re-baselines. Ids this device wrote in the last 15 s
   (markOrderTouched) are skipped too, so the server echo of our own write is
   never mistaken for someone else's edit. Status moves (แพ็คแล้ว, ส่งแล้ว) are
   workflow, not edits, and never alert.

   Alerts are per device, kept in localStorage until acknowledged (รับทราบ), so a
   reload can't swallow one that nobody has looked at yet. */
const ORDER_ALERTS_KEY = "ims_order_alerts_v1";
const ORDER_ALERT_SOUND_KEY = "ims_order_alert_sound";
const ORDER_ALERT_MAX = 30;

function loadOrderAlerts() {
  try { const a = JSON.parse(localStorage.getItem(ORDER_ALERTS_KEY) || "[]"); return Array.isArray(a) ? a : []; }
  catch (e) { return []; }
}
function _saveOrderAlerts(list) {
  try { localStorage.setItem(ORDER_ALERTS_KEY, JSON.stringify(list.slice(0, ORDER_ALERT_MAX))); } catch (e) {}
  window.dispatchEvent(new CustomEvent("ims-order-alerts-change"));
}
function ackOrderAlert(orderId) {
  _saveOrderAlerts(loadOrderAlerts().filter(a => a.id !== orderId));
  if (typeof ackPackEdit === "function") ackPackEdit(orderId);
}
function ackAllOrderAlerts() { _saveOrderAlerts([]); }

/* Auto-close an alert ONLY when the work it asked for provably happened: the
   order was packed AFTER the alert. Packing (แพ็คเสร็จ) is the step where the
   packer ticks/scans every line against the order, i.e. exactly the re-check a
   new/edit alert asks for. Proof is a NEW pack stamp — order.packedAt differs
   from the one recorded when the alert was raised (`pk`) — so device clocks
   never matter, and an order edited AFTER it was packed keeps its alert until it
   is packed again. Not closed automatically:
     • alerts without a recorded stamp (a push folded after the order had moved
       on) — we can't tell whether the pack came before or after the change;
     • cancel alerts — putting picked goods back on the shelf leaves no record;
     • an order that went back to รอแพ็ค, or vanished.
   Returns the number closed. */
function _orderAlertDone(a, byId) {
  if (!a || a.kind === "removed" || typeof a.pk !== "string") return false;
  const o = byId[a.id];
  if (!o || !o.packedAt || String(o.packedAt) === a.pk) return false;
  return o.status === "packed" || o.status === "shipped" || o.status === "delivered";
}
function closeDoneOrderAlerts() {
  const list = loadOrderAlerts();
  if (!list.length || typeof buildOrders !== "function") return 0;
  const byId = {};
  (buildOrders() || []).forEach(o => { if (o && o.id) byId[o.id] = o; });
  const keep = list.filter(a => !_orderAlertDone(a, byId));
  if (keep.length !== list.length) _saveOrderAlerts(keep);
  return list.length - keep.length;
}
function orderAlertSoundOn() { try { return localStorage.getItem(ORDER_ALERT_SOUND_KEY) !== "0"; } catch (e) { return true; } }
function setOrderAlertSound(on) { try { localStorage.setItem(ORDER_ALERT_SOUND_KEY, on ? "1" : "0"); } catch (e) {} }

// Roles that never handle orders (no จัดส่ง / แพ็ค / ติดตาม page) get no alerts.
function orderAlertsAllowed() {
  if (typeof canOpenPage !== "function") return true;
  return ["outbound", "pack", "tracking"].some(id => canOpenPage(id));
}

// sku → qty for one order, from the same source the packer's pick list uses
// (lineItems + เพิ่มรายการ, or the label's items for label-born orders).
function _orderAlertItems(o) {
  const src = (typeof _packSourceItems === "function") ? _packSourceItems(o)
    : (Array.isArray(o.lineItems) ? o.lineItems : []);
  const m = {};
  (src || []).forEach(li => {
    if (!li || !li.sku) return;
    const q = Math.max(0, Math.round(Number(li.qty) || 0));
    if (q) m[li.sku] = (m[li.sku] || 0) + q;
  });
  return m;
}
function _orderAlertName(sku) {
  const p = (typeof PRODUCTS !== "undefined") ? PRODUCTS.find(x => x.sku === sku) : null;
  return (p && p.name) || sku;
}

/* One snapshot of everything an alert could be about. `st` holds every known id's
   class: "p" pending, "b" blank label draft, "x:<status>" anything else. Only
   pending orders get a full fingerprint — nothing else is worth re-checking. */
function _orderAlertSnap() {
  const notes = (typeof loadPackOrderNotes === "function") ? loadPackOrderNotes() : {};
  const st = {}, pend = {};
  (typeof buildOrders === "function" ? buildOrders() : []).forEach(o => {
    if (!o || !o.id) return;
    const pending = (typeof isPendingOrder === "function") ? isPendingOrder(o) : (o.status === "picking" || o.status === "packed");
    st[o.id] = pending ? "p" : ((typeof isBlankDraftOrder === "function" && isBlankDraftOrder(o)) ? "b" : ("x:" + (o.status || "")));
    if (!pending) return;
    const n = notes[o.id];
    pend[o.id] = {
      src: o.__fromLabel ? "label" : "row",
      short: (typeof orderShortId === "function") ? orderShortId(o) : o.id,
      customer: (typeof orderCustomerText === "function") ? orderCustomerText(o) : (o.customer || ""),
      channel: (typeof orderChannelLabel === "function") ? orderChannelLabel(o) : (o.channel || ""),
      status: o.status,
      items: _orderAlertItems(o),
      // An address typed on the pack screen lives in the `shipTo` override and wins.
      name: String((o.shipTo && o.shipTo.name) || o.customer || "").trim(),
      phone: String((o.shipTo && o.shipTo.phone) || o.phone || "").replace(/\D/g, ""),
      addr: String((o.shipTo && o.shipTo.addr) || o.shippingAddr || "").trim(),
      docs: String(o.docsMark || ""),
      note: String(o.note || "").trim(),
      cod: Number(o.codAmount) || 0,
      carrier: String(o.carrier || "").trim(),
      pnote: (n && n.text) ? String(n.text) : "",
      pk: String(o.packedAt || ""),
    };
  });
  return { st, pend };
}

function _orderAlertItemList(items) {
  return Object.keys(items).map(sku => ({ sku, name: _orderAlertName(sku), qty: items[sku] }));
}

function _orderAlertStatusTh(st) {
  return (typeof ORDER_STATUS_TH === "object" && ORDER_STATUS_TH[st]) || st || "—";
}
// Order fields an alert reports, in the order the review screen lists them.
const ORDER_ALERT_FIELDS = [
  { k: "name",    label: "ชื่อลูกค้า" },
  { k: "phone",   label: "เบอร์โทร" },
  { k: "addr",    label: "ที่อยู่จัดส่ง" },
  { k: "carrier", label: "ขนส่ง" },
  { k: "cod",     label: "ยอด COD", fmt: (v) => v ? Number(v).toLocaleString() + " ฿" : "ไม่เก็บเงินปลายทาง" },
  { k: "note",    label: "หมายเหตุ" },
  { k: "pnote",   label: "โน้ตออร์เดอร์" },
  // docsMark = "<what>|<iso>" — show the action + time, never the raw stamp.
  { k: "docs",    label: "ใบปะหน้า / ไฟล์แนบ", fmt: (v) => {
      if (!v) return "—";
      const i = v.lastIndexOf("|"), t = new Date(v.slice(i + 1));
      return v.slice(0, i) + (isNaN(t) ? "" : " " + t.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" }));
    } },
];

/* prev → next snapshot → alert records.
   mode "remote" (default): changes made elsewhere — ids THIS device just wrote are skipped.
   mode "local": the opposite — ONLY those ids, i.e. this device's own edit, which
   is what gets pushed to every other device (order-push). */
function _orderAlertDiff(prev, next, mode) {
  const out = [];
  const now = Date.now();
  const mine = (id) => typeof orderTouchedRecently === "function" && orderTouchedRecently(id);
  const touched = (id) => mode === "local" ? !mine(id) : mine(id);
  const base = (id, s) => ({ id, at: now, short: s.short, customer: s.customer, channel: s.channel, status: s.status, pk: s.pk });
  Object.keys(next.pend).forEach(id => {
    if (touched(id)) return;
    const n = next.pend[id], p = prev.pend[id];
    if (!p) {
      const was = prev.st[id];
      if (!was || was === "b") out.push({ ...base(id, n), kind: "new", items: _orderAlertItemList(n.items) });
      else out.push({ ...base(id, n), kind: "edit", items: _orderAlertItemList(n.items), diff: [],
        fields: [{ k: "status", label: "สถานะ", from: _orderAlertStatusTh(was.slice(2)), to: _orderAlertStatusTh(n.status) }] });
      return;
    }
    // The same id can be served by its label copy or its orders-table copy
    // (buildOrders lets the label win once one exists). They carry different
    // field sets — name from the recipient, items without custom lines — so a
    // flip of the winning source is not an edit: just re-baseline.
    if (p.src !== n.src) return;
    const diff = [];
    new Set([...Object.keys(p.items), ...Object.keys(n.items)]).forEach(sku => {
      const a = p.items[sku] || 0, b = n.items[sku] || 0;
      if (a !== b) diff.push({ sku, name: _orderAlertName(sku), from: a, to: b });
    });
    // Every changed field keeps BOTH values, so the review screen can show
    // exactly what it was and what it is now.
    // A field going from EMPTY (or a label placeholder name) to a value is the
    // system filling it in — label OCR backfill, first label attach — not
    // someone changing it. Alerting on those flagged every freshly-read Shopee
    // order as "edited" on every device. COD and packer notes stay: there the
    // first value is itself news.
    const blank = (k, v) => v === "" || v === undefined || v === null
      || (k === "name" && typeof isLabelPlaceholderName === "function" && isLabelPlaceholderName(v));
    const fields = ORDER_ALERT_FIELDS
      .filter(f => p[f.k] !== n[f.k])
      .filter(f => f.k === "cod" || f.k === "pnote" || !blank(f.k, p[f.k]))
      .map(f => ({ k: f.k, label: f.label, from: f.fmt ? f.fmt(p[f.k]) : p[f.k], to: f.fmt ? f.fmt(n[f.k]) : n[f.k] }));
    if (!diff.length && !fields.length) return;
    out.push({ ...base(id, n), kind: "edit", items: _orderAlertItemList(n.items), diff, fields });
  });
  // A label draft that gets its real SO number changes id (orderIdForLabel), which
  // looks like "one order gone + one new" — the new card is enough, no cancel.
  const freshCustomers = new Set(out.filter(a => a.kind === "new").map(a => a.customer));
  Object.keys(prev.pend).forEach(id => {
    if (next.pend[id] || next.st[id]) return;   // still there (maybe shipped) → not a cancel
    if (touched(id) || freshCustomers.has(prev.pend[id].customer)) return;
    out.push({ ...base(id, prev.pend[id]), kind: "removed", items: _orderAlertItemList(prev.pend[id].items) });
  });
  return out;
}

/* Fold fresh alerts into the unacknowledged list — one card per order. */
function _mergeOrderAlerts(list, fresh) {
  const next = list.slice();
  fresh.forEach(a => {
    const i = next.findIndex(x => x.id === a.id);
    if (i < 0) { next.unshift(a); return; }
    const old = next[i];
    let merged;
    if (a.kind === "removed") merged = { ...a };
    // Not looked at yet → still "new"; the card simply shows the current contents.
    else if (old.kind === "new" || old.kind === "removed") merged = { ...a, kind: "new", diff: undefined, fields: undefined };
    else {
      // edit after edit: keep each sku's ORIGINAL qty so the card shows the net change.
      const dm = {};
      (old.diff || []).forEach(d => { dm[d.sku] = { ...d }; });
      (a.diff || []).forEach(d => { dm[d.sku] = dm[d.sku] ? { ...dm[d.sku], to: d.to } : { ...d }; });
      const fm = {};
      (old.fields || []).forEach(f => { fm[f.k] = { ...f }; });
      (a.fields || []).forEach(f => { fm[f.k] = fm[f.k] ? { ...fm[f.k], to: f.to } : { ...f }; });
      merged = { ...a, diff: Object.values(dm).filter(d => d.from !== d.to), fields: Object.values(fm).filter(f => f.from !== f.to) };
    }
    next.splice(i, 1);
    next.unshift(merged);
  });
  return next;
}

let _oaAudio = null;
function _orderAlertAudio() {
  try {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    if (!_oaAudio) _oaAudio = new C();
    if (_oaAudio.state === "suspended") _oaAudio.resume().catch(() => {});
    return _oaAudio;
  } catch (e) { return null; }
}
// Browsers only let audio start after a user gesture — warm the context on the first tap.
window.addEventListener("pointerdown", function _oaUnlock() {
  window.removeEventListener("pointerdown", _oaUnlock);
  _orderAlertAudio();
}, { passive: true });
function _orderAlertChime(urgent) {
  if (!orderAlertSoundOn()) return;
  const ctx = _orderAlertAudio();
  if (!ctx) return;
  try {
    const t = ctx.currentTime;
    const notes = urgent ? [[784, 0], [523, 0.22], [784, 0.44], [523, 0.66]] : [[880, 0], [1175, 0.16], [1568, 0.32]];
    notes.forEach(([f, d]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + d);
      g.gain.exponentialRampToValueAtTime(0.28, t + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.34);
      o.connect(g); g.connect(ctx.destination);
      o.start(t + d); o.stop(t + d + 0.4);
    });
  } catch (e) {}
}

const ORDER_ALERT_KIND = {
  new:     { tag: "ออร์เดอร์ใหม่",   msg: "ตรวจสอบรายการ แล้วเช็คสินค้า (รุ่น · สี · ไซซ์ · จำนวน) ให้ตรงก่อนแพ็ค" },
  edit:    { tag: "มีการแก้ไข",      msg: "ออร์เดอร์นี้ถูกแก้ไข — เช็คสินค้าใหม่อีกครั้ง ถ้าแพ็คไปแล้วให้เปิดกล่องตรวจ" },
  removed: { tag: "ยกเลิก / ลบแล้ว", msg: "ห้ามส่งออร์เดอร์นี้ ถ้าหยิบสินค้าไว้แล้วให้นำกลับที่เดิม" },
};

// System notification while the app is in the background (permission is opt-in
// from the alert panel). Goes through the service worker when there is one —
// Android Chrome refuses `new Notification()` from a page.
function _orderAlertSystemNotify(fresh) {
  try {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    if (document.visibilityState === "visible") return;
    const a = fresh[0];
    const k = ORDER_ALERT_KIND[a.kind] || ORDER_ALERT_KIND.new;
    const title = fresh.length > 1 ? fresh.length + " ออร์เดอร์ต้องตรวจสอบ" : k.tag + " · " + a.short;
    const opts = { body: (a.customer ? a.customer + " — " : "") + k.msg, tag: "ims-order-" + a.id, icon: "/icon-192.png", badge: "/favicon-32.png", renotify: true };
    const plain = () => { try { new Notification(title, opts); } catch (e) {} };
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
      navigator.serviceWorker.getRegistration().then(reg => {
        if (reg && reg.showNotification) reg.showNotification(title, opts).catch(plain);
        else plain();
      }).catch(plain);
    } else plain();
  } catch (e) {}
}

/* Outgoing pushes, coalesced: one save fires several change events (order row,
   label, overrides), and an edit right after creating an order should stay ONE
   "new" notification. Sent ~2.5 s after the last change. */
let _oaPushQueue = [];
let _oaPushTimer = null;
/* Telegram / web push cut each field to ~48–60 chars, and a Thai address is
   longer — the changed tail (house no., postcode) was cut off, so the message
   said "address changed" without showing what. For the outgoing push only, drop
   the shared start of from/to and keep a little context before the change. The
   in-app card still shows both values in full. */
function _pushFocusChange(from, to) {
  const a = String(from == null ? "" : from), b = String(to == null ? "" : to);
  if (a.length <= 44 && b.length <= 44) return [a, b];
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const cut = Math.max(0, i - 12);
  if (cut < 4) return [a, b];
  return ["…" + a.slice(cut), "…" + b.slice(cut)];
}
function _queueOrderPush(alerts) {
  _oaPushQueue = _mergeOrderAlerts(_oaPushQueue, alerts);
  clearTimeout(_oaPushTimer);
  _oaPushTimer = setTimeout(() => {
    // Focus AFTER merging, so from/to of a merged edit are cut at the same point.
    const batch = _oaPushQueue.slice(0, 5).map(a => !(a.fields && a.fields.length) ? a : {
      ...a, fields: a.fields.map(f => { const [from, to] = _pushFocusChange(f.from, f.to); return { ...f, from, to }; }),
    });
    _oaPushQueue = [];
    if (batch.length && typeof sendOrderPush === "function") sendOrderPush({ alerts: batch });
  }, 2500);
}

function _orderAlertLiveIds() {
  return (typeof buildOrders === "function" ? buildOrders() : []).map(o => o.id);
}

/* The watcher — started once by whichever shell mounts first. */
/* Record an edit ON THE ORDER (override `editMark`, synced to every device), so
   the pack list can flag it everywhere — including the device that made it, one
   that was closed at the time, and the owner's. The live alert alone only reached
   devices that had the app open, minus the editor. editMark is not a watched
   field, so writing it raises no second alert. */
function _stampOrderEdits(alerts) {
  const by = (window.__currentUser && window.__currentUser.name) || "";
  alerts.filter(a => a.kind === "edit").forEach(a => {
    const what = [...(a.diff || []).map(d => d.sku), ...(a.fields || []).map(f => f.label)].slice(0, 6);
    setTimeout(() => { if (typeof setOrderField === "function") setOrderField(a.id, { editMark: { at: Date.now(), by, what } }); }, 0);
  });
}

let _oaStarted = false;
function startOrderAlertWatch() {
  if (_oaStarted) return;
  _oaStarted = true;
  _hookOrderPush();
  let snap = _orderAlertSnap();
  let timer = null;
  const publish = (fresh) => {
    if (!fresh.length) return;
    _saveOrderAlerts(_mergeOrderAlerts(loadOrderAlerts(), fresh));
    _orderAlertChime(fresh.some(a => a.kind !== "new"));
    try { if (navigator.vibrate) navigator.vibrate([180, 80, 180]); } catch (e) {}
    _orderAlertSystemNotify(fresh);
  };
  /* A "cancelled" alert tells staff NOT to ship, so it must be real. An order
     that vanished is re-checked against the server a few seconds later and only
     reported if it is still gone (or carries the deleted tombstone). This is
     what stopped a token-refresh blip (an empty reload) from flagging every
     waiting order as cancelled on 2026-10-12. */
  // Orders that vanished and await confirmation: id → their last pending record.
  // Kept in the baseline meanwhile, so one that comes back is compared with its
  // old self (no alert unless it really changed) instead of reading as new.
  const gone = {};
  const confirmRemoved = (removed) => {
    setTimeout(async () => {
      removed.forEach(a => { delete gone[a.id]; });
      let rows = null;
      try { rows = (typeof dbLoadOrders === "function") ? await dbLoadOrders() : null; } catch (e) {}
      if (!rows || !rows.length) return;               // can't confirm → say nothing
      const live = new Set(_orderAlertLiveIds());
      const inTable = new Set(rows.map(r => r.id));
      const ov = (typeof loadOrderOverrides === "function") ? loadOrderOverrides() : {};
      publish(removed.filter(a => !live.has(a.id) && (!inTable.has(a.id) || (ov[a.id] && ov[a.id].deleted))));
    }, 4000);
  };
  const runDiff = () => {
    timer = null;
    const next = _orderAlertSnap();
    // Everything waiting disappeared at once → a broken load, not N cancels.
    // Keep the old baseline so the recovery doesn't read as N new orders either.
    const had = Object.keys(snap.pend).length;
    if (had >= 3 && !Object.keys(next.pend).length) return;
    Object.keys(gone).forEach(id => {
      if (!snap.pend[id]) { snap.pend[id] = gone[id]; snap.st[id] = "p"; }
    });
    const fresh = orderAlertsAllowed() ? _orderAlertDiff(snap, next) : [];
    const removed = fresh.filter(a => a.kind === "removed" && !gone[a.id]);
    removed.forEach(a => { gone[a.id] = snap.pend[a.id]; });
    snap = next;
    publish(fresh.filter(a => a.kind !== "removed"));
    if (removed.length) confirmRemoved(removed);
  };
  const onChange = (e) => {
    if (e && e.detail && e.detail.remote) {
      // Coalesce a burst (orders row + label + overrides arriving together).
      clearTimeout(timer);
      timer = setTimeout(runDiff, 600);
      return;
    }
    // Our own write: anything remote still waiting is diffed first (ids we just
    // touched are skipped there), then the baseline absorbs the local change —
    // and that change, with its exact before/after, is pushed to the others.
    if (timer) { clearTimeout(timer); runDiff(); }
    const next = _orderAlertSnap();
    const own = _orderAlertDiff(snap, next, "local");
    snap = next;
    if (own.length) { _queueOrderPush(own); _stampOrderEdits(own); }
  };
  ["ims-orders-change", "ims-labels-change", "ims-pack-change"].forEach(ev => window.addEventListener(ev, onChange));
  // Close alerts whose order has since been packed (here or on another device).
  let sweepT = null;
  const sweep = () => { clearTimeout(sweepT); sweepT = setTimeout(closeDoneOrderAlerts, 800); };
  ["ims-orders-change", "ims-labels-change", "ims-order-alerts-change"].forEach(ev => window.addEventListener(ev, sweep));
  sweep();
}

function _oaTime(at) {
  try { return new Date(at).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", hour12: false }); }
  catch (e) { return ""; }
}

/* What the order holds NOW, one row per sku (shelves joined), from the same pick
   lines the packer walks. A cancelled order no longer exists → the alert's copy. */
function _orderAlertLiveRows(alert) {
  const order = (typeof buildOrders === "function" ? buildOrders() : []).find(o => o.id === alert.id);
  if (!order || alert.kind === "removed") {
    return (alert.items || []).map(it => ({ sku: it.sku, name: it.name, qty: it.qty, locs: [] }));
  }
  const by = {};
  const lines = (typeof packLinesForOrder === "function") ? packLinesForOrder(order)
    : _orderAlertItemList(_orderAlertItems(order)).map(it => ({ ...it, loc: "" }));
  lines.forEach(l => {
    const r = by[l.sku] || (by[l.sku] = { sku: l.sku, name: l.name || _orderAlertName(l.sku), qty: 0, locs: [] });
    r.qty += l.qty || 0;
    if (l.loc && l.loc !== "-" && r.locs.indexOf(l.loc) < 0) r.locs.push(l.loc);
  });
  return Object.values(by);
}

const ORDER_CHANGE_TAG = {
  added:   "เพิ่มใหม่",
  qty:     "แก้จำนวน",
  removed: "เอาออก",
  same:    "เหมือนเดิม",
  new:     "ใหม่",
  cancel:  "ยกเลิก",
};

/* Every line of the order, each marked เพิ่มใหม่ / แก้จำนวน / เอาออก / เหมือนเดิม,
   changed lines first, then every changed field as before → after. Shared by
   the review modal and the inline banner (pick list, order drawers). */
function OrderChangeDetail({ alert }) {
  const live = _orderAlertLiveRows(alert);
  const dm = {};
  (alert.diff || []).forEach(d => { dm[d.sku] = d; });
  let rows;
  if (alert.kind === "removed") rows = live.map(r => ({ ...r, st: "cancel" }));
  else if (alert.kind === "new") rows = live.map(r => ({ ...r, st: "new" }));
  else {
    rows = live.map(r => {
      const d = dm[r.sku];
      if (!d) return { ...r, st: "same" };
      return d.from === 0 ? { ...r, st: "added" } : { ...r, st: "qty", from: d.from };
    });
    // Lines taken out are no longer in the order — show them struck through.
    (alert.diff || []).filter(d => d.to === 0 && !live.some(r => r.sku === d.sku))
      .forEach(d => rows.push({ sku: d.sku, name: d.name || _orderAlertName(d.sku), qty: 0, from: d.from, locs: [], st: "removed" }));
    const rank = { added: 0, qty: 1, removed: 2, same: 3 };
    rows.sort((a, b) => rank[a.st] - rank[b.st]);
  }
  const count = (st) => rows.filter(r => r.st === st).length;
  const fields = alert.fields || [];
  const pieces = rows.filter(r => r.st !== "removed").reduce((s, r) => s + (r.qty || 0), 0);

  return (
    <div className="ocd">
      {alert.kind === "edit" && (
        <div className="ocd-legend">
          {count("added") > 0 && <span className="ocd-chip added">เพิ่มใหม่ {count("added")}</span>}
          {count("qty") > 0 && <span className="ocd-chip qty">แก้จำนวน {count("qty")}</span>}
          {count("removed") > 0 && <span className="ocd-chip removed">เอาออก {count("removed")}</span>}
          {fields.length > 0 && <span className="ocd-chip field">แก้ข้อมูล {fields.length}</span>}
          {count("same") > 0 && <span className="ocd-chip same">เหมือนเดิม {count("same")}</span>}
        </div>
      )}
      {rows.length > 0 && (
        <div className="ocd-sec">
          <div className="ocd-sec-h">รายการสินค้า <span>{rows.filter(r => r.st !== "removed").length} รายการ · {pieces} ชิ้น</span></div>
          <div className="ocd-rows">
            {rows.map(r => (
              <div key={r.sku + r.st} className={"ocd-row ocd-st-" + r.st}>
                <span className="ocd-tag">{ORDER_CHANGE_TAG[r.st]}</span>
                <div className="ocd-main">
                  <div className="ocd-name">{r.name}</div>
                  <div className="ocd-sku"><span className="mono">{r.sku}</span>{r.locs.length ? " · " + r.locs.join(", ") : ""}</div>
                </div>
                <div className="ocd-qty tnum">
                  {r.st === "qty" ? <><s>{r.from}</s><span className="ocd-arrow">→</span><b>{r.qty}</b></>
                    : r.st === "removed" ? <s>×{r.from}</s>
                    : <b>×{r.qty}</b>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {fields.length > 0 && (
        <div className="ocd-sec">
          <div className="ocd-sec-h">ข้อมูลที่แก้ไข</div>
          <div className="ocd-fields">
            {fields.map(f => (
              <div key={f.k} className="ocd-field">
                <div className="ocd-flabel">{f.label}</div>
                <div className="ocd-fvals">
                  <span className="ocd-from">{String(f.from || "") || "(ว่าง)"}</span>
                  <span className="ocd-arrow">→</span>
                  <span className="ocd-to">{String(f.to || "") || "(ลบออก)"}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function _orderAlertKindOf(a) { return ORDER_ALERT_KIND[a.kind] || ORDER_ALERT_KIND.new; }

/* Full-screen review of one alert — what the "ตรวจสอบ" button opens. */
function OrderChangeReview({ alert, onClose, onOpen, mobile }) {
  const k = _orderAlertKindOf(alert);
  useEffectTrk(() => {
    const h = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  return (
    <>
      <div className="ocr-backdrop no-print" onClick={onClose}/>
      <div className={"ocr-modal no-print oa-" + alert.kind + (mobile ? " ocr-mobile" : "")} role="dialog" aria-modal="true">
        <div className="ocr-head">
          <div style={{ minWidth: 0 }}>
            <div className="ocr-eyebrow"><span className="oa-tag">{k.tag}</span><span className="tnum">{_oaTime(alert.at)}</span></div>
            <div className="ocr-id">{alert.short}</div>
            <div className="oa-sub">{[alert.customer, alert.channel].filter(Boolean).join(" · ")}</div>
          </div>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="ปิด"><Icons.X/></button>
        </div>
        <div className="ocr-body">
          <div className="oa-msg"><Icons.Warn size={13}/><span>{k.msg}</span></div>
          <OrderChangeDetail alert={alert}/>
        </div>
        <div className="ocr-foot">
          {alert.kind !== "removed" && onOpen && (
            <button type="button" className="btn" onClick={() => { onClose(); onOpen(alert); }}>
              {alert.status === "picking" ? "ไปหน้าแพ็ค" : "เปิดออร์เดอร์"}
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={() => { ackOrderAlert(alert.id); onClose(); }}>
            <Icons.Check size={14}/> {alert.kind === "removed" ? "รับทราบ" : "ตรวจสอบแล้ว"}
          </button>
        </div>
      </div>
    </>
  );
}

/* Inline version for the screens an order is worked on (mobile pick list, order
   detail drawers): while an alert for this order is unacknowledged, show what
   changed right above the work. */
function OrderChangeBanner({ orderId }) {
  const find = () => loadOrderAlerts().find(a => a.id === orderId) || null;
  const [alert, setAlert] = useStateTrk(find);
  useEffectTrk(() => {
    const h = () => setAlert(find());
    h();
    window.addEventListener("ims-order-alerts-change", h);
    window.addEventListener("ims-orders-change", h);
    return () => {
      window.removeEventListener("ims-order-alerts-change", h);
      window.removeEventListener("ims-orders-change", h);
    };
  }, [orderId]);
  if (!alert || alert.kind === "removed") return null;
  const k = _orderAlertKindOf(alert);
  return (
    <div className={"ocb oa-" + alert.kind}>
      <div className="ocb-head">
        <span className="oa-tag">{k.tag}</span>
        <span className="ocb-msg">{alert.kind === "new" ? "ตรวจสอบทุกรายการให้ตรงก่อนแพ็ค" : "รายการที่ถูกแก้ไขอยู่ด้านล่าง — เช็คสินค้าใหม่อีกครั้ง"}</span>
      </div>
      {alert.kind === "edit" && <OrderChangeDetail alert={alert}/>}
      <button type="button" className="btn btn-primary btn-sm ocb-ack" onClick={() => ackOrderAlert(alert.id)}>
        <Icons.Check size={13}/> ตรวจสอบแล้ว
      </button>
    </div>
  );
}

/* ============ WEB PUSH — order alerts on a locked / closed phone ============
   Opt-in per device. The device that edits an order pushes its alert through
   the order-push Edge Function to every OTHER subscribed device; sw.js shows it
   in the notification tray and keeps the alert in IndexedDB ("ims-push" inbox),
   which pullPushInbox() folds into the alert list when the app opens.
   iPhone/iPad: web push only exists for a Home-Screen app (iOS 16.4+). */
const ORDER_PUSH_VAPID_PUBLIC = "BHiVkynApe2Nsr-R-EOiX2J4PLzfKFYXOfvpdH56PrhieyorKOjatWUs6TCFO23_VnNnl4gvN3L9Qe4NJSL9V7w";
const ORDER_PUSH_ON_KEY = "ims_push_on";

function _isIOS() {
  const ua = navigator.userAgent || "";
  return /iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}
function _isStandalone() {
  try { return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true; }
  catch (e) { return false; }
}
function orderPushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}
/* "on" | "off" | "denied" | "install" (iPhone in Safari) | "unsupported" */
function orderPushState() {
  if (_isIOS() && !_isStandalone()) return "install";
  if (!orderPushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  let on = false;
  try { on = localStorage.getItem(ORDER_PUSH_ON_KEY) === "1"; } catch (e) {}
  return (on && Notification.permission === "granted") ? "on" : "off";
}
function _pushStateChanged() { window.dispatchEvent(new CustomEvent("ims-push-state")); }
function _b64urlBytes(s) {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function _pushSubscription(create) {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub && create) {
    const opts = { userVisibleOnly: true, applicationServerKey: _b64urlBytes(ORDER_PUSH_VAPID_PUBLIC) };
    try { sub = await reg.pushManager.subscribe(opts); }
    catch (e) {
      // A subscription made with an older key blocks a new one — drop it and retry.
      const old = await reg.pushManager.getSubscription();
      if (old) { await old.unsubscribe().catch(() => {}); sub = await reg.pushManager.subscribe(opts); }
      else throw e;
    }
  }
  return sub;
}
async function enableOrderPush() {
  const st = orderPushState();
  if (st === "install" || st === "unsupported") return { error: st };
  try {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { _pushStateChanged(); return { error: perm === "denied" ? "denied" : "dismissed" }; }
    const sub = await _pushSubscription(true);
    const role = window.__currentUser && window.__currentUser.role;
    const r = (typeof dbRegisterPush === "function") ? await dbRegisterPush(sub, role) : { error: "no db" };
    if (r.error) return r;
    try { localStorage.setItem(ORDER_PUSH_ON_KEY, "1"); } catch (e) {}
    _pushStateChanged();
    return { ok: true };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
}
async function disableOrderPush() {
  try {
    const sub = await _pushSubscription(false);
    if (sub) {
      if (typeof dbUnregisterPush === "function") await dbUnregisterPush(sub.endpoint);
      await sub.unsubscribe().catch(() => {});
    }
  } catch (e) {}
  try { localStorage.removeItem(ORDER_PUSH_ON_KEY); } catch (e) {}
  _pushStateChanged();
}
// On every start: keep this device's row current (the browser may have rotated
// the subscription, or a different person signed in on this phone).
async function refreshOrderPush() {
  if (orderPushState() !== "on") return;
  try {
    const sub = await _pushSubscription(true);
    const role = window.__currentUser && window.__currentUser.role;
    if (sub && typeof dbRegisterPush === "function") await dbRegisterPush(sub, role);
  } catch (e) {}
}

// Read + clear what sw.js stored from pushes (alerts from the last 24 h only).
function _pushInboxDrain() {
  return new Promise((resolve) => {
    if (!("indexedDB" in window)) return resolve([]);
    let req;
    try { req = indexedDB.open("ims-push", 1); } catch (e) { return resolve([]); }
    req.onupgradeneeded = () => req.result.createObjectStore("inbox", { autoIncrement: true });
    req.onerror = () => resolve([]);
    req.onsuccess = () => {
      const db = req.result;
      let rows = [];
      try {
        const tx = db.transaction("inbox", "readwrite");
        const store = tx.objectStore("inbox");
        const all = store.getAll();
        all.onsuccess = () => { rows = all.result || []; store.clear(); };
        tx.oncomplete = () => { db.close(); resolve(rows); };
        tx.onerror = () => { db.close(); resolve([]); };
      } catch (e) { db.close(); resolve([]); }
    };
  });
}
async function pullPushInbox() {
  const rows = await _pushInboxDrain();
  const day = Date.now() - 24 * 3600 * 1000;
  const byId = {};
  (typeof buildOrders === "function" ? buildOrders() : []).forEach(o => { if (o && o.id) byId[o.id] = o; });
  // The push payload has no pack stamp. Take the current one only while the order
  // is still รอแพ็ค — then any later pack is provably after this change. If it is
  // already packed we can't tell which came first, so it stays manual (no pk).
  const alerts = rows.filter(r => r && r.alert && r.alert.id && (r.at || 0) > day).map(r => {
    const a = { ...r.alert };
    delete a.pk;
    const o = byId[a.id];
    if (o && o.status === "picking") a.pk = String(o.packedAt || "");
    return a;
  });
  if (alerts.length && orderAlertsAllowed()) _saveOrderAlerts(_mergeOrderAlerts(loadOrderAlerts(), alerts));
  return alerts.length;
}
function _openOrderAlert(id) {
  if (id) window.dispatchEvent(new CustomEvent("ims-order-alert-open", { detail: { id } }));
}
let _pushHooked = false;
function _hookOrderPush() {
  if (_pushHooked) return;
  _pushHooked = true;
  // Opened by tapping a notification while the app was closed (sw.js → /?oa=<id>).
  let openId = null;
  try {
    const init = (window.__IMS_INIT && window.__IMS_INIT.search) || window.location.search || "";
    openId = new URLSearchParams(init).get("oa");
    if (openId && window.history && window.history.replaceState) {
      const u = new URL(window.location.href); u.searchParams.delete("oa");
      window.history.replaceState(null, "", u.pathname + u.search + u.hash);
    }
  } catch (e) {}
  pullPushInbox().then(() => _openOrderAlert(openId));
  _pushRegAt = Date.now();
  refreshOrderPush();
  if (navigator.serviceWorker && navigator.serviceWorker.addEventListener) {
    navigator.serviceWorker.addEventListener("message", (e) => {
      const d = e.data || {};
      if (d.type === "ims-push-inbox") pullPushInbox();
      if (d.type === "ims-push-open") pullPushInbox().then(() => _openOrderAlert(d.orderId));
    });
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    pullPushInbox();
    _reRegisterPushSoon(false);
  });
  // Signing out drops this device's push row (authSignOut → _dropDevicePush), and
  // this hook runs once per page load — so a sign-out → sign-in without a reload
  // used to leave the phone unregistered while its card still read "เปิดอยู่"
  // (Android staff phones went silent on 2026-10-13). Register again on every
  // sign-in, and on return to the foreground (throttled) as a safety net.
  try {
    if (typeof sb !== "undefined" && sb.auth && sb.auth.onAuthStateChange) {
      sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_IN") _reRegisterPushSoon(true); });
    }
  } catch (e) {}
}
let _pushRegAt = 0;
function _reRegisterPushSoon(force) {
  if (!force && Date.now() - _pushRegAt < 10 * 60 * 1000) return;
  _pushRegAt = Date.now();
  // Give Root a moment to set window.__currentUser for the new session.
  setTimeout(() => { refreshOrderPush(); }, 1500);
}

const ORDER_PUSH_COPY = {
  on:          { title: "แจ้งเตือนออร์เดอร์: เปิดอยู่", sub: "เครื่องนี้จะได้รับแจ้งเตือนแม้ปิดแอปหรือล็อกจอ" },
  off:         { title: "รับแจ้งเตือนออร์เดอร์บนเครื่องนี้", sub: "ออร์เดอร์ใหม่ / ถูกแก้ไข / ยกเลิก — แจ้งแม้ปิดแอปหรือล็อกจอ" },
  install:     { title: "iPhone: ต้องเพิ่มแอปลงหน้าจอโฮมก่อน", sub: "ใน Safari กดปุ่มแชร์ → \"เพิ่มไปยังหน้าจอโฮม\" แล้วเปิดแอปจากไอคอน จากนั้นกดเปิดแจ้งเตือนที่นี่" },
  denied:      { title: "การแจ้งเตือนถูกปิดไว้ในเครื่อง", sub: "เปิดอนุญาตการแจ้งเตือนของเว็บนี้ในการตั้งค่าเบราว์เซอร์/เครื่อง แล้วกลับมาที่นี่" },
  unsupported: { title: "เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือน", sub: "ใช้ Chrome (Android) หรือแอปบนหน้าจอโฮม (iPhone)" },
};

/* On/off card for this device — mobile notification sheet, desktop bell
   popover and (when off) the mobile home screen. */
// `art` (optional) = an illustration URL shown instead of the small bell chip.
function OrderPushToggle({ onDismiss, art }) {
  const [st, setSt] = useStateTrk(() => orderPushState());
  const [busy, setBusy] = useStateTrk(false);
  useEffectTrk(() => {
    const h = () => setSt(orderPushState());
    window.addEventListener("ims-push-state", h);
    document.addEventListener("visibilitychange", h);
    return () => { window.removeEventListener("ims-push-state", h); document.removeEventListener("visibilitychange", h); };
  }, []);
  if (!orderAlertsAllowed()) return null;
  const toast = (m) => window.dispatchEvent(new CustomEvent("ims-toast", { detail: m }));
  const turnOn = async () => {
    setBusy(true);
    const r = await enableOrderPush();
    setBusy(false);
    setSt(orderPushState());
    if (r.ok) toast("เปิดแจ้งเตือนออร์เดอร์บนเครื่องนี้แล้ว");
    else if (r.error === "denied") toast({ msg: "ถูกปฏิเสธการแจ้งเตือน — เปิดอนุญาตในการตั้งค่าเครื่อง", type: "warn" });
    else if (r.error !== "dismissed") toast({ msg: "เปิดแจ้งเตือนไม่สำเร็จ: " + r.error, type: "error" });
  };
  const test = async () => {
    setBusy(true);
    const r = (typeof sendOrderPush === "function") ? await sendOrderPush({ mode: "test" }) : { error: "no fn" };
    setBusy(false);
    if (r.error) toast({ msg: "ส่งทดสอบไม่สำเร็จ: " + r.error, type: "error" });
    else toast("ส่งการแจ้งเตือนทดสอบไปที่ " + (r.data.devices || 0) + " เครื่องของคุณแล้ว");
  };
  const off = async () => { setBusy(true); await disableOrderPush(); setBusy(false); setSt(orderPushState()); };
  const c = ORDER_PUSH_COPY[st] || ORDER_PUSH_COPY.off;
  return (
    <div className={"opt opt-" + st + (art ? " opt-art" : "")}>
      {art ? <img className="opt-art-img" src={art} alt="" width="56" height="56" decoding="async"/> : <span className="opt-ic"><Icons.Bell size={16}/></span>}
      <div className="opt-main">
        <div className="opt-title">{c.title}</div>
        <div className="opt-sub">{c.sub}</div>
        <div className="opt-actions">
          {st === "off" && <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={turnOn}>{busy ? "กำลังเปิด…" : "เปิดการแจ้งเตือน"}</button>}
          {st === "on" && <button type="button" className="btn btn-sm" disabled={busy} onClick={test}>ทดสอบ</button>}
          {st === "on" && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={off}>ปิด</button>}
          {onDismiss && st !== "on" && <button type="button" className="btn btn-ghost btn-sm" onClick={onDismiss}>ไว้ทีหลัง</button>}
        </div>
      </div>
    </div>
  );
}

/* Home-screen nudge (mobile) until this device turns notifications on. */
function OrderPushNudge({ art } = {}) {
  const KEY = "ims_push_nudge_hide";
  const [hidden, setHidden] = useStateTrk(() => { try { return Number(localStorage.getItem(KEY) || 0) > Date.now(); } catch (e) { return false; } });
  const [st, setSt] = useStateTrk(() => orderPushState());
  useEffectTrk(() => {
    const h = () => setSt(orderPushState());
    window.addEventListener("ims-push-state", h);
    return () => window.removeEventListener("ims-push-state", h);
  }, []);
  if (hidden || st === "on" || st === "unsupported" || !orderAlertsAllowed()) return null;
  const dismiss = () => {
    try { localStorage.setItem(KEY, String(Date.now() + 3 * 24 * 3600 * 1000)); } catch (e) {}
    setHidden(true);
  };
  return <OrderPushToggle onDismiss={dismiss} art={art}/>;
}

/* One-line summary of an edit for the alert card ("เพิ่ม 1 · เอาออก 1 · ที่อยู่จัดส่ง"). */
function _orderAlertSummary(a) {
  const d = a.diff || [];
  const parts = [];
  const add = d.filter(x => x.from === 0).length, rem = d.filter(x => x.to === 0).length, qty = d.length - add - rem;
  if (add) parts.push("เพิ่ม " + add);
  if (qty) parts.push("แก้จำนวน " + qty);
  if (rem) parts.push("เอาออก " + rem);
  (a.fields || []).forEach(f => parts.push(f.label));
  return parts;
}

/* Sticky alert stack for BOTH shells. `onOpen(alert)` routes to the order —
   the shell decides where (desktop drawer / mobile pack view). Tapping a card's
   ตรวจสอบ opens the full before/after review first. */
function OrderAlerts({ onOpen, mobile }) {
  const [list, setList] = useStateTrk(() => loadOrderAlerts());
  const [collapsed, setCollapsed] = useStateTrk(false);
  const [reviewId, setReviewId] = useStateTrk(null);
  const [sound, setSound] = useStateTrk(() => orderAlertSoundOn());
  const [pushSt, setPushSt] = useStateTrk(() => orderPushState());
  const countRef = useRefTrk(list.length);

  useEffectTrk(() => {
    // A tapped push notification asks for its order's review (registered BEFORE
    // the watcher starts, which is what may fire the request).
    const op = (e) => { setCollapsed(false); setReviewId(e.detail && e.detail.id); };
    const ps = () => setPushSt(orderPushState());
    window.addEventListener("ims-order-alert-open", op);
    window.addEventListener("ims-push-state", ps);
    startOrderAlertWatch();
    const h = () => {
      const next = loadOrderAlerts();
      // A NEW alert re-opens a collapsed panel; acknowledging one doesn't.
      if (next.length > countRef.current) setCollapsed(false);
      countRef.current = next.length;
      setList(next);
    };
    const sh = (e) => { if (e.key === ORDER_ALERTS_KEY) h(); };   // another tab acknowledged
    window.addEventListener("ims-order-alerts-change", h);
    window.addEventListener("storage", sh);
    return () => {
      window.removeEventListener("ims-order-alerts-change", h);
      window.removeEventListener("storage", sh);
      window.removeEventListener("ims-order-alert-open", op);
      window.removeEventListener("ims-push-state", ps);
    };
  }, []);

  if (!orderAlertsAllowed()) return null;
  const reviewing = reviewId ? list.find(a => a.id === reviewId) : null;
  const review = reviewing && (
    <OrderChangeReview alert={reviewing} mobile={mobile} onClose={() => setReviewId(null)}
      onOpen={(a) => { if (onOpen) onOpen(a); if (mobile) setCollapsed(true); }}/>
  );
  if (!list.length) return null;

  const askPerm = () => { enableOrderPush().then(() => setPushSt(orderPushState())); };
  const toggleSound = () => { const v = !sound; setSound(v); setOrderAlertSound(v); if (v) _orderAlertChime(false); };

  if (collapsed) {
    return (
      <>
        <button type="button" className={"oa-pill no-print" + (mobile ? " oa-mobile" : "")} onClick={() => setCollapsed(false)}>
          <Icons.Bell size={14}/> {list.length} ออร์เดอร์รอตรวจสอบ
        </button>
        {review}
      </>
    );
  }

  const shown = list.slice(0, 3);
  return (
    <>
      <div className={"oa-wrap no-print" + (mobile ? " oa-mobile" : "")} role="alert" aria-live="assertive">
        <div className="oa-head">
          {typeof illusSrc === "function"
            ? <img className="oa-head-art" src={illusSrc("notifications")} alt="" width="36" height="36" decoding="async"/>
            : <span className="oa-head-ic"><Icons.Bell size={14}/></span>}
          <b>ตรวจสอบออร์เดอร์</b>
          <span className="oa-count tnum">{list.length}</span>
          <span style={{ flex: 1 }}/>
          <button type="button" className="oa-ghost" onClick={toggleSound} title={sound ? "ปิดเสียงแจ้งเตือน" : "เปิดเสียงแจ้งเตือน"}>{sound ? "เสียง: เปิด" : "เสียง: ปิด"}</button>
          <button type="button" className="oa-ghost oa-icon" onClick={() => setCollapsed(true)} title="ย่อ" aria-label="ย่อ"><Icons.Down size={13}/></button>
        </div>
        <div className="oa-body">
          {shown.map(a => {
            const k = _orderAlertKindOf(a);
            const items = a.items || [];
            const pieces = items.reduce((s, it) => s + (it.qty || 0), 0);
            const summary = a.kind === "edit" ? _orderAlertSummary(a) : [];
            return (
              <div key={a.id} className={"oa-card oa-" + a.kind}>
                <button type="button" className="oa-card-hit" onClick={() => setReviewId(a.id)}>
                  <div className="oa-title">
                    <span className="oa-tag">{k.tag}</span>
                    <b className="oa-id">{a.short}</b>
                    <span className="oa-time tnum">{_oaTime(a.at)}</span>
                  </div>
                  <div className="oa-sub">{[a.customer, a.channel].filter(Boolean).join(" · ")}{items.length ? " · " + items.length + " รายการ " + pieces + " ชิ้น" : ""}</div>
                  {summary.length > 0 && (
                    <div className="oa-summary">{summary.map((s, i) => <span key={i} className="oa-sumchip">{s}</span>)}</div>
                  )}
                  <div className="oa-msg"><Icons.Warn size={13}/><span>{k.msg}</span></div>
                </button>
                <div className="oa-actions">
                  <button type="button" className="btn btn-sm" onClick={() => ackOrderAlert(a.id)}>รับทราบ</button>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setReviewId(a.id)}>
                    <Icons.Eye size={13}/> {a.kind === "edit" ? "ดูว่าแก้อะไร" : "ตรวจสอบ"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        {(list.length > 1 || pushSt === "off") && (
          <div className="oa-foot">
            {list.length > 3 && <span>และอีก {list.length - 3} ออร์เดอร์</span>}
            <span style={{ flex: 1 }}/>
            {pushSt === "off" && <button type="button" className="oa-ghost" onClick={askPerm}>แจ้งเตือนตอนปิดหน้าจอ</button>}
            {list.length > 1 && <button type="button" className="oa-ghost" onClick={ackAllOrderAlerts}>รับทราบทั้งหมด</button>}
          </div>
        )}
      </div>
      {review}
    </>
  );
}

Object.assign(window, { orderCustomerText, TrackingPage, CustomerLookup, useOrders, buildOrders, setOrderField, clearOrderOverride, saveOrderEdit, deleteOrdersFromDb, SlipScanModal, labelToOrder, loadPreservedOrders, savePreservedOrder,
  OrderAlerts, OrderChangeBanner, OrderChangeDetail, OrderPushToggle, OrderPushNudge, enableOrderPush, disableOrderPush, orderPushState, startOrderAlertWatch, loadOrderAlerts, ackOrderAlert, ackAllOrderAlerts, closeDoneOrderAlerts });
