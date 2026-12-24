// Resolves any CSS colour, including design tokens such as "var(--hud)" and
// oklch values, to sRGB channels. The React Bits effects draw on canvas and
// WebGL, which cannot read CSS variables themselves.
export type Rgba = [number, number, number, number];

const cache = new Map<string, Rgba>();
let ctx: CanvasRenderingContext2D | null = null;

export function resolveCssColor(value: string): Rgba | null {
  if (typeof document === "undefined") return null;
  const cached = cache.get(value);
  if (cached) return cached;

  let color = value;
  if (value.includes("var(")) {
    const probe = document.createElement("span");
    probe.style.color = value;
    document.documentElement.appendChild(probe);
    color = getComputedStyle(probe).color;
    probe.remove();
  }

  if (!ctx) {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    ctx = canvas.getContext("2d", { willReadFrequently: true });
  }
  if (!ctx) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = "#000000";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const data = ctx.getImageData(0, 0, 1, 1).data;
  const rgba: Rgba = [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, (data[3] ?? 255) / 255];
  cache.set(value, rgba);
  return rgba;
}
