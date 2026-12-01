import { describe, expect, it } from "vitest";
import type { Action, Guidance, Section, Step } from "../src/service.js";
import { type Facts, guidance, setupNeeds, usbHelp } from "../src/toolchain/guidance.js";
import type { Host } from "../src/toolchain/host.js";
import { size } from "../src/toolchain/install.js";
import { EMULATOR, PLATFORM_TOOLS, SYSTEM_IMAGE } from "../src/toolchain/pins.js";

const MAC: Host = { os: "macos", arch: "arm64" };
const WINDOWS: Host = { os: "windows", arch: "x64" };
const LINUX: Host = { os: "linux", arch: "x64" };
const ARM_LINUX: Host = { os: "linux", arch: "arm64" };
const APP = "/Applications/Xcode.app";

/** Everything working on an Apple Silicon Mac, with `changes`. */
const facts = (changes: Partial<Facts> = {}): Facts => ({
  host: MAC,
  tools: { state: "ready" },
  emulator: { state: "ready" },
  accel: { state: "ok" },
  xcode: { kind: "ready", app: APP },
  ios: { state: "idle" },
  adb: { state: "connected" },
  adbPath: undefined,
  ...changes,
});
/** Nothing downloaded on a Mac: Android tools, then the emulator and its system image. */
const TOOLS = { state: "missing", left: [PLATFORM_TOOLS.macos] } as const;
const PROGRAM = EMULATOR["macos-arm64"];
const IMAGE = SYSTEM_IMAGE.archives["arm64-v8a"];
const EMULATOR_LEFT = { state: "missing", left: [PROGRAM, IMAGE] } as const;
const fresh = (host: Host): Facts =>
  facts({
    host,
    tools: TOOLS,
    emulator: EMULATOR_LEFT,
    accel: { state: "pending" },
    xcode: { kind: "none" },
  });

/** The guidance of a computer that runs some of it. */
const sections = (given: Facts): Extract<Guidance, { kind: "sections" }> => {
  const shown = guidance(given);
  if (shown.kind !== "sections") throw new Error("This computer runs none of it");
  return shown;
};
const steps = (section: Section): readonly Step[] =>
  section.state === "needs" ? section.steps : [];
const actions = (section: Section): Action[] =>
  steps(section).flatMap((step) => (step.kind === "action" ? [step.action] : []));

describe("guidance", () => {
  it("shows everything ready, and needs no setup, once all of it works", () => {
    expect(guidance(facts())).toEqual({
      kind: "sections",
      phones: { state: "ready" },
      emulators: { state: "ready" },
      simulators: { state: "ready" },
    });
    expect(setupNeeds(facts())).toEqual([]);
  });

  it("on a new Mac, offers Android tools for phones, the emulator with them, and Xcode's App Store page", () => {
    const shown = sections(fresh(MAC));
    expect(actions(shown.phones)).toEqual([{ id: "get-tools" }]);
    expect(actions(shown.emulators)).toEqual([{ id: "get-emulator" }]);
    expect(shown.phones).toMatchObject({
      line: expect.stringContaining(size(PLATFORM_TOOLS.macos.size)),
    });
    expect(actions(shown.simulators)).toEqual([
      { id: "open-app-store", url: "macappstore://apps.apple.com/app/id497799835" },
      { id: "check-xcode" },
    ]);
    expect(setupNeeds(fresh(MAC))).toEqual([
      { page: "setup", label: "Get Android tools or set up Xcode" },
    ]);
  });

  it("off macOS, says simulators need a Mac and sets up Android tools alone", () => {
    const shown = sections(fresh(WINDOWS));
    expect(shown.simulators.state).toBe("unavailable");
    expect(setupNeeds(fresh(WINDOWS))).toEqual([{ page: "setup", label: "Get Android tools" }]);
  });

  it("on an Intel Mac, says simulators need Apple silicon and sets up Android tools alone", () => {
    const shown = sections(fresh({ os: "macos", arch: "x64" }));
    expect(shown.simulators.state).toBe("unavailable");
    // Its line isn't the one a computer that isn't a Mac gets.
    expect(shown.simulators).not.toEqual(sections(fresh(WINDOWS)).simulators);
    expect(setupNeeds(fresh({ os: "macos", arch: "x64" }))).toEqual([
      { page: "setup", label: "Get Android tools" },
    ]);
  });

  it("on Linux on Arm, asks for the system's adb, with Check again, and says Devices can't get or start emulators there", () => {
    const arm = facts({
      host: ARM_LINUX,
      tools: { state: "missing", left: [] },
      emulator: { state: "missing", left: [] },
      xcode: undefined,
      adbPath: undefined,
    });
    const shown = sections(arm);
    expect(shown.phones).toEqual({
      state: "needs",
      line: "Needs adb from this computer's system.",
      steps: [
        {
          kind: "command",
          text: "Install adb: on Debian or Ubuntu, run this in a terminal, then enter your password.",
          command: "sudo apt install adb",
        },
        {
          kind: "action",
          text: "Then come back here.",
          label: "Check again",
          action: { id: "check-adb" },
        },
      ],
    });
    expect(shown.emulators).toEqual({
      state: "unavailable",
      line: "Devices can't get or start them on this computer's kind of processor. One already running is listed.",
    });
    expect(shown.simulators.state).toBe("unavailable");
    expect(setupNeeds(arm)).toEqual([{ page: "setup", label: "Install adb" }]);
  });

  it("on Linux on Arm, is ready once adb answers, and says why one that doesn't fails", () => {
    const ready = facts({ host: ARM_LINUX, adbPath: "/usr/lib/android-sdk/platform-tools/adb" });
    expect(sections(ready).phones).toEqual({
      state: "ready",
    });
    expect(setupNeeds(ready)).toEqual([]);
    const broken = sections(
      facts({
        host: ARM_LINUX,
        tools: {
          state: "failed",
          message: "The adb at /usr/bin/adb didn't answer.",
          guidance: "Reinstall adb.",
        },
        adbPath: "/usr/bin/adb",
      }),
    );
    expect(broken.phones).toMatchObject({
      state: "needs",
      line: "The adb at /usr/bin/adb didn't answer.",
    });
    expect(steps(broken.phones)[0]).toEqual({ kind: "text", text: "Reinstall adb." });
    expect(actions(broken.phones)).toEqual([{ id: "check-adb" }]);
  });

  it("on Windows on Arm, offers phones and says emulators don't run there", () => {
    const shown = sections(fresh({ os: "windows", arch: "arm64" }));
    expect(actions(shown.phones)).toEqual([{ id: "get-tools" }]);
    expect(shown.emulators.state).toBe("unavailable");
  });

  it("shows the tools' download where both Android sections wait for it", () => {
    const progress = { done: 10, total: 40 };
    const shown = sections(
      facts({ tools: { state: "installing", left: [PLATFORM_TOOLS.macos], progress } }),
    );
    expect(shown.phones).toMatchObject({ state: "working", progress });
    expect(shown.emulators).toMatchObject({ state: "working", progress });
    expect(
      setupNeeds(facts({ tools: { state: "installing", left: [PLATFORM_TOOLS.macos], progress } })),
    ).toEqual([]);
  });

  it("offers to cancel an Android download while it runs", () => {
    const progress = { done: 10, total: 40 };
    const cancel = { id: "cancel-download" };
    expect(
      sections(facts({ tools: { state: "installing", left: [PLATFORM_TOOLS.macos], progress } }))
        .phones,
    ).toMatchObject({
      cancel,
    });
    expect(
      sections(facts({ emulator: { state: "installing", left: [IMAGE], progress } })).emulators,
    ).toMatchObject({ state: "working", progress, cancel });
  });

  it("shows a failed download's own words with Try again", () => {
    const failed = {
      state: "failed" as const,
      message: "Devices couldn't download Google's Android tools.",
      guidance: "Check your internet connection, then try again.",
    };
    const shown = sections(facts({ tools: failed }));
    expect(shown.phones).toEqual({
      state: "needs",
      line: failed.message,
      steps: [
        { kind: "action", text: failed.guidance, label: "Try again", action: { id: "get-tools" } },
      ],
    });
  });

  it("needs setup while Android tools aren't ready and Xcode can't show simulators yet", () => {
    expect(setupNeeds(facts({ tools: TOOLS, xcode: undefined }))).toHaveLength(1);
    expect(setupNeeds(facts({ tools: TOOLS }))).toEqual([]);
    expect(setupNeeds(facts({ xcode: { kind: "first-launch", app: APP } }))).toEqual([]);
  });

  it("offers the emulator with what it downloads once the tools are in", () => {
    const shown = sections(facts({ emulator: EMULATOR_LEFT }));
    expect(actions(shown.emulators)).toEqual([{ id: "get-emulator" }]);
    const bytes = PROGRAM.size + IMAGE.size;
    expect(shown.emulators).toMatchObject({ line: expect.stringContaining(size(bytes)) });
    expect(shown.phones).toEqual({ state: "ready" });
  });

  it("after a cancelled download, offers only what's left of it", () => {
    const image = sections(facts({ emulator: { state: "missing", left: [IMAGE] } }));
    expect(image.emulators).toMatchObject({
      line: `Needs Google's system image (${size(IMAGE.size)}).`,
      steps: [{ kind: "action", text: "", label: "Download", action: { id: "get-emulator" } }],
    });
    const program = sections(facts({ emulator: { state: "missing", left: [PROGRAM] } }));
    expect(program.emulators).toMatchObject({
      line: `Needs Google's emulator (${size(PROGRAM.size)}).`,
    });
    // With the tools gone too, their size joins only what the emulator still needs.
    const both = sections(facts({ tools: TOOLS, emulator: { state: "missing", left: [IMAGE] } }));
    expect(both.emulators).toMatchObject({
      line: `Needs Google's tools and system image (${size(PLATFORM_TOOLS.macos.size + IMAGE.size)}).`,
    });
  });

  it("shows the emulator's download, then its acceleration check, as work in progress", () => {
    const progress = { done: 1, total: 2 };
    expect(
      sections(facts({ emulator: { state: "installing", left: [IMAGE], progress } })).emulators,
    ).toMatchObject({
      state: "working",
      progress,
    });
    expect(sections(facts({ accel: { state: "pending" } })).emulators.state).toBe("working");
  });

  it("walks Windows through turning on Windows Hypervisor Platform when acceleration fails", () => {
    const shown = sections(
      facts({
        host: WINDOWS,
        accel: { state: "failed", code: 6, windows: { firmware: true, platform: false } },
      }),
    );
    expect(shown.emulators).toMatchObject({
      line: "Emulators need Windows Hypervisor Platform turned on.",
    });
    expect(actions(shown.emulators)).toEqual([{ id: "open-windows-features" }]);
    expect(steps(shown.emulators)).toHaveLength(3);
  });

  it("on Windows, sends the person to the firmware when that's where virtualization is off, and not to a feature that's on", () => {
    // What a laptop with VT-x off in its firmware and Hypervisor Platform on says.
    const firmware = sections(
      facts({
        host: WINDOWS,
        accel: { state: "failed", code: 6, windows: { firmware: false, platform: true } },
      }),
    );
    expect(firmware.emulators).toMatchObject({
      line: "Emulators need virtualization turned on in this computer's firmware settings.",
    });
    expect(actions(firmware.emulators)).toEqual([]);
    const both = sections(
      facts({
        host: WINDOWS,
        accel: { state: "failed", code: 6, windows: { firmware: false, platform: false } },
      }),
    );
    expect(actions(both.emulators)).toEqual([{ id: "open-windows-features" }]);
    expect(steps(both.emulators)).toHaveLength(5);
  });

  it("on Windows, with both on and the emulator still unable, asks for the restart Windows needs", () => {
    const shown = sections(
      facts({
        host: WINDOWS,
        accel: { state: "failed", code: 6, windows: { firmware: true, platform: true } },
      }),
    );
    expect(shown.emulators).toMatchObject({
      line: "Emulators can't use this computer's virtualization yet.",
    });
    expect(actions(shown.emulators)).toEqual([]);
  });

  it("on Windows, when Windows doesn't say, offers the feature and then the firmware", () => {
    const shown = sections(facts({ host: WINDOWS, accel: { state: "failed", code: 6 } }));
    expect(actions(shown.emulators)).toEqual([{ id: "open-windows-features" }]);
    expect(steps(shown.emulators)).toHaveLength(4);
  });

  it("gives Linux the command that grants /dev/kvm when acceleration fails", () => {
    const shown = sections(facts({ host: LINUX, accel: { state: "failed", code: 10 } }));
    expect(steps(shown.emulators).find((step) => step.kind === "command")).toMatchObject({
      command: "sudo usermod -aG kvm $USER",
    });
  });

  it("says a Mac whose processor can't host emulators can't run them", () => {
    expect(sections(facts({ accel: { state: "failed", code: 1 } })).emulators.state).toBe(
      "unavailable",
    );
  });

  it.each<[Facts["adb"], string]>([
    [{ state: "stopped" }, "Devices lost its connection to Android devices."],
    [
      { state: "incompatible" },
      "Another program is connected to your Android devices in a way Devices can't share.",
    ],
  ])("offers Reconnect when adb is %o, and leaves emulators alone", (adb, line) => {
    const shown = sections(facts({ adb }));
    expect(shown.phones).toMatchObject({ state: "needs", line });
    expect(actions(shown.phones)).toEqual([{ id: "reconnect-adb" }]);
    expect(shown.emulators).toEqual({ state: "ready" });
  });

  it.each<[Facts["xcode"], Action[]]>([
    [{ kind: "not-selected", app: APP }, [{ id: "open-xcode" }, { id: "check-xcode" }]],
    [
      { kind: "first-launch", app: "/Users/me/Xcode-beta.app" },
      [{ id: "open-xcode" }, { id: "check-xcode" }],
    ],
    [
      { kind: "failed", app: APP, detail: "simctl said no" },
      [{ id: "open-xcode" }, { id: "check-xcode" }],
    ],
    [{ kind: "no-runtime", app: APP }, [{ id: "get-ios" }]],
  ])("walks the person through Xcode's %o", (xcode, expected) => {
    expect(actions(sections(facts({ xcode })).simulators)).toEqual(expected);
  });

  it("shows Xcode's check and its iOS download as work in progress", () => {
    expect(sections(facts({ xcode: undefined })).simulators.state).toBe("working");
    const noRuntime = { kind: "no-runtime" as const, app: APP };
    expect(sections(facts({ xcode: noRuntime, ios: { state: "running" } })).simulators.state).toBe(
      "working",
    );
    const failed = { state: "failed" as const, message: "Xcode couldn't download iOS." };
    expect(sections(facts({ xcode: noRuntime, ios: failed })).simulators).toMatchObject({
      state: "needs",
      line: failed.message,
      steps: [{ kind: "action", label: "Try again", action: { id: "get-ios" } }],
    });
  });
});

describe("usbHelp", () => {
  it("gives Linux the USB rule to copy, Windows the makers' drivers, and macOS nothing", () => {
    const linux = usbHelp("linux");
    const rule = linux?.steps.find((step) => step.kind === "command");
    expect(rule?.kind === "command" && rule.command.split("\n")).toEqual([
      `echo 'SUBSYSTEM=="usb", ENV{ID_USB_INTERFACES}=="*:ff4201:*", MODE="0660", TAG+="uaccess"' | sudo tee /etc/udev/rules.d/51-android.rules`,
      "sudo udevadm control --reload-rules",
    ]);
    expect(usbHelp("windows")?.steps[0]).toMatchObject({
      kind: "link",
      url: "https://developer.android.com/studio/run/oem-usb",
    });
    expect(usbHelp("macos")).toBeUndefined();
  });
});

describe("size", () => {
  it("says megabytes under a gigabyte and gigabytes to one decimal above", () => {
    expect(size(16_110_554)).toBe("16\u00a0MB");
    expect(size(2_520_211_387)).toBe("2.5\u00a0GB");
  });
});

describe("guidance without repeated action words", () => {
  it("a failure without guidance has only its line and retry action", () => {
    const shown = sections(
      facts({ emulator: { state: "failed", message: "The download ended." } }),
    );
    expect(steps(shown.emulators)).toMatchObject([{ text: "", label: "Try again" }]);
  });
  it.each(["stopped", "incompatible"] as const)(
    "Reconnect supplies the action when adb is %s",
    (state) => {
      const shown = sections(facts({ adb: { state } }));
      expect(steps(shown.phones).filter((step) => step.kind === "action")).toMatchObject([
        { text: "", label: "Reconnect" },
      ]);
    },
  );
  it.each(["not-selected", "failed"] as const)(
    "Open Xcode supplies the action when Xcode is %s",
    (kind) => {
      const shown = sections(
        facts({
          xcode: kind === "failed" ? { kind, app: APP, detail: "No answer" } : { kind, app: APP },
        }),
      );
      expect(steps(shown.simulators)[0]).toMatchObject({ text: "", label: "Open Xcode" });
    },
  );
});
