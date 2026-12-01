import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { toolchainRecordSchema } from "../src/service.js";
import type { Archive } from "../src/toolchain/pins.js";
import {
  EMPTY_TOOLCHAIN,
  isInstalled,
  withAccepted,
  withInstalled,
} from "../src/toolchain/stored.js";

const tools: Archive = {
  kind: "tools",
  url: "https://dl.google.com/android/repository/platform-tools_r37.0.1-darwin.zip",
  size: 16110554,
  unpacked: 38814256,
  sha1: "6ae73f4de6452dc57e62ec02b68eed92a4c21661",
  license: "android-sdk-license",
  into: "platform-tools",
};
const newerTools: Archive = { ...tools, sha1: "736a08af10515674e40d8b754fe87390d698da2b" };

describe("the toolchain record", () => {
  it("counts an archive installed only while its folder holds that archive", () => {
    expect(isInstalled(EMPTY_TOOLCHAIN, tools)).toBe(false);
    const installed = withInstalled(EMPTY_TOOLCHAIN, tools);
    expect(isInstalled(installed, tools)).toBe(true);
    expect(isInstalled(installed, newerTools)).toBe(false);
    const updated = withInstalled(installed, newerTools);
    expect(isInstalled(updated, newerTools)).toBe(true);
    expect(isInstalled(updated, tools)).toBe(false);
  });

  it("reads back what it writes, and refuses what isn't a record", () => {
    const record = withAccepted(withInstalled(EMPTY_TOOLCHAIN, tools), ["android-sdk-license"]);
    expect(
      Schema.decodeUnknownSync(toolchainRecordSchema, { onExcessProperty: "error" })(
        JSON.parse(JSON.stringify(record)),
      ),
    ).toEqual(record);
    expect(
      Schema.decodeUnknownExit(toolchainRecordSchema, { onExcessProperty: "error" })({
        ...record,
        installed: { "platform-tools": "nope" },
      })._tag === "Success",
    ).toBe(false);
    expect(
      Schema.decodeUnknownExit(toolchainRecordSchema, { onExcessProperty: "error" })({
        ...record,
        extra: true,
      })._tag,
    ).toBe("Failure");
  });
});
