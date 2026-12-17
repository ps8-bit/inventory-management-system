/* Lightweight inline SVG icon set */
const Ico = ({ d, size = 16, stroke = 1.6, fill = "none", children }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round">
    {d ? <path d={d} /> : children}
  </svg>
);

const Icons = {
  Dash: (p) => <Ico {...p}><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></Ico>,
  In:   (p) => <Ico {...p}><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><rect x="3" y="17" width="18" height="4" rx="1.5"/></Ico>,
  Out:  (p) => <Ico {...p}><path d="M12 15V3"/><path d="M7 8l5-5 5 5"/><rect x="3" y="17" width="18" height="4" rx="1.5"/></Ico>,
  Box:  (p) => <Ico {...p}><path d="M3 7l9 4 9-4"/><path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M12 11v10"/></Ico>,
  Map:  (p) => <Ico {...p}><path d="M9 4 3 7v13l6-3 6 3 6-3V4l-6 3-6-3z"/><path d="M9 4v13"/><path d="M15 7v13"/></Ico>,
  Tag:  (p) => <Ico {...p}><path d="M3 12V4a1 1 0 0 1 1-1h8l8 8-9 9-8-8z"/><circle cx="8" cy="8" r="1.3"/></Ico>,
  Print:(p) => <Ico {...p}><path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="9" rx="2"/><rect x="7" y="15" width="10" height="6"/></Ico>,
  Scan: (p) => <Ico {...p}><path d="M4 7V5a1 1 0 0 1 1-1h2"/><path d="M20 7V5a1 1 0 0 0-1-1h-2"/><path d="M4 17v2a1 1 0 0 0 1 1h2"/><path d="M20 17v2a1 1 0 0 1-1 1h-2"/><path d="M7 12h10"/></Ico>,
  Search:(p)=> <Ico {...p}><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></Ico>,
  Plus: (p) => <Ico {...p}><path d="M12 5v14M5 12h14"/></Ico>,
  X:    (p) => <Ico {...p}><path d="M6 6l12 12M18 6 6 18"/></Ico>,
  Chev: (p) => <Ico {...p}><path d="m9 6 6 6-6 6"/></Ico>,
  Down: (p) => <Ico {...p}><path d="m6 9 6 6 6-6"/></Ico>,
  Download: (p) => <Ico {...p}><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></Ico>,
  Up:   (p) => <Ico {...p}><path d="m6 15 6-6 6 6"/></Ico>,
  Filter:(p)=> <Ico {...p}><path d="M3 5h18M6 12h12M10 19h4"/></Ico>,
  Bell: (p) => <Ico {...p}><path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10 21a2 2 0 0 0 4 0"/></Ico>,
  Truck:(p) => <Ico {...p}><rect x="1" y="6" width="14" height="10" rx="1"/><path d="M15 9h4l3 3v4h-7"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/></Ico>,
  Check:(p) => <Ico {...p}><path d="M4 12l5 5 11-11"/></Ico>,
  Dot:  (p) => <Ico {...p}><circle cx="12" cy="12" r="3" fill="currentColor"/></Ico>,
  Edit: (p) => <Ico {...p}><path d="M4 20h4l10-10-4-4L4 16v4z"/><path d="m13 7 4 4"/></Ico>,
  Trash:(p) => <Ico {...p}><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></Ico>,
  Copy: (p) => <Ico {...p}><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/></Ico>,
  Eye:  (p) => <Ico {...p}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></Ico>,
  Refresh:(p)=><Ico {...p}><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M3 21v-5h5"/></Ico>,
  Phone:(p) => <Ico {...p}><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/></Ico>,
  Calendar:(p)=><Ico {...p}><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></Ico>,
  Warn: (p) => <Ico {...p}><path d="M12 3 2 21h20L12 3z"/><path d="M12 10v5M12 18v.5"/></Ico>,
  Pkg:  (p) => <Ico {...p}><path d="m3 7 9 4 9-4M3 7l9-4 9 4M3 7v10l9 4M21 7v10l-9 4M8 5l8 4"/></Ico>,
  Setting:(p)=><Ico {...p}><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.65 1.65 0 0 0-1.8-.3 1.65 1.65 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.65 1.65 0 0 0-1-1.5 1.65 1.65 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.65 1.65 0 0 0 .3-1.8 1.65 1.65 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.65 1.65 0 0 0 1.5-1 1.65 1.65 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.65 1.65 0 0 0 1.8.3H9a1.65 1.65 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.65 1.65 0 0 0 1 1.5 1.65 1.65 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.65 1.65 0 0 0-.3 1.8V9a1.65 1.65 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.65 1.65 0 0 0-1.5 1z"/></Ico>,
  Help: (p) => <Ico {...p}><circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4"/><circle cx="12" cy="17" r="0.5" fill="currentColor"/></Ico>,
  Door: (p) => <Ico {...p}><path d="M4 21h16M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/><circle cx="15" cy="13" r="0.7" fill="currentColor"/></Ico>,
  ArrowRight:(p)=><Ico {...p}><path d="M5 12h14M13 6l6 6-6 6"/></Ico>,
  History:(p)=><Ico {...p}><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></Ico>,
  Bundle:(p)=><Ico {...p}><rect x="2" y="7" width="9" height="9" rx="1.5"/><rect x="13" y="7" width="9" height="9" rx="1.5"/><path d="M7 7V4a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v3"/><path d="M7 12h10"/></Ico>,
  Cart:  (p)=><Ico {...p}><path d="M3 3h2l.4 2M7 13h10l4-8H5.4"/><circle cx="9" cy="19" r="1.5"/><circle cx="18" cy="19" r="1.5"/></Ico>,
  Camera:(p)=><Ico {...p}><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2"/></Ico>,
  Spark:(p)=><Ico {...p}><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M18 14l.8 2.2 2.2.8-2.2.8L18 20l-.8-2.2L15 17l2.2-.8z"/></Ico>,
  Lock: (p) => <Ico {...p}><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></Ico>,
  Users:(p) => <Ico {...p}><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8"/><path d="M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/></Ico>,
  Chart:(p) => <Ico {...p}><path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 5-7"/></Ico>,
  File: (p) => <Ico {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/></Ico>,
  Pin:  (p) => <Ico {...p}><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></Ico>,
  Image:(p) => <Ico {...p}><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="M21 16l-5-5-9 9"/></Ico>,
  Grid: (p) => <Ico {...p}><rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/></Ico>,
  Clipboard:(p) => <Ico {...p}><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1"/><path d="M9 11l2 2 4-4"/><path d="M9 17h6"/></Ico>,
  Menu: (p) => <Ico {...p}><path d="M4 7h16M4 12h16M4 17h16"/></Ico>,
  Pack: (p) => <Ico {...p}><path d="M4 8h16v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M3 4h18v4H3z"/><path d="M10 12h4"/></Ico>,
};

/* Barcode (Code128-ish visual) */
/* ── Real, scannable Code 128 (subset B) ──
   Standard binary pattern table (index = code value 0–106; '1' = bar module,
   '0' = space module). Encodes Start-B → data → checksum → Stop, so any phone /
   scanner reads back the exact SKU. Replaces the old decorative random-bar SVG. */
const CODE128_PATTERNS = [
  "11011001100","11001101100","11001100110","10010011000","10010001100","10001001100","10011001000","10011000100","10001100100","11001001000",
  "11001000100","11000100100","10110011100","10011011100","10011001110","10111001100","10011101100","10011100110","11001110010","11001011100",
  "11001001110","11011100100","11001110100","11101101110","11101001100","11100101100","11100100110","11101100100","11100110100","11100110010",
  "11011011000","11011000110","11000110110","10100011000","10001011000","10001000110","10110001000","10001101000","10001100010","11010001000",
  "11000101000","11000100010","10110111000","10110001110","10001101110","10111011000","10111000110","10001110110","11101110110","11010001110",
  "11000101110","11011101000","11011100010","11011101110","11101011000","11101000110","11100010110","11101101000","11101100010","11100011010",
  "11101111010","11001000010","11110001010","10100110000","10100001100","10010110000","10010000110","10000101100","10000100110","10110010000",
  "10110000100","10011010000","10011000010","10000110100","10000110010","11000010010","11001010000","11110111010","11000010100","10001111010",
  "10100111100","10010111100","10010011110","10111100100","10011110100","10011110010","11110100100","11110010100","11110010010","11011011110",
  "11011110110","11110110110","10101111000","10100011110","10001011110","10111101000","10111100010","11110101000","11110100010","10111011110",
  "10111101110","11101011110","11110101110","11010000100","11010010000","11010011100","1100011101011"
];
// Module string for Code 128: Start-B(104) + chars + checksum + Stop(106).
// An all-digit value of even length (4+) uses subset C instead — two digits per
// symbol, so it prints about half as wide. Scanners return the same digits.
function code128Modules(value) {
  const s = String(value == null ? "" : value);
  if (/^\d{4,}$/.test(s) && s.length % 2 === 0) {
    const cc = [105];                   // Start C
    let sumC = 105;
    for (let i = 0; i < s.length; i += 2) {
      const v = parseInt(s.substr(i, 2), 10);
      cc.push(v);
      sumC += v * (i / 2 + 1);
    }
    cc.push(sumC % 103);
    cc.push(106);
    return cc.map(c => CODE128_PATTERNS[c]).join("");
  }
  let sum = 104;                      // Start B
  const codes = [104];
  for (let i = 0; i < s.length; i++) {
    let cc = s.charCodeAt(i);
    if (cc < 32 || cc > 126) cc = 63; // out-of-range → '?'
    const v = cc - 32;
    codes.push(v);
    sum += v * (i + 1);
  }
  codes.push(sum % 103);              // checksum
  codes.push(106);                    // Stop
  return codes.map(c => CODE128_PATTERNS[c]).join("");
}
// Collapse a module string into {x,w} dark-bar runs.
function code128Bars(mods, moduleWidth, quietModules) {
  const bars = [];
  let x = quietModules * moduleWidth, i = 0;
  while (i < mods.length) {
    if (mods[i] === "1") {
      let run = 1; while (mods[i + run] === "1") run++;
      bars.push({ x, w: run * moduleWidth }); x += run * moduleWidth; i += run;
    } else { x += moduleWidth; i++; }
  }
  return { bars, width: x + quietModules * moduleWidth };
}
// Standalone SVG markup for print windows / new tabs (no React).
function barcodeSvgMarkup(value, opts = {}) {
  const height = opts.height || 70, mw = opts.moduleWidth || 2, quiet = opts.quiet != null ? opts.quiet : 10;
  const mods = code128Modules(value);
  const { bars, width } = code128Bars(mods, mw, quiet);
  const rects = bars.map(b => `<rect x="${b.x}" y="0" width="${b.w}" height="${height}" fill="#111"/>`).join("");
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges"><rect width="${width}" height="${height}" fill="#fff"/>${rects}</svg>`;
}

const Barcode = ({ value = "TH8842919012", height = 48, scale = 1 }) => {
  const mw = 1.6 * scale, quiet = 8;
  const { bars, width } = code128Bars(code128Modules(value), mw, quiet);
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} shapeRendering="crispEdges" style={{ maxWidth: "100%" }}>
      <rect width={width} height={height} fill="#fff"/>
      {bars.map((b, i) => <rect key={i} x={b.x} y="0" width={b.w} height={height} fill="#111"/>)}
    </svg>
  );
};

/* Real, scannable QR via the qrcode-generator UMD lib (global `qrcode`).
   Returns { n, darks:[[col,row],...] } or null if the encoder isn't available. */
function qrModules(value) {
  if (typeof qrcode !== "function") return null;
  try {
    const qr = qrcode(0, "M");          // type 0 = auto-fit smallest version, ECC level M
    qr.addData(String(value == null ? "" : value));
    qr.make();
    const n = qr.getModuleCount();
    const darks = [];
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++)
        if (qr.isDark(r, c)) darks.push([c, r]);
    return { n, darks };
  } catch (e) { return null; }
}

/* QR as a standalone SVG markup string — for print windows / new tabs where
   React isn't running. Same modules as the <QR> component. */
function qrSvgMarkup(value, size = 480) {
  const m = qrModules(value);
  let inner = "";
  if (m) {
    const cell = size / m.n;
    m.darks.forEach(([x, y]) => {
      inner += `<rect x="${(x * cell).toFixed(2)}" y="${(y * cell).toFixed(2)}" width="${cell.toFixed(2)}" height="${cell.toFixed(2)}" fill="#111"/>`;
    });
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg"><rect width="${size}" height="${size}" fill="white"/>${inner}</svg>`;
}

const QR = ({ value = "X", size = 72 }) => {
  const m = qrModules(value);
  if (!m) {
    // Encoder not loaded — render a neutral placeholder rather than a fake code.
    return (
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges">
        <rect width={size} height={size} fill="white"/>
        <rect x={size*0.3} y={size*0.44} width={size*0.4} height={size*0.12} fill="#ccc"/>
      </svg>
    );
  }
  const cell = size / m.n;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="white"/>
      {m.darks.map(([x,y], i) => <rect key={i} x={x*cell} y={y*cell} width={cell} height={cell} fill="#111"/>)}
    </svg>
  );
};

/* 3D clay illustrations — ONE set in img/ui (ps-tactical-ui-assets-20261025,
   240px transparent WebP; the header 480px; more-menu is SVG). Used for empty
   states, headers, shortcut tiles, the bottom tab bar, bell and scan chips —
   never baked text/numbers. Bump ILLUS_V when an image file changes. */
const ILLUS_V = "20261025a";
const ILLUS_NAMES = ["channel-sales","finder","history","home-tab","import","labels","notifications","packing",
  "pending-orders","quick-sale","receive","reorder-alert","scan-button","sell-ship","settings","staff-tactical",
  "stock-adjust","stock-out","stock-summary","users","warehouse-header"];
const ILLUS = {};
ILLUS_NAMES.forEach(n => { ILLUS[n] = "img/ui/" + n + ".webp"; });
ILLUS["more-menu"] = "img/ui/more-menu.svg";
// Older keys still used by call sites, mapped onto the one set (no duplicate files).
Object.assign(ILLUS, {
  "warehouse": ILLUS["warehouse-header"],
  "pk-team": ILLUS["users"], "pk-box": ILLUS["packing"], "pk-pending": ILLUS["pending-orders"],
  "pk-items": ILLUS["stock-out"], "pk-overdue": ILLUS["history"]
});
function illusSrc(name) { return ILLUS[name] ? ILLUS[name] + "?v=" + ILLUS_V : ""; }

/* Empty state with an illustration: picture, one-line title, optional detail.
   `size` is the picture box (object-fit: contain, so source ratios don't matter);
   `bare` drops the dashed frame when the parent already draws one. */
function IllusEmpty({ art, title, children, size, bare, style }) {
  const s = size || 88;
  return (
    <div className={"illus-empty" + (bare ? " is-bare" : "")} style={style}>
      {illusSrc(art) && <img className="illus-empty-img" src={illusSrc(art)} alt="" width={s} height={s} loading="lazy" decoding="async" style={{ width: s, height: s }}/>}
      {title && <div className="illus-empty-title">{title}</div>}
      {children && <div className="illus-empty-sub">{children}</div>}
    </div>
  );
}

Object.assign(window, { Icons, Barcode, QR, qrModules, qrSvgMarkup, ILLUS, illusSrc, IllusEmpty });
