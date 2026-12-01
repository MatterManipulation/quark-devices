import type { toolchainRecordSchema } from "../service.js";
import { licenseDigest } from "./licenses.js";
import type { Archive, LicenseId } from "./pins.js";

export type ToolchainRecord = typeof toolchainRecordSchema.Type;

export const EMPTY_TOOLCHAIN: ToolchainRecord = { licenses: [], installed: {} };

export const isInstalled = (record: ToolchainRecord, archive: Archive): boolean =>
  record.installed[archive.into] === archive.sha1;

export const withInstalled = (record: ToolchainRecord, archive: Archive): ToolchainRecord => ({
  licenses: record.licenses.map((each) => ({ ...each })),
  installed: { ...record.installed, [archive.into]: archive.sha1 },
});

/** Those of `ids` the person hasn't accepted as their text reads now. */
export const unaccepted = (record: ToolchainRecord, ids: readonly LicenseId[]): LicenseId[] =>
  ids.filter(
    (id) => !record.licenses.some((each) => each.id === id && each.sha256 === licenseDigest(id)),
  );

export const withAccepted = (
  record: ToolchainRecord,
  ids: readonly LicenseId[],
): ToolchainRecord => ({
  installed: { ...record.installed },
  licenses: [
    ...record.licenses.filter((each) => !(ids as readonly string[]).includes(each.id)),
    ...ids.map((id) => ({ id, sha256: licenseDigest(id) })),
  ],
});
