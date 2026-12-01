import { createHash } from "node:crypto";
import type { Confirmation } from "@matter/sdk/backend";
import type { Offer } from "./host.js";
import { LICENSES, type LicenseId } from "./pins.js";

const TITLES: Record<LicenseId, string> = {
  "android-sdk-license": "Android SDK License Agreement",
  "android-sdk-arm-dbt-license": "Android SDK License Agreement for Arm system images",
};

/** The license's fingerprint: an acceptance holds only for this exact text. */
export const licenseDigest = (id: LicenseId): string =>
  createHash("sha256").update(LICENSES[id]).digest("hex");

/** Every license this computer's downloads are under, each once, so one card
 * asks for all of them before the first download. */
export function licensesFor(offer: Offer): LicenseId[] {
  const archives = [offer.tools, offer.emulator?.program, offer.emulator?.image.archive];
  return [...new Set(archives.flatMap((archive) => (archive ? [archive.license] : [])))];
}

export interface Section {
  title: string;
  body: string;
}

/** A license's text in its numbered sections ("1. Introduction"), after the
 * lines before the first, whose first line is their title. */
export function sections(text: string): Section[] {
  const found: { title: string; lines: string[] }[] = [];
  for (const line of text.split("\n")) {
    const last = found.at(-1);
    if (/^\d+\.\s+\S/.test(line) || !last) found.push({ title: line.trim(), lines: [] });
    else last.lines.push(line);
  }
  return found.map(({ title, lines }) => ({ title, body: lines.join("\n").trim() }));
}

/** The card that asks the person to accept `ids` in full: a section that an
 * earlier license on the card already shows word for word shows once. */
export function licenseCard(ids: readonly LicenseId[]): Confirmation {
  const shown = new Set<string>();
  const items: Section[] = [];
  for (const [index, id] of ids.entries())
    for (const { title, body } of sections(LICENSES[id])) {
      const key = `${title}\n${body}`;
      if (shown.has(key)) continue;
      shown.add(key);
      items.push({ title: index === 0 ? title : `${TITLES[id]}: ${title}`, body });
    }
  return {
    title: "Accept Google's Android SDK License?",
    rows: [],
    details: { label: "Google's terms", items },
    confirmLabel: "Accept",
  };
}
