import { shortAddr } from "./format";

/** A line's backer in words: "Self", "Treasury", "$ELYR lane", or the short address. Case-insensitive. */
export function backerLabel(backer: string, opts: { selfBacked?: boolean; treasury?: string; elyrBacker?: string } = {}): string {
  const b = backer.toLowerCase();
  if (opts.selfBacked) return "Self";
  if (opts.elyrBacker && b === opts.elyrBacker.toLowerCase()) return "$ELYR lane";
  if (opts.treasury && b === opts.treasury.toLowerCase()) return "Treasury";
  return shortAddr(backer);
}
