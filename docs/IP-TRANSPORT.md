# Plan: Modbus and BACnet over IP

Status: **phases 1–3 done** (transport, bridge, connection UI, Modbus TCP, BACnet/IP; see [NETWORK.md](NETWORK.md)). Phase 4 (tutorial chapter, screenshots) open.
BACnet/IP (UDP) is the confirmed BACnet target.

## The constraint

A web page cannot open a raw TCP or UDP socket. Web Serial covers RS-485 only. Modbus TCP (TCP 502) and
BACnet/IP (UDP 47808) therefore need something outside the page. The app stays static, with no
backend and no network calls of its own, so the something has to be a small program the user runs.

## Options

| Option                                                 | Works from the hosted page?                 | Effort | Verdict                     |
| ------------------------------------------------------ | ------------------------------------------- | ------ | --------------------------- |
| **A. Local WebSocket bridge** (`rs485-bridge`)         | Yes. `ws://localhost` is allowed from https | Medium | **Recommended**             |
| B. Direct Sockets API                                  | Only in Chrome Isolated Web Apps            | High   | Not for a GitHub Pages site |
| C. Serial device server (RFC 2217 / raw TCP to RS-485) | Needs a bridge anyway                       | Medium | Falls out of A for free     |

## Recommended design (A)

1. **`WebSocketTransport`** implements the existing `Transport` interface (`kind: 'ws'`). It is a byte
   pipe, so Terminal, Builder, Poller, Sniffer and Simulator work unchanged. `BusSettings` become
   irrelevant for it and the UI hides them.
2. **`tools/bridge/`**: a dependency-light Node script (about 150 lines). It listens on
   `ws://127.0.0.1:<port>` and relays to one of:
   - `tcp://host:502`: Modbus TCP, or any raw TCP serial server
   - `udp://:47808`: BACnet/IP, with broadcast for Who-Is
     It binds to localhost only and accepts only the configured target.
3. **Protocols**
   - **Modbus TCP**: MBAP header (transaction id, protocol 0, length, unit id) plus the same PDU.
     There is no CRC. New plugin `modbus-tcp` reusing the PDU code of `modbus-rtu`. The poller matches
     replies by transaction id, so it can pipeline.
   - **BACnet/IP**: BVLC header (`0x81`, function, length), then NPDU and APDU. These already exist in
     `bacnet-mstp`. Adds a `bacnet-ip` plugin, Who-Is/I-Am discovery over broadcast, and ReadProperty.
4. **UI**: a "Connection" card with a Serial / Network switch. Network asks for the bridge URL and
   target host and port. Saved with the session.
5. **Tests**: framing and MBAP vectors (unit), a loopback bridge test in vitest, and an e2e test that
   starts the bridge against a fake Modbus TCP server.

## Open question: what "BACnet MS/TP over IP" means

- **BACnet/IP** (Annex J, UDP): the normal meaning, and what routers and gateways expose. Planned above.
- **MS/TP frames tunnelled over TCP** (serial device server): works with option C and the existing MS/TP
  decoder, but only if the device really sends raw MS/TP over TCP.

## Phases

1. `WebSocketTransport` + bridge + connection UI (TCP passthrough). Modbus RTU through a serial server works.
2. Modbus TCP plugin, Poller and Simulator integration.
3. BACnet/IP plugin, discovery and ReadProperty.
4. Docs, tutorial chapter, e2e tests.
