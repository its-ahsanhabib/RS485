# JSON format `rs485kit/1`

_The authoritative JSON Schema (`src/schema/rs485kit.schema.json`) and the full field reference
land in phase 3. This page is kept in sync with that schema._

Every export is one JSON document:

| Key            | Meaning                                                                                               |
| -------------- | ----------------------------------------------------------------------------------------------------- |
| `schema`       | Always `"rs485kit/1"`. Bumped on breaking changes, with a migration in `src/store/exportImport.ts`.   |
| `exportedAt`   | ISO 8601 UTC timestamp.                                                                               |
| `bus`          | `{ baudRate, dataBits (7/8), parity (none/even/odd), stopBits (1/2), interFrameMs (number or null) }` |
| `packets`      | Saved frames: protocol, builder fields, hex, tags, notes.                                             |
| `registerMaps` | Named lists of register definitions (type, word order, scale, offset, unit, plot).                    |
| `pollJobs`     | Bulk poll definitions.                                                                                |
| `captures`     | Recorded frames; `t` is ms relative to `startedAt`; `dir` is `tx`, `rx` or `bus`.                     |
