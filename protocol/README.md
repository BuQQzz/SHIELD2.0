# SHIELD phone protocol

How the SHIELD Android app talks to SHIELD on the desktop. One WebSocket, one JSON
object per frame, each with a `type`.

- `schema/v0.json` is the source of truth (JSON Schema 2020-12).
- `examples/valid.json` and `examples/invalid.json` are sample frames. Both the
  desktop tests (`electron/gateway/protocol.test.ts`) and the Android tests
  (`android/app/src/test/.../ProtocolTest.kt`) check them, so a change that
  only one side picks up fails a test on the other.
- The TypeScript types (`electron/gateway/protocol.ts`) and the Kotlin types
  (`android/.../protocol/Protocol.kt`) are written by hand to match the schema.
  When you change the schema, change both, add an example, and run both test
  suites.

Nothing here is loaded by the desktop renderer, and Vite, Tailwind and ESLint
skip this folder, so editing it doesn't reload a running dev app.

## Connecting

1. The desktop shows a QR code (Settings, Phone). It holds the PC's address,
   port and a pairing token: `shield://pair?host=192.168.1.20&port=8765&token=…&name=DESKTOP-PC`.
2. The phone opens `ws://host:port/v0` and sends `hello` with the token as its
   first frame. The token never goes in the URL, so it doesn't end up in logs.
3. The PC answers `welcome` (its name, shared settings, the loaded model, and a
   running turn if there is one), or `error` `unauthorized` and closes.
4. Either side sends `ping` every 20 seconds; the other answers `pong`. After 3
   missed pongs the connection counts as lost and the phone reconnects with
   backoff.

The gateway is off until the user turns it on. llama-server stays on 127.0.0.1;
only the gateway listens on the network. Away from home, the phone reaches the
PC over Tailscale with the same protocol.

## A turn

```
phone                           PC
chat.send  ─────────────────▶
           ◀─────────────────  turn.started   (chatId, turnId, message ids)
           ◀─────────────────  turn.token     (seq 0, 1, 2 … batched ~50 ms)
           ◀─────────────────  turn.tool      (running → done/failed)
           ◀─────────────────  turn.approval  (when the permission mode asks)
approval.answer ────────────▶
           ◀─────────────────  turn.approval.closed (by phone/desktop)
           ◀─────────────────  turn.stats
           ◀─────────────────  turn.ended     (done / stopped / failed)
```

- One turn runs at a time across desktop and phone (one GPU). A `chat.send`
  while another turn runs gets `error` `busy`.
- `clientMessageId` makes a resend after a reconnect safe: the PC runs a given
  id once.
- After a reconnect, `welcome.activeTurn` names a turn still running; the phone
  fetches it with `chat.get` and keeps streaming from there.
- An approval can be answered on either device. The first answer wins and both
  get `turn.approval.closed`.
- There is no "always allow" on the phone. Autonomy is the shared permission
  mode (`ask`, `auto`, `plan`, `readonly`), changed with `settings.set`; it
  changes the desktop's setting too.

## Models

`model.list` returns what's loaded and what's on disk (and whether each fits in
the GPU). The phone asks the user before sending `model.load`, because loading
a model takes the shared GPU. Progress comes back as `model.status`.

## Versioning

`hello.protocol` and `welcome.protocol` carry the version. Adding an optional
field keeps v0. Removing or renaming a field, or changing its meaning, makes
v1: the PC then answers an old phone with `error` `unsupported_protocol`.
