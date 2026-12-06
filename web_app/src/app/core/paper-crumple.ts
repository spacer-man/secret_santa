/**
 * Stop-motion crumpled-paper animation frames (inspired by classic stop-motion paper unfold).
 * Precomputes a 6-frame discrete unfold geometry and bakes all 6 poses once per theme palette
 * onto cached offscreen canvases so runtime playback is a single Canvas drawImage per step.
 */

export interface CrumpleFrame {
  clipPath: string;
  transform: string;
  wadOpacity: string;
}

const COLS = 6;
const ROWS = 5;
const STEPS = 6;
const SPRITE_W = 320;
const SPRITE_H = 260;

interface Vec2 {
  x: number;
  y: number;
}

interface Vec3 extends Vec2 {
  z: number;
}

interface FacetGeom {
  a: Vec2;
  b: Vec2;
  c: Vec2;
  kind: 'hi' | 'lo';
  op: number;
}

interface StepGeom extends CrumpleFrame {
  crumple: number;
  wadOpNum: number;
  boundary: Vec2[];
  facets: FacetGeom[];
  ridges: [Vec2, Vec2][];
  flaps: Vec2[][];
}

// 7 intersecting fold planes across [0..1]^2: [px, py, angleRad, amp, sharpness]
const CREASES: readonly [number, number, number, number, number][] = [
  [0.47, 0.53, 0.38, 0.3, 3.5],
  [0.54, 0.43, -0.82, -0.28, 3.3],
  [0.3, 0.36, 1.18, 0.24, 4.1],
  [0.69, 0.64, 2.02, -0.24, 3.9],
  [0.27, 0.71, -0.28, 0.2, 4.4],
  [0.73, 0.27, 1.56, -0.19, 4.6],
  [0.5, 0.5, 2.62, 0.17, 5.0],
];

// Discrete stop-motion poses: [openRatio, scaleX, scaleY, rotateDeg, wadOpacity]
const POSES: readonly [number, number, number, number, number][] = [
  [0.06, 0.54, 0.68, -13, 1.0],
  [0.24, 0.72, 0.78, 8, 0.68],
  [0.46, 0.87, 0.88, -5.5, 0.16],
  [0.68, 0.95, 0.94, 3, 0],
  [0.86, 0.99, 0.98, -1.2, 0],
  [0.96, 1.0, 1.0, 0.4, 0],
];

function hash01(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function heightAt(u: number, v: number): number {
  let z = 0;
  for (let i = 0; i < CREASES.length; i++) {
    const [px, py, ang, amp, sharp] = CREASES[i];
    const d = Math.abs((u - px) * Math.cos(ang) + (v - py) * Math.sin(ang));
    z += amp * (1 - Math.min(1, d * sharp));
  }
  z += 0.045 * Math.sin(u * 13.4 + v * 8.7) + 0.03 * Math.cos(u * 17.2 - v * 11.1);
  return z;
}

function triNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const e1x = b.x - a.x;
  const e1y = b.y - a.y;
  const e1z = b.z - a.z;
  const e2x = c.x - a.x;
  const e2y = c.y - a.y;
  const e2z = c.z - a.z;
  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;
  if (nz < 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

function f1(n: number): string {
  return n.toFixed(1);
}

function buildStepGeom(stepIdx: number): StepGeom {
  const [open, sx, sy, rot, wadOpacity] = POSES[stepIdx];
  const crumple = 1 - open;

  // Build jittered grid vertices in 0..100 space
  const grid: Vec3[][] = [];
  for (let r = 0; r <= ROWS; r++) {
    const row: Vec3[] = [];
    for (let c = 0; c <= COLS; c++) {
      let u = c / COLS;
      let v = r / ROWS;
      const border = c === 0 || c === COLS || r === 0 || r === ROWS;
      if (!border) {
        u += (hash01(c * 13 + r * 37 + 1) - 0.5) * (0.7 / COLS);
        v += (hash01(c * 29 + r * 19 + 7) - 0.5) * (0.7 / ROWS);
      }

      const zRaw = heightAt(u, v);
      const dx = u - 0.5;
      const dy = v - 0.5;
      const rad = Math.hypot(dx, dy);

      // Corners and crease valleys pull inward unevenly as paper crumples
      const cornerBias = border ? 0.14 * rad : 0;
      const creasePull = 0.16 * Math.abs(zRaw);
      const jitt =
        (hash01(c * 41 + r * 53 + stepIdx * 11) - 0.5) * (border ? 0.14 : 0.08) * crumple;
      const pull = Math.max(0.28, 1 - crumple * (0.54 + cornerBias + creasePull) + jitt);

      const x = (0.5 + dx * pull + zRaw * 0.07 * crumple) * 100;
      const y = (0.5 + dy * pull - zRaw * 0.06 * crumple) * 100;
      const z = zRaw * crumple * 58;
      row.push({ x, y, z });
    }
    grid.push(row);
  }

  // Clockwise boundary loop of the sheet (22 points)
  const boundary: Vec2[] = [];
  for (let c = 0; c <= COLS; c++) boundary.push(grid[0][c]);
  for (let r = 1; r <= ROWS; r++) boundary.push(grid[r][COLS]);
  for (let c = COLS - 1; c >= 0; c--) boundary.push(grid[ROWS][c]);
  for (let r = ROWS - 1; r >= 1; r--) boundary.push(grid[r][0]);

  const clipPath = `polygon(${boundary.map((p) => `${f1(p.x)}% ${f1(p.y)}%`).join(',')})`;

  // 3D directional lighting for every triangle facet
  const lx = -0.52;
  const ly = -0.62;
  const lz = 0.59;
  const facets: FacetGeom[] = [];
  const ridges: [Vec2, Vec2][] = [];

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const p00 = grid[r][c];
      const p10 = grid[r][c + 1];
      const p01 = grid[r + 1][c];
      const p11 = grid[r + 1][c + 1];
      const flip = hash01(c * 17 + r * 31) > 0.5;
      const tris: [Vec3, Vec3, Vec3][] = flip
        ? [
            [p00, p10, p11],
            [p00, p11, p01],
          ]
        : [
            [p00, p10, p01],
            [p10, p11, p01],
          ];

      for (const [a, b, d] of tris) {
        const n = triNormal(a, b, d);
        const lit = n.x * lx + n.y * ly + n.z * lz - lz;
        if (lit > 0.015) {
          facets.push({ a, b, c: d, kind: 'hi', op: Math.min(0.6, lit * (0.85 + crumple * 1.4)) });
        } else if (lit < -0.015) {
          facets.push({
            a,
            b,
            c: d,
            kind: 'lo',
            op: Math.min(0.58, -lit * (0.85 + crumple * 1.25)),
          });
        }
        // Highlight steep fold ridges
        if (Math.abs(lit) > 0.14 && crumple > 0.06) {
          ridges.push([a, d]);
        }
      }
    }
  }

  // Physical folded-over opaque paper flaps anchored cleanly to sections of the outer boundary
  const flaps: Vec2[][] = [];
  const makeFlap = (startIdx: number, endIdx: number, tipU: number, tipV: number): Vec2[] => {
    const pts: Vec2[] = [];
    for (let i = startIdx; i <= endIdx; i++) {
      pts.push(boundary[i % boundary.length]);
    }
    const r = Math.min(ROWS, Math.max(0, Math.round(tipV * ROWS)));
    const c = Math.min(COLS, Math.max(0, Math.round(tipU * COLS)));
    pts.push(grid[r][c]);
    return pts;
  };

  if (stepIdx <= 1) {
    flaps.push(makeFlap(3, 8, 0.58, 0.48));
    flaps.push(makeFlap(12, 17, 0.42, 0.58));
  }
  if (stepIdx === 0 || stepIdx === 2) {
    flaps.push(makeFlap(18, 22, 0.45, 0.4));
  }
  if (stepIdx === 3) {
    flaps.push(makeFlap(5, 9, 0.72, 0.44));
  }

  return {
    clipPath,
    transform: `scale(${sx.toFixed(3)}, ${sy.toFixed(3)}) rotate(${rot}deg)`,
    wadOpacity: wadOpacity.toFixed(2),
    crumple,
    wadOpNum: wadOpacity,
    boundary,
    facets,
    ridges,
    flaps,
  };
}

let cachedGeoms: StepGeom[] | null = null;
const spriteCache = new Map<string, HTMLCanvasElement[]>();

function getStepGeoms(): StepGeom[] {
  if (!cachedGeoms) {
    cachedGeoms = Array.from({ length: STEPS }, (_, i) => buildStepGeom(i));
  }
  return cachedGeoms;
}

/** Returns the cached 6 stop-motion poses (0 = tight crumpled wad, 5 = nearly flat). */
export function getCrumpleFrames(): readonly CrumpleFrame[] {
  return getStepGeoms();
}

function tracePoly(ctx: CanvasRenderingContext2D, pts: readonly Vec2[]): void {
  if (!pts.length) return;
  ctx.beginPath();
  ctx.moveTo((pts[0].x * SPRITE_W) / 100, (pts[0].y * SPRITE_H) / 100);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo((pts[i].x * SPRITE_W) / 100, (pts[i].y * SPRITE_H) / 100);
  }
  ctx.closePath();
}

function bakeSpriteSet(host: HTMLElement): HTMLCanvasElement[] {
  const cs = getComputedStyle(host);
  const paper = cs.getPropertyValue('--paper').trim() || '#20222a';
  const paper2 = cs.getPropertyValue('--paper-2').trim() || '#2a2d37';
  const hi = cs.getPropertyValue('--crumple-hi').trim() || 'rgba(255,255,255,0.22)';
  const lo = cs.getPropertyValue('--crumple-lo').trim() || 'rgba(0,0,0,0.45)';
  const rule = cs.getPropertyValue('--rule').trim() || 'rgba(255,255,255,0.28)';
  const key = `${paper}|${paper2}|${hi}|${lo}|${rule}`;
  const hit = spriteCache.get(key);
  if (hit) return hit;

  const geoms = getStepGeoms();
  const sprites = geoms.map((g, stepIdx) => {
    const c = document.createElement('canvas');
    c.width = SPRITE_W;
    c.height = SPRITE_H;
    const ctx = c.getContext('2d');
    if (!ctx) return c;

    ctx.save();
    tracePoly(ctx, g.boundary);
    ctx.clip();

    if (g.wadOpNum > 0) {
      ctx.globalAlpha = g.wadOpNum;
      ctx.fillStyle = paper;
      ctx.fillRect(0, 0, SPRITE_W, SPRITE_H);
      // Subtle paper fiber speckles without DOM masks
      ctx.fillStyle = hi;
      for (let i = 0; i < 60; i++) {
        ctx.globalAlpha = g.wadOpNum * (0.04 + hash01(i * 7 + stepIdx) * 0.05);
        ctx.fillRect(
          hash01(i * 19 + 3) * SPRITE_W,
          hash01(i * 31 + 11) * SPRITE_H,
          2,
          2,
        );
      }
    }

    for (const f of g.facets) {
      ctx.globalAlpha = f.op;
      ctx.fillStyle = f.kind === 'hi' ? hi : lo;
      ctx.beginPath();
      ctx.moveTo((f.a.x * SPRITE_W) / 100, (f.a.y * SPRITE_H) / 100);
      ctx.lineTo((f.b.x * SPRITE_W) / 100, (f.b.y * SPRITE_H) / 100);
      ctx.lineTo((f.c.x * SPRITE_W) / 100, (f.c.y * SPRITE_H) / 100);
      ctx.closePath();
      ctx.fill();
    }

    const ridgeOp = Math.min(0.45, g.crumple * 0.55);
    if (g.ridges.length && ridgeOp > 0.03) {
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const [a, b] of g.ridges) {
        ctx.moveTo((a.x * SPRITE_W) / 100, (a.y * SPRITE_H) / 100);
        ctx.lineTo((b.x * SPRITE_W) / 100, (b.y * SPRITE_H) / 100);
      }
      ctx.globalAlpha = ridgeOp;
      ctx.strokeStyle = lo;
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.globalAlpha = ridgeOp * 0.35;
      ctx.strokeStyle = hi;
      ctx.lineWidth = 0.85;
      ctx.stroke();
    }

    // Physical folded-over flaps baked with soft shadow into the sprite
    for (const flap of g.flaps) {
      ctx.save();
      ctx.globalAlpha = 1;
      tracePoly(ctx, flap);
      ctx.shadowColor = 'rgba(0, 0, 0, 0.34)';
      ctx.shadowBlur = 6;
      ctx.shadowOffsetY = 3;
      ctx.fillStyle = paper2;
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();

    // Outer sheet rim highlight/stroke
    tracePoly(ctx, g.boundary);
    ctx.globalAlpha = 0.35 + g.crumple * 0.45;
    ctx.strokeStyle = rule;
    ctx.lineWidth = 1.5 + g.crumple * 1.8;
    ctx.stroke();

    return c;
  });

  spriteCache.set(key, sprites);
  return sprites;
}

export interface CrumpleOverlay {
  root: HTMLElement;
  applyStep: (stepIdx: number) => void;
}

/** Mounts a single pre-baked canvas crumpled paper overlay inside `host`. */
export function createCrumpleOverlay(host: HTMLElement): CrumpleOverlay {
  const frames = getStepGeoms();
  const sprites = bakeSpriteSet(host);
  const canvas = document.createElement('canvas');
  canvas.className = 'paper-crumple-fx';
  canvas.width = SPRITE_W;
  canvas.height = SPRITE_H;
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  host.appendChild(canvas);

  let lastStep = -1;
  return {
    root: canvas,
    applyStep(stepIdx: number) {
      const clamped = Math.max(0, Math.min(frames.length - 1, stepIdx));
      if (clamped === lastStep) return;
      lastStep = clamped;
      const frame = frames[clamped];
      host.style.clipPath = frame.clipPath;
      host.style.transform = frame.transform;
      canvas.dataset['step'] = String(clamped);
      canvas.dataset['wadOp'] = frame.wadOpacity;
      if (ctx) {
        ctx.clearRect(0, 0, SPRITE_W, SPRITE_H);
        ctx.drawImage(sprites[clamped], 0, 0, SPRITE_W, SPRITE_H);
      }
    },
  };
}
