// An Android screen as an agent is shown it: a PNG small enough to be seen
// whole, made here from the pixels `screencap` prints. The device's own PNG of a
// detailed screen is more than an answer can carry, and takes it most of a second.
import { promisify } from "node:util";
import { crc32, deflate, gunzip } from "node:zlib";

/** All of Claude's models see this much of a picture, on its long side and in all. The
 * newer see more, but for the others a larger one is made smaller again, at a scale
 * nobody tells the agent. */
const LONG_SIDE = 1568;
const PIXELS = 1_176_000;
/** An answer holds 4 MiB, the picture written as base64. Only noise comes near. */
const PNG_MAX = 3_000_000;
/** The most a capture unpacks to: an 8K screen is twice under it. */
const RAW_MAX = 256_000_000;

const inflate = promisify(gunzip);
const pack = promisify(deflate);

export interface AgentPicture {
  readonly png: Buffer;
  /** Its size over the screen's, in whole hundredths: 1 when it's the screen's own. */
  readonly scale: number;
}

/** Android's names for a pixel of red, green, blue and one byte more. Others are as long
 * in another order (blue first, ten bits a colour), and would show wrong colours. */
const RGBA_8888 = 1;
const RGBX_8888 = 2;

/** The picture in what `rawScreencapCommand` printed, or none when that isn't one or
 * its colours are written another way. */
export async function agentPicture(sent: Buffer): Promise<AgentPicture | undefined> {
  const raw =
    sent[0] === 0x1f && sent[1] === 0x8b ? await inflate(sent, { maxOutputLength: RAW_MAX }) : sent;
  if (raw.length < 12) return undefined;
  const width = raw.readUInt32LE(0);
  const height = raw.readUInt32LE(4);
  const format = raw.readUInt32LE(8);
  if (format !== RGBA_8888 && format !== RGBX_8888) return undefined;
  // Width, height and format, then from Android 9 the colour space, then RGBA.
  const head = raw.length - width * height * 4;
  if (!width || !height || (head !== 12 && head !== 16)) return undefined;
  const pixels = raw.subarray(head);
  const fits = Math.min(1, LONG_SIDE / Math.max(width, height), Math.sqrt(PIXELS / width / height));
  for (let scale = hundredths(fits); ; scale = hundredths(scale * 0.8)) {
    const png = await encode(shrink(pixels, width, height, scale));
    if (png.length <= PNG_MAX) return { png, scale };
  }
}

/** The device's own PNG in what `screencapCommand` printed, whose warnings come before
 * it; none when it didn't arrive to its end. */
export function wholePng(sent: Buffer): Buffer | undefined {
  const at = sent.indexOf(SIGNATURE);
  return at >= 0 && sent.subarray(-END.length).equals(END) ? sent.subarray(at) : undefined;
}

const hundredths = (scale: number) => Math.max(1, Math.floor(scale * 100)) / 100;

interface Rgb {
  readonly width: number;
  readonly height: number;
  readonly data: Buffer;
}

/** Each pixel is the average of the screen's under it, so small text stays readable. */
function shrink(rgba: Buffer, fromWidth: number, fromHeight: number, scale: number): Rgb {
  const width = Math.max(1, Math.round(fromWidth * scale));
  const height = Math.max(1, Math.round(fromHeight * scale));
  const columns = spread(fromWidth, width);
  const rows = spread(fromHeight, height);
  const stride = width * 3;
  const row = new Float32Array(stride + 3);
  const sums = new Float32Array(stride * (height + 1));
  for (let y = 0, from = 0; y < fromHeight; y++) {
    row.fill(0);
    for (let x = 0; x < fromWidth; x++, from += 4) {
      const to = (columns.first[x] as number) * 3;
      const share = columns.share[x] as number;
      for (let c = 0; c < 3; c++) {
        const value = rgba[from + c] as number;
        row[to + c] = (row[to + c] as number) + value * share;
        row[to + c + 3] = (row[to + c + 3] as number) + value * (1 - share);
      }
    }
    const to = (rows.first[y] as number) * stride;
    const share = rows.share[y] as number;
    for (let i = 0; i < stride; i++) {
      const value = row[i] as number;
      sums[to + i] = (sums[to + i] as number) + value * share;
      sums[to + i + stride] = (sums[to + i + stride] as number) + value * (1 - share);
    }
  }
  const each = (width / fromWidth) * (height / fromHeight);
  const data = Buffer.alloc(stride * height);
  for (let i = 0; i < data.length; i++) data[i] = Math.min(255, (sums[i] as number) * each + 0.5);
  return { width, height, data };
}

/** For each of `from` pixels along a side made `to` long: the first pixel it falls
 * in, and how much of it does. The rest falls in the next. */
function spread(from: number, to: number) {
  const first = new Uint32Array(from);
  const share = new Float32Array(from);
  for (let i = 0; i < from; i++) {
    const at = Math.floor((i * to) / from);
    first[i] = at;
    share[i] = Math.min(1, ((at + 1) * from) / to - i);
  }
  return { first, share };
}

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PAETH = 4;

async function encode({ width, height, data }: Rgb): Promise<Buffer> {
  const stride = width * 3;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const to = y * (stride + 1);
    const from = y * stride;
    rows[to] = PAETH;
    for (let i = 0; i < stride; i++) {
      const left = i < 3 ? 0 : (data[from + i - 3] as number);
      const up = y === 0 ? 0 : (data[from + i - stride] as number);
      const corner = i < 3 || y === 0 ? 0 : (data[from + i - stride - 3] as number);
      const byLeft = Math.abs(up - corner);
      const byUp = Math.abs(left - corner);
      const byCorner = Math.abs(left + up - 2 * corner);
      const near = byLeft <= byUp && byLeft <= byCorner ? left : byUp <= byCorner ? up : corner;
      rows[to + 1 + i] = (data[from + i] as number) - near;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8); // Eight bits each of red, green and blue.
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", await pack(rows)), END]);
}

function chunk(name: string, data: Buffer): Buffer {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(name, 4, "latin1");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
}

const END = chunk("IEND", Buffer.alloc(0));
