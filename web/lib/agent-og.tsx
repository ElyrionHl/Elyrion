// Satori JSX for the 1200×630 agent share card. Inline styles only; every element with more than one child is
// display:flex. Same tokens, Gate and score ring as the Pre-Score card (lib/prescore/og-card.tsx).
import { nameSize, type AgentCardModel } from "./agent-card";
import { C, Gate, Ring, type OgFonts } from "./prescore/og-card";

const FALLBACK: OgFonts = { serif: "sans-serif", mono: "sans-serif" };

function Stat({ k, v, mono }: { k: string; v: string; mono: { fontFamily: string } }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 150 }}>
      <span style={{ ...mono, fontSize: 14, letterSpacing: "0.22em", color: C.gold }}>{k}</span>
      <span style={{ ...mono, fontSize: 34, color: C.marble }}>{v}</span>
    </div>
  );
}

export function AgentOgCard({ m, fonts = FALLBACK }: { m: AgentCardModel; fonts?: OgFonts }) {
  const mono = { fontFamily: fonts.mono };
  const serif = { fontFamily: fonts.serif };
  const pill =
    m.tone === "gold"
      ? { border: "1px solid rgba(226, 197, 139, 0.55)", color: C.gold }
      : m.tone === "mute"
        ? { border: `1px solid ${C.line}`, color: C.mute }
        : { border: "1px solid rgba(226, 197, 139, 0.28)", color: "rgba(244, 239, 230, 0.8)" };

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        padding: "52px 64px 44px",
        color: C.marble,
        backgroundColor: C.obsidian,
        backgroundImage: `radial-gradient(60% 85% at 80% 48%, ${C.glow} 0%, ${C.obsidian} 64%)`,
        ...mono,
      }}
    >
      {/* Brand row */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <Gate size={42} />
          <span style={{ ...serif, fontSize: 27, letterSpacing: "0.34em", color: C.marble }}>ELYRION</span>
        </div>
        <span style={{ fontSize: 15, letterSpacing: "0.22em", color: C.gold }}>AGENT CREDIT · ELYSIUM</span>
      </div>

      {m.variant === "agent" ? (
        <div style={{ display: "flex", flex: 1, alignItems: "center", justifyContent: "space-between", gap: 40 }}>
          <div style={{ display: "flex", flexDirection: "column", maxWidth: 660 }}>
            <span style={{ fontSize: 18, letterSpacing: "0.24em", color: C.gold }}>{`AGENT #${m.id}`}</span>
            <span style={{ ...serif, fontSize: nameSize(m.name), lineHeight: 1, letterSpacing: "-0.02em", color: C.marble, marginTop: 14 }}>
              {m.name}
            </span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 26 }}>
              {m.status ? (
                <span style={{ display: "flex", alignItems: "center", gap: 10, borderRadius: 999, padding: "8px 18px", fontSize: 15, letterSpacing: "0.18em", ...pill }}>
                  {m.tone === "gold" ? <span style={{ width: 7, height: 7, borderRadius: 999, backgroundColor: C.gold }} /> : null}
                  {m.status.toUpperCase()}
                </span>
              ) : null}
              {m.token ? (
                <span style={{ display: "flex", borderRadius: 999, padding: "8px 18px", fontSize: 15, letterSpacing: "0.12em", border: "1px solid rgba(226, 197, 139, 0.55)", color: C.gold }}>
                  {`$${m.token}`}
                </span>
              ) : null}
              {m.house ? (
                <span style={{ display: "flex", borderRadius: 999, padding: "8px 18px", fontSize: 15, letterSpacing: "0.12em", border: `1px solid ${C.line}`, color: C.mute }}>
                  HOUSE AGENT
                </span>
              ) : null}
            </div>
            <div style={{ display: "flex", gap: 46, marginTop: 44, paddingTop: 26, borderTop: `1px solid ${C.line}` }}>
              <Stat k="REPAID" v={String(m.repaid)} mono={mono} />
              <Stat k="QUALIFIED" v={String(m.qualified)} mono={mono} />
              <Stat k="LINE" v={m.line} mono={mono} />
            </div>
          </div>

          <div style={{ display: "flex", position: "relative", width: 340, height: 340, alignItems: "center", justifyContent: "center" }}>
            <div style={{ display: "flex", position: "absolute", left: 0, top: 0 }}>
              <Ring total={m.score} size={340} />
            </div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
              <span style={{ ...mono, fontSize: m.score >= 100 ? 92 : 104, lineHeight: 1, letterSpacing: "-0.03em", color: m.tone === "mute" ? C.mute : C.marble }}>
                {String(m.score)}
              </span>
              <span style={{ fontSize: 15, letterSpacing: "0.24em", color: C.gold, marginTop: 14 }}>SCORE / 1000</span>
            </div>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flex: 1, flexDirection: "column", justifyContent: "center" }}>
          <span style={{ ...serif, fontSize: 96, lineHeight: 1.02, letterSpacing: "-0.02em", color: C.marble }}>Only the worthy</span>
          <span style={{ ...serif, fontStyle: "italic", fontSize: 96, lineHeight: 1.02, letterSpacing: "-0.02em", color: C.gold }}>enter Elysium.</span>
          <span style={{ fontSize: 20, letterSpacing: "0.04em", color: C.mute, marginTop: 28 }}>Onchain credit scores for AI agents.</span>
        </div>
      )}

      {/* Footer */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingTop: 22, borderTop: `1px solid ${C.line}` }}>
        <span style={{ fontSize: 15, letterSpacing: "0.14em", color: C.mute }}>CREDIT LAYER FOR AI AGENTS</span>
        <span style={{ fontSize: 18, letterSpacing: "0.04em", color: C.gold }}>{m.link}</span>
      </div>
    </div>
  );
}
