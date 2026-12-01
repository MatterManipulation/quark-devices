// What the log's choice of app says: a name, never an id.
import { expect, it } from "vitest";
import { logApp } from "../ui/logs.js";

it("names the app on screen by its name, and an app without one as App on screen", () => {
  expect(logApp({ id: "com.example.maps", label: "Maps" })).toEqual({
    id: "com.example.maps",
    label: "Maps",
  });
  // The iPhone home screen has an id and no name.
  expect(logApp({ id: "com.apple.springboard", label: undefined })).toEqual({
    id: "com.apple.springboard",
  });
});
