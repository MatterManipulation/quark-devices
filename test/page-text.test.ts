import { expect, test } from "vitest";
import { privateHost, shownAddress, shownText } from "../src/page-text.js";

test("an address is shown without its query, fragment, name and password unless its host is private", () => {
  for (const [address, shown] of [
    ["https://u:p@a.test/reset?token=SECRET#SECRET", "https://a.test/reset"],
    ["https://a.test:8443/", "https://a.test:8443/"],
    ["wss://a.test/s?ticket=SECRET", "wss://a.test/s"],
    ["http://localhost:5173/x?a=1#b", "http://localhost:5173/x?a=1#b"],
    ["http://u:p@192.168.1.5/x?a=1", "http://192.168.1.5/x?a=1"],
    ["http://10.0.2.2/?a=1", "http://10.0.2.2/?a=1"],
    ["http://[::1]:80/?a=1", "http://[::1]/?a=1"],
    // Forms of 127.0.0.1, and hosts that only look private.
    ["http://0x7f.1/?a=1", "http://127.0.0.1/?a=1"],
    ["http://127.0.0.1.evil.test/?k=SECRET", "http://127.0.0.1.evil.test/"],
    ["http://localhost.evil.test/?k=SECRET", "http://localhost.evil.test/"],
    ["http://172.32.0.1/?k=SECRET", "http://172.32.0.1/"],
    // What has no host holds its content.
    ["data:text/html,SECRET", "data:…"],
    ["blob:https://a.test/SECRET", "blob:…"],
    ["javascript:SECRET", "javascript:…"],
    ["file:///data/user/0/app/SECRET", "file:…"],
    ["not an address", "(no address)"],
  ])
    expect(shownAddress(address as string), address).toBe(shown);
  expect(shownAddress(`https://a.test/${"x".repeat(5000)}`).length).toBeLessThan(310);
  expect(privateHost("[fd00::1]")).toBe(true);
  expect(privateHost("[2001:db8::1]")).toBe(false);
});

test("no query or fragment is left in any word of a page's, but a lone private address's", () => {
  for (const [words, shown] of [
    ["see https://a.test/v1?token=SECRET#f, then", "see https://a.test/v1 then"],
    ["GET /v1/me?token=SECRET failed", "GET /v1/me failed"],
    ["items?token=SECRET", "items"],
    ["./a?b=SECRET ../c#SECRET", "./a ../c"],
    ["?t=SECRET #SECRET", ""],
    ["//a.test/x?t=SECRET", "//a.test/x"],
    ["//u:SECRET@a.test/x", "//a.test/x"],
    ['url("items?token=SECRET")', 'url("items'],
    ['{"next":"a?b=SECRET","c":1}', '{"next":"a'],
    ["GET:items?token=SECRET,(x)", "GET:items"],
    ["items%3Ftoken=SECRET a%23SECRET", "items a"],
    ["https://a.test/x%3Ftoken=SECRET", "https://a.test/x"],
    ["blob:https://a.test/x?t=SECRET", "blob:https://a.test/x"],
    ['"https://a.test/x?t=SECRET","items?k=SECRET"', '"https://a.test/x","items'],
    ["HTTPS://A.test/x?t=SECRET", "https://a.test/x"],
    // A private address keeps its own, and lends it to nothing else.
    ["at http://localhost:3000/x?page=2 now", "at http://localhost:3000/x?page=2 now"],
    ["http://localhost/,https://a.test/?t=SECRET", "http://localhost/,https://a.test/"],
    ["next=items?u=http://localhost/?t=SECRET", "next=items"],
    ['"http://localhost/a?b=1","items?k=SECRET"', '"http://localhost/a?b=1","items'],
    ["what? yes", "what yes"],
  ])
    expect(shownText(words as string), words).toBe(shown);
});

test("a page's words are one clean, short line", () => {
  const [turn, nul, esc, hidden, lone] = [0x202e, 0, 0x1b, 0x200b, 0xd800].map((code) =>
    String.fromCharCode(code),
  );
  expect(shownText(`a${turn}b${nul}c\nd${esc}[31m${hidden}e`)).toBe("ab c d [31me");
  // A mark no one sees doesn't end the word that holds a query.
  expect(shownText(`items?${hidden}token=SECRET`)).toBe("items");
  expect(shownText(`${lone}lone`)).toBe("lone");
  expect([...shownText("😀".repeat(5000))].length).toBeLessThanOrEqual(401);
  // A long line costs no more than a short one.
  expect(shownText("/".repeat(2_000_000)).length).toBeLessThanOrEqual(401);
});
