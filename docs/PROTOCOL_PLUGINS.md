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
