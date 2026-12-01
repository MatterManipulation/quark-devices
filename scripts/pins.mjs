#!/usr/bin/env node
// Prints src/toolchain/pins.ts from Google's repository lists: the newest
// stable platform-tools and emulator, and the Google APIs system image of API
// level <api> (by default the newest stable one made for both arm64-v8a and
// x86_64), each with its size, SHA-1 and license, and those licenses' text.
//
//   node scripts/pins.mjs [api] > src/toolchain/pins.ts
//
// A new toolchain is a new Devices version: boot an emulator from the new pins
// before it ships, and check src/toolchain/host.ts still says where they run.
const REPOSITORY = "https://dl.google.com/android/repository/";
const SYSTEM_IMAGES = `${REPOSITORY}sys-img/google_apis/`;
const STABLE = "channel-0";
const ABIS = ["arm64-v8a", "x86_64"];
const OS = { macosx: "macos", windows: "windows", linux: "linux" };
const ARCH = { aarch64: "arm64", x64: "x64" };

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (text) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name) => {
    if (name[0] !== "#") return ENTITIES[name] ?? whole;
    return String.fromCodePoint(
      Number.parseInt(name.slice(name[1] === "x" ? 2 : 1), name[1] === "x" ? 16 : 10),
    );
  });
const tag = (block, name) => block.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1];
const ref = (block, name) => block.match(new RegExp(`<${name} ref="([^"]+)"`))?.[1];

function parse(xml) {
  const licenses = new Map();
  for (const [, id, text] of xml.matchAll(/<license id="([^"]+)" type="text">([^<]*)<\/license>/g))
    licenses.set(id, decode(text));
  const packages = [];
  for (const [, path, block] of xml.matchAll(
    /<remotePackage path="([^"]+)">([\s\S]*?)<\/remotePackage>/g,
  )) {
    const revision = block.match(/<revision>([\s\S]*?)<\/revision>/)?.[1] ?? "";
    packages.push({
      path,
      block,
      channel: ref(block, "channelRef"),
      license: ref(block, "uses-license"),
      revision: ["major", "minor", "micro"].map((part) => Number(tag(revision, part) ?? 0)),
      archives: [...block.matchAll(/<archive>([\s\S]*?)<\/archive>/g)].map(([, archive]) => ({
        size: Number(tag(archive, "size")),
        sha1: archive.match(/<checksum type="sha1">([0-9a-f]{40})<\/checksum>/)?.[1],
        url: tag(archive, "url"),
        os: OS[tag(archive, "host-os")],
        arch: ARCH[tag(archive, "host-arch")],
      })),
    });
  }
  return { licenses, packages };
}

const newer = (a, b) => {
  for (let i = 0; i < 3; i++)
    if (a.revision[i] !== b.revision[i]) return a.revision[i] > b.revision[i];
  return false;
};
function newestStable(packages, path) {
  const stable = packages.filter((each) => each.path === path && each.channel === STABLE);
  const newest = stable.reduce(
    (best, each) => (best && !newer(each, best) ? best : each),
    undefined,
  );
  if (!newest) throw new Error(`No stable ${path} in Google's list`);
  return newest;
}

async function fetchText(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
}

async function range(url, start, end) {
  const response = await fetch(url, { headers: { range: `bytes=${start}-${end}` } });
  if (response.status !== 206) throw new Error(`${url} answered ${response.status} to a range`);
  return Buffer.from(await response.arrayBuffer());
}

/** What a remote zip's files take once unpacked: the sizes in its central
 * directory, read with range requests (zip64 included) instead of downloading it. */
async function unpackedSize(url) {
  // The last 64 KiB hold the end record; Content-Range says the zip's length.
  const response = await fetch(url, { headers: { range: "bytes=-65558" } });
  if (response.status !== 206) throw new Error(`${url} answered ${response.status} to a range`);
  const tail = Buffer.from(await response.arrayBuffer());
  const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end === -1) throw new Error(`${url} has no end of central directory`);
  let directorySize = tail.readUInt32LE(end + 12);
  let directoryAt = tail.readUInt32LE(end + 16);
  if (directoryAt === 0xffffffff || directorySize === 0xffffffff) {
    const locator = end - 20;
    if (tail.readUInt32LE(locator) !== 0x07064b50)
      throw new Error(`${url} lacks its zip64 locator`);
    const record = await range(
      url,
      Number(tail.readBigUInt64LE(locator + 8)),
      Number(tail.readBigUInt64LE(locator + 8)) + 55,
    );
    directorySize = Number(record.readBigUInt64LE(40));
    directoryAt = Number(record.readBigUInt64LE(48));
  }
  const directory = await range(url, directoryAt, directoryAt + directorySize - 1);
  let total = 0;
  for (let at = 0; at + 46 <= directory.length && directory.readUInt32LE(at) === 0x02014b50; ) {
    let size = directory.readUInt32LE(at + 24);
    const nameLength = directory.readUInt16LE(at + 28);
    const extraLength = directory.readUInt16LE(at + 30);
    const commentLength = directory.readUInt16LE(at + 32);
    if (size === 0xffffffff) {
      // The zip64 extra field (0x0001) holds the real size first.
      for (let extra = at + 46 + nameLength; extra < at + 46 + nameLength + extraLength; ) {
        const id = directory.readUInt16LE(extra);
        const fieldLength = directory.readUInt16LE(extra + 2);
        if (id === 0x0001) size = Number(directory.readBigUInt64LE(extra + 4));
        extra += 4 + fieldLength;
      }
    }
    total += size;
    at += 46 + nameLength + extraLength + commentLength;
  }
  return total;
}

const repository = parse(await fetchText(`${REPOSITORY}repository2-3.xml`));
const images = parse(await fetchText(`${SYSTEM_IMAGES}sys-img2-3.xml`));

const imagePath = (api, abi) => `system-images;android-${api};google_apis;${abi}`;
const stableApis = images.packages
  .filter((each) => each.channel === STABLE)
  .map((each) => each.path.match(/^system-images;android-(\d+(?:\.\d+)?);google_apis;/)?.[1])
  .filter(
    (api) =>
      api &&
      ABIS.every((abi) =>
        images.packages.some(
          (each) => each.path === imagePath(api, abi) && each.channel === STABLE,
        ),
      ),
  );
const api = process.argv[2] ?? stableApis.sort((a, b) => Number(b) - Number(a))[0];

const tools = newestStable(repository.packages, "platform-tools");
const emulator = newestStable(repository.packages, "emulator");
const imagePackages = ABIS.map((abi) => [abi, newestStable(images.packages, imagePath(api, abi))]);
const allLicenses = new Map([...repository.licenses, ...images.licenses]);

const used = new Set([
  tools.license,
  emulator.license,
  ...imagePackages.map(([, each]) => each.license),
]);
const archive = async (kind, pkg, archive, base) => ({
  kind,
  url: `${base}${archive.url}`,
  size: archive.size,
  unpacked: await unpackedSize(`${base}${archive.url}`),
  sha1: archive.sha1,
  license: pkg.license,
  into: pkg.path.split(";").join("/"),
});
const version = (pkg) => pkg.revision.join(".");
const json = (value) => JSON.stringify(value);
// Biome's own layout, so a reprint diffs only where Google's lists changed.
const ts = (value, indent = "") => {
  if (typeof value !== "object") return json(value);
  const inner = `${indent}  `;
  const key = (name) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : json(name));
  const lines = Object.entries(value).map(
    ([name, each]) => `${inner}${key(name)}: ${ts(each, inner)},`,
  );
  return `{\n${lines.join("\n")}\n${indent}}`;
};
const literal = (text) =>
  `\`${text.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${")}\``;

const toolsArchives = Object.fromEntries(
  await Promise.all(
    tools.archives.map(async (each) => [each.os, await archive("tools", tools, each, REPOSITORY)]),
  ),
);
const emulatorArchives = Object.fromEntries(
  await Promise.all(
    emulator.archives.map(async (each) => [
      `${each.os}-${each.arch}`,
      await archive("emulator", emulator, each, REPOSITORY),
    ]),
  ),
);
const imageArchives = Object.fromEntries(
  await Promise.all(
    imagePackages.map(async ([abi, pkg]) => [
      abi,
      await archive("image", pkg, pkg.archives[0], SYSTEM_IMAGES),
    ]),
  ),
);
const firstImage = imagePackages[0][1].block;

process.stdout.write(`// Printed by scripts/pins.mjs from Google's repository2-3.xml and
// google_apis/sys-img2-3.xml on ${new Date().toISOString().slice(0, 10)}. Reprint it to bump them: a new
// toolchain is a new Devices version.

/** One zip from Google: \`into\` is the folder under the SDK root it unpacks
 * into, as Google's package path names it, and the zip holds one top folder. */
export interface Archive {
  kind: "tools" | "emulator" | "image";
  url: string;
  /** The zip's size, as Google lists it. */
  size: number;
  /** What its files take once unpacked, summed from the zip's own index. */
  unpacked: number;
  sha1: string;
  license: LicenseId;
  into: string;
}

export type LicenseId = ${[...used].map((id) => json(id)).join(" | ")};

/** platform-tools ${version(tools)}, by operating system. */
export const PLATFORM_TOOLS = ${ts(toolsArchives)} as const satisfies Record<string, Archive>;

/** The emulator ${version(emulator)}, by operating system and processor. */
export const EMULATOR = ${ts(emulatorArchives)} as const satisfies Record<string, Archive>;

/** The Google APIs system image of API level ${api}, by ABI. */
export const SYSTEM_IMAGE = {
  api: ${json(api)},
  tagId: ${json(tag(firstImage, "id"))},
  tagDisplay: ${json(tag(firstImage, "display"))},
  archives: ${ts(imageArchives, "  ")},
} as const satisfies { archives: Record<string, Archive> } & Record<string, unknown>;

/** The licenses these archives are under, as Google publishes them. */
export const LICENSES: Record<LicenseId, string> = {
${[...used].map((id) => `  ${json(id)}: ${literal(allLicenses.get(id))},`).join("\n")}
};
`);
