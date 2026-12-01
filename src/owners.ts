// What owns what in Devices, each a service with a scope of its own, built in
// the order they depend on each other. `outside` is what reaches past Devices'
// own programs: the computer it runs on, adb's socket, and an app's through it.
import * as Layer from "effect/Layer";
import { AgentDevice } from "./agent.js";
import { AppSockets } from "./android/app-socket.js";
import { Adb, AdbPort } from "./android/link.js";
import { Emulators } from "./android/running.js";
import { Simulators } from "./apple/simulators.js";
import { Files } from "./files.js";
import { Hub } from "./hub.js";
import { Logs } from "./logs.js";
import { Pages } from "./page.js";
import { Roster } from "./roster.js";
import { Shots } from "./shots.js";
import { Computer } from "./toolchain/host.js";
import { Toolchain } from "./toolchain/toolchain.js";

export const outside = Layer.mergeAll(Computer.layer, AdbPort.layer, AppSockets.layer);

export const owners = Layer.mergeAll(
  AgentDevice.layer,
  Logs.layer,
  Files.layer,
  Shots.layer,
  Pages.layer,
).pipe(
  Layer.provideMerge(Hub.layer),
  Layer.provideMerge(Roster.layer),
  Layer.provideMerge(Layer.mergeAll(Emulators.layer, Simulators.layer)),
  Layer.provideMerge(Adb.layer),
  Layer.provideMerge(Toolchain.layer),
);
