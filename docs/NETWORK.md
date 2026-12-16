# Network connections (the bridge)

A web page cannot open a TCP socket. To reach a device over Ethernet, run the **bridge** on a PC on the
same network. It is one file, with no dependencies, for Node 18 or newer:

```
node tools/bridge/rs485-bridge.mjs --target tcp://192.168.1.50:502
```

Then in the app press **Network**, enter `ws://127.0.0.1:8765` and **Connect**. From there the app
treats the link like a serial port: Terminal, Builder, Poller, Sniffer and Simulator all work, and the
baud-rate settings disappear because they do not apply.

```
browser page ── WebSocket ── bridge (your PC) ── TCP ── device or serial server
```

## What works today

| Target                                                                 | Status                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **Modbus TCP** device (port 502)                                       | Builder, Poller, Sniffer and Terminal. Choose "Modbus TCP" in the Network panel |
| **Modbus TCP** client talking to the Simulator (a SCADA, another tool) | `--serve` mode (below)                                                          |
| A serial-to-Ethernet gateway in raw TCP mode (RTU, DNP3, MS/TP frames) | Choose "Raw serial frames": bytes pass through unchanged                        |
| BACnet/IP (UDP 47808)                                                  | Phase 3. The bridge accepts `tcp://` addresses only for now                     |

### Modbus TCP: what changes

- Messages have a 7-byte MBAP header (transaction id, protocol id 0, length, unit id) and **no CRC**;
  TCP already protects the bytes. The "slave address" becomes the **unit id**.
- The Poller counts the transaction id up and pairs each reply with its request by that id. Builder
  has a "Transaction id" field.
- The Poller and Simulator follow the link: if you chose Modbus TCP when connecting, they speak it.
  (There is also a **Demo: Modbus TCP slave** in the top bar.)

### Serve mode: let a TCP client talk to the page

The Simulator is a slave, so something must **connect to it**. In serve mode the bridge listens for TCP
instead of connecting out:

```
node tools/bridge/rs485-bridge.mjs --serve tcp://127.0.0.1:1502
```

Connect the page with **Network**, start the **Simulator**, then point any Modbus TCP master at
`127.0.0.1:1502`. One TCP client at a time, and only while the page is connected. Use `0.0.0.0` instead
of `127.0.0.1` to let other PCs reach it (then anyone on your network can read and write the simulated
registers).

## Options

| Option               | Meaning                                         |
| -------------------- | ----------------------------------------------- |
| `--target tcp://H:P` | Where to relay to. Required                     |
| `--port N`           | WebSocket port on this PC (default 8765)        |
| `--allow-origin URL` | Also accept pages from this origin (repeatable) |

## Safety

- It listens on `127.0.0.1` only, so other machines cannot use it.
- It always relays to the one `--target`. The page cannot ask for another address.
- It checks the `Host` header (against DNS rebinding) and the `Origin` header. Allowed origins are the
  published app, `localhost` / `127.0.0.1` (for `npm run dev`) and any `--allow-origin` you add. A
  different website you happen to visit cannot use your bridge.
- Modbus has no authentication. Anyone who can reach the bridge can write registers, so keep it on
  localhost.

## Browser notes

Chrome, Edge and Firefox allow an HTTPS page to open `ws://127.0.0.1`. Safari does not. The network link
needs no Web Serial, so it also works in Firefox.

## Not available over a network

BREAK (DMX512) and baud-rate changes have no meaning on a network link; those pages report an error if
you try them.
