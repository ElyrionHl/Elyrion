import { displayName, STATUS_LABEL } from "./board";
import type { AgentRow } from "./indexer";

/*
 * Embeddable score badges: plain SVG strings (no fonts to load), so they render in GitHub READMEs, docs and any
 * <img>. Two styles: "flat" (20 px high, like a shields.io badge) and "card" (420×132, for websites).
 * Text is measured with a monospace stack, ~0.62em per character.
 */

export type BadgeStyle = "flat" | "card";

export interface BadgeData {
  id: number;
  /** null when the agent could not be read. */
  known: boolean;
  name: string;
  score: number;
  repaid: number;
  status: string;
  defaulted: boolean;
  host: string;
}

const GOLD = "#e2c58b";
const GOLD2 = "#b8925a";
const GOLD_DEEP = "#8a6a3c";
const OBSIDIAN = "#0b0a08";
const MARBLE = "#f4efe6";
const MUTE = "#8f8a80";
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'DejaVu Sans Mono',monospace";
const SERIF = "'Instrument Serif',Georgia,'Times New Roman',serif";

export function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Width of `s` in a monospace face at `size` px (with letter spacing `track` px per character). */
export function textWidth(s: string, size: number, track = 0): number {
  const n = [...s].length;
  return Math.ceil(n * (size * 0.62 + track));
}

export function badgeData(a: AgentRow | null, id: number, host = "elyrion.app"): BadgeData {
  if (!a) return { id, known: false, name: `Agent #${id}`, score: 0, repaid: 0, status: "", defaulted: false, host };
  return {
    id,
    known: true,
    name: displayName(a.name, id),
    score: a.defaulted ? 0 : Math.max(0, Math.min(1000, a.score)),
    repaid: a.repaidCount,
    status: STATUS_LABEL[a.status],
    defaulted: a.defaulted,
    host,
  };
}

/** The right half of the flat badge, e.g. "SCORE 15 · 1 REPAID". */
export function flatValue(d: BadgeData): string {
  if (!d.known) return "SCORE —";
  if (d.defaulted) return "DEFAULTED";
  return `SCORE ${d.score} · ${d.repaid} REPAID`;
}

const gate = (x: number, y: number, s: number, color: string) =>
  `<g transform="translate(${x} ${y}) scale(${s / 100})" fill="none" stroke="${color}" stroke-width="${(1.3 * 100) / s}" stroke-linecap="round">` +
  `<path d="M22 92 V44 A28 28 0 0 1 78 44 V92"/><path d="M34 92 V48 A16 16 0 0 1 50 32"/><path d="M66 92 V48 A16 16 0 0 0 50 32"/>` +
  `<line x1="12" y1="92" x2="88" y2="92"/><circle cx="50" cy="60" r="5" fill="${color}" stroke="none"/></g>`;

/** shields-style badge: dark "ELYRION" half with the Gate, gold value half. */
export function flatBadge(d: BadgeData): string {
  const h = 20;
  const label = "ELYRION";
  const value = flatValue(d);
  const lw = 26 + textWidth(label, 10, 1.2) + 8;
  const vw = 16 + textWidth(value, 10, 0.6);
  const w = lw + vw;
  const title = escapeXml(d.known ? `${d.name}: Elyrion score ${d.score}/1000, ${d.repaid} repaid` : `Agent #${d.id} on Elyrion`);
  const right = d.defaulted || !d.known ? `fill="#3a3733"` : `fill="url(#gv)"`;
  const vColor = d.defaulted || !d.known ? MARBLE : OBSIDIAN;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${title}">` +
    `<title>${title}</title>` +
    `<defs><linearGradient id="gv" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${GOLD}"/><stop offset="1" stop-color="${GOLD2}"/></linearGradient>` +
    `<clipPath id="r"><rect width="${w}" height="${h}" rx="4"/></clipPath></defs>` +
    `<g clip-path="url(#r)"><rect width="${lw}" height="${h}" fill="${OBSIDIAN}"/><rect x="${lw}" width="${vw}" height="${h}" ${right}/></g>` +
    gate(6, 3, 14, GOLD) +
    `<text x="25" y="14" font-family="${MONO}" font-size="10" letter-spacing="1.2" fill="${MARBLE}">${label}</text>` +
    `<text x="${lw + 8}" y="14" font-family="${MONO}" font-size="10" font-weight="700" letter-spacing="0.6" fill="${vColor}">${escapeXml(value)}</text>` +
    `</svg>`
  );
}

/** 420×132 card: score ring, agent number and name, record, host. */
export function cardBadge(d: BadgeData): string {
  const w = 420;
  const h = 132;
  const r = 40;
  const cx = 66;
  const cy = 66;
  const circ = 2 * Math.PI * r;
  const frac = d.known ? Math.min(1, d.score / 1000) : 0;
  const name = [...d.name].length > 20 ? `${[...d.name].slice(0, 19).join("")}…` : d.name;
  const line = !d.known ? "Not readable right now" : d.defaulted ? "Defaulted" : `${d.repaid} repaid · ${d.status}`;
  const title = escapeXml(d.known ? `${d.name}: Elyrion score ${d.score}/1000` : `Agent #${d.id} on Elyrion`);
  const scoreText = d.known ? String(d.score) : "—";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${title}">` +
    `<title>${title}</title>` +
    `<defs><linearGradient id="ga" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${GOLD_DEEP}"/><stop offset=".55" stop-color="${GOLD2}"/><stop offset="1" stop-color="${GOLD}"/></linearGradient>` +
    `<radialGradient id="bg" cx=".2" cy=".5" r=".9"><stop offset="0" stop-color="#1d1810"/><stop offset=".7" stop-color="${OBSIDIAN}"/></radialGradient></defs>` +
    `<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="14" fill="url(#bg)" stroke="rgba(231,206,150,0.22)"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(231,206,150,0.16)" stroke-width="3"/>` +
    (frac > 0
      ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="url(#ga)" stroke-width="3" stroke-linecap="round" stroke-dasharray="${(frac * circ).toFixed(2)} ${circ.toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"/>`
      : "") +
    `<text x="${cx}" y="${cy + 6}" text-anchor="middle" font-family="${MONO}" font-size="${scoreText.length > 3 ? 20 : 24}" fill="${d.defaulted ? MUTE : MARBLE}">${scoreText}</text>` +
    `<text x="${cx}" y="${cy + 22}" text-anchor="middle" font-family="${MONO}" font-size="7.5" letter-spacing="1.2" fill="${GOLD}">/ 1000</text>` +
    `<text x="128" y="34" font-family="${MONO}" font-size="10" letter-spacing="1.8" fill="${GOLD}">AGENT #${d.id}</text>` +
    `<text x="128" y="66" font-family="${SERIF}" font-size="28" fill="${MARBLE}">${escapeXml(name)}</text>` +
    `<text x="128" y="90" font-family="${MONO}" font-size="11" fill="${MUTE}">${escapeXml(line)}</text>` +
    `<line x1="128" y1="104" x2="${w - 20}" y2="104" stroke="rgba(231,206,150,0.14)"/>` +
    gate(128, 109, 14, GOLD) +
    `<text x="147" y="120" font-family="${MONO}" font-size="9" letter-spacing="1.6" fill="${MARBLE}">ELYRION</text>` +
    `<text x="${w - 20}" y="120" text-anchor="end" font-family="${MONO}" font-size="9" fill="${GOLD}">${escapeXml(`${d.host}/agent/${d.id}`)}</text>` +
    `</svg>`
  );
}

/** "1.svg" or "1" → 1; null otherwise. */
export function parseBadgeFile(file: string): number | null {
  const m = /^([1-9]\d{0,11})(\.svg)?$/.exec(file);
  return m ? Number(m[1]) : null;
}

/** Copy-paste snippets for an agent's badge and card. */
export function badgeSnippets(site: string, id: number) {
  const base = site.replace(/\/+$/, "");
  const page = `${base}/agent/${id}`;
  const flat = `${base}/badge/agent/${id}.svg`;
  const card = `${base}/badge/agent/${id}.svg?style=card`;
  return {
    flat,
    card,
    markdown: `[![Elyrion score](${flat})](${page})`,
    html: `<a href="${page}"><img src="${flat}" alt="Elyrion score" height="20"></a>`,
    cardHtml: `<a href="${page}"><img src="${card}" alt="Elyrion credit card for Agent #${id}" width="420" height="132"></a>`,
  };
}
