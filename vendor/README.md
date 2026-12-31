# Vendored

`scrcpy-server-v4.0`: the scrcpy server serve-emu runs on an Android device to stream its screen, from
https://github.com/Genymobile/scrcpy/releases/download/v4.0/scrcpy-server-v4.0, SHA-256
`84924bd564a1eb6089c872c7521f968058977f91f5ff02514a8c74aff3210f3a` (scrcpy's own SHA256SUMS.txt).
Apache License 2.0, in `scrcpy-LICENSE`. Devices carries it so serve-emu never downloads it: `scripts/place-scrcpy.mjs`
puts it in serve-emu's folder after npm installs, and the build carries it from there. Its version must be
the one the pinned `expo-device-hub` names (`SCRCPY_VERSION` in serve-emu's `scrcpy-server.js`); installing fails otherwise.

`scripts/own-hub-streams.mjs` also repairs the pinned hub's two serve-sim entries before the package is sealed: its log readers use Devices' stdin-owned simulator supervisor. An unfamiliar launcher fails installation rather than leaving a process outside its owner.

`scripts/quiet-screens.mjs` changes the pinned `@expo/hub-client` and serve-emu so a shown Android screen asks its device only for the app in front, and Rotate for the pose it then has. An unfamiliar build of either fails installation.
