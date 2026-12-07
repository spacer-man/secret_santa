import { Injectable } from '@angular/core';
import { TUNING } from './tuning';

/**
 * Hand-made look of the "paper sheet" interface: frames, rules, stamps and
 * washes are not CSS boxes but strokes drawn the way a hand draws them —
 * every point trembles a little, the pressure changes along the line, the
 * ends taper, corners overshoot, fills are laid in several uneven layers.
 *
 * The service finds the elements by the selectors in `RULES` and puts an SVG
 * layer into each one (text is never touched and stays sharp). The randomness
 * is seeded per element, so a redraw after a resize gives the same drawing.
 */

type Kind =
  | 'stamp'
  | 'ink-block'
  | 'card'
  | 'sheet-frame'
  | 'title'
  | 'underline'
  | 'top-rule'
  | 'picture'
  | 'seal'
  | 'wash'
  | 'tag'
  | 'tag-round'
  | 'light'
  | 'bar-track'
  | 'bar-fill'
  | 'note'
  | 'chip'
  | 'rule'
  | 'field'
  | 'doodle';

/** What is drawn where. Colours come from CSS (`--hm`, see styles.scss) */
const RULES: [selector: string, kind: Kind][] = [
  [
    '.festive, .gift-card, .letter-stamp, .mascot-modal, .mascot-toast-card, .sheet.pop-card',
    'stamp',
  ],
  // Filled buttons and marks: pencil hatching
  ['.btn-primary, .card-btn.price, .card-btn.primary, .toast', 'ink-block'],
  // Dashed-looking secondary actions: one light line
  ['.btn-ghost', 'light'],
  // Quiet buttons of the shop (cancel, remove): a pale hatching, softer than the price
  ['.card-btn.quiet', 'chip'],
  // Framed things: buttons, options to choose from, cards
  [
    '.btn-secondary, .shop-card, .card-btn, .snow-mode, .reaction, .pattern-btn, .shop-set, .theme-toggle:not(.pin-tag), .mascot-opt, .choice',
    'card',
  ],
  ['.page', 'sheet-frame'],
  ['.card > h2, .label, .page-title', 'title'],
  ['.number, .stats b, .tabs a.active, .step-no', 'underline'],
  ['.sheet h3, .earn li, .card.row, li.session, .steps li, .facts li', 'rule'],
  ['.tabs, .sheet:not(.pop-card):not(.tall)', 'top-rule'],
  ['.tree-card', 'picture'],
  ['.seal', 'seal'],
  ['.sheet-emoji, .card-icon, .hero-emoji, .rule-icon', 'wash'],
  // Progress: a pencil line and a hatched part of it
  ['.level-bar, .wave .bar, .friends-bar, .load-bar', 'bar-track'],
  ['.level-bar > span, .wave .bar > span, .friends-bar > span, .load-bar > span', 'bar-fill'],
  // Little pictures drawn in pencil (the loading screen): data-doodle = snowflake | star | fir
  ['.doodle', 'doodle'],
  // Bigger tinted areas: a watercolour wash (quotes, hints, the row of the user)
  [
    '.quote, blockquote, .idea, .designer, .wave li.mine, .shop-tabs, .mascot-bubble, .merge, .ios-push, .place-ask, .reauth',
    'note',
  ],
  ['.badge, .chip', 'chip'],
  // Form fields cannot hold a drawing inside: it is laid over them
  ['.select, .textarea, .input', 'field'],
  // Buttons over the scene and pinned slips: opaque paper tags
  ['.mandarin-chip, .decor-btn, .pin-tag', 'tag'],
  ['.snow-btn, .zoom button, .mascot-fab', 'tag-round'],
];
const SELECTOR = RULES.map(([s]) => s).join(', ');
const kindOf = (el: Element): Kind | undefined => RULES.find(([s]) => el.matches(s))?.[1];

/** Kinds whose drawing replaces the CSS box of the element (its background and border are switched off) */
const BARE: Kind[] = ['ink-block', 'card', 'light', 'bar-track', 'bar-fill', 'note', 'chip'];

/** Classes that change how an element is drawn */
const STATES = ['selected', 'active', 'done', 'mine', 'locked'];

/** Class names referenced by RULES or STATES; other class toggles never alter drawings */
const WATCHED_CLASSES = new Set<string>([
  ...STATES,
  ...(SELECTOR.match(/\.[a-zA-Z0-9_-]+/g) ?? []).map((c) => c.slice(1)),
]);

function classAffectsDrawing(oldVal: string | null, el: Element): boolean {
  const prev = new Set((oldVal ?? '').split(/\s+/).filter(Boolean));
  const cur = el.classList;
  for (let i = 0; i < cur.length; i++) {
    const cls = cur[i];
    if (!prev.has(cls) && WATCHED_CLASSES.has(cls)) return true;
  }
  for (const cls of prev) {
    if (!cur.contains(cls) && WATCHED_CLASSES.has(cls)) return true;
  }
  return false;
}

/** What "boils": a few variants of the drawing are shown in turn, as in drawn animation */
const BOILING =
  '.seal, .btn-primary, .doodle, .load-bar, .load-bar > span, .hero-emoji, .sheet-emoji, .mascot-fab';
/**
 * Every boiling drawing is "free": each variant is its own layer and CSS switches them
 * (the compositor does it, not a timer). It goes on while the page is busy (the loading
 * screen of the scene), and the page itself doesn't redraw anything a few times a second.
 */
const FREE_BOIL = BOILING;
const BOIL_VARIANTS = 4;
const BOIL_FPS = 6;
/** Mascot badge ring boils 1.5x slower than the mascot itself (460 ms * 1.5 = 690 ms). */
const MASCOT_FAB_BOIL_MS = 690;

// ====== Seeded randomness ====== //
const hash = (n: number): number => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
/** Smooth 1D noise in -1..1 */
const noise1 = (x: number): number => {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return (hash(i) * (1 - u) + hash(i + 1) * u) * 2 - 1;
};

type Pt = [number, number];
const r1 = (v: number): string => v.toFixed(1);

/** Catmull-Rom through the points: the trembling of the hand becomes a smooth wave */
function smooth(points: Pt[], steps = 4): Pt[] {
  const out: Pt[] = [];
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push([
        0.5 *
          (2 * p1[0] +
            (-p0[0] + p2[0]) * t +
            (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
            (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 *
          (2 * p1[1] +
            (-p0[1] + p2[1]) * t +
            (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
            (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

interface Pen {
  /** Line width, px */
  w: number;
  seed: number;
  /** Trembling of the points, px */
  jit?: number;
  /** How much the ends thin out: 0 (a marker) .. 1 (a brush) */
  taper?: number;
  /** Radial wobble share of radius for rings (default 0.03) */
  wobble?: number;
}

/**
 * A pencil line along the points. The pencil goes over the line three times
 * (the main pass and two lighter ones beside it); in every pass the pressure
 * changes along the way — the line is now dark, now barely seen, and where
 * the hand lifts it breaks.
 */
function ribbon(raw: Pt[], pen: Pen): string {
  let out = '';
  for (let pass = 0; pass < 3; pass++) {
    const side = pass === 0 ? 0 : pass === 1 ? 1 : -1;
    out += pencilPass(
      raw,
      { ...pen, w: pen.w * (pass ? 0.55 : 1), seed: pen.seed + pass * 37.3 },
      side * pen.w * 0.42,
      pass ? 0.5 : 1,
    );
  }
  return out;
}

/**
 * Points of the drawn line per point of the hand: dense enough for an uneven edge
 * (about one every 2.5 px); the noise along the line is counted in the old, sparser points
 */
const DENSE = 6;
const SPARSE = 4 / DENSE;
/** Points of the line in one piece of even pressure */
const PIECE = 6;
/**
 * How much the edge of a line wanders (a share of its half-width, and a bit in px on top) and
 * how slowly: the edge is a gentle wave, not teeth — a pencil line is soft, not torn
 */
const EDGE = 0.3;
const EDGE_PX = 0.42;
const EDGE_WAVE = 0.4;

function pencilPass(raw: Pt[], pen: Pen, offset: number, alpha: number): string {
  const { w, seed, jit = 1.2, taper = 0.7 } = pen;
  const pts = smooth(
    raw.map(([x, y], i) => [
      x + (hash(seed * 91.7 + i * 7.13) - 0.5) * 2 * jit,
      y + (hash(seed * 53.3 + i * 11.9) - 0.5) * 2 * jit,
    ]),
    DENSE,
  );
  const n = pts.length;
  const left: string[] = [];
  const right: string[] = [];
  /** Half the width of the line at every point (the radius of a round end there) */
  const radius: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / len;
    const ny = (b[0] - a[0]) / len;
    const s = i / (n - 1);
    // The pencil comes down over the first 14% of the line and lifts over the last 16%
    const env = Math.min(1, s / 0.14, (1 - s) / 0.16);
    const press = noise1(i * SPARSE * 0.21 + seed * 1.9);
    const half = (w / 2) * (1 - taper + taper * env) * (0.85 + 0.3 * press);
    // The edge of a pencil line is never even: each side wanders on its own, smoothly
    const edge = (side: number): number => {
      const v = noise1(i * EDGE_WAVE + seed * 13.7 + side * 57.7);
      return Math.max(0.12, half * (1 + EDGE * v) + EDGE_PX * v);
    };
    const [hl, hr] = [edge(0), edge(1)];
    const cx = pts[i][0] + nx * offset;
    const cy = pts[i][1] + ny * offset;
    left.push(`${r1(cx + nx * hl)} ${r1(cy + ny * hl)}`);
    right.push(`${r1(cx - nx * hr)} ${r1(cy - ny * hr)}`);
    radius.push((hl + hr) / 2);
  }
  // Pressure of a piece: light pieces fade, the lightest are gaps.
  // Pieces are grouped into 4 opacity buckets so each pass emits at most 4 <path> elements.
  const pressAt = (i0: number): number =>
    0.7 * noise1(i0 * SPARSE * 0.085 + seed * 2.7) + 0.3 * noise1(i0 * SPARSE * 0.45 + seed * 6.1);
  const drawn = (i0: number): boolean => i0 >= 0 && i0 < n - 1 && pressAt(i0) >= -0.5;
  const buckets = ['', '', '', ''];
  for (let i0 = 0; i0 < n - 1; i0 += PIECE) {
    if (!drawn(i0)) continue;
    const i1 = Math.min(n - 1, i0 + PIECE);
    const tone = Math.max(0.16, Math.min(1, 0.62 + 0.75 * pressAt(i0)));
    const b = Math.min(3, Math.floor(tone * 4));
    const l = left.slice(i0, i1 + 1);
    const r = right.slice(i0, i1 + 1).reverse();
    // Where the pencil came down or lifted the end is round (a lead has no corners);
    // between two pieces it stays flat, or they would overlap into a darker spot
    const arc = (i: number): string => `A${r1(radius[i])} ${r1(radius[i])} 0 0 0 `;
    const end = drawn(i0 + PIECE) ? 'L' : arc(i1);
    const start = drawn(i0 - PIECE) ? '' : arc(i0) + l[0];
    buckets[b] += `M${l.join('L')}${end}${r.join('L')}${start}Z`;
  }
  const bucketTones = [0.24, 0.48, 0.74, 1.0];
  let out = '';
  for (let b = 0; b < 4; b++) {
    if (!buckets[b]) continue;
    out += `<path class="hm-fill hm-pencil" opacity="${(alpha * bucketTones[b]).toFixed(2)}" d="${buckets[b]}"/>`;
  }
  return out;
}

/** A straight line drawn by hand: points every ~16 px, a slight slope */
function line(x0: number, y0: number, x1: number, y1: number, pen: Pen): string {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.max(2, Math.round(len / 16));
  const tilt = (hash(pen.seed * 3.7) - 0.5) * Math.min(3, len * 0.012);
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t + tilt * (t - 0.5)]);
  }
  return ribbon(pts, pen);
}

/** A frame of four separate strokes: each one overshoots the corners, as a ruler-less hand does */
function frame(w: number, h: number, inset: number, over: number, pen: Pen): string {
  const o = (k: number) => over * (0.35 + hash(pen.seed * 17.3 + k * 5.7));
  const [l, t, r, b] = [inset, inset, w - inset, h - inset];
  return [
    line(l - o(1), t, r + o(2), t, { ...pen, seed: pen.seed + 1 }),
    line(r, t - o(3), r, b + o(4), { ...pen, seed: pen.seed + 2 }),
    line(r + o(5), b, l - o(6), b, { ...pen, seed: pen.seed + 3 }),
    line(l, b + o(7), l, t - o(8), { ...pen, seed: pen.seed + 4 }),
  ].join('');
}

/** A closed uneven shape through the points (for fills) */
function blob(points: Pt[]): string {
  const n = points.length;
  const mid = (a: Pt, b: Pt): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const start = mid(points[n - 1], points[0]);
  let d = `M${r1(start[0])} ${r1(start[1])}`;
  for (let i = 0; i < n; i++) {
    const m = mid(points[i], points[(i + 1) % n]);
    d += `Q${r1(points[i][0])} ${r1(points[i][1])} ${r1(m[0])} ${r1(m[1])}`;
  }
  return d + 'Z';
}

/** A rectangle filled by a brush: its edge wanders by `amp` px */
function inkRect(w: number, h: number, amp: number, seed: number, grow = 0): string {
  const pts: Pt[] = [];
  const step = 11;
  const edge = (x0: number, y0: number, x1: number, y1: number, k: number) => {
    const n = Math.max(2, Math.round(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const j = noise1(i * 0.9 + seed * 7.7 + k * 31) * amp;
      // Push along the normal of the edge (k: 0 top, 1 right, 2 bottom, 3 left)
      const nx = k === 1 ? 1 : k === 3 ? -1 : 0;
      const ny = k === 0 ? -1 : k === 2 ? 1 : 0;
      pts.push([x0 + (x1 - x0) * t + nx * (j + grow), y0 + (y1 - y0) * t + ny * (j + grow)]);
    }
  };
  edge(0, 0, w, 0, 0);
  edge(w, 0, w, h, 1);
  edge(w, h, 0, h, 2);
  edge(0, h, 0, 0, 3);
  return blob(pts);
}

/** Nearly true circle with faint hand-drawn organic contour so rings hug its edge cleanly */
function tightCircle(cx: number, cy: number, rx: number, ry: number, seed: number): string {
  const n = 22;
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const k = 1 + 0.012 * Math.sin(3 * a + seed);
    pts.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]);
  }
  return blob(pts);
}

/** A ring drawn in one go: it starts anywhere and closes with an overlap */
function ring(cx: number, cy: number, r: number, pen: Pen): string {
  const start = -2.3 + hash(pen.seed * 2.9) * 0.8;
  const turns = Math.PI * 2 * 1.07;
  const wobble = pen.wobble ?? 0.03;
  const n = Math.max(12, Math.round(r / 1.4));
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = start + (i / n) * turns;
    const k = 1 + wobble * Math.sin(3 * a + pen.seed);
    pts.push([cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k]);
  }
  return ribbon(pts, { ...pen, jit: pen.jit ?? 0.5 });
}

const path = (d: string, cls: string, extra = ''): string =>
  `<path class="${cls}" d="${d}"${extra}/>`;

/** Three uneven layers of paint, shifted against each other, and a darker pooled edge */
function paint(shape: (seed: number, k: number) => string, seed: number, alpha: number): string {
  let out = '';
  for (let k = 0; k < 3; k++) {
    const dx = (hash(seed * 3.3 + k * 9.1) - 0.5) * 5;
    const dy = (hash(seed * 4.7 + k * 6.3) - 0.5) * 4;
    out += path(
      shape(seed + k * 13, k),
      'hm-fill',
      ` opacity="${alpha}" transform="translate(${r1(dx)} ${r1(dy)})"`,
    );
  }
  return out + path(shape(seed, 0), 'hm-edge', ` opacity="${Math.min(1, alpha * 0.9)}"`);
}

interface Hatch {
  /** Direction of the strokes, degrees */
  angle: number;
  /** Distance between the strokes, px */
  gap: number;
  /** Width of a stroke, px */
  lw: number;
  alpha: number;
  seed: number;
  /** How much every stroke may turn away from the common direction, degrees (default 2.5) */
  wobble?: number;
  /** The hatched area is this much bigger than the element on every side, px */
  grow?: number;
  /** Emit per-piece `.hm-seq` paths for stroke-by-stroke redraw animation (buttons on layer 0 only) */
  seq?: boolean;
}

function hatchStrokes(w: number, h: number, round: boolean, o: Hatch): [Pt, Pt, Pt][] {
  const wobble = ((o.wobble ?? 2.5) * Math.PI) / 180;
  const a = (o.angle * Math.PI) / 180;
  const [dx, dy] = [Math.cos(a), Math.sin(a)];
  const [nx, ny] = [-dy, dx];
  const [cx, cy] = [w / 2, h / 2];
  const reach = Math.abs(nx) * cx + Math.abs(ny) * cy;
  const strokes: [Pt, Pt, Pt][] = [];
  let k = 0;
  for (let t = -reach; t <= reach; k++) {
    const step = o.gap * (0.7 + 0.6 * hash(o.seed * 5.1 + k * 3.7));
    const [px, py] = [cx + nx * t, cy + ny * t];
    t += step;
    let s0: number;
    let s1: number;
    if (round) {
      const [ex, ey] = [(px - cx) / cx, (py - cy) / cy];
      const [fx, fy] = [dx / cx, dy / cy];
      const A = fx * fx + fy * fy;
      const B = 2 * (ex * fx + ey * fy);
      const D = B * B - 4 * A * (ex * ex + ey * ey - 1);
      if (D <= 0) continue;
      s0 = (-B - Math.sqrt(D)) / (2 * A);
      s1 = (-B + Math.sqrt(D)) / (2 * A);
    } else {
      s0 = -Infinity;
      s1 = Infinity;
      for (const [p, d, max] of [
        [px, dx, w],
        [py, dy, h],
      ]) {
        if (Math.abs(d) < 1e-6) {
          if (p < 0 || p > max) s0 = Infinity;
          continue;
        }
        const [u, v] = [(0 - p) / d, (max - p) / d];
        s0 = Math.max(s0, Math.min(u, v));
        s1 = Math.min(s1, Math.max(u, v));
      }
      if (!(s1 > s0)) continue;
    }
    if (hash(o.seed * 9.3 + k * 1.9) < 0.035) continue;
    s0 += (hash(o.seed * 2.3 + k * 7.1) - 0.6) * 5;
    s1 += (hash(o.seed * 6.7 + k * 4.3) - 0.4) * 5;
    if (s1 - s0 < 3) continue;
    const bend = (hash(o.seed * 8.9 + k * 2.3) - 0.5) * Math.min(4, (s1 - s0) * 0.04);
    const turn = (hash(o.seed * 7.7 + k * 3.1) - 0.5) * 2 * wobble;
    const [tx, ty] = [Math.cos(a + turn), Math.sin(a + turn)];
    const [sm, half] = [(s0 + s1) / 2, (s1 - s0) / 2];
    const [qx, qy] = [px + dx * sm, py + dy * sm];
    strokes.push([
      [qx - tx * half, qy - ty * half],
      [qx + nx * bend, qy + ny * bend],
      [qx + tx * half, qy + ty * half],
    ]);
  }
  return strokes;
}

function appendWavy(a0: Pt, bend: Pt, a1: Pt, copy: number, i: number, seed: number): string {
  const sway = [1.05, 0.8, 0.4];
  const len = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]) || 1;
  const [nx, ny] = [-(a1[1] - a0[1]) / len, (a1[0] - a0[0]) / len];
  const n = Math.max(2, Math.round(len / 13));
  let out = '';
  for (let k = 1; k <= n; k++) {
    const t = k / n;
    const u = 1 - t;
    const off =
      noise1(k * 0.8 + i * 7.3 + copy * 31.7 + seed * 2.9) * sway[copy] * Math.min(1, t * 4, u * 4);
    out += `L${r1(u * u * a0[0] + 2 * u * t * bend[0] + t * t * a1[0] + nx * off)} ${r1(
      u * u * a0[1] + 2 * u * t * bend[1] + t * t * a1[1] + ny * off,
    )}`;
  }
  return out;
}

const turnCurve = (a0: Pt, a1: Pt, next: Pt, gap: number): string => {
  const len = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]) || 1;
  const reach = Math.min(gap * 0.9, 7);
  const [ux, uy] = [((a1[0] - a0[0]) / len) * reach, ((a1[1] - a0[1]) / len) * reach];
  const p = (pt: Pt) => `${r1(pt[0])} ${r1(pt[1])}`;
  return `C${p([a1[0] + ux, a1[1] + uy])} ${p([next[0] + ux, next[1] + uy])} ${p(next)}`;
};

/**
 * Pencil hatching of a rectangle or of an ellipse inscribed into it: parallel
 * strokes of uneven pressure; each one starts and ends a little off the edge,
 * bends slightly, and now and then the hand skips a stroke
 */
function hatch(w0: number, h0: number, round: boolean, o: Hatch): string {
  const grow = o.grow ?? 0;
  const [w, h] = [w0 + grow * 2, h0 + grow * 2];
  const strokes = hatchStrokes(w, h, round, o);
  let out = '';
  const ds = ['', '', ''];
  const p = (pt: Pt) => `${r1(pt[0])} ${r1(pt[1])}`;
  const ends = (i: number): [Pt, Pt] => {
    const [from, , to] = strokes[i];
    return i % 2 ? [to, from] : [from, to];
  };
  strokes.forEach(([, bend], i) => {
    const [a0, a1] = ends(i);
    ds.forEach((d, copy) => {
      ds[copy] = (d || `M${p(a0)}`) + appendWavy(a0, bend, a1, copy, i, o.seed);
    });
    const last = i === strokes.length - 1;
    let next = a1;
    if (!last) {
      [next] = ends(i + 1);
      const turn = turnCurve(a0, a1, next, o.gap);
      ds.forEach((_, copy) => (ds[copy] += turn));
    }
    if (!o.seq) {
      if (!last) return;
      const bAvg = Math.max(1, o.lw - 1.4);
      let capD = '';
      const addCap = (at: Pt, toward: Pt, sweep: number): void => {
        const len = Math.hypot(toward[0] - at[0], toward[1] - at[1]) || 1;
        const [ex, ey] = [
          (-(toward[1] - at[1]) / len) * (bAvg / 2),
          ((toward[0] - at[0]) / len) * (bAvg / 2),
        ];
        capD +=
          `M${p([at[0] + ex, at[1] + ey])}A${r1(bAvg / 2)} ${r1(bAvg / 2)} 0 0 ${sweep} ` +
          `${p([at[0] - ex, at[1] - ey])}Z`;
      };
      addCap(ends(0)[0], strokes[0][1], 1);
      addCap(a1, [2 * a1[0] - bend[0], 2 * a1[1] - bend[1]], 0);
      out =
        `<g opacity="${(o.alpha * 0.9).toFixed(2)}">` +
        `<path class="hm-stroke" opacity="0.20" stroke-width="${r1(o.lw + 0.4)}" d="${ds[0]}"/>` +
        `<path class="hm-stroke" opacity="0.42" stroke-width="${r1(o.lw - 0.5)}" d="${ds[1]}"/>` +
        `<path class="hm-stroke" opacity="1" stroke-width="${r1(bAvg)}" d="${ds[2]}"/>` +
        `<path class="hm-fill" d="${capD}"/>` +
        `</g>`;
      return;
    }
    if ((i + 1) % HATCH_PIECE && !last) return;
    const piece = Math.floor(i / HATCH_PIECE);
    // The pressure changes from piece to piece only slightly and never for long:
    // a big difference reads as a pass of the pencil that stopped halfway
    const press = noise1(piece * 2.3 + o.seed * 1.3);
    const opacity = o.alpha * Math.max(0.78, Math.min(1, 0.9 + 0.14 * press));
    const width = o.lw * (0.8 + 0.4 * hash(o.seed * 4.1 + piece * 5.9));
    // The two free ends of the whole line are round (the pieces in between join flat)
    const body = Math.max(1, width - 1.4);
    let caps = '';
    const cap = (at: Pt, toward: Pt, sweep: number): void => {
      const len = Math.hypot(toward[0] - at[0], toward[1] - at[1]) || 1;
      const [ex, ey] = [
        (-(toward[1] - at[1]) / len) * (body / 2),
        ((toward[0] - at[0]) / len) * (body / 2),
      ];
      caps +=
        `<path class="hm-fill hm-cap" style="--i:${seq}" ` +
        `d="M${p([at[0] + ex, at[1] + ey])}A${r1(body / 2)} ${r1(body / 2)} 0 0 ${sweep} ` +
        `${p([at[0] - ex, at[1] - ey])}Z"/>`;
    };
    if (piece === 0) cap(ends(0)[0], strokes[0][1], 1);
    if (last) cap(a1, [2 * a1[0] - bend[0], 2 * a1[1] - bend[1]], 0);
    // The tone of a pencil stroke weakens towards its edge: around the body lie two wider
    // and fainter copies of the line. One group, so that pieces do not darken each other.
    const layer = (copy: number, w: number, tone: number): string =>
      `<path class="hm-stroke hm-seq" pathLength="1" style="--i:${seq}" ` +
      `opacity="${tone}" stroke-width="${r1(w)}" d="${ds[copy]}"/>`;
    out +=
      `<g opacity="${opacity.toFixed(2)}">` +
      layer(0, width + 0.4, 0.2) +
      layer(1, width - 0.5, 0.42) +
      layer(2, body, 1) +
      caps +
      `</g>`;
    seq++;
    // The next piece starts where this one ended: at the beginning of a stroke, heading along it
    ds.fill(`M${p(next)}`);
  });
  return grow ? `<g transform="translate(${-grow} ${-grow})">${out}</g>` : out;
}

/** Strokes of the hatching in one piece of even pressure */
const HATCH_PIECE = 3;

/** Counter of the pieces of a drawing, in the order the pencil makes them (for the drawing animation) */
let seq = 0;

const faint = (markup: string, opacity: number): string => `<g opacity="${opacity}">${markup}</g>`;

/**
 * @param press the element is being pressed: the drawing "spreads" — it is a bit
 * bigger and bolder, as if the paint ran under the finger
 */
function draw(
  kind: Kind,
  el: HTMLElement,
  w: number,
  h: number,
  seed: number,
  press = false,
  seqAnim = false,
  titleSpan?: readonly [number, number],
): string {
  const bold = press ? 1.4 : 1;
  switch (kind) {
    case 'stamp':
      // A big area: a faint watercolour wash, a thick outer frame and a thin inner one
      return (
        paint((s) => inkRect(w, h, 1.6, s), seed, 0.035) +
        frame(w, h, 0, 6, { w: 2.8, seed, taper: 0.45 }) +
        faint(frame(w, h, 6, 4, { w: 1.3, seed: seed + 40, taper: 0.6 }), 0.7)
      );
    case 'ink-block': {
      // Coloured pencil: a pale base, wide hatching in one direction (twice), an outline
      const grow = press ? 3 : 0;
      const angle = -42 + (hash(seed * 1.7) - 0.5) * 6;
      return (
        path(inkRect(w, h, 1.2, seed, grow), 'hm-fill', ` opacity="${press ? 0.6 : 0.42}"`) +
        hatch(w, h, false, {
          angle,
          gap: 5.2,
          lw: 6 * bold,
          alpha: 0.85,
          seed,
          grow,
          seq: seqAnim,
        }) +
        hatch(w, h, false, {
          angle: angle + 1.5,
          gap: 12,
          lw: 4.5 * bold,
          alpha: 0.38,
          seed: seed + 50,
          grow,
          seq: seqAnim,
        }) +
        `<g class="hm-dark">${frame(w, h, -grow, 4, { w: 1.6 * bold, seed: seed + 9, taper: 0.5 })}</g>`
      );
    }
    case 'card':
      return (
        (press
          ? hatch(w, h, false, { angle: -42, gap: 9, lw: 5, alpha: 0.14, seed, seq: seqAnim })
          : '') +
        frame(w, h, 0, 5, { w: 1.9 * bold, seed, taper: 0.55 }) +
        faint(frame(w, h, 4, 3, { w: 1.1 * bold, seed: seed + 40, taper: 0.7 }), 0.45) +
        // The chosen option is circled, as one circles an answer with a pencil
        (el.matches('.selected')
          ? scribble(w, h, false, seed + 5)
              .map(
                (piece) =>
                  `<path class="hm-ring" stroke-width="${r1(Math.min(6, Math.max(3.5, h * 0.09)))}" d="${piece}"/>`,
              )
              .join('')
          : '')
      );
    case 'light':
      return faint(frame(w, h, 0, 3, { w: 1.4 * bold, seed, taper: 0.6 }), 0.8);
    case 'bar-track':
      return faint(
        line(0, h / 2, w, h / 2, { w: Math.max(1.6, h * 0.3), seed, taper: 0.3, jit: 0.6 }),
        0.55,
      );
    case 'bar-fill':
      return hatch(w, h, false, { angle: -58, gap: 3.4, lw: 3.6, alpha: 0.95, seed });
    case 'note':
      return (
        paint((sd) => inkRect(w, h, 1.4, sd), seed, 0.045) +
        (el.matches('blockquote, .idea, .mine')
          ? line(1, -2, 1, h + 2, { w: 3, seed: seed + 4, taper: 0.5, jit: 0.7 })
          : '')
      );
    case 'chip':
      return hatch(w, h, false, { angle: -42, gap: 4.6, lw: 4.8, alpha: 0.3, seed });
    case 'rule':
      return line(0, h - 0.5, w, h - 0.5, { w: 1.4, seed, taper: 0.6, jit: 0.7 });
    case 'field':
      return frame(w, h, 0, 4, { w: 1.7, seed, taper: 0.5 });
    case 'doodle':
      return doodle(el.dataset['doodle'] ?? 'star', w, h, seed);
    case 'sheet-frame':
      return (
        `<g class="hm-frost">${frost(w, h, seed)}</g>` +
        frame(w, h, 5, 3, { w: 1.2, seed, taper: 0.5, jit: 0.8 })
      );
    case 'title': {
      // Two rules on both sides of the text
      let a: number;
      let b: number;
      if (titleSpan) {
        [a, b] = titleSpan;
      } else {
        const range = document.createRange();
        range.selectNodeContents(el);
        const svg = el.querySelector(':scope > svg.hm');
        if (svg) range.setStartAfter(svg);
        const text = range.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        const gap = 11;
        a = text.left - box.left - gap;
        b = text.right - box.left + gap;
      }
      const y = h / 2 + 1;
      let out = '';
      if (a > 14) out += line(0, y, a, y, { w: 1.9, seed, taper: 0.8 });
      if (w - b > 14) out += line(b, y, w, y, { w: 1.9, seed: seed + 9, taper: 0.8 });
      return out;
    }
    case 'underline':
      return line(-3, h - 1, w + 3, h - 1, { w: 2.8, seed, taper: 0.75 });
    case 'top-rule':
      return line(-2, 1.5, w + 2, 1.5, { w: 3, seed, taper: 0.5, jit: 0.9 });
    case 'picture': {
      // The edge of the illustration is painted over with "paper", then framed by hand
      const m = 6;
      const outer = `M${-m} ${-m}H${w + m}V${h + m}H${-m}Z`;
      const inner = shift(inkRect(w - 6, h - 6, 1.8, seed), 3, 3);
      return (
        `<path class="hm-paper" fill-rule="evenodd" d="${outer}${inner}"/>` +
        frame(w, h, 2.5, 6, { w: 2, seed: seed + 5, taper: 0.5 })
      );
    }
    case 'seal': {
      const c = w / 2;
      return (
        ring(c, c, c - 1.5, { w: 2, seed, taper: 0.6 }) +
        ring(c, c, c - 5.5, { w: 1.2, seed: seed + 20, taper: 0.6 })
      );
    }
    case 'wash': {
      // Behind the figures of the shop the hatching goes round (two directions), elsewhere one
      const cross = el.matches('.card-icon');
      return (
        hatch(w, h, true, { angle: -40, gap: 6.5, lw: 4.4, alpha: 0.42, seed }) +
        hatch(w, h, true, {
          angle: cross ? 24 : -38.5,
          gap: 13,
          lw: 3.4,
          alpha: 0.2,
          seed: seed + 50,
        })
      );
    }
    case 'tag': {
      // A slip of paper stuck onto the picture
      const grow = press ? 2 : 0;
      return (
        path(inkRect(w, h, 1.1, seed, grow), 'hm-paper') +
        frame(w, h, 1 - grow, 3, { w: 1.5 * bold, seed: seed + 3, taper: 0.5, jit: 0.8 })
      );
    }
    case 'tag-round': {
      const c = w / 2;
      const grow = press ? 2 : 0;
      const ringSeed = seed + 3;
      return (
        path(tightCircle(c, h / 2, c - 1.2 + grow, h / 2 - 1.2 + grow, ringSeed), 'hm-paper') +
        ring(c, h / 2, c - 1.5 + grow, {
          w: 1.5 * bold,
          seed: ringSeed,
          taper: 0.5,
          jit: 0.25,
          wobble: 0.012,
        })
      );
    }
  }
}

// ====== Frost on the sheet ====== //

/**
 * Ice lines collected by thickness: thousands of fine needles go into a few
 * `<path>` elements (one per thickness), so the frost costs almost nothing to draw.
 */
class Ice {
  private readonly d: string[] = ['', '', ''];
  constructor(private readonly seed: number) {}

  /** A needle from (x, y) in direction `a`; `size` 0 (finest) .. 2 (a stem) */
  needle(x: number, y: number, a: number, len: number, size: 0 | 1 | 2, seed: number): void {
    // A long needle bends very slightly, as a hand-drawn line does
    const bend = len > 14 ? (hash(seed * 5.1 + this.seed) - 0.5) * len * 0.08 : 0;
    const mx = x + Math.cos(a) * len * 0.5 - Math.sin(a) * bend;
    const my = y + Math.sin(a) * len * 0.5 + Math.cos(a) * bend;
    const ex = x + Math.cos(a) * len;
    const ey = y + Math.sin(a) * len;
    this.d[size] +=
      `M${r1(x)} ${r1(y)}Q${r1(2 * mx - (x + ex) / 2)} ${r1(2 * my - (y + ey) / 2)} ${r1(ex)} ${r1(ey)}`;
  }

  toString(): string {
    const widths = [0.7, 1.05, 1.5];
    const alphas = [0.55, 0.75, 0.9];
    return this.d
      .map((d, i) =>
        d
          ? `<path class="hm-stroke" stroke-width="${widths[i]}" opacity="${alphas[i]}" d="${d}"/>`
          : '',
      )
      .join('');
  }
}

/**
 * A frost feather, as on a window pane: a stem with dense needles on both
 * sides at ~60°, shorter towards the tip; the big needles have needles of their own.
 */
function feather(
  ice: Ice,
  x: number,
  y: number,
  a: number,
  len: number,
  depth: number,
  seed: number,
) {
  ice.needle(x, y, a, len, depth >= 2 ? 2 : depth === 1 ? 1 : 0, seed);
  if (depth === 0 || len < 8) return;
  const gap = depth >= 2 ? 7 : 4.5;
  const spread = 1.0 + (hash(seed * 1.9) - 0.5) * 0.2;
  for (let t = gap / len + 0.06; t < 0.94; t += gap / len) {
    const px = x + Math.cos(a) * len * t;
    const py = y + Math.sin(a) * len * t;
    // Needles get shorter towards the tip; a little randomness keeps it alive
    const sub = len * (depth >= 2 ? 0.36 : 0.3) * (1 - t) * (0.7 + hash(seed * 3.7 + t * 91) * 0.6);
    for (const side of [1, -1]) {
      const turn = side * (spread + (hash(seed * 5.3 + t * 57 + side) - 0.5) * 0.2);
      if (sub >= 3) feather(ice, px, py, a + turn, sub, depth - 1, seed + t * 31 + side * 7);
    }
  }
}

/** Frost creeping in from a corner of the sheet; `a` is the direction into the sheet */
function cornerFrost(ice: Ice, x: number, y: number, a: number, size: number, seed: number) {
  const stems = 3;
  for (let i = 0; i < stems; i++) {
    // A fan of feathers; the middle one is the longest
    const k = i / (stems - 1) - 0.5;
    const dir = a + k * 1.25 + (hash(seed + i * 4.1) - 0.5) * 0.2;
    const len = size * (1 - Math.abs(k) * 0.55) * (0.85 + hash(seed * 2.2 + i) * 0.3);
    feather(ice, x, y, dir, len, 2, seed + i * 31.7);
  }
  // A few loose crystals in front of the feathers
  for (let i = 0; i < 3; i++) {
    const d = size * (0.9 + hash(seed * 6.1 + i) * 0.35);
    const b = a + (hash(seed * 8.3 + i) - 0.5) * 1.3;
    snowflake(
      ice,
      x + Math.cos(b) * d,
      y + Math.sin(b) * d,
      4 + hash(seed + i) * 3,
      seed + i * 9.9,
    );
  }
}

/** A six-armed snowflake: a dendrite with twigs, a star with a hexagon, or a star with short rays */
function snowflake(ice: Ice, cx: number, cy: number, r: number, seed: number): void {
  const kind = Math.floor(hash(seed * 6.6) * 3);
  const rot = hash(seed * 8.8) * Math.PI;
  const big = r > 9;
  for (let k = 0; k < 6; k++) {
    const a = rot + (k * Math.PI) / 3;
    const s = seed + k * 3.3;
    ice.needle(cx, cy, a, r, big ? 2 : 1, s);
    const at = (t: number): Pt => [cx + Math.cos(a) * r * t, cy + Math.sin(a) * r * t];
    if (kind === 0) {
      // Pairs of twigs along every arm
      for (const [t, l] of [
        [0.38, 0.36],
        [0.62, 0.28],
        [0.82, 0.18],
      ]) {
        const [x, y] = at(t);
        ice.needle(x, y, a + 1.05, r * l, big ? 1 : 0, s + t * 7);
        ice.needle(x, y, a - 1.05, r * l, big ? 1 : 0, s + t * 9);
      }
    } else if (kind === 1) {
      // A hexagon around the centre and a "V" at the tip
      const [x0, y0] = at(0.42);
      const b = a + Math.PI / 3;
      const x1 = cx + Math.cos(b) * r * 0.42;
      const y1 = cy + Math.sin(b) * r * 0.42;
      ice.needle(x0, y0, Math.atan2(y1 - y0, x1 - x0), Math.hypot(x1 - x0, y1 - y0), 1, s + 1);
      const [x, y] = at(0.72);
      ice.needle(x, y, a + 0.75, r * 0.3, big ? 1 : 0, s + 2);
      ice.needle(x, y, a - 0.75, r * 0.3, big ? 1 : 0, s + 3);
    } else {
      // Short rays between the arms and a cross bar on every arm
      ice.needle(cx, cy, a + Math.PI / 6, r * 0.42, 0, s + 4);
      const [x, y] = at(0.55);
      ice.needle(x, y, a + Math.PI / 2, r * 0.16, 0, s + 5);
      ice.needle(x, y, a - Math.PI / 2, r * 0.16, 0, s + 6);
    }
  }
}

/**
 * Frost on the paper: ice feathers creeping in from the corners and pencil
 * snowflakes along the edges of the sheet, half hidden under the content.
 */
function frost(w: number, h: number, seed: number): string {
  const ice = new Ice(seed);
  const size = Math.min(110, w * 0.28);
  cornerFrost(ice, 3, 3, Math.PI / 4, size, seed);
  cornerFrost(ice, w - 3, 3, (Math.PI * 3) / 4, size * 0.8, seed + 1);
  cornerFrost(ice, w - 3, h - 3, (-Math.PI * 3) / 4, size * 0.75, seed + 2);
  cornerFrost(ice, 3, h - 3, -Math.PI / 4, size * 0.9, seed + 3);
  // Snowflakes in the margins: about one per 200 px of the sheet, on alternating sides
  for (let y = size * 1.6, i = 0; y < h - size * 1.4; i++) {
    const left = (i + Math.round(hash(seed * 4.4))) % 2 === 0;
    const r = 9 + hash(seed * 3.1 + i) * 9;
    const x = left ? 8 + r * 0.25 : w - 8 - r * 0.25;
    snowflake(ice, x, y, r, seed + i * 17.9);
    y += 200 * (0.7 + hash(seed + i * 2.9) * 0.6);
  }
  // Inside the sheet only: the frost must not hang over its edge
  const clip = `hm-frost-${Math.round(seed * 1000)}`;
  return (
    `<clipPath id="${clip}"><rect x="2" y="2" width="${r1(w - 4)}" height="${r1(h - 4)}"/></clipPath>` +
    `<g clip-path="url(#${clip})">${ice}</g>`
  );
}

/** A broken line through the corners, with points every few px: corners stay corners after smoothing */
function poly(corners: Pt[], pen: Pen): string {
  const pts: Pt[] = [];
  for (let i = 0; i < corners.length - 1; i++) {
    const [a, b] = [corners[i], corners[i + 1]];
    const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 7));
    for (let k = 0; k < n; k++)
      pts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  pts.push(corners[corners.length - 1]);
  return ribbon(pts, pen);
}

/** Pencil pictures: a snowflake, a star, a little fir tree (each fits the element's box) */
function doodle(kind: string, w: number, h: number, seed: number): string {
  const [cx, cy] = [w / 2, h / 2];
  const r = Math.min(w, h) / 2 - 2;
  const pen: Pen = { w: Math.max(1.6, r * 0.11), seed, taper: 0.55, jit: 0.9 };
  if (kind === 'snowflake') {
    // Six arms, each with a pair of twigs, every stroke on its own
    let out = '';
    const tilt = hash(seed * 1.3) * 0.4;
    for (let k = 0; k < 6; k++) {
      const a = tilt + (k * Math.PI) / 3;
      const at = (d: number, da = 0): Pt => [cx + Math.cos(a + da) * d, cy + Math.sin(a + da) * d];
      const s = { ...pen, seed: seed + k * 7 };
      out += poly([at(r * 0.08), at(r)], s);
      const [bx, by] = at(r * 0.58);
      for (const side of [-1, 1]) {
        const b = a + side * 0.8;
        out += poly(
          [
            [bx, by],
            [bx + Math.cos(b) * r * 0.32, by + Math.sin(b) * r * 0.32],
          ],
          { ...s, w: pen.w * 0.8, seed: s.seed + side * 3 },
        );
      }
    }
    return out;
  }
  if (kind === 'fir') {
    // Three tiers drawn as one outline, a trunk and a star on the top
    const P = (x: number, y: number): Pt => [x * w, y * h];
    return (
      poly(
        [
          P(0.5, 0.08),
          P(0.7, 0.34),
          P(0.6, 0.34),
          P(0.8, 0.6),
          P(0.67, 0.6),
          P(0.9, 0.86),
          P(0.1, 0.86),
          P(0.33, 0.6),
          P(0.2, 0.6),
          P(0.4, 0.34),
          P(0.3, 0.34),
          P(0.5, 0.08),
        ],
        pen,
      ) +
      poly([P(0.5, 0.87), P(0.5, 0.99)], { ...pen, w: pen.w * 1.8, seed: seed + 5 }) +
      // A little shading inside
      `<g transform="translate(${r1(w * 0.25)} ${r1(h * 0.33)})">` +
      hatch(w * 0.5, h * 0.5, true, { angle: -40, gap: 5, lw: 3, alpha: 0.25, seed }) +
      '</g>'
    );
  }
  // A five-pointed star, closed with a little overshoot
  const pts: Pt[] = [];
  const turn = -Math.PI / 2 + (hash(seed * 2.1) - 0.5) * 0.3;
  for (let i = 0; i <= 10; i++) {
    const a = turn + (i * Math.PI) / 5;
    const d = i % 2 ? r * 0.45 : r;
    pts.push([cx + Math.cos(a) * d, cy + Math.sin(a) * d]);
  }
  pts.push([cx + Math.cos(turn + 0.2) * r * 0.8, cy + Math.sin(turn + 0.2) * r * 0.8]);
  return poly(pts, pen);
}

/** Moves a path made of absolute "x y" pairs */
function shift(d: string, dx: number, dy: number): string {
  return d.replace(/(-?\d+\.?\d*) (-?\d+\.?\d*)/g, (_, x: string, y: string) => {
    return `${r1(Number(x) + dx)} ${r1(Number(y) + dy)}`;
  });
}

interface Drawing {
  kind: Kind;
  seed: number;
  svg: SVGSVGElement;
  size: string;
  boils: boolean;
  /** Interval per boil frame in ms (`freeShow`). */
  boilStepMs: number;
  /** The pointer is over the element / the element is pressed (buttons only) */
  hover: boolean;
  press: boolean;
  /** Grows with every redraw on hover: the same button, drawn anew */
  nonce: number;
  /** The pencil outline scribbled around the button while it is hovered or pressed */
  outline?: SVGSVGElement;
  /** Boils by CSS layers (see FREE_BOIL), `layers` hold the variants after the first */
  free: boolean;
  layers?: SVGSVGElement[];
  /** The opacity animations that switch the variants (see freeShow) */
  boiling?: Animation[];
  /** No outline for this button (in the shop): only the redraw answers to the pointer */
  quiet: boolean;
  /** The button has been released: the outline is gone until the pointer comes again */
  spent: boolean;
  /** Timer that ends the redraw animation */
  settle?: number;
  /** Marked while temporarily detached by RouteReuseStrategy so SVGs stay cached in RAM */
  detached?: boolean;
  /** Drawings made ahead of time or already shown (see `render`), the last few */
  cache?: Map<string, Rendered>;
  scribbles?: Map<string, string[]>;
}

interface Rendered {
  markups: string[];
  pieces: number;
}

/** How many drawings of one element are kept: the current one and the next few */
const CACHE_SIZE = 6;

/** Runs when the main thread has nothing to do (Safari has no requestIdleCallback) */
const whenIdle: (fn: (deadline: { timeRemaining(): number }) => void) => void =
  typeof requestIdleCallback === 'function'
    ? (fn) => requestIdleCallback(fn, { timeout: 1500 })
    : (fn) => setTimeout(() => fn({ timeRemaining: () => 8 }), 120);

/**
 * A careless pencil outline around a button, drawn in one go without lifting
 * the pencil: the line follows the shape of the button (a rounded box, or a
 * ring around a round one) and goes round more than once, never along the same
 * way twice. Returned in pieces: each is drawn half-transparent, so where the
 * pencil passes a second time the line gets darker, as on paper.
 */
function scribble(w: number, h: number, round: boolean, seed: number): string[] {
  const turns = 1.55 + hash(seed * 3.9) * 0.2;
  const margin = 4;
  // A rounded box as a superellipse: the longer the button, the squarer its corners
  const power = round ? 2 : 3 + (Math.max(w, h) / Math.min(w, h)) * 0.9;
  const steps = Math.max(24, Math.round(((w + h) * 2 * turns) / 11));
  const start = -2.4 + hash(seed * 1.3) * 1.2;
  const turn = (hash(seed * 6.1) - 0.5) * (round ? 0 : 0.03);
  const tilt = [Math.cos(turn), Math.sin(turn)];
  const raw: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = start + (i / steps) * turns * Math.PI * 2;
    const [c, sn] = [Math.cos(a), Math.sin(a)];
    const lap = (i / steps) * turns;
    // Every lap drifts: a bit wider, a bit shifted
    const out = margin + lap * 3.8 + noise1(i * 0.21 + seed) * 2.8;
    const x = Math.sign(c) * Math.abs(c) ** (2 / power) * (w / 2 + out);
    const y = Math.sign(sn) * Math.abs(sn) ** (2 / power) * (h / 2 + out);
    const [sx, sy] = [noise1(lap * 3.1 + seed * 2) * 3.6, noise1(lap * 2.3 + seed * 5) * 3];
    raw.push([w / 2 + x * tilt[0] - y * tilt[1] + sx, h / 2 + x * tilt[1] + y * tilt[0] + sy]);
  }
  const pts = smooth(raw, 3);
  // About three pieces per lap; neighbours share their end point, so the line has no seams
  const pieces = Math.ceil(turns * 3);
  const per = Math.ceil((pts.length - 1) / pieces);
  const out: string[] = [];
  for (let i0 = 0; i0 < pts.length - 1; i0 += per)
    out.push(
      `M${pts
        .slice(i0, i0 + per + 1)
        .map(([x, y]) => `${r1(x)} ${r1(y)}`)
        .join('L')}`,
    );
  return out;
}

/** The user asked the system for less motion: no drawing animations, no boiling */
const CALM = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
/** A real pointer (mouse): only then is there a hover to answer (a phone has none) */
const HOVER = !!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;

/** Elements that answer to the pointer */
const BUTTONS =
  '.btn-primary, .btn-secondary, .btn-ghost, .card-btn, .snow-mode, .reaction, .pattern-btn, .theme-toggle, .mandarin-chip, .decor-btn, .snow-btn, .zoom button, .mascot-fab';

/** Buttons inside these answer with the redraw only, without the pencil outline */
const QUIET = 'shop-sheet';

/** Room around the element for strokes that overshoot it, px */
const PAD = 18;

/**
 * The tooth of the paper: several layers of smooth noise of different scale (fractal noise,
 * as Perlin's) and a little fine grain. A pencil leaves colour on the bumps of the paper and
 * skips the pits, and bumps come in patches, not as separate points — that is what makes a
 * line look like pencil and not like sand. The field repeats seamlessly (every layer is a
 * lattice that wraps around). Values: 0 in the pits .. 1 on the bumps, `size` x `size` of them.
 */
function toothField(size: number): Float32Array {
  // Cells of each layer across the tile (bumps of 1.5, 2, 3 and 4.5 px) and its share.
  // Bigger patches read as dirt on light fills (the beard of the mascot).
  const layers: [cells: number, weight: number][] = [
    [107, 0.38],
    [80, 0.3],
    [53, 0.2],
    [36, 0.12],
  ];
  const lattices = layers.map(([cells], k) =>
    Float32Array.from({ length: cells * cells }, (_, i) => hash(i * 0.917 + k * 53.3)),
  );
  const ease = (t: number): number => t * t * (3 - 2 * t);
  // Precompute 1D coordinate indices and weights per layer (saves ~3x work in the 2D loop)
  const xTables = layers.map(([cells]) => {
    const idx0 = new Uint16Array(size);
    const idx1 = new Uint16Array(size);
    const tArr = new Float32Array(size);
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells;
      const x0 = Math.floor(fx);
      idx0[x] = x0;
      idx1[x] = (x0 + 1) % cells;
      tArr[x] = ease(fx - x0);
    }
    return { idx0, idx1, tArr };
  });
  const field = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let k = 0; k < layers.length; k++) {
      const [cells, weight] = layers[k];
      const fy = (y / size) * cells;
      const y0 = Math.floor(fy);
      const y1 = (y0 + 1) % cells;
      const ty = ease(fy - y0);
      const oneMinusTy = 1 - ty;
      const g = lattices[k];
      const r0 = y0 * cells;
      const r1off = y1 * cells;
      const { idx0, idx1, tArr } = xTables[k];
      for (let x = 0; x < size; x++) {
        const tx = tArr[x];
        const x0 = idx0[x];
        const x1 = idx1[x];
        const top = g[r0 + x0] * (1 - tx) + g[r0 + x1] * tx;
        const bottom = g[r1off + x0] * (1 - tx) + g[r1off + x1] * tx;
        field[row + x] += weight * (top * oneMinusTy + bottom * ty);
      }
    }
    for (let x = 0; x < size; x++) {
      const i = row + x;
      const n = field[i] * 0.82 + hash(i * 1.37) * 0.18;
      // A soft edge between the pits (low noise) and the bumps
      field[i] = ease(Math.min(1, Math.max(0, (n - 0.36) / 0.22)));
    }
  }
  return field;
}

/**
 * Fine seamless paper-grain tile placed in `--paper-grain` (replaces the expensive
 * SVG `<feTurbulence>` filter on `.page`, `.tabs` and `.sheet`).
 */
function paperGrain(size = 128): void {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const image = ctx.createImageData(size, size);
  const d = image.data;
  for (let i = 0; i < size * size; i++) {
    const v = hash(i * 2.13 + 7.7);
    const j = i * 4;
    d[j] = 115;
    d[j + 1] = 107;
    d[j + 2] = 92;
    d[j + 3] = Math.round(v * 30);
  }
  ctx.putImageData(image, 0, 0);
  canvas.toBlob((blob) => {
    if (!blob) return;
    document.documentElement.style.setProperty(
      '--paper-grain',
      `url(${URL.createObjectURL(blob)})`,
    );
  });

  // Subtle dual-tone paper tooth + fibers for the rolled scroll cylinder so texture reads gently
  // on both dark and light themes without visual noise.
  const rCanvas = document.createElement('canvas');
  rCanvas.width = rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d');
  if (!rCtx) return;
  const rImg = rCtx.createImageData(size, size);
  const rd = rImg.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const v = hash(idx * 3.17 + 19.3);
      const coarse = noise1(x * 0.37 + y * 0.23 + 4.1) * 0.5 + 0.5;
      const speck = v * 0.72 + coarse * 0.28;
      const j = idx * 4;
      if (speck > 0.52) {
        // Light paper fiber flecks
        rd[j] = 246;
        rd[j + 1] = 238;
        rd[j + 2] = 224;
        rd[j + 3] = Math.round(((speck - 0.52) / 0.48) * 28);
      } else {
        // Dark ink/cellulose pores
        rd[j] = 20;
        rd[j + 1] = 16;
        rd[j + 2] = 11;
        rd[j + 3] = Math.round(((0.52 - speck) / 0.52) * 34);
      }
    }
  }
  rCtx.putImageData(rImg, 0, 0);
  // Subtle short paper fibers across the tile
  for (let i = 0; i < 26; i++) {
    const fx = hash(i * 11.3 + 2.1) * size;
    const fy = hash(i * 7.9 + 5.4) * size;
    const len = 2.5 + hash(i * 3.7 + 1.2) * 4.5;
    const ang = hash(i * 17.1 + 8.3) * Math.PI * 2;
    const light = i % 2 === 0;
    rCtx.strokeStyle = light ? 'rgba(248, 240, 226, 0.09)' : 'rgba(22, 18, 12, 0.11)';
    rCtx.lineWidth = 0.8;
    rCtx.beginPath();
    rCtx.moveTo(fx, fy);
    rCtx.lineTo(fx + Math.cos(ang) * len, fy + Math.sin(ang) * len);
    rCtx.stroke();
  }
  rCanvas.toBlob((blob) => {
    if (!blob) return;
    document.documentElement.style.setProperty('--roll-grain', `url(${URL.createObjectURL(blob)})`);
  });
}

/**
 * The tooth as a CSS mask tile (shown 160 px wide), put into the custom property `name`.
 * The image goes through a blob URL: a data URL of this size in a property that hundreds
 * of drawings use would be a heavy string.
 *
 * @param min what is left of the colour in the deepest pits: the lower, the rougher
 */
function toothMask(name: string, field: Float32Array, min: number): void {
  const size = Math.sqrt(field.length);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const image = ctx.createImageData(size, size);
  for (let i = 0; i < field.length; i++) {
    image.data[i * 4 + 3] = Math.round(255 * (min + (1 - min) * field[i]));
  }
  ctx.putImageData(image, 0, 0);
  canvas.toBlob((blob) => {
    if (!blob) return;
    document.documentElement.style.setProperty(name, `url(${URL.createObjectURL(blob)})`);
  });
}

@Injectable({ providedIn: 'root' })
export class Handmade {
  private readonly drawings = new Map<HTMLElement, Drawing>();
  private globalPause = 0;
  private readonly frozenScopes = new Map<HTMLElement, number>();
  private frozenScan = false;
  private readonly frozenResizes = new Set<HTMLElement>();
  // Redraw on the next frame: changing the drawing inside the callback makes the observer loop
  private readonly resizes = new ResizeObserver((entries) => {
    const live: HTMLElement[] = [];
    for (const e of entries) {
      const target = e.target as HTMLElement;
      if (this.isFrozen(target)) this.frozenResizes.add(target);
      else live.push(target);
    }
    if (live.length) requestAnimationFrame(() => this.redrawBatch(live));
  });
  private observer?: MutationObserver;
  private counter = 0;
  private queued = false;

  start(): void {
    this.listen();
    // Changes inside drawings or ticking countdown digits never move drawn shapes around:
    // ignore SVG mutations and characterData outside titles (ResizeObserver handles box changes)
    this.observer = new MutationObserver((records) => {
      const isFxNode = (n: Node) =>
        n instanceof Element &&
        (n.classList.contains('paper-roll') || n.classList.contains('paper-crumple-fx'));
      const relevant = records.some((r) => {
        if (r.target instanceof SVGElement) return false;
        if (r.target instanceof Element && r.target.closest('.paper-roll, .paper-crumple-fx'))
          return false;
        if (r.type === 'childList') {
          for (let i = 0; i < r.addedNodes.length; i++) {
            const n = r.addedNodes[i];
            if (!(n instanceof SVGElement) && !isFxNode(n)) return true;
          }
          for (let i = 0; i < r.removedNodes.length; i++) {
            const n = r.removedNodes[i];
            if (!(n instanceof SVGElement) && !isFxNode(n)) return true;
          }
          return false;
        }
        if (r.type === 'characterData') {
          const el = r.target.parentElement;
          return !!el && !!el.closest('.card > h2, .label, .page-title');
        }
        if (r.type === 'attributes') {
          return r.target instanceof Element && classAffectsDrawing(r.oldValue, r.target);
        }
        return true;
      });
      if (relevant) this.schedule();
    });
    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      // Classes: an option gets selected, a tab becomes active
      attributes: true,
      attributeFilter: ['class'],
      attributeOldValue: true,
    });
    document.fonts?.ready.then(() => this.redrawBatch(Array.from(this.drawings.keys()), true));
    this.scan();
    paperGrain();
    // Build the heavier pencil-grain masks lazily after first paint so initial UI renders at once
    const buildGrain = () => {
      const tooth = toothField(160);
      toothMask('--hm-grain', tooth, 0.3);
      toothMask('--hm-grain-soft', tooth, 0.72);
      toothMask('--m-grain', tooth, 0.56);
      toothMask('--m-grain-dark', tooth, 0.76);
    };
    if (typeof requestIdleCallback === 'function')
      requestIdleCallback(buildGrain, { timeout: 450 });
    else setTimeout(buildGrain, 120);
  }

  private isFrozen(el: Element): boolean {
    if (this.globalPause > 0) return true;
    for (const scope of this.frozenScopes.keys()) {
      if (scope.contains(el)) return true;
    }
    return false;
  }

  /** Synchronously drains pending MutationObserver records and draws any new undrawn hosts. */
  flush(): void {
    const recs = this.observer?.takeRecords();
    if (this.queued || (recs && recs.length)) {
      this.queued = false;
      this.scan();
    }
  }

  /**
   * Freezes idle button pre-rendering, boiling WAAPI layers, and resize redraws inside `scope`
   * (or globally when `scope` is omitted) after ensuring current DOM elements are already drawn.
   * Returns an idempotent resume callback.
   */
  pause(scope?: HTMLElement): () => void {
    this.flush();
    let released = false;
    if (scope) {
      this.frozenScopes.set(scope, (this.frozenScopes.get(scope) ?? 0) + 1);
      for (const [el, d] of this.drawings) {
        if (scope.contains(el)) d.boiling?.forEach((a) => a.pause());
      }
    } else {
      if (++this.globalPause === 1) {
        for (const d of this.drawings.values()) {
          d.boiling?.forEach((a) => a.pause());
        }
      }
    }
    return () => {
      if (released) return;
      released = true;
      if (scope) {
        const left = (this.frozenScopes.get(scope) ?? 1) - 1;
        if (left > 0) this.frozenScopes.set(scope, left);
        else this.frozenScopes.delete(scope);
      } else if (this.globalPause > 0) {
        this.globalPause--;
      }
      for (const [el, d] of this.drawings) {
        if (!d.detached && !this.isFrozen(el)) {
          d.boiling?.forEach((a) => {
            if (a.playState === 'paused') a.play();
          });
        }
      }
      if (this.frozenScan && this.globalPause === 0 && this.frozenScopes.size === 0) {
        this.frozenScan = false;
        this.schedule();
      }
      if (this.frozenResizes.size) {
        const live: HTMLElement[] = [];
        for (const el of Array.from(this.frozenResizes)) {
          if (!this.isFrozen(el)) {
            this.frozenResizes.delete(el);
            live.push(el);
          }
        }
        if (live.length) requestAnimationFrame(() => this.redrawBatch(live));
      }
      if (this.pending.size && !this.idleQueued) {
        for (const el of this.pending) {
          if (!this.isFrozen(el)) {
            this.ahead(el);
            break;
          }
        }
      }
    };
  }

  private schedule(): void {
    if (this.queued) return;
    this.queued = true;
    // Draw in a microtask before the browser paints newly inserted buttons/cards
    queueMicrotask(() => {
      this.queued = false;
      this.scan();
    });
  }

  /** Releases any detached RouteReuseStrategy drawings under `root` when a route handle is evicted. */
  releaseDetachedRoot(root: HTMLElement): void {
    root.removeAttribute('data-hm-keep');
    this.scan();
  }

  private scan(): void {
    // Forget what has permanently left the page, while keeping elements detached by RouteReuseStrategy
    this.drawings.forEach((d, el) => {
      if (!el.isConnected) {
        if (el.closest('[data-hm-keep]')) {
          if (!d.detached) {
            d.detached = true;
            this.resizes.unobserve(el);
            d.boiling?.forEach((a) => a.pause());
          }
          return;
        }
      } else if (kindOf(el) === d.kind) {
        if (d.detached) {
          d.detached = false;
          this.resizes.observe(el);
          if (!this.isFrozen(el)) {
            d.boiling?.forEach((a) => {
              if (a.playState === 'paused') a.play();
            });
          }
        }
        return;
      }
      this.resizes.unobserve(el);
      d.svg.remove();
      d.outline?.remove();
      d.layers?.forEach((layer) => layer.remove());
      el.classList.remove('hm-host', 'hm-ready', 'hm-bare', 'hm-btn');
      this.drawings.delete(el);
    });
    const matched = Array.from(document.querySelectorAll<HTMLElement>(SELECTOR));
    // Phase 1 (read): inspect computed position on new non-field hosts before any DOM writes
    const fresh: { el: HTMLElement; kind: Kind; makeRel: boolean }[] = [];
    for (let i = 0; i < matched.length; i++) {
      const el = matched[i];
      if (this.drawings.has(el)) continue;
      const kind = kindOf(el)!;
      const makeRel = kind !== 'field' && getComputedStyle(el).position === 'static';
      fresh.push({ el, kind, makeRel });
    }
    // Phase 2 (write): attach SVG shells and host classes in one pass
    for (let i = 0; i < fresh.length; i++) {
      const { el, kind, makeRel } = fresh[i];
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', `hm hm-${kind}`);
      svg.setAttribute('aria-hidden', 'true');
      if (kind === 'field') {
        el.after(svg);
      } else {
        el.classList.add('hm-host');
        if (makeRel) el.style.position = 'relative';
        if (kind === 'picture') el.append(svg);
        else el.prepend(svg);
      }
      this.drawings.set(el, {
        kind,
        seed: ++this.counter * 17.7,
        svg,
        size: '',
        boils: el.matches(BOILING),
        boilStepMs: el.matches('.mascot-fab') ? MASCOT_FAB_BOIL_MS : 1000 / BOIL_FPS,
        hover: false,
        press: false,
        nonce: 0,
        quiet: !!el.closest(QUIET),
        free: el.matches(FREE_BOIL),
        spent: false,
      });
      if (el.matches(BUTTONS)) el.classList.add('hm-btn');
      this.resizes.observe(el);
    }
    const live: HTMLElement[] = [];
    for (let i = 0; i < matched.length; i++) {
      const el = matched[i];
      if (!el.classList.contains('hm-ready') || !this.isFrozen(el)) {
        live.push(el);
      } else {
        this.frozenResizes.add(el);
      }
    }
    // Phase 3 (batch read + batch write): measure all boxes once, then update SVG markup
    this.redrawBatch(live);
    // Drop attribute mutations added by scan/redrawBatch itself so it doesn't re-run
    this.observer?.takeRecords();
  }

  private redrawBatch(els: HTMLElement[], force = false): void {
    const boxes: {
      el: HTMLElement;
      w: number;
      h: number;
      left: number;
      top: number;
      titleSpan?: readonly [number, number];
    }[] = [];
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      const d = this.drawings.get(el);
      if (!d) continue;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (!w || !h) continue;
      const left = d.kind === 'field' ? el.offsetLeft - PAD : 0;
      const top = d.kind === 'field' ? el.offsetTop - PAD : 0;
      let titleSpan: [number, number] | undefined;
      if (d.kind === 'title') {
        const range = document.createRange();
        range.selectNodeContents(el);
        const svg = el.querySelector(':scope > svg.hm');
        if (svg) range.setStartAfter(svg);
        const text = range.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        titleSpan = [text.left - box.left - 11, text.right - box.left + 11];
      }
      boxes.push({ el, w, h, left, top, titleSpan });
    }
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      this.redraw(b.el, force, 0, b);
    }
  }

  /**
   * @param animate ms: the new drawing is made stroke by stroke over this time,
   * the old one fades away under it (0: just replace)
   */
  private redraw(
    el: HTMLElement,
    force = false,
    animate = 0,
    box?: {
      w: number;
      h: number;
      left: number;
      top: number;
      titleSpan?: readonly [number, number];
    },
  ): void {
    const d = this.drawings.get(el);
    if (!d) return;
    const w = box ? box.w : el.offsetWidth;
    const h = box ? box.h : el.offsetHeight;
    if (!w || !h) return;
    if (d.kind === 'field') {
      // Follows the field: it is not inside it
      d.svg.style.left = `${box ? box.left : el.offsetLeft - PAD}px`;
      d.svg.style.top = `${box ? box.top : el.offsetTop - PAD}px`;
    }
    const textKey = d.kind === 'title' ? (el.textContent ?? '') : '';
    const state = STATES.filter((c) => el.classList.contains(c)).join('.');
    const keyH = d.kind === 'top-rule' ? 4 : h;
    const size = `${w}x${keyH}|${textKey}|${state}`;
    if (size === d.size && !force) return;
    d.size = size;
    d.svg.setAttribute('width', String(w + PAD * 2));
    d.svg.setAttribute('height', String(keyH + PAD * 2));
    d.svg.setAttribute('viewBox', `${-PAD} ${-PAD} ${w + PAD * 2} ${keyH + PAD * 2}`);
    let html = '';
    const { markups, pieces } = this.render(el, d, w, h, d.nonce, d.press, box?.titleSpan);
    const free = d.free && !CALM;
    const frozen = this.isFrozen(el);
    if (free) {
      // The first variant stays in the drawing, the others go to their own layers
      html = `<g class="hm-v">${markups[0]}</g>`;
      this.freeLayers(d, markups.slice(1));
      // Pressed, hovered, being drawn anew, or frozen during roll: stands still
      this.freeShow(d, !animate && !d.hover && !d.press, frozen);
    } else
      markups.forEach(
        (markup, v) => (html += `<g class="hm-v"${v ? ' style="display:none"' : ''}>${markup}</g>`),
      );
    window.clearTimeout(d.settle);
    d.svg.querySelector(':scope > .hm-old')?.remove();
    if (animate && !CALM) {
      d.svg.style.setProperty('--dur', `${animate}ms`);
      d.svg.style.setProperty('--each', `${(animate / pieces).toFixed(1)}ms`);
      d.svg.innerHTML = `<g class="hm-old">${d.svg.innerHTML}</g>${html}`;
      d.svg.classList.add('hm-anim');
      d.settle = window.setTimeout(() => {
        d.svg.querySelector(':scope > .hm-old')?.remove();
        d.svg.classList.remove('hm-anim');
        if (free) this.freeShow(d, !d.hover && !d.press);
      }, animate + 80);
    } else {
      d.svg.classList.remove('hm-anim');
      d.svg.innerHTML = html;
    }
    el.classList.add('hm-ready');
    if (BARE.includes(d.kind)) el.classList.add('hm-bare');
    if (el.classList.contains('hm-btn')) this.ahead(el);
  }

  /**
   * The drawing of an element (all its boil variants), from the cache when it was
   * made before. The same size, state and seed always give the same drawing.
   */
  private render(
    el: HTMLElement,
    d: Drawing,
    w: number,
    h: number,
    nonce: number,
    press: boolean,
    titleSpan?: readonly [number, number],
  ): Rendered {
    const variants = d.boils && !press ? BOIL_VARIANTS : 1;
    const isBtn = el.classList.contains('hm-btn');
    const seed = d.seed + nonce * 7.7;
    const key = `${d.size}|${seed}|${press ? 1 : 0}|${variants}`;
    const cache = (d.cache ??= new Map());
    let hit = cache.get(key);
    if (hit) {
      // Most recently used goes last: the oldest one leaves first
      cache.delete(key);
    } else {
      hit = { markups: [], pieces: 1 };
      for (let v = 0; v < variants; v++) {
        seq = 0;
        hit.markups.push(
          draw(d.kind, el, w, h, seed + v * 101, press, isBtn && v === 0, titleSpan),
        );
        hit.pieces = Math.max(hit.pieces, seq);
      }
    }
    cache.set(key, hit);
    while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
    return hit;
  }

  private readonly pending = new Set<HTMLElement>();
  private idleQueued = false;

  /**
   * Buttons are drawn anew under the finger (press, release) and on hover. Making a
   * hatching is a lot of path maths: done on the spot it delayed the answer to a tap by
   * tens of milliseconds on a phone. So the next two or three drawings of every button
   * (pressed, released, the next one on hover, the outline) are made ahead of time,
   * when the main thread is idle; the pointer only swaps them in.
   */
  private ahead(el: HTMLElement): void {
    this.pending.add(el);
    if (this.idleQueued) return;
    this.idleQueued = true;
    const work = (deadline: { timeRemaining(): number }) => {
      let done = 0;
      for (const target of this.pending) {
        if (done >= 2 || deadline.timeRemaining() < 6) break;
        if (this.isFrozen(target)) continue;
        this.pending.delete(target);
        const d = this.drawings.get(target);
        const w = target.offsetWidth;
        const h = target.offsetHeight;
        if (!d || !w || !h || !target.isConnected) continue;
        done++;
        // Pressed now / released now, and for a still button the next hover drawing
        this.render(target, d, w, h, d.nonce, !d.press);
        if (!d.boils && HOVER) {
          this.render(target, d, w, h, d.nonce + 1, false);
          this.render(target, d, w, h, d.nonce + 1, true);
        }
        if (!d.quiet) {
          this.scribble(target, d, w, h, d.nonce);
          if (!d.boils && HOVER) this.scribble(target, d, w, h, d.nonce + 1);
        }
      }
      if (this.pending.size && Array.from(this.pending).some((t) => !this.isFrozen(t)))
        whenIdle(work);
      else this.idleQueued = false;
    };
    whenIdle(work);
  }

  /** Pieces of the pencil outline around a button (cached like the drawings) */
  private scribble(el: HTMLElement, d: Drawing, w: number, h: number, nonce: number): string[] {
    const round = d.kind === 'tag-round';
    const key = `${w}x${h}|${nonce}`;
    const cache = (d.scribbles ??= new Map());
    let hit = cache.get(key);
    if (!hit) {
      hit = scribble(w, h, round, d.seed + nonce * 3.3);
      cache.set(key, hit);
      while (cache.size > 3) cache.delete(cache.keys().next().value!);
    }
    return hit;
  }

  /** Variants of a free-boiling drawing as sibling layers, shown in turn by CSS (`hm-free` in styles.scss) */
  private freeLayers(d: Drawing, rest: string[]): void {
    const all = [d.svg, ...(d.layers ??= [])];
    rest.forEach((markup, i) => {
      let layer = d.layers![i];
      if (!layer) {
        layer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        layer.setAttribute('class', `hm hm-${d.kind} hm-free`);
        layer.setAttribute('aria-hidden', 'true');
        // Hidden until freeShow starts the boiling
        layer.style.visibility = 'hidden';
        all[i].after(layer);
        d.layers!.push(layer);
        all.push(layer);
      }
      for (const a of ['width', 'height', 'viewBox']) layer.setAttribute(a, d.svg.getAttribute(a)!);
      layer.innerHTML = markup;
    });
  }

  /**
   * Boiling on (the drawing and its layers take turns) or off (the drawing alone, still).
   *
   * Every variant is shown by its own opacity animation, but all of them run on one clock:
   * started at the zero of the document timeline, each shifted by its share of the cycle.
   * Separate CSS animations drifted apart by a frame now and then, and in that frame no
   * variant was seen — the hatching of the main button blinked. A variant also stays a
   * little longer than its share, so the next one is always there before it goes.
   */
  private freeShow(d: Drawing, on: boolean, startPaused = false): void {
    d.boiling?.forEach((a) => a.cancel());
    d.boiling = undefined;
    const layers = d.layers ?? [];
    d.svg.classList.toggle('hm-free', on);
    layers.forEach((layer) => (layer.style.visibility = on ? '' : 'hidden'));
    if (!on || !layers.length) return;
    const all = [d.svg, ...layers];
    const share = 1 / all.length;
    const frames: Keyframe[] = [
      { opacity: 1, offset: 0 },
      { opacity: 1, offset: share + 0.012 },
      { opacity: 0, offset: share + 0.0121 },
      { opacity: 0, offset: 1 },
    ];
    const duration = all.length * d.boilStepMs;
    d.boiling = all.map((el, i) => {
      // Variant i is seen during its own share of the cycle
      const a = el.animate(frames, {
        duration,
        iterations: Infinity,
        iterationStart: 1 - i * share,
      });
      a.startTime = 0;
      if (startPaused) a.pause();
      return a;
    });
  }

  /** Scribbles the pencil outline around a hovered or pressed button, wipes it afterwards */
  private outline(el: HTMLElement, d: Drawing): void {
    // Not in the shop: there the cards are close together and outline + redraw read as noise,
    // the redraw is the answer by itself
    const wanted = !d.quiet && (d.press || (d.hover && !d.spent));
    if (!wanted) {
      // The line leaves the way it came: its beginning vanishes first
      const gone = d.outline;
      d.outline = undefined;
      gone?.classList.add('hm-leaving');
      if (gone) window.setTimeout(() => gone.remove(), CALM ? 0 : TUNING.scribbleMs + 80);
      return;
    }
    if (d.outline) return;
    const [w, h] = [el.offsetWidth, el.offsetHeight];
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'hm-outline');
    svg.setAttribute('aria-hidden', 'true');
    // The ellipse reaches far beyond the button: its own, bigger room
    const pad = Math.round(Math.max(w, h) * 0.12 + h * 0.2 + 26);
    svg.setAttribute('width', String(w + pad * 2));
    svg.setAttribute('height', String(h + pad * 2));
    svg.setAttribute('viewBox', `${-pad} ${-pad} ${w + pad * 2} ${h + pad * 2}`);
    svg.style.left = svg.style.top = `${-pad}px`;
    // pathLength = 1: the line is "drawn" by moving one dash along it (see styles.scss)
    // A very thick soft pencil; on small buttons a thinner one, or the ring becomes a blot
    const width = Math.min(8, Math.max(4.5, h * 0.13));
    const pieces = this.scribble(el, d, w, h, d.nonce);
    // The pieces are drawn one after another (pathLength = 1: one dash moves along each, see styles.scss)
    const each = TUNING.scribbleMs / pieces.length;
    svg.innerHTML = pieces
      .map(
        (piece, i) =>
          `<path pathLength="1" stroke-width="${r1(width)}" d="${piece}" ` +
          `style="animation-duration:${each.toFixed(0)}ms;animation-delay:${(i * each).toFixed(0)}ms"/>`,
      )
      .join('');
    d.svg.after(svg);
    d.outline = svg;
  }

  /**
   * Buttons answer to the pointer. Hover (mouse): a still button is drawn anew
   * once, a boiling one stops; both get brighter and a pencil outline (not in the shop).
   * Press: the drawing spreads.
   */
  private listen(): void {
    const find = (e: Event): [HTMLElement, Drawing] | null => {
      const el = (e.target as Element | null)?.closest?.<HTMLElement>('.hm-btn');
      const d = el && this.drawings.get(el);
      return el && d ? [el, d] : null;
    };
    const set = (el: HTMLElement, d: Drawing, state: 'hover' | 'press', on: boolean) => {
      if (d[state] === on) return;
      d[state] = on;
      d.svg.classList.toggle(`hm-${state}`, on);
      if (state === 'hover') d.spent = false;
      else if (!on) d.spent = true;
      // Hovering a still button draws it anew; pressing and releasing always redraws.
      // The hatching is drawn anew before the eyes: slowly on hover, quickly under the finger
      if (state === 'hover' && on && !d.boils) d.nonce++;
      if (state === 'press') this.redraw(el, true, TUNING.pressRedrawMs);
      else if (on && !d.boils) this.redraw(el, true, TUNING.hoverRedrawMs);
      // A boiling drawing stands still under the pointer
      else if (d.free && !CALM && !d.svg.classList.contains('hm-anim'))
        this.freeShow(d, !d.hover && !d.press);
      this.outline(el, d);
    };
    if (HOVER) {
      document.addEventListener('pointerover', (e) => {
        const hit = find(e);
        if (hit && e.pointerType === 'mouse') set(...hit, 'hover', true);
      });
    }
    document.addEventListener('pointerout', (e) => {
      const hit = find(e);
      if (!hit || hit[0].contains(e.relatedTarget as Node | null)) return;
      if (HOVER && hit[1].hover) set(...hit, 'hover', false);
      if (hit[1].press) set(...hit, 'press', false);
    });
    document.addEventListener('pointerdown', (e) => {
      const hit = find(e);
      if (hit && !(hit[0] as HTMLButtonElement).disabled) set(...hit, 'press', true);
    });
    const release = () =>
      this.drawings.forEach((d, el) => {
        if (d.press) set(el, d, 'press', false);
      });
    document.addEventListener('pointerup', release);
    document.addEventListener('pointercancel', release);
  }
}

export interface TabSlotBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function strokeLine(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  edge: number,
  seed: number,
): string {
  const len = Math.hypot(x1 - x0, y1 - y0) || 1;
  const n = Math.max(4, Math.round(len / 12));
  const [nx, ny] = [-(y1 - y0) / len, (x1 - x0) / len];
  const tilt = (hash(seed * 3.7) - 0.5) * Math.min(2.6, len * 0.012);
  let d = '';
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    const sway = noise1(i * 0.85 + seed * 2.9) * 0.65 * Math.min(1, t * 4, u * 4);
    const px = x0 + (x1 - x0) * t + nx * (tilt * (t - 0.5) + sway);
    const py = y0 + (y1 - y0) * t + ny * (tilt * (t - 0.5) + sway);
    d += `${i === 0 ? 'M' : 'L'}${r1(px)} ${r1(py)}`;
  }
  return `<path class="hm-stroke hm-dark tab-edge" pathLength="1" data-edge="${edge}" stroke-width="1.6" d="${d}"/>`;
}

function chainedHatchPass(
  slots: TabSlotBox[],
  opts: Omit<Hatch, 'grow' | 'seq'>,
  pass: number,
): string {
  const ds = ['', '', ''];
  const starts: number[] = [];
  const ends: number[] = [];
  const p = (pt: Pt) => `${r1(pt[0])} ${r1(pt[1])}`;
  let prevEnd: Pt | null = null;
  let prevFrom: Pt | null = null;

  slots.forEach((s, si) => {
    const strokes = hatchStrokes(s.w, s.h, false, { ...opts, seed: opts.seed + si * 19 });
    if (!strokes.length) return;
    const shift = (pt: Pt): Pt => [pt[0] + s.x, pt[1] + s.y];
    const endsAt = (i: number): [Pt, Pt] => {
      const [from, , to] = strokes[i];
      return i % 2 ? [shift(to), shift(from)] : [shift(from), shift(to)];
    };

    const [first0] = endsAt(0);
    if (si === 0) {
      starts.push(0);
    } else if (prevEnd && prevFrom) {
      // Soft S-curve bridge through the narrow gap between adjacent tabs
      const midX = (prevEnd[0] + first0[0]) / 2;
      const midY = (prevEnd[1] + first0[1]) / 2;
      const dyPrev = prevEnd[1] - prevFrom[1];
      const dxPrev = prevEnd[0] - prevFrom[0];
      const len = Math.hypot(dxPrev, dyPrev) || 1;
      const ux = (dxPrev / len) * 5;
      const uy = (dyPrev / len) * 5;
      const bridge = `C${p([prevEnd[0] + ux, prevEnd[1] + uy])} ${p([midX, midY])} ${p(first0)}`;
      ds.forEach((_, copy) => (ds[copy] += bridge));
      starts.push(ds[2].length);
    }

    let lastA0: Pt = first0;
    let lastA1: Pt = first0;
    strokes.forEach(([, bendPt], i) => {
      const [a0, a1] = endsAt(i);
      const bend = shift(bendPt);
      ds.forEach((d, copy) => {
        ds[copy] = (d || `M${p(a0)}`) + appendWavy(a0, bend, a1, copy, i, opts.seed + si * 19);
      });
      if (i < strokes.length - 1) {
        const [next] = endsAt(i + 1);
        const turn = turnCurve(a0, a1, next, opts.gap);
        ds.forEach((_, copy) => (ds[copy] += turn));
      }
      lastA0 = a0;
      lastA1 = a1;
    });
    ends.push(ds[2].length);
    prevFrom = lastA0;
    prevEnd = lastA1;
  });

  const bAvg = Math.max(1, opts.lw - 1.4);
  const cls = `hm-stroke tab-snake tab-snake-${pass}`;
  const cuts = ` data-starts="${starts.join(',')}" data-ends="${ends.join(',')}"`;
  return (
    `<g opacity="${(opts.alpha * 0.9).toFixed(2)}">` +
    `<path class="${cls}" pathLength="1000" opacity="0.20" stroke-width="${r1(opts.lw + 0.4)}" d="${ds[0]}"/>` +
    `<path class="${cls}" pathLength="1000" opacity="0.42" stroke-width="${r1(opts.lw - 0.5)}" d="${ds[1]}"/>` +
    `<path class="${cls} tab-snake-ref" pathLength="1000"${cuts} opacity="1" stroke-width="${r1(bAvg)}" d="${ds[2]}"/>` +
    `</g>`
  );
}

/**
 * Renders the shop tab highlight SVG: subtle per-slot fills, three full-slot
 * hatchings chained into one continuous snake path via `--s1-len`/`--s1-off`,
 * and per-slot corner-overshooting outlines that erase and redraw via `stroke-dashoffset`.
 */
export function shopTabsSvg(w: number, h: number, slots: TabSlotBox[], seed = 17): string {
  if (!slots.length || w <= 0 || h <= 0) return '';
  const angle = -42 + (hash(seed * 1.7) - 0.5) * 6;

  const fills = slots
    .map(
      (s, i) =>
        `<g class="tab-fill" data-slot="${i}" style="opacity:0" transform="translate(${r1(s.x)} ${r1(s.y)})">` +
        path(inkRect(s.w, s.h, 1.2, seed + i * 19), 'hm-fill') +
        `</g>`,
    )
    .join('');

  const snake =
    chainedHatchPass(slots, { angle, gap: 5.2, lw: 6, alpha: 0.85, seed }, 1) +
    chainedHatchPass(
      slots,
      { angle: angle + 1.5, gap: 12, lw: 4.5, alpha: 0.38, seed: seed + 50 },
      2,
    );

  const edges = slots
    .map((s, i) => {
      const es = seed + 9 + i * 31;
      const o = (k: number) => 4 * (0.35 + hash(es * 17.3 + k * 5.7));
      return (
        `<g class="tab-edges" data-slot="${i}" transform="translate(${r1(s.x)} ${r1(s.y)})">` +
        strokeLine(-o(1), 0, s.w + o(2), 0, 0, es + 1) +
        strokeLine(s.w, -o(3), s.w, s.h + o(4), 1, es + 2) +
        strokeLine(s.w + o(5), s.h, -o(6), s.h, 2, es + 3) +
        strokeLine(0, s.h + o(7), 0, -o(8), 3, es + 4) +
        `</g>`
      );
    })
    .join('');

  return (
    `<svg class="hm hm-ink-block shop-tab-svg" viewBox="0 0 ${w} ${h}" aria-hidden="true">` +
    fills +
    snake +
    edges +
    `</svg>`
  );
}

/**
 * Generates an organic uneven paper silhouette (`clipPath`) and matching hand-drawn
 * pencil outlines + irregular coiled-paper end ellipses for the scroll roll cylinder.
 */
export function paperRollGraphic(
  w: number,
  h: number,
  orientation: 'horizontal' | 'vertical',
  seed = 23,
): { clipPath: string; svg: string } {
  const horiz = orientation === 'horizontal';
  const L = horiz ? w : h;
  const T = horiz ? h : w;
  if (L <= 4 || T <= 4) return { clipPath: '', svg: '' };

  const pt = (u: number, v: number): Pt => (horiz ? [u, v] : [v, u]);
  const ru = Math.min(5.2, T * 0.22);
  const rv = Math.max(4, T * 0.42);
  const cap = ru + 2;
  const amp = 1.45;
  const steps = Math.max(3, Math.round((L - cap * 2) / 12));

  // Build organic closed body silhouette (top edge -> far cap -> bottom edge -> near cap)
  const bodyPts: Pt[] = [];
  const edgeA: Pt[] = [];
  const edgeB: Pt[] = [];

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = cap + (L - cap * 2) * t;
    const nA = noise1(i * 0.85 + seed * 7.7) * amp;
    const nB = noise1(i * 0.85 + seed * 13.1 + 31) * amp;
    const vA = 1.2 + nA;
    const vB = T - 1.2 + nB;
    bodyPts.push(pt(u, vA));
    edgeA.push(pt(u, vA));
    edgeB.push(pt(u, vB));
  }

  // Right / bottom end cap arc
  const capSteps = 5;
  for (let i = 1; i < capSteps; i++) {
    const a = -Math.PI / 2 + (i / capSteps) * Math.PI;
    const j = noise1(i * 1.1 + seed * 5.1) * 1.1;
    bodyPts.push(pt(L - cap + Math.cos(a) * (cap - 0.5 + j), T / 2 + Math.sin(a) * (T / 2 - 1)));
  }

  for (let i = steps; i >= 0; i--) {
    bodyPts.push(edgeB[i]);
  }

  // Left / top end cap arc
  const startCapArc: Pt[] = [];
  for (let i = 1; i < capSteps; i++) {
    const a = Math.PI / 2 + (i / capSteps) * Math.PI;
    const j = noise1(i * 1.1 + seed * 9.3) * 1.1;
    const p = pt(cap + Math.cos(a) * (cap - 0.5 + j), T / 2 + Math.sin(a) * (T / 2 - 1));
    startCapArc.push(p);
    bodyPts.push(p);
  }

  const clipPath = `path("${blob(bodyPts)}")`;

  // Hand-drawn pencil outlines along both long edges
  const outlines =
    ribbon(edgeA, { w: 1.5, seed: seed + 1, jit: 0.75, taper: 0.45 }) +
    ribbon(edgeB.slice().reverse(), { w: 1.5, seed: seed + 2, jit: 0.75, taper: 0.45 });

  // Vertical rolls are viewed from the bottom end: the top cap curves away without an open spiral.
  const startCapOutline = ribbon([edgeB[0], ...startCapArc, edgeA[0]], {
    w: 1.4,
    seed: seed + 11,
    jit: 0.55,
    taper: 0.35,
  });

  // Subtle longitudinal paper fibers/scratches along the rolled sheet body
  let fibers = '';
  const span = Math.max(20, L - cap * 2 - 12);
  const fiberCount = Math.max(3, Math.round(span / 55));
  for (let f = 0; f < fiberCount; f++) {
    const u0 = cap + 6 + hash(f * 13.7 + seed) * (span - 18);
    const u1 = Math.min(L - cap - 6, u0 + 18 + hash(f * 5.9 + seed) * 28);
    const vBase = T * (0.28 + hash(f * 9.1 + seed * 3) * 0.46);
    const fPts: Pt[] = [
      pt(u0, vBase + noise1(f + seed) * 0.7),
      pt((u0 + u1) / 2, vBase + noise1(f + seed + 4) * 0.9),
      pt(u1, vBase + noise1(f + seed + 8) * 0.7),
    ];
    fibers += ribbon(fPts, { w: 0.75, seed: seed + 40 + f, jit: 0.45, taper: 0.65 });
  }

  // Irregular coiled-paper ellipses at both ends
  const endCoil = (cu: number, s: number): string => {
    const cv = T / 2;
    const ovalPts: Pt[] = [];
    const nOval = 12;
    for (let i = 0; i <= nOval; i++) {
      const a = (i / nOval) * Math.PI * 2 + s * 0.4;
      const k = 1 + 0.16 * noise1(i * 0.9 + s * 4.3);
      ovalPts.push(pt(cu + Math.cos(a) * ru * k, cv + Math.sin(a) * rv * k));
    }
    const baseFill = `<path class="hm-roll-end" d="${blob(ovalPts.slice(0, -1))}"/>`;
    const outerStroke = ribbon(ovalPts, { w: 1.3, seed: s + 3, jit: 0.4, taper: 0.2 });

    const spiralPts: Pt[] = [];
    const nSp = 16;
    for (let i = 0; i <= nSp; i++) {
      const t = i / nSp;
      const a = s + t * Math.PI * 3.6;
      const rad = (0.78 - t * 0.62) * (1 + 0.14 * noise1(i * 0.8 + s * 2.7));
      spiralPts.push(pt(cu + Math.cos(a) * ru * rad, cv + Math.sin(a) * rv * rad));
    }
    const spiralStroke = ribbon(spiralPts, { w: 1.05, seed: s + 7, jit: 0.3, taper: 0.35 });
    const dot = `<circle class="hm-fill" cx="${r1(pt(cu, cv)[0])}" cy="${r1(pt(cu, cv)[1])}" r="1.4" opacity="0.72"/>`;
    return baseFill + outerStroke + spiralStroke + dot;
  };

  const svg =
    `<svg class="hm-roll-svg" width="${r1(w)}" height="${r1(h)}" viewBox="0 0 ${r1(w)} ${r1(h)}" aria-hidden="true">` +
    `<g opacity="0.13">${fibers}</g>` +
    outlines +
    (horiz ? endCoil(cap, seed + 11) : startCapOutline) +
    endCoil(L - cap, seed + 29) +
    `</svg>`;

  return { clipPath, svg };
}
