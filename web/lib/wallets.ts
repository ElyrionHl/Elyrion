/**
 * Which wallets to offer on "Connect".
 *
 * wagmi discovers every installed extension through EIP-6963 (one connector per wallet, id = its rdns,
 * e.g. "io.metamask"). The generic `injected()` connector (id "injected") talks to `window.ethereum`,
 * which whichever extension loaded last can take over (Rainbow often does), so it is only offered when
 * no wallet announced itself.
 */
export type ConnectorLike = {
  uid: string;
  id: string;
  name: string;
  icon?: string;
  type?: string;
};

export type WalletOption = {
  uid: string;
  name: string;
  icon: string | undefined;
  metamask: boolean;
};

const GENERIC_ID = "injected";
const METAMASK_ID = "io.metamask";

function safeIcon(icon: string | undefined): string | undefined {
  if (!icon) return undefined;
  return /^(data:image\/|https:\/\/)/i.test(icon) ? icon : undefined;
}

export function walletOptions(connectors: readonly ConnectorLike[]): WalletOption[] {
  const seen = new Set<string>();
  const discovered: WalletOption[] = [];
  for (const c of connectors) {
    if (c.id === GENERIC_ID || seen.has(c.id)) continue;
    seen.add(c.id);
    discovered.push({ uid: c.uid, name: c.name, icon: safeIcon(c.icon), metamask: c.id === METAMASK_ID });
  }
  if (discovered.length > 0) {
    return discovered.sort((a, b) => Number(b.metamask) - Number(a.metamask) || a.name.localeCompare(b.name));
  }
  const generic = connectors.find((c) => c.id === GENERIC_ID);
  return generic ? [{ uid: generic.uid, name: "Browser wallet", icon: undefined, metamask: false }] : [];
}
