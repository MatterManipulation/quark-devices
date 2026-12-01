/** simctl's child belongs to launchd_sim, outside Matter's process group. Its
 * stdin is the lifetime: even a killed simctl closes it. Keep that pipe open
 * until the reader ends. sh strips DYLD_* on entry; restore the simulator root
 * before launching its binary. Save stdin before POSIX sh redirects background
 * jobs to /dev/null; only the input waiter inherits that descriptor. Signal only
 * the children this shell started. */
export const LOG_STREAM_OWNER = `
export DYLD_ROOT_PATH="$SIMULATOR_ROOT"
exec 3<&0
"$@" </dev/null 3<&- &
program=$!
( read -r unused <&3; kill -TERM "$program" 2>/dev/null ) &
reader=$!
exec 3<&- 0<&-
trap 'kill -TERM "$program" "$reader" 2>/dev/null; wait; exit 143' HUP INT TERM
wait "$program"
result=$?
kill -TERM "$reader" 2>/dev/null
wait "$reader" 2>/dev/null
exit "$result"
`;

export const logStreamOwner = ["/bin/sh", "-c", LOG_STREAM_OWNER, "devices-log-stream"] as const;
