# Network connections (the bridge)

A web page cannot open a TCP socket. To reach a device over Ethernet, run the **bridge** on a PC on the
same network. It is one file, with no dependencies, for Node 18 or newer.

**The easy way:** press **Network** in the app and open **Start the bridge on this PC**. The app detects
your operating system and writes the command to paste (it downloads the bridge from the site itself, so you
do not need this repository). If a connection fails because the bridge is not running, the panel opens that
help by itself. By hand, from a clone of the repository:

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

### BACnet/IP: UDP mode

BACnet/IP is UDP, so start the bridge in UDP mode. Give it the address Who-Is broadcasts go to (your
subnet's broadcast address, or one device for a point-to-point test):

```
node tools/bridge/rs485-bridge.mjs --udp-send udp://192.168.1.255:47808
```

In the app press **Network**, choose **BACnet/IP** under "The device speaks", and connect. Then in
**Builder → BACnet/IP** press **Find devices (Who-Is)**: devices that answer are listed with their
address, device instance and vendor id. **Read name** fills a ReadProperty (the device's object name) for
that device; press **Send**. **List objects** reads the device's object-list (what it holds: inputs,
outputs, values…) and each object's name; **Read value** on a row fills a ReadProperty of its present value.
The list is read one element at a time (ReadProperty with an array index: element 0 is the count), so no
answer needs segmentation, and a missing answer is asked for once more before it counts as a failure.

- Every datagram between page and bridge carries a 6-byte **peer address** (IPv4 + port) in front, so the
  page knows who answered and can talk to one device. All zeros means the bridge default (`--udp-send`).
  The Builder's "Peer address" field takes `192.168.1.50` or `192.168.1.50:47808`.
- The bridge binds UDP port 47808 so that broadcasts reach it. If another BACnet program already uses that
  port on the PC, use `--udp-bind 0`: Who-Is replies sent as broadcasts will then not be heard, but
  devices that answer you directly still will.
- **What the page may send to:** the `--udp-send` address, devices that have already sent something, and
  hosts you name with `--allow HOST`. To read a device you have not discovered, add `--allow 192.168.1.50`.
- **Devices on another subnet (BBMD).** A broadcast does not cross routers. If a **BBMD** (BACnet
  Broadcast Management Device) on your network passes broadcasts between subnets, the page can join it as a
  **foreign device**: start the bridge with the BBMD's address, `--udp-send udp://192.168.1.1:47808`, tick
  **Through a BBMD** under **Find devices**, and press the button. The page sends _Register-Foreign-Device_
  (300 s), waits for the BBMD's _BVLC-Result_, then sends the Who-Is wrapped in
  _Distribute-Broadcast-To-Network_. The answers come back as _Forwarded-NPDU_, which carries the real
  address of each device; the bridge lets the page talk to those devices directly (only when the BBMD itself
  is an allowed host). Registration lasts the time to live; press the button again after it runs out. In the
  Builder the same two steps are the messages **BBMD: Register as a foreign device** and **BBMD: Who-Is
  through the BBMD**. A BBMD that is not set up for your PC answers with a NAK, which is shown by name.
- Not included: routing between networks (the page does not set up NPDU routing), BBMD tables
  (reading or writing the broadcast distribution table), and segmented messages.
- There is also a **Demo: BACnet/IP devices** in the top bar: two pretend devices (1001 and 1002).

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
