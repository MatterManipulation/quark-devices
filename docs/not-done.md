# Not done

What Devices doesn't do yet, and why. A row goes when it's done.

| What | Why | Where it stands |
| --- | --- | --- |
| The mouse wheel doesn't scroll an Android screen | The hub's input socket (serve-emu's `input.js`) takes `tap`, `swipe`, `touch`, `key`, `text` and the system buttons, but no scroll, though scrcpy's own control channel has one; `@expo/hub-client`'s Android client has no `sendScroll` | The screen says "An Android screen scrolls by dragging." (`ui/use-wheel-hint.ts`); needs scroll in the hub's input socket |
