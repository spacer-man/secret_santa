/**
 * 3D New Year courtyard (three.js, toon / cel shading).
 *
 * Static world: podium, cobblestones, fence with lanterns, cabin, forest, mountains, sky.
 * Dynamic: balls (hung / lit), gifts (wishes on moderation), garland, star, level effects.
 * Horizontal drag rotates the camera 360°, vertical swipes keep scrolling the page.
 */
import * as THREE from 'three';
import type { TreeBall, TreeData } from '../../core/api';
import { TUNING } from '../../core/tuning';
import { buildCabin } from './cabin';
import { CabinLights, LightSkin } from './cabin-lights';
import { instancedOutline, withOutline } from './outline';
import { bakeStatic } from './bake';
import { PerfHud } from './perf-hud';
import { terrainGeometry, terrainHeight, terrainOutline } from './terrain';
import { ModelName, Models } from './models';
import { Body, Circle, FREE, circlesOf, displacement, makeBody, resolve, shape } from './layout';
import {
  TIERS,
  TREE_TOP,
  buildFirTree,
  treeBranchTip,
  treeRadius,
  treeRadiusAt,
} from './tree-model';
import { Glitter, buildGlitter, sampleSurface, snowMaterial } from './snow';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';

const CAN_HOVER = !!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { HIDDEN_LAYER, emit, pushForward } from './glow';
import { SunPlace, blendDaylight, daylightAt, sunInScene } from './daytime';
import { FACING_DECAY, LANTERN_LIGHT, Lanterns, facingLights, lanternFactory } from './lantern';
import {
  Birds,
  ShootingStar,
  buildBirds,
  buildFootprints,
  buildPuff,
  buildShootingStar,
  puffScale,
} from './life';

/** A ball place: where the thread is tied and where the ball centre hangs */
/** Snowfall and sky at one moment (see TreeWorld.SNOWFALL) */
interface Weather {
  count: number;
  size: number;
  speed: number;
  wind: number;
  stars: number;
  glitter: number;
}

const lerp = THREE.MathUtils.lerp;

/** Size of the small arrows over the free places (the big one over a heap is 1.8) */
const SMALL_ARROW = 1.4;

interface BallSlot {
  top: THREE.Vector3;
  ball: THREE.Vector3;
}

export interface SceneCallbacks {
  ball(ball: TreeBall): void;
  star(): void;
  addBall(): void;
  /** A courtyard place was tapped in decorate mode (item: what stands there, if anything) */
  pad(pad: number, corner: string, item: string | null): void;
  /** The camera left the focused corner (the user started rotating) */
  focusLost(): void;
  /** The camera flies to a corner */
  focused?(corner: number): void;
  /** The cabin was tapped */
  cabin?(): void;
}

const BALL_COLORS: Record<string, number> = {
  red: 0xff2d55,
  gold: 0xffc94a,
  silver: 0xdfe7f5,
  blue: 0x3d8bff,
  green: 0x22d17c,
  purple: 0xa06bff,
  pink: 0xff7ab8,
  orange: 0xff9330,
};

// Zoom: 0 = close to the tree, 1 = whole courtyard
const ZOOM_NEAR = { distance: 8.5, elevation: 0.2, target: 2.9 };
const ZOOM_FAR = { distance: 17, elevation: 0.34, target: 3.4 };
const ZOOM_DEFAULT = 0.25;

/**
 * Courtyard corners for figures from the shop, near the fence (background).
 * In the middle of each corner lies a heap of presents; figures stand in a
 * half-circle in front of it, facing away from the heap, towards the tree.
 * Angles are measured as in Math.atan2(z, x); the cabin is at ~4.28 rad.
 */
export const CORNERS: { key: string; angle: number; radius: number; pads: number }[] = [
  { key: 'porch', angle: 4.95, radius: 6.9, pads: 3 },
  { key: 'lantern', angle: 0.4, radius: 7.0, pads: 3 },
  { key: 'hill', angle: 1.75, radius: 6.9, pads: 4 },
  { key: 'rocks', angle: 3.15, radius: 7.0, pads: 3 },
  { key: 'path', angle: 5.85, radius: 6.9, pads: 2 },
];

// Angles (rad) around the heap, 0 = straight towards the tree; nobody stands
// right in front of the heap, so it stays visible
const PAD_SPREAD: Record<number, number[]> = {
  2: [-0.85, 0.85],
  3: [-1.45, -0.5, 0.95],
  4: [-1.85, -0.7, 0.55, 1.6],
};

/**
 * Figures that can be bought for the courtyard, with their placement rules:
 * `yaws` are the allowed turns relative to "facing the tree", tried in order;
 * the one that moves the figure least from its place wins.
 */
interface DecorKind {
  model: ModelName;
  scale: number;
  yaws: number[];
}
const CHARACTER = [0, -0.45, 0.45]; // looks at the tree, may turn a little
const SIDEWAYS = [Math.PI / 2, -Math.PI / 2, 0]; // long things: best along the fence
const ANY = [0, Math.PI / 2, Math.PI, -Math.PI / 2]; // round/symmetric things
const DECOR_KINDS: Record<string, DecorKind> = {
  snowman: { model: 'snowman-hat', scale: 1.3, yaws: CHARACTER },
  'snowman-classic': { model: 'snowman', scale: 1.3, yaws: CHARACTER },
  reindeer: { model: 'reindeer', scale: 1.25, yaws: CHARACTER },
  nutcracker: { model: 'nutcracker', scale: 1.5, yaws: CHARACTER },
  gingerbread: { model: 'gingerbread-man', scale: 2.4, yaws: CHARACTER },
  sled: { model: 'sled', scale: 1.6, yaws: SIDEWAYS },
  'sled-long': { model: 'sled-long', scale: 1.5, yaws: SIDEWAYS },
  'candy-cane': { model: 'candy-cane-red', scale: 2.2, yaws: ANY },
  'candy-cane-green': { model: 'candy-cane-green', scale: 2.2, yaws: ANY },
  lantern: { model: 'lantern', scale: 1.8, yaws: ANY },
};

/** Brightness of light sources in the rich mode: above 1 they glow through the bloom */
const BLOOM_POWER = 1.6;

/** Power of the real light from a cabin window */
const WINDOW_LIGHT = 8;

/** Figures stand between the train track and the fence */
const COURTYARD_RING = { min: 4.3, max: 8.25 };

const CABIN_ANGLE = (14 / 20) * Math.PI * 2 - 0.12;

/** Static courtyard objects: model, angle, radius, scale, rotation, footprint (0 = not an obstacle) */
const STATIC_DECOR: [ModelName, number, number, number, number, number][] = [
  ['snow-pile', 1.08, 7.6, 1.6, 0.2, 0.75],
  ['snow-pile', 2.45, 7.5, 1.3, 1.1, 0.6],
  ['snow-pile', 3.75, 7.7, 1.5, 2.2, 0.7],
  ['snow-pile', 5.4, 7.6, 1.4, 0.7, 0.65],
  ['snow-flat-large', 2.6, 10.5, 1.4, 0.4, 0],
  ['snow-flat-large', 5.8, 11, 1.6, 1.4, 0],
  ['snow-bunker', 0.9, 10.5, 1.3, 2.0, 0],
  ['rocks-large', 1.3, 12, 1.0, 0.3, 0],
  ['rocks-medium', 3.1, 11, 1.2, 1.5, 0],
  ['rocks-small', 4.6, 10.2, 1.4, 2.6, 0],
  ['rocks-medium', 5.6, 12.5, 1.0, 0.9, 0],
  ['bench', CABIN_ANGLE + 0.35, 7.0, 1.4, 0, 0.85],
];

/** Obstacles for figures: snow piles, the bench and the present heaps */
const STATIC_COLLIDERS: Circle[] = [
  ...STATIC_DECOR.filter((d) => d[5] > 0).map(([, a, r, , , fr]) => ({
    x: Math.cos(a) * r,
    z: Math.sin(a) * r,
    r: fr,
  })),
  ...CORNERS.map((c) => ({
    x: Math.cos(c.angle) * c.radius,
    z: Math.sin(c.angle) * c.radius,
    r: 0.8,
  })),
];

/**
 * Where a figure looks (rotation around Y; models face +Z), from its real
 * position: away from the heap of its corner, but mostly towards the tree,
 * so figures on the sides don't stare into nowhere.
 */
function facing(x: number, z: number, corner: number, seed: number): number {
  const heap = cornerCentre(corner);
  const away = new THREE.Vector2(x - heap.x, z - heap.z).normalize();
  const toTree = new THREE.Vector2(-x, -z).normalize();
  const dir = away.add(toTree.multiplyScalar(1.6));
  return Math.atan2(dir.x, dir.y) + (rand(seed) - 0.5) * 0.2;
}

function cornerCentre(i: number): THREE.Vector3 {
  const c = CORNERS[i];
  return new THREE.Vector3(Math.cos(c.angle) * c.radius, 0, Math.sin(c.angle) * c.radius);
}

/** All places, corner by corner; `dir` is where the figure looks (away from the heap) */
const DECOR_PADS = CORNERS.flatMap((c, ci) => {
  const centre = cornerCentre(ci);
  const inward = centre.clone().negate().normalize();
  const tangent = new THREE.Vector3(-inward.z, 0, inward.x);
  return PAD_SPREAD[c.pads].map((phi, k) => {
    const dir = inward
      .clone()
      .multiplyScalar(Math.cos(phi))
      .addScaledVector(tangent, Math.sin(phi));
    const dist = 0.95 + ((k * 37) % 10) / 60;
    return { corner: ci, pos: centre.clone().addScaledVector(dir, dist), dir };
  });
});

/** Normal map from a greyscale height canvas (Sobel filter) */
function normalFromHeight(height: HTMLCanvasElement, strength: number): THREE.CanvasTexture {
  const w = height.width;
  const h = height.height;
  const src = height.getContext('2d')!.getImageData(0, 0, w, h).data;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const octx = out.getContext('2d')!;
  const img = octx.createImageData(w, h);
  const dst = img.data;
  const inv255 = 1 / 255;
  for (let y = 0; y < h; y++) {
    const ym = ((y - 1 + h) % h) * w;
    const y0 = y * w;
    const yp = ((y + 1) % h) * w;
    for (let x = 0; x < w; x++) {
      const xm = (x - 1 + w) % w;
      const xp = (x + 1) % w;
      const tl = src[(ym + xm) * 4];
      const tc = src[(ym + x) * 4];
      const tr = src[(ym + xp) * 4];
      const ml = src[(y0 + xm) * 4];
      const mr = src[(y0 + xp) * 4];
      const bl = src[(yp + xm) * 4];
      const bc = src[(yp + x) * 4];
      const br = src[(yp + xp) * 4];
      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * inv255;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * inv255;
      let nx = -dx * strength;
      let ny = dy * strength;
      let nz = 1;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;
      const i = (y0 + x) * 4;
      dst[i] = (nx * 0.5 + 0.5) * 255;
      dst[i + 1] = (ny * 0.5 + 0.5) * 255;
      dst[i + 2] = (nz * 0.5 + 0.5) * 255;
      dst[i + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return new THREE.CanvasTexture(out);
}

function rand(seed: number): number {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
}

function toonGradient(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([70, 150, 255]), 3, 1, THREE.RedFormat);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

function canvasTexture(
  size: number,
  draw: (ctx: CanvasRenderingContext2D, s: number) => void,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas.getContext('2d')!, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const glowTexture = () =>
  canvasTexture(64, (ctx, s) => {
    const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.25, 'rgba(255,255,255,0.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  });

/** Ball pattern painted on an equirectangular texture */
function patternTexture(pattern: string, color: number): THREE.CanvasTexture {
  const base = '#' + color.toString(16).padStart(6, '0');
  return canvasTexture(128, (ctx, s) => {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, s, s);
    ctx.fillStyle = ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 5;
    switch (pattern) {
      case 'stripes':
        for (let x = -s; x < s * 2; x += 22) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x + s * 0.6, s);
          ctx.stroke();
        }
        break;
      case 'dots':
        for (let y = 14; y < s; y += 22)
          for (let x = (y / 22) % 2 ? 6 : 17; x < s; x += 22) {
            ctx.beginPath();
            ctx.arc(x, y, 4, 0, Math.PI * 2);
            ctx.fill();
          }
        break;
      case 'zigzag':
        for (const y of [s * 0.38, s * 0.62]) {
          ctx.beginPath();
          for (let i = 0; i <= s / 10; i++) ctx.lineTo(i * 10, y + (i % 2 ? 7 : -7));
          ctx.stroke();
        }
        break;
      case 'stars':
        ctx.font = '18px sans-serif';
        for (let i = 0; i < 9; i++) ctx.fillText('★', (i * 41) % s, 22 + ((i * 37) % (s - 26)));
        break;
      case 'snowflake':
        ctx.font = 'bold 34px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const x of [s * 0.25, s * 0.75]) ctx.fillText('❄', x, s / 2);
        break;
    }
    // Glass shine band
    const g = ctx.createLinearGradient(0, 0, 0, s);
    g.addColorStop(0, 'rgba(255,255,255,0.25)');
    g.addColorStop(0.5, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  });
}

interface Animated {
  update(t: number, dt: number): void;
}

export class TreeWorld {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(44, 1, 0.1, 200);
  private readonly gradient = toonGradient();
  private readonly models = new Models(this.gradient);
  private version = 0;
  private readonly glowTex = glowTexture();
  /**
   * Rich light: lanterns and windows really light the snow around, bright things
   * glow through the bloom. Weak devices keep only flat glow sprites.
   */
  private readonly realLights: boolean;
  /** Brightness of light sources: more than 1 only with the bloom */
  private readonly bloom: number;
  private composer?: EffectComposer;
  private bloomPass?: UnrealBloomPass;
  private outputPass?: OutputPass;
  private renderTarget?: THREE.WebGLRenderTarget;
  private readonly halos: THREE.Object3D[] = [];
  /** Light of the lantern figure from the shop (always in the scene: adding lights recompiles shaders) */
  private readonly figureLight: THREE.PointLight | null;
  private readonly lanterns: Lanterns;
  private readonly outlineMat = new THREE.MeshBasicMaterial({
    color: 0x0b0a1e,
    side: THREE.BackSide,
  });
  private readonly dynamic = new THREE.Group();
  private readonly levelGroup = new THREE.Group();
  private readonly clickables: THREE.Object3D[] = [];
  private readonly animated: Animated[] = [];
  private readonly staticAnimated: Animated[] = [];
  private readonly patternCache = new Map<string, THREE.CanvasTexture>();
  private readonly treeLight = new THREE.PointLight(0xffd0a0, 0, 9, 1.5);
  private snow!: THREE.Points;

  private azimuth = 0.6;
  private velocity = 0;
  private dragging = false;
  private lastInteraction = -10;
  private frame = 0;
  private running = false;
  private visible = true;
  private paused = false;
  private clock = new THREE.Clock();
  private observer?: IntersectionObserver;
  private readonly cleanup: (() => void)[] = [];
  /** Static parts, merged into a few meshes once they are built (see bake.ts) */
  private readonly staticRoots: THREE.Object3D[] = [];
  private cabinGroup?: THREE.Group;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly callbacks: SceneCallbacks,
  ) {
    facingLights();
    const wanted = realLightsWanted();
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      // When EffectComposer is active, it renders to its own MSAA target; skip redundant backbuffer MSAA
      antialias: !wanted,
      powerPreference: 'low-power',
    });
    const gl = this.renderer.getContext();
    this.realLights =
      wanted && this.renderer.capabilities.isWebGL2 && !!gl.getExtension('EXT_color_buffer_float');
    this.bloom = this.realLights ? BLOOM_POWER : 1;
    this.figureLight = this.realLights ? this.lampLight() : null;
    this.lanterns = lanternFactory({
      toon: (c, e) => this.toon(c, e),
      snow: () => this.snowMat(),
      glow: (c, sz, o) => this.glow(c, sz, o),
      light: () => (this.realLights ? this.lampLight() : null),
      bloom: this.bloom,
    });
    const mobile = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    this.startSamples = this.realLights ? (mobile ? 2 : 4) : 0;
    this.pixelRatio = this.startRatio = initialPixelRatio(this.realLights);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    if (this.realLights) this.setupComposer(this.startSamples);

    this.scene.fog = new THREE.Fog(0x0b0c22, 22, 70);
  }

  private disposed = false;

  /**
   * Builds the world step by step, giving the page a frame between the steps:
   * the interface (and the loading screen) stays alive while the scene is made.
   * @param progress 0..1 as the work goes
   */
  async build(progress: (k: number) => void = () => {}): Promise<void> {
    const steps: (() => void)[] = [
      () => this.buildSky(),
      () => this.buildLights(),
      () => this.buildGround(),
      () => this.buildPodium(),
      () => this.buildFence(),
      () => this.buildCabin(),
      () => this.buildForest(),
      () => this.buildTree(),
      () => this.buildSnowfall(),
    ];
    // Building is ~60% of the wait, the models and the shaders the rest
    for (let i = 0; i < steps.length; i++) {
      steps[i]();
      progress(((i + 1) / steps.length) * 0.6);
      await nextFrame();
      if (this.disposed) return;
    }
    this.scene.add(this.dynamic, this.levelGroup);
    this.bakeCourtyard();
    this.started();
  }

  /**
   * The last of the loading: waits for the models of the courtyard (not for ever) and
   * compiles the shaders in the background, so the first frame does not freeze the page
   */
  async finish(progress: (k: number) => void = () => {}): Promise<void> {
    await Promise.race([this.heapsReady, new Promise((r) => setTimeout(r, 6000))]);
    // The presents and the decor that are there by now: merged before the shaders compile
    this.bakeCourtyard();
    progress(0.8);
    await nextFrame();
    if (this.disposed) return;
    try {
      await this.renderer.compileAsync(this.scene, this.camera);
    } catch {
      // Older drivers: the shaders compile with the first frame
    }
    progress(1);
    this.live = true;
    this.renderOnce();
    this.start();
  }

  /**
   * Hundreds of small static meshes (posts, rails, logs, presents) and their outlines
   * become one mesh per material: a few draw calls instead of hundreds — on a phone
   * the draw calls cost more than the triangles. The cabin is merged inside its own
   * group (it bounces under the finger as a whole).
   */
  private bakeCourtyard(): void {
    const roots = this.staticRoots.splice(0);
    if (!roots.length) return;
    const cabin = roots.filter((r) => r === this.cabinGroup);
    const rest = roots.filter((r) => r !== this.cabinGroup);
    const exclude = new Set(this.staticClickables);
    if (cabin.length) bakeStatic(cabin, this.cabinGroup!, exclude);
    if (rest.length) bakeStatic(rest, this.scene, exclude);
  }

  /** Nothing is drawn until the shaders are ready (a draw would compile them at once, freezing the page) */
  private live = false;

  /** Input, size and the loop: once the world is there */
  private started(): void {
    // ?perf: frame rate, quality and long tasks over the scene (for checks on a phone)
    if (new URLSearchParams(location.search).has('perf') && this.canvas.parentElement) {
      this.hud = new PerfHud(this.canvas.parentElement);
      this.renderer.info.autoReset = false;
      this.cleanup.push(() => this.hud?.dispose());
    }
    this.bindInput();
    this.resize();
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(this.canvas);
    this.cleanup.push(() => ro.disconnect());

    // Pause when not visible: saves battery
    this.observer = new IntersectionObserver(([e]) => {
      this.visible = e.isIntersecting;
      if (this.visible) {
        this.resize();
        this.start();
      } else this.stop();
    });
    this.observer.observe(this.canvas);
    const onVis = () => (document.hidden ? this.stop() : this.visible && this.start());
    document.addEventListener('visibilitychange', onVis);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', onVis));
    this.start();
  }

  private readonly toonMats = new Map<number, THREE.MeshToonMaterial>();

  // ====== Materials helpers ====== //
  private toon(
    color: number,
    extra?: Partial<THREE.MeshToonMaterialParameters>,
  ): THREE.MeshToonMaterial {
    if (!extra) {
      let m = this.toonMats.get(color);
      if (!m) {
        m = new THREE.MeshToonMaterial({ color, gradientMap: this.gradient });
        this.toonMats.set(color, m);
      }
      return m;
    }
    return new THREE.MeshToonMaterial({ color, gradientMap: this.gradient, ...extra });
  }

  private readonly snowMats = new Map<number, THREE.MeshToonMaterial>();

  /** Soft powdery snow (shared per colour) */
  private snowMat(color = 0xf4f7ff): THREE.MeshToonMaterial {
    let m = this.snowMats.get(color);
    if (!m) this.snowMats.set(color, (m = snowMaterial(color)));
    return m;
  }

  /** Anime-style outline of constant width on screen (fence, cabin, gifts...) */
  private outline(mesh: THREE.Mesh, _scale = 1.04): THREE.Mesh {
    return withOutline(mesh);
  }

  private readonly hullMats = new Map<number, THREE.ShaderMaterial>();

  /** Outline for smooth shapes: back faces pushed out along normals */
  private hull(mesh: THREE.Mesh, thickness = 0.03, smooth?: THREE.BufferGeometry): THREE.Mesh {
    let mat = this.hullMats.get(thickness);
    if (!mat) {
      mat = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: { thickness: { value: thickness } },
        vertexShader: `uniform float thickness;
          void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position + normal * thickness, 1.0); }`,
        fragmentShader: `void main() { gl_FragColor = vec4(0.04, 0.04, 0.12, 1.0);
          // The colours above are display (sRGB) values
 gl_FragColor = sRGBTransferEOTF( gl_FragColor );
#include <colorspace_fragment>
 }`,
      });
      this.hullMats.set(thickness, mat);
    }
    mesh.add(new THREE.Mesh(smooth ?? mesh.geometry, mat));
    return mesh;
  }

  private lampLight(): THREE.PointLight {
    return new THREE.PointLight(0xffb468, 0, 6.5, FACING_DECAY);
  }

  /** Glow of a light source: a flat sprite, replaced by the bloom in the rich mode */
  private halo(color: number, size: number, opacity = 1): THREE.Sprite {
    const s = this.glow(color, size, opacity);
    this.halos.push(s);
    if (this.composer) s.layers.set(HIDDEN_LAYER);
    return s;
  }

  private draw(): void {
    if (!this.live) return;
    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  private glow(color: number, size: number, opacity = 1): THREE.Sprite {
    const s = new THREE.Sprite(
      pushForward(
        new THREE.SpriteMaterial({
          map: this.glowTex,
          color,
          transparent: true,
          opacity,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
        size * 0.4,
      ),
    );
    s.scale.setScalar(size);
    return s;
  }

  // ====== Static world ====== //
  private buildSky(): void {
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(100, 24, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: this.skyUniforms,
        vertexShader: `varying float h; void main(){ h = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `varying float h;
          uniform vec3 top; uniform vec3 mid; uniform vec3 low; uniform float overcast;
          void main(){
          vec3 c = mix(low, mid, smoothstep(-0.05, 0.25, h)); c = mix(c, top, smoothstep(0.25, 0.9, h));
          // Clouds of a snowfall: the sky turns grey and a little darker
          c = mix(c, vec3(dot(c, vec3(0.3, 0.5, 0.2))) * vec3(0.92, 0.94, 1.0), overcast);
          gl_FragColor = vec4(c, 1.0);
          // The colours above are display (sRGB) values
 gl_FragColor = sRGBTransferEOTF( gl_FragColor );
#include <colorspace_fragment>
 }`,
      }),
    );
    sky.matrixAutoUpdate = false;
    sky.updateMatrix();
    this.scene.add(sky);

    this.buildStars();

    const moon = new THREE.Mesh(
      new THREE.CircleGeometry(4, 32),
      new THREE.MeshBasicMaterial({ color: 0xfff4d6, fog: false, transparent: true }),
    );
    moon.position.set(-40, 42, -60);
    moon.lookAt(0, 0, 0);
    const moonGlow = this.glow(0xbfc8ff, 26, 0.5);
    moonGlow.position.copy(moon.position);
    this.scene.add(moon, moonGlow);
    this.moon = { disc: moon, glow: moonGlow };

    // The low winter sun: a bright disc (glows through the bloom) with a warm halo
    const sun = new THREE.Mesh(
      new THREE.CircleGeometry(3.2, 32),
      new THREE.MeshBasicMaterial({
        color: emit(0xfff2d0, this.bloom * 1.4),
        fog: false,
        transparent: true,
      }),
    );
    const sunGlow = this.glow(0xffd9a0, 30, 0.7);
    this.scene.add(sun, sunGlow);
    this.sun = { disc: sun, glow: sunGlow };

    this.shootingStar = buildShootingStar();
    this.scene.add(this.shootingStar.mesh);
    this.staticAnimated.push({
      update: (t) => this.shootingStar!.update(t, this.skyClear, this.azimuth),
    });
  }

  private shootingStar?: ShootingStar;

  // ====== Time of day ====== //
  private readonly skyUniforms: Record<string, THREE.IUniform> = {
    top: { value: new THREE.Vector3() },
    mid: { value: new THREE.Vector3() },
    low: { value: new THREE.Vector3() },
    overcast: { value: 0 },
  };
  private moon?: { disc: THREE.Mesh; glow: THREE.Sprite };
  private sun?: { disc: THREE.Mesh; glow: THREE.Sprite };
  private hemiLight?: THREE.HemisphereLight;
  private mainLight?: THREE.DirectionalLight;
  private fillLight?: THREE.DirectionalLight;
  private mountains?: { geo: THREE.BufferGeometry; night: Float32Array; day: Float32Array };
  /** Where the sun is and the look of the sky now; a change goes smoothly */
  private sunPlace: SunPlace = { elevation: -40, hourAngle: 180 };
  private daylight = daylightAt(this.sunPlace);
  private daylightFrom = this.daylight;
  private daylightTo = this.daylight;
  private daylightStart = 0;
  private mountainDay = -1;

  /**
   * Time of day by where the sun is: sky, sun or moon, light, lanterns.
   * @param instant no transition (the first setting, or the clock ticking on in the auto mode)
   */
  setDaytime(sun: SunPlace, instant = false): void {
    this.sunPlace = sun;
    this.daylightFrom = instant ? daylightAt(sun) : this.daylight;
    this.daylightTo = daylightAt(sun);
    this.daylightStart = performance.now();
    this.updateDaytime();
    this.renderOnce();
    this.start();
  }

  /** One step of the change of the time of day (also follows the clouds of the weather) */
  private updateDaytime(): void {
    const k = Math.min(1, (performance.now() - this.daylightStart) / Math.max(1, TUNING.daytimeMs));
    const e = k * k * (3 - 2 * k);
    this.daylight = k >= 1 ? this.daylightTo : blendDaylight(this.daylightFrom, this.daylightTo, e);
    const d = this.daylight;
    const srgb = (c: THREE.Color, v: readonly number[]) =>
      c.setRGB(v[0], v[1], v[2], THREE.SRGBColorSpace);

    // Clouds come with the snow: no sun disc, softer and greyer light
    const clear = this.weather.stars;
    const overcast = (1 - clear) * 0.55 * (1 - d.dark * 0.6);
    const u = this.skyUniforms;
    (u['top'].value as THREE.Vector3).set(...d.skyTop);
    (u['mid'].value as THREE.Vector3).set(...d.skyMid);
    (u['low'].value as THREE.Vector3).set(...d.skyLow);
    u['overcast'].value = overcast;
    if (this.scene.fog instanceof THREE.Fog) {
      srgb(this.scene.fog.color, d.fog);
      // A light fog by day would wash the forest out: it thins with the light
      this.scene.fog.far = lerp(70, 130, 1 - d.dark);
    }

    if (this.hemiLight) {
      srgb(this.hemiLight.color, d.hemiSky);
      srgb(this.hemiLight.groundColor, d.hemiGround);
      this.hemiLight.intensity = d.hemi * (1 + overcast * 0.25);
    }
    // The sun and the moon: the main light comes from whichever rules the sky
    const sun = sunInScene(this.sunPlace);
    const sunDir = new THREE.Vector3(
      Math.cos(sun.azimuth) * Math.cos(sun.elevation),
      Math.sin(sun.elevation),
      Math.sin(sun.azimuth) * Math.cos(sun.elevation),
    );
    if (this.mainLight) {
      srgb(this.mainLight.color, d.sun);
      this.mainLight.intensity = d.sunPower * (1 - overcast * 0.8);
      // The light never comes from below the horizon: a low sun still lights from above a little
      const lightDir = sunDir.clone().setY(Math.max(sunDir.y, 0.45)).normalize();
      const moonDir = new THREE.Vector3(-8, 14, -6).normalize();
      this.mainLight.position.copy(lightDir.lerp(moonDir, d.dark).normalize().multiplyScalar(18));
    }
    if (this.fillLight) {
      srgb(this.fillLight.color, d.fill);
      this.fillLight.intensity = d.fillPower;
    }
    if (this.sun) {
      const seen = d.sunDisc * (1 - overcast * 1.6);
      this.sun.disc.position.copy(sunDir).multiplyScalar(85);
      this.sun.disc.lookAt(0, 0, 0);
      this.sun.glow.position.copy(this.sun.disc.position);
      (this.sun.disc.material as THREE.MeshBasicMaterial).opacity = Math.max(0, seen);
      (this.sun.glow.material as THREE.SpriteMaterial).opacity = 0.7 * Math.max(0, seen);
      this.sun.disc.visible = this.sun.glow.visible = seen > 0.01 && sunDir.y > -0.05;
    }
    if (this.moon) {
      const seen = d.moon * (1 - overcast);
      (this.moon.disc.material as THREE.MeshBasicMaterial).opacity = seen;
      (this.moon.glow.material as THREE.SpriteMaterial).opacity = 0.5 * seen;
      this.moon.disc.visible = this.moon.glow.visible = seen > 0.01;
    }
    if (this.bloomPass) {
      this.bloomPass.strength = d.bloom;
      // By day the sunlit snow is almost white: only the really bright things may glow
      this.bloomPass.threshold = 1 + (1 - d.dark) * 0.35;
    }

    // Stars, northern lights and shooting stars: a clear dark sky only
    if (this.starMat) this.starMat.uniforms['opacity'].value = clear * d.stars;
    this.skyClear = clear * d.stars;

    // Mountains: night colours turn into the hazy blue and white of the day
    const day = Math.round((1 - d.dark) * 100) / 100;
    if (this.mountains && day !== this.mountainDay) {
      this.mountainDay = day;
      const { geo, night, day: lit } = this.mountains;
      const col = geo.attributes['color'] as THREE.BufferAttribute;
      const arr = col.array as Float32Array;
      for (let i = 0; i < arr.length; i++) arr[i] = night[i] + (lit[i] - night[i]) * day;
      col.needsUpdate = true;
    }

    // Lanterns and windows light up when it gets dark
    const lampsOn = this.level >= 3 && d.dark >= 0.5;
    if (lampsOn !== this.lampsOn) this.applyLamps(lampsOn);
  }

  private starMat!: THREE.ShaderMaterial;

  /**
   * Twinkling starry sky with a Milky Way band. Most stars are low over the
   * horizon: that's the part of the sky the camera sees. Bright on a clear
   * night, dimmed by clouds when it snows.
   */
  private buildStars(): void {
    const n = 2600;
    const pos: number[] = [];
    const size: number[] = [];
    const phase: number[] = [];
    // Milky Way: a tilted great circle
    const band = new THREE.Vector3(0.25, 1, 0.35).normalize();
    for (let i = 0; i < n; i++) {
      const theta = rand(i * 1.31) * Math.PI * 2;
      // More stars near the horizon
      const phi = 0.02 + Math.pow(rand(i * 2.17 + 0.5), 2.6) * 1.3;
      let dir = new THREE.Vector3(
        Math.cos(theta) * Math.cos(phi),
        Math.sin(phi),
        Math.sin(theta) * Math.cos(phi),
      );
      const inBand = i % 3 === 0;
      if (inBand) {
        // Pull a third of the stars towards the band (thick in the middle)
        const d = dir.dot(band);
        dir = dir.sub(band.clone().multiplyScalar(d * (0.9 + rand(i) * 0.1))).normalize();
        if (dir.y < 0.01) dir.y = Math.abs(dir.y) + 0.01;
      }
      pos.push(dir.x * 92, dir.y * 92, dir.z * 92);
      const bright = rand(i * 7.7);
      size.push(inBand ? 1.8 + bright * 1.6 : 2.2 + Math.pow(bright, 3) * 5);
      phase.push(rand(i * 3.3) * Math.PI * 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('size', new THREE.Float32BufferAttribute(size, 1));
    geo.setAttribute('phase', new THREE.Float32BufferAttribute(phase, 1));
    this.starMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms: {
        time: { value: 0 },
        opacity: { value: 1 },
        pixel: { value: this.pixelRatio },
      },
      vertexShader: `
        attribute float size; attribute float phase;
        uniform float time; uniform float pixel;
        varying float vTwinkle;
        void main() {
          vTwinkle = 0.55 + 0.45 * sin(time * (1.2 + fract(phase) * 2.0) + phase * 7.0);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * pixel * (0.8 + 0.4 * vTwinkle);
        }`,
      fragmentShader: `
        uniform float opacity; varying float vTwinkle;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d);
          gl_FragColor = vec4(vec3(0.9, 0.94, 1.0) * 1.6, a * vTwinkle * opacity);
          // The colours above are display (sRGB) values
 gl_FragColor = sRGBTransferEOTF( gl_FragColor );
#include <colorspace_fragment>

        }`,
    });
    const stars = new THREE.Points(geo, this.starMat);
    stars.frustumCulled = false;
    stars.matrixAutoUpdate = false;
    stars.updateMatrix();
    this.scene.add(stars);
    this.staticAnimated.push({ update: (t) => (this.starMat.uniforms['time'].value = t) });
  }

  private buildLights(): void {
    // Colours and strengths are set by the time of day (updateDaytime)
    this.hemiLight = new THREE.HemisphereLight(0x5464be, 0x0d0a22, 0.48);
    this.scene.add(this.hemiLight);
    this.mainLight = new THREE.DirectionalLight(0x93a6ff, 0.75);
    this.mainLight.position.set(-8, 14, -6);
    this.scene.add(this.mainLight);
    this.fillLight = new THREE.DirectionalLight(0xffb070, 0.18);
    this.fillLight.position.set(6, 4, 8);
    this.scene.add(this.fillLight);
    this.treeLight.position.set(0, 2.6, 0);
    this.scene.add(this.treeLight);
    if (this.figureLight) this.scene.add(this.figureLight);
  }

  private buildGround(): void {
    // Uneven snowy ground with drifts, outlined like the models
    const ground = new THREE.Mesh(terrainGeometry(), this.snowMat(0xe6ebfb));
    const groundOutline = new THREE.Mesh(ground.geometry, terrainOutline());
    ground.matrixAutoUpdate = false;
    ground.updateMatrix();
    groundOutline.matrixAutoUpdate = false;
    groundOutline.updateMatrix();
    ground.add(groundOutline);
    this.scene.add(ground);

    // Cobblestone ring around the podium: colour + height (bevelled stones,
    // deep joints, snow in the joints) -> normal map for real relief (512px saves 4x build/VRAM)
    const logical = 1024;
    const size = 512;
    const color = document.createElement('canvas');
    const height = document.createElement('canvas');
    color.width = color.height = height.width = height.height = size;
    const cc = color.getContext('2d')!;
    const hc = height.getContext('2d')!;
    cc.scale(size / logical, size / logical);
    hc.scale(size / logical, size / logical);
    cc.fillStyle = '#b9bedb';
    cc.fillRect(0, 0, logical, logical);
    hc.fillStyle = '#000';
    hc.fillRect(0, 0, logical, logical);
    const half = logical / 2;
    for (let r = 280; r < 512; r += 36) {
      const n = Math.round((2 * Math.PI * r) / 44);
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2 + (Math.round(r / 36) % 2 ? (0.5 / n) * Math.PI * 2 : 0);
        const seed = k * 13 + r;
        for (const [ctx, isHeight] of [
          [cc, false],
          [hc, true],
        ] as [CanvasRenderingContext2D, boolean][]) {
          ctx.save();
          ctx.translate(half + Math.cos(a) * r, half + Math.sin(a) * r);
          ctx.rotate(a);
          const w = 30;
          const h = 38;
          if (isHeight) {
            // Rounded top: bright in the middle, darker to the edges
            const g = ctx.createRadialGradient(0, 0, 2, 0, 0, h * 0.62);
            g.addColorStop(0, '#fff');
            g.addColorStop(0.7, '#9a9a9a');
            g.addColorStop(1, '#3a3a3a');
            ctx.fillStyle = g;
          } else {
            const v = rand(seed);
            ctx.fillStyle = `rgb(${142 + v * 28},${147 + v * 28},${172 + v * 26})`;
          }
          ctx.beginPath();
          ctx.roundRect(-w / 2, -h / 2, w, h, 8);
          ctx.fill();
          ctx.restore();
        }
      }
    }
    // Snow: soft irregular patches (clusters of blurry blobs) lying on the
    // stones, lighter and flatter; thicker towards the fence, where nobody walks
    const patch = (x: number, y: number, rr: number, alpha: number) => {
      const g = cc.createRadialGradient(x, y, rr * 0.15, x, y, rr);
      g.addColorStop(0, `rgba(238,243,255,${alpha})`);
      g.addColorStop(0.6, `rgba(238,243,255,${alpha * 0.75})`);
      g.addColorStop(1, 'rgba(238,243,255,0)');
      cc.fillStyle = g;
      cc.fillRect(x - rr, y - rr, rr * 2, rr * 2);
      const gh = hc.createRadialGradient(x, y, rr * 0.15, x, y, rr);
      gh.addColorStop(0, `rgba(165,165,165,${Math.min(1, alpha * 1.1)})`);
      gh.addColorStop(1, 'rgba(165,165,165,0)');
      hc.fillStyle = gh;
      hc.fillRect(x - rr, y - rr, rr * 2, rr * 2);
    };
    for (let i = 0; i < 260; i++) {
      // Cluster centre: anywhere on the ring of stones, more often near the edge
      const a = rand(i * 1.9 + 1) * Math.PI * 2;
      const r = 250 + Math.pow(rand(i * 2.7 + 2), 0.7) * 262;
      const edge = THREE.MathUtils.smoothstep(r, 380, 512);
      const blobs = 3 + Math.floor(rand(i * 3.3) * 4 + edge * 3);
      for (let k = 0; k < blobs; k++) {
        const rr = 9 + rand(i * 5.1 + k) * 16 + edge * 14;
        const x = half + Math.cos(a) * r + (rand(i * 7.7 + k * 1.3) - 0.5) * rr * 2.6;
        const y = half + Math.sin(a) * r + (rand(i * 8.9 + k * 2.1) - 0.5) * rr * 2.6;
        patch(x, y, rr, 0.35 + rand(i + k * 0.7) * 0.3 + edge * 0.3);
      }
    }
    // The rim of the plaza disappears under the snow
    for (let k = 0; k < 150; k++) {
      const a = (k / 150) * Math.PI * 2;
      const r = 500 + rand(k * 1.3) * 16 - 26 * Math.pow(rand(k * 4.1), 2);
      patch(half + Math.cos(a) * r, half + Math.sin(a) * r, 26 + rand(k * 2.2) * 22, 0.95);
    }
    const map = new THREE.CanvasTexture(color);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    const plaza = new THREE.Mesh(
      new THREE.CircleGeometry(7.2, 64),
      this.toon(0xffffff, {
        map,
        normalMap: normalFromHeight(height, 5),
        normalScale: new THREE.Vector2(1.2, 1.2),
      }),
    );
    plaza.rotation.x = -Math.PI / 2;
    plaza.position.y = 0.01;
    plaza.matrixAutoUpdate = false;
    plaza.updateMatrix();
    this.scene.add(plaza);
  }

  private buildPodium(): void {
    // Stone blocks on the sides of the podium steps (with relief)
    const blocks = (repeat: number) => {
      const w = 512;
      const h = 64;
      const color = document.createElement('canvas');
      const height = document.createElement('canvas');
      color.width = height.width = w;
      color.height = height.height = h;
      const cc = color.getContext('2d')!;
      const hc = height.getContext('2d')!;
      cc.fillStyle = '#6f7398';
      cc.fillRect(0, 0, w, h);
      hc.fillStyle = '#000';
      hc.fillRect(0, 0, w, h);
      for (let row = 0; row < 2; row++) {
        for (let x = row ? -32 : 0; x < w; x += 64) {
          const v = rand(x + row * 7);
          cc.fillStyle = `rgb(${132 + v * 25},${136 + v * 25},${168 + v * 22})`;
          cc.beginPath();
          cc.roundRect(x + 3, row * 32 + 3, 58, 26, 5);
          cc.fill();
          const g = hc.createLinearGradient(0, row * 32, 0, row * 32 + 32);
          g.addColorStop(0, '#888');
          g.addColorStop(0.3, '#fff');
          g.addColorStop(1, '#666');
          hc.fillStyle = g;
          hc.beginPath();
          hc.roundRect(x + 3, row * 32 + 3, 58, 26, 5);
          hc.fill();
        }
      }
      const map = new THREE.CanvasTexture(color);
      map.colorSpace = THREE.SRGBColorSpace;
      const normalMap = normalFromHeight(height, 4);
      for (const t of [map, normalMap]) {
        t.wrapS = THREE.RepeatWrapping;
        t.repeat.set(repeat, 1);
      }
      return this.toon(0xffffff, { map, normalMap });
    };
    const topMat = this.toon(0x8f93b8);
    const lowWall = new THREE.Mesh(
      new THREE.CylinderGeometry(3.0, 3.1, 0.28, 64, 1, true),
      blocks(5),
    );
    lowWall.position.y = 0.14;
    const lowTop = new THREE.Mesh(new THREE.CircleGeometry(3.0, 64), topMat);
    lowTop.rotation.x = -Math.PI / 2;
    lowTop.position.y = 0.28;
    const highWall = new THREE.Mesh(
      new THREE.CylinderGeometry(2.45, 2.55, 0.28, 64, 1, true),
      blocks(4),
    );
    highWall.position.y = 0.42;
    const highTop = new THREE.Mesh(new THREE.CircleGeometry(2.45, 64), topMat);
    highTop.rotation.x = -Math.PI / 2;
    highTop.position.y = 0.56;
    const snowMat = this.snowMat();
    const snow = new THREE.Mesh(new THREE.CylinderGeometry(2.38, 2.38, 0.06, 48), snowMat);
    snow.position.y = 0.58;
    const snowLow = new THREE.Mesh(
      new THREE.CylinderGeometry(2.92, 2.92, 0.04, 48, 1, false),
      snowMat,
    );
    snowLow.position.y = 0.29;
    this.scene.add(lowWall, lowTop, highWall, highTop, snow, snowLow);
    this.staticRoots.push(lowWall, lowTop, highWall, highTop, snow, snowLow);
  }

  /** All lanterns of the courtyard are one asset (lantern.ts, built in constructor) */
  private fenceBulbs?: THREE.InstancedMesh;

  private buildFence(): void {
    const wood = this.toon(0x6b4a3a);
    const snow = this.snowMat();
    const R = 8.6;
    const posts = 20;
    const gapAt = 14; // entrance towards the cabin
    const postGeo = new THREE.BoxGeometry(0.32, 1.0, 0.32);
    // A plump rounded cap of snow on every post
    // (rolls over the edge and tucks back into the post: no flat cut underneath)
    const capGeo = new THREE.LatheGeometry(
      new THREE.SplineCurve([
        new THREE.Vector2(0, 0.17),
        new THREE.Vector2(0.1, 0.162),
        new THREE.Vector2(0.19, 0.125),
        new THREE.Vector2(0.25, 0.06),
        new THREE.Vector2(0.268, -0.01),
        new THREE.Vector2(0.24, -0.075),
        new THREE.Vector2(0.18, -0.1),
        new THREE.Vector2(0.11, -0.085),
      ])
        .getPoints(18)
        .reverse(), // bottom to top: the lathe faces outwards
      16,
    );
    const bulbPositions: THREE.Vector3[] = [];
    const fence = new THREE.Group();
    this.scene.add(fence);
    this.staticRoots.push(fence);

    for (let i = 0; i < posts; i++) {
      const a = (i / posts) * Math.PI * 2;
      const p = new THREE.Vector3(Math.cos(a) * R, 0.5, Math.sin(a) * R);
      if (i === gapAt) continue; // entrance: no lonely post in front of the cabin
      const post = this.outline(new THREE.Mesh(postGeo, wood), 1.08);
      post.position.copy(p);
      fence.add(post);
      if (i % 4 === 1) {
        // Lantern on the post
        const lantern = this.lanterns.build(1.15);
        lantern.group.position.set(p.x, 1.0, p.z);
        lantern.group.rotation.y = -a;
        fence.add(lantern.group);
      } else {
        const cap = this.outline(new THREE.Mesh(capGeo, snow));
        cap.position.set(p.x, 1.0, p.z);
        cap.rotation.y = a * 3;
        cap.scale.set(1 + rand(i) * 0.12, 0.85 + rand(i + 5) * 0.35, 1 + rand(i + 9) * 0.12);
        fence.add(cap);
        this.perches.push(new THREE.Vector3(p.x, 1.0 + 0.165 * cap.scale.y, p.z));
      }

      if (i === gapAt || i === gapAt - 1) continue;
      const b = (i + 1) / posts;
      const q = new THREE.Vector3(Math.cos(b * Math.PI * 2) * R, 0, Math.sin(b * Math.PI * 2) * R);
      for (const h of [0.35, 0.75]) {
        const len = p.distanceTo(new THREE.Vector3(q.x, 0.5, q.z));
        const rail = this.outline(
          new THREE.Mesh(new THREE.BoxGeometry(len, 0.12, 0.1), wood),
          1.06,
        );
        rail.position.set((p.x + q.x) / 2, h, (p.z + q.z) / 2);
        rail.rotation.y = -Math.atan2(q.z - p.z, q.x - p.x);
        fence.add(rail);
      }
      for (let k = 1; k < 6; k++) {
        const t = k / 6;
        bulbPositions.push(
          new THREE.Vector3(
            p.x + (q.x - p.x) * t,
            0.92 - Math.sin(t * Math.PI) * 0.12,
            p.z + (q.z - p.z) * t,
          ),
        );
      }
    }

    // Festive garland on the fence (shown from level 5)
    const bulbs = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.06, 5, 4),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      bulbPositions.length,
    );
    const colors = [0xffd36b, 0xff4d6d, 0x4dd2ff, 0x7dff9a];
    const m = new THREE.Matrix4();
    bulbPositions.forEach((p, i) => {
      bulbs.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z));
      bulbs.setColorAt(i, emit(colors[i % colors.length], this.bloom));
    });
    bulbs.matrixAutoUpdate = false;
    bulbs.updateMatrix();
    bulbs.visible = false;
    this.fenceBulbs = bulbs;
    this.scene.add(bulbs);

    // Bullfinches on the posts
    this.birds = buildBirds(this.perches, (c) => this.toon(c));
    this.scene.add(this.birds.group);
    this.staticAnimated.push(this.birds);
  }

  private readonly perches: THREE.Vector3[] = [];
  private birds?: Birds;

  private windows: THREE.Mesh[] = [];
  private cabinLights: THREE.Sprite[] = [];
  private readonly windowLights: THREE.SpotLight[] = [];
  private fringe?: CabinLights;
  private readonly staticClickables: THREE.Object3D[] = [];

  /** Fringe lights under the cabin roof (null: none) */
  setCabinLights(skin: LightSkin | null): void {
    this.fringe?.setSkin(skin);
    this.start();
    this.renderOnce();
  }

  private buildCabin(): void {
    const cabin = buildCabin({
      toon: (c, e) => this.toon(c, e),
      snow: () => this.snowMat(),
      lantern: (sc) => this.lanterns.build(sc),
      hull: (m) => withOutline(m),
      outline: (m, sc) => this.outline(m, sc),
      glow: (c, sz, o) => this.glow(c, sz, o),
      glowTex: this.glowTex,
    });
    this.windows = cabin.windows;
    this.cabinLights = cabin.lights;
    if (this.realLights) {
      // Real light from the windows: a warm cone outwards and down onto the snow
      cabin.pool.visible = false;
      for (const w of cabin.windowSpots) {
        const out = new THREE.Vector3(Math.sin(w.ry), 0, Math.cos(w.ry));
        const spot = new THREE.SpotLight(0xffb45a, 0, 7.5, 1.05, 0.85, 1.4);
        spot.position.copy(w.position).addScaledVector(out, 0.1);
        spot.target.position.copy(w.position).addScaledVector(out, 2.6).setY(0);
        cabin.group.add(spot, spot.target);
        this.windowLights.push(spot);
      }
    }
    this.roofSnow = cabin.roofSnow;
    this.staticAnimated.push(cabin);

    // Fringe lights under the roof (a skin from the shop)
    this.fringe = new CabinLights(
      cabin.roofEdges,
      this.glowTex,
      new THREE.Vector3(0, 2.6, 3.4),
      this.bloom,
      this.camera.fov,
      this.snowMatUniforms['time'],
      this.snowMatUniforms['scale'],
    );
    this.halos.push(this.fringe.haloCloud);
    // The garland changes and blinks: never merged
    this.fringe.group.userData['noBake'] = true;
    cabin.group.add(this.fringe.group);
    this.staticAnimated.push({ update: (t) => this.fringe?.update(t) });

    // Tap on the cabin: choose its lights
    const hit = new THREE.Mesh(
      new THREE.BoxGeometry(5.8, 4.8, 4.6),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hit.position.y = 2.4;
    hit.userData = { kind: 'cabin', react: cabin.group, amount: 0.02 };
    cabin.group.add(hit);
    this.staticClickables.push(hit);

    // Outside the fence, next to the entrance, facing the tree
    const a = (14 / 20) * Math.PI * 2 - 0.12;
    cabin.group.position.set(
      Math.cos(a) * 12.5,
      terrainHeight(Math.cos(a) * 12.5, Math.sin(a) * 12.5),
      Math.sin(a) * 12.5,
    );
    cabin.group.lookAt(0, 0, 0);
    this.scene.add(cabin.group);
    this.cabinGroup = cabin.group;
    this.staticRoots.push(cabin.group);

    // Footprints from the porch steps to the gate
    cabin.group.updateMatrixWorld(true);
    const porch = cabin.group.localToWorld(new THREE.Vector3(0.95, 0, 3.75));
    const bend = cabin.group.localToWorld(new THREE.Vector3(0.75, 0, 5.2));
    const path = [
      porch,
      bend,
      new THREE.Vector3(Math.cos(a) * 8.6, 0, Math.sin(a) * 8.6),
      new THREE.Vector3(Math.cos(a + 0.03) * 7.45, 0, Math.sin(a + 0.03) * 7.45),
    ];
    path.forEach((p) => (p.y = terrainHeight(p.x, p.z)));
    const footprints = buildFootprints(path);
    footprints.matrixAutoUpdate = false;
    footprints.updateMatrix();
    this.scene.add(footprints);
  }

  private buildForest(): void {
    this.buildMountains();
    this.buildKenneyWorld().catch(() => {
      this.buildConeForest();
      this.heapsDone();
    });
  }

  /** Forest of snowy fir trees, snow piles and rocks (Kenney models, instanced) */
  private async buildKenneyWorld(): Promise<void> {
    const kinds: ModelName[] = ['tree-snow-a', 'tree-snow-b', 'tree-snow-c'];
    const meshes = await Promise.all(kinds.map((k) => this.models.mesh(k)));
    const n = 90;
    const ca = (14 / 20) * Math.PI * 2 - 0.12; // cabin direction
    const placed: THREE.Matrix4[][] = kinds.map(() => []);
    for (let i = 0; i < n; i++) {
      const a = rand(i * 3) * Math.PI * 2;
      const r = 15 + rand(i * 5) * 26;
      if (r < 20 && Math.abs(Math.atan2(Math.sin(a - ca), Math.cos(a - ca))) < 0.4) continue;
      const s = 1.8 + rand(i * 7) * 1.8;
      placed[i % kinds.length].push(
        new THREE.Matrix4().compose(
          new THREE.Vector3(
            Math.cos(a) * r,
            terrainHeight(Math.cos(a) * r, Math.sin(a) * r) - 0.1,
            Math.sin(a) * r,
          ),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand(i) * 6.28),
          new THREE.Vector3(s, s * (0.9 + rand(i + 2) * 0.3), s),
        ),
      );
    }
    meshes.forEach(({ geometry, material }, k) => {
      const inst = new THREE.InstancedMesh(geometry, material, placed[k].length);
      placed[k].forEach((m, j) => inst.setMatrixAt(j, m));
      inst.matrixAutoUpdate = false;
      inst.updateMatrix();
      // Thinner lines for the background forest
      const hull = instancedOutline(inst, 0.0024);
      hull.matrixAutoUpdate = false;
      hull.updateMatrix();
      this.scene.add(inst, hull);
    });

    // Snow piles, rocks and the bench around the courtyard
    const decor = STATIC_DECOR;
    // Everything loads in parallel; a failed model doesn't stop the others
    const place = async (name: ModelName, pos: THREE.Vector3, scale: number, rotY: number) => {
      try {
        const obj = await this.models.get(name);
        obj.position.copy(pos);
        obj.scale.setScalar(scale);
        obj.rotation.y = rotY;
        this.scene.add(obj);
        this.staticRoots.push(obj);
        this.renderOnce();
      } catch (err) {
        console.warn('Model failed', name, err);
      }
    };
    const jobs: Promise<void>[] = decor.map(([name, a, r, sc, rot]) =>
      place(
        name,
        new THREE.Vector3(
          Math.cos(a) * r,
          terrainHeight(Math.cos(a) * r, Math.sin(a) * r) - 0.05,
          Math.sin(a) * r,
        ),
        sc,
        name === 'bench' ? -a - Math.PI / 2 : rot,
      ),
    );
    // A heap of presents in the middle of every corner
    const heaps = CORNERS.map((_, ci) => this.buildHeap(ci));
    Promise.all(heaps).then(() => this.heapsDone());
    await Promise.all([...jobs, ...heaps]);
    // What came after the loading screen (a slow model) is merged too
    if (this.live) {
      this.bakeCourtyard();
      this.renderOnce();
    }
  }

  /**
   * A heap of presents: a tight bottom row that doesn't intersect, and one
   * smaller present standing on top of the biggest flat one.
   */
  /** Real footprints of the present heaps (known once they are built) */
  private readonly heapColliders: Circle[] = [];
  private heapsDone!: () => void;
  private readonly heapsReady = new Promise<void>((resolve) => (this.heapsDone = resolve));

  private async buildHeap(ci: number): Promise<void> {
    const kinds: ModelName[] = [
      'present-a-cube',
      'present-b-rectangle',
      'present-a-round',
      'present-b-cube',
      'present-a-rectangle',
      'present-b-round',
    ];
    const pick = (k: number) => kinds[(ci * 2 + k) % kinds.length];
    const bottom: [number, number, number][] = [
      // home offset x, z and scale
      [0, 0, 2.0],
      [0.45, 0.25, 1.6],
      [-0.45, 0.2, 1.7],
      [0.05, -0.45, 1.5],
    ];
    try {
      const objs = await Promise.all([
        ...bottom.map((_, k) => this.models.get(pick(k))),
        this.models.get(pick(4)),
      ]);
      const c = cornerCentre(ci);
      const bodies = bottom.map(([x, z, sc], k) => {
        const o = objs[k];
        o.scale.setScalar(sc);
        o.rotation.y = rand(ci * 10 + k) * Math.PI;
        return makeBody(c.x + x, c.z + z, shape(o, o.rotation.y));
      });
      // Pull them tightly together around the centre, but without overlaps
      bodies.forEach((b) => {
        b.homeX = c.x;
        b.homeZ = c.z;
      });
      resolve(bodies, [], FREE, 120);
      bodies.forEach((b, k) => {
        objs[k].position.set(b.x, 0, b.z);
        this.scene.add(objs[k]);
        this.staticRoots.push(objs[k]);
        // Boxes have corners sticking out of their circles: keep figures a bit further
        this.heapColliders.push(...circlesOf(b).map((c) => ({ ...c, r: c.r * 1.22 })));
      });

      // The top one on the biggest (first) present, smaller than it
      const base = objs[0];
      const top = objs[4];
      const baseBox = new THREE.Box3().setFromObject(base);
      top.scale.setScalar(1.15);
      top.rotation.y = rand(ci + 0.5) * Math.PI;
      top.position.set(base.position.x, baseBox.max.y - 0.02, base.position.z);
      this.scene.add(top);
      this.staticRoots.push(top);
      this.heapColliders.push(
        ...circlesOf(makeBody(top.position.x, top.position.z, shape(top, top.rotation.y))),
      );
      this.renderOnce();
    } catch (err) {
      console.warn('Heap failed', err);
    }
  }

  private buildConeForest(): void {
    const n = 70;
    const cone = new THREE.ConeGeometry(1, 2.4, 7);
    const cap = new THREE.ConeGeometry(0.62, 1.0, 7);
    const trees = new THREE.InstancedMesh(cone, this.toon(0x1c5a45), n * 2);
    const caps = new THREE.InstancedMesh(cap, this.toon(0xe9efff), n * 2);
    const m = new THREE.Matrix4();
    let k = 0;
    for (let i = 0; i < n; i++) {
      const a = rand(i * 3) * Math.PI * 2;
      const r = 20 + rand(i * 5) * 22;
      // Keep the cabin area free
      const ca = (14 / 20) * Math.PI * 2 - 0.12;
      if (r < 23 && Math.abs(Math.atan2(Math.sin(a - ca), Math.cos(a - ca))) < 0.35) continue;
      const s = 0.9 + rand(i * 7) * 1.4;
      for (const [dy, sy] of [
        [1.2, 1],
        [2.2, 0.75],
      ]) {
        const scale = s * sy;
        m.compose(
          new THREE.Vector3(Math.cos(a) * r, dy * s, Math.sin(a) * r),
          new THREE.Quaternion(),
          new THREE.Vector3(scale, scale, scale),
        );
        trees.setMatrixAt(k, m);
        m.compose(
          new THREE.Vector3(Math.cos(a) * r, dy * s + 0.75 * scale, Math.sin(a) * r),
          new THREE.Quaternion(),
          new THREE.Vector3(scale, scale, scale),
        );
        caps.setMatrixAt(k, m);
        k++;
      }
    }
    trees.count = caps.count = k;
    this.scene.add(trees, caps);
  }

  /**
   * Low-poly mountain range far away: faceted rocky cones with jagged snow
   * caps, one mesh. Not fogged (the fog would hide the caps), so the colours
   * are already the night ones.
   */
  private buildMountains(): void {
    const pos: number[] = [];
    const col: number[] = [];
    const rock = new THREE.Color(0x191c48);
    const rockLow = new THREE.Color(0x100f2c);
    const snow = new THREE.Color(0x6a76b4);
    // By day: hazy blue rock and white caps
    const day: number[] = [];
    const dayOf = new Map<THREE.Color, THREE.Color>([
      [rock, new THREE.Color(0x6c80b4)],
      [rockLow, new THREE.Color(0x5a6aa0)],
      [snow, new THREE.Color(0xe8eeff)],
    ]);
    const tri = (
      a: THREE.Vector3,
      b: THREE.Vector3,
      c: THREE.Vector3,
      ca: THREE.Color,
      cb: THREE.Color,
      cc: THREE.Color,
    ) => {
      pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      col.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
      for (const c of [ca, cb, cc]) {
        const d = dayOf.get(c)!;
        day.push(d.r, d.g, d.b);
      }
    };
    const COUNT = 16;
    for (let i = 0; i < COUNT; i++) {
      const a = (i / COUNT) * Math.PI * 2 + rand(i) * 0.3;
      // Low enough to leave the starry sky visible between the peaks
      const h = 5.5 + rand(i + 9) * 7.5;
      const dist = 60 + rand(i * 3 + 1) * 6;
      const cx = Math.cos(a) * dist;
      const cz = Math.sin(a) * dist;
      const sides = 8;
      const apex = new THREE.Vector3(
        cx + (rand(i * 5) - 0.5) * h * 0.25,
        h - 1,
        cz + (rand(i * 7) - 0.5) * h * 0.25,
      );
      const line: THREE.Vector3[] = [];
      const base: THREE.Vector3[] = [];
      for (let k = 0; k < sides; k++) {
        const t = (k / sides) * Math.PI * 2 + i;
        const br = h * (0.85 + rand(i * 11 + k) * 0.5);
        base.push(new THREE.Vector3(cx + Math.cos(t) * br, -1, cz + Math.sin(t) * br));
        // Snow line: a zigzag, lower in the gullies
        const f = (k % 2 ? 0.3 : 0.48) + rand(i * 13 + k) * 0.1;
        line.push(apex.clone().lerp(base[k], f));
      }
      for (let k = 0; k < sides; k++) {
        const n = (k + 1) % sides;
        tri(apex, line[n], line[k], snow, snow, snow);
        tri(line[k], line[n], base[k], rock, rock, rockLow);
        tri(line[n], base[n], base[k], rock, rockLow, rockLow);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const mountains = new THREE.Mesh(geo, this.toon(0xffffff, { vertexColors: true, fog: false }));
    mountains.frustumCulled = false;
    mountains.matrixAutoUpdate = false;
    mountains.updateMatrix();
    this.mountains = { geo, night: new Float32Array(col), day: new Float32Array(day) };
    this.mountainDay = -1;
    this.scene.add(mountains);
  }

  private treeGroup?: THREE.Group;

  private buildTree(): void {
    this.treeGroup = buildFirTree({
      toon: (c, e) => this.toon(c, e),
      hull: (m, t, smooth) => this.hull(m, t, smooth),
      snow: () => this.snowMat(),
    });
    this.treeGroup.traverse((o) => {
      o.matrixAutoUpdate = false;
      o.updateMatrix();
    });
    this.scene.add(this.treeGroup);
    this.buildGlitter();
  }

  private glitter?: Glitter;
  private roofSnow?: THREE.Mesh;

  /** Glints on the snow: the ground near the courtyard, the drifts, the tree */
  private buildGlitter(): void {
    const spots: number[] = [];
    // A few big star-shaped glints as accents: the fine sparkle is in the snow material
    for (let i = 0; i < 240; i++) {
      const a = rand(i * 1.3 + 7) * Math.PI * 2;
      const r = 7.35 + Math.pow(rand(i * 2.9 + 3), 1.5) * 15;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      spots.push(x, terrainHeight(x, z), z, 0, 1, 0);
    }
    // The snow on the podium
    for (let i = 0; i < 40; i++) {
      const a = rand(i * 3.1) * Math.PI * 2;
      const low = i % 2 === 0;
      const r = low ? 2.6 + rand(i) * 0.3 : 1.2 + rand(i) * 1.1;
      spots.push(Math.cos(a) * r, low ? 0.31 : 0.61, Math.sin(a) * r, 0, 1, 0);
    }
    const treeSnow = this.treeGroup?.children[2] as THREE.Mesh | undefined;
    if (treeSnow) spots.push(...sampleSurface(treeSnow.geometry, 60, 11));
    if (this.roofSnow) {
      // Roof snow lives in the cabin's space: bring the points to the world
      this.roofSnow.updateWorldMatrix(true, false);
      const m = this.roofSnow.matrixWorld;
      const local = sampleSurface(this.roofSnow.geometry, 30, 23);
      const v = new THREE.Vector3();
      for (let i = 0; i < local.length; i += 6) {
        v.set(local[i], local[i + 1], local[i + 2]).applyMatrix4(m);
        spots.push(v.x, v.y, v.z);
        v.set(local[i + 3], local[i + 4], local[i + 5]).transformDirection(m);
        spots.push(v.x, v.y, v.z);
      }
    }
    this.glitter = buildGlitter(spots, this.pixelRatio);
    this.glitter.points.matrixAutoUpdate = false;
    this.glitter.points.updateMatrix();
    this.scene.add(this.glitter.points);
    this.staticAnimated.push(this.glitter);
  }

  /** Snowfall strength: light (free), snowfall, blizzard (unlocked for mandarins) */
  static readonly SNOWFALL = [
    { count: 0, size: 0.16, speed: 1, wind: 0.05, stars: 1 }, // clear night: the starry sky
    { count: 700, size: 0.16, speed: 1, wind: 0.08, stars: 0.4 },
    { count: 1800, size: 0.2, speed: 1.25, wind: 0.25, stars: 0.15 },
    { count: 3600, size: 0.24, speed: 1.7, wind: 0.9, stars: 0.04 },
  ];
  /** Glints on the snow per level: dimmer when the sky is grey */
  private static readonly GLITTER = [1, 0.9, 0.6, 0.35];
  /** Flakes over which the count fades in or out (no sudden flakes in mid-air) */
  private static readonly FLAKE_FADE = 250;
  /** The weather as it is now: on a change it goes smoothly from `weatherFrom` to the new level */
  private weather = TreeWorld.weatherOf(1);
  private weatherFrom = this.weather;
  private weatherTo = this.weather;
  private weatherStart = 0;
  /** 1 = clear sky, 0 = overcast: fades stars and northern lights */
  private skyClear = 0.4;

  private static weatherOf(level: number): Weather {
    return { ...TreeWorld.SNOWFALL[level], glitter: TreeWorld.GLITTER[level] };
  }

  /** @param instant no transition (the first setting, when the scene appears) */
  setSnowfall(level: number, instant = false): void {
    const to = TreeWorld.weatherOf(THREE.MathUtils.clamp(level, 0, TreeWorld.SNOWFALL.length - 1));
    this.weatherFrom = instant ? to : { ...this.weather };
    this.weatherTo = to;
    this.weatherStart = performance.now();
    this.updateWeather();
    this.renderOnce();
    this.start();
  }

  /** One step of the weather change: snow thickens or thins out, clouds come or go */
  private updateWeather(): void {
    const k = Math.min(1, (performance.now() - this.weatherStart) / Math.max(1, TUNING.weatherMs));
    const e = k * k * (3 - 2 * k);
    const [a, b] = [this.weatherFrom, this.weatherTo];
    const w = this.weather;
    if (k >= 1 && w === b) return;
    this.weather =
      k >= 1
        ? b
        : {
            count: lerp(a.count, b.count, e),
            size: lerp(a.size, b.size, e),
            speed: lerp(a.speed, b.speed, e),
            wind: lerp(a.wind, b.wind, e),
            stars: lerp(a.stars, b.stars, e),
            glitter: lerp(a.glitter, b.glitter, e),
          };
    const now = this.weather;
    const max = TreeWorld.SNOWFALL[TreeWorld.SNOWFALL.length - 1].count;
    // The tail of FLAKE_FADE flakes is half-seen on average: shift it by half, so the
    // count stays what it was, but not below zero for the clear sky
    const fade = TreeWorld.FLAKE_FADE;
    const shown = now.count + (fade / 2) * Math.min(1, now.count / fade);
    this.snow.visible = shown > 0.5;
    this.snow.geometry.setDrawRange(0, Math.min(max, Math.ceil(shown)));
    this.snowMatUniforms['shown'].value = shown;
    this.snowMatUniforms['size'].value = now.size;
    this.glitter?.setStrength(now.glitter);
    // Clouds come with the snow: fewer stars, a greyer sky (see updateDaytime)
    this.updateDaytime();
  }

  private readonly snowMatUniforms: Record<string, THREE.IUniform> = {
    map: { value: null },
    fall: { value: 0 },
    drift: { value: 0 },
    size: { value: 0.16 },
    /** How many flakes are falling (fractional while the weather changes) */
    shown: { value: 700 },
    scale: { value: 400 },
    time: { value: 0 },
  };

  /**
   * Snowflake sprites, 2 x 2: a soft fluffy flake and three six-armed crystals.
   * Small far flakes read as soft dots anyway; the big near ones show the crystal.
   */
  private flakeAtlas(): THREE.CanvasTexture {
    const cell = 128;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = cell * 2;
    const ctx = canvas.getContext('2d')!;
    ctx.strokeStyle = ctx.fillStyle = '#fff';
    ctx.lineCap = 'round';
    const arm = (len: number, twigs: [number, number][], width: number) => {
      // One arm along +X with pairs of twigs: [position along the arm, twig length]
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(len, 0);
      for (const [at, l] of twigs) {
        for (const side of [-1, 1]) {
          ctx.moveTo(at, 0);
          ctx.lineTo(at + l * 0.5, side * l * 0.87);
        }
      }
      ctx.stroke();
    };
    const crystals: { len: number; twigs: [number, number][]; width: number; hex: number }[] = [
      {
        len: 50,
        twigs: [
          [22, 14],
          [36, 10],
        ],
        width: 6,
        hex: 0,
      },
      { len: 48, twigs: [[30, 16]], width: 7, hex: 12 },
      {
        len: 50,
        twigs: [
          [14, 9],
          [26, 13],
          [38, 9],
        ],
        width: 5,
        hex: 7,
      },
    ];
    for (let k = 0; k < 4; k++) {
      ctx.save();
      ctx.translate((k % 2) * cell + cell / 2, Math.floor(k / 2) * cell + cell / 2);
      // Soft halo: the flake is fluffy, not a wire
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, cell / 2);
      g.addColorStop(0, k === 0 ? 'rgba(255,255,255,1)' : 'rgba(255,255,255,0.5)');
      g.addColorStop(
        k === 0 ? 0.3 : 0.45,
        k === 0 ? 'rgba(255,255,255,0.6)' : 'rgba(255,255,255,0.16)',
      );
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(-cell / 2, -cell / 2, cell, cell);
      if (k > 0) {
        const c = crystals[k - 1];
        for (let a = 0; a < 6; a++) {
          ctx.save();
          ctx.rotate((a / 6) * Math.PI * 2);
          arm(c.len, c.twigs, c.width);
          ctx.restore();
        }
        if (c.hex) {
          ctx.lineWidth = c.width * 0.8;
          ctx.beginPath();
          for (let a = 0; a <= 6; a++)
            ctx.lineTo(
              Math.cos((a / 6) * Math.PI * 2) * c.hex,
              Math.sin((a / 6) * Math.PI * 2) * c.hex,
            );
          ctx.stroke();
        }
      }
      ctx.restore();
    }
    return new THREE.CanvasTexture(canvas);
  }

  /** Flakes of different size and shape that spin and tumble as they fall */
  private buildSnowfall(): void {
    const n = TreeWorld.SNOWFALL[TreeWorld.SNOWFALL.length - 1].count;
    const pos = new Float32Array(n * 3);
    const flake = new Float32Array(n * 3);
    const order = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      pos.set([(rand(i) - 0.5) * 26, rand(i + 0.3) * 14, (rand(i + 0.6) - 0.5) * 26], i * 3);
      // Mostly small soft flakes; every third one is a bigger crystal
      const crystal = i % 3 === 0 ? 1 + Math.floor(rand(i * 5.7) * 3) : 0;
      const size = crystal ? 1.5 + rand(i * 1.9) * 1.3 : 0.55 + Math.pow(rand(i * 1.9), 3) * 1.1;
      flake.set([size, rand(i * 2.3) * 6.283, crystal], i * 3);
      order[i] = i;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('flake', new THREE.BufferAttribute(flake, 3));
    geo.setAttribute('order', new THREE.BufferAttribute(order, 1));
    this.snowMatUniforms['map'].value = this.flakeAtlas();
    this.snow = new THREE.Points(
      geo,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: this.snowMatUniforms,
        vertexShader: `
          attribute vec3 flake; attribute float order;
          uniform float size; uniform float scale; uniform float time; uniform float shown;
          uniform float fall; uniform float drift;
          varying float vAlpha; varying float vKind; varying vec2 vSpin;
          void main() {
            // Falling and the wind: the distances so far come from the CPU (two numbers
            // a frame), every flake has its own speed and sway
            vec3 p = position;
            p.y = mod(p.y - fall * (0.5 + mod(order, 5.0) * 0.08), 14.0);
            p.x = mod(p.x + 13.0 - 0.08 * cos(time + order) + drift * (0.7 + mod(order, 3.0) * 0.3), 26.0) - 13.0;
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = min(size * flake.x * scale / max(-mv.z, 0.5), 0.11 * scale);
            vKind = flake.z;
            // Crystals spin slowly, each its own way
            float a = flake.y + time * (0.5 + fract(flake.y * 3.7)) * (fract(flake.y * 1.3) > 0.5 ? 1.0 : -1.0);
            vSpin = vec2(cos(a), sin(a));
            // Tumbling: a flake turns its thin side now and then
            vAlpha = 0.7 + 0.25 * sin(time * (1.5 + flake.x) + flake.y);
            // Tiny on screen: the crystal would be a noisy dot, fade it a little
            if (flake.z > 0.5) vAlpha *= 0.55 + 0.45 * smoothstep(5.0, 16.0, gl_PointSize);
            // The weather changes: the last flakes of the count fade in / out
            vAlpha *= clamp((shown - order) / ${TreeWorld.FLAKE_FADE.toFixed(1)}, 0.0, 1.0);
            if (vAlpha < 0.01) gl_PointSize = 0.0;
          }`,
        fragmentShader: `
          uniform sampler2D map;
          varying float vAlpha; varying float vKind; varying vec2 vSpin;
          void main() {
            vec2 p = gl_PointCoord - 0.5;
            p = vec2(p.x * vSpin.x - p.y * vSpin.y, p.x * vSpin.y + p.y * vSpin.x);
            // The rotated square must stay inside its cell of the atlas
            if (max(abs(p.x), abs(p.y)) > 0.5) discard;
            vec2 cell = vec2(mod(vKind, 2.0), floor(vKind / 2.0));
            float a = texture2D(map, (cell + p + 0.5) * 0.5).a * vAlpha;
            gl_FragColor = vec4(vec3(1.0), a);
          // The colours above are display (sRGB) values
 gl_FragColor = sRGBTransferEOTF( gl_FragColor );
#include <colorspace_fragment>

          }`,
      }),
    );
    this.snow.frustumCulled = false;
    this.snow.matrixAutoUpdate = false;
    this.snow.updateMatrix();
    geo.setDrawRange(0, TreeWorld.SNOWFALL[1].count);
    this.scene.add(this.snow);
  }

  // ====== Dynamic content ====== //
  /**
   * Places for balls: a thread from a branch tip at the lower rim of a tier,
   * the ball hangs below it resting on the branches of the tier below
   * (pushed out of them, the thread leans a little). All around, every tier;
   * filled tier by tier in turn, so any number of balls covers all heights.
   */
  private ballSlots(): BallSlot[] {
    const BALL_R = 0.25;
    const perTier: BallSlot[][] = [];
    TIERS.forEach(([, , radius], t) => {
      // Not under the lowest tier (the podium is right below)
      if (t === 0) return;
      // As many as fit side by side with a little air between the balls
      const count = Math.max(3, Math.floor((Math.PI * 2 * radius) / 0.62));
      const list: BallSlot[] = [];
      for (let k = 0; k < count; k++) {
        const a = (k / count) * Math.PI * 2 + t * 1.13;
        const tip = treeBranchTip(t, a);
        if (!tip) continue;
        const top = new THREE.Vector3(
          Math.cos(tip.a) * (tip.r - 0.06),
          tip.y - 0.03,
          Math.sin(tip.a) * (tip.r - 0.06),
        );
        const ballY = top.y - 0.42;
        const surface = treeRadiusAt(ballY, tip.a);
        const r = Math.max(tip.r - 0.06, surface + BALL_R * 0.85);
        const ball = new THREE.Vector3(Math.cos(tip.a) * r, ballY, Math.sin(tip.a) * r);
        list.push({ top, ball });
      }
      perTier.push(list);
    });
    // Order of filling: every next ball goes to the place farthest from all
    // the taken ones, so any number of balls is spread evenly over the whole
    // tree (all sides, all heights) instead of gathering in clusters
    const rest = perTier.flat();
    const slots: BallSlot[] = [];
    const far = rest.map(() => Infinity);
    // The first one: in the middle of the tree, on the side the camera starts at
    const front = new THREE.Vector3(Math.sin(0.6) * 1.4, 2.7, Math.cos(0.6) * 1.4);
    let next = 0;
    rest.forEach((s, i) => {
      if (s.ball.distanceTo(front) < rest[next].ball.distanceTo(front)) next = i;
    });
    while (rest.length) {
      const [chosen] = rest.splice(next, 1);
      far.splice(next, 1);
      slots.push(chosen);
      next = 0;
      rest.forEach((s, i) => {
        far[i] = Math.min(far[i], s.ball.distanceTo(chosen.ball));
        if (far[i] > far[next]) next = i;
      });
    }
    return slots;
  }

  private slotsCache?: BallSlot[];
  private get slots(): BallSlot[] {
    return (this.slotsCache ??= this.ballSlots());
  }
  private ghostTex?: THREE.CanvasTexture;

  private patternMap(pattern: string, color: number): THREE.CanvasTexture {
    const key = pattern + color;
    if (!this.patternCache.has(key)) this.patternCache.set(key, patternTexture(pattern, color));
    return this.patternCache.get(key)!;
  }

  setTree(tree: TreeData, newHung: string[], newLit: string[]): void {
    this.clear();
    const onTree = tree.balls.filter((b) => b.state !== 'box');
    const lit = onTree.filter((b) => b.state === 'lit').length;

    // The tree glows brighter with every festive level: full power at level 10
    const glow = THREE.MathUtils.clamp(tree.level / 10, 0.1, 1);
    this.treeLight.intensity = Math.min(lit, 6) * 1.5 + glow * 3;

    onTree.slice(0, this.slots.length).forEach((ball, i) => {
      this.addBall(ball, this.slots[i], i, newHung.includes(ball.id), newLit.includes(ball.id));
    });

    // Next free places pulse softly: tap to write a new greeting
    this.slots.slice(onTree.length, onTree.length + 2).forEach((p, i) => this.addGhost(p.ball, i));

    this.addGarland(tree.garland, glow);
    this.addStar(glow);
    const version = ++this.version;
    tree.balls
      .filter((b) => b.state === 'box')
      .slice(0, 6)
      .forEach((b, i) => this.addGift(b, i, version));
    if (tree.level >= 6) this.addTrain(version);
    this.lastDecor = tree.decor ?? [];
    this.placeCourtyard(this.lastDecor, version);
    this.applyLevel(tree.level);
    this.renderOnce();
  }

  private clear(): void {
    for (let i = this.halos.length - 1; i >= 0; i--) {
      if (this.halos[i].parent === this.dynamic) this.halos.splice(i, 1);
    }
    this.dynamic.clear();
    this.clickables.length = 0;
    this.animated.length = 0;
  }

  private addBall(
    ball: TreeBall,
    slot: BallSlot,
    i: number,
    isNewHung: boolean,
    isNewLit: boolean,
  ): void {
    const color = BALL_COLORS[ball.color] ?? BALL_COLORS['red'];
    const isLit = ball.state === 'lit';
    // pivot: at the knot on the branch, sways; hang: turned along the thread
    const pivot = new THREE.Group();
    pivot.position.copy(slot.top);
    const toBall = slot.ball.clone().sub(slot.top);
    const L = toBall.length();
    const hang = new THREE.Group();
    hang.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), toBall.normalize());
    pivot.add(hang);

    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(0.25, 20, 14),
      this.toon(0xffffff, {
        map: ball.pattern === 'plain' ? null : this.patternMap(ball.pattern, color),
        color: ball.pattern === 'plain' ? color : 0xffffff,
        emissive: isLit ? (this.realLights ? emit(color, this.bloom * 0.8) : color) : 0x000000,
        emissiveIntensity: isLit ? (this.realLights ? 1 : 0.55) : 0,
      }),
    );
    sphere.position.y = -L;
    this.hull(sphere, 0.018);
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.06, 0.07, 8),
      this.toon(0xd9b25a),
    );
    cap.position.y = -L + 0.27;
    const threadLen = Math.max(0.02, L - 0.3);
    const string = new THREE.Mesh(
      new THREE.CylinderGeometry(0.007, 0.007, threadLen, 4),
      new THREE.MeshBasicMaterial({ color: 0xd9c38a }),
    );
    string.position.y = -threadLen / 2;
    hang.add(sphere, cap, string);

    let glow: THREE.Sprite | undefined;
    if (isLit) {
      glow = this.halo(color, 1.4, 0.9);
      glow.position.y = -L;
      hang.add(glow);
    }
    if (Object.keys(ball.reactions).length || ball.replies) {
      const sparkle = this.glow(0xfff6c9, 0.35, 1);
      sparkle.position.set(0.2, -L + 0.24, 0);
      hang.add(sparkle);
      this.animated.push({
        update: (t) => (sparkle.material.opacity = 0.4 + 0.6 * Math.abs(Math.sin(t * 2 + i))),
      });
    }

    // Bigger invisible target: easy to tap with a finger
    const hit = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 8, 6),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hit.position.y = -L;
    hit.userData = { kind: 'ball', ball, react: sphere, amount: 0.16 };
    hang.add(hit);
    this.clickables.push(hit);
    this.dynamic.add(pivot);

    const start = performance.now() / 1000;
    this.animated.push({
      update: (t) => {
        pivot.rotation.z = Math.sin(t * 1.3 + i) * 0.06;
        pivot.rotation.x = Math.cos(t * 1.1 + i) * 0.04;
        const age = t - start;
        if (isNewHung && age < 1.2) {
          // Falls onto the branch and bounces
          const k = Math.min(1, age / 1.0);
          const bounce = 1 - Math.pow(1 - k, 3) * Math.cos(k * 9);
          pivot.position.y = slot.top.y + (1 - bounce) * 2.2;
        }
        if (glow) {
          const pulse = 1.4 + Math.sin(t * 2 + i) * 0.12;
          glow.scale.setScalar(
            isNewLit && age < 1.6 ? pulse * (1 + 2.5 * Math.sin((age / 1.6) * Math.PI)) : pulse,
          );
        }
      },
    });
  }

  private addGhost(p: THREE.Vector3, i: number): void {
    // Billboard: dashed circle with a plus
    const tex =
      this.ghostTex ??
      (this.ghostTex = canvasTexture(128, (ctx, s) => {
        ctx.strokeStyle = 'rgba(255,255,255,0.95)';
        ctx.lineWidth = 7;
        ctx.setLineDash([14, 10]);
        ctx.beginPath();
        ctx.arc(s / 2, s / 2, s / 2 - 8, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineWidth = 9;
        ctx.beginPath();
        ctx.moveTo(s / 2 - 20, s / 2);
        ctx.lineTo(s / 2 + 20, s / 2);
        ctx.moveTo(s / 2, s / 2 - 20);
        ctx.lineTo(s / 2, s / 2 + 20);
        ctx.stroke();
      }));
    const ghost = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }),
    );
    ghost.scale.setScalar(0.55);
    // Slightly in front of the branches, with a warm glow behind
    const out = new THREE.Vector3(p.x, 0, p.z).normalize().multiplyScalar(0.12);
    ghost.position.copy(p).add(out);
    const halo = this.glow(0xfff0b0, 1.3, 0.8);
    halo.position.copy(ghost.position);
    this.dynamic.add(halo);
    const hit = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 8, 6),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hit.userData = { kind: 'add', react: ghost, amount: 0.2 };
    ghost.add(hit);
    this.clickables.push(hit);
    this.dynamic.add(ghost);
    this.animated.push({
      update: (t) => {
        // Slow breathing: ~3 s per beat
        const k = 0.5 + 0.5 * Math.sin(t * 2.1 + i * 1.3);
        ghost.scale.setScalar(0.5 + 0.18 * k);
        ghost.material.opacity = 0.6 + 0.4 * k;
        halo.material.opacity = 0.3 + 0.6 * k;
        halo.scale.setScalar(1.0 + 0.7 * k);
      },
    });
  }

  /** @param glow 0..1 by the festive level: that share of the bulbs is lit (friends light more early on) */
  private addGarland(friends: number, glow: number): void {
    // Spiral around the tree; the level (and every friend) lights up a part of it
    const points: THREE.Vector3[] = [];
    const turns = 3.2;
    for (let k = 0; k <= 120; k++) {
      const t = k / 120;
      const y = 1.0 + t * 3.9;
      const a = t * turns * Math.PI * 2;
      const r = treeRadius(y) * 0.96 + 0.06;
      points.push(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r));
    }
    const curve = new THREE.CatmullRomCurve3(points);
    const wire = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 160, 0.01, 4),
      new THREE.MeshBasicMaterial({ color: 0x0f3b26 }),
    );
    wire.matrixAutoUpdate = false;
    wire.updateMatrix();
    this.dynamic.add(wire);

    const count = 64;
    const litCount = Math.min(count, Math.max(Math.round(count * glow), friends * 7));
    const colors = [0xffd36b, 0xff4d6d, 0x4dd2ff, 0x7dff9a, 0xff9ef0];
    // One instanced mesh for the bulbs and (without the bloom) one point cloud for their
    // halos: it was a mesh and a sprite per bulb, up to 128 draw calls
    const bulbs = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.045, 5, 4),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      count,
    );
    const m = new THREE.Matrix4();
    const halos: { pos: number[]; tint: number[]; phase: number[] } = {
      pos: [],
      tint: [],
      phase: [],
    };
    for (let k = 0; k < count; k++) {
      const p = curve.getPointAt(k / count);
      const lit = k < litCount;
      const color = colors[k % colors.length];
      bulbs.setMatrixAt(k, m.makeTranslation(p.x, p.y, p.z));
      bulbs.setColorAt(k, lit ? emit(color, this.bloom) : new THREE.Color(0x1d3a2c));
      if (lit) {
        const c = new THREE.Color(color);
        halos.pos.push(p.x, p.y, p.z);
        halos.tint.push(c.r, c.g, c.b);
        halos.phase.push(k * 0.7);
      }
    }
    bulbs.matrixAutoUpdate = false;
    bulbs.updateMatrix();
    this.dynamic.add(bulbs);
    // With the bloom the bulbs glow by themselves; keep the halo cloud hidden until bloom is turned off
    if (halos.pos.length) {
      const cloud = this.haloCloud(halos, 0.45);
      cloud.matrixAutoUpdate = false;
      cloud.updateMatrix();
      if (this.composer) cloud.layers.set(HIDDEN_LAYER);
      this.halos.push(cloud);
      this.dynamic.add(cloud);
    }
  }

  /**
   * Many twinkling halos in one draw call: what `halo()` sprites look like (additive,
   * world size), with the twinkle computed in the shader
   */
  private haloCloud(
    data: { pos: number[]; tint: number[]; phase: number[] },
    size: number,
  ): THREE.Points {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(data.pos, 3));
    geo.setAttribute('tint', new THREE.Float32BufferAttribute(data.tint, 3));
    geo.setAttribute('phase', new THREE.Float32BufferAttribute(data.phase, 1));
    // A sprite of world size s covers s / (2 tan(fov/2) d) of the view height
    const k = 1 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        map: { value: this.glowTex },
        time: this.snowMatUniforms['time'],
        scale: this.snowMatUniforms['scale'],
        size: { value: size * k },
        // Depth tested nearer to the camera, as glow() sprites (pushForward)
        push: { value: size * 0.4 },
      },
      vertexShader: `
        attribute vec3 tint; attribute float phase;
        uniform float time; uniform float scale; uniform float size; uniform float push;
        varying vec3 vTint; varying float vAlpha;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          vec4 nearer = projectionMatrix * (mv + vec4(0.0, 0.0, push, 0.0));
          if (nearer.w > 0.0) gl_Position.z = nearer.z / nearer.w * gl_Position.w;
          gl_PointSize = size * scale / max(-mv.z, 0.1);
          vTint = tint;
          vAlpha = 0.45 + 0.45 * abs(sin(time * 1.8 + phase));
        }`,
      fragmentShader: `
        uniform sampler2D map;
        varying vec3 vTint; varying float vAlpha;
        void main() {
          vec4 tx = texture2D(map, gl_PointCoord);
          gl_FragColor = vec4(tx.rgb * vTint, tx.a * vAlpha);
          #include <colorspace_fragment>
        }`,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    return points;
  }

  /** @param power 0..1 by the festive level: from a soft warm light to the full blaze at level 10 */
  private addStar(power: number): void {
    const shape = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 0.18 : 0.42;
      const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
      if (i) shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      else shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.12,
      bevelEnabled: true,
      bevelSize: 0.03,
      bevelThickness: 0.03,
      bevelSegments: 1,
    });
    geo.center();
    // Pale gold at the start, deep gold at the end; the light grows with the level
    // Low levels: a pale, barely glowing star; it warms up level by level
    const heat = power * power;
    const color = new THREE.Color(0xd9d6cc).lerp(new THREE.Color(0xffd36b), power);
    const fire = new THREE.Color(0xffb020);
    const star = this.outline(
      new THREE.Mesh(
        geo,
        this.toon(color.getHex(), {
          // With the bloom only the high levels are bright enough to shine
          emissive: this.realLights ? emit(fire, this.bloom) : fire,
          emissiveIntensity: this.realLights ? 0.06 + 0.94 * heat : 0.06 + 0.74 * heat,
        }),
      ),
      1.06,
    );
    star.position.y = TREE_TOP + 0.35;
    star.userData = { kind: 'star', react: star, amount: 0.12 };
    this.clickables.push(star);
    this.dynamic.add(star);
    // A warm glow, bigger and brighter with every level
    const size = 1.1 + 1.5 * power;
    const glow = this.halo(0xffe08a, size, 0.12 + 0.78 * heat);
    glow.position.copy(star.position);
    this.dynamic.add(glow);
    this.animated.push({
      update: (t) => {
        star.quaternion.copy(this.camera.quaternion);
        star.rotateZ(Math.sin(t * 1.2) * 0.08);
        glow.scale.setScalar(size * (0.92 + Math.sin(t * 2) * 0.12));
      },
    });
  }

  private async addGift(ball: TreeBall, i: number, version: number): Promise<void> {
    const kinds: ModelName[] = [
      'present-a-cube',
      'present-b-rectangle',
      'present-a-round',
      'present-b-cube',
      'present-a-rectangle',
      'present-b-round',
    ];
    const gift = await this.models.get(kinds[i % kinds.length]);
    if (version !== this.version) return;
    const size = 1.45 + rand(i + 4) * 0.35;
    gift.scale.setScalar(size);

    // On the podium, half under the branches: as if the tree covers them
    const a = 0.5 + i * 1.05;
    const holder = new THREE.Group();
    holder.position.set(Math.cos(a) * 1.95, 0.6, Math.sin(a) * 1.95);
    holder.rotation.y = rand(i) * Math.PI;
    holder.add(gift);

    const hit = new THREE.Mesh(
      new THREE.SphereGeometry(0.6, 8, 6),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hit.position.y = 0.35;
    hit.userData = { kind: 'ball', ball, react: holder, amount: 0.1 };
    holder.add(hit);
    this.clickables.push(hit);
    this.dynamic.add(holder);
    this.animated.push({
      update: (t) => {
        const hop = Math.max(0, Math.sin(t * 2.2 + i * 1.7));
        holder.position.y = 0.6 + Math.pow(hop, 8) * 0.12;
      },
    });
    this.renderOnce();
  }

  /** Toy train running around the podium (festive level 6+) */
  private async addTrain(version: number): Promise<void> {
    const R = 3.75;
    // Track: two rails and sleepers
    const metal = this.toon(0x4a4f6a);
    for (const r of [R - 0.17, R + 0.17]) {
      const rail = new THREE.Mesh(new THREE.TorusGeometry(r, 0.03, 4, 80), metal);
      rail.rotation.x = Math.PI / 2;
      rail.position.y = 0.07;
      rail.matrixAutoUpdate = false;
      rail.updateMatrix();
      this.dynamic.add(rail);
    }
    const sleepers = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.5, 0.05, 0.12),
      this.toon(0x6b4a3a),
      64,
    );
    const m = new THREE.Matrix4();
    for (let k = 0; k < 64; k++) {
      const a = (k / 64) * Math.PI * 2;
      m.compose(
        new THREE.Vector3(Math.cos(a) * R, 0.03, Math.sin(a) * R),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a),
        new THREE.Vector3(1, 1, 1),
      );
      sleepers.setMatrixAt(k, m);
    }
    sleepers.matrixAutoUpdate = false;
    sleepers.updateMatrix();
    this.dynamic.add(sleepers);

    const kinds: ModelName[] = [
      'train-locomotive',
      'train-tender',
      'train-wagon',
      'train-wagon-logs',
      'train-wagon-short',
    ];
    const cars = await Promise.all(kinds.map((k) => this.models.get(k)));
    if (version !== this.version) return;
    const lengths = [0.67, 0.34, 0.72, 0.72, 0.5].map((l) => l * 1.7 + 0.08);
    const holders = cars.map((car) => {
      car.scale.setScalar(1.7);
      const h = new THREE.Group();
      h.add(car);
      this.dynamic.add(h);
      return h;
    });
    // A trail of puffs: each stays where it left the funnel and rises
    const puffMat = this.toon(0xe6e9f8, { emissive: 0x6f78a8, emissiveIntensity: 0.55 });
    const puffs = [0, 1, 2, 3].map(() => {
      const s = buildPuff(puffMat);
      this.dynamic.add(s);
      return { sprite: s, born: -10, x: 0, z: 0 };
    });
    let lastPuff = -1;

    this.animated.push({
      update: (t) => {
        let angle = t * 0.22;
        holders.forEach((h, k) => {
          if (k > 0) angle -= (lengths[k - 1] / 2 + lengths[k] / 2) / R;
          h.position.set(
            Math.cos(angle) * R,
            0.08 + Math.abs(Math.sin(t * 9 + k)) * 0.01,
            Math.sin(angle) * R,
          );
          // Cars look along the track (models face +X)
          h.rotation.y = -angle - Math.PI / 2;
        });
        const loco = holders[0].position;
        const beat = Math.floor(t / 0.45);
        if (beat !== lastPuff) {
          lastPuff = beat;
          const p = puffs[beat % puffs.length];
          p.born = t;
          // The funnel is at the front of the locomotive
          p.x = loco.x - Math.sin(t * 0.22) * 0.3;
          p.z = loco.z + Math.cos(t * 0.22) * 0.3;
        }
        for (const p of puffs) {
          const life = (t - p.born) / 1.7;
          const k = puffScale(life) * 0.3;
          p.sprite.visible = k > 0.01;
          p.sprite.position.set(p.x, 1.0 + life * 1.0, p.z);
          p.sprite.scale.setScalar(Math.max(k, 0.001));
          p.sprite.rotation.y = p.born * 3 + life;
        }
      },
    });
    this.renderOnce();
  }

  // ====== Courtyard figures & decorate mode ====== //
  private decorMode = false;
  /** Figure shown on free places; null = nothing chosen yet: arrows */
  /** What the last pass of placeCourtyard added: scene objects, tap targets and animations */
  private courtyardParts: { objects: THREE.Object3D[]; refs: Set<unknown> } = {
    objects: [],
    refs: new Set(),
  };
  /** The figure tried on a free place: its translucent preview stands there instead of the arrow */
  private preview: { item: string; pad: number } | null = null;
  private lastDecor: { item: string; pad: number }[] = [];
  private previews: THREE.Object3D[] = [];
  private readonly ghostMats = new Map<string, THREE.Material>();

  /**
   * Figures from the shop on their places, and (in decorate mode) translucent
   * previews on free places. Positions are corrected so nothing intersects.
   */
  private async placeCourtyard(
    decor: { item: string; pad: number }[],
    version: number,
  ): Promise<void> {
    const items = decor.filter((d) => DECOR_KINDS[d.item]);
    const objects = await Promise.all(
      items.map((d) => this.models.get(DECOR_KINDS[d.item].model).catch(() => null)),
    );
    const preview = this.preview;
    const previewKind = preview ? DECOR_KINDS[preview.item] : null;
    const previewProto = previewKind
      ? await this.models.get(previewKind.model, false).catch(() => null)
      : null;
    // The heaps' real size matters: wait until they are built
    await Promise.race([this.heapsReady, new Promise((r) => setTimeout(r, 5000))]);
    if (version !== this.version) return;
    // From here on everything is synchronous. The yard may be built again for the same tree
    // (another preview): what the previous pass added is taken away first
    const old = this.courtyardParts;
    old.objects.forEach((o) => this.dynamic.remove(o));
    for (const list of [this.clickables, this.animated] as unknown[][]) {
      const kept = list.filter((x) => !old.refs.has(x));
      list.length = 0;
      list.push(...kept);
    }
    const from = [this.dynamic.children.length, this.clickables.length, this.animated.length];

    // Figures are placed one by one; each tries its allowed poses and keeps
    // the one that moves it least, the placed ones become obstacles
    const obstacles: Circle[] = [...STATIC_COLLIDERS, ...this.heapColliders];
    const placedPads = new Set<number>();
    if (this.figureLight) this.figureLight.intensity = 0;
    items.forEach((d, k) => {
      const obj = objects[k];
      if (!obj) return;
      const pad = d.pad % DECOR_PADS.length;
      const kind = DECOR_KINDS[d.item];
      obj.scale.setScalar(kind.scale);
      const { b, yaw } = this.fit(obj, kind, pad, obstacles);
      obj.position.set(b.x, terrainHeight(b.x, b.z), b.z);
      obj.rotation.y = yaw;
      this.idle(d.item, obj, yaw, pad);
      if (d.item === 'lantern') this.lightFigureLantern(obj);
      obstacles.push(...circlesOf(b));
      placedPads.add(pad);
      for (const c of circlesOf(b)) {
        const hit = new THREE.Mesh(
          new THREE.CylinderGeometry(c.r, c.r, 1.4, 8),
          new THREE.MeshBasicMaterial({ visible: false }),
        );
        hit.position.set(c.x, 0.7, c.z);
        hit.userData = { kind: 'pad', pad, item: d.item, react: obj, amount: 0.07 };
        this.clickables.push(hit);
        this.dynamic.add(hit);
      }
      this.dynamic.add(obj);
    });

    // Free places: a floating arrow over each; the place where a figure is tried on
    // shows its translucent preview instead (by the same rules, between the placed figures)
    this.previews = [];
    const previewPad = preview && previewKind && previewProto ? preview.pad : -1;
    {
      const small: THREE.Object3D[][] = CORNERS.map(() => []);
      DECOR_PADS.forEach((home, i) => {
        if (placedPads.has(i) || i === previewPad) return;
        const b = makeBody(home.pos.x, home.pos.z, [{ dx: 0, dz: 0, r: 0.45 }]);
        resolve([b], obstacles, COURTYARD_RING);
        // Big enough to be tapped with a finger from the corner view
        const marker = this.arrowMarker(i, SMALL_ARROW);
        marker.position.set(b.x, terrainHeight(b.x, b.z), b.z);
        const hit = new THREE.Mesh(
          new THREE.CylinderGeometry(0.85, 0.85, 3, 8),
          new THREE.MeshBasicMaterial({ visible: false }),
        );
        hit.position.y = 1.5;
        hit.userData = { kind: 'pad', pad: i, item: null, react: marker, amount: 0.15 };
        this.clickables.push(hit);
        marker.add(hit);
        marker.visible = this.decorMode;
        this.previews.push(marker);
        this.dynamic.add(marker);
        small[home.corner].push(marker);
      });

      // From far away: one big arrow over the heap of every corner with free places
      CORNERS.forEach((_, ci) => {
        if (!small[ci].length) return;
        const c = cornerCentre(ci);
        // Tip right above the heap
        const big = this.arrowMarker(ci + 0.5, 1.8);
        big.position.set(c.x, 0.35, c.z);
        const hit = new THREE.Mesh(
          new THREE.CylinderGeometry(1.2, 1.2, 3.5, 8),
          new THREE.MeshBasicMaterial({ visible: false }),
        );
        hit.position.y = 1.8;
        hit.userData = { kind: 'corner', corner: ci, react: big, amount: 0.1 };
        this.clickables.push(hit);
        big.add(hit);
        big.visible = this.decorMode;
        this.previews.push(big);
        this.dynamic.add(big);

        // Crossfade: flying to this corner hides its big arrow and shows the small ones;
        // otherwise by the distance of the camera to the corner
        const group = small[ci];
        this.animated.push({
          update: () => {
            const d = this.camera.position.distanceTo(c);
            const focused = this.focusTo === 1 && this.focusedCorner === ci ? this.focusBlend : 0;
            const near = Math.min(THREE.MathUtils.smoothstep(d, 5.5, 7.5), 1 - focused); // 0 near, 1 far
            const k = this.decorMode ? near : 0;
            big.scale.setScalar(Math.max(k, 0.001));
            big.visible = this.decorMode && k > 0.02;
            for (const m of group) {
              const ks = this.decorMode ? 1 - near : 0;
              m.scale.setScalar(Math.max(ks, 0.001));
              m.visible = this.decorMode && ks > 0.02;
            }
          },
        });
      });
    }
    if (previewKind && previewProto && previewPad >= 0 && !placedPads.has(previewPad)) {
      [previewPad].forEach((i) => {
        const ghost = this.ghost(previewProto);
        ghost.scale.setScalar(previewKind.scale);
        const { b, yaw } = this.fit(ghost, previewKind, i, obstacles);
        ghost.position.set(b.x, terrainHeight(b.x, b.z), b.z);
        ghost.rotation.y = yaw;
        const marker = new THREE.Group();
        marker.add(ghost);
        for (const c of circlesOf(b)) {
          const hit = new THREE.Mesh(
            new THREE.CylinderGeometry(c.r + 0.1, c.r + 0.1, 1.4, 8),
            new THREE.MeshBasicMaterial({ visible: false }),
          );
          hit.position.set(c.x, 0.7, c.z);
          hit.userData = { kind: 'pad', pad: i, item: null, react: ghost, amount: 0.06 };
          this.clickables.push(hit);
          marker.add(hit);
        }
        marker.visible = this.decorMode;
        this.previews.push(marker);
        this.dynamic.add(marker);
      });
      // The preview breathes: clearly "not real yet"
      this.animated.push({
        update: (t) => {
          const o = 0.7 + 0.08 * Math.sin(t * 2.2);
          this.ghostMats.forEach((m, key) => key !== 'arrow' && (m.opacity = o));
        },
      });
    }
    this.courtyardParts = {
      objects: this.dynamic.children.slice(from[0]),
      refs: new Set<unknown>([...this.clickables.slice(from[1]), ...this.animated.slice(from[2])]),
    };
    this.renderOnce();
  }

  /**
   * Characters are alive: each kind moves in its own way (the model turns and
   * stretches as a whole, around its feet).
   */
  /** The street lamp from the shop always shines: a flame halo and (if allowed) a real light */
  private lightFigureLantern(obj: THREE.Object3D): void {
    obj.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(obj);
    const head = new THREE.Vector3(
      obj.position.x,
      box.min.y + (box.max.y - box.min.y) * 0.815,
      obj.position.z,
    );
    const fire = (t: number) => 0.86 + 0.09 * Math.sin(t * 7.3 + 4) + 0.05 * Math.sin(t * 17.1 + 9);
    const light = this.figureLight;
    if (light) {
      // Real light; the glow is the bloom of the lamp glass, made bright here
      light.position.copy(head);
      obj.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh && !mesh.userData['outline'])
          mesh.material = this.lampGlass(mesh.material as THREE.MeshToonMaterial);
      });
      this.animated.push({ update: (t) => (light.intensity = LANTERN_LIGHT * fire(t)) });
    } else {
      const size = 2.6;
      const halo = this.glow(0xffc070, size, 0.9);
      halo.position.copy(head);
      this.dynamic.add(halo);
      this.animated.push({
        update: (t) => {
          halo.material.opacity = 0.9 * fire(t);
          halo.scale.setScalar(size * (0.94 + 0.08 * fire(t)));
        },
      });
    }
  }

  private readonly lampGlassMats = new Map<THREE.Material, THREE.MeshToonMaterial>();

  /**
   * The Kenney lamp is painted by one palette texture: its orange glass is made
   * to shine (for the bloom) by the colour of the texel, the metal stays as it is
   */
  private lampGlass(source: THREE.MeshToonMaterial): THREE.MeshToonMaterial {
    let mat = this.lampGlassMats.get(source);
    if (!mat) {
      mat = source.clone();
      mat.emissiveMap = source.map;
      mat.emissive = emit(0xffb050, BLOOM_POWER * 1.3);
      mat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          `vec4 lampTexel = texture2D( emissiveMap, vEmissiveMapUv );
           totalEmissiveRadiance *= step( 0.5, lampTexel.r ) * step( lampTexel.b, 0.3 );`,
        );
      };
      mat.customProgramCacheKey = () => 'lamp-glass';
      this.lampGlassMats.set(source, mat);
    }
    return mat;
  }

  private idle(item: string, obj: THREE.Object3D, yaw: number, seed: number): void {
    const s0 = obj.scale.x;
    const y0 = obj.position.y;
    const ph = seed * 1.7;
    let update: ((t: number) => void) | null = null;
    switch (item) {
      case 'snowman':
      case 'snowman-classic':
        // Sways from side to side, breathing
        update = (t) => {
          obj.rotation.z = Math.sin(t * 1.1 + ph) * 0.035;
          obj.scale.y = s0 * (1 + 0.015 * Math.sin(t * 2.2 + ph));
        };
        break;
      case 'reindeer':
        // Looks around; sometimes a little jump of joy
        update = (t) => {
          obj.rotation.y = yaw + Math.sin(t * 0.6 + ph) * 0.16 + Math.sin(t * 1.7 + ph) * 0.04;
          const cycle = (t * 0.22 + ph * 0.13) % 1;
          const hop = cycle < 0.09 ? Math.sin((cycle / 0.09) * Math.PI) : 0;
          obj.position.y = y0 + hop * 0.14;
          obj.scale.y = s0 * (1 + 0.02 * Math.sin(t * 2.6 + ph) + hop * 0.05);
        };
        break;
      case 'gingerbread':
        // Dances: rocks from foot to foot
        update = (t) => {
          obj.rotation.z = Math.sin(t * 3.2 + ph) * 0.1;
          obj.position.y = y0 + Math.abs(Math.sin(t * 3.2 + ph)) * 0.03;
        };
        break;
      case 'nutcracker':
        // On guard: turns his head... well, the whole of himself, sharply, like a toy
        update = (t) => {
          const k = Math.sin(t * 0.5 + ph);
          obj.rotation.y = yaw + THREE.MathUtils.smoothstep(k, -0.15, 0.15) * 0.5 - 0.25;
        };
        break;
    }
    if (update) this.animated.push({ update });
  }

  private arrowGeo?: THREE.BufferGeometry;
  private arrowMat?: THREE.MeshToonMaterial;

  /** Golden arrow pointing down at a free place: bobs and turns slowly */
  private arrowMarker(i: number, size = 1): THREE.Group {
    if (!this.arrowGeo) {
      // Shaft + head as one lathe profile: a round arrow, readable from any side
      const profile = [
        new THREE.Vector2(0, -0.42),
        new THREE.Vector2(0.24, -0.08),
        new THREE.Vector2(0.1, -0.08),
        new THREE.Vector2(0.1, 0.32),
        new THREE.Vector2(0, 0.32),
      ];
      this.arrowGeo = new THREE.LatheGeometry(profile, 16);
      // Same look as figure previews: light blue, 70% opaque, breathing
      this.arrowMat = new THREE.MeshToonMaterial({
        color: 0x8ec0ff,
        gradientMap: this.gradient,
        // Glowing from inside: bright even in the shadow
        emissive: 0x3d8bff,
        emissiveIntensity: 1.2,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        depthFunc: THREE.LessEqualDepth,
      });
      this.ghostMats.set('arrow', this.arrowMat);
    }
    const group = new THREE.Group();
    const arrow = new THREE.Mesh(this.arrowGeo, this.arrowMat);
    arrow.scale.setScalar(size);
    arrow.renderOrder = 11;
    // Depth pre-pass: no back faces showing through
    const depth = new THREE.Mesh(this.arrowGeo, this.depthOnly);
    depth.renderOrder = 10;
    arrow.add(depth);
    // Outlined like the rest of the scene. Drawn after the depth pre-pass: inside the silhouette
    // the arrow's own depth hides the dark shell, so it does not show through the translucent arrow
    withOutline(arrow);
    arrow.children[arrow.children.length - 1].renderOrder = 12;
    const glow = this.glow(0x5a9bff, 1.2 * size, 0.8);
    glow.material.blending = THREE.NormalBlending;
    glow.position.y = 0.05;
    glow.scale.set(1.2 * size, 0.4 * size, 1);
    // A halo around the arrow itself, bobbing with it: normal blending, so the
    // blue stays saturated on the white snow (additive glow would wash out)
    const halo = this.glow(0x4d8dff, 1.5, 0.75);
    halo.material.blending = THREE.NormalBlending;
    group.add(arrow, glow, halo);
    this.animated.push({
      update: (t) => {
        const bob = Math.abs(Math.sin(t * 2.4 + i));
        arrow.position.y = (1.0 + bob * 0.35) * size;
        arrow.rotation.y = t * 0.8 + i;
        halo.position.y = arrow.position.y - 0.05;
        halo.material.opacity = 0.4 + 0.2 * Math.sin(t * 2.2 + i);
        halo.scale.setScalar((1.35 + 0.2 * Math.sin(t * 2.2 + i)) * size);
        glow.material.opacity = 0.3 + 0.3 * (1 - bob);
        this.arrowMat!.opacity = 0.78 + 0.08 * Math.sin(t * 2.2);
      },
    });
    return group;
  }

  /** Best allowed pose of an object on a place, not intersecting the obstacles */
  private fit(
    obj: THREE.Object3D,
    kind: DecorKind,
    pad: number,
    obstacles: Circle[],
  ): { b: Body; yaw: number } {
    const home = DECOR_PADS[pad];
    const base = facing(home.pos.x, home.pos.z, home.corner, pad);
    let best: { b: Body; yaw: number; cost: number } | null = null;
    kind.yaws.forEach((turn, k) => {
      const yaw = base + turn;
      const b = makeBody(home.pos.x, home.pos.z, shape(obj, yaw));
      resolve([b], obstacles, COURTYARD_RING);
      // Prefer earlier poses a little: the rule's order is its taste
      const cost = displacement(b) + k * 0.08;
      if (!best || cost < best.cost) best = { b, yaw, cost };
    });
    return best!;
  }

  /** A translucent copy of a model (shared ghost materials) */
  private readonly depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false });

  private ghost(proto: THREE.Object3D): THREE.Object3D {
    const copy = proto.clone(true);
    const meshes: THREE.Mesh[] = [];
    copy.traverse((o) => (o as THREE.Mesh).isMesh && meshes.push(o as THREE.Mesh));
    for (const mesh of meshes) {
      // 1st pass writes only depth, 2nd draws colour where it's the nearest
      // surface: back and inner faces of the translucent figure stay hidden
      const depth = new THREE.Mesh(mesh.geometry, this.depthOnly);
      depth.renderOrder = 10;
      mesh.add(depth);
      mesh.renderOrder = 11;
      const src = mesh.material as THREE.MeshToonMaterial;
      let m = this.ghostMats.get(src.uuid);
      if (!m) {
        m = new THREE.MeshToonMaterial({
          map: src.map,
          color: src.color,
          gradientMap: this.gradient,
          emissive: 0x7f9cff,
          emissiveIntensity: 0.55,
          transparent: true,
          opacity: 0.7,
          depthWrite: false,
          depthFunc: THREE.LessEqualDepth,
        });
        this.ghostMats.set(src.uuid, m);
      }
      mesh.material = m;
    }
    return copy;
  }

  /** Decorate mode: arrows on free places; `preview` is a figure tried on one of them */
  setDecorMode(on: boolean, preview: { item: string; pad: number } | null = null): void {
    this.decorMode = on;
    if (preview && !DECOR_KINDS[preview.item]) preview = null;
    if (preview?.item !== this.preview?.item || preview?.pad !== this.preview?.pad) {
      this.preview = preview;
      this.placeCourtyard(this.lastDecor, this.version);
    }
    this.previews.forEach((m) => (m.visible = on));
    if (!on) this.clearFocus();
    this.start();
    this.renderOnce();
  }

  /**
   * Picture of a courtyard figure on a transparent background (WebP data URL).
   * Used offline to render the shop thumbnails into `public/shop/` (see `?debug`).
   */
  async thumbnail(item: string, size = 192): Promise<string> {
    const kind = DECOR_KINDS[item];
    if (!kind) throw new Error(`Unknown figure ${item}`);
    const obj = await this.models.get(kind.model);
    const stage = new THREE.Scene();
    stage.add(new THREE.HemisphereLight(0xffffff, 0x8a90c8, 1.25));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(-2, 4, 3);
    stage.add(sun, obj);

    // Three-quarter view; the frame is fitted to the bounding sphere
    obj.rotation.y = -0.6;
    const sphere = new THREE.Box3().setFromObject(obj).getBoundingSphere(new THREE.Sphere());
    const fov = 24;
    const cam = new THREE.PerspectiveCamera(fov, 1, 0.1, 100);
    const dist = (sphere.radius * 0.84) / Math.sin(THREE.MathUtils.degToRad(fov / 2));
    cam.position
      .copy(sphere.center)
      .add(new THREE.Vector3(0, 0.36, 1).normalize().multiplyScalar(dist));
    cam.lookAt(sphere.center);

    const px = size * 4; // supersampling: smooth edges after downscaling
    const target = new THREE.WebGLRenderTarget(px, px);
    target.texture.colorSpace = THREE.SRGBColorSpace;
    const clear = this.renderer.getClearAlpha();
    this.renderer.setRenderTarget(target);
    this.renderer.setClearAlpha(0);
    this.renderer.clear();
    this.renderer.render(stage, cam);
    const pixels = new Uint8ClampedArray(px * px * 4);
    this.renderer.readRenderTargetPixels(target, 0, 0, px, px, pixels);
    this.renderer.setRenderTarget(null);
    this.renderer.setClearAlpha(clear);
    target.dispose();
    this.renderOnce();

    const big = document.createElement('canvas');
    big.width = big.height = px;
    big.getContext('2d')!.putImageData(new ImageData(pixels, px, px), 0, 0);
    const out = document.createElement('canvas');
    out.width = out.height = size;
    const ctx = out.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(0, size); // WebGL rows go bottom-up
    ctx.scale(1, -1);
    ctx.drawImage(big, 0, 0, size, size);
    return out.toDataURL('image/webp', 0.9);
  }

  // Camera flight to a corner
  private focusTarget = new THREE.Vector3();
  private focusAzimuth = 0;
  private focusTo = 0;
  private focusBlend = 0;

  private focusDist = 6.0;
  private focusElev = 0.42;
  /** The corner the camera flies to / looks at (-1: none, e.g. the cabin) */
  private focusedCorner = -1;

  focusCorner(corner: number): void {
    this.focusedCorner = corner;
    // High enough to look over the figure on the nearest place
    this.focusDist = 8.2;
    this.focusElev = 0.85;
    this.callbacks.focused?.(corner);
    const c = cornerCentre(corner);
    this.focusTarget.set(c.x * 0.97, 0.55, c.z * 0.97);
    // Look from the tree side (figures face the camera, the fence and the forest
    // are behind them), a bit diagonally so the camera passes beside the tree
    this.focusAzimuth = Math.atan2(c.x, c.z) + Math.PI + 0.55;
    this.focusTo = 1;
    this.velocity = 0;
    this.start();
  }

  /** Fly to the cabin (to see its lights) */
  focusCabin(): void {
    this.focusedCorner = -1;
    const c = new THREE.Vector3(Math.cos(CABIN_ANGLE) * 12.5, 0, Math.sin(CABIN_ANGLE) * 12.5);
    // From the courtyard, a bit to the side: the whole front with the roof
    this.focusTarget.set(c.x * 0.97, 2.3, c.z * 0.97);
    this.focusAzimuth = Math.atan2(c.x, c.z) + Math.PI + 0.3;
    this.focusDist = 9.5;
    this.focusElev = 0.12;
    this.focusTo = 1;
    this.velocity = 0;
    this.start();
  }

  clearFocus(): void {
    this.zoomOutOfFocus = 0;
    if (this.focusTo === 1) this.callbacks.focusLost();
    this.focusTo = 0;
    this.start();
  }

  private lampsOn = false;

  /** Living fire: lantern flames and the fireplace behind the windows flicker a little */
  private flicker(t: number): void {
    if (!this.lampsOn) return;
    const fire = (k: number) =>
      0.86 + 0.09 * Math.sin(t * 7.3 + k * 2.1) + 0.05 * Math.sin(t * 17.1 + k * 5.3);
    this.lanterns.all.forEach((l, i) => l.shine(fire(i)));
    this.cabinLights.forEach((l, i) => (l.material.opacity = 0.7 * fire(i + 10)));
    this.windowLights.forEach((l, i) => (l.intensity = WINDOW_LIGHT * fire(i + 20)));
  }

  /** Festive level: lanterns from 3 (after dark), fence lights from 5, northern lights from 9 */
  private level = 0;

  private applyLevel(level: number): void {
    this.level = level;
    this.applyLamps(level >= 3 && this.daylight.dark >= 0.5);
    if (this.fenceBulbs) this.fenceBulbs.visible = level >= 5;

    this.levelGroup.clear();
    if (level >= 9) this.addAurora();
  }

  /** Lanterns, windows and their real lights: on or off */
  private applyLamps(lampsOn: boolean): void {
    this.lampsOn = lampsOn;
    this.lanterns.setOn(lampsOn);
    this.windows.forEach((w) => {
      const m = w.material as THREE.MeshBasicMaterial | THREE.MeshToonMaterial;
      if (m instanceof THREE.MeshToonMaterial) {
        m.color.set(lampsOn ? 0xffd27a : 0x3a3550);
        m.emissive.set(lampsOn ? 0xffa040 : 0x000000);
        m.emissiveIntensity = lampsOn ? this.bloom * 0.85 : 1;
      } else m.color.copy(lampsOn ? emit(0xffd27a, this.bloom * 0.85) : new THREE.Color(0x1c1a33));
    });
    this.cabinLights.forEach((l) => {
      l.visible = lampsOn;
      l.material.opacity = lampsOn ? 0.7 : 0;
    });
    this.windowLights.forEach((l) => (l.intensity = lampsOn ? WINDOW_LIGHT : 0));
  }

  /**
   * Northern lights: wavy curtains with vertical rays all around the sky,
   * low enough to be seen behind the forest from the usual camera angle.
   */
  private addAurora(): void {
    // Separate ribbons of different length, height and tilt
    // The sky strip above the forest is narrow (~3-8 deg above the horizon):
    // the lower edge stays just above the treetops, the upper part may leave the frame
    const ribbons = [
      { start: 0.3, length: 2.2, radius: 52, base: 11.2, height: 23.0, tilt: 0.015, speed: 1 },
      { start: 2.9, length: 1.6, radius: 56, base: 12.2, height: 18.4, tilt: -0.015, speed: -0.8 },
      { start: 4.4, length: 2.0, radius: 50, base: 11.6, height: 20.7, tilt: 0.01, speed: 1.2 },
      { start: 1.6, length: 1.3, radius: 58, base: 13, height: 13.8, tilt: -0.01, speed: -1.1 },
      { start: 5.6, length: 1.7, radius: 55, base: 11.8, height: 18.4, tilt: -0.015, speed: 0.9 },
      { start: 3.6, length: 1.1, radius: 49, base: 11, height: 16.1, tilt: 0.015, speed: -1.3 },
    ];
    const SEG = 56;
    const ROWS = 2;

    ribbons.forEach((rb, i) => {
      const geo = new THREE.PlaneGeometry(1, 1, SEG, ROWS);
      const pos = geo.attributes['position'] as THREE.BufferAttribute;
      // u along the ribbon (0..1), v from the bottom (0) to the top (1)
      const uv = new Float32Array(pos.count * 2);
      const ribbonParam = new Float32Array(pos.count * 2);
      const fade = new Float32Array(pos.count);
      for (let k = 0; k < pos.count; k++) {
        const u = pos.getX(k) + 0.5;
        const v = pos.getY(k) + 0.5;
        uv[k * 2] = u * rb.length * 1.6;
        uv[k * 2 + 1] = v;
        ribbonParam[k * 2] = u;
        ribbonParam[k * 2 + 1] = v;
        // The ends fade out softly; brightness varies along the ribbon
        const ends = Math.sin(Math.PI * u) ** 0.8;
        const along = 0.55 + 0.45 * Math.sin(u * 9 + i * 2) * Math.sin(u * 3.7 + i);
        fade[k] = Math.min(1, 1.25 * ends * Math.max(0.2, along));
      }
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geo.setAttribute('ribbonUv', new THREE.BufferAttribute(ribbonParam, 2));
      geo.setAttribute('fade', new THREE.BufferAttribute(fade, 1));

      // Rays and ribbon sway are computed completely on the GPU (zero CPU vertex updates)
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
        uniforms: {
          time: { value: 0 },
          rawTime: { value: 0 },
          opacity: { value: 1 },
          seed: { value: i * 7.31 + 1 },
          idx: { value: i },
          rbStart: { value: rb.start },
          rbLen: { value: rb.length },
          rbRad: { value: rb.radius },
          rbBase: { value: rb.base },
          rbHeight: { value: rb.height },
          rbSpeed: { value: rb.speed },
        },
        vertexShader: `
          attribute float fade;
          attribute vec2 ribbonUv;
          uniform float rawTime; uniform float idx;
          uniform float rbStart; uniform float rbLen; uniform float rbRad;
          uniform float rbBase; uniform float rbHeight; uniform float rbSpeed;
          varying vec2 vUv; varying float vFade;
          void main() {
            vUv = uv; vFade = fade;
            float u = ribbonUv.x;
            float v = ribbonUv.y;
            float a = rbStart + u * rbLen;
            float fold = 1.0 + 0.07 * sin(a * 7.0 + rawTime * 0.25 * rbSpeed + idx)
                             + 0.035 * sin(a * 19.0 - rawTime * 0.4 * rbSpeed);
            float r = rbRad * fold;
            float bottom = rbBase + 0.7 * sin(a * 4.0 + rawTime * 0.2 + idx)
                                  + 0.3 * sin(a * 11.0 - rawTime * 0.3);
            float top = rbHeight * (0.55 + 0.45 * (0.5 + 0.5 * sin(a * 6.0 + rawTime * 0.15 + idx * 3.0))
                                                * (0.6 + 0.4 * sin(a * 17.0 + idx)));
            vec3 p = vec3(cos(a) * r, bottom + v * top, sin(a) * r);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          }`,
        fragmentShader: `
          uniform float time; uniform float opacity; uniform float seed;
          varying vec2 vUv; varying float vFade;
          float hash(float n) { return fract(sin(n) * 43758.5453); }
          float noise(float x) {
            float i = floor(x); float f = fract(x);
            f = f * f * (3.0 - 2.0 * f);
            return mix(hash(i), hash(i + 1.0), f);
          }
          void main() {
            float x = vUv.x * 5.0 + seed;
            float v = vUv.y;
            // Rays lean and drift a little with height, like real curtains
            x += v * 0.25 * (noise(x * 0.7 + seed) - 0.5);
            float wide = noise(x * 0.55 + time * 0.02);
            float mid = noise(x * 1.9 - time * 0.035 + 11.0);
            // Curtains: where the wide and middle waves meet; gaps between them
            float curtain = smoothstep(0.28, 0.72, wide * 0.6 + mid * 0.4);
            if (curtain * vFade < 0.01) discard;
            float fine = noise(x * 6.5 + time * 0.06 + 23.0);
            float streak = noise(x * 17.0 - time * 0.05 + 5.0);
            float ray = curtain * (0.3 + 0.45 * fine + 0.25 * streak * streak);
            // A few narrow bright pillars standing out
            ray += smoothstep(0.78, 0.98, fine) * smoothstep(0.3, 0.6, wide) * 0.5;
            // Each ray has its own height
            float tall = 0.3 + 0.7 * noise(x * 1.3 + 40.0) * (0.6 + 0.4 * mid);
            float vv = v / tall;
            // A crisp bright lower edge, then a long soft tail upwards
            float glow = smoothstep(0.0, 0.035, v) * (0.9 * exp(-vv * 2.2) + 0.55 * exp(-vv * 0.75));
            glow *= 1.0 - smoothstep(0.7, 1.0, v);
            vec3 green = vec3(0.22, 1.0, 0.42);
            vec3 pink = vec3(0.95, 0.3, 0.75);
            vec3 violet = vec3(0.45, 0.28, 1.0);
            vec3 col = mix(green, pink, smoothstep(0.12, 0.55, vv));
            col = mix(col, violet, smoothstep(0.5, 1.3, vv));
            float a = ray * glow * vFade * 2.6;
            // Soft limit: ribbons add up where they cross, and their sum must stay under the bloom
            // threshold, or the whole frame flares
            a = 0.7 * (1.0 - exp(-a)) * opacity;
            gl_FragColor = vec4(col * a, a);
          // The colours above are display (sRGB) values
 gl_FragColor = sRGBTransferEOTF( gl_FragColor );
#include <colorspace_fragment>

          }`,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.z = rb.tilt;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.levelGroup.add(mesh);

      this.animated.push({
        update: (t) => {
          const vis = this.skyClear > 0.1;
          mesh.visible = vis;
          if (!vis) return;
          mat.uniforms['rawTime'].value = t;
          mat.uniforms['time'].value = t * rb.speed;
          mat.uniforms['opacity'].value =
            (0.85 + 0.15 * Math.sin(t * 0.45 + i * 1.7)) * Math.min(1, this.skyClear * 1.4);
        },
      });
    });
  }

  // ====== Input ====== //
  private bindInput(): void {
    const pointers = new Map<number, { x: number; y: number }>();
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastT = 0;
    let moved = false;
    let pinchDist = 0;

    const pinchDistance = () => {
      const [a, b] = [...pointers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };

    const down = (e: PointerEvent) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.lastInteraction = this.clock.getElapsedTime();
      this.start();
      if (pointers.size === 2) {
        this.pressed = null;
        // Second finger: pinch zoom instead of rotation
        pinchDist = pinchDistance();
        moved = true;
        return;
      }
      this.dragging = true;
      moved = false;
      this.pressed = this.reactTarget(this.pick(e.clientX, e.clientY));
      startX = lastX = e.clientX;
      startY = e.clientY;
      lastT = performance.now();
      this.velocity = 0;
    };
    const move = (e: PointerEvent) => {
      if (CAN_HOVER && e.pointerType === 'mouse') {
        const inside = e.target === this.canvas;
        this.mouse = inside ? { x: e.clientX, y: e.clientY } : null;
        this.mouseDirty = inside;
        if (inside) this.start();
        else if (this.canvas.style.cursor) this.canvas.style.cursor = '';
      }
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.lastInteraction = this.clock.getElapsedTime();
      if (pointers.size === 2) {
        const d = pinchDistance();
        if (pinchDist > 0) this.zoomBy(((pinchDist - d) / this.canvas.clientWidth) * 1.6);
        pinchDist = d;
        return;
      }
      if (!this.dragging) return;
      const dx = e.clientX - lastX;
      if (Math.abs(e.clientX - startX) > 6 || Math.abs(e.clientY - startY) > 6) moved = true;
      // Turning the scene, not tapping: the pressed thing lets go
      if (moved) this.pressed = null;
      const now = performance.now();
      const rot = (dx / this.canvas.clientWidth) * Math.PI * 1.3;
      if (moved && this.focusTo === 1) {
        this.focusTo = 0;
        this.callbacks.focusLost();
      }
      this.azimuth -= rot;
      this.velocity = -rot / Math.max(1, now - lastT);
      lastX = e.clientX;
      lastT = now;
    };
    const up = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId)) return;
      this.pressed = null;
      this.lastInteraction = this.clock.getElapsedTime();
      if (pointers.size > 0) {
        this.dragging = false; // after a pinch, don't rotate with the remaining finger
        return;
      }
      if (this.dragging && !moved) this.tap(e);
      this.dragging = false;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      this.zoomBy(e.deltaY * 0.0015);
    };

    const onScroll = () => (this.canvasRect = undefined);
    window.addEventListener('scroll', onScroll, { passive: true, capture: true });
    this.cleanup.push(() => window.removeEventListener('scroll', onScroll, { capture: true }));

    const leave = () => {
      this.mouse = null;
      this.mouseDirty = false;
      this.canvas.style.cursor = '';
    };
    this.canvas.addEventListener('pointerdown', down);
    this.canvas.addEventListener('pointerleave', leave);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    this.canvas.addEventListener('wheel', wheel, { passive: false });
    this.cleanup.push(() => {
      this.canvas.removeEventListener('pointerdown', down);
      this.canvas.removeEventListener('pointerleave', leave);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      this.canvas.removeEventListener('wheel', wheel);
    });
  }

  private readonly ray = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly camTarget = new THREE.Vector3();
  private readonly scaleTmp = new THREE.Vector3();
  private readonly clickablePool: THREE.Object3D[] = [];
  private canvasRect?: DOMRect;
  private mouseDirty = false;
  private lastPickAzimuth = NaN;
  private lastPickZoom = NaN;

  /** What can be tapped under the point of the screen (the same rules as a tap) */
  private pick(x: number, y: number): THREE.Object3D | null {
    const rect = (this.canvasRect ??= this.canvas.getBoundingClientRect());
    if (!rect.width || !rect.height) return null;
    this.ndc.set(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    const shown = (o: THREE.Object3D | null): boolean => !o || (o.visible && shown(o.parent));
    const pool = this.clickablePool;
    pool.length = 0;
    for (let i = 0; i < this.clickables.length; i++) pool.push(this.clickables[i]);
    for (let i = 0; i < this.staticClickables.length; i++) pool.push(this.staticClickables[i]);
    const hit = this.ray.intersectObjects(pool, false).find((h) => shown(h.object.parent));
    const data = hit?.object.userData;
    // Places in the courtyard answer only in the "decorate" mode (or when a figure stands there)
    if (!data || (data['kind'] === 'pad' && !(this.decorMode || data['item']))) return null;
    return hit.object;
  }

  // ====== Answer to the pointer: tappable things grow under the mouse, give under the finger ====== //
  /** The mouse over the canvas (client px), null when it is elsewhere or not a mouse */
  private mouse: { x: number; y: number } | null = null;
  private hovered: THREE.Object3D | null = null;
  private pressed: THREE.Object3D | null = null;
  /** Spring per reacting object: k = current extra scale, v = its speed */
  private readonly springs = new Map<THREE.Object3D, { k: number; v: number; amount: number }>();
  private readonly savedScales: [THREE.Object3D, THREE.Vector3][] = [];

  private reactTarget(hit: THREE.Object3D | null): THREE.Object3D | null {
    return (hit?.userData['react'] as THREE.Object3D | undefined) ?? null;
  }

  private updateReactions(dt: number): void {
    // Hover: raycast only when mouse moved or camera moved
    if (this.mouse && !this.dragging) {
      if (
        this.mouseDirty ||
        Math.abs(this.azimuth - this.lastPickAzimuth) > 1e-4 ||
        Math.abs(this.zoom - this.lastPickZoom) > 1e-4 ||
        this.focusTo === 1
      ) {
        this.mouseDirty = false;
        this.lastPickAzimuth = this.azimuth;
        this.lastPickZoom = this.zoom;
        const hit = this.pick(this.mouse.x, this.mouse.y);
        this.hovered = this.reactTarget(hit);
        this.canvas.style.cursor = hit ? 'pointer' : '';
      }
    } else if (this.hovered) {
      this.hovered = null;
    }
    for (const target of [this.hovered, this.pressed]) {
      if (target && !this.springs.has(target)) {
        const owner = this.reactOwner(target);
        this.springs.set(target, { k: 0, v: 0, amount: owner?.userData['amount'] ?? 0.1 });
      }
    }
    this.springs.forEach((s, target) => {
      const goal =
        target === this.pressed
          ? -s.amount * 0.6 * TUNING.scenePress
          : target === this.hovered
            ? s.amount * TUNING.sceneHover
            : 0;
      // A soft spring: it overshoots a little when let go, as a squashed toy does
      const acc = (goal - s.k) * 260 - s.v * 17;
      s.v += acc * dt;
      s.k += s.v * dt;
      if (goal === 0 && Math.abs(s.k) < 1e-4 && Math.abs(s.v) < 1e-3) this.springs.delete(target);
    });
  }

  /** The hit object that names this target (for its strength) */
  private reactOwner(target: THREE.Object3D): THREE.Object3D | undefined {
    for (let i = 0; i < this.clickables.length; i++) {
      if (this.clickables[i].userData['react'] === target) return this.clickables[i];
    }
    for (let i = 0; i < this.staticClickables.length; i++) {
      if (this.staticClickables[i].userData['react'] === target) return this.staticClickables[i];
    }
    return undefined;
  }

  /** Scales the reacting objects for this frame only: their own animations keep their scale */
  private applyReactions(): void {
    if (!this.springs.size) return;
    this.springs.forEach((s, target) => {
      if (!target.parent) return;
      this.savedScales.push([target, target.scale.clone()]);
      // Pressed: squashed down and a bit wider; hovered: simply bigger
      const squash = s.k < 0 ? -s.k : 0;
      target.scale.multiply(
        this.scaleTmp.set(1 + s.k + squash * 1.4, 1 + s.k, 1 + s.k + squash * 1.4),
      );
    });
  }

  private restoreReactions(): void {
    if (!this.savedScales.length) return;
    for (const [target, scale] of this.savedScales) target.scale.copy(scale);
    this.savedScales.length = 0;
  }

  private tap(e: PointerEvent): void {
    const hitObject = this.pick(e.clientX, e.clientY);
    if (!hitObject) return;
    const data = hitObject.userData;
    if (data['kind'] === 'ball') this.callbacks.ball(data['ball']);
    else if (data['kind'] === 'star') this.callbacks.star();
    else if (data['kind'] === 'add') this.callbacks.addBall();
    else if (data['kind'] === 'corner') this.focusCorner(data['corner']);
    else if (data['kind'] === 'cabin') this.callbacks.cabin?.();
    else if (data['kind'] === 'pad') {
      const pad = data['pad'] as number;
      const corner = DECOR_PADS[pad].corner;
      this.focusCorner(corner);
      this.callbacks.pad(pad, CORNERS[corner].key, data['item'] ?? null);
    }
  }

  // ====== Loop ====== //
  private resize(): void {
    this.canvasRect = undefined;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.composer?.setPixelRatio(this.renderer.getPixelRatio());
    this.composer?.setSize(w, h);
    this.snowMatUniforms['scale'].value = this.renderer.domElement.height / 2;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderOnce();
  }

  private zoom = ZOOM_DEFAULT;
  private zoomTarget = ZOOM_DEFAULT;

  /** Zoom in (negative) or out (positive) */
  /** How far the user has zoomed out while the camera is at a corner */
  private zoomOutOfFocus = 0;

  zoomBy(delta: number): void {
    // Zooming out of a corner (or the cabin) is the way back to the whole yard.
    // Not on the first pixel: a pinch trembles, the wheel may tick by accident
    if (this.focusTo === 1) {
      this.zoomOutOfFocus = Math.max(0, this.zoomOutOfFocus + delta);
      if (this.zoomOutOfFocus > 0.08) this.clearFocus();
      return;
    }
    this.zoomTarget = THREE.MathUtils.clamp(this.zoomTarget + delta, 0, 1);
    this.lastInteraction = this.clock.getElapsedTime();
    this.start();
  }

  private placeCamera(): void {
    const z = this.zoom;
    const b = THREE.MathUtils.smoothstep(this.focusBlend, 0, 1);
    // Normal view around the tree, blended with the close view of a corner
    // Close to the corner, from the tree side and a bit above
    const d = lerp(lerp(ZOOM_NEAR.distance, ZOOM_FAR.distance, z), this.focusDist, b);
    const e = lerp(lerp(ZOOM_NEAR.elevation, ZOOM_FAR.elevation, z), this.focusElev, b);
    const ty = lerp(ZOOM_NEAR.target, ZOOM_FAR.target, z);
    const target = this.camTarget.set(0, ty, 0).lerp(this.focusTarget, b);
    this.camera.position.set(
      target.x + Math.sin(this.azimuth) * Math.cos(e) * d,
      target.y + Math.sin(e) * d,
      target.z + Math.cos(this.azimuth) * Math.cos(e) * d,
    );
    // Never inside the tree: push the camera out of its silhouette
    const cam = this.camera.position;
    const minR = treeRadius(cam.y) + 0.9;
    const r = Math.hypot(cam.x, cam.z);
    if (cam.y < TREE_TOP + 0.5 && r < minR) {
      const k = minR / Math.max(r, 1e-3);
      cam.x *= k;
      cam.z *= k;
    }
    this.camera.lookAt(target);
  }

  private lastDrawNow = 0;

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) this.stop();
    else this.start();
  }

  private start(): void {
    if (!this.live || this.running || this.paused || !this.visible || document.hidden) return;
    this.running = true;
    this.clock.getDelta();
    this.perfLast = 0;
    this.perfSince = 0;
    this.perfGaps.length = 0;
    this.perfFastStreak = 0;
    this.lastDrawNow = 0;
    const loop = (now: number) => {
      if (!this.running) return;
      this.frame = requestAnimationFrame(loop);
      // A weak phone: cap at ~30 fps regardless of 60/90/120 Hz display refresh rate
      if (this.halfRate && this.lastDrawNow && now - this.lastDrawNow < 28) return;
      this.lastDrawNow = now;
      if (this.hud) this.renderer.info.reset();
      this.tick();
      this.watchPerf(now);
      this.hud?.frame(now, () => ({
        calls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        quality: this.quality,
      }));
    };
    this.frame = requestAnimationFrame(loop);
  }

  // ====== Adaptive quality ====== //
  private pixelRatio = 1;
  /** Resolution of the bloom relative to the frame */
  private bloomScale = 1;
  private halfRate = false;
  private readonly startSamples: number;
  private perfLast = 0;
  private perfSince = 0;
  private perfWarmupUntil = 0;
  private perfUpgradeAfter = 0;
  private perfLastUpgradeAt = 0;
  private perfLastDowngradeAt = 0;
  private perfUpgradeBackoffMs = 6000;
  private perfFastStreak = 0;
  private readonly perfGaps: number[] = [];

  private setupComposer(samples: number): void {
    this.disposeComposer();
    // Bloom: the frame is drawn into a buffer that keeps colours brighter than
    // white, everything above the threshold is blurred and added on top.
    // Mobile TBDR GPUs pay heavily for 4x MSAA on HalfFloat buffers: use 2x on touch devices.
    const target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples,
    });
    this.renderTarget = target;
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.6, 0.45, 1.0);
    // The glow can be blurred at a lower resolution than the frame (see watchPerf)
    const bloomSize = bloom.setSize.bind(bloom);
    bloom.setSize = (w: number, h: number) =>
      bloomSize(
        Math.max(1, Math.round(w * this.bloomScale)),
        Math.max(1, Math.round(h * this.bloomScale)),
      );
    bloom.strength = this.daylight.bloom;
    bloom.threshold = 1 + (1 - this.daylight.dark) * 0.35;
    this.bloomPass = bloom;
    this.outputPass = new OutputPass();
    this.composer.addPass(bloom);
    this.composer.addPass(this.outputPass);
    for (let i = 0; i < this.halos.length; i++) this.halos[i].layers.set(HIDDEN_LAYER);
  }

  private disposeComposer(): void {
    this.bloomPass?.dispose();
    this.outputPass?.dispose();
    this.composer?.dispose();
    this.composer = undefined;
    this.bloomPass = undefined;
    this.outputPass = undefined;
    this.renderTarget = undefined;
  }

  /**
   * Watches the real frame rate and steps quality along a reversible ladder:
   * downgrades on slow windows (half-res bloom -> drop MSAA -> 30 fps -> flat halo
   * sprites -> lower pixel ratio) and restores steps back up once sustained headroom
   * returns (with hysteresis and exponential backoff against oscillation).
   */
  private watchPerf(now: number): void {
    const gap = now - this.perfLast;
    this.perfLast = now;
    if (gap <= 0 || gap > 1000) return; // paused, or the tab was in the background
    if (!this.perfWarmupUntil) this.perfWarmupUntil = now + 2000;
    if (now < this.perfWarmupUntil) return;
    if (!this.perfSince) this.perfSince = now;
    this.perfGaps.push(gap);
    if (this.perfGaps.length < 10 || now - this.perfSince < 1500) return;
    this.perfGaps.sort((a, b) => a - b);
    const median = this.perfGaps[Math.floor(this.perfGaps.length / 2)];
    this.perfGaps.length = 0;
    this.perfSince = now;

    const slow = this.halfRate ? median > 1000 / 24 : median > 1000 / 45;
    if (slow) {
      this.perfFastStreak = 0;
      if (this.downgradeQuality()) {
        if (this.perfLastUpgradeAt && now - this.perfLastUpgradeAt < 10_000) {
          this.perfUpgradeBackoffMs = Math.min(120_000, this.perfUpgradeBackoffMs * 2);
        }
        this.perfLastDowngradeAt = now;
        this.perfUpgradeAfter = now + this.perfUpgradeBackoffMs;
      }
      return;
    }

    const fast = this.halfRate ? median <= 1000 / 27 : median <= 1000 / 54;
    if (!fast || !this.canUpgradeQuality()) {
      if (!fast) this.perfFastStreak = 0;
      return;
    }
    if (now < this.perfUpgradeAfter) return;
    if (this.perfLastDowngradeAt && now - this.perfLastDowngradeAt > 30_000) {
      this.perfUpgradeBackoffMs = 6000;
    }
    if (++this.perfFastStreak < 2) return;
    this.perfFastStreak = 0;
    if (this.upgradeQuality()) {
      this.perfLastUpgradeAt = now;
      if (!this.canUpgradeQuality()) this.perfUpgradeBackoffMs = 6000;
    }
  }

  private resetSamples(samples: number): void {
    if (!this.composer) return;
    this.renderTarget = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples,
    });
    this.composer.reset(this.renderTarget);
    this.resize();
  }

  private downgradeQuality(): boolean {
    const floor = Math.min(MIN_PIXEL_RATIO, this.startRatio);
    if (this.bloomPass && this.bloomScale === 1) {
      this.bloomScale = 0.5;
      this.resize();
      return true;
    }
    if (this.composer && this.renderTarget && this.renderTarget.samples > 0) {
      this.resetSamples(0);
      return true;
    }
    if (!this.halfRate) {
      this.halfRate = true;
      return true;
    }
    if (this.composer) {
      this.disposeComposer();
      this.bloomScale = 0;
      for (let i = 0; i < this.halos.length; i++) this.halos[i].layers.set(0);
      return true;
    }
    if (this.pixelRatio > floor) {
      this.setPixelRatio(Math.max(floor, this.pixelRatio - 0.25));
      return true;
    }
    return false;
  }

  private canUpgradeQuality(): boolean {
    if (this.pixelRatio < this.startRatio) return true;
    if (this.realLights && !this.composer) return true;
    if (this.halfRate) return true;
    if (this.composer && this.renderTarget && this.renderTarget.samples < this.startSamples) {
      return true;
    }
    return !!(this.bloomPass && this.bloomScale < 1);
  }

  private upgradeQuality(): boolean {
    if (this.pixelRatio < this.startRatio) {
      this.setPixelRatio(Math.min(this.startRatio, this.pixelRatio + 0.25));
      return true;
    }
    if (this.realLights && !this.composer) {
      this.bloomScale = 0.5;
      this.setupComposer(0);
      this.resize();
      return true;
    }
    if (this.halfRate) {
      this.halfRate = false;
      return true;
    }
    if (this.composer && this.renderTarget && this.renderTarget.samples < this.startSamples) {
      this.resetSamples(this.startSamples);
      return true;
    }
    if (this.bloomPass && this.bloomScale < 1) {
      this.bloomScale = 1;
      this.resize();
      return true;
    }
    return false;
  }

  private startRatio = 1;
  private hud?: PerfHud;

  private setPixelRatio(pr: number): void {
    if (pr === this.pixelRatio) return;
    this.pixelRatio = pr;
    this.renderer.setPixelRatio(pr);
    // Point sizes in pixels follow the resolution
    if (this.starMat) this.starMat.uniforms['pixel'].value = pr;
    if (this.glitter)
      (this.glitter.points.material as THREE.ShaderMaterial).uniforms['pixel'].value = pr;
    this.resize();
  }

  /** For the debug panel and screenshots: what the quality watcher has chosen */
  get quality(): {
    pixelRatio: number;
    halfRate: boolean;
    bloomScale: number;
    realLights: boolean;
  } {
    return {
      pixelRatio: this.pixelRatio,
      halfRate: this.halfRate,
      bloomScale: this.bloomScale,
      realLights: this.realLights,
    };
  }

  private stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frame);
  }

  private tick(): void {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.getElapsedTime();

    this.zoom += (this.zoomTarget - this.zoom) * Math.min(1, dt * 8);
    this.focusBlend += (this.focusTo - this.focusBlend) * Math.min(1, dt * 2.5);
    if (this.focusTo === 1 && !this.dragging) {
      // Fly around to the corner along the shortest way
      const diff = Math.atan2(
        Math.sin(this.focusAzimuth - this.azimuth),
        Math.cos(this.focusAzimuth - this.azimuth),
      );
      this.azimuth += diff * Math.min(1, dt * 2.5);
      this.lastInteraction = t;
    } else if (!this.dragging) {
      // Inertia, then a slow auto-rotation when nobody touches the scene
      this.azimuth += this.velocity * dt * 1000;
      this.velocity *= Math.pow(0.04, dt);
      if (t - this.lastInteraction > 3) this.azimuth += dt * 0.12;
    }

    this.updateWeather();
    // The time of day is changing: the sky and the light follow (to the end, even after a pause)
    if (this.daylight !== this.daylightTo) this.updateDaytime();
    const fall = this.weather;
    // Gusts: in a blizzard the wind comes in waves. The flakes move in the shader
    const gust = fall.wind * (0.6 + 0.4 * Math.sin(t * 0.7));
    this.snowMatUniforms['fall'].value += dt * fall.speed;
    this.snowMatUniforms['drift'].value += dt * gust;
    this.snowMatUniforms['time'].value = t;

    this.flicker(t);
    for (const a of this.staticAnimated) a.update(t, dt);
    for (const a of this.animated) a.update(t, dt);
    this.placeCamera();
    this.updateReactions(dt);
    this.applyReactions();
    this.draw();
    this.restoreReactions();
  }

  private renderOnce(): void {
    this.placeCamera();
    this.draw();
  }

  dispose(): void {
    this.disposed = true;
    this.version++;
    this.models.dispose();
    this.disposeComposer();
    this.stop();
    this.observer?.disconnect();
    this.cleanup.forEach((f) => f());
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      mesh.geometry?.dispose();
      const m = mesh.material as THREE.Material | THREE.Material[] | undefined;
      (Array.isArray(m) ? m : m ? [m] : []).forEach((x) => x.dispose());
    });
    this.patternCache.forEach((t) => t.dispose());
    this.renderer.dispose();
  }
}

/**
 * Real lantern lights cost a little on every pixel: weak devices keep the cheap
 * glow sprites. `?light=real` / `?light=simple` in the URL forces the choice.
 * WebGL2 + EXT_color_buffer_float are checked on the renderer's own context.
 */
function realLightsWanted(): boolean {
  const forced = new URLSearchParams(location.search).get('light');
  if (forced === 'real') return true;
  if (forced === 'simple') return false;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  return (navigator.hardwareConcurrency ?? 4) >= 6 && memory >= 4;
}

/** Emergency floor when a weak phone struggles (starting resolution stays 1.5-1.75x) */
const MIN_PIXEL_RATIO = 1.0;

/**
 * Starting resolution. Phones have 2-3x screens; the toon scene with its outlines
 * looks sharp at 1.5x (1.75x on desktop with bloom) and saves mobile fill-rate vs 1.75-3x.
 */
function initialPixelRatio(strong: boolean): number {
  const mobile = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  return Math.min(devicePixelRatio || 1, strong && !mobile ? 1.75 : 1.5);
}

/** Lets the browser draw a frame (the loading screen moves on) */
const nextFrame = (): Promise<void> =>
  new Promise((resolve) => {
    // A hidden tab has no frames: a timer then
    const timer = setTimeout(resolve, 100);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      // After the frame, not before it: the frame shows what has been done so far
      setTimeout(resolve, 0);
    });
  });

export function webglSupported(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}
