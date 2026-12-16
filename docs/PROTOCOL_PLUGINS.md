# Protocol plugins

A protocol is one file in `src/protocols/` plus one line in `src/protocols/registry.ts`. The Builder
form, the hex preview with field highlighting, and the request/response engine all work from the
plugin object; nothing in the UI mentions a specific protocol.

```ts
registerProtocol(myProtocol); // src/protocols/registry.ts
```

## The interface (`src/protocols/types.ts`)

```ts
interface ProtocolPlugin {
  id: string; // "modbus-rtu", stored in packets and captures
  label: string;
  framing: 'gap' | 'delimiter' | 'fixed';
  fieldsSchema: FieldsSchema; // renders the builder form (see below)
  build(fields): Uint8Array; // complete frame incl. checksum; throws FieldError on bad input
  parse(frame, ctx?): ParsedFrame; // NEVER throws; bad input gives valid:false + reason
  checkIntegrity(frame): boolean; // checksum / structure only
  pair?(req, res): boolean; // does `res` answer `req`?
  gapThresholdMs?(bus): number; // silence that separates frames
  expectedResponseLength?(buf): number | null | 'unknown';
}
```

- **`build`** receives typed, JSON-serialisable `fields` (numbers, booleans, arrays, hex strings).
  Throw `new FieldError('count', 'Quantity must be 1–125')` and the form marks that input.
- **`parse`** returns `spans`: `{ start, end, name, value }` byte ranges. The hex view colours
  them, shows `name = value` on hover and lists them as a legend. `ctx.direction` says whether the
  frame is a request or response (`'unknown'` → guess); `ctx.request` lets a response inherit the
  request's start address. For requests, use the same field names as `fieldsSchema` so
  `parse(build(f)).fields` reads back what was built (a test relies on this for Modbus).
- **`expectedResponseLength`** lets the master end a response as soon as it is complete instead of
  waiting for silence: return the total length once known, `null` while more bytes are needed, or
  `'unknown'` to fall back to the gap timer. Without it the engine always uses the gap timer.
- **Exchange** (`src/protocols/exchange.ts`) uses `build`/`parse`/`checkIntegrity`/`pair` plus the
  two hooks above to implement timeout, retries and CRC/exception handling for any protocol.

## `fieldsSchema`: the JSON-Schema subset the form renders

```ts
{ type: 'object', properties: { <name>: PropSchema, ... } }   // property order = form order
```

| `PropSchema` key       | Meaning                                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`                 | `integer` (text box accepting decimal or `0x` hex), `string`, `boolean` (checkbox)                                                                                                     |
| `title`, `description` | Label and hint under the input                                                                                                                                                         |
| `minimum`, `maximum`   | Range checked for integers                                                                                                                                                             |
| `default`              | Initial value                                                                                                                                                                          |
| `x-options`            | `[{ value, label }]`: dropdown of well-known integers plus "Other / custom…"                                                                                                           |
| `x-format`             | For strings: `hex` (→ normalised hex string), `u16list` (→ `number[]`, decimal/hex, negatives allowed to −32768), `bitlist` (→ `boolean[]`)                                            |
| `x-showWhen`           | `{ fc: [3, 4] }` shows the field only for those values; `{ fc: { not: [1, 2] } }` the opposite. Refer to fields that appear earlier. Hidden fields are neither validated nor included. |

`coerceFields(schema, raw)` (in `src/protocols/schemaForm.ts`) turns the form text into typed
`fields` and per-field error messages; `rawFromFields` does the reverse for loading saved packets.

## Adding a protocol: checklist

1. `src/protocols/<name>.ts` exporting a `ProtocolPlugin`.
2. `registerProtocol(...)` line in `registry.ts`.
3. Tests with published example frames: build, parse, bad checksum, malformed input.
4. A fuzz-style test that `parse` never throws (see `tests/modbusRtu.test.ts`).

## Modbus RTU specifics (`modbusRtu.ts`)

- Function codes: 01, 02, 03, 04, 05, 06, 0F, 10, 17, plus any raw function code with hex data.
- "Allow out-of-spec values" skips the Modbus limits (200 registers, 0 quantity, slave 255, FC > 127)
  so a device's rejection of them can be tested. 16-bit and byte-count limits always apply.
- Exception names 01–0B (09 is undefined in the specification and shown as "Reserved").
- Frame gap: 3.5 character times, fixed at 1.75 ms above 19200 baud, or the user override.

## Built-in protocols

| id             | file             | notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modbus-rtu`   | `modbusRtu.ts`   | FC 01–06, 0F, 10, 17, raw. See above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `modbus-tcp`   | `modbusTcp.ts`   | MBAP header (transaction id, protocol id 0, length) + unit id + PDU, no CRC. Adds a `transaction` field to the RTU form and decodes through the RTU parser. Replies pair by transaction id and unit, so several requests can be in flight. `framing/mbapFramer.ts` cuts the TCP stream by the length field. Needs a network link: see [NETWORK.md](NETWORK.md).                                                                                                                                                               |
| `bacnet-ip`    | `bacnet/ip.ts`   | BACnet/IP (Annex J): BVLC header (`81`, function, length) + the same NPDU and APDU as MS/TP (shared code in `bacnet/index.ts`). Every frame starts with the bridge's 6-byte **peer address** (IPv4 + UDP port; all zeros = the bridge default), so the page can tell which device spoke and address one. Who-Is/I-Am are broadcasts (function `0B`); ReadProperty and WriteProperty go unicast (`0A`). Replies pair by invoke id and address. Needs a network link with the bridge in UDP mode: see [NETWORK.md](NETWORK.md). |
| `modbus-ascii` | `modbusAscii.ts` | `:` + hex + LRC + CR LF. Shares the RTU form and decoded fields (it converts to the equivalent RTU frame and reuses that parser, mapping byte spans back onto the text). Frames end at CR LF; `framing/delimiterFramer.ts` assembles them from arbitrary chunks.                                                                                                                                                                                                                                                              |
| `pelco-d`      | `pelcoD.ts`      | 7 bytes: `FF`, address, command 1, command 2, data 1 (pan speed), data 2 (tilt speed), checksum = sum of bytes 2–6 mod 256.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `pelco-p`      | `pelcoD.ts`      | 8 bytes: `A0`, address (0–31), command 1, command 2, data 1, data 2, `AF`, checksum = XOR of bytes 1–7.                                                                                                                                                                                                                                                                                                                                                                                                                       |

Pelco is **one-way** (`expectsResponse` returns `false`): the Builder shows no timeout or retries and
the frame is simply sent. Both share one action table (stop, pan/tilt in 8 directions, zoom, focus, iris,
presets, raw bytes).

DMX512 is _not_ a plugin: it has no request/response frames, so it is its own transmit-only mode
(`protocols/dmx.ts` + `modes/dmx/`). 250000 baud 8N2, a BREAK made with `setSignals`, then a start code
`00` and up to 512 slots, repeated at a chosen rate (at most ~42 Hz for 512 slots). Experimental: the
BREAK needs driver support that many USB-RS485 adapters lack.

## Custom protocols (JSON-defined)

Library → **Protocols** holds an editor. A definition is a JSON object; the Builder form, frame
builder, decoder, integrity check and response-length rule are generated from it, so a custom
protocol behaves like a built-in one (it is registered with `registerProtocol`). Definitions are
stored in the browser and exported/imported with everything else (`customProtocols` in the
[JSON format](JSON_FORMAT.md)).

```json
{
  "id": "my-device",
  "name": "My device",
  "framing": { "type": "fixed", "length": 10 },
  "header": "AA 55",
  "fields": [
    {
      "name": "address",
      "offset": 2,
      "length": 1,
      "type": "uint",
      "default": 1,
      "min": 1,
      "max": 247
    },
    {
      "name": "command",
      "offset": 3,
      "length": 1,
      "type": "uint",
      "options": [
        { "value": 1, "label": "Read" },
        { "value": 2, "label": "Write" }
      ]
    },
    { "name": "value", "offset": 4, "length": 4, "type": "float", "endian": "little", "default": 0 }
  ],
  "checksum": { "type": "crc16-modbus", "endian": "little" }
}
```

**Frame layout:** `header` · (fields and any unused bytes, which are sent as 0 and shown as _reserved_) ·
`checksum` · `footer`. Field `offset`s count from the first byte of the frame, header included.

| Key                   | Meaning                                                                                                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                  | 2–40 characters: `a–z 0–9 -`. Stored in packets (`protocol`). Can't be a built-in id.                                                                                                                         |
| `name`, `description` | Shown in the protocol list.                                                                                                                                                                                   |
| `framing.type`        | `fixed` (needs `framing.length` = total bytes), `delimiter` (the `footer` is the end marker, `header` the optional start marker), or `gap` (frames are separated by silence; `framing.gapMs` optional).       |
| `header`, `footer`    | Constant bytes, hex (`"AA 55"`, `"0D 0A"`).                                                                                                                                                                   |
| `fields[]`            | `name` (letters/digits/`_`), `offset`, `length` (bytes), `type`, optional `endian` (`big` default, `little`), `label`, `description`, `default`, `min`, `max`, `options` (`[{value, label}]`, integers only). |
| field `type`          | `uint`, `int` (1–6 bytes), `float` (4 or 8 bytes), `ascii` (fixed length, padded with NUL, read back trimmed), `bytes` (hex, exactly `length` bytes).                                                         |
| `checksum.type`       | `none`, `sum8`, `xor8`, `crc16-modbus`, `crc16-ccitt` (CRC-16/CCITT-FALSE), `crc8` (poly 0x07).                                                                                                               |
| `checksum.from`       | First byte covered (default 0 = everything before the checksum). E.g. `1` to skip a sync byte.                                                                                                                |
| `checksum.endian`     | Byte order of a 16-bit checksum. Default: `little` for `crc16-modbus`, `big` for `crc16-ccitt`.                                                                                                               |
| `response`            | `false` for a one-way protocol (no answer is awaited).                                                                                                                                                        |

Every frame has the same layout (no variable-length payloads and no length-prefix fields); a request
and its response use the same definition. For a protocol with different request and response layouts,
define two protocols. Validation reports overlapping fields, fields outside a fixed length, impossible
sizes, defaults and options outside their range, bad hex and clashes with built-in ids, with plain
messages (the same ones appear when importing a file). The editor's _Try it_ panel builds a sample frame
and decodes pasted bytes with the field values and byte spans.

## DNP3 (`src/protocols/dnp3/`)

A multi-file plugin: link, application and the plugin itself. `parse` decodes one link frame; the
sniffer analyzer (`dnp3Sniffer.ts`) reassembles segments. Add object types in `application.ts` (`SIZES`
and `decodeValue`).

## Sniffer protocols

Separate from `ProtocolPlugin`: a `SnifferProtocol` (`src/modes/sniffer/snifferProtocols.ts`) says how to
find frames in a passive byte stream and how to read them. Register one with `registerSnifferProtocol`;
it appears in the Sniffer's Protocol picker.

- `createFinder(config)`: a `GapFinder` (by silence) or a `LengthFinder` with your `probe(buf)`.
- `createAnalyzer()`: `analyze(n, bytes, crcOk)` returns kind, address, function, summary and pairing.
- `checkIntegrity(bytes)`: recheck a stored frame's checksum when a capture is replayed.
- `captureProtocolId`: written on recorded frames so the capture reopens with this protocol.
- Optional `inspect` (inspector decode) and `functionLabel`.

`tests/snifferProtocols.test.ts` has a complete stub protocol to copy from.
