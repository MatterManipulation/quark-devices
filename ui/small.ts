// A device's picture in the size the list shows it: the whole one is some ten
// megabytes once drawn, for each device.
import { screenShape } from "./shape.js";

export interface Small {
  /** Its screen's shape, width over height. */
  readonly shape: number;
  /** None when the screen was all black: asleep. */
  readonly url?: string;
}

/** The list's 200 px, on a phone's dense screen. */
const HEIGHT = 600;
/** A channel at most this bright is black. */
const BLACK = 16;

/** A glance as an image's address: no page fetches it again. */
export const dataUrl = ({ image, mimeType }: { image: string; mimeType: string }) =>
  `data:${mimeType};base64,${image}`;

/** The picture at `url`, small; it fails when that is no picture. */
export async function drawSmall(url: string): Promise<Small> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const shape = screenShape({ width: image.naturalWidth, height: image.naturalHeight });
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!shape || !context) throw new Error("The picture can't be drawn");
  canvas.height = HEIGHT;
  canvas.width = Math.round(HEIGHT * shape);
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const lit = data.some((value, at) => at % 4 !== 3 && value > BLACK);
  return lit ? { shape, url: canvas.toDataURL("image/jpeg", 0.9) } : { shape };
}
