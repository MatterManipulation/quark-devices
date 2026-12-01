# A device beside your work

In a conversation's + menu choose **Add from a quark**, then Devices and a device. Press its chip to see its screen and controls above the message box, or **Open in Devices** to open it beside the chat. Start an off device when you need it; closing either view leaves it running in Devices. A disconnected or deleted device stays in place with a message.

## For quarks

The package is `@matter/devices`, entry `@matter/devices/devices`. Add `devices.v1` to `uses`. Its `list()` returns Devices' known roster (`id`, `name`, `kind`, `state`) without waiting on a device or refreshing a tool. Hold `Gluons.ref(devices.v1, "device", id)` and draw it with `GluonBox`. Use `fill` when your holder has a definite height; without it the device takes 400 px, inside the box Matter gives a held item.

Devices draws its own screen, toolbar and logs wherever held. Its identity is the `id` accepted by `matter_devices_screenshot`, `matter_devices_use`, `start`, `stop`, `logs` and `copy`. Allowed actions and person/agent control stay Devices' own. No new agent tool is added.

`src/gluons.ts` handles find/describe from the published state; `ui/DeviceGluon.tsx` reuses the window's stage. Neither holds a device lifetime.
