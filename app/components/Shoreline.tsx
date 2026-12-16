'use client';

/**
 * Shoreline — an ASCII surf experiment, drawn as a framed art piece, with a
 * beach you can draw on.
 *
 * A bird's-eye surf experiment: ocean at the top of the frame, sand at the
 * bottom. It fills whatever container it is placed in (give that container a
 * size). Every visit opens with a smiley scratched in the sand and one quick
 * swell that runs just past it and drains, leaving the sand clear about 4 s in.
 * After that, regular waves come in close to the sand line without crossing it,
 * and every 20 seconds a full swell runs all the way down, just past the bottom
 * edge, and washes all the sand in the frame clean.
 *
 * The cursor is a small post standing in the water. The water parts around it
 * and characters slide out of its way, then drift back. Dragged through foam,
 * it pushes a crescent of heavier foam ahead of it and leaves an open trail
 * that fills back in. Moved fast, it splashes: characters fly up and land back
 * in the water, or as dark wet dots on dry sand. It never changes a character's
 * colour. A click nudges the characters around it outward.
 *
 * Below the sand line the cursor becomes a driftwood stick: press and drag to
 * scratch ASCII into the sand (- / | \ along the stroke; a click leaves a dot).
 * The sand runs across the whole beach (the nearest <main>, or the element the
 * `beach` prop selects), around the frame too, and opens with a smiley scratched
 * in. Inside the frame the water washes drawings away; outside, they stay until
 * the visitor leaves or reloads the page. Nothing is stored. (Mouse only; off
 * when the visitor prefers reduced motion.)
 *
 * Sound starts muted. SoundToggle (exported at the bottom, placed in the navbar)
 * turns it on for the whole site: a quiet surf rumble on every page, plus each
 * wave's crash while Shoreline is on screen.
 *
 * Everything is procedural: noise-driven foam on a <canvas> character grid, and
 * Web Audio surf synthesized from filtered noise (no assets, no dependencies).
 */

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

/* ───────────────────────────── Look ───────────────────────────── */

// index = cell class: 1 deep water · 2 lace · 3 foam · 4 spray
const CLASS_COLORS = ['', '#2E5672', '#7DB4CE', '#F2FBFF', '#A6D3E8'];
const RAMPS = ['', ' .-~~≈', ' .·:°o~oO', ' .·:oO0@@', ' .°o'];
const FOAM_GLOW = 'rgba(170, 225, 255, 0.45)';
const FONT_STACK = 'ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace'; // glyphs on the canvas

const CELL_W = 7.2; // CSS px per character column (grid density)
const MAX_COLS = 240; // on very wide screens, characters grow instead of the grid
const CELL_ASPECT = 2; // row height ÷ column width
const FPS = 30; // stepped, slightly analog motion; also keeps CPU low

/* ──────────────────────────── Rhythm ──────────────────────────── */
// A full swell every 20 s washes all the sand in the frame; regular waves come in
// between, close to the sand line but never onto the sand. Their sizes, gaps and
// reach are drawn uniformly from [min, max], so the sea never quite repeats.

const SWELL_EVERY = 20; // s from the opening swell to the first full swell, and between full swells
const LAP = {
  size: [0.4, 0.7], // 0 = tiny lap, 1 = biggest wave
  gap: [6, 8.5], // s until the next one (+ a little after bigger ones)
  shy: [0.02, 0.1], // how far short of the sand line it aims (fraction of the height)
} as const;
// The opening swell: rises from the resting sea, runs just past the smiley, pauses, drains.
const INTRO = { up: 3, pause: 0.5, down: 4.5 }; // s

const REST = 0.17; // resting waterline, fraction of viewport height
// How far past the bottom edge a wave front may run, as a share of its white roll
// band: only just past it, so waves turn back soon. Full swells always run at
// least 2% of the height past it, so they cover all the sand.
const EDGE_OVERSHOOT = 0.1;

/* ───────────────────────────── Wake ───────────────────────────── */
// The cursor as a post standing in the water (see Wake below).

const WAKE = {
  radius: 20, // CSS px: the post's footprint
  foamRefill: 4.5, // s: the trail through the foam closes back up
  heap: 0.35, // how much heavier bulldozed foam's characters get (same ramp, same colour)
  shoveRelax: 2.2, // s: shoved characters drift back
  shoveMax: 3, // cells: the furthest a character is shoved
  pokeShove: 1.2, // cells: how far a click nudges the characters at its rim outward
  settle: 18, // s without stirring before the water counts as calm and the wake sleeps
} as const;

/* ─────────────────────────── Helpers ──────────────────────────── */

type Range = readonly [number, number];

const TAU = Math.PI * 2;
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeOutCubic = (x: number) => 1 - (1 - x) ** 3;
const easeInOutSine = (x: number) => -(Math.cos(Math.PI * x) - 1) / 2;

/** Compress values approaching `cap` so the swash slows and bunches up instead of being cut flat. */
const softCap = (x: number, cap: number) => {
  const knee = 0.1;
  const s = cap - knee;
  return x <= s ? x : s + knee * Math.tanh((x - s) / knee);
};

function mulberry32(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const uniform = (rand: () => number, [a, b]: Range) => a + (b - a) * rand();

/** Stateless integer hash → [0, 1). Used for stable per-cell randomness. */
function hash3(x: number, y: number, z: number) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Classic 2D Perlin gradient noise, roughly in [-1, 1]. */
class Perlin {
  private p = new Uint8Array(512);
  private gx = new Float32Array(256);
  private gy = new Float32Array(256);

  constructor(rand: () => number) {
    const perm = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [perm[i], perm[j]] = [perm[j], perm[i]];
    }
    for (let i = 0; i < 512; i++) this.p[i] = perm[i & 255];
    for (let i = 0; i < 256; i++) {
      const a = rand() * TAU;
      this.gx[i] = Math.cos(a);
      this.gy[i] = Math.sin(a);
    }
  }

  noise(x: number, y: number) {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const xf = x - x0;
    const yf = y - y0;
    const xi = x0 & 255;
    const yi = y0 & 255;
    const { p, gx, gy } = this;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const a = p[xi] + yi;
    const b = p[xi + 1] + yi;
    const h00 = p[a];
    const h01 = p[a + 1];
    const h10 = p[b];
    const h11 = p[b + 1];
    const n00 = gx[h00] * xf + gy[h00] * yf;
    const n10 = gx[h10] * (xf - 1) + gy[h10] * yf;
    const n01 = gx[h01] * xf + gy[h01] * (yf - 1);
    const n11 = gx[h11] * (xf - 1) + gy[h11] * (yf - 1);
    const x1 = n00 + u * (n10 - n00);
    const x2 = n01 + u * (n11 - n01);
    return (x1 + v * (x2 - x1)) * 1.414;
  }
}

/**
 * Tileable cellular (Worley) noise with slowly drifting feature points.
 * F2 − F1 is small on cell borders → the lace web of seafoam.
 * F1 is small at cell centres → bubble holes inside dense foam.
 */
class Worley {
  f1 = 0;
  f2 = 0;
  private readonly n = 48;
  private bx: Float32Array;
  private by: Float32Array;
  private ph: Float32Array;
  private sp: Float32Array;
  private px: Float32Array;
  private py: Float32Array;

  constructor(private readonly scale: number, rand: () => number) {
    const size = this.n * this.n;
    this.bx = new Float32Array(size);
    this.by = new Float32Array(size);
    this.ph = new Float32Array(size);
    this.sp = new Float32Array(size);
    this.px = new Float32Array(size);
    this.py = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      this.bx[i] = 0.2 + 0.6 * rand();
      this.by[i] = 0.2 + 0.6 * rand();
      this.ph[i] = rand() * TAU;
      this.sp[i] = 0.2 + 0.5 * rand();
    }
  }

  update(t: number) {
    for (let i = 0; i < this.px.length; i++) {
      const a = t * this.sp[i] + this.ph[i];
      this.px[i] = this.bx[i] + 0.2 * Math.sin(a);
      this.py[i] = this.by[i] + 0.2 * Math.cos(a * 0.8 + 1.3);
    }
  }

  eval(x: number, y: number) {
    const xs = x / this.scale;
    const ys = y / this.scale;
    const cx = Math.floor(xs);
    const cy = Math.floor(ys);
    const n = this.n;
    let d1 = 9;
    let d2 = 9;
    for (let oy = -1; oy <= 1; oy++) {
      const iy = cy + oy;
      const my = ((iy % n) + n) % n;
      for (let ox = -1; ox <= 1; ox++) {
        const ix = cx + ox;
        const k = my * n + (((ix % n) + n) % n);
        const dx = xs - (ix + this.px[k]);
        const dy = ys - (iy + this.py[k]);
        const d = dx * dx + dy * dy;
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    this.f1 = Math.sqrt(d1);
    this.f2 = Math.sqrt(d2);
  }
}

/* ──────────────────────────── Wake ────────────────────────────── */
/*
 * The cursor is a small post standing in the water. Water can't be squeezed,
 * so whatever the post pushes has to go somewhere. Simulated on a square grid
 * one column wide and half a row tall, so circles stay round.
 *
 *  · Flow: the water parts around the post and closes in behind it (ideal flow
 *    around a cylinder, the slow limit with no surface waves). It's measured
 *    relative to the swash, so a still cursor in running water is a rock in a
 *    stream.
 *  · Shove: how far that flow has pushed the water near the post, carried along
 *    by the swash. Glyphs are drawn shifted by it, so characters slide aside
 *    and drift back.
 *  · Foam: bulldozed off the post into a crescent of denser foam, which leaves
 *    an open trail with ridged edges that slowly refills. It rides the swash.
 *
 * It only moves characters and thins or thickens them; it never changes what
 * kind (or colour) they are. Sleeps, costing nothing, once the water has
 * settled and nothing stirs it.
 */

class Wake {
  readonly W: number;
  readonly H: number;
  // Per sim cell
  private wet: Uint8Array;
  private bgV: Float32Array; // swash current (y, sim units/s)
  private rho: Float32Array; // foam concentration (1 = undisturbed)
  private rhoB: Float32Array;
  private xiX: Float32Array; // shove (sim units)
  private xiY: Float32Array;
  private xiXB: Float32Array;
  private xiYB: Float32Array;
  // Per glyph cell, read by Surf.shade
  readonly cellRho: Float32Array;
  readonly cellXiX: Float32Array; // shove, in columns
  readonly cellXiY: Float32Array; // shove, in rows

  private readonly R: number; // post radius, sim units
  private readonly unit: number; // CSS px per sim unit

  // The post follows the pointer with a little lag, so uneven input still moves smoothly.
  private on = false;
  private tx = 0;
  private ty = 0;
  private qx = 0;
  private qy = 0;
  private pqx = 0;
  private pqy = 0;
  private inWater = false;
  private relX = 0; // post velocity relative to the water
  private relY = 0;
  private pokes: { x: number; y: number }[] = [];
  private quiet = 0;
  private asleep = true;
  private jEnd = 0; // rows below this are sand everywhere, so the passes can stop there

  constructor(readonly cols: number, readonly rows: number, pxPerCol: number) {
    this.W = cols;
    this.H = rows * CELL_ASPECT;
    const n = this.W * this.H;
    const f = () => new Float32Array(n);
    this.wet = new Uint8Array(n);
    this.bgV = f();
    this.rho = f().fill(1);
    this.rhoB = f();
    this.xiX = f();
    this.xiY = f();
    this.xiXB = f();
    this.xiYB = f();
    const nc = cols * rows;
    this.cellRho = new Float32Array(nc).fill(1);
    this.cellXiX = new Float32Array(nc);
    this.cellXiY = new Float32Array(nc);
    this.unit = pxPerCol;
    this.R = WAKE.radius / pxPerCol;
  }

  /** Pointer position in CSS px, or null when it leaves the page. */
  setPointer(x: number | null, y = 0) {
    if (x === null) {
      this.on = false;
      return;
    }
    this.tx = x / this.unit;
    this.ty = y / this.unit;
    if (!this.on) {
      this.qx = this.pqx = this.tx;
      this.qy = this.pqy = this.ty;
    }
    this.on = true;
  }

  /** A click at (x, y) CSS px: a fingertip poked into the water. */
  poke(x: number, y: number) {
    this.pokes.push({ x: x / this.unit, y: y / this.unit });
  }

  /** The post (CSS px) and its velocity through the water (CSS px/s), for the splash. */
  get motion() {
    const u = this.unit;
    return { inWater: this.on && this.inWater, x: this.qx * u, y: this.qy * u, vx: this.relX * u, vy: this.relY * u };
  }

  /** Lift the foam out of a disc (CSS px): it has splashed up. */
  scoop(x: number, y: number, r: number) {
    if (this.asleep) return;
    const { W, H, wet, rho, unit } = this;
    const cx = x / unit;
    const cy = y / unit;
    const rr = r / unit;
    for (let j = Math.max(0, Math.floor(cy - rr)); j <= Math.min(H - 1, Math.ceil(cy + rr)); j++) {
      for (let i = Math.max(0, Math.floor(cx - rr)); i <= Math.min(W - 1, Math.ceil(cx + rr)); i++) {
        const k = j * W + i;
        if (wet[k]) rho[k] *= smooth(rr * 0.6, rr, Math.hypot(i + 0.5 - cx, j + 0.5 - cy));
      }
    }
  }

  /** Splashed foam landing back on the water at (x, y) CSS px. */
  addFoam(x: number, y: number, amount: number) {
    if (!this.asleep) this.splat(this.rho, x / this.unit - 0.5, y / this.unit - 0.5, amount);
  }

  /** The post in glyph cells (x in columns, y in rows), for cutting its hole. */
  get post() {
    return { on: this.on, x: this.qx, y: this.qy / CELL_ASPECT, r: this.R };
  }

  step(dt: number, E: Float32Array, vE: Float32Array, rs: number) {
    // The post eases toward the pointer; what matters is its speed through the water.
    this.pqx = this.qx;
    this.pqy = this.qy;
    if (this.on) {
      const a = 1 - Math.exp(-dt / 0.012);
      this.qx += (this.tx - this.qx) * a;
      this.qy += (this.ty - this.qy) * a;
    }
    const ux = (this.qx - this.pqx) / dt;
    const uy = (this.qy - this.pqy) / dt;
    let flow = 0;
    let inWater = false;
    const ix = Math.floor(this.qx);
    if (this.on && ix >= 0 && ix < this.W && this.qy >= 0 && this.qy < this.H) {
      const dist = E[ix] * CELL_ASPECT - this.qy;
      if (dist > 0) {
        inWater = true;
        flow = vE[ix] * CELL_ASPECT * Math.exp(-dist / (8 * rs * CELL_ASPECT)); // same current that carries the foam
      }
    }
    this.relX = ux;
    this.relY = uy - flow;
    this.inWater = inWater;
    const stirring = inWater && Math.hypot(this.relX, this.relY) * this.unit > 2;
    if (stirring || this.pokes.length > 0) {
      this.quiet = 0;
      this.asleep = false;
    } else this.quiet += dt;
    if (this.asleep) return;
    if (this.quiet > WAKE.settle) {
      this.sleep();
      return;
    }

    this.depth(E, vE, rs);

    if (inWater) {
      // Follow the post's path in short hops, so a quick flick still clears a continuous trail.
      const hop = Math.hypot(this.qx - this.pqx, this.qy - this.pqy);
      const n = Math.max(1, Math.ceil(hop / (0.4 * this.R)));
      for (let s = 1; s <= n; s++) {
        const qx = lerp(this.pqx, this.qx, s / n);
        const qy = lerp(this.pqy, this.qy, s / n);
        this.flowAround(qx, qy, dt / n);
        this.plow(qx, qy, this.R);
      }
    }
    for (const p of this.pokes) this.prod(p.x, p.y);
    this.pokes.length = 0;

    this.advect(dt);
    this.toCells();
  }

  private sleep() {
    this.wet.fill(0);
    this.rho.fill(1);
    this.xiX.fill(0);
    this.xiY.fill(0);
    this.cellRho.fill(1);
    this.cellXiX.fill(0);
    this.cellXiY.fill(0);
    this.asleep = true;
    this.quiet = 0;
  }

  /** Which cells are water, and the swash current in them. */
  private depth(E: Float32Array, vE: Float32Array, rs: number) {
    const { W, H, wet, bgV, rho, xiX, xiY } = this;
    let reach = 0;
    for (let i = 0; i < W; i++) {
      const ey = E[i] * CELL_ASPECT;
      const flow = vE[i] * CELL_ASPECT;
      if (ey > reach) reach = ey;
      for (let j = 0; j < H; j++) {
        const k = j * W + i;
        const dist = ey - (j + 0.5);
        if (dist <= 0) {
          wet[k] = 0;
          rho[k] = 1;
          xiX[k] = 0;
          xiY[k] = 0;
          continue;
        }
        if (!wet[k]) {
          xiX[k] = 0;
          xiY[k] = 0;
        }
        wet[k] = 1;
        bgV[k] = flow * Math.exp(-dist / (8 * rs * CELL_ASPECT));
      }
    }
    this.jEnd = Math.min(H, Math.ceil(reach) + 4);
  }

  /**
   * Water parting around the post and closing in behind it: ideal flow past a
   * cylinder moving at U through the water, u = (R/r)²·(2(U·r̂)r̂ − U). It pushes
   * the water ahead forward, slides it back along the sides, and leaves it
   * nudged slightly forward once the post has passed.
   */
  private flowAround(qx: number, qy: number, ds: number) {
    const { W, H, wet, xiX, xiY, R, relX, relY } = this;
    const reach = R * 5;
    const R2 = R * R;
    for (let j = Math.max(0, Math.floor(qy - reach)); j <= Math.min(H - 1, Math.ceil(qy + reach)); j++) {
      for (let i = Math.max(0, Math.floor(qx - reach)); i <= Math.min(W - 1, Math.ceil(qx + reach)); i++) {
        const k = j * W + i;
        if (!wet[k]) continue;
        const dx = i + 0.5 - qx;
        const dy = j + 0.5 - qy;
        const r2 = dx * dx + dy * dy;
        const r = Math.sqrt(r2);
        if (r < R * 0.8 || r > reach) continue;
        // inside the post the water just moves with it; that isn't shoving. Fade out at the edge of reach.
        const m = smooth(R * 0.8, R + 1.5, r) * (1 - smooth(R * 4, reach, r));
        const f = (R2 / r2) * m * ds;
        const along = (2 * (relX * dx + relY * dy)) / r2;
        xiX[k] += f * (along * dx - relX);
        xiY[k] += f * (along * dy - relY);
      }
    }
  }

  /** A click: the foam is pushed out of a small dent and the characters around it nudged outward. */
  private prod(qx: number, qy: number) {
    const { W, H, wet, xiX, xiY, R } = this;
    const reach = R * 4.5;
    for (let j = Math.max(0, Math.floor(qy - reach)); j <= Math.min(H - 1, Math.ceil(qy + reach)); j++) {
      for (let i = Math.max(0, Math.floor(qx - reach)); i <= Math.min(W - 1, Math.ceil(qx + reach)); i++) {
        const k = j * W + i;
        if (!wet[k]) continue;
        const dx = i + 0.5 - qx;
        const dy = j + 0.5 - qy;
        const r = Math.hypot(dx, dy);
        if (r < 1e-3 || r > reach) continue;
        const push = (WAKE.pokeShove * R) / Math.max(r, R) * (1 - smooth(R * 3, reach, r));
        xiX[k] += (push * dx) / r;
        xiY[k] += (push * dy) / r;
      }
    }
    this.plow(qx, qy, R * 0.9);
  }

  /** Foam can't be inside the post: bulldoze it straight out to the rim (none is lost). */
  private plow(qx: number, qy: number, R: number) {
    const { W, H, rho, wet } = this;
    const reach = R + 1;
    const sp = Math.hypot(this.relX, this.relY) || 1;
    for (let j = Math.max(0, Math.floor(qy - reach)); j <= Math.min(H - 1, Math.ceil(qy + reach)); j++) {
      for (let i = Math.max(0, Math.floor(qx - reach)); i <= Math.min(W - 1, Math.ceil(qx + reach)); i++) {
        const k = j * W + i;
        if (!wet[k]) continue;
        const dx = i + 0.5 - qx;
        const dy = j + 0.5 - qy;
        const d = Math.hypot(dx, dy);
        const take = rho[k] * (1 - smooth(R - 0.6, R + 0.3, d));
        if (take < 1e-4) continue;
        rho[k] -= take;
        const nx = d > 1e-3 ? dx / d : this.relX / sp;
        const ny = d > 1e-3 ? dy / d : this.relY / sp;
        this.splat(rho, qx + nx * (R + 0.7) - 0.5, qy + ny * (R + 0.7) - 0.5, take);
      }
    }
  }

  private splat(field: Float32Array, x: number, y: number, amount: number) {
    const { W, H, wet } = this;
    const i = Math.floor(x);
    const j = Math.floor(y);
    const fx = x - i;
    const fy = y - j;
    const put = (ii: number, jj: number, w: number) => {
      if (ii < 0 || jj < 0 || ii >= W || jj >= H) return;
      const k = jj * W + ii;
      if (wet[k]) field[k] += amount * w; // foam pushed up onto the sand just bursts
    };
    put(i, j, (1 - fx) * (1 - fy));
    put(i + 1, j, fx * (1 - fy));
    put(i, j + 1, (1 - fx) * fy);
    put(i + 1, j + 1, fx * fy);
  }

  /** Bilinear sample of a column at row y (the swash only moves things up and down). */
  private sampleY(field: Float32Array, i: number, y: number) {
    const { W, H } = this;
    if (y < 0) y = 0;
    else if (y > H - 1.001) y = H - 1.001;
    const j = y | 0;
    const k = j * W + i;
    return field[k] + (field[k + W] - field[k]) * (y - j);
  }

  /** Foam and shove ride the swash; the trail refills and shoved water drifts back. */
  private advect(dt: number) {
    const { W, H, wet, bgV, jEnd, rho, rhoB, xiX, xiY, xiXB, xiYB } = this;
    const refill = 1 - Math.exp(-dt / WAKE.foamRefill);
    const keep = Math.exp(-dt / WAKE.shoveRelax);
    const max = WAKE.shoveMax;
    // The advancing edge carries its own foam: extend the last wet value a few cells onto the sand,
    // so sampling across the waterline doesn't mix in untouched foam.
    for (let i = 0; i < W; i++) {
      for (let j = 1; j < jEnd; j++) {
        const k = j * W + i;
        if (!wet[k] && wet[k - W]) {
          const last = rho[k - W];
          for (let e = 0; e < 3 && j + e < H; e++) rho[k + e * W] = last;
          break;
        }
      }
    }
    for (let j = 0; j < jEnd; j++) {
      for (let i = 0; i < W; i++) {
        const k = j * W + i;
        if (!wet[k]) {
          rhoB[k] = 1;
          xiXB[k] = 0;
          xiYB[k] = 0;
          continue;
        }
        const y = j - bgV[k] * dt;
        const r = this.sampleY(rho, i, y);
        rhoB[k] = r + (1 - r) * refill;
        let x = this.sampleY(xiX, i, y) * keep;
        let z = this.sampleY(xiY, i, y) * keep;
        const l = Math.hypot(x, z);
        if (l > max) {
          x *= max / l;
          z *= max / l;
        }
        xiXB[k] = x;
        xiYB[k] = z;
      }
    }
    // Write back; a little spreading softens the trail from its sides.
    const kap = Math.min(0.2, 0.7 * dt);
    for (let j = 0; j < jEnd; j++) {
      for (let i = 0; i < W; i++) {
        const k = j * W + i;
        xiX[k] = xiXB[k];
        xiY[k] = xiYB[k];
        if (!wet[k]) {
          rho[k] = 1;
          continue;
        }
        const c = rhoB[k];
        if (i === 0 || j === 0 || i === W - 1 || j === H - 1) {
          rho[k] = c;
          continue;
        }
        const l = wet[k - 1] ? rhoB[k - 1] : c;
        const r = wet[k + 1] ? rhoB[k + 1] : c;
        const up = wet[k - W] ? rhoB[k - W] : c;
        const dn = wet[k + W] ? rhoB[k + W] : c;
        const x = c + kap * (l + r + up + dn - 4 * c);
        rho[k] = x < 0 ? 0 : x > 3 ? 3 : x;
      }
    }
  }

  private toCells() {
    const { W, cols, rows, rho, xiX, xiY, cellRho, cellXiX, cellXiY } = this;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const k0 = r * CELL_ASPECT * W + c;
        const k1 = k0 + W;
        cellRho[i] = 0.5 * (rho[k0] + rho[k1]);
        cellXiX[i] = 0.5 * (xiX[k0] + xiX[k1]);
        cellXiY[i] = (0.5 * (xiY[k0] + xiY[k1])) / CELL_ASPECT;
      }
    }
  }
}

/* ─────────────────────────── Simulation ───────────────────────── */

type Wave = {
  t0: number;
  size: number;
  full: boolean; // runs past the bottom edge everywhere
  start: number; // fraction of height where it breaks
  reach: number; // fraction of height it runs up to (before shape)
  up: number; // seconds: run-up
  hold: number; // seconds: slack at max reach
  down: number; // seconds: backwash
  shape: Float32Array; // per column: scalloped edge + tongues that run further
  thick: Float32Array; // per column: foam thickness multiplier (0.45 – 2)
  pan: number; // stereo position of the biggest tongue
  wobble: number;
  rollW: number; // rows of dense foam behind the front
  fizz: number;
  deposit: number;
  front: Float32Array; // current front row per column
  strength: number;
  rollScale: number;
  stop: { c0: number; c1: number; y: number } | null; // opening swell: turns back soon after covering this
  turnAt: number; // when it turns back early (−1: not yet)
  from: Float32Array | null; // the front where it turned
};

type WaveEvent = { size: number; pan: number; up: number; hold: number; down: number };

class Surf {
  t = 0;
  readonly glyph: Uint8Array;
  readonly offX: Float32Array; // sub-cell shove per glyph, in cells
  readonly offY: Float32Array;
  readonly wake: Wake;
  onWave: ((e: WaveEvent) => void) | null = null;

  private waves: Wave[] = [];
  private F: Float32Array; // foam memory (advected with the water)
  private D: Float32Array; // foam the rolls deposit this frame, merged into F after shading
  private Fb: Float32Array;
  readonly E: Float32Array; // waterline row per column
  private prevE: Float32Array;
  private vE: Float32Array; // waterline speed (rows/s, + = running up the beach)
  private rest: Float32Array;
  private sprayD: Float32Array;
  private thickCol: Float32Array; // foam thickness along the current waterline
  private ebb: Float32Array; // how fast the water is draining here (0 still or running up … 1 full backwash)
  private rand: () => number;
  private noise: Perlin;
  private laceA: Worley;
  private laceB: Worley;
  private bubbles: Worley;
  private nextLap = 0;
  private nextSwell = SWELL_EVERY;
  lapLimit = Infinity; // laps stop short of this (fraction of the height): the sand line
  introStop: { c0: number; c1: number; y: number } | null = null; // the opening swell runs just past this (columns c0…c1, fraction of the height)
  private introAt = -1;
  private laceExt = 12; // rows of lace behind the waterline, follows recent wave size
  private rs: number; // row scale vs. a 62-row reference screen

  constructor(readonly cols: number, readonly rows: number, seed: number, pxPerCol: number) {
    const n = cols * rows;
    this.glyph = new Uint8Array(n);
    this.offX = new Float32Array(n);
    this.offY = new Float32Array(n);
    this.wake = new Wake(cols, rows, pxPerCol);
    this.F = new Float32Array(n);
    this.Fb = new Float32Array(n);
    this.D = new Float32Array(n);
    this.E = new Float32Array(cols).fill(REST * rows);
    this.prevE = new Float32Array(cols).fill(REST * rows);
    this.vE = new Float32Array(cols);
    this.rest = new Float32Array(cols);
    this.sprayD = new Float32Array(cols);
    this.thickCol = new Float32Array(cols).fill(1);
    this.ebb = new Float32Array(cols);
    this.rand = mulberry32(seed);
    this.noise = new Perlin(this.rand);
    this.laceA = new Worley(4.6, this.rand);
    this.laceB = new Worley(2.5, this.rand);
    this.bubbles = new Worley(1.8, this.rand);
    this.rs = rows / 62;
  }

  /** Calm sea, then one big swell rolls in from the top: the first thing a visitor sees. */
  introSwell(delay: number) {
    this.nextLap = Infinity;
    this.introAt = this.t + delay;
    this.nextSwell = this.introAt + SWELL_EVERY;
  }

  /** Run the sea for a few seconds without drawing so the page opens mid-wave. */
  prewarm(seconds: number) {
    const dt = 1 / FPS;
    for (let s = 0; s < seconds; s += dt) this.step(dt);
    this.nextLap = Math.min(this.nextLap, this.t + 1.5);
  }

  /** intro: the opening swell, rolling in from the top (just past introStop, if set). full: a swell that runs past the bottom edge everywhere. */
  private spawn(size: number, kind: 'intro' | 'full' | 'lap' = 'lap'): Wave {
    const intro = kind === 'intro';
    const full = kind !== 'lap';
    const stop = intro ? this.introStop : null; // a gentler, even edge that stops just past it
    const r = this.rand;
    const { cols } = this;
    // Scalloped edge: three gentle sine lobes
    const lobes = [1.0, 2.6, 5.2].map((f, k) => ({
      f: f * (0.8 + 0.5 * r()),
      a: [0.022, 0.02, 0.009][k] * (0.6 + 0.9 * size) * (stop ? 0.4 : 1),
      p: r() * TAU,
    }));
    // Tongues: 1–3 places where the swash runs further down the beach
    const count = stop ? 0 : intro ? 2 : 1 + (r() < 0.55 ? 1 : 0) + (r() < 0.25 ? 1 : 0);
    const tongues = Array.from({ length: count }, () => ({
      x: 0.08 + 0.84 * r(),
      w: 0.05 + 0.1 * r(),
      a: (0.03 + 0.12 * r()) * (0.4 + 0.6 * size),
    }));
    // Foam thickness along the shore: broad, smooth bands (not noise), heavier on the tongues
    const f1 = 0.7 + 1.1 * r();
    const f2 = 2 + 1.5 * r();
    const p1 = r() * TAU;
    const p2 = r() * TAU;
    const shape = new Float32Array(cols);
    const thick = new Float32Array(cols);
    let panW = 0;
    let panX = 0;
    for (let c = 0; c < cols; c++) {
      const x = (c + 0.5) / cols;
      let edge = 0;
      for (const l of lobes) edge += l.a * Math.sin(TAU * l.f * x + l.p);
      let tg = 0;
      for (const t of tongues) {
        const dx = x - t.x;
        tg += t.a * Math.exp(-(dx * dx) / (2 * t.w * t.w));
      }
      shape[c] = edge + tg;
      const band = 0.65 * Math.sin(TAU * f1 * x + p1) + 0.35 * Math.sin(TAU * f2 * x + p2);
      thick[c] = Math.max(0.45, Math.min(2, 1 + 0.5 * band + 6 * tg));
      panW += tg;
      panX += tg * x;
    }
    const pan = panW > 0 ? Math.max(-0.8, Math.min(0.8, (panX / panW - 0.5) * 1.4)) : 0;
    let reach = full ? 1.15 : this.lapLimit < 1 ? this.lapLimit - uniform(r, LAP.shy) : REST + 0.09 + 0.66 * size;
    if (stop) {
      // just past the stop all along it, wherever the edge's shape dips (+0.07 for its wobble)
      let low = Infinity;
      for (let c = stop.c0; c <= stop.c1; c++) low = Math.min(low, shape[c]);
      reach = stop.y - low + 0.07;
    }
    const w: Wave = {
      t0: this.t,
      size,
      start: intro && !stop ? -0.06 : REST - 0.05 - 0.08 * size,
      reach,
      up: stop ? INTRO.up : intro ? 6.8 : full ? 5.5 : 3.2 + 2.8 * size,
      hold: full ? 0.6 : 0.5 + 0.6 * size,
      down: stop ? INTRO.down : full ? 4.8 : 4.2 + 3.2 * size,
      full,
      shape,
      thick,
      pan,
      wobble: r() * 100,
      rollW: (2.6 + 6.5 * size) * this.rs,
      fizz: 0.7 + 0.9 * size,
      deposit: 0.85 + 0.15 * size,
      front: new Float32Array(cols),
      strength: 1,
      rollScale: 1,
      stop,
      turnAt: -1,
      from: null,
    };
    this.waves.push(w);
    return w;
  }

  private updateFront(w: Wave) {
    const { cols, rows, noise, t } = this;
    if (w.turnAt >= 0 && t >= w.turnAt && !w.from) {
      // turning back early: a brief slack where it got to, then the backwash
      w.from = Float32Array.from(w.front);
      w.up = t - w.t0;
      w.hold = 0.25;
    }
    const age = t - w.t0;
    const { up, hold, down } = w;
    let phase: 0 | 1 | 2;
    let e: number;
    if (age < up) {
      phase = 0;
      e = easeOutCubic(age / up);
      w.strength = smooth(0, 0.9, age);
      w.rollScale = 0.5 + 0.5 * smooth(0, 1.1, age);
    } else if (age < up + hold) {
      phase = 1;
      e = (age - up) / hold;
      w.strength = 1 - 0.25 * e;
      w.rollScale = 1 - 0.25 * e;
    } else {
      phase = 2;
      e = easeInOutSine(clamp01((age - up - hold) / down));
      w.strength = 0.75 * (1 - e) ** 1.5;
      w.rollScale = 0.45 + 0.3 * (1 - e);
    }
    for (let c = 0; c < cols; c++) {
      const shape = w.shape[c] + 0.035 * noise.noise(c * 0.021, w.wobble + age * 0.04);
      // The front may run slightly past the bottom edge, but no further than part of
      // its white roll, so the foam always shows on screen. Laps stop short of the sand.
      const edgeCap = 1 + (EDGE_OVERSHOOT * w.rollW * w.thick[c]) / rows;
      const cap = w.stop ? w.stop.y + 0.1 : w.full ? Math.max(1.02, edgeCap) : Math.min(edgeCap, this.lapLimit);
      const reach = softCap(w.reach + shape, cap);
      const top = w.from ? w.from[c] / rows : reach;
      let pos: number;
      if (phase === 0) pos = lerp(Math.min(w.start + 0.4 * shape, reach), reach, e);
      else if (phase === 1) pos = top;
      else pos = lerp(top, this.rest[c] / rows - 0.05, e);
      w.front[c] = pos * rows;
    }
    // Once the opening swell has covered its stop all along, it pauses briefly and turns back.
    if (phase === 0 && w.stop && w.turnAt < 0) {
      const { c0, c1, y } = w.stop;
      let covered = true;
      for (let c = c0; c <= c1 && covered; c++) covered = w.front[c] >= y * rows;
      if (covered) w.turnAt = t + INTRO.pause - 0.25; // then 0.25 s slack
    }
  }

  step(dt: number) {
    const { cols, rows, rs, noise, F, E, prevE, vE } = this;
    this.t += dt;
    const t = this.t;

    this.laceA.update(t);
    this.laceB.update(t);
    this.bubbles.update(t);

    let spawned: Wave | null = null;
    if (this.introAt >= 0 && t >= this.introAt) {
      this.introAt = -1;
      spawned = this.spawn(1, 'intro');
    } else if (t >= this.nextSwell) {
      this.nextSwell += SWELL_EVERY;
      spawned = this.spawn(1, 'full');
    } else if (t >= this.nextLap && this.nextSwell - t > 4) {
      const size = uniform(this.rand, LAP.size);
      spawned = this.spawn(size);
      this.nextLap = t + uniform(this.rand, LAP.gap) + size * 1.5;
    }
    if (spawned?.full) this.nextLap = t + spawned.up + spawned.hold + 2; // a lap once the swell has drained
    if (spawned) {
      const { size, pan, up, hold, down } = spawned;
      this.onWave?.({ size, pan, up, hold, down });
    }

    for (let c = 0; c < cols; c++) {
      this.rest[c] = (REST + 0.015 * noise.noise(c * 0.02 + 50, t * 0.02)) * rows;
    }
    this.waves = this.waves.filter((w) => t - w.t0 < w.up + w.hold + w.down);
    let biggest = 0;
    for (const w of this.waves) {
      this.updateFront(w);
      if (w.size > biggest) biggest = w.size;
    }
    const targetExt = (12 + 20 * biggest) * rs;
    this.laceExt += (targetExt - this.laceExt) * (1 - Math.exp(-dt / 2.5));

    // Waterline = furthest reach of any wave (or the resting sea).
    const thickBlend = 1 - Math.exp(-dt / 1.5);
    for (let c = 0; c < cols; c++) {
      let e = this.rest[c];
      let edge: Wave | null = null;
      for (const w of this.waves) {
        if (w.front[c] > e) {
          e = w.front[c];
          edge = w;
        }
      }
      const thickTarget = edge ? lerp(1, edge.thick[c], clamp01(edge.strength * 1.5)) : 1;
      this.thickCol[c] += (thickTarget - this.thickCol[c]) * thickBlend;
      E[c] = e;
      vE[c] = (e - prevE[c]) / Math.max(dt, 1e-3);
      prevE[c] = e;
      const adv = clamp01(vE[c] / (5 * rs));
      this.sprayD[c] = adv > 0.02 ? (0.5 + 2.6 * adv) * rs : 0; // spray only while running up
      const ebbTarget = clamp01(-vE[c] / (6 * rs));
      this.ebb[c] += (ebbTarget - this.ebb[c]) * (1 - Math.exp(-dt / 0.35));
    }

    this.wake.step(dt, E, vE, rs);

    // Foam rides the swash up and drains with the backwash. Anything left on the
    // sand dissolves within a fraction of a second, so the beach stays clean.
    const keepWater = Math.exp(-dt / 5.5);
    const keepSand = Math.exp(-dt / 0.3);
    const Fb = this.Fb;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const d = E[c] - r;
        if (d > 0) {
          const v = vE[c] * Math.exp(-d / (8 * rs));
          let src = r - v * dt;
          if (src < 0) src = 0;
          else if (src > rows - 1.001) src = rows - 1.001;
          const r0 = src | 0;
          const fr = src - r0;
          const a = F[r0 * cols + c];
          const b = F[(r0 + 1) * cols + c];
          Fb[i] = (a + (b - a) * fr) * keepWater;
        } else {
          Fb[i] = F[i] * keepSand;
        }
      }
    }
    this.Fb = F;
    this.F = Fb;

    this.shade();
  }

  /** Decide one character per cell. */
  private shade() {
    const { cols, rows, rs, t, noise, E, sprayD, glyph, waves, laceA, laceB, laceExt, thickCol, ebb } = this;
    const F = this.F;
    const deepTop = 0.12 * rows;
    const { offX, offY } = this;
    const { cellRho, cellXiX, cellXiY, post } = this.wake;

    for (let r0 = 0; r0 < rows; r0++) {
      for (let c0 = 0; c0 < cols; c0++) {
        const i0 = r0 * cols + c0; // where the glyph is drawn

        // The cursor's post leaves a hole (ragged at the rim).
        if (post.on) {
          const px = c0 + 0.5 - post.x;
          const py = (r0 + 0.5 - post.y) * CELL_ASPECT;
          if (px * px + py * py < (post.r * (0.86 + 0.28 * hash3(c0, r0, 9))) ** 2) {
            this.depositAt(c0, r0);
            glyph[i0] = 0;
            continue;
          }
        }
        // Shove: shade the water that was pushed here (whole cells), then draw it at the sub-cell
        // remainder, so characters slide out of the way instead of popping between cells.
        const sx = cellXiX[i0];
        const sy = cellXiY[i0];
        const kx = Math.round(sx);
        const ky = Math.round(sy);
        offX[i0] = sx - kx;
        offY[i0] = sy - ky;
        const c = Math.min(cols - 1, Math.max(0, c0 - kx));
        const r = Math.min(rows - 1, Math.max(0, r0 - ky));
        const i = r * cols + c;
        const unshoved = i === i0;
        if (!unshoved) this.depositAt(c0, r0); // the foam memory always follows the untouched sea
        const foam = cellRho[i0]; // foam the cursor has left here (1 = untouched, 0 = cleared, >1 = heaped)

        const Y = r * CELL_ASPECT;
        const e = E[c];
        const d = e - r; // rows behind the waterline (> 0 = water)
        let dens = 0;
        let k = 0;

        if (d > 0) {
          // Lace: a thick web of foam behind the waterline, fed by what the rolls leave
          const tk = thickCol[c]; // thicker, deeper foam in some stretches of shore
          const ext = laceExt * (0.55 + 0.45 * tk);
          // Backwash: rather than sliding back as one sheet, the lace drains unevenly (stretches of shore
          // lag or lead), meanders sideways, and runs in wavy ripples that travel back out to sea; the
          // back of its band goes ragged. All of it grows with how fast the water is draining here.
          const fl = ebb[c];
          const band = smooth(0, ext * 0.2, d) * (1 - smooth(ext * 0.5, ext, d + fl * 5 * rs * noise.noise(c * 0.05 + 700, t * 0.6)));
          const amount = Math.max(F[i] * 1.5, band * (0.55 + 0.25 * tk));
          if (amount > 0.12) {
            let Yl = Y - 0.7 * e * CELL_ASPECT; // texture slides with the swash
            let Xl = c;
            let ripple = 1;
            if (fl > 0.01) {
              Yl += fl * (16 * noise.noise(c * 0.02 + 880, t * 0.25) + 6 * noise.noise(c * 0.045 + 900, t * 0.5));
              Xl += fl * 2.6 * Math.sin(Yl * 0.2 + t * 2.4 + 3 * noise.noise(c * 0.03 + 950, t * 0.2));
              const crest = 0.5 + 0.5 * Math.sin((Y + 5 * Math.sin(c * 0.12 + t * 1.3)) * 0.35 + t * 3); // crests travel seaward
              ripple = 1 - fl * 0.65 * (1 - crest);
            }
            laceA.eval(Xl, Yl);
            const e1 = laceA.f2 - laceA.f1;
            laceB.eval(Xl + 41, Yl + 3);
            const e2 = laceB.f2 - laceB.f1;
            // foam gathers in clumps: thicker web inside a patch, open water between
            const patch = smooth(-0.15, 0.35, noise.noise(Xl * 0.021 + 300, Yl * 0.034 + t * 0.02)); // drifts along the shore
            const web = 0.18 + 0.2 * patch * Math.min(1, amount) + 0.05 * (tk - 1);
            let lt = (1 - smooth(0.05, web, e1)) * 0.95 + (1 - smooth(0.04, 0.1 + 0.08 * patch, e2)) * 0.5;
            if (lt > 1) lt = 1;
            const v = Math.min(1, amount * (0.55 + 0.7 * patch)) * lt * (0.12 + 0.95 * patch) * ripple;
            if (v >= 0.16 && v > dens) {
              dens = v;
              k = 2;
            }
          }

          // Deep water: swell lines travelling shoreward + faint twinkle
          const env = Math.max(smooth(3 * rs, 12 * rs, d), 1 - smooth(0, deepTop, r));
          if (env > 0.02) {
            const warp = noise.noise(c * 0.018 + 100, Y * 0.018 + t * 0.05) * 5;
            const sw = Math.sin(r * 0.62 + warp - t * 0.7);
            if (sw > 0.8) {
              const v = smooth(0.8, 1, sw) * env * (0.35 + 0.5 * noise.noise(c * 0.036 - t * 0.03 + 200, Y * 0.036));
              if (v > dens) {
                dens = v;
                k = 1;
              }
            }
          }
          const body = smooth(0.5, 12 * rs, d);
          const tick = Math.floor(t * 1.2 + hash3(c, r, 3) * 7);
          if (hash3(c, r, tick) < 0.015 + 0.045 * body) {
            const v = 0.1 + 0.12 * body * hash3(c, r, tick + 11);
            if (v > dens) {
              dens = v;
              k = 1;
            }
          }
        } else {
          // Spray / popping bubbles just ahead of an advancing edge
          const sd = sprayD[c];
          const ahead = -d;
          if (sd > 0 && ahead < sd) {
            const tick = Math.floor(t * 8 + hash3(c, r, 5) * 5);
            if (
              hash3(c, r, tick) < 0.18 * (1 - ahead / sd) &&
              noise.noise(c * 0.12 + 800, Y * 0.12 + t * 0.8) > -0.1
            ) {
              dens = 0.2 + 0.25 * hash3(c, r, tick + 3);
              k = 4;
            }
          }
        }

        // Breaking roll: heavy, bubbly foam right behind each wave front
        // Breaking roll: heavy, bubbly foam right behind each wave front
        for (let wi = 0; wi < waves.length; wi++) {
          const w = waves[wi];
          const roll = this.roll(w, c, r);
          if (unshoved && roll > 0.02 && d > 0) this.deposit(w, i, c, roll);
          if (roll > dens) {
            dens = roll;
            k = 3;
          }
        }

        if (k === 0 || dens < 0.06) {
          glyph[i0] = 0;
          continue;
        }
        if (k === 3 && dens < 0.3) k = 2; // faint foam reads as lace, not bright dots
        // The cursor thins out the foam it has cleared and thickens what it has heaped up, without
        // changing what kind of foam (or which colour) a character is.
        if (k >= 2 && foam !== 1) {
          dens *= foam < 1 ? foam : 1 + WAKE.heap * (foam - 1);
          if (dens < 0.06) {
            glyph[i0] = 0;
            continue;
          }
        }
        const len = RAMPS[k].length;
        const jit = (hash3(c, r, 7) - 0.5) * 0.08;
        let idx = 1 + Math.floor(clamp01(dens + jit) * 0.999 * (len - 1));
        if (idx > len - 1) idx = len - 1;
        glyph[i0] = (k << 4) | idx;
      }
    }

    // Foam left behind by the rolls joins the memory once the frame is shaded.
    const D = this.D;
    for (let i = 0; i < D.length; i++) {
      if (D[i] > F[i]) F[i] = D[i];
      D[i] = 0;
    }
  }

  /** Breaking-roll foam that wave w puts at a cell (0 if none). */
  private roll(w: Wave, c: number, r: number) {
    if (w.strength < 0.01) return 0;
    const dd = w.front[c] - r;
    const tk = w.thick[c];
    const rwMax = w.rollW * w.rollScale * tk * 1.7;
    if (dd < -1.2 || dd > rwMax) return 0;
    const { noise, bubbles, t } = this;
    const Y = r * CELL_ASPECT;
    const dde = dd + noise.noise(c * 0.21 + 400, Y * 0.21 + t * 0.5) * w.fizz;
    const clump = noise.noise(c * 0.054 + 500, Y * 0.054 + t * 0.08);
    const rw = w.rollW * w.rollScale * tk * (1 + 0.6 * clump);
    let roll = smooth(-0.6, 0.6, dde) * (1 - smooth(rw * 0.45, rw, dde));
    if (roll > 0.01) {
      bubbles.eval(c, Y - w.front[c] * CELL_ASPECT * 0.9);
      const holes = smooth(0.12, 0.42, bubbles.f1);
      roll *= (0.7 + 0.45 * noise.noise(c * 0.12 + 600, Y * 0.12 - t * 0.3)) * (0.5 + 0.6 * holes);
    }
    roll += 0.45 * smooth(-0.6, 0.3, dde) * (1 - smooth(0.4, 2, dde));
    return roll * w.strength;
  }

  /** The rolls leave foam behind in the water. */
  private deposit(w: Wave, i: number, c: number, roll: number) {
    const dep = roll * w.deposit * (0.75 + 0.25 * w.thick[c]);
    if (dep > this.D[i]) this.D[i] = dep;
  }

  /** Deposit for a cell the cursor has shoved or covered, from the sea as it would be without it. */
  private depositAt(c: number, r: number) {
    if (this.E[c] - r <= 0) return;
    const i = r * this.cols + c;
    for (const w of this.waves) {
      const roll = this.roll(w, c, r);
      if (roll > 0.02) this.deposit(w, i, c, roll);
    }
  }
}

/* ──────────────────────────── Splash ──────────────────────────── */
// Moved fast through the water, the post throws characters up: foam just ahead
// of it leaves the grid, and the water itself sprays. They fly, slow and fall;
// foam lands back in the water, and anything landing on dry sand leaves a dark
// wet dot.

const SPLASH = {
  minSpeed: 240, // CSS px/s through the water before characters leave the grid
  fullSpeed: 950,
  gravity: 950, // px/s² (the hop is drawn as a lift: the view is top-down)
  max: 420, // characters in the air at once
} as const;

type Drop = { x: number; y: number; vx: number; vy: number; z: number; vz: number; glyph: number; foam: boolean };

class Splash {
  readonly drops: Drop[] = [];
  private sprayAcc = 0;

  /** cw, ch: the sea's cells in CSS px. */
  step(dt: number, surf: Surf, sand: Sand, cw: number, ch: number) {
    const m = surf.wake.motion;
    const sp = Math.hypot(m.vx, m.vy);
    const R = WAKE.radius;
    if (m.inWater && sp > SPLASH.minSpeed) {
      const s = smooth(SPLASH.minSpeed, SPLASH.fullSpeed, sp);
      const dx = m.vx / sp;
      const dy = m.vy / sp;
      // foam just ahead of the post leaves the grid
      const { cols, rows, glyph, offX, offY } = surf;
      const reach = 2 * R;
      const maxN = Math.round(4 + 22 * s);
      let n = 0;
      for (let r = Math.max(0, Math.floor((m.y - reach) / ch)); r <= Math.min(rows - 1, Math.ceil((m.y + reach) / ch)) && n < maxN; r++) {
        for (let c = Math.max(0, Math.floor((m.x - reach) / cw)); c <= Math.min(cols - 1, Math.ceil((m.x + reach) / cw)) && n < maxN; c++) {
          const i = r * cols + c;
          const g = glyph[i];
          if (g >> 4 < 2) continue; // lace and white foam only
          const x = (c + 0.5 + offX[i]) * cw;
          const y = (r + 0.5 + offY[i]) * ch;
          const px = x - m.x;
          const py = y - m.y;
          const d = Math.hypot(px, py);
          if (d < 0.75 * R || d > reach || (px * dx + py * dy) / d < 0.35) continue;
          if (Math.random() > 0.35 + 0.5 * s) continue;
          this.launch(x, y, dx, dy, dx * py - dy * px > 0 ? 1 : -1, sp, s, g, true);
          glyph[i] = 0;
          surf.wake.scoop(x, y, cw * 1.1);
          n++;
        }
      }
      // the water itself sprays, foam or not
      this.sprayAcc += (8 + 46 * s) * dt;
      while (this.sprayAcc >= 1) {
        this.sprayAcc -= 1;
        const side = Math.random() < 0.5 ? -1 : 1;
        const a = side * (0.5 + 0.5 * Math.random());
        const x = m.x + (dx * Math.cos(a) - dy * Math.sin(a)) * R;
        const y = m.y + (dx * Math.sin(a) + dy * Math.cos(a)) * R;
        this.launch(x, y, dx, dy, side, sp, s, (4 << 4) | (1 + Math.floor(Math.random() * 3)), false);
      }
    } else this.sprayAcc = 0;

    const drag = Math.exp(-dt / 0.55);
    for (let k = this.drops.length - 1; k >= 0; k--) {
      const p = this.drops[k];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= drag;
      p.vy *= drag;
      p.z += p.vz * dt;
      p.vz -= SPLASH.gravity * dt;
      if (p.z > 0 || p.vz > 0) continue;
      // landed
      this.drops.splice(k, 1);
      const c = Math.floor(p.x / cw);
      const r = Math.floor(p.y / ch);
      if (c < 0 || c >= surf.cols || r < 0 || r >= surf.rows) continue;
      if (surf.E[c] > r) {
        if (p.foam) surf.wake.addFoam(p.x, p.y, 0.6); // foam rejoins the water
      } else {
        sand.wetDot(c, r); // a dark wet dot on dry sand, sometimes a little splatter
        if (Math.random() < 0.45) sand.wetDot(c + (Math.random() < 0.5 ? -1 : 1), r);
      }
    }
  }

  private launch(x: number, y: number, dx: number, dy: number, side: number, sp: number, s: number, glyph: number, foam: boolean) {
    if (this.drops.length >= SPLASH.max) return;
    const a = side * (0.2 + 0.65 * Math.random());
    const v = Math.min(900, sp * (0.45 + 0.45 * Math.random()));
    this.drops.push({
      x,
      y,
      vx: (dx * Math.cos(a) - dy * Math.sin(a)) * v,
      vy: (dx * Math.sin(a) + dy * Math.cos(a)) * v,
      z: 0,
      vz: 60 + 160 * s * (0.5 + 0.5 * Math.random()),
      glyph,
      foam,
    });
  }
}

/* ───────────────────────────── Sand ───────────────────────────── */
// Pressing on the sand scratches characters along the stroke, each picked by its
// direction there: - level, / and \ slanting, | upright. They are stamped onto a
// canvas that covers the whole beach as you draw. Inside the frame, whatever the
// water covers is gone (wet dots too); outside it, nothing washes.

const SAND = {
  line: 0.65, // where the beach's gradient turns to sand, as a fraction of its height
  ink: '#120F0C', // wet sand: the stick's scratches and splash droplets
  grain: '#D2BE99', // sand flicked up when the stick goes in
  lazy: 5, // px: the stroke trails the pointer on a string this long, smoothing it
  dry: 4.5, // s: wet dots dry out
} as const;

// Sand characters (code = index + 1): a wet dot, then the grains the stick flicks up.
const SAND_CHARS = ['•', '.', '·', ',', ':', "'", '`'];

type Box = { x: number; y: number; w: number; h: number };
type Grain = { x: number; y: number; vx: number; vy: number; age: number; life: number; code: number };

class Sand {
  readonly wet: Float32Array; // seconds of wetness left per sea cell (splash droplets)
  readonly grains: Grain[] = [];
  readonly ink: HTMLCanvasElement; // the scratches, kept between frames
  dirty = true; // the sand layer needs redrawing
  drawing = false;
  private readonly g: CanvasRenderingContext2D;
  private path: number[] = []; // recent points along the stroke (x, y, x, y …), for its direction
  private run = 0; // px since the last character
  private lx = 0; // the stroke's last point
  private ly = 0;
  private bx = 0; // the lazy brush
  private by = 0;
  private sx = 0; // where the press started, and how far it has strayed (a poke if hardly at all)
  private sy = 0;
  private far = 0;

  /** w, h: the beach (CSS px). frame: the sea's frame on it. lineY: the sand line. cols…ch: the sea's grid (CSS px cells). */
  constructor(
    readonly w: number,
    readonly h: number,
    readonly frame: Box,
    readonly lineY: number,
    readonly cols: number,
    readonly rows: number,
    readonly cw: number,
    readonly ch: number,
    dpr: number,
  ) {
    this.wet = new Float32Array(cols * rows);
    this.ink = document.createElement('canvas');
    this.ink.width = Math.round(w * dpr);
    this.ink.height = Math.round(h * dpr);
    const g = this.ink.getContext('2d') as CanvasRenderingContext2D;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.beginPath();
    g.rect(0, lineY, w, h - lineY); // scratches only ever land on the sand
    g.clip();
    g.fillStyle = SAND.ink;
    g.font = `${Math.round((cw * dpr) / 0.6) / dpr}px ${FONT_STACK}`; // the sea's character size
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    this.g = g;
  }

  begin(x: number, y: number) {
    this.drawing = true;
    this.bx = this.sx = x;
    this.by = this.sy = y;
    this.far = 0;
    this.startStroke(x, y);
    // the stick goes in: a few grains flick out around the tip
    for (let n = 0; n < 6; n++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.6;
      const v = 30 + 55 * Math.random();
      this.grains.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, age: 0, life: 0.35 + 0.2 * Math.random(), code: 2 + Math.floor(Math.random() * 6) });
    }
  }

  move(x: number, y: number) {
    if (!this.drawing) return;
    this.far = Math.max(this.far, Math.hypot(x - this.sx, y - this.sy));
    const dx = x - this.bx;
    const dy = y - this.by;
    const d = Math.hypot(dx, dy);
    if (d <= SAND.lazy) return;
    this.bx += (dx * (d - SAND.lazy)) / d;
    this.by += (dy * (d - SAND.lazy)) / d;
    this.feed(this.bx, this.by);
  }

  end(x: number, y: number) {
    if (!this.drawing) return;
    this.drawing = false;
    if (this.far < 3) this.poke(x, y); // hardly moved: the stick poked in, a small dot
    else this.feed(x, y);
  }

  private poke(x: number, y: number) {
    if (y >= this.lineY) this.stamp('•', x, y);
  }

  private startStroke(x: number, y: number) {
    this.path = [x, y];
    this.lx = x;
    this.ly = y;
    this.run = 0;
  }

  private feed(x: number, y: number) {
    const dx = x - this.lx;
    const dy = y - this.ly;
    const len = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(len / 1.5));
    for (let k = 1; k <= steps; k++) {
      const qx = this.lx + (dx * k) / steps;
      const qy = this.ly + (dy * k) / steps;
      this.path.push(qx, qy);
      if (this.path.length > 160) this.path.splice(0, this.path.length - 160);
      this.trace(qx, qy, len / steps);
    }
    this.lx = x;
    this.ly = y;
  }

  /** The stroke's direction over its last `dist` px, up to (x, y); null while it's shorter than that. */
  private heading(x: number, y: number, dist: number) {
    const p = this.path;
    let px = x;
    let py = y;
    let d = 0;
    for (let n = p.length - 2; n >= 0 && d < dist; n -= 2) {
      d += Math.hypot(p[n] - px, p[n + 1] - py);
      px = p[n];
      py = p[n + 1];
    }
    const len = Math.hypot(x - px, y - py);
    return len < dist * 0.5 ? null : { x: (x - px) / len, y: (y - py) / len };
  }

  /** Every so often along the stroke, a character for its direction there, spaced so they just meet. */
  private trace(x: number, y: number, step: number) {
    this.run += step;
    const d = this.heading(x, y, 6);
    if (!d) return;
    const phi = Math.atan2(Math.abs(d.y), Math.abs(d.x)); // 0 level … π/2 upright
    const [chr, gap] = phi < 0.72 ? ['-', this.cw * 0.72] : phi < 1.22 ? [d.x * d.y > 0 ? '\\' : '/', this.ch * 0.58] : ['|', this.ch * 0.62];
    if (this.run < gap) return;
    this.run = 0;
    this.stamp(chr, x, y);
  }

  private stamp(chr: string, x: number, y: number) {
    this.g.fillText(chr, x, y + this.ch * 0.04);
    this.dirty = true;
  }

  /** The opening drawing: a smiley in a circle, scratched as if by hand. angle: radians, + turns it clockwise. */
  smiley(cx: number, cy: number, rad: number, angle: number) {
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const P = (x: number, y: number): [number, number] => [cx + (x * ca - y * sa) * rad + (Math.random() - 0.5) * 1.6, cy + (x * sa + y * ca) * rad + (Math.random() - 0.5) * 1.6];
    const stroke = (pts: [number, number][]) => {
      this.startStroke(pts[0][0], pts[0][1]);
      for (const [x, y] of pts) this.feed(x, y);
    };
    // the ring overlaps a little where it closes, as a hand-drawn circle does
    stroke(Array.from({ length: 49 }, (_, k) => P(Math.cos(-Math.PI / 2 + (k / 48) * TAU * 1.03), Math.sin(-Math.PI / 2 + (k / 48) * TAU * 1.03))));
    stroke(Array.from({ length: 15 }, (_, k) => P(0.56 * Math.cos((0.16 + (0.68 * k) / 14) * Math.PI), 0.06 + 0.5 * Math.sin((0.16 + (0.68 * k) / 14) * Math.PI))));
    this.poke(...P(-0.3, -0.28));
    this.poke(...P(0.3, -0.28));
  }

  /** A droplet landed on dry sand (sea cell c, r). */
  wetDot(c: number, r: number) {
    if (c < 0 || c >= this.cols || r < 0 || r >= this.rows) return;
    this.wet[r * this.cols + c] = SAND.dry;
  }

  step(dt: number, E: Float32Array) {
    const { cols, rows, wet, frame, cw, ch, lineY } = this;
    // inside the frame, whatever the water covers is gone
    for (let c = 0; c < cols; c++) {
      const under = Math.min(rows, Math.ceil(E[c]));
      for (let r = 0; r < under; r++) wet[r * cols + c] = 0;
      const wy = Math.min(frame.y + E[c] * ch, frame.y + frame.h);
      const x0 = Math.max(frame.x, frame.x + c * cw - 0.5);
      const x1 = Math.min(frame.x + frame.w, frame.x + (c + 1) * cw + 0.5);
      if (wy > lineY && x1 > x0) {
        this.g.clearRect(x0, lineY, x1 - x0, wy - lineY);
        this.dirty = true;
      }
    }
    for (let i = 0; i < wet.length; i++) {
      if (wet[i] > 0) {
        wet[i] = Math.max(0, wet[i] - dt);
        this.dirty = true;
      }
    }
    if (this.grains.length) this.dirty = true;
    for (let n = this.grains.length - 1; n >= 0; n--) {
      const g = this.grains[n];
      g.age += dt;
      if (g.age > g.life) {
        this.grains.splice(n, 1);
        continue;
      }
      const drag = Math.exp(-dt / 0.12);
      g.x += g.vx * dt;
      g.y += g.vy * dt;
      g.vx *= drag;
      g.vy *= drag;
    }
  }
}

/* ───────────────────────────── Stick ──────────────────────────── */
// The cursor on the sand: a gnarled driftwood twig with its tip on the pointer.
// Pressed, it tilts into the sand and casts a small shadow.

const STICK_SVG =
  '<svg width="48" height="48" viewBox="0 0 48 48" overflow="visible" style="position:absolute;left:-4px;top:-44px;transform-origin:4px 44px;transition:transform 110ms ease-out"><g transform="translate(4 44) rotate(-45)">' +
  '<path d="M0 0L7-1.9L14-2.9L26-1L40-3.3L47.5-2.9L53.5-4.9L53.4-3.3L50.2-.7L54.6.3L53.9 1.9L47.5 2.4L40 2L26 3.8L14 1.2L7 1Z" fill="#CDB189" stroke="#15110C" stroke-width="1.6" stroke-linejoin="round" paint-order="stroke"/>' +
  '<path d="M7.5.6L14 .9L26 3L40 1.5L47 1.8" fill="none" stroke="#97795A" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/>' +
  '<path d="M10-1L15.5-1.5M19-.6L23.5 0M29-.2L34-1.4M41-1.7L45-1.5" fill="none" stroke="#9E8261" stroke-width=".7" stroke-linecap="round"/>' +
  '<circle cx="33" cy=".9" r="1.05" fill="#7E6345"/><path d="M.4 0L7-1.6L7 .9Z" fill="#8C7052"/></g></svg>';

function makeStick() {
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;display:none;z-index:50';
  el.innerHTML =
    '<div style="position:absolute;left:-3.2px;top:-1.4px;width:8.4px;height:3.2px;border-radius:50%;background:rgba(11,9,7,.45);opacity:0;transition:opacity 110ms"></div>' +
    STICK_SVG;
  const shadow = el.firstElementChild as HTMLElement;
  const svg = el.lastElementChild as SVGSVGElement;
  return {
    el,
    show(on: boolean, x = 0, y = 0) {
      el.style.display = on ? 'block' : 'none';
      if (on) el.style.transform = `translate(${x}px, ${y}px)`;
    },
    press(down: boolean) {
      svg.style.transform = down ? 'rotate(16deg) scale(0.92)' : '';
      shadow.style.opacity = down ? '1' : '0';
    },
  };
}

/* ─────────────────────────── Rendering ────────────────────────── */

type Atlas = { canvas: HTMLCanvasElement; sw: number; sh: number; pad: number };

/** Pre-draw every (class, character) once; each frame is then just drawImage blits. */
function buildAtlas(cw: number, ch: number): Atlas {
  const pad = Math.ceil(cw * 0.9);
  const sw = cw + pad * 2;
  const sh = ch + pad * 2;
  const canvas = document.createElement('canvas');
  canvas.width = sw * 10;
  canvas.height = sh * RAMPS.length;
  const g = canvas.getContext('2d');
  if (!g) return { canvas, sw, sh, pad };
  g.font = `${Math.round(cw / 0.6)}px ${FONT_STACK}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (let k = 1; k < RAMPS.length; k++) {
    g.fillStyle = CLASS_COLORS[k];
    if (k === 3) {
      g.shadowColor = FOAM_GLOW;
      g.shadowBlur = cw * 0.85;
    } else {
      g.shadowColor = 'transparent';
      g.shadowBlur = 0;
    }
    for (let j = 1; j < RAMPS[k].length; j++) {
      g.fillText(RAMPS[k][j], j * sw + sw / 2, k * sh + sh / 2 + ch * 0.04);
    }
  }
  return { canvas, sw, sh, pad };
}

function blit(ctx: CanvasRenderingContext2D, a: Atlas, col: number, row: number, x: number, y: number, cw: number, ch: number) {
  ctx.drawImage(a.canvas, col * a.sw, row * a.sh, a.sw, a.sh, Math.round(x - cw / 2) - a.pad, Math.round(y - ch / 2) - a.pad, a.sw, a.sh);
}

/** The sea, and anything splashed up out of it. */
function draw(ctx: CanvasRenderingContext2D, surf: Surf, atlas: Atlas, cw: number, ch: number, drops: Drop[], dpr: number) {
  const { cols, glyph, offX, offY } = surf;
  const { canvas, sw, sh, pad } = atlas;
  // Transparent: the page's own background shows through between the characters.
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  for (let i = 0; i < glyph.length; i++) {
    const g = glyph[i];
    if (g === 0) continue;
    const r = (i / cols) | 0;
    const c = i - r * cols;
    // at the position the cursor shoved it to
    const x = Math.round((c + offX[i]) * cw) - pad;
    const y = Math.round((r + offY[i]) * ch) - pad;
    ctx.drawImage(canvas, (g & 15) * sw, (g >> 4) * sh, sw, sh, x, y, sw, sh);
  }
  // in the air: drawn lifted by their height
  for (const p of drops) blit(ctx, atlas, p.glyph & 15, p.glyph >> 4, p.x * dpr, (p.y - p.z * 0.55) * dpr, cw, ch);
}

/** Sand characters at the sea's cell size: row 0 wet, row 1 grains. */
function buildSandAtlas(cw: number, ch: number): Atlas {
  const pad = Math.ceil(cw * 0.9);
  const sw = cw + pad * 2;
  const sh = ch + pad * 2;
  const canvas = document.createElement('canvas');
  canvas.width = sw * (SAND_CHARS.length + 1);
  canvas.height = sh * 2;
  const g = canvas.getContext('2d');
  if (g) {
    g.font = `${Math.round(cw / 0.6)}px ${FONT_STACK}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    [SAND.ink, SAND.grain].forEach((color, row) => {
      g.fillStyle = color;
      SAND_CHARS.forEach((chr, j) => g.fillText(chr, (j + 1) * sw + sw / 2, row * sh + sh / 2 + ch * 0.04));
    });
  }
  return { canvas, sw, sh, pad };
}

/** The sand layer, under the frame: wet dots, the scratches, grains. Only redrawn when something changed. */
function drawSand(ctx: CanvasRenderingContext2D, sand: Sand, atlas: Atlas, cw: number, ch: number, dpr: number) {
  if (!sand.dirty) return;
  sand.dirty = false;
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  const { cols, wet, frame } = sand;
  for (let i = 0; i < wet.length; i++) {
    if (!wet[i]) continue;
    const r = (i / cols) | 0;
    const c = i - r * cols;
    ctx.globalAlpha = Math.min(1, (wet[i] / SAND.dry) * 1.6);
    blit(ctx, atlas, 1, 0, frame.x * dpr + (c + 0.5) * cw, frame.y * dpr + (r + 0.5) * ch, cw, ch);
  }
  ctx.globalAlpha = 1;
  ctx.drawImage(sand.ink, 0, 0);
  for (const g of sand.grains) {
    ctx.globalAlpha = 1 - g.age / g.life;
    blit(ctx, atlas, g.code, 1, g.x * dpr, g.y * dpr, cw, ch);
  }
  ctx.globalAlpha = 1;
}

/* ───────────────────────────── Sound ──────────────────────────── */

/**
 * Surf synthesized from noise. Each wave = a low, weighty body plus a filtered
 * break whose loudness and brightness scale with wave size, then a fizzing,
 * crackling backwash. A quiet rumble bed sits underneath. Panned to where the
 * wave reaches furthest.
 */
class SurfAudio {
  private master: GainNode;
  private white: AudioBuffer;
  private brown: AudioBuffer;
  private crackle: AudioBuffer;
  private bedStarted = false;
  private wanted = false; // whether sound should be playing right now
  private suspendTimer = 0;

  static create(): SurfAudio | null {
    const AC =
      typeof window === 'undefined'
        ? undefined
        : window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    try {
      return new SurfAudio(new AC());
    } catch {
      return null;
    }
  }

  constructor(readonly ctx: BaseAudioContext) {
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 12;
    comp.ratio.value = 3;
    comp.attack.value = 0.01;
    comp.release.value = 0.4;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(comp);
    comp.connect(ctx.destination);

    const sr = ctx.sampleRate;
    this.white = this.buffer(4, () => Math.random() * 2 - 1);
    let last = 0;
    this.brown = this.buffer(8, () => {
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      return last * 3.5;
    });
    // Sparse clicks with tiny decays: foam bubbles popping.
    const crackle = ctx.createBuffer(1, Math.floor(sr * 3), sr);
    const data = crackle.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      if (Math.random() < 0.0025) {
        const amp = (Math.random() * 2 - 1) * (0.3 + 0.7 * Math.random());
        const len = 20 + Math.floor(Math.random() * 120);
        for (let j = 0; j < len && i + j < data.length; j++) data[i + j] += amp * Math.exp(-j / (len * 0.25));
      }
    }
    this.crackle = crackle;
  }

  get running() {
    return this.ctx.state === 'running';
  }

  /** Fade master in/out. Suspends the context when muted to save CPU. */
  enable(on: boolean) {
    const ac = this.ctx as AudioContext;
    const now = ac.currentTime;
    const g = this.master.gain;
    // A quick mute → unmute must not let the mute's delayed suspend fire afterwards.
    this.wanted = on;
    window.clearTimeout(this.suspendTimer);
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    if (on) {
      this.startBed();
      // A silent sample started inside the gesture unlocks audio on older iOS.
      const blip = ac.createBufferSource();
      blip.buffer = ac.createBuffer(1, 1, ac.sampleRate);
      blip.connect(ac.destination);
      blip.start();
      void ac.resume?.().catch(() => undefined);
      g.linearRampToValueAtTime(0.9, now + 1.5);
    } else {
      g.linearRampToValueAtTime(0, now + 0.35);
      this.suspendTimer = window.setTimeout(() => {
        if (!this.wanted) void ac.suspend?.().catch(() => undefined);
      }, 450);
    }
  }

  suspend() {
    void (this.ctx as AudioContext).suspend?.().catch(() => undefined);
  }

  wave({ size, pan, up, hold, down }: WaveEvent) {
    if (!this.running) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + 0.03;
    let out: AudioNode;
    if ('createStereoPanner' in ctx) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      out = p;
    } else {
      out = (ctx as BaseAudioContext).createGain();
    }
    out.connect(this.master);
    const end = t + up + hold + down + 1;
    const att = 0.45 + 0.5 * (1 - size); // gentle swell into the break

    // 1 · Weight: low body of the wave rolling in
    const body = ctx.createBiquadFilter();
    body.type = 'lowpass';
    body.frequency.value = 240;
    body.Q.value = 0.5;
    const bodyAmp = 0.1 + 0.32 * size ** 1.5;
    this.voice(this.brown, t, t + up + hold + 1.5, [body], out, (g) => {
      g.setValueAtTime(0.0001, t);
      g.linearRampToValueAtTime(bodyAmp, t + att * 0.9);
      g.exponentialRampToValueAtTime(bodyAmp * 0.3, t + att + up * 0.5);
      g.exponentialRampToValueAtTime(0.0001, t + up + hold + 1);
    });

    // 2 · The break and the rush up the sand
    const peak = 0.08 + 0.26 * size ** 1.2;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.6;
    lp.frequency.setValueAtTime(260, t);
    lp.frequency.linearRampToValueAtTime(600 + 2000 * size, t + att);
    lp.frequency.exponentialRampToValueAtTime(300, t + up + hold);
    this.voice(this.white, t, t + up + hold + 1, [lp], out, (g) => {
      g.setValueAtTime(0.0001, t);
      g.linearRampToValueAtTime(peak, t + att);
      g.exponentialRampToValueAtTime(peak * 0.35, t + att + up * 0.45);
      g.exponentialRampToValueAtTime(0.0001, t + up + hold + 0.8);
    });

    // 3 · Backwash: fizzing hiss + popping bubbles as the water drains
    const tb = t + up + hold * 0.5;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 2600;
    const hiss = 0.008 + 0.025 * size;
    this.voice(this.white, t + att, end, [hp], out, (g) => {
      g.setValueAtTime(0.0001, t + att);
      g.linearRampToValueAtTime(hiss * 0.5, t + up * 0.7);
      g.linearRampToValueAtTime(hiss, tb + 0.6);
      g.exponentialRampToValueAtTime(0.0001, tb + down * 0.9);
    });
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 3400;
    bp.Q.value = 0.8;
    const pop = 0.05 + 0.12 * size;
    this.voice(this.crackle, t + att, end, [bp], out, (g) => {
      g.setValueAtTime(0.0001, t + att);
      g.linearRampToValueAtTime(pop * 0.4, t + up * 0.8);
      g.linearRampToValueAtTime(pop, tb + 0.5);
      g.exponentialRampToValueAtTime(0.0001, tb + down);
    });

    window.setTimeout(() => {
      out.disconnect();
    }, (end - ctx.currentTime + 0.5) * 1000);
  }

  private buffer(seconds: number, fill: () => number) {
    const sr = this.ctx.sampleRate;
    const b = this.ctx.createBuffer(1, Math.floor(sr * seconds), sr);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = fill();
    return b;
  }

  private voice(
    buf: AudioBuffer,
    start: number,
    stop: number,
    chain: AudioNode[],
    out: AudioNode,
    envelope: (g: AudioParam) => void,
  ) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const gain = ctx.createGain();
    envelope(gain.gain);
    let node: AudioNode = src;
    for (const n of chain) {
      node.connect(n);
      node = n;
    }
    node.connect(gain);
    gain.connect(out);
    src.start(start, Math.random() * buf.duration);
    src.stop(stop);
    src.onended = () => {
      src.disconnect();
      chain.forEach((n) => n.disconnect());
      gain.disconnect();
    };
  }

  /** Started lazily, after the browser allows audio. */
  private startBed() {
    if (this.bedStarted) return;
    this.bedStarted = true;
    const ctx = this.ctx;
    // Distant surf rumble, breathing slowly
    const rumble = ctx.createBufferSource();
    rumble.buffer = this.brown;
    rumble.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 380;
    lp.Q.value = 0.5;
    const g = ctx.createGain();
    g.gain.value = 0.035;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.05;
    const depth = ctx.createGain();
    depth.gain.value = 0.015;
    lfo.connect(depth);
    depth.connect(g.gain);
    rumble.connect(lp);
    lp.connect(g);
    g.connect(this.master);
    // Faint airy wash
    const air = ctx.createBufferSource();
    air.buffer = this.white;
    air.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900;
    bp.Q.value = 0.4;
    const g2 = ctx.createGain();
    g2.gain.value = 0.012;
    air.connect(bp);
    bp.connect(g2);
    g2.connect(this.master);
    rumble.start();
    air.start();
    lfo.start();
  }
}

/* ─────────────────────── Sound preference ─────────────────────── */
// Muted at the start of every visit; the visitor turns it on with SoundToggle.
// Kept outside React and read with useSyncExternalStore, so nothing has to copy
// it into state from an effect.
//
// The audio engine lives out here too, for the whole visit. It is created by the
// first unmute click (the gesture browsers need before playing audio) and keeps
// playing across pages, so the setting and what is actually playing can't drift
// apart.

let soundPref = false;
let surfAudio: SurfAudio | null = null;
const soundPrefListeners = new Set<() => void>();

const getSoundPref = () => soundPref;
const getSoundPrefOnServer = () => false;

function setSoundPref(on: boolean) {
  soundPref = on;
  soundPrefListeners.forEach((listener) => listener());
}

// Events that count as a user gesture for audio (touch taps end on pointerup/touchend).
const UNLOCK_EVENTS = ['pointerdown', 'pointerup', 'touchend', 'keydown'] as const;

function subscribeSoundPref(listener: () => void) {
  soundPrefListeners.add(listener);
  return () => {
    soundPrefListeners.delete(listener);
  };
}

/** Play one wave's sound, if sound is on. Called each time a wave breaks. */
function playWave(e: WaveEvent) {
  if (surfAudio && soundPref) surfAudio.wave(e);
}

/* ───────────────────────────── Page ───────────────────────────── */

/**
 * beach: a selector for the element the sand runs across (the nearest match up
 * the tree; default the page's <main>). Its background should turn to sand at
 * SAND.line of its height.
 */
export default function Shoreline({ beach = 'main' }: { beach?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Sea, sand + render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    // The sand: one canvas across the whole beach, first in it so the frame paints over it.
    const beachEl = (canvas.parentElement?.closest(beach) as HTMLElement | null) ?? (canvas.parentElement as HTMLElement);
    const sandCanvas = document.createElement('canvas');
    sandCanvas.setAttribute('aria-hidden', 'true');
    sandCanvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none';
    if (getComputedStyle(beachEl).position === 'static') beachEl.style.position = 'relative';
    beachEl.prepend(sandCanvas);
    const sandCtx = sandCanvas.getContext('2d') as CanvasRenderingContext2D;
    const stick = makeStick();
    document.body.append(stick.el);

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timeScale = reduceMotion ? 0.45 : 1;
    let surf: Surf | null = null;
    let sand: Sand | null = null;
    let splash = new Splash();
    let atlas: Atlas | null = null;
    let sandAtlas: Atlas | null = null;
    let firstSetup = true;
    let cw = 0;
    let ch = 0;
    let dpr = 1;
    let pointer: { x: number; y: number } | null = null; // last mouse position, CSS px inside the canvas
    let pressed = false; // drawing in the sand
    let sizes = '';
    const measure = () => `${canvas.clientWidth}x${canvas.clientHeight} ${beachEl.clientWidth}x${beachEl.clientHeight}`;

    // Sized to its container, not the window: the sea fills whatever box it is placed in.
    const setup = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) return; // not laid out yet; the resize observer calls again
      sizes = measure();
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      cw = Math.max(Math.round(CELL_W * dpr), Math.ceil(canvas.width / MAX_COLS));
      ch = Math.round(cw * CELL_ASPECT);
      const cols = Math.ceil(canvas.width / cw);
      const rows = Math.ceil(canvas.height / ch);
      surf = new Surf(cols, rows, (Math.random() * 2 ** 31) | 0, cw / dpr);
      // The sand, measured from the beach's top-left corner; the frame sits on it.
      const bb = beachEl.getBoundingClientRect();
      const cb = canvas.getBoundingClientRect();
      sandCanvas.width = Math.round(bb.width * dpr);
      sandCanvas.height = Math.round(bb.height * dpr);
      const frame = { x: cb.left - bb.left, y: cb.top - bb.top, w, h };
      sand = new Sand(bb.width, bb.height, frame, SAND.line * bb.height, cols, rows, cw / dpr, ch / dpr, dpr);
      splash = new Splash();
      surf.lapLimit = Math.max(0.45, (sand.lineY - frame.y) / h - 0.01); // regular waves stop short of the sand
      // First load: a smiley in the sand, a calm sea, then a big swell that washes the smiley away.
      // After a resize: resume mid-rhythm (on fresh sand).
      if (firstSetup) {
        const top = Math.max(0, sand.lineY - frame.y); // the sand line, in the frame
        const rad = Math.min(48, (h * 0.9 - top - 12) / 2.3);
        if (rad >= 16) {
          const sx = Math.max(rad * 1.6, w * 0.12);
          const sy = top + 12 + rad * 1.1;
          sand.smiley(frame.x + sx, frame.y + sy, rad, (-33 * Math.PI) / 180); // tilted 33° left
          // the opening swell runs just past the bottom of its circle, then turns back
          const col = cw / dpr;
          surf.introStop = { c0: Math.max(0, Math.floor((sx - rad - 8) / col)), c1: Math.min(cols - 1, Math.ceil((sx + rad + 8) / col)), y: (sy + rad + 10) / h };
        }
        surf.introSwell(0.1);
      } else surf.prewarm(6);
      firstSetup = false;
      if (pointer) surf.wake.setPointer(pointer.x, pointer.y);
      surf.onWave = playWave; // heard only when sound is on
      atlas = buildAtlas(cw, ch);
      sandAtlas = buildSandAtlas(cw, ch);
      draw(ctx, surf, atlas, cw, ch, splash.drops, dpr);
      drawSand(sandCtx, sand, sandAtlas, cw, ch, dpr);
    };
    setup();

    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const elapsed = now - last;
      if (elapsed < 1000 / FPS - 2) return;
      last = now;
      if (!surf || !sand || !atlas || !sandAtlas) return;
      const dt = Math.min(elapsed / 1000, 0.1) * timeScale;
      surf.step(dt);
      splash.step(dt, surf, sand, cw / dpr, ch / dpr);
      sand.step(dt, surf.E);
      draw(ctx, surf, atlas, cw, ch, splash.drops, dpr);
      drawSand(sandCtx, sand, sandAtlas, cw, ch, dpr);
    };
    raf = requestAnimationFrame(frame);

    let resizeTimer = 0;
    const onResize = () => {
      // The observer also fires once on start, and on changes that don't affect the size: skip those.
      if (measure() === sizes) return;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(setup, 150);
    };
    const resizeObserver = new ResizeObserver(onResize);
    resizeObserver.observe(canvas);
    resizeObserver.observe(beachEl);
    const onVisibility = () => {
      if (document.hidden) {
        cancelAnimationFrame(raf);
      } else {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };

    // Mouse only (touch is ignored), and off entirely for reduced motion. In the frame the cursor is a
    // post in the water; anywhere on the sand it's the stick, and pressing draws.
    const where = (e: PointerEvent) => {
      const bb = beachEl.getBoundingClientRect();
      const cb = canvas.getBoundingClientRect();
      const bx = e.clientX - bb.left;
      const by = e.clientY - bb.top;
      const fx = e.clientX - cb.left;
      const fy = e.clientY - cb.top;
      return {
        bx: Math.max(0, Math.min(bb.width, bx)), // on the beach
        by: Math.max(0, Math.min(bb.height, by)),
        fx, // in the frame
        fy,
        inFrame: fx >= 0 && fy >= 0 && fx <= cb.width && fy <= cb.height,
        onSand: !!sand && bx >= 0 && bx <= bb.width && by >= sand.lineY && by <= bb.height,
      };
    };
    const liftPost = () => {
      if (!pointer) return;
      pointer = null;
      surf?.wake.setPointer(null);
    };
    const showStick = (on: boolean, e?: PointerEvent) => {
      stick.show(on, e?.clientX, e?.clientY);
      beachEl.style.cursor = on ? 'none' : '';
    };
    const stopDrawing = () => {
      pressed = false;
      stick.press(false);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const p = where(e);
      if (pressed) sand?.move(p.bx, p.by);
      if (p.inFrame) {
        pointer = { x: p.fx, y: p.fy };
        surf?.wake.setPointer(p.fx, p.fy);
      } else liftPost(); // outside the art piece: lift the post out of the water
      showStick(pressed || p.onSand, e);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || e.button !== 0) return;
      if ((e.target as Element).closest('a, button, input, textarea, select, label')) return; // links stay links
      const p = where(e);
      if (p.onSand && sand) {
        e.preventDefault(); // no text selection while drawing
        pressed = true;
        beachEl.setPointerCapture(e.pointerId);
        stick.press(true);
        sand.begin(p.bx, p.by);
      } else if (p.inFrame) surf?.wake.poke(p.fx, p.fy);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!pressed) return;
      stopDrawing();
      const p = where(e);
      sand?.end(p.bx, p.by);
      showStick(p.onSand, e);
    };
    const onPointerOut = (e: PointerEvent) => {
      if (e.relatedTarget) return; // only when it leaves the window
      liftPost();
      if (!pressed) showStick(false);
    };
    const onBlur = () => {
      liftPost();
      if (sand) sand.drawing = false;
      stopDrawing();
      showStick(false);
    };

    document.addEventListener('visibilitychange', onVisibility);
    if (!reduceMotion) {
      window.addEventListener('pointermove', onPointerMove, { passive: true });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
      window.addEventListener('pointerout', onPointerOut);
      window.addEventListener('blur', onBlur);
      beachEl.addEventListener('pointerdown', onPointerDown);
    }
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(resizeTimer);
      resizeObserver.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('pointerout', onPointerOut);
      window.removeEventListener('blur', onBlur);
      beachEl.removeEventListener('pointerdown', onPointerDown);
      beachEl.style.cursor = '';
      sandCanvas.remove();
      stick.el.remove();
    };
  }, [beach]);

  return (
    // Fills its container: give the parent a width and height (or an aspect-ratio).
    <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label="Animated ASCII ocean waves washing in and out over a beach, seen from above. Below the sand line you can draw in the sand."
        style={{ display: 'block', width: '100%', height: '100%' }}
      />
    </div>
  );
}

/* ────────────────────────── Sound toggle ──────────────────────── */

/**
 * Speaker icon that turns the sea sounds on and off, on every page. With sound
 * on, the quiet surf rumble plays everywhere, and each wave is heard while
 * Shoreline is on screen. Can sit anywhere (the navbar, say); pass a className.
 */
export function SoundToggle({ className }: { className?: string }) {
  const soundOn = useSyncExternalStore(subscribeSoundPref, getSoundPref, getSoundPrefOnServer);

  // Lives in the navbar, so this runs once for the whole visit, on every page.
  useEffect(() => {
    // If the browser still holds audio paused (iOS can, e.g. after a call or
    // backgrounding), the visitor's next tap or key press anywhere resumes it.
    // This button handles its own taps.
    const unlock = (e: Event) => {
      if (!surfAudio || surfAudio.running || !getSoundPref()) return;
      if (e.target instanceof Element && e.target.closest('[data-sound-toggle]')) return;
      surfAudio.enable(true);
    };
    // Silent while the tab is in the background.
    const onVisibility = () => {
      if (!surfAudio) return;
      if (document.hidden) surfAudio.suspend();
      else if (getSoundPref()) surfAudio.enable(true);
    };
    for (const type of UNLOCK_EVENTS) window.addEventListener(type, unlock, true);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      for (const type of UNLOCK_EVENTS) window.removeEventListener(type, unlock, true);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const toggleSound = useCallback(() => {
    // Created inside the click: the user gesture browsers require before playing audio.
    if (!surfAudio) surfAudio = SurfAudio.create();
    // Says on, but the browser is holding audio paused: this tap starts it
    // rather than muting, so one tap always does what the visitor expects.
    if (soundOn && surfAudio && !surfAudio.running) {
      surfAudio.enable(true);
      return;
    }
    const next = !soundOn;
    setSoundPref(next);
    surfAudio?.enable(next);
  }, [soundOn]);

  const label = soundOn ? 'Mute sound' : 'Play sound';

  return (
    <button
      type="button"
      className={className}
      data-sound-toggle=""
      aria-label={label}
      aria-pressed={soundOn}
      title={label}
      onClick={toggleSound}
    >
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" style={{ display: 'block' }}>
        <path d="M3 9h4.5L12.5 5v14l-5-4H3z" fill="currentColor" stroke="currentColor" strokeWidth="0.8" strokeLinejoin="round" />
        {soundOn ? (
          <path d="M15.5 9a4.2 4.2 0 0 1 0 6M18.2 6.5a8 8 0 0 1 0 11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        ) : (
          <path d="M16 9.5l5 5M21 9.5l-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        )}
      </svg>
    </button>
  );
}