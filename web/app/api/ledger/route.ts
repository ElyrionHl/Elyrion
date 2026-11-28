import { json } from "@/lib/api";
import { getLedger } from "@/lib/indexer";

export const dynamic = "force-dynamic";

/** Live Ledger feed: latest Elyrion events (newest first), chain head and the treasury deposit. */
export async function GET() {
  return json(await getLedger());
}
