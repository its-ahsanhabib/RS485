# Roadmap: more industrial protocols

Phases 0–8 (the original spec) are done. This roadmap adds **DNP3**, **BACnet MS/TP**, **PROFIBUS DP**
and improves **DMX512**. DMX512 already exists as an experimental, transmit-only mode (phase 7).
Each phase ends with passing tests, a browser check, updated docs and a commit, like the earlier ones.

## What a browser plus a USB-RS485 adapter can and can't do

| Protocol          | Realistic here                                                                            | Not realistic                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **DNP3** (serial) | Decode, build, act as a master (request/response, relaxed timing), simulate an outstation | Nothing major                                                                                                                                          |
| **BACnet MS/TP**  | Decode, sniff, build frames, act as a limited slave node                                  | A full token-passing master (tight timing)                                                                                                             |
| **PROFIBUS DP**   | Decode, sniff (up to roughly 500 kbaud), build telegrams                                  | A compliant master: microsecond slot times and token timing exceed browser and USB-adapter timing. Rates of 1.5 Mbaud and above depend on the adapter. |
| **DMX512**        | Better BREAK handling, scenes and chases, a receive monitor                               | RDM (needs microsecond bidirectional timing)                                                                                                           |

## Phase 9: shared groundwork (done)

- **Pluggable sniffer pipeline.** The gap framer plus Modbus analyzer becomes a _frame finder_ (by
  silence, by length, or by delimiter) plus an _analyzer_ (request/response classification and
  pairing), chosen per protocol. The Sniffer gets a protocol picker.
- **New checksums with published test vectors:** CRC-16/DNP, BACnet header CRC-8, BACnet data CRC-16,
  PROFIBUS FCS.
- **Raise the baud limit** from 4 Mbaud to 12 Mbaud (PROFIBUS rates; presets for 187500, 500000, 1500000).
- **Done when:** the existing Modbus sniffer tests pass unchanged on the new pipeline, and a stub
  protocol can be sniffed end to end.

## Phase 10: DNP3 (serial), the most feasible, so first (done)

- **Link layer:** `05 64` start, length, control, destination and source, CRC-16/DNP, 16-byte data
  blocks each with its own CRC.
- **Transport and application layers:** FIR/FIN/sequence, function codes, internal indication bits,
  and the common objects (binary input, analog input, counters, class 0/1/2/3 reads).
- **Features:** builder forms, an integrity-poll and event-poll Poller (reusing the shared request
  queue), and a sniffer decoder. Later: an outstation simulator, built like the Modbus one.
- **Done when:** published example frames and captures decode exactly, and a poll round-trips against a
  mock outstation.

## Phase 11: BACnet MS/TP (done)

- **Frames:** preamble `55 FF`, type, destination, source, length, header CRC-8, data CRC-16, with all
  frame types (token, poll-for-master, data expecting reply, and so on).
- **Above the frame:** NPDU, APDU and the common services (Who-Is, I-Am, ReadProperty, WriteProperty,
  COV) with object and property names.
- **Features:** a sniffer with decoding, a builder, and an experimental slave node that answers when
  polled. Not planned: a full token-passing master.
- **Done when:** the standard's example frames decode correctly.

## Phase 12: PROFIBUS DP (done, GSD parsing left)

- **Telegrams:** SD1, SD2, SD3, SD4 and the short acknowledge, sum-mod-256 checksum, 8E1 line settings,
  addresses and service access points.
- **Decoding:** DP services such as data exchange, diagnosis, parameter, configuration check and
  global control. Frames are found by delimiters and lengths, not by silence.
- **Features:** a sniffer and a telegram builder; at most an experimental single-slave query on an
  otherwise quiet network. GSD file parsing could come later.
- **Done when:** published telegram examples and sample captures decode correctly.

## Phase 13: DMX512 hardening (done)

- **A better BREAK.** Today it uses `setSignals`. Add a fallback that briefly switches the baud rate (a
  zero byte at ~90 kbaud makes a BREAK), at a lower refresh rate.
- **A receive monitor:** Web Serial reports a `BreakError`, which can mark packet boundaries.
  Adapter-dependent.
- **Scenes, chases and fixture presets.**
- **Done when:** both BREAK methods are tested against the mock port and the receive monitor decodes a
  synthetic stream.

## Network links (done)

Modbus TCP and BACnet/IP through a local WebSocket bridge: see [IP-TRANSPORT.md](IP-TRANSPORT.md) and [NETWORK.md](NETWORK.md).

## Future scope

Everything above is built and tested. This section is the hand-over: what is **not** verified, what is
**not** built, and what to do first if the project is picked up again.

### 1. Verify on real equipment first

Every protocol was tested against the app's own simulators, fake devices and published example frames.
**Nothing here has been run against real hardware.** Before adding features, try:

- A **USB-RS485 adapter** on a real Modbus RTU device, then DNP3, BACnet MS/TP and PROFIBUS DP (sniff only)
  if you have them. Check baud rates, gap timing and the DMX BREAK on your own adapter (adapter-dependent).
- The **bridge** with a real Modbus TCP device and a real BACnet/IP controller, on Windows, macOS and
  Linux. The command the Network panel writes has only been tested as text, not run on Windows or macOS.
- A real **BBMD** and a device on another subnet.
- The **"Browser tests" GitHub workflow** (`.github/workflows/e2e.yml`) has never run on GitHub; if it
  fails, the fix is probably small (browser path, timing).

Fix what real devices do differently before building anything new; expect surprises.

### 2. Not built yet (most useful first)

| Area                | What is missing                                                                               | Why it matters                                                                      |
| ------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **DNP3**            | Unsolicited responses, control outputs (CROB, analog output), time synchronization            | The biggest protocol gap; the master and outstation already exist to build on       |
| **BACnet/IP**       | Reading and writing the BBMD's tables, NPDU routing between networks, segmented messages, COV | Large devices answer big reads with segments; routers hide devices behind them      |
| **BACnet**          | WriteProperty for any value type (only a real number or an enumerated value today)            | Needed to set strings, booleans, times                                              |
| **BACnet/IP**       | Re-registering with a BBMD before the time to live runs out (today: press Find again)         | Long sessions through a BBMD                                                        |
| **PROFIBUS DP**     | GSD file parsing (device modules, parameters named)                                           | Shows names instead of raw bytes                                                    |
| **Modbus TCP**      | Pipelined requests (many in flight), TLS (Modbus/TCP Security), unit id 0 behaviour checked   | Only one request at a time today; secure links need TLS                             |
| **Network**         | IPv6, a bridge that runs without Node.js (a single downloadable program)                      | Easier install for people without Node                                              |
| **Export**          | Export format v3 including DMX scenes (scenes are left out of exports today)                  | Moving a project between machines                                                   |
| **Interface**       | Collapsible sidebar and compact tables for small screens and long captures                    | Usability on laptops and tablets                                                    |
| **MS/TP, PROFIBUS** | A real token-passing master (needs microsecond timing)                                        | Not realistic in a browser; keep as sniff/build/answer-only unless hardware changes |
| **DMX**             | RDM (bidirectional, microsecond timing)                                                       | Same: not realistic through Web Serial                                              |

### 3. Limits that are by design (do not "fix" without a plan)

- **No backend, no analytics.** The only runtime network use is the user-started **Network** link to a
  local bridge on `127.0.0.1`. The bridge allows one fixed target, checks the Host and Origin of every
  connection, and limits UDP destinations (see [NETWORK.md](NETWORK.md) and [DECISIONS.md](DECISIONS.md)).
- **Web Serial needs Chrome, Edge or Opera** on a secure origin (HTTPS or localhost). Firefox and Safari can
  use the Demo port and the Network link only.
- **Timing:** the browser cannot do the microsecond timing of a token-passing master or RDM.

### 4. Maintenance notes

- Each protocol is a **plugin** ([PROTOCOL_PLUGINS.md](PROTOCOL_PLUGINS.md)); adding one needs a parser,
  builder fields, a sniffer analyzer, a mock demo and tests, in that order.
- The **tutorial** ([TUTORIAL.md](TUTORIAL.md)) is tested: `e2e/tutorial.e2e.ts` runs its exercises, so
  changing a button label or a demo breaks a test on purpose. Screenshots: `npm run tutorial:shots`; PDF:
  `npm run tutorial:pdf`.
- Before a release run `npm run check`, `npm run lint`, `npm test`, `npm run build` and
  `npm run test:e2e:only` (it does **not** build; build first).
- Dependencies are updated by hand; `ws` is a dev dependency used only by tests. The bridge
  (`tools/bridge/rs485-bridge.mjs`) has no dependencies and needs Node 18 or newer.
- Node 22 is used in CI; local Node 18 works for everything except where a newer one is noted.

## Throughout

- **Tests first:** every checksum and frame gets standards test vectors, plus randomised "parser never
  throws" tests.
- **External checks:** Wireshark sample captures (or your own bus captures) are the best test of the
  decoders.
- **Format:** the `protocol` field of packets and captures already accepts new ids, so the JSON format
  shouldn't need another version bump unless a new section is added.

## Order

Phase 9, then DNP3, BACnet, PROFIBUS. DMX hardening can go anywhere. Reorder around the protocols
actually on your bench. For what comes after all of these, see **Future scope** above.
