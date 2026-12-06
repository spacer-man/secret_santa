/**
 * Stop-motion crumpled-paper animation frames (inspired by classic stop-motion paper unfold).
 * Generates a precomputed 6-frame discrete unfold sequence from an irregular triangulated 3D
 * crease mesh, using theme CSS tokens (`--paper`, `--paper-2`, `--paper-grain`, `--crumple-hi`,
 * `--crumple-lo`) so paper grain and lighting adapt automatically to light and dark themes.
 */

export interface CrumpleFrame {
  clipPath: string;
  transform: string;
  wadOpacity: string;
  flaps: string[];
  meshMarkup: string;
}

const COLS = 6;
const ROWS = 5;
const STEPS = 6;

interface Vec3 {
  x: number;
  y: number;
  z: number;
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

function buildStepFrame(stepIdx: number): CrumpleFrame {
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
  const boundary: Vec3[] = [];
  for (let c = 0; c <= COLS; c++) boundary.push(grid[0][c]);
  for (let r = 1; r <= ROWS; r++) boundary.push(grid[r][COLS]);
  for (let c = COLS - 1; c >= 0; c--) boundary.push(grid[ROWS][c]);
  for (let r = ROWS - 1; r >= 1; r--) boundary.push(grid[r][0]);

  const clipPath = `polygon(${boundary.map((p) => `${f1(p.x)}% ${f1(p.y)}%`).join(',')})`;

  // 3D directional lighting for every triangle facet
  const lx = -0.52;
  const ly = -0.62;
  const lz = 0.59;
  const facets: string[] = [];
  const ridges: string[] = [];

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
        const pts = `${f1(a.x)},${f1(a.y)} ${f1(b.x)},${f1(b.y)} ${f1(d.x)},${f1(d.y)}`;
        if (lit > 0.015) {
          const op = Math.min(0.6, lit * (0.85 + crumple * 1.4));
          facets.push(
            `<polygon points="${pts}" fill="var(--crumple-hi)" fill-opacity="${op.toFixed(2)}"/>`,
          );
        } else if (lit < -0.015) {
          const op = Math.min(0.58, -lit * (0.85 + crumple * 1.25));
          facets.push(
            `<polygon points="${pts}" fill="var(--crumple-lo)" fill-opacity="${op.toFixed(2)}"/>`,
          );
        }
        // Highlight steep fold ridges
        if (Math.abs(lit) > 0.14 && crumple > 0.06) {
          ridges.push(`M${f1(a.x)},${f1(a.y)} L${f1(d.x)},${f1(d.y)}`);
        }
      }
    }
  }

  const ridgeOp = Math.min(0.45, crumple * 0.55);
  const rimPts = boundary.map((p) => `${f1(p.x)},${f1(p.y)}`).join(' ');
  const meshMarkup =
    facets.join('') +
    (ridges.length && ridgeOp > 0.03
      ? `<path d="${ridges.join(' ')}" fill="none" stroke="var(--crumple-lo)" stroke-width="0.45" stroke-opacity="${ridgeOp.toFixed(2)}"/>` +
        `<path d="${ridges.join(' ')}" fill="none" stroke="var(--crumple-hi)" stroke-width="0.3" stroke-opacity="${(ridgeOp * 0.35).toFixed(2)}"/>`
      : '') +
    `<polygon points="${rimPts}" fill="none" stroke="var(--rule)" stroke-width="${(0.55 + crumple * 0.7).toFixed(2)}" stroke-opacity="${(0.35 + crumple * 0.45).toFixed(2)}"/>`;

  // Physical folded-over opaque paper flaps anchored cleanly to sections of the outer boundary
  const flaps: string[] = [];
  const makeFlap = (startIdx: number, endIdx: number, tipU: number, tipV: number): string => {
    const pts: string[] = [];
    for (let i = startIdx; i <= endIdx; i++) {
      const p = boundary[i % boundary.length];
      pts.push(`${f1(p.x)}% ${f1(p.y)}%`);
    }
    const r = Math.min(ROWS, Math.max(0, Math.round(tipV * ROWS)));
    const c = Math.min(COLS, Math.max(0, Math.round(tipU * COLS)));
    const tip = grid[r][c];
    pts.push(`${f1(tip.x)}% ${f1(tip.y)}%`);
    return `polygon(${pts.join(',')})`;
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
    flaps,
    meshMarkup,
  };
}

let cachedFrames: CrumpleFrame[] | null = null;
let cachedMeshGroups: SVGGElement[] | null = null;

/** Returns the cached 6 stop-motion poses (0 = tight crumpled wad, 5 = nearly flat). */
export function getCrumpleFrames(): readonly CrumpleFrame[] {
  if (!cachedFrames) {
    cachedFrames = Array.from({ length: STEPS }, (_, i) => buildStepFrame(i));
  }
  return cachedFrames;
}

function getCachedMeshGroups(ns: string): SVGGElement[] {
  if (cachedMeshGroups) return cachedMeshGroups;
  const frames = getCrumpleFrames();
  const parser = document.createElementNS(ns, 'svg');
  const groups = frames.map((frame) => {
    parser.innerHTML = frame.meshMarkup;
    const g = document.createElementNS(ns, 'g') as SVGGElement;
    g.setAttribute('display', 'none');
    while (parser.firstChild) g.appendChild(parser.firstChild);
    return g;
  });
  cachedMeshGroups = groups;
  return groups;
}

export interface CrumpleOverlay {
  root: HTMLElement;
  applyStep: (stepIdx: number) => void;
}

/** Mounts a lightweight theme-textured crumpled paper overlay inside `host`. */
export function createCrumpleOverlay(host: HTMLElement): CrumpleOverlay {
  const frames = getCrumpleFrames();
  const root = document.createElement('div');
  root.className = 'paper-crumple-fx';
  root.setAttribute('aria-hidden', 'true');

  const wad = document.createElement('div');
  wad.className = 'paper-crumple-wad';
  root.appendChild(wad);

  const flaps = [0, 1, 2].map(() => {
    const f = document.createElement('div');
    f.className = 'paper-crumple-flap';
    root.appendChild(f);
    return f;
  });

  const ns = 'http://www.w3.org/2000/svg';
  const mesh = document.createElementNS(ns, 'svg');
  mesh.setAttribute('class', 'paper-crumple-mesh');
  mesh.setAttribute('viewBox', '0 0 100 100');
  mesh.setAttribute('preserveAspectRatio', 'none');
  const meshGroups = getCachedMeshGroups(ns).map((g) => g.cloneNode(true) as SVGGElement);
  for (const g of meshGroups) mesh.appendChild(g);
  root.appendChild(mesh);

  host.appendChild(root);

  let lastStep = -1;
  return {
    root,
    applyStep(stepIdx: number) {
      const clamped = Math.max(0, Math.min(frames.length - 1, stepIdx));
      if (clamped === lastStep) return;
      if (lastStep >= 0) meshGroups[lastStep].setAttribute('display', 'none');
      meshGroups[clamped].removeAttribute('display');
      lastStep = clamped;
      const frame = frames[clamped];
      host.style.clipPath = frame.clipPath;
      host.style.transform = frame.transform;
      wad.style.opacity = frame.wadOpacity;
      for (let i = 0; i < flaps.length; i++) {
        const f = flaps[i];
        const poly = frame.flaps[i];
        if (poly) {
          f.style.display = '';
          f.style.clipPath = poly;
        } else {
          f.style.display = 'none';
        }
      }
    },
  };
}
