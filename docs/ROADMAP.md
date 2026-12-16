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

## Throughout

- **Tests first:** every checksum and frame gets standards test vectors, plus randomised "parser never
  throws" tests.
- **External checks:** Wireshark sample captures (or your own bus captures) are the best test of the
  decoders.
- **Format:** the `protocol` field of packets and captures already accepts new ids, so the JSON format
  shouldn't need another version bump unless a new section is added.

## Order

Phase 9, then DNP3, BACnet, PROFIBUS. DMX hardening can go anywhere. Reorder around the protocols
actually on your bench.
