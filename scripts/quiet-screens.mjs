// A shown Android screen that doesn't move cost 208 adb programs and 456 requests a
// minute: @expo/hub-client 1.10.0 polls for a whole device hub, and expo-device-hub
// 0.21.0 lists adb's devices for each request. Devices uses the picture, the app in
// front and Rotate. Patched at install, before Matter seals the package; an
// unfamiliar build is refused.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const client = "node_modules/@expo/hub-client/dist/useAndroidDevice.mjs";
const hub = "node_modules/expo-device-hub/vendor/serve-emu/dist";

/** Each file's changes: what it does now, and what it does instead. */
const changes = {
  [client]: [
    // Nothing here shows its camera, location, stream options or device settings.
    ["useAndroidCamera({\n        active,", "useAndroidCamera({\n        active: false,"],
    ["useDeviceLocation(locationBackend)", "useDeviceLocation(null)"],
    [
      'const streamSettingsUrl = active && baseUrl ? deviceApiUrl(baseUrl, "/api/stream-settings", targetDevice) : null;',
      "const streamSettingsUrl = null;",
    ],
    [
      'const streamSourceUrl = active && baseUrl ? deviceApiUrl(baseUrl, "/api/stream-mode", targetDevice) : null;',
      "const streamSourceUrl = null;",
    ],
    ["const isHidden = ()=>pageDocument?.hidden === true;", "const isHidden = ()=>true;"],
    // The video says its own size: `/api` says it only until then, so an answer that
    // crossed with a turn can't undo it. What else `/api` says is read until it answers
    // once, and as Rotate is pressed.
    [
      `if (width > 0 && height > 0) {
                    setScreen((current)=>current?.width === width && current.height === height ? current : {`,
      `if (width > 0 && height > 0) {
                    setScreen((current)=>current ?? {`,
    ],
    [
      "acceptOrientationReport(orientation, startedAt);",
      "acceptOrientationReport(orientation, startedAt);\n                clearInterval(timer);",
    ],
    // Rotate turns on from the pose the device has as it's pressed, which nothing says
    // sooner. A read already under way may be from before a turn: its own comes after.
    [
      "void refresh();\n        const timer = setInterval(refresh, STREAM_METADATA_POLL_MS);",
      `let reading = refresh();
        const read = ()=>reading = reading.then(refresh);
        readScreenRef.current = read;
        const timer = setInterval(()=>polling || read(), STREAM_METADATA_POLL_MS);`,
    ],
    [
      `    const rotate = useCallback(()=>{
        rotateOrientation(screen && screen.width > screen.height ? "landscape_right" : "portrait");
    }, [
        rotateOrientation,
        screen
    ]);`,
      `    const readScreenRef = useRef(null);
    const [turns, setTurns] = useState(0);
    useEffect(()=>{
        // Two answers can share a render: each press still turns.
        for(let left = turns; left > 0; left--)rotateOrientation(screen && screen.width > screen.height ? "landscape_right" : "portrait");
        if (turns > 0) setTurns((count)=>count - turns);
    }, [
        turns
    ]);
    const rotate = useCallback(()=>{
        const read = readScreenRef.current;
        void read?.().then(()=>{
            if (read === readScreenRef.current) setTurns((count)=>count + 1);
        });
    }, []);`,
    ],
  ],
  // A device whose screen is streaming is connected.
  [`${hub}/middleware.js`]: [
    [
      "const ensure = async (requested)=>{\n        const serial = await resolveSerial(requested);",
      "const ensure = async (requested)=>{\n        const serial = apps.get(requested)?.isStreaming() ? requested : await resolveSerial(requested);",
    ],
  ],
  // `/api` says the pose the display has now: its last reading, up to a second old or
  // given after 300 ms, was for polls that corrected it.
  [`${hub}/display-orientation.js`]: [
    [
      `if (now() - readAt <= MAX_AGE_MS) return orientation;
                let timer;
                const timeout = new Promise((resolve)=>{
                    timer = setTimeout(()=>resolve(orientation), FRESH_WAIT_MS);
                });
                try {
                    return await Promise.race([
                        refresh(),
                        timeout
                    ]);
                } finally{
                    clearTimeout(timer);
                }`,
      "return refresh();",
    ],
  ],
  // The app in front is one command while it stays the same: the lines that name it name
  // its window too, a new one each time it starts.
  [`${hub}/app-info.js`]: [
    [
      "import { parseForegroundActivityDump,",
      "import { FOREGROUND_WINDOW_GREP, parseForegroundActivityDump,",
    ],
    [
      `[
        "dumpsys",
        "window"
    ]`,
      `[
        \`dumpsys window | grep -E '\${FOREGROUND_WINDOW_GREP}' || true\`
    ]`,
    ],
    [
      "if (fromWindow) return fromWindow;",
      "if (fromWindow) return { ...fromWindow, focus: windowDump };",
    ],
    [
      "export async function getForegroundApp(",
      "const lastApps = new Map();\nexport async function getForegroundApp(",
    ],
    [
      "    const [details, pid] = await Promise.all([",
      `    const last = lastApps.get(serial);
    if (last && last.focus === component.focus) return last.app;
    const [details, pid] = await Promise.all([`,
    ],
    [
      `    return {
        packageName: component.packageName,
        activity: component.activity,
        pid,
        ...details
    };`,
      `    const app = {
        packageName: component.packageName,
        activity: component.activity,
        pid,
        ...details
    };
    // Details it couldn't read are read again.
    if (component.focus && details.debuggable !== null) lastApps.set(serial, { focus: component.focus, app });
    return app;`,
    ],
  ],
};

const patched = Object.entries(changes).map(([name, edits]) => {
  const file = join(process.cwd(), name);
  const text = edits.reduce(
    (source, [from, to]) => {
      if (source.includes(to)) return source;
      const found = source.split(from).length - 1;
      if (found !== 1)
        throw new Error(
          `Devices cannot quiet ${name}: expected one ${JSON.stringify(from.slice(0, 80))}, found ${found}. Check @expo/hub-client and expo-device-hub before installing.`,
        );
      return source.replace(from, () => to);
    },
    readFileSync(file, "utf8"),
  );
  return { file, text };
});
for (const { file, text } of patched) writeFileSync(file, text);
