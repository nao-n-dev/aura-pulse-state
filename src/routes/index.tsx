import { createFileRoute } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PulseScanner } from "@/components/PulseScanner";
import { useInstallPrompt } from "@/hooks/use-install-prompt";
import Aurora from "@/components/reactbits/Aurora";
import Noise from "@/components/reactbits/Noise";
import ShinyText from "@/components/reactbits/ShinyText";
import DecryptedText from "@/components/reactbits/DecryptedText";

const TITLE = "PULSE//SCAN — 顔で測る脈拍スキャナー";
const DESCRIPTION =
  "カメラに顔を向けるだけで脈拍を測定。SF映画のようなフェイススキャンで、いまのあなたの状態を読み取ります。";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Index,
});

function Index() {
  const { canInstall, install } = useInstallPrompt();

  return (
    <div className="relative isolate mx-auto flex overflow-x-clip min-h-screen w-full max-w-6xl flex-col gap-5 px-3 py-5 sm:px-6 sm:py-8">
      {/* Ambient backdrop: slow aurora light and a faint film grain. */}
      <div className="pointer-events-none fixed inset-0 -z-10" aria-hidden>
        <Aurora
          colorStops={["var(--aurora-deep)", "var(--hud)", "var(--aurora-deep)", "var(--lock)"]}
          amplitude={0.9}
          blend={0.6}
          speed={0.35}
          layers={2}
          dpr={0.5}
          opacity={0.3}
          mouseInteraction={false}
          className="h-[70vh]"
        />
        <Noise opacity={0.035} fps={10} fixed />
      </div>

      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
        <div className="min-w-0">
          <h1 className="truncate font-display text-2xl font-black tracking-[0.16em] drop-shadow-[0_0_14px_color-mix(in_oklab,var(--hud)_45%,transparent)] sm:text-4xl">
            <ShinyText color="var(--hud)" shineColor="var(--foreground)" speed={2.4} delay={3.5} shineWidth={55}>
              PULSE<span className="[-webkit-text-fill-color:var(--pulse)]">//</span>SCAN
            </ShinyText>
          </h1>
          <p className="hud-label mt-1.5 truncate">
            <DecryptedText
              text="顔を見るだけで脈拍を読み取る"
              animateOn="view"
              sequential
              speed={45}
              characters="アイウエオカキクケコサシスセソタチツテト0123456789"
            />
          </p>
        </div>
        {canInstall && (
          <Button variant="outline" onClick={install} className="shrink-0 font-mono tracking-widest">
            <Download aria-hidden />
            インストール
          </Button>
        )}
      </header>
      <div className="gold-rule" aria-hidden />

      <main className="flex-1">
        <PulseScanner />
      </main>

      <footer className="pb-2 text-xs leading-relaxed text-muted-foreground">
        本アプリは医療機器ではありません。表示される脈拍と状態は目安であり、診断には使用できません。明るい場所で、顔を正面に向けて静止すると精度が上がります。
      </footer>
    </div>
  );
}
