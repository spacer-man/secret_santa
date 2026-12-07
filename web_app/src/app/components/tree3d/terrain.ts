/**
 * Snowy ground around the courtyard: one smooth uneven surface with drifts
 * (a ridge along the fence, mounds on the field, soft undulation), flat on the
 * cobblestone plaza, at the cabin and on the path to it.
 * Objects standing on the snow take their height from terrainHeight().
 */
import * as THREE from 'three';

const PLAZA = 7.25;
const CABIN_ANGLE = (14 / 20) * Math.PI * 2 - 0.12;
const CABIN_X = Math.cos(CABIN_ANGLE) * 12.5;
const CABIN_Z = Math.sin(CABIN_ANGLE) * 12.5;
const GATE_X = Math.cos(CABIN_ANGLE) * 8.6;
const GATE_Z = Math.sin(CABIN_ANGLE) * 8.6;
const SEG_DX = CABIN_X - GATE_X;
const SEG_DZ = CABIN_Z - GATE_Z;
const SEG_LEN2 = SEG_DX * SEG_DX + SEG_DZ * SEG_DZ;

function rand(seed: number): number {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
}

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Mounds on the field: x, z, radius, height */
const MOUNDS: [number, number, number, number, number, number][] = [];
for (let i = 0; i < 46; i++) {
  const a = rand(i * 1.7 + 3) * Math.PI * 2;
  const r = 11 + Math.pow(rand(i * 2.3 + 1), 0.8) * 32;
  const size = 1.1 + rand(i * 5.1) * 1.8 * (r / 22);
  MOUNDS.push([
    Math.cos(a) * r,
    Math.sin(a) * r,
    size * size * 4,
    1 / (size * size * 0.6),
    0.9 + rand(i * 4.7) * 1.4,
    size,
  ]);
}

function distToCabinPath(x: number, z: number): number {
  const t = Math.min(1, Math.max(0, ((x - GATE_X) * SEG_DX + (z - GATE_Z) * SEG_DZ) / SEG_LEN2));
  return Math.hypot(x - (GATE_X + SEG_DX * t), z - (GATE_Z + SEG_DZ * t));
}

export function terrainHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  if (r < PLAZA) return 0;
  const a = Math.atan2(z, x);

  // Drift along the outside of the fence, its height varies around the circle
  const ridgeH = 1.0 * (0.65 + 0.35 * Math.sin(a * 5 + 1) * Math.sin(a * 3 - 0.5));
  const dOut = (r - 9.6) / 0.6;
  const dIn = (r - 8.15) / 0.28;
  let h = ridgeH * Math.exp(-(dOut * dOut)) + 0.18 * Math.exp(-(dIn * dIn));

  // Mounds and gentle waves on the field
  for (let i = 0; i < MOUNDS.length; i++) {
    const m = MOUNDS[i];
    const dx = x - m[0];
    const dz = z - m[1];
    const d2 = dx * dx + dz * dz;
    if (d2 < m[2]) h += m[4] * Math.exp(-d2 * m[3]);
  }
  h +=
    smooth(10, 16, r) *
    0.25 *
    (Math.sin(x * 0.23 + 1) * Math.cos(z * 0.19) + 0.5 * Math.sin(x * 0.11 - z * 0.13));

  // Flat around the cabin and on the path from the gate to the porch
  const flat = Math.max(
    1 - smooth(3.6, 5.2, Math.hypot(x - CABIN_X, z - CABIN_Z)),
    1 - smooth(0.9, 1.7, distToCabinPath(x, z)),
  );
  h *= 1 - flat;

  // Rise smoothly from the plaza edge
  return Math.max(0, h * smooth(PLAZA, PLAZA + 0.5, r));
}

/** Terrain mesh: polar grid, denser near the courtyard */
export function terrainGeometry(): THREE.BufferGeometry {
  // Dense enough for smooth drifts while keeping vertex/outline cost mobile-friendly
  const rings = 56;
  const segs = 144;
  const positions = new Float32Array((rings + 1) * segs * 3);
  const index = new Uint16Array(rings * segs * 6);
  let p = 0;
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const r = PLAZA - 0.05 + (70 - PLAZA) * Math.pow(t, 1.7);
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      positions[p++] = x;
      positions[p++] = terrainHeight(x, z);
      positions[p++] = z;
    }
  }
  let q = 0;
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < segs; j++) {
      const a = i * segs + j;
      const b = i * segs + ((j + 1) % segs);
      const c = (i + 1) * segs + j;
      const d = (i + 1) * segs + ((j + 1) % segs);
      index[q++] = a;
      index[q++] = b;
      index[q++] = c;
      index[q++] = b;
      index[q++] = d;
      index[q++] = c;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  g.computeVertexNormals();
  return g;
}

/**
 * Outline for the terrain: back faces pushed out along the normals by a
 * constant width on screen. Shows up as ink lines on the crests of drifts.
 */
export function terrainOutline(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: `
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vec3 n = normalize(normalMatrix * normal);
        mv.xyz += n * (-mv.z) * 0.004;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `void main() { gl_FragColor = vec4(0.1, 0.11, 0.26, 1.0);
          // The colours above are display (sRGB) values
 gl_FragColor = sRGBTransferEOTF( gl_FragColor );
#include <colorspace_fragment>
 }`,
  });
}
