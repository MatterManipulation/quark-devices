import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { chmod, mkdir, readdir, rename, rm, stat, statfs } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { UnknownError } from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import yauzl from "yauzl";
import {
  DownloadFailed,
  DownloadMismatch,
  InstallFailed,
  InstallRestoreFailed,
  NoSpace,
  NotEnoughSpace,
  UnpackFailed,
} from "../errors.js";
import { io } from "../programs.js";
import type { Archive } from "./pins.js";

export interface Progress {
  done: number;
  total: number;
}

export interface InstallOptions<E = never, R = never> {
  /** Bytes so far: each archive counts its size twice, once as it downloads
   * and once as it unpacks, so `total` is known before anything starts.
   * About 200 calls a run, the last with `done` equal to `total`. */
  progress?: (progress: Progress) => void;
  /** Once each archive is in place, before the next starts: record it. */
  installed?: (archive: Archive) => Effect.Effect<void, E, R>;
}

const NAMES: Record<Archive["kind"], string> = {
  tools: "Google's Android tools",
  emulator: "the Android emulator",
  image: "the Android system image",
};

/** The most disk an install of `archives` holds at once: every earlier one
 * unpacked, plus the last one's zip beside its unpacked files. */
export function spaceNeeded(archives: readonly Archive[]): number {
  const unpacked = archives.reduce((sum, archive) => sum + archive.unpacked, 0);
  return unpacked + Math.max(0, ...archives.map((archive) => archive.size));
}

/** What an install of `archives` counts to: each archive's size twice, once as
 * it downloads and once as it unpacks. */
export const totalOf = (archives: readonly Archive[]): number =>
  archives.reduce((sum, archive) => sum + 2 * archive.size, 0);

/** Those of `archives` to download, by what's on disk: each not in place, and the
 * one whose folder holds `file` when that file went while its folder stayed, or
 * every one when no folder holds it. */
export function archivesLeft(
  archives: readonly Archive[],
  file: string,
  disk: {
    inPlace(archive: Archive): boolean;
    exists(path: string): boolean;
    folderOf(archive: Archive): string;
  },
): Archive[] {
  const holder = disk.exists(file)
    ? undefined
    : (archives.find((archive) => {
        const path = relative(disk.folderOf(archive), file);
        return path !== "" && !path.startsWith("..") && !isAbsolute(path);
      }) ?? "all");
  return archives.filter(
    (archive) => holder === "all" || archive === holder || !disk.inPlace(archive),
  );
}

/** A byte count as the person reads it. */
export function size(bytes: number): string {
  // A no-break space: a line never ends between the number and its unit.
  return bytes < 1e9 ? `${Math.round(bytes / 1e6)}\u00a0MB` : `${(bytes / 1e9).toFixed(1)}\u00a0GB`;
}

/** An archive's zip until its files are unpacked. A broken connection, Cancel
 * and Matter's end leave it for the next try to go on from. Its pinned hash
 * names it, so another version's is never taken up. */
const PART = ".download-";
const partOf = (sdk: string, archive: Archive) => join(sdk, `${PART}${archive.sha1}.zip`);
const sizeOf = (path: string) =>
  stat(path).then(
    (found) => found.size,
    () => 0,
  );

const PART_KEPT_MS = 7 * 24 * 3_600_000;
/** Removes the parts nobody came back to for a week. */
export const dropOldParts = (sdk: string) =>
  Effect.gen(function* () {
    for (const name of yield* io(async () => (existsSync(sdk) ? await readdir(sdk) : [])))
      yield* io(async () => {
        const path = join(sdk, name);
        if (name.startsWith(PART) && Date.now() - (await stat(path)).mtimeMs > PART_KEPT_MS)
          await rm(path);
      }).pipe(Effect.ignore); // One that stays keeps none of the others.
  }).pipe(Effect.ignore); // In the Log already, by `io`.

/** One scoped install at a time per SDK root. A cancelled transfer settles
 * before its staging folder goes, including on Windows with open file handles. */
export const install = Effect.fn(function* <E, R>(
  sdk: string,
  archives: readonly Archive[],
  { progress, installed }: InstallOptions<E, R>,
) {
  yield* io(() => mkdir(sdk, { recursive: true }));
  const disk = yield* io(() => statfs(sdk));
  const free = disk.bavail * disk.bsize;
  const partSize = async (each: Archive) => Math.min(await sizeOf(partOf(sdk, each)), each.size);
  const parts = yield* io(() => Promise.all(archives.map(partSize)));
  const needed = spaceNeeded(archives) - parts.reduce((sum, part) => sum + part, 0);
  if (free < needed) return yield* new NotEnoughSpace({ needed: size(needed), free: size(free) });
  const report = coalesce(totalOf(archives), progress);
  let base = 0;
  for (const archive of archives) {
    yield* installOne(sdk, archive, (done) => report(base + done));
    base += 2 * archive.size;
    report(base);
    if (installed) yield* installed(archive);
  }
});
type ArchiveError = ReturnType<typeof failure>;
const transfer = <A>(archive: Archive, step: Step, work: (signal: AbortSignal) => Promise<A>) =>
  Effect.callback<A, ArchiveError>((resume, signal) => {
    const done = work(signal);
    done.then(
      (value) => resume(Effect.succeed(value)),
      (cause) => resume(Effect.fail(failure(archive, step, cause))),
    );
    return Effect.promise(() =>
      done.then(
        () => {},
        () => {},
      ),
    );
  });
// Filesystem promises cannot be aborted. Join each one before a cancelled
// unpack releases the archive or removes its staging folder.
const file = <A>(archive: Archive, step: Step, work: () => Promise<A>) =>
  transfer(archive, step, work);
const installOne = Effect.fn(function* (
  sdk: string,
  archive: Archive,
  report: (done: number) => void,
) {
  const staging = join(sdk, ".staging");
  const zip = partOf(sdk, archive);
  const unpacked = join(staging, "unpacked");
  let preserveBefore = false;
  yield* Effect.acquireUseRelease(
    Effect.andThen(
      file(archive, "move", () => rm(staging, { recursive: true, force: true })),
      file(archive, "move", () => mkdir(staging, { recursive: true })),
    ),
    () =>
      Effect.gen(function* () {
        yield* download(archive, zip, report);
        const top = yield* unpack(archive, zip, unpacked, (done) => report(archive.size + done));
        yield* file(archive, "move", () => rm(zip));
        const into = join(sdk, ...archive.into.split("/"));
        yield* file(archive, "move", () => mkdir(dirname(into), { recursive: true }));
        // The swap commits a new installation or restores the old one before
        // interruption can reach staging cleanup. A failed restore keeps its backup.
        yield* Effect.gen(function* () {
          const before = join(staging, "before");
          const previous = yield* renameHeld(archive, into, before).pipe(
            Effect.as(true),
            Effect.catch((error) =>
              (error.cause as NodeJS.ErrnoException)?.code === "ENOENT"
                ? Effect.succeed(false)
                : Effect.fail(error),
            ),
          );
          preserveBefore = previous;
          const published = yield* Effect.result(renameHeld(archive, join(unpacked, top), into));
          if (Result.isFailure(published)) {
            if (previous) {
              const restored = yield* Effect.result(renameHeld(archive, before, into));
              if (Result.isFailure(restored))
                return yield* new InstallRestoreFailed({
                  archive: NAMES[archive.kind],
                  backup: before,
                  cause: new AggregateError(
                    [published.failure.cause, restored.failure.cause],
                    "Publishing and restoring the installation failed",
                  ),
                });
            }
            preserveBefore = false;
            const publish = published.failure;
            return yield* publish instanceof InstallFailed
              ? new InstallFailed({
                  archive: NAMES[archive.kind],
                  cause: publish.cause,
                  restored: previous,
                })
              : publish;
          }
          preserveBefore = false;
        }).pipe(Effect.uninterruptible);
      }).pipe(
        // Only a broken download goes on later: a full disk gets its space back.
        Effect.tapError((error) =>
          error instanceof DownloadFailed
            ? Effect.void
            : Effect.ignore(file(archive, "move", () => rm(zip, { force: true }))),
        ),
      ),
    () =>
      preserveBefore
        ? Effect.void
        : Effect.tryPromise({
            try: () => rm(staging, { recursive: true, force: true }),
            catch: (cause) => new UnknownError(cause, "An error occurred in Effect.tryPromise"),
          }).pipe(
            Effect.catch((error) => Effect.logWarning("A download's staging folder stayed", error)),
          ),
  );
});

/** How long a connection that broke once bytes had come waits before it is
 * taken up again, each time in one download. */
const RECONNECT_WAITS_MS = [1000, 2000, 4000, 8000, 16_000];
/** The connection held but went silent, for the five minutes `fetch` waits: a
 * reconnect would wait them again. */
const wentSilent = (failed: DownloadFailed) => {
  const { code } = ((failed.cause as Error)?.cause ?? {}) as NodeJS.ErrnoException;
  return code === "UND_ERR_BODY_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT";
};

/** Downloads `archive` to `path`, going on from what's there. Where that makes
 * the whole wrong, or the server can't give the rest, all of it is downloaded
 * again, once. */
const download = Effect.fn(function* (
  archive: Archive,
  path: string,
  report: (done: number) => void,
) {
  let part = 0;
  let came = 0;
  const arrived = (done: number) => {
    came = done;
    report(done);
  };
  for (const wait of [...RECONNECT_WAITS_MS, undefined]) {
    part = yield* file(archive, "download", () => sizeOf(path));
    report(part);
    const tried = yield* Effect.result(downloadFrom(part, archive, path, arrived));
    if (Result.isSuccess(tried)) return;
    if (part > 0 && tried.failure instanceof DownloadMismatch) break;
    const broke = came && tried.failure instanceof DownloadFailed && !wentSilent(tried.failure);
    if (!broke || wait === undefined) return yield* tried.failure;
    yield* Effect.logWarning(
      `The download of ${NAMES[archive.kind]} broke off at ${size(came)}: on again in ${wait / 1000} s`,
      tried.failure,
    );
    yield* Effect.sleep(wait);
  }
  yield* downloadFrom(0, archive, path, report);
});

/** What `response` says it brings of an archive asked for from byte `part` on.
 * None for anything else, such as the sign-in page of a hotel's Wi-Fi. */
function brings(response: Response, part: number, { size }: Archive): "rest" | "whole" | undefined {
  const said = (name: string) => response.headers.get(name) ?? "";
  if (response.status === 206) {
    const rest = new RegExp(`^bytes ${part}-\\d+/(${size}|\\*)$`);
    return part > 0 && rest.test(said("content-range")) ? "rest" : undefined;
  }
  const whole =
    response.ok &&
    !said("content-type").startsWith("text/html") &&
    ["", `${size}`].includes(said("content-length"));
  return whole ? "whole" : undefined;
}

const downloadFrom = Effect.fn(function* (
  part: number,
  archive: Archive,
  path: string,
  report: (done: number) => void,
) {
  let hash = createHash("sha1");
  if (part > 0)
    yield* transfer(archive, "download", async (signal) => {
      for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
    });
  if (part >= archive.size)
    return hash.digest("hex") === archive.sha1 ? undefined : yield* mismatch(archive);
  // Google compresses some archives where it may, and `fetch` lets it for a whole
  // one: the length it says would then not be the pinned one.
  const headers: HeadersInit =
    part > 0 ? { range: `bytes=${part}-` } : { "accept-encoding": "identity" };
  const response = yield* transfer(archive, "download", (signal) =>
    fetch(archive.url, { signal, headers }),
  );
  // Nothing of the part is touched before the answer is known to be the archive.
  const brought = brings(response, part, archive);
  if (!brought && part > 0 && [206, 416].includes(response.status)) return yield* mismatch(archive);
  if (!brought || !response.body) {
    const [type, length] = ["content-type", "content-length"].map((n) => response.headers.get(n));
    const said = `Google answered ${response.status} with ${length} bytes of ${type}`;
    return yield* failure(archive, "download", new Error(said));
  }
  // A server that knows no ranges answers with the whole archive.
  const whole = brought === "whole";
  if (whole) hash = createHash("sha1");
  let size = whole ? 0 : part;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > archive.size) return done(mismatch(archive));
      hash.update(chunk);
      report(size);
      done(null, chunk);
    },
  });
  const body = Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
  yield* transfer(archive, "download", (signal) =>
    pipeline(body, count, createWriteStream(path, { flags: whole ? "w" : "a" }), { signal }),
  );
  if (size < archive.size)
    return yield* failure(archive, "download", new Error(`The answer ended at byte ${size}`));
  if (hash.digest("hex") !== archive.sha1) return yield* mismatch(archive);
});

const mismatch = (archive: Archive) => new DownloadMismatch({ archive: NAMES[archive.kind] });

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;
const UNIX = 3;

/** Unpacks `file` into the new folder `into`, refusing what doesn't fit one
 * top folder of plain files and folders, and answers that folder's name.
 * Files keep the Unix modes their zip records, so programs stay executable.
 * `report` counts the compressed bytes unpacked. */
const unpack = Effect.fn(function* (
  archive: Archive,
  path: string,
  into: string,
  report: (done: number) => void,
) {
  return yield* Effect.acquireUseRelease(
    Effect.callback<yauzl.ZipFile, ArchiveError>((resume) =>
      yauzl.open(path, { lazyEntries: true, autoClose: false }, (error, opened) =>
        resume(error ? Effect.fail(failure(archive, "unpack", error)) : Effect.succeed(opened)),
      ),
    ),
    Effect.fn(function* (zip) {
      let top: string | undefined;
      let base = 0;
      for (
        let entry = yield* nextEntry(archive, zip);
        entry;
        entry = yield* nextEntry(archive, zip)
      ) {
        // yauzl refuses absolute names and `..` before an entry gets here.
        const [first, ...rest] = entry.fileName.split("/");
        const unix = entry.versionMadeBy >> 8 === UNIX;
        const mode = unix ? entry.externalFileAttributes >>> 16 : 0;
        const folder = entry.fileName.endsWith("/");
        top ??= first;
        if (!first || first !== top || (!folder && rest.length === 0))
          return yield* failure(
            archive,
            "unpack",
            new Error(`${entry.fileName} is outside the archive's one top folder`),
          );
        if ((mode & S_IFMT) === S_IFLNK)
          return yield* failure(
            archive,
            "unpack",
            new Error(`${entry.fileName} is a symbolic link`),
          );
        const path = join(into, ...entry.fileName.split("/"));
        if (folder) {
          yield* file(archive, "unpack", () => mkdir(path, { recursive: true }));
          continue;
        }
        yield* file(archive, "unpack", () => mkdir(dirname(path), { recursive: true }));
        const { compressedSize, uncompressedSize } = entry;
        yield* Effect.acquireUseRelease(
          Effect.callback<Readable, ArchiveError>((resume) =>
            zip.openReadStream(entry, (error, opened) =>
              resume(
                error ? Effect.fail(failure(archive, "unpack", error)) : Effect.succeed(opened),
              ),
            ),
          ),
          (stream) => {
            let written = 0;
            const count = new Transform({
              transform(chunk: Buffer, _encoding, done) {
                written += chunk.length;
                report(
                  base + Math.floor((compressedSize * written) / Math.max(uncompressedSize, 1)),
                );
                done(null, chunk);
              },
            });
            return transfer(archive, "unpack", (signal) =>
              pipeline(stream, count, createWriteStream(path, { flags: "wx" }), { signal }),
            );
          },
          // Acquisition is uninterruptible; even a stream delivered after
          // cancellation is owned here before a pipeline can start.
          (stream) =>
            Effect.sync(() => {
              stream.destroy();
            }),
        );
        // Windows keeps no Unix modes, and a missing write bit would make the file read-only.
        if (mode & 0o777 && process.platform !== "win32")
          yield* file(archive, "unpack", () => chmod(path, mode & 0o777));
        base += compressedSize;
      }
      if (!top) return yield* failure(archive, "unpack", new Error("The archive is empty"));
      return top;
    }),
    (zip) => Effect.sync(() => zip.close()),
  );
});

const nextEntry = (archive: Archive, zip: yauzl.ZipFile) =>
  Effect.callback<yauzl.Entry | undefined, ArchiveError>((resume) => {
    let settled = () => {};
    const done = new Promise<void>((resolve) => {
      settled = resolve;
    });
    const clear = () => zip.off("entry", onEntry).off("end", onEnd).off("error", onError);
    const settle = (outcome: Effect.Effect<yauzl.Entry | undefined, ArchiveError>) => {
      clear();
      settled();
      resume(outcome);
    };
    const onEntry = (entry: yauzl.Entry) => settle(Effect.succeed(entry));
    const onEnd = () => settle(Effect.succeed(undefined));
    const onError = (error: Error) => settle(Effect.fail(failure(archive, "unpack", error)));
    zip.on("entry", onEntry).on("end", onEnd).on("error", onError);
    zip.readEntry();
    // readEntry has no cancellation API. Keep its error handling until the
    // native read settles, before interruption closes the enclosing zip.
    return Effect.promise(() => done);
  });

const HELD_WAITS_MS = [10, 20, 50, 100, 200, 400, 800, 1600];

/** Renames `from` to `to`, waiting out Windows' hold on a folder another
 * process has open for a moment, as antivirus does on new programs. */
const renameHeld = (
  archive: Archive,
  from: string,
  to: string,
): Effect.Effect<void, ArchiveError> =>
  Effect.gen(function* () {
    for (const wait of [...HELD_WAITS_MS, undefined]) {
      const outcome = yield* Effect.exit(file(archive, "move", () => rename(from, to)));
      if (Exit.isSuccess(outcome)) return;
      // Only ordinary IO failures enter this path; defects and interruption propagate.
      const error = yield* Effect.flip(Effect.failCause(outcome.cause));
      const code = (error.cause as NodeJS.ErrnoException)?.code ?? "";
      if (wait === undefined || process.platform !== "win32" || !HELD.includes(code))
        return yield* error;
      yield* Effect.sleep(wait);
    }
  });
const HELD = ["EPERM", "EACCES", "EBUSY"];

type Step = "download" | "unpack" | "move";
function failure(archive: Archive, step: Step, cause: unknown) {
  if (cause instanceof DownloadMismatch) return cause;
  const Failure =
    (cause as NodeJS.ErrnoException)?.code === "ENOSPC"
      ? NoSpace
      : { download: DownloadFailed, unpack: UnpackFailed, move: InstallFailed }[step];
  return new Failure({ archive: NAMES[archive.kind], cause });
}

/** `progress` for every 1/200 of `total` and at its end. */
function coalesce(
  total: number,
  progress: ((progress: Progress) => void) | undefined,
): (done: number) => void {
  const step = Math.max(1, Math.floor(total / 200));
  let last = -step;
  return (done) => {
    if (!progress || (Math.abs(done - last) < step && done !== total) || done === last) return;
    last = done;
    progress({ done, total });
  };
}
