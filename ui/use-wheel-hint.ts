import { useCallback } from "react";
import { useFleeting } from "./use-fleeting.js";

/** Said over an Android screen when the wheel turns: the hub's input socket
 * takes taps, swipes, touches and keys but no scroll, so only a drag scrolls. */
export const WHEEL_HINT = "An Android screen scrolls by dragging.";

/** The note a wheel over a screen brings, and the handler that brings it: an
 * iPhone simulator takes the wheel itself. */
export function useWheelHint(platform: "android" | "ios") {
  const [note, setNote] = useFleeting<string>(4000);
  const onWheel = useCallback(() => {
    if (platform === "android") setNote(WHEEL_HINT);
  }, [platform, setNote]);
  return { note, onWheel };
}
