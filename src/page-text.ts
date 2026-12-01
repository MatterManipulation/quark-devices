// What a page says, as an agent reads it: its words cleaned and cut, and its
// addresses without what can hold a secret. Pure. All of it is the page's own:
// data, never followed.

const LINE_MAX = 400;
const ADDRESS_MAX = 300;
/** Controls and line ends, which part words. */
const PARTING = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;
/** Marks that turn or hide the words around them, and half characters: they part none. */
const UNSEEN = /[\p{Cf}\p{Cs}]+/gu;
const cut = (text: string, max: number) => {
  const points = [...text];
  return points.length > max ? `${points.slice(0, max).join("")}…` : text;
};

/** Whether a host is this device, or one of a private network: its addresses
 * are a developer's own. `URL` has written every form of an IPv4 address as
 * four numbers, and IPv6 in brackets. */
export function privateHost(host: string): boolean {
  const name = host.toLowerCase();
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  const four = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(name);
  if (four) {
    const [a, b] = [Number(four[1]), Number(four[2])];
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }
  return /^\[(::1|f[cd][0-9a-f]{2}:.*|fe[89ab][0-9a-f]:.*)\]$/.test(name);
}

/** Schemes whose address has a host: another's holds its content or its app's. */
const HOSTED = new Set(["http:", "https:", "ws:", "wss:"]);

/** What an address's query or fragment starts with, written out or encoded. */
const TAIL = /(?:[?#]|%3f|%23).*/i;
const withoutTail = (text: string) => text.replace(TAIL, "");

/** An address as an agent reads it: without a name and password, and without
 * its query and fragment unless its host is private. */
export function shownAddress(address: string): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return "(no address)";
  }
  if (!HOSTED.has(url.protocol)) return `${url.protocol}…`;
  const path = privateHost(url.hostname)
    ? `${url.pathname}${url.search}${url.hash}`
    : withoutTail(url.pathname);
  return cut(
    `${url.protocol}//${url.host}${path}`.replace(PARTING, "").replace(UNSEEN, ""),
    ADDRESS_MAX,
  );
}

const SCHEME = /[a-z][a-z0-9+.-]*:\/\//gi;

/** One word of a page's, which may hold an address of any form: from its first
 * `?` or `#` on it is left out, be it one or not. A lone address with a scheme
 * is shown as `shownAddress` does; a word that holds two lends neither's host. */
function shownWord(word: string): string {
  const [scheme, another] = [...word.matchAll(SCHEME)];
  const before = scheme ? word.slice(0, scheme.index) : "";
  if (!scheme || another || TAIL.test(before))
    return withoutTail(word.replace(/\/\/[^/@]*@/g, "//"));
  const [, address = "", after = ""] = /^([^"'<>`]*)(.*)$/.exec(word.slice(scheme.index)) ?? [];
  return `${before}${shownAddress(address)}${withoutTail(after)}`;
}

/** A page's words on one line, with no query or fragment left in any of them
 * but a private address's own. */
export function shownText(text: string): string {
  const words = text
    .slice(0, LINE_MAX * 4)
    .replace(PARTING, " ")
    .replace(UNSEEN, "")
    .split(/\s+/)
    .map(shownWord)
    .filter((word) => word !== "");
  return cut(words.join(" "), LINE_MAX);
}
