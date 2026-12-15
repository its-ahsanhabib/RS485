# JSON format `rs485kit/2`

Every export is one JSON document. The authoritative definition is the JSON Schema in
[`src/schema/rs485kit.schema.json`](../src/schema/rs485kit.schema.json); every import is validated
against it and problems are reported in plain language (for example
`packets[2] ("Read meter").hex: not valid hex bytes`). This page is kept in sync with that file.

```json
{
  "schema": "rs485kit/2",
  "exportedAt": "2026-12-15T13:50:00Z",
  "bus": { "baudRate": 9600, "dataBits": 8, "parity": "none", "stopBits": 1, "interFrameMs": null },
  "packets": [ ... ],
  "registerMaps": [ ... ],
  "pollJobs": [ ... ],
  "captures": [ ... ],
  "customProtocols": [ ... ]
}
```

Only `schema` is required. A section that is absent was not exported (for example when exporting
only selected packets). Unknown fields are rejected, so typos are caught instead of silently dropped.

| Key          | Type           | Notes                                                 |
| ------------ | -------------- | ----------------------------------------------------- |
| `schema`     | `"rs485kit/1"` | Format version.                                       |
| `exportedAt` | date-time      | ISO 8601 with a time zone.                            |
| `bus`        | object         | Serial settings in effect at export time (see below). |

## `bus`

`baudRate` (integer 50–12,000,000), `dataBits` (7 or 8), `parity` (`none` / `even` / `odd`),
`stopBits` (1 or 2), `interFrameMs` (number ≥ 0 or `null` = derive from baud rate; optional).

## `packets[]`

| Field                    | Required | Notes                                                                                                                    |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------ |
| `id`                     | yes      | Non-empty string (UUID for records the app creates).                                                                     |
| `name`                   | yes      |                                                                                                                          |
| `protocol`               | yes      | Plugin id, e.g. `modbus-rtu`.                                                                                            |
| `fields`                 | yes      | Builder fields for that protocol, e.g. `{ "slave": 1, "fc": 3, "start": 0, "count": 10 }`.                               |
| `hex`                    | yes      | Complete frame including checksum, upper-case bytes separated by single spaces: `01 03 00 00 00 0A C5 CD`. May be empty. |
| `tags`                   | no       | Array of strings.                                                                                                        |
| `notes`                  | no       | Free text.                                                                                                               |
| `folder`                 | no       | A flat label for grouping. (Addition to the original draft of the format; optional.)                                     |
| `createdAt`, `updatedAt` | yes      | date-time.                                                                                                               |

## `registerMaps[]`

`id`, `name`, `entries[]`. Each entry: `slave` (0–255), `table` (`holding` / `input` / `coils` /
`discrete`), `reg` (0–65535, zero-based), `name`, `type` (`u16` `i16` `u32` `i32` `f32` `f64`
`bitfield` `ascii`) are required; `wordOrder` (`ABCD` `BADC` `CDAB` `DCBA`), `scale`, `offset`,
`unit`, `plot` and `length` (registers occupied by an `ascii` string, 1–125, default 1) are
optional. Entries on `coils`/`discrete` tables are single bits and ignore `type`. Added in phase 4;
the format number is unchanged because the field is optional.

## `pollJobs[]`

Required: `id`, `name`, `slave` (1–255), `fc` (1–4), `start`, `count`. Optional: `maxPerRequest`,
`intervalMs`, `timeoutMs`, `retries`, `registerMapId` (string or `null`).

## `captures[]`

Required: `id`, `name`, `bus` (as above), `startedAt` (date-time), `frames[]`. A frame has `t`
(milliseconds since `startedAt`, from `performance.now()`), `dir` (`tx` sent by us, `rx` received,
`bus` sniffed with unknown direction) and `hex`; optional `crcOk`, `protocol`, `kind`, `pairId`,
`decoded` (object).

Captures recorded by the sniffer use `dir: "bus"` (direction is unknown on a shared bus) and `protocol:
"modbus-rtu"`. `kind` is `request`, `response`, `exception` or `unknown` (a frame whose CRC failed, kept
with `crcOk: false`). Only responses carry a `pairId`, of the form `f-<n>` where `n` is the
zero-based index of the request in the same `frames` array; `decoded` holds the parsed fields, and a
response's include the `startAddress` and `table` inherited from its request.

## `customProtocols[]` (new in `rs485kit/2`)

JSON-defined protocols; see [PROTOCOL_PLUGINS.md](PROTOCOL_PLUGINS.md#custom-protocols-json-defined) for
every key. Required: `id`, `name`, `framing`, `fields`. Optional: `description`, `header`, `footer`,
`checksum`, `response`. The `id` is what `packets[].protocol` refers to. Besides the structural checks
of the JSON Schema, an import runs the same meaning checks as the editor (overlapping fields, lengths,
ranges, bad hex, ids of built-in protocols).

## Importing

- **Merge** adds the file's records to yours. A record whose `id` already exists is skipped when
  its content is identical (so re-importing the same file changes nothing), otherwise it is stored
  as a copy under a new id. Poll jobs follow their register map to its new id.
- **Replace** deletes the stored records of every section _present in the file_, then stores the
  file's. Sections missing from the file are left alone; an empty array clears its section.
- **Custom protocols** are matched by `id`. An identical one is skipped; a different definition with an
  existing id is added under a new id (`my-device-2`, named “… (imported)”) and the packets _in the same
  file_ are re-pointed at it, so they keep the definition they were exported with.
- Import is one transaction: if anything fails, nothing is changed.
- Duplicate ids inside one file are rejected.

## CSV

A capture can be exported as CSV (`t_ms,time,dir,hex,crc_ok,protocol,kind,pair_id,decoded`;
`decoded` is JSON).

## Versioning

Changes that old readers can't handle bump the number and add a migration to `MIGRATIONS` in
`src/store/exportImport.ts` (`MIGRATIONS[n]` converts version n to n+1). Files from a newer version are
refused with a message to update the app.

- **`rs485kit/1` → `2`:** added the `customProtocols` section. A version-1 document is already valid in
  version 2, so the migration only stamps the new version; the import dialog says "Converted from
  format rs485kit/1". Exports are always written as `rs485kit/2`.
- Adding an optional field to an existing record (as `length` on register map entries and `folder` on
  packets were) is not a version change.

Plot series are exported as CSV from the Plot page: `time` (ISO 8601 UTC), `t_s`
(seconds since the first exported row), then one column per visible series named `name (unit)`.
