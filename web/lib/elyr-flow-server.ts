import type { Address } from "viem";
import { makePublicClient } from "./chain";
import { ELYR_ADDRESS } from "./elyr";
import { parseElyrFees, type ElyrFees } from "./elyr-flow";
import { MONTRA_API } from "./montra";

export interface ElyrFlow {
  /** Montra's figures; null when Montra could not be read. */
  fees: ElyrFees | null;
  /** The treasury wallet's HYPE balance; null when it could not be read. */
  treasuryHype: bigint | null;
}

/** $ELYR creator fees waiting at Montra and the treasury's HYPE, each read on its own so one failing keeps the other. */
export async function getElyrFlow(treasury: Address | undefined): Promise<ElyrFlow> {
  const fees = (async () => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5_000);
    try {
      const res = await fetch(`${MONTRA_API}/api/tokens/${ELYR_ADDRESS.toLowerCase()}`, {
        signal: ctl.signal,
        headers: { accept: "application/json" },
        next: { revalidate: 30 },
      });
      return res.ok ? parseElyrFees(await res.json()) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  })();
  const balance = treasury
    ? makePublicClient({ timeout: 5_000, retryCount: 1 })
        .getBalance({ address: treasury })
        .catch(() => null)
    : Promise.resolve(null);
  const [f, b] = await Promise.all([fees, balance]);
  return { fees: f, treasuryHype: b };
}
