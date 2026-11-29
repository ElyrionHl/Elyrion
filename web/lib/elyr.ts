import { getAddress } from "viem";
import { montraTokenUrl } from "./montra";

/**
 * The official $ELYR token: Elyrion (ELYR), launched on Montra on 2026-11-29. Checked on chain: a Montra launch token
 * (a clone the factory initialized) whose socials name elyrion.app and x.com/elyrionapp. Anything else is not $ELYR.
 */
export const ELYR_ADDRESS = getAddress("0x18820666d00495b9d4bba1e397d793eece631099");
export const ELYR_MONTRA_URL = montraTokenUrl(ELYR_ADDRESS);
