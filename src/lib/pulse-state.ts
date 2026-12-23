// Reads a person's likely condition from their pulse rate (adult, at rest).

export type PulseTone = "calm" | "normal" | "alert" | "danger";

export interface PulseState {
  id: "deep-rest" | "relaxed" | "normal" | "active" | "tense" | "overload";
  code: string;
  title: string;
  description: string;
  advice: string;
  tone: PulseTone;
}

const STATES: { below: number; state: PulseState }[] = [
  {
    below: 50,
    state: {
      id: "deep-rest",
      code: "DEEP REST",
      title: "深い休息状態",
      description:
        "脈拍がかなりゆっくりです。眠気が強い、深くくつろいでいる、または日頃から運動で心臓が鍛えられている状態と考えられます。",
      advice: "めまいやふらつきがある場合は無理をせず休みましょう。",
      tone: "calm",
    },
  },
  {
    below: 60,
    state: {
      id: "relaxed",
      code: "RELAXED",
      title: "リラックス状態",
      description:
        "副交感神経が優位で、心身ともに落ち着いています。休憩中や就寝前のような穏やかな状態です。",
      advice: "集中したい作業の前なら、軽く体を動かすと切り替えやすくなります。",
      tone: "calm",
    },
  },
  {
    below: 80,
    state: {
      id: "normal",
      code: "NOMINAL",
      title: "平常状態",
      description:
        "安静時として標準的な脈拍です。落ち着いて安定しており、コンディションは良好と考えられます。",
      advice: "このままのペースで問題ありません。",
      tone: "normal",
    },
  },
  {
    below: 100,
    state: {
      id: "active",
      code: "ACTIVE",
      title: "活動・軽い緊張状態",
      description:
        "やや高めの脈拍です。体を動かした直後、集中している、カフェインを摂った、少し緊張しているといった状態が考えられます。",
      advice: "ゆっくり深呼吸を数回すると落ち着きやすくなります。",
      tone: "alert",
    },
  },
  {
    below: 120,
    state: {
      id: "tense",
      code: "TENSE",
      title: "緊張・興奮状態",
      description:
        "安静時としては速い脈拍です。強い緊張や興奮、ストレス、運動後、または体調不良の可能性があります。",
      advice: "座って水分をとり、数分休んでからもう一度測ってみましょう。",
      tone: "alert",
    },
  },
  {
    below: Infinity,
    state: {
      id: "overload",
      code: "OVERLOAD",
      title: "高負荷状態",
      description:
        "非常に速い脈拍です。激しい運動の直後か、強いストレスや動揺がかかっている状態と考えられます。",
      advice: "安静にしていてもこの状態が続く、または胸の痛みや息苦しさがある場合は医療機関に相談してください。",
      tone: "danger",
    },
  },
];

export function classifyPulse(bpm: number): PulseState {
  for (const { below, state } of STATES) {
    if (bpm < below) return state;
  }
  // Unreachable: the last entry is unbounded.
  throw new Error("no pulse state");
}

export type PulseTrend = "rising" | "falling" | "steady";

/** Compares the newest readings with the older ones in the same history. */
export function pulseTrend(history: number[]): PulseTrend {
  if (history.length < 8) return "steady";
  const half = Math.floor(history.length / 2);
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const diff = avg(history.slice(half)) - avg(history.slice(0, half));
  if (diff > 4) return "rising";
  if (diff < -4) return "falling";
  return "steady";
}
