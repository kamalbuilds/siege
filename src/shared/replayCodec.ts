/**
 * SIEGE — replay column codec. CONTRACT FILE (spec §4.2).
 * Packs 20Hz trajectory samples into base64 Int16 columns and back.
 * Pure functions, no deps — runs identically in Devvit server and browser.
 *
 * Quantization: x,y = px*10 (0.1px), angle = rad*100, tick = ms/REPLAY_TICK_MS.
 * Layout: per tick i, counts[i] samples; sample j of tick i reads
 * ids/xs/ys/as at offset(sum of counts[0..i-1]) + j.
 */
import type { PackedFrames } from "./types";
import { MAX_FRAMES, REPLAY_TICK_MS } from "./constants";

export interface FrameSample {
  bodyId: number;
  /** world px */
  x: number;
  y: number;
  /** radians */
  angle: number;
}

export interface Frame {
  /** ms since raid start; must be multiples of REPLAY_TICK_MS, monotonic */
  t: number;
  samples: FrameSample[];
}

// ---- base64 <-> Int16Array (no Buffer: browser + workerd safe) ----

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function i16ToB64(arr: Int16Array): string {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += B64[b0 >> 2]! + B64[((b0 & 3) << 4) | (b1 >> 4)]!;
    out += i + 1 < bytes.length ? B64[((b1 & 15) << 2) | (b2 >> 6)]! : "=";
    out += i + 2 < bytes.length ? B64[b2 & 63]! : "=";
  }
  return out;
}

export function b64ToI16(s: string): Int16Array {
  let pad = 0;
  if (s.endsWith("==")) pad = 2;
  else if (s.endsWith("=")) pad = 1;
  const byteLen = (s.length / 4) * 3 - pad;
  const bytes = new Uint8Array(byteLen);
  let bi = 0;
  for (let i = 0; i < s.length; i += 4) {
    const c0 = B64.indexOf(s[i]!);
    const c1 = B64.indexOf(s[i + 1]!);
    const c2 = s[i + 2] === "=" ? 0 : B64.indexOf(s[i + 2]!);
    const c3 = s[i + 3] === "=" ? 0 : B64.indexOf(s[i + 3]!);
    if (bi < byteLen) bytes[bi++] = (c0 << 2) | (c1 >> 4);
    if (bi < byteLen) bytes[bi++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (bi < byteLen) bytes[bi++] = ((c2 & 3) << 6) | c3;
  }
  if (byteLen % 2 !== 0) throw new Error("replayCodec: odd byte length");
  return new Int16Array(bytes.buffer);
}

// ---- pack / unpack ----

export function packFrames(frames: Frame[]): PackedFrames {
  if (frames.length > MAX_FRAMES) frames = frames.slice(0, MAX_FRAMES);
  const total = frames.reduce((n, f) => n + f.samples.length, 0);
  const ids = new Int16Array(total);
  const xs = new Int16Array(total);
  const ys = new Int16Array(total);
  const as = new Int16Array(total);
  const ticks = new Int16Array(frames.length);
  const counts = new Int16Array(frames.length);
  let o = 0;
  let lastTick = -1;
  frames.forEach((f, i) => {
    const tick = Math.round(f.t / REPLAY_TICK_MS);
    if (tick <= lastTick) throw new Error(`replayCodec: non-monotonic tick ${tick}`);
    lastTick = tick;
    ticks[i] = tick;
    counts[i] = f.samples.length;
    for (const s of f.samples) {
      ids[o] = s.bodyId;
      xs[o] = Math.round(s.x * 10);
      ys[o] = Math.round(s.y * 10);
      as[o] = Math.round(s.angle * 100);
      o++;
    }
  });
  return {
    ids: i16ToB64(ids),
    xs: i16ToB64(xs),
    ys: i16ToB64(ys),
    as: i16ToB64(as),
    ticks: i16ToB64(ticks),
    counts: i16ToB64(counts),
  };
}

export function unpackFrames(p: PackedFrames): Frame[] {
  const ids = b64ToI16(p.ids);
  const xs = b64ToI16(p.xs);
  const ys = b64ToI16(p.ys);
  const as = b64ToI16(p.as);
  const ticks = b64ToI16(p.ticks);
  const counts = b64ToI16(p.counts);
  const frames: Frame[] = [];
  let o = 0;
  for (let i = 0; i < ticks.length; i++) {
    const n = counts[i]!;
    const samples: FrameSample[] = new Array(n);
    for (let j = 0; j < n; j++, o++) {
      samples[j] = {
        bodyId: ids[o]!,
        x: xs[o]! / 10,
        y: ys[o]! / 10,
        angle: as[o]! / 100,
      };
    }
    frames.push({ t: ticks[i]! * REPLAY_TICK_MS, samples });
  }
  return frames;
}

/** approximate stored size in bytes of a packed frame set (for the 24KB gate) */
export function packedSize(p: PackedFrames): number {
  return p.ids.length + p.xs.length + p.ys.length + p.as.length + p.ticks.length + p.counts.length;
}
