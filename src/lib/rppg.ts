// Remote photoplethysmography: turns the average skin colour of a face over
// time into a pulse rate. Pure functions, no browser APIs.

export interface ColorSample {
  /** Timestamp in milliseconds. */
  t: number;
  r: number;
  g: number;
  b: number;
}

export interface PulseEstimate {
  bpm: number;
  /** 0..1: share of the heart-rate band's energy that sits in the peak. */
  quality: number;
  /** Cleaned pulse wave, sampled at `fs`. */
  signal: Float64Array;
  fs: number;
}

export const MIN_BPM = 42;
export const MAX_BPM = 200;
const FS = 30;

function resample(samples: ColorSample[], fs: number) {
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (!first || !last) return null;
  const n = Math.floor(((last.t - first.t) / 1000) * fs) + 1;
  if (n < 2) return null;
  const r = new Float64Array(n);
  const g = new Float64Array(n);
  const b = new Float64Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = first.t + (i * 1000) / fs;
    while (j < samples.length - 2 && (samples[j + 1]?.t ?? Infinity) < t) j++;
    const a = samples[j];
    const c = samples[j + 1];
    if (!a || !c) break;
    const span = c.t - a.t;
    const k = span > 0 ? Math.min(1, Math.max(0, (t - a.t) / span)) : 0;
    r[i] = a.r + (c.r - a.r) * k;
    g[i] = a.g + (c.g - a.g) * k;
    b[i] = a.b + (c.b - a.b) * k;
  }
  return { r, g, b };
}

/** POS (plane-orthogonal-to-skin) projection, Wang et al. 2017. */
function pos(r: Float64Array, g: Float64Array, b: Float64Array, fs: number) {
  const n = r.length;
  const win = Math.min(n, Math.round(1.6 * fs));
  const out = new Float64Array(n);
  const s1 = new Float64Array(win);
  const s2 = new Float64Array(win);
  for (let start = 0; start + win <= n; start++) {
    let mr = 0;
    let mg = 0;
    let mb = 0;
    for (let i = 0; i < win; i++) {
      mr += r[start + i] ?? 0;
      mg += g[start + i] ?? 0;
      mb += b[start + i] ?? 0;
    }
    mr /= win;
    mg /= win;
    mb /= win;
    if (mr <= 0 || mg <= 0 || mb <= 0) continue;
    let m1 = 0;
    let m2 = 0;
    for (let i = 0; i < win; i++) {
      const rn = (r[start + i] ?? 0) / mr;
      const gn = (g[start + i] ?? 0) / mg;
      const bn = (b[start + i] ?? 0) / mb;
      const a = gn - bn;
      const c = -2 * rn + gn + bn;
      s1[i] = a;
      s2[i] = c;
      m1 += a;
      m2 += c;
    }
    m1 /= win;
    m2 /= win;
    let v1 = 0;
    let v2 = 0;
    for (let i = 0; i < win; i++) {
      v1 += ((s1[i] ?? 0) - m1) ** 2;
      v2 += ((s2[i] ?? 0) - m2) ** 2;
    }
    const alpha = v2 > 0 ? Math.sqrt(v1 / v2) : 0;
    const mh = m1 + alpha * m2;
    for (let i = 0; i < win; i++) {
      out[start + i] = (out[start + i] ?? 0) + (s1[i] ?? 0) + alpha * (s2[i] ?? 0) - mh;
    }
  }
  return out;
}

function movingAverage(x: Float64Array, width: number) {
  const n = x.length;
  const out = new Float64Array(n);
  const half = Math.max(0, Math.floor(width / 2));
  let sum = 0;
  let lo = 0;
  let hi = -1;
  for (let i = 0; i < n; i++) {
    const wantLo = Math.max(0, i - half);
    const wantHi = Math.min(n - 1, i + half);
    while (hi < wantHi) sum += x[++hi] ?? 0;
    while (lo < wantLo) sum -= x[lo++] ?? 0;
    out[i] = sum / (hi - lo + 1);
  }
  return out;
}

/**
 * Estimates the pulse from face colour samples. Needs about five seconds of
 * samples; returns null when there is not enough data.
 */
export function estimatePulse(samples: ColorSample[]): PulseEstimate | null {
  const rs = resample(samples, FS);
  if (!rs || rs.r.length < FS * 4) return null;
  const raw = pos(rs.r, rs.g, rs.b, FS);
  const n = raw.length;

  // Band-limit: remove drift slower than ~0.7 Hz, smooth jitter above ~4 Hz.
  const trend = movingAverage(raw, Math.round(FS * 1.2));
  const detrended = new Float64Array(n);
  for (let i = 0; i < n; i++) detrended[i] = (raw[i] ?? 0) - (trend[i] ?? 0);
  const signal = movingAverage(detrended, 5);

  let total = 0;
  let best = 0;
  let bestBpm = 0;
  const step = 0.5;
  const powers: number[] = [];
  for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += step) {
    const w = (2 * Math.PI * (bpm / 60)) / FS;
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
      const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
      const v = (signal[i] ?? 0) * hann;
      re += v * Math.cos(w * i);
      im -= v * Math.sin(w * i);
    }
    const p = re * re + im * im;
    powers.push(p);
    total += p;
    if (p > best) {
      best = p;
      bestBpm = bpm;
    }
  }
  if (total <= 0 || bestBpm === 0) return null;

  let near = 0;
  powers.forEach((p, i) => {
    const bpm = MIN_BPM + i * step;
    if (Math.abs(bpm - bestBpm) <= 6) near += p;
  });

  return { bpm: bestBpm, quality: near / total, signal, fs: FS };
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const a = sorted[mid];
  const b = sorted[mid - 1];
  if (a === undefined) return null;
  return sorted.length % 2 === 1 || b === undefined ? a : (a + b) / 2;
}
