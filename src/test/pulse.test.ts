import { describe, expect, it } from "vitest";
import { estimatePulse, median, type ColorSample } from "@/lib/rppg";
import { classifyPulse, pulseTrend } from "@/lib/pulse-state";

function synthetic(bpm: number, seconds: number): ColorSample[] {
  const out: ColorSample[] = [];
  let seed = 7;
  const noise = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647 - 0.5;
  };
  const f = bpm / 60;
  for (let i = 0; i < seconds * 30; i++) {
    // Uneven frame timing, slow lighting drift and sensor noise.
    const t = i * (1000 / 30) + noise() * 6;
    const s = Math.sin(2 * Math.PI * f * (t / 1000));
    const drift = 1 + 0.02 * Math.sin(2 * Math.PI * 0.1 * (t / 1000));
    out.push({
      t,
      r: 150 * drift * (1 + 0.002 * s) + noise() * 0.3,
      g: 110 * drift * (1 + 0.008 * s) + noise() * 0.3,
      b: 90 * drift * (1 + 0.003 * s) + noise() * 0.3,
    });
  }
  return out;
}

describe("estimatePulse", () => {
  it.each([55, 72, 96, 130])("finds a %i bpm pulse in face colour samples", (bpm) => {
    const est = estimatePulse(synthetic(bpm, 10));
    expect(est).not.toBeNull();
    expect(Math.abs((est?.bpm ?? 0) - bpm)).toBeLessThanOrEqual(2);
    expect(est?.quality ?? 0).toBeGreaterThan(0.4);
  });

  it("returns nothing with under four seconds of samples", () => {
    expect(estimatePulse(synthetic(72, 3))).toBeNull();
  });

  it("reports low quality when there is no pulse in the samples", () => {
    let seed = 99;
    const noise = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647 - 0.5;
    };
    const flat = synthetic(72, 10).map((s) => ({
      t: s.t,
      r: 150 + noise(),
      g: 110 + noise(),
      b: 90 + noise(),
    }));
    expect(estimatePulse(flat)?.quality ?? 0).toBeLessThan(0.4);
  });
});

describe("median", () => {
  it("ignores a single outlier", () => {
    expect(median([70, 72, 140, 71, 73])).toBe(72);
    expect(median([])).toBeNull();
  });
});

describe("classifyPulse", () => {
  it.each([
    [45, "deep-rest"],
    [55, "relaxed"],
    [60, "normal"],
    [79, "normal"],
    [80, "active"],
    [99, "active"],
    [100, "tense"],
    [119, "tense"],
    [120, "overload"],
    [170, "overload"],
  ] as const)("%i bpm is %s", (bpm, id) => {
    expect(classifyPulse(bpm).id).toBe(id);
  });
});

describe("pulseTrend", () => {
  it("detects a rising, falling and steady pulse", () => {
    expect(pulseTrend([70, 70, 71, 70, 78, 79, 80, 80])).toBe("rising");
    expect(pulseTrend([90, 90, 89, 90, 80, 81, 80, 80])).toBe("falling");
    expect(pulseTrend([70, 71, 70, 72, 71, 70, 72, 71])).toBe("steady");
    expect(pulseTrend([70, 90])).toBe("steady");
  });
});
