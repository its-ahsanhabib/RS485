# Protocol plugins

_Filled in during phase 2, when the `ProtocolPlugin` interface (`src/protocols/types.ts`) and the
Modbus RTU plugin land._

Adding a protocol will mean adding one file in `src/protocols/` and one entry in
`src/protocols/registry.ts`. The builder form is generated from the plugin's `fieldsSchema`.
