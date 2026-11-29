import { Footer, type FooterAddress } from "@/components/brand/Footer";
import { ConnectButton } from "@/components/ConnectButton";
import { Providers } from "@/components/Providers";
import { Nav } from "@/components/brand/Nav";
import { SmoothScroll } from "@/components/brand/SmoothScroll";
import { CleanHash } from "@/components/brand/CleanHash";
import { SiteLedger } from "@/components/brand/LiveLedger";
import { AskEly } from "@/components/AskEly";
import { explorerAddressUrl } from "@/lib/chain";
import { readConfig } from "@/lib/contracts";
import { ELYR_ADDRESS } from "@/lib/elyr";

/** Explorer link for the treasury wallet (the pool when unset), for the Live Ledger's treasury line. */
function treasuryHref(): string | undefined {
  const { treasury, pool } = readConfig();
  const a = treasury ?? pool;
  return a ? explorerAddressUrl(a) : undefined;
}

/** Configured contract addresses for the footer. Unset ones are left out. */
function footerAddresses(): FooterAddress[] {
  const { identity, pool, treasury } = readConfig();
  const rows: [string, string | undefined][] = [
    ["Identity registry", identity],
    ["Credit pool", pool],
    ["Treasury wallet", treasury],
    ["$ELYR token", ELYR_ADDRESS],
  ];
  return rows
    .filter((r): r is [string, string] => !!r[1])
    .map(([label, value]) => ({ label, value, href: explorerAddressUrl(value) }));
}

/**
 * Shared chrome for every public page (landing, board, agent, docs, lend…).
 * On a page with a full-bleed hero (`[data-hero]`), the nav overlays it; see
 * `.site-shell:has([data-hero])` in globals.css.
 */
export default function SiteLayout({ children }: LayoutProps<"/">) {
  return (
    <Providers>
      <div className="site-shell relative flex min-h-dvh flex-1 flex-col">
        <SmoothScroll />
        <CleanHash />
        <Nav className="site-nav" action={<ConnectButton />} />
        <main id="main" className="flex-1">
          {children}
        </main>
        <SiteLedger treasuryHref={treasuryHref()} />
        <Footer addresses={footerAddresses()} />
        <AskEly />
      </div>
    </Providers>
  );
}
