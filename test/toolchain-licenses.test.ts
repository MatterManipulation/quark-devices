import { describe, expect, it } from "vitest";
import { offered } from "../src/toolchain/host.js";
import { licenseCard, licenseDigest, licensesFor, sections } from "../src/toolchain/licenses.js";
import { LICENSES } from "../src/toolchain/pins.js";
import { EMPTY_TOOLCHAIN, unaccepted, withAccepted } from "../src/toolchain/stored.js";

describe("sections", () => {
  it("splits at numbered sections, keeping their clauses and the lines before the first", () => {
    const text =
      "Terms and Conditions\n\nThis is the agreement\n\n1. Introduction\n\n1.1 First clause.\n\n1.2 Second.\n\n2. Accepting\n\n2.1 Third.\n";
    expect(sections(text)).toEqual([
      { title: "Terms and Conditions", body: "This is the agreement" },
      { title: "1. Introduction", body: "1.1 First clause.\n\n1.2 Second." },
      { title: "2. Accepting", body: "2.1 Third." },
    ]);
  });
});

describe("licenseCard", () => {
  const both = licensesFor(offered({ os: "macos", arch: "arm64" }));

  // Matter's confirmation card takes at most 50 details of 8000 characters each.
  it("fits Matter's confirmation card for every computer's licenses", () => {
    for (const ids of [both, ["android-sdk-license" as const]]) {
      const items = licenseCard(ids).details?.items ?? [];
      expect(items.length).toBeLessThanOrEqual(50);
      for (const item of items) {
        expect(item.title?.length ?? 0).toBeLessThanOrEqual(8000);
        expect(item.body.length).toBeLessThanOrEqual(8000);
      }
    }
  });

  it("shows every line of each license, a section both share once", () => {
    const items = licenseCard(both).details?.items ?? [];
    const shown = items.map((item) => `${item.title}\n${item.body}`).join("\n");
    for (const id of both)
      for (const line of LICENSES[id].split("\n").filter((each) => each.trim()))
        expect(shown).toContain(line.trim());
    const single = licenseCard(["android-sdk-license"]).details?.items ?? [];
    expect(items.length).toBeLessThan(2 * single.length);
  });
});

describe("accepting", () => {
  it("holds for the text the person read, and asks again once Google changes it", () => {
    const accepted = withAccepted(EMPTY_TOOLCHAIN, ["android-sdk-license"]);
    expect(unaccepted(accepted, ["android-sdk-license", "android-sdk-arm-dbt-license"])).toEqual([
      "android-sdk-arm-dbt-license",
    ]);
    const older = {
      ...EMPTY_TOOLCHAIN,
      licenses: [{ id: "android-sdk-license", sha256: "0".repeat(64) }],
    };
    expect(unaccepted(older, ["android-sdk-license"])).toEqual(["android-sdk-license"]);
    expect(withAccepted(older, ["android-sdk-license"]).licenses).toEqual([
      { id: "android-sdk-license", sha256: licenseDigest("android-sdk-license") },
    ]);
  });
});
