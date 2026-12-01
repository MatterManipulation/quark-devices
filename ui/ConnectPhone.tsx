// Connecting a real phone: over Wi-Fi with a pairing code, or by its USB cable.
import { useCall } from "@matter/sdk/window";
import { Button, FieldRow, ProblemNotice, RunOn, Segmented, TextField } from "@matter/ui";
import { type FormEvent, useState } from "react";
import type { Help, Section } from "../src/service.js";
import { devicesService } from "../src/service.js";
import { Guide, HelpView } from "./Guide.js";
import { useElsewhere } from "./here.js";
import "./connect.css";

export function ConnectPhone({
  phones,
  usbHelp,
  openExternal,
}: {
  phones: Section;
  usbHelp: Help | null;
  openExternal: (url: string) => void;
}) {
  const [how, setHow] = useState<"wifi" | "usb">("wifi");
  // Held here, so switching to USB and back keeps what was typed and a Pair under way.
  const wifi = useWifi();
  const elsewhere = useElsewhere();
  return (
    <div className="devices-connect">
      <h1>Connect a phone</h1>
      {/* Which computer the phone connects to, with several. */}
      <RunOn />
      <Segmented<"wifi" | "usb">
        label="How to connect"
        value={how}
        options={[
          { value: "wifi", label: "Wi-Fi" },
          { value: "usb", label: "USB cable" },
        ]}
        onChange={setHow}
      />
      {/* What phones need on this computer, on either way to connect. */}
      {phones.state !== "ready" && <Guide section={phones} openExternal={openExternal} />}
      {how === "wifi" ? (
        <OverWifi wifi={wifi} />
      ) : (
        <>
          <ol className="devices-steps">
            <li>
              On the phone, tap Build number seven times (in Settings, under About phone) to turn on
              Developer options, then turn on USB debugging in them.
            </li>
            <li>
              {elsewhere ? `Plug the phone into ${elsewhere}` : "Plug the phone in"}, unlock it, and
              tap Allow when it asks about USB debugging.
            </li>
          </ol>
          {usbHelp && <HelpView help={usbHelp} openExternal={openExternal} />}
        </>
      )}
    </div>
  );
}

/** What pairing over Wi-Fi holds: the fields, the runs, and whether the latest Pair succeeded. */
function useWifi() {
  const pairing = useCall(devicesService.pair);
  const connecting = useCall(devicesService.connect);
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [connectAt, setConnectAt] = useState("");
  // "Paired" shows while this visit's latest Pair succeeded.
  const [paired, setPaired] = useState(false);
  const pair = (event: FormEvent) => {
    event.preventDefault();
    setPaired(false);
    void pairing.run({ address, code }).then((ran) => setPaired(ran.ok));
  };
  const connect = (event: FormEvent) => {
    event.preventDefault();
    void connecting.run({ address: connectAt });
  };
  return {
    pairing,
    connecting,
    address,
    setAddress,
    code,
    setCode,
    connectAt,
    setConnectAt,
    paired,
    pair,
    connect,
  };
}
type Wifi = ReturnType<typeof useWifi>;

function OverWifi({ wifi }: { wifi: Wifi }) {
  const { pairing, address, setAddress, code, setCode, pair, paired } = wifi;
  return (
    <>
      <ol className="devices-steps">
        <li>
          On the phone, open Settings and find Build number, under About phone (on some phones, in
          Software information).
        </li>
        <li>Tap Build number seven times. Developer options appear in Settings.</li>
        <li>
          In Developer options, turn on Wireless debugging, open it, and tap Pair device with
          pairing code.
        </li>
        <li>Type the address and the code the phone shows. Both must be on the same Wi-Fi.</li>
      </ol>
      {/* Labelled as the phone's pairing dialog labels them. */}
      <form className="devices-form" aria-label="Pair with a code" onSubmit={pair}>
        <FieldRow label="IP address & Port">
          <TextField
            placeholder="192.168.1.20:37123"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </FieldRow>
        <FieldRow label="Wi-Fi pairing code">
          <TextField
            placeholder="123456"
            inputMode="numeric"
            maxLength={6}
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
          />
        </FieldRow>
        <Button
          type="submit"
          variant="primary"
          busy={pairing.busy}
          disabled={code.length !== 6 || !address.trim()}
        >
          {pairing.busy ? "Pairing…" : "Pair"}
        </Button>
      </form>
      {pairing.problem && <ProblemNotice problem={pairing.problem} />}
      {paired && (
        <p className="devices-callout-line">
          Paired. If the phone doesn't appear, connect below with its Wireless debugging address.
        </p>
      )}
      <ByAddress wifi={wifi} />
    </>
  );
}

/** A device's address connects it: a paired phone that didn't list itself, or a
 * device that takes adb over the network without pairing. */
function ByAddress({ wifi }: { wifi: Wifi }) {
  const { connecting, connectAt, setConnectAt, connect } = wifi;
  return (
    <div className="devices-callout">
      <p className="devices-callout-line">
        For a paired device, or one that needs no pairing, enter its address and port.
      </p>
      <form className="devices-form" aria-label="Connect by address" onSubmit={connect}>
        <FieldRow label="IP address & Port">
          <TextField
            placeholder="192.168.1.20:41237"
            value={connectAt}
            onChange={(event) => setConnectAt(event.target.value)}
          />
        </FieldRow>
        <Button type="submit" busy={connecting.busy} disabled={!connectAt.trim()}>
          {connecting.busy ? "Connecting…" : "Connect"}
        </Button>
      </form>
      {connecting.problem && <ProblemNotice problem={connecting.problem} />}
    </div>
  );
}
