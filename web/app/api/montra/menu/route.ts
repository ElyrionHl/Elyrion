import { json } from "@/lib/api";
import { getLaunchMenu } from "@/lib/montra-server";

export const dynamic = "force-dynamic";

/** Montra's launch menu for HYPE-paired agent tokens: enabled rows (fee tier, anti-snipe), launch fee, on/off. */
export async function GET() {
  return json(await getLaunchMenu());
}
