import type { Metadata } from "next";
import { Reveal } from "@/components/brand/Reveal";
import { PageHead } from "@/components/PageHead";
import { RELEASES, ROADMAP, ROADMAP_NOTE } from "@/lib/changelog";

export const metadata: Metadata = {
  title: "Changelog & roadmap",
  description: "What shipped on Elyrion, and what we build next. Built in public.",
};

const REPO = "https://github.com/ElyrionHl/Elyrion/blob/main";

/** Built in public: the changelog (newest first) and the roadmap, both from lib/changelog.ts. */
export default function ChangelogPage() {
  return (
    <>
      <PageHead
        eyebrow="Built in public"
        title={
          <>
            Changelog &amp; <em>roadmap</em>.
          </>
        }
        aside={
          <>
            What shipped, and what comes next. Also on GitHub as{" "}
            <a href={`${REPO}/CHANGELOG.md`} target="_blank" rel="noopener noreferrer" className="text-gold hover:text-marble">
              CHANGELOG.md
            </a>{" "}
            and{" "}
            <a href={`${REPO}/ROADMAP.md`} target="_blank" rel="noopener noreferrer" className="text-gold hover:text-marble">
              ROADMAP.md
            </a>
            .
          </>
        }
      />

      <section aria-labelledby="roadmap" className="mx-auto max-w-[1240px] px-4 pt-14 sm:px-8 md:pt-20">
        <Reveal>
          <h2 id="roadmap" className="display text-[36px] sm:text-[44px]">
            What we <em>build next</em>
          </h2>
        </Reveal>
        <div className="mt-8 grid gap-4 md:grid-cols-3">
          {ROADMAP.map((s, i) => (
            <Reveal key={s.stage} delay={0.06 * i}>
              <div className={`h-full rounded-[22px] border bg-obsidian-2 p-6 ${i === 0 ? "border-gold/60" : "border-line"}`}>
                <span
                  className={`inline-block rounded-full px-3 py-1 font-mono text-[11px] tracking-[0.2em] uppercase ${
                    i === 0 ? "bg-gold text-ink" : "border border-gold/40 text-gold"
                  }`}
                >
                  {s.stage}
                </span>
                <h3 className="display mt-4 text-[24px]">{s.title}</h3>
                <ul className="mt-3 grid">
                  {s.items.map((it) => (
                    <li key={it.name} className="border-t border-line py-3">
                      <p className="font-mono text-[13.5px] text-marble">{it.name}</p>
                      <p className="mt-1 text-[13.5px] leading-relaxed text-mute">{it.what}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </Reveal>
          ))}
        </div>
        <p className="mt-5 text-[12.5px] text-mute">{ROADMAP_NOTE}</p>
      </section>

      <section aria-labelledby="changelog" className="mx-auto max-w-[1240px] px-4 py-14 sm:px-8 md:py-20">
        <Reveal>
          <h2 id="changelog" className="display text-[36px] sm:text-[44px]">
            What <em>shipped</em>
          </h2>
        </Reveal>
        <ol className="mt-8 grid gap-10">
          {RELEASES.map((r) => (
            <li key={r.date} className="grid gap-4 md:grid-cols-[200px_minmax(0,1fr)] md:gap-10">
              <Reveal>
                <p className="num text-[13px] tracking-[0.12em] text-gold">{r.date}</p>
                <p className="display mt-2 text-[24px]">{r.title}</p>
              </Reveal>
              <Reveal delay={0.06}>
                <ul className="grid gap-px overflow-hidden rounded-[18px] border border-line bg-line">
                  {r.items.map((it) => (
                    <li key={it} className="bg-obsidian-2 px-5 py-4 text-[14px] leading-relaxed text-marble/85">
                      {it}
                    </li>
                  ))}
                </ul>
              </Reveal>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
