// A device's shape on the stage, width over height, and the one its screen
// last reported.

/** A phone's shape until its screen says otherwise. */
export const PHONE = 9 / 19.5;
/** A tablet's. */
export const TABLET = 3 / 4;

/** The shape of a device's kind, for a frame that has no screen to go by. */
export const kindShape = (tablet: boolean) => (tablet ? TABLET : PHONE);

/** The shape a screen reports, once it reports a positive width and height:
 * a screen without one (not yet, or never) has none, so its frame keeps the
 * shape it had. Every size on the stage is a product of it, so a shape that
 * isn't a positive number would draw no device at all. */
export function screenShape(
  screen: { readonly width: number; readonly height: number } | null | undefined,
): number | undefined {
  if (!screen) return undefined;
  const shape = screen.width / screen.height;
  return Number.isFinite(shape) && shape > 0 ? shape : undefined;
}

/** The shape each device's screen last reported, by its id, for this window's
 * life: a frame keeps it once its screen goes, as a device stops, outliving
 * the live screen that saw it. */
const reported = new Map<string, number>();

/** The shape device `id`'s screen last reported in this window, if it has. */
export const reportedShape = (id: string) => reported.get(id);

/** Keeps `shape` as the one device `id`'s screen last reported. */
export const reportShape = (id: string, shape: number) => {
  reported.set(id, shape);
};

/** The shape a device's frame takes: its screen's now, else the last its
 * screen reported, else its kind's. */
export const frameShape = (id: string, tablet: boolean, now?: number) =>
  now ?? reportedShape(id) ?? kindShape(tablet);
