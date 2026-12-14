/** The one-time link and QR code that pair a phone with this PC */

import os from "os";
import QRCode from "qrcode";
import type { PairingStore } from "../../gateway/pairing.js";
import { localAddresses } from "../../gateway/network.js";

/** A one-time pairing link and QR code: this PC's home address (or the one asked for), with Tailscale as the alternative */
export async function createPairing(store: PairingStore, address?: string) {
  const config = store.get();
  const addresses = localAddresses();
  const host =
    address && addresses.some((a) => a.address === address)
      ? address
      : addresses[0]?.address;
  if (!host)
    return {
      error:
        "This PC has no home network address. Connect it to Wi-Fi or Ethernet.",
    };
  const { token, expiresAt } = store.createPairingToken();
  const params = new URLSearchParams({
    host,
    port: String(config.port),
    token,
    name: os.hostname(),
  });
  const tailscale = addresses.find(
    (a) => a.kind === "tailscale" && a.address !== host
  );
  if (tailscale) params.set("alt", tailscale.address);
  const uri = `shield://pair?${params.toString()}`;
  const qr = await QRCode.toDataURL(uri, {
    errorCorrectionLevel: "M",
    margin: 1,
    width: 280,
  });
  return { uri, qr, host, expiresAt };
}
