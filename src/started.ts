// What starting a device answers, and what its card reads of the call. No
// Node and no SDK: the window's views import it.
import * as Schema from "effect/Schema";

/** The call's input as its card reads it: the device by its id. */
export const startedInput = Schema.Struct({ id: Schema.String });
/** It answers once the device is ready, by the name the person knows it by. */
export const startResult = Schema.Struct({ ready: Schema.String });
