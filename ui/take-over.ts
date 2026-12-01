// The person's first input on a device agents drive takes it over: a press, a
// key, or the wheel or trackpad, which reaches the device through the screen
// client's own listener. Heard in the capture phase, before the screen's
// children hear it; nothing is stopped from reaching the device.

/** What an element hears of the person's input before its children do. */
export type Input = {
  onPointerDownCapture?: () => void;
  onKeyDownCapture?: () => void;
  onWheelCapture?: () => void;
};

/** The handlers that call `take` on the person's input while `agents` drive the device. */
export function takeOverInput(agents: boolean, take: () => void): Input {
  return agents ? { onPointerDownCapture: take, onKeyDownCapture: take, onWheelCapture: take } : {};
}
