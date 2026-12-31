// What a shown Android screen asks the hub over and over: its `/api` (the size,
// and the pose Rotate turns on from) every 1.5 s, and the app in front every 5 s.
// The hub runs three adb programs for the one and four for the other each time,
// so here one look at the phone, as often as the app in front is asked or once
// the screen moved, says whether both may be answered as before.
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { DeviceCommand } from "./device-actions.js";

/** An answer of the hub's, as it's given again. */
export interface Answer {
  readonly type: string;
  readonly body: Buffer;
}

/** How long after a change every question reaches the hub: it says the pose from
 * before a turn while its own read is slow, which its next answers put right. */
const SETTLES = 3_000;
/** How long a look counts: the app in front, asked every 5 s, brings the next. */
const LOOK_LASTS = 7_000;
/** What the stream carries after a look before `/api` looks for itself, in bytes:
 * a half turn changes no size and is said by no message. On a Galaxy S20 it is
 * 416 KB or more; a still home screen seldom sends 300 KB between two looks. */
const MOVED = 300_000;
/** What no look tells is this old at most; each time costs seven adb programs. */
const ANSWER_LASTS = 60_000;

/** A line for each window in front and each rotation: another app, or the same
 * one started again, has another window. */
export const lookCommand = (serial: string): DeviceCommand => ({
  tool: "adb",
  args: [
    "-s",
    serial,
    "shell",
    "dumpsys window | grep -E '^ *(mCurrentFocus|mFocusedApp|mInputMethodTarget|mRotation|mCurrentRotation)='",
  ],
});

/** What a look saw; nothing where it names no app or no rotation. With no app
 * named, as behind a lock screen, the hub finds it where no look sees it change. */
export const seenIn = (printed: string): string | undefined =>
  /=(Window|ActivityRecord)\{.*[\w.]+\/[\w.$]+/.test(printed) && /Rotation=/.test(printed)
    ? printed
    : undefined;

const isPose = (path: string) => path.endsWith("/api");
const isFront = (path: string) => path.endsWith("/api/foreground");

/** Whether an answer is whole: one that misses something is asked for again. */
function isWhole(path: string, { body }: Answer): boolean {
  try {
    const said = JSON.parse(body.toString("utf8"));
    return isPose(path)
      ? said.status === "streaming" && typeof said.pose === "string"
      : said.ok === true && typeof said.app?.debuggable === "boolean";
  } catch {
    return false;
  }
}

/** A phone as the last look saw it. */
interface Phone {
  /** When it was first seen as it is now. */
  readonly since: number;
  readonly seen: string;
  readonly seenAt: number;
  readonly answers: ReadonlyMap<string, Answer & { readonly at: number }>;
}

/** Either the answer to give again, or what to do with the hub's own. */
export type Asked = { readonly again: Answer } | { readonly keep: (answer: Answer) => void };

export interface StillAnswers {
  /** Asks about `serial`; nothing where the hub's answer is only passed on. */
  readonly ask: (serial: string, path: string) => Effect.Effect<Asked | undefined>;
  /** Its screen turned or is about to, or its stream ended: what was said, and
   * a look under way, count no more. */
  readonly forget: (serial: string) => void;
  /** Its stream carried `bytes` more. */
  readonly carried: (serial: string, bytes: number) => void;
}

/** The answers kept for each phone while `look` sees it unchanged. */
export function stillAnswers(
  look: (serial: string) => Effect.Effect<string | undefined>,
): StillAnswers {
  const phones = new Map<string, Phone>();
  /** What each one's stream carried since the last look. */
  const moved = new Map<string, number>();
  let forgotten = 0;
  /** Looks at the phone: as it was, its answers stay. False where it says nothing. */
  const looked = Effect.fn(function* (serial: string, now: number) {
    moved.delete(serial);
    const before = forgotten;
    const seen = yield* look(serial);
    const phone = phones.get(serial);
    // It turned meanwhile, or a later look has answered.
    if (before !== forgotten || (phone && phone.seenAt > now)) return false;
    if (seen === undefined) {
      phones.delete(serial);
      return false;
    }
    phones.set(
      serial,
      phone?.seen === seen
        ? { ...phone, seenAt: now }
        : { since: now, seen, seenAt: now, answers: new Map() },
    );
    return true;
  });
  return {
    forget: (serial) => {
      forgotten++;
      phones.delete(serial);
      moved.delete(serial);
    },
    carried: (serial, bytes) => void moved.set(serial, (moved.get(serial) ?? 0) + bytes),
    ask: Effect.fn(function* (serial, path) {
      if (!isPose(path) && !isFront(path)) return undefined;
      const now = yield* Clock.currentTimeMillis;
      if (isFront(path) || (moved.get(serial) ?? 0) > MOVED)
        if (!(yield* looked(serial, now))) return undefined;
      const phone = phones.get(serial);
      if (!phone) return undefined;
      const again = phone.answers.get(path);
      if (again && now - phone.seenAt < LOOK_LASTS && now - again.at < ANSWER_LASTS)
        return { again };
      return {
        keep: (answer) => {
          const held = phones.get(serial);
          // It changed while the hub was asked, or only just before.
          if (held?.since !== phone.since || now - phone.since < SETTLES) return;
          if (!isWhole(path, answer)) return;
          phones.set(serial, {
            ...held,
            answers: new Map(held.answers).set(path, { ...answer, at: now }),
          });
        },
      };
    }),
  };
}
