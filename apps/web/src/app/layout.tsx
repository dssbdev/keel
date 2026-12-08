import type { Metadata, Viewport } from "next";
import Script from "next/script";
import "./globals.css";
import { isDemoDb } from "@bt/db";
import { NavRail } from "@/components/nav-rail";
import { MobileTabs, MobileTop } from "@/components/mobile-nav";
import { GlobalSearch } from "@/components/global-search";
import { QuickAdd } from "@/components/quick-add";
import { ConfirmHost, ValidityHost } from "@/components/fields";
import { TooltipLayer } from "@/components/tooltip-layer";
import { APP_NAME } from "@/components/nav-items";
import { getNavCounts, inboxApplied } from "@/lib/nav-counts";

export const metadata: Metadata = {
  title: { default: APP_NAME, template: `%s · ${APP_NAME}` },
  description: "Personal money: what comes in, where it goes, what each euro is for.",
};

// Every page reads the live database (and the layout applies Claude's inbox): never prerender.
export const dynamic = "force-dynamic";

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

// Theme before paint: stored preference wins, else the system setting.
const themeScript = `(function(){try{var t=localStorage.getItem("bt-theme");if(t==="dark"||(!t&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.classList.add("dark")}catch(e){}})()`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await inboxApplied(); // Claude's queued changes land before the counts are read
  const counts = await getNavCounts();
  const demo = isDemoDb();
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <Script id="bt-theme" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: themeScript }} />
        <div className="flex h-dvh overflow-hidden">
          <NavRail counts={counts} demo={demo} />
          <main className="min-w-0 flex-1 overflow-y-auto px-4 pb-24 pt-4 [scrollbar-gutter:stable] md:px-8 md:py-6">
            <MobileTop demo={demo} />
            {children}
          </main>
        </div>
        <MobileTabs counts={counts} />
        <GlobalSearch />
        <QuickAdd />
        <ConfirmHost />
        <ValidityHost />
        <TooltipLayer />
      </body>
    </html>
  );
}
