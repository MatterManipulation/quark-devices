// Which of a device's tools its toolbar's column holds, and which go under its
// "…" menu, by the room beside the device. Pure, so it's tested.

/** A tool button's height at rest (with a mouse; under a finger it is 40, and
 * the toolbar measures it), the column's gap, a rule between groups with its
 * margins, and the column's padding, as toolbar.css draws them. */
export const BUTTON = 28;
const GAP = 2;
const RULE = 9;
const PAD = 12;

export interface Placed {
  /** Kept in a short column before every tool with a higher rank. */
  readonly rank: number;
  /** The group it's in, ruled off from the next. */
  readonly group: number;
}

/** How tall a column of `tools` is, with the "…" button after them when `more`. */
export function columnHeight(tools: readonly Placed[], more: boolean, button = BUTTON): number {
  const buttons = tools.length + (more ? 1 : 0);
  if (buttons === 0) return 0;
  const groups = new Set(tools.map((tool) => tool.group)).size;
  // A rule between two groups, and before "…" when anything stands above it.
  const rules = Math.max(0, groups - 1) + (more && groups > 0 ? 1 : 0);
  return PAD + buttons * button + rules * RULE + (buttons + rules - 1) * GAP;
}

/** The tools a column of `room` pixels holds, in their order, and those that
 * go under "…", in theirs: every tool while they all fit and nothing asks for
 * the menu (`more`), else as many as fit beside "…", the lowest ranks first. */
export function fold<T extends Placed>(
  tools: readonly T[],
  room: number,
  more = false,
  button = BUTTON,
): { kept: T[]; folded: T[] } {
  if (!more && columnHeight(tools, false, button) <= room) return { kept: [...tools], folded: [] };
  const byRank = [...tools].sort((a, b) => a.rank - b.rank);
  let held = byRank.length;
  while (held > 0 && columnHeight(byRank.slice(0, held), true, button) > room) held--;
  const kept = new Set(byRank.slice(0, held));
  return {
    kept: tools.filter((tool) => kept.has(tool)),
    folded: tools.filter((tool) => !kept.has(tool)),
  };
}
