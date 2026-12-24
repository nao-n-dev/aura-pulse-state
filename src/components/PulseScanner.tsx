import { useCallback, useEffect, useRef, useState } from "react";
import type { FaceLandmarker, NormalizedLandmark } from "@mediapipe/tasks-vision";
import { Activity, Camera, HeartPulse, Power, ScanFace, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { estimatePulse, median, type ColorSample } from "@/lib/rppg";
import { classifyPulse, pulseTrend, type PulseTone, type PulseTrend } from "@/lib/pulse-state";
import { cn } from "@/lib/utils";
import CountUp from "@/components/reactbits/CountUp";
import DecryptedText from "@/components/reactbits/DecryptedText";
import SpotlightCard from "@/components/reactbits/SpotlightCard";
import StarBorder from "@/components/reactbits/StarBorder";

const KANA = "アイウエオカキクケコサシスセソタチツテトナニヌネノ0123456789";

function Label({ text }: { text: string }) {
  return <DecryptedText text={text} animateOn="view" sequential speed={40} />;
}

const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const WINDOW_MS = 12_000; // samples kept for analysis
const LOCK_MS = 8_000; // samples needed before a reading is shown
const FACE_LOST_MS = 900;
const MIN_QUALITY = 0.22;

type Phase = "idle" | "booting" | "searching" | "measuring" | "locked" | "error";

interface Reading {
  bpm: number | null;
  quality: number;
  progress: number;
  fps: number;
}

interface Connection {
  start: number;
  end: number;
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const EMPTY: Reading = { bpm: null, quality: 0, progress: 0, fps: 0 };

const PHASE_LABEL: Record<Phase, string> = {
  idle: "STANDBY",
  booting: "SYSTEM BOOT",
  searching: "SEARCHING FACE",
  measuring: "ANALYZING",
  locked: "PULSE LOCKED",
  error: "ERROR",
};

const PHASE_HINT: Record<Phase, string> = {
  idle: "スキャンを開始すると、カメラで顔を読み取ります。",
  booting: "カメラと顔認識エンジンを起動しています…",
  searching: "顔を枠の中央に向けてください。",
  measuring: "そのまま動かずに。皮膚のわずかな色の変化を解析しています…",
  locked: "脈拍を捕捉しました。計測を続けています。",
  error: "",
};

const TONE_TEXT: Record<PulseTone, string> = {
  calm: "text-hud",
  normal: "text-lock",
  alert: "text-warn",
  danger: "text-pulse",
};

const TONE_BORDER: Record<PulseTone, string> = {
  calm: "border-hud/60",
  normal: "border-lock/60",
  alert: "border-warn/60",
  danger: "border-pulse/70",
};

const TREND_LABEL: Record<PulseTrend, string> = {
  rising: "▲ 上昇中",
  falling: "▼ 下降中",
  steady: "■ 安定",
};

/** Skin patches with strong blood-flow signal: forehead and both cheeks. */
function skinRegions(face: NormalizedLandmark[]): Rect[] {
  const top = face[10];
  const chin = face[152];
  const browL = face[105];
  const browR = face[334];
  const edgeL = face[234];
  const edgeR = face[454];
  const cheekL = face[50];
  const cheekR = face[280];
  if (!top || !chin || !browL || !browR || !edgeL || !edgeR || !cheekL || !cheekR) return [];
  const faceW = Math.abs(edgeR.x - edgeL.x);
  const faceH = Math.abs(chin.y - top.y);
  const browY = Math.min(browL.y, browR.y);
  const fh = browY - top.y;
  const regions: Rect[] = [
    {
      x0: Math.min(browL.x, browR.x),
      x1: Math.max(browL.x, browR.x),
      y0: top.y + fh * 0.2,
      y1: browY - fh * 0.15,
    },
  ];
  for (const c of [cheekL, cheekR]) {
    regions.push({
      x0: c.x - faceW * 0.09,
      x1: c.x + faceW * 0.09,
      y0: c.y - faceH * 0.06,
      y1: c.y + faceH * 0.07,
    });
  }
  return regions;
}

function cssVar(name: string, fallback: string) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

export function PulseScanner() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const waveRef = useRef<HTMLCanvasElement>(null);

  const landmarkerRef = useRef<FaceLandmarker | null>(null);
  const connectionsRef = useRef<{ mesh: Connection[]; oval: Connection[] }>({ mesh: [], oval: [] });
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef(0);
  const runIdRef = useRef(0);
  const phaseRef = useRef<Phase>("idle");

  const [phase, setPhaseState] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [reading, setReading] = useState<Reading>(EMPTY);
  const [history, setHistory] = useState<number[]>([]);

  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);

  const stop = useCallback(() => {
    runIdRef.current++;
    cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    for (const c of [overlayRef.current, waveRef.current]) {
      c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
    }
  }, []);

  useEffect(
    () => () => {
      stop();
      landmarkerRef.current?.close();
      landmarkerRef.current = null;
    },
    [stop],
  );

  const start = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    stop();
    const runId = runIdRef.current;
    setError("");
    setReading(EMPTY);
    setHistory([]);
    setPhase("booting");

    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("no-camera-api");
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
      });
      if (runId !== runIdRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      video.srcObject = stream;
      await video.play();
    } catch (e) {
      if (runId !== runIdRef.current) return;
      const name = e instanceof Error ? e.name : "";
      setError(
        name === "NotAllowedError" || name === "SecurityError"
          ? "カメラの使用が許可されていません。ブラウザの設定でカメラを許可してください。プレビュー画面内で動かない場合は、新しいタブで開いてお試しください。"
          : "カメラを起動できませんでした。カメラが接続されているか、他のアプリで使用中でないかご確認ください。",
      );
      setPhase("error");
      return;
    }

    try {
      if (!landmarkerRef.current) {
        const vision = await import("@mediapipe/tasks-vision");
        const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
        const create = (delegate: "GPU" | "CPU") =>
          vision.FaceLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: MODEL_URL, delegate },
            runningMode: "VIDEO",
            numFaces: 1,
          });
        landmarkerRef.current = await create("GPU").catch(() => create("CPU"));
        connectionsRef.current = {
          mesh: vision.FaceLandmarker.FACE_LANDMARKS_TESSELATION,
          oval: [
            ...vision.FaceLandmarker.FACE_LANDMARKS_FACE_OVAL,
            ...vision.FaceLandmarker.FACE_LANDMARKS_LEFT_EYE,
            ...vision.FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE,
            ...vision.FaceLandmarker.FACE_LANDMARKS_LIPS,
          ],
        };
      }
    } catch (e) {
      console.error(e);
      if (runId !== runIdRef.current) return;
      stop();
      setError("顔認識エンジンを読み込めませんでした。通信環境を確認して、もう一度お試しください。");
      setPhase("error");
      return;
    }
    if (runId !== runIdRef.current) return;
    setPhase("searching");

    const landmarker = landmarkerRef.current;
    const colors = {
      hud: cssVar("--hud", "#22e3e6"),
      pulse: cssVar("--pulse", "#ff3d5e"),
      lock: cssVar("--lock", "#4dff9a"),
    };
    const sampler = document.createElement("canvas");
    const sctx = sampler.getContext("2d", { willReadFrequently: true });

    let samples: ColorSample[] = [];
    let estimates: number[] = [];
    let recent: number[] = [];
    let face: NormalizedLandmark[] | null = null;
    let regions: Rect[] = [];
    let wave: Float64Array | null = null;
    let waveFs = 30;
    let lastVideoTime = -1;
    let lastFaceAt = 0;
    let lastCompute = 0;
    let lastDetectTs = 0;
    let frames = 0;
    let fpsAt = performance.now();
    let fps = 0;
    let quality = 0;

    const sample = (now: number) => {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!sctx || !face || vw === 0) return;
      const sw = 320;
      const sh = Math.round((sw * vh) / vw);
      if (sampler.width !== sw || sampler.height !== sh) {
        sampler.width = sw;
        sampler.height = sh;
      }
      sctx.drawImage(video, 0, 0, sw, sh);
      regions = skinRegions(face);
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (const reg of regions) {
        const x = Math.max(0, Math.floor(reg.x0 * sw));
        const y = Math.max(0, Math.floor(reg.y0 * sh));
        const w = Math.min(sw, Math.ceil(reg.x1 * sw)) - x;
        const h = Math.min(sh, Math.ceil(reg.y1 * sh)) - y;
        if (w < 2 || h < 2) continue;
        const px = sctx.getImageData(x, y, w, h).data;
        for (let i = 0; i < px.length; i += 4) {
          r += px[i] ?? 0;
          g += px[i + 1] ?? 0;
          b += px[i + 2] ?? 0;
        }
        count += px.length / 4;
      }
      if (count > 0) samples.push({ t: now, r: r / count, g: g / count, b: b / count });
    };

    const compute = (now: number) => {
      while (samples.length > 0 && now - (samples[0]?.t ?? now) > WINDOW_MS) samples.shift();
      const first = samples[0];
      const span = first ? now - first.t : 0;
      let bpm: number | null = null;
      if (span >= 5000) {
        const est = estimatePulse(samples);
        if (est) {
          quality = est.quality;
          wave = est.signal;
          waveFs = est.fs;
          if (est.quality >= MIN_QUALITY) {
            estimates.push(est.bpm);
            if (estimates.length > 7) estimates.shift();
          }
        }
        if (span >= LOCK_MS) bpm = median(estimates);
      }
      if (face) setPhase(bpm !== null ? "locked" : "measuring");
      if (bpm !== null) {
        recent.push(Math.round(bpm));
        if (recent.length > 120) recent.shift();
        setHistory([...recent]);
      }
      setReading({
        bpm: bpm !== null ? Math.round(bpm) : null,
        quality: face ? quality : 0,
        progress: Math.min(1, span / LOCK_MS),
        fps,
      });
    };

    const draw = (now: number) => {
      const canvas = overlayRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = Math.round(canvas.clientWidth * dpr);
      const ch = Math.round(canvas.clientHeight * dpr);
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      ctx.clearRect(0, 0, cw, ch);
      const vw = video.videoWidth || 4;
      const vh = video.videoHeight || 3;
      const scale = Math.max(cw / vw, ch / vh);
      const ox = (cw - vw * scale) / 2;
      const oy = (ch - vh * scale) / 2;
      const X = (x: number) => x * vw * scale + ox;
      const Y = (y: number) => y * vh * scale + oy;
      const locked = phaseRef.current === "locked";
      const main = locked ? colors.lock : colors.hud;
      ctx.lineCap = "round";

      if (!face) {
        // Idle reticle while looking for a face.
        const cx = cw / 2;
        const cy = ch / 2;
        const rad = Math.min(cw, ch) * 0.3;
        ctx.strokeStyle = colors.hud;
        ctx.lineWidth = 1.5 * dpr;
        ctx.globalAlpha = 0.35;
        ctx.setLineDash([4 * dpr, 10 * dpr]);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rad * 0.78, rad, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = 3 * dpr;
        const a = now / 500;
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 1.15, a, a + 0.9);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 1.15, a + Math.PI, a + Math.PI + 0.9);
        ctx.stroke();
        ctx.globalAlpha = 1;
        return;
      }

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of face) {
        const x = X(p.x);
        const y = Y(p.y);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      const bw = maxX - minX;
      const bh = maxY - minY;
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;

      const stroke = (conns: Connection[]) => {
        ctx.beginPath();
        for (const c of conns) {
          const a = face?.[c.start];
          const b = face?.[c.end];
          if (!a || !b) continue;
          ctx.moveTo(X(a.x), Y(a.y));
          ctx.lineTo(X(b.x), Y(b.y));
        }
        ctx.stroke();
      };

      // Wireframe mesh.
      ctx.strokeStyle = main;
      ctx.globalAlpha = 0.26;
      ctx.lineWidth = 0.7 * dpr;
      stroke(connectionsRef.current.mesh);
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1.4 * dpr;
      ctx.shadowColor = main;
      ctx.shadowBlur = 10 * dpr;
      stroke(connectionsRef.current.oval);

      // Scan beam sweeping over the face, lighting up nearby mesh points.
      const scanY = minY + bh * (0.5 + 0.5 * Math.sin(now / 700));
      const band = bh * 0.09;
      ctx.fillStyle = main;
      for (const p of face) {
        const d = Math.abs(Y(p.y) - scanY);
        if (d > band) continue;
        ctx.globalAlpha = 1 - d / band;
        ctx.fillRect(X(p.x) - dpr, Y(p.y) - dpr, 2 * dpr, 2 * dpr);
      }
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.moveTo(minX - bw * 0.12, scanY);
      ctx.lineTo(maxX + bw * 0.12, scanY);
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Corner brackets.
      const pad = bw * 0.14;
      const len = bw * 0.16;
      const l = minX - pad;
      const r = maxX + pad;
      const t = minY - pad;
      const b = maxY + pad;
      ctx.globalAlpha = 1;
      ctx.lineWidth = 3 * dpr;
      ctx.lineCap = "square";
      ctx.beginPath();
      ctx.moveTo(l, t + len);
      ctx.lineTo(l, t);
      ctx.lineTo(l + len, t);
      ctx.moveTo(r - len, t);
      ctx.lineTo(r, t);
      ctx.lineTo(r, t + len);
      ctx.moveTo(r, b - len);
      ctx.lineTo(r, b);
      ctx.lineTo(r - len, b);
      ctx.moveTo(l + len, b);
      ctx.lineTo(l, b);
      ctx.lineTo(l, b - len);
      ctx.stroke();

      // Counter-rotating targeting rings.
      const rad = Math.max(bw, bh) * 0.78;
      ctx.lineCap = "butt";
      ctx.lineWidth = 2 * dpr;
      ctx.globalAlpha = 0.7;
      const spin = now / 1400;
      for (let i = 0; i < 3; i++) {
        const a = spin + (i * Math.PI * 2) / 3;
        ctx.beginPath();
        ctx.arc(cx, cy, rad, a, a + 0.7);
        ctx.stroke();
      }
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 6 * dpr;
      ctx.setLineDash([2 * dpr, 9 * dpr]);
      ctx.beginPath();
      ctx.arc(cx, cy, rad * 1.07, -spin * 0.6, -spin * 0.6 + Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Blood-flow sampling regions, glowing with the detected beat.
      let beat = 0;
      if (wave && wave.length > 0) {
        let peak = 1e-9;
        for (const v of wave) peak = Math.max(peak, Math.abs(v));
        const idx = Math.max(0, wave.length - 1 - Math.round(waveFs * 0.3));
        beat = Math.max(0, (wave[idx] ?? 0) / peak);
      }
      ctx.strokeStyle = colors.pulse;
      ctx.fillStyle = colors.pulse;
      ctx.lineWidth = 1.2 * dpr;
      for (const reg of regions) {
        const x = X(reg.x0);
        const y = Y(reg.y0);
        const w = X(reg.x1) - x;
        const h = Y(reg.y1) - y;
        ctx.globalAlpha = 0.1 + beat * 0.35;
        ctx.fillRect(x, y, w, h);
        ctx.globalAlpha = 0.9;
        ctx.strokeRect(x, y, w, h);
      }
      ctx.globalAlpha = 1;
    };

    const drawWave = () => {
      const canvas = waveRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = Math.round(canvas.clientWidth * dpr);
      const ch = Math.round(canvas.clientHeight * dpr);
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      ctx.clearRect(0, 0, cw, ch);
      ctx.strokeStyle = colors.pulse;
      ctx.lineWidth = 2 * dpr;
      ctx.lineJoin = "round";
      ctx.shadowColor = colors.pulse;
      ctx.shadowBlur = 8 * dpr;
      ctx.beginPath();
      const n = wave && face ? Math.min(wave.length, Math.round(waveFs * 7)) : 0;
      if (!wave || n < 2) {
        ctx.globalAlpha = 0.4;
        ctx.moveTo(0, ch / 2);
        ctx.lineTo(cw, ch / 2);
      } else {
        const from = wave.length - n;
        let peak = 1e-9;
        for (let i = from; i < wave.length; i++) peak = Math.max(peak, Math.abs(wave[i] ?? 0));
        for (let i = 0; i < n; i++) {
          const x = (i / (n - 1)) * cw;
          const y = ch / 2 - ((wave[from + i] ?? 0) / peak) * ch * 0.4;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
    };

    const tick = () => {
      if (runId !== runIdRef.current) return;
      rafRef.current = requestAnimationFrame(tick);
      if (video.readyState < 2 || video.videoWidth === 0) return;
      const now = performance.now();

      if (video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        frames++;
        const ts = Math.max(now, lastDetectTs + 1);
        lastDetectTs = ts;
        const found = landmarker.detectForVideo(video, ts).faceLandmarks[0];
        if (found && found.length > 0) {
          face = found;
          lastFaceAt = now;
          sample(now);
        } else if (face && now - lastFaceAt > FACE_LOST_MS) {
          face = null;
          regions = [];
          samples = [];
          estimates = [];
          wave = null;
          quality = 0;
          setPhase("searching");
        }
      }
      if (now - fpsAt >= 1000) {
        fps = Math.round((frames * 1000) / (now - fpsAt));
        frames = 0;
        fpsAt = now;
      }
      draw(now);
      drawWave();
      if (now - lastCompute >= 500) {
        lastCompute = now;
        compute(now);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [setPhase, stop]);

  const handleStop = useCallback(() => {
    stop();
    setPhase("idle");
    setReading(EMPTY);
  }, [setPhase, stop]);

  const running = phase === "searching" || phase === "measuring" || phase === "locked";
  const state = reading.bpm !== null ? classifyPulse(reading.bpm) : null;
  const trend = pulseTrend(history.slice(-20));
  const stats =
    history.length > 0
      ? {
          min: Math.min(...history),
          max: Math.max(...history),
          avg: Math.round(history.reduce((a, b) => a + b, 0) / history.length),
        }
      : null;
  const qualityPct = Math.round(Math.min(1, reading.quality / 0.7) * 100);
  const marker = reading.bpm !== null ? Math.min(100, Math.max(0, ((reading.bpm - 40) / 120) * 100)) : null;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
      {/* Scanner viewport */}
      <section className="hud-panel flex overflow-hidden p-2.5 sm:p-4" aria-label="フェイススキャナー">
        <StarBorder
          as="div"
          color={phase === "locked" ? "var(--lock)" : phase === "error" ? "var(--pulse)" : "var(--hud)"}
          trailColor="var(--gold)"
          backgroundColor="transparent"
          radius={0}
          thickness={2}
          duration={running ? 5 : 9}
          stars={2}
          trailLength={0.45}
          glow={0.8}
          hover="none"
          clickPulse={false}
          className="flex w-full items-stretch gap-0 p-0.5 font-normal"
        >
        <div className="relative aspect-[3/4] w-full overflow-hidden bg-background sm:aspect-[4/3] lg:aspect-auto lg:min-h-[560px]">
          <video
            ref={videoRef}
            playsInline
            muted
            className={cn(
              "absolute inset-0 h-full w-full -scale-x-100 object-cover transition-opacity duration-700",
              running ? "opacity-80" : "opacity-0",
            )}
          />
          <canvas ref={overlayRef} className="absolute inset-0 h-full w-full -scale-x-100" />

          {/* Scanlines and vignette */}
          <div className="pointer-events-none absolute inset-0 bg-[repeating-linear-gradient(0deg,transparent_0,transparent_3px,color-mix(in_oklab,var(--hud)_7%,transparent)_4px)]" />
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_45%,var(--background)_115%)]" />
          {running && (
            <div className="pointer-events-none absolute inset-x-0 top-0 h-[9%] animate-sweep bg-linear-to-b from-transparent to-hud/15" />
          )}

          {/* Corner readouts */}
          <div className="pointer-events-none absolute inset-0 flex flex-col justify-between p-3 font-mono text-xs sm:p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div
                  data-testid="phase"
                  className={cn(
                    "flex items-center gap-2 tracking-[0.2em] text-glow",
                    phase === "locked" ? "text-lock" : phase === "error" ? "text-pulse" : "text-hud",
                  )}
                >
                  <span className={cn("size-2 bg-current", running && phase !== "locked" && "animate-blink")} />
                  {PHASE_LABEL[phase]}
                </div>
                <div className="mt-1 text-gold/80">
                  <Label text="BIO-SCAN UNIT 07" />
                </div>
              </div>
              <div className="text-right text-muted-foreground">
                <div>{running ? `${reading.fps} FPS` : "-- FPS"}</div>
                <div>rPPG / POS</div>
              </div>
            </div>
            <div>
              <div className="mb-2 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
                <p className="font-sans text-sm text-foreground/90">{PHASE_HINT[phase]}</p>
                {running && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleStop}
                    className="pointer-events-auto shrink-0 font-mono tracking-widest"
                  >
                    <Power aria-hidden />
                    停止
                  </Button>
                )}
              </div>
              <div className="h-1 w-full bg-secondary">
                <div
                  className={cn("h-full transition-[width] duration-500", phase === "locked" ? "bg-lock" : "bg-hud")}
                  style={{ width: `${running ? reading.progress * 100 : 0}%` }}
                />
              </div>
            </div>
          </div>

          {/* Start / error overlay */}
          {(phase === "idle" || phase === "error" || phase === "booting") && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 p-6 text-center">
              {phase === "error" ? (
                <TriangleAlert className="size-14 text-pulse" aria-hidden />
              ) : (
                <ScanFace
                  className={cn("size-20 text-hud text-glow", phase === "booting" && "animate-pulse")}
                  strokeWidth={1}
                  aria-hidden
                />
              )}
              {phase === "error" && (
                <p role="alert" className="max-w-sm text-sm leading-relaxed text-foreground">
                  {error}
                </p>
              )}
              {phase !== "booting" && (
                <StarBorder
                  onClick={start}
                  color="var(--hud)"
                  trailColor="var(--gold)"
                  backgroundColor="color-mix(in oklab, var(--card) 85%, transparent)"
                  textColor="var(--hud)"
                  borderColor="color-mix(in oklab, var(--hud) 35%, transparent)"
                  radius={4}
                  thickness={1.5}
                  duration={3.2}
                  stars={2}
                  glow={1}
                  sparkle
                  hover="brighten"
                  className="box-glow px-9 py-4 font-display text-sm font-bold tracking-[0.28em] focus-visible:outline-ring [&_svg]:size-4"
                >
                  <Camera aria-hidden />
                  {phase === "error" ? "もう一度試す" : "スキャン開始"}
                </StarBorder>
              )}
              {phase === "idle" && (
                <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                  映像はこの端末の中だけで解析され、外部に送信・保存されません。
                </p>
              )}
            </div>
          )}

        </div>
        </StarBorder>
      </section>

      {/* Readouts */}
      <div className="flex min-w-0 flex-col gap-5">
        <SpotlightCard
          role="region"
          aria-label="脈拍"
          spotlightColor="var(--hud)"
          intensity={0.12}
          spotlightSize={280}
          borderGlow={0.7}
          className="hud-panel p-6"
        >
          <div className="flex items-center justify-between">
            <span className="hud-label">
              <Label text="Heart Rate" />
            </span>
            <span className="hud-label">{reading.bpm !== null ? TREND_LABEL[trend] : "NO DATA"}</span>
          </div>
          <div className="mt-2 flex items-end gap-3">
            <HeartPulse
              className={cn("mb-3 size-9 shrink-0 text-pulse", reading.bpm !== null && "animate-beat")}
              style={reading.bpm !== null ? { animationDuration: `${60 / reading.bpm}s` } : undefined}
              aria-hidden
            />
            <span
              data-testid="bpm"
              className="font-display text-7xl leading-none font-black text-foreground text-glow tabular-nums sm:text-8xl"
            >
              {reading.bpm !== null ? (
                <CountUp to={reading.bpm} duration={0.7} trigger="load" easing="expo" />
              ) : (
                "--"
              )}
            </span>
            <span className="mb-2 font-mono text-lg tracking-widest text-muted-foreground">BPM</span>
          </div>
          <canvas ref={waveRef} className="mt-5 h-20 w-full border-y border-border bg-background/60" />
          <div className="mt-5 grid grid-cols-3 gap-2.5 font-mono">
            {(
              [
                ["MIN", stats?.min],
                ["AVG", stats?.avg],
                ["MAX", stats?.max],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="border border-border bg-background/50 px-3 py-2">
                <div className="hud-label text-gold/80">{label}</div>
                <div className="text-xl text-foreground tabular-nums">{value ?? "--"}</div>
              </div>
            ))}
          </div>
          <div className="mt-5">
            <div className="flex items-center justify-between">
              <span className="hud-label flex items-center gap-1.5">
                <Activity className="size-3.5" aria-hidden />
                <Label text="Signal" />
              </span>
              <span className="font-mono text-xs text-muted-foreground tabular-nums">{qualityPct}%</span>
            </div>
            <div className="mt-1.5 grid grid-cols-12 gap-1" aria-hidden>
              {Array.from({ length: 12 }, (_, i) => (
                <span
                  key={i}
                  className={cn("h-2", i < Math.round(qualityPct / (100 / 12)) ? "bg-hud" : "bg-secondary")}
                />
              ))}
            </div>
            {running && reading.progress >= 1 && reading.bpm === null && (
              <p className="mt-2 text-xs leading-relaxed text-warn">
                信号が弱くなっています。明るい場所で、顔を動かさずにお試しください。
              </p>
            )}
          </div>
        </SpotlightCard>

        <SpotlightCard
          role="region"
          aria-label="状態の解析"
          aria-live="polite"
          spotlightColor="var(--hud)"
          intensity={0.12}
          spotlightSize={280}
          borderGlow={0.7}
          className={cn("hud-panel border-l-4 p-6", state ? TONE_BORDER[state.tone] : "border-border")}
        >
          <div className="flex items-center justify-between">
            <span className="hud-label">
              <Label text="Condition" />
            </span>
            <span className={cn("font-mono text-xs tracking-[0.2em]", state ? TONE_TEXT[state.tone] : "text-muted-foreground")}>
              {state?.code ?? "AWAITING DATA"}
            </span>
          </div>
          <h2
            data-testid="condition"
            className={cn("mt-2 text-2xl font-bold text-glow", state ? TONE_TEXT[state.tone] : "text-muted-foreground")}
          >
            <DecryptedText
              key={state?.code ?? "none"}
              text={state?.title ?? "解析待ち"}
              animateOn="view"
              sequential
              speed={55}
              characters={KANA}
            />
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-foreground/90">
            {state?.description ?? "脈拍を捕捉すると、その数値からいまの状態を読み取って表示します。"}
          </p>
          {state && <p className="mt-2 text-sm leading-relaxed text-muted-foreground">▸ {state.advice}</p>}

          <div className="gold-rule mt-5" aria-hidden />
          <div className="mt-5">
            <div className="relative h-2 bg-linear-to-r from-hud via-lock via-35% to-pulse">
              {marker !== null && (
                <span
                  className="absolute -top-1.5 h-5 w-1 -translate-x-1/2 bg-foreground box-glow transition-[left] duration-500"
                  style={{ left: `${marker}%` }}
                />
              )}
            </div>
            <div className="mt-1.5 flex justify-between font-mono text-[0.65rem] text-muted-foreground">
              <span>40</span>
              <span>60</span>
              <span>80</span>
              <span>100</span>
              <span>120</span>
              <span>140</span>
              <span>160</span>
            </div>
          </div>
        </SpotlightCard>
      </div>
    </div>
  );
}
