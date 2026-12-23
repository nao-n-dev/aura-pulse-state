import { createFileRoute } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PulseScanner } from "@/components/PulseScanner";
import { useInstallPrompt } from "@/hooks/use-install-prompt";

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
    <div className="mx-auto flex min-h-screen w-full max-w-6xl flex-col gap-4 px-3 py-4 sm:px-6 sm:py-6">
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
        <div className="min-w-0">
          <h1 className="truncate font-display text-2xl font-black tracking-[0.12em] text-hud text-glow sm:text-3xl">
            PULSE<span className="text-pulse">//</span>SCAN
          </h1>
          <p className="hud-label mt-1 truncate">顔を見るだけで脈拍を読み取る</p>
        </div>
        {canInstall && (
          <Button variant="outline" onClick={install} className="shrink-0 font-mono tracking-widest">
            <Download aria-hidden />
            インストール
          </Button>
        )}
      </header>

      <main className="flex-1">
        <PulseScanner />
      </main>

      <footer className="pb-2 text-xs leading-relaxed text-muted-foreground">
        本アプリは医療機器ではありません。表示される脈拍と状態は目安であり、診断には使用できません。明るい場所で、顔を正面に向けて静止すると精度が上がります。
      </footer>
    </div>
  );
}
