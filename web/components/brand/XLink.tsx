/** Elyrion's official X account. */
export const X_HANDLE = "@elyrionapp";
export const X_URL = "https://x.com/elyrionapp";

/** The X mark (monochrome, currentColor). */
export function XGlyph({ size = 14 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

/** Round icon link to Elyrion on X, for the nav. */
export function XIconLink({ className }: { className?: string }) {
  return (
    <a
      href={X_URL}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Elyrion on X (${X_HANDLE})`}
      title={`${X_HANDLE} on X`}
      className={[
        "grid size-9 shrink-0 place-items-center rounded-full border border-line text-marble/80 transition-colors duration-500 hover:border-gold/60 hover:text-gold",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <XGlyph size={13} />
    </a>
  );
}

/** "Follow @elyrionapp on X ↗", for the footer. */
export function XFollowLink() {
  return (
    <a
      href={X_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex w-fit items-center gap-2.5 font-mono text-[11px] tracking-[0.12em] text-marble/75 uppercase transition-colors duration-500 hover:text-gold"
    >
      <XGlyph size={12} />
      Follow {X_HANDLE} ↗
    </a>
  );
}
