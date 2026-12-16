# RS485 Toolkit: the hands-on tutorial

**Learn the toolkit by using it.** Every chapter is a short exercise you do yourself, on the **Demo ports**
built into the app, so you need **no hardware, no wiring and no install**. Each step says what to click and
what you should see, so you always know whether it worked.

| At a glance  |                                                                                   |
| ------------ | --------------------------------------------------------------------------------- |
| **Time**     | About 110 minutes for everything; each chapter stands alone (10 minutes or less). |
| **You need** | Chrome or Edge on a computer. Nothing else.                                       |
| **Open**     | <https://its-ahsanhabib.github.io/RS485/> (or run it yourself, see below)         |
| **Level**    | Beginner. If you have never touched RS485 or Modbus, start at chapter 1.          |

> **How the exercises are marked**
>
> - ▶️ **Do this**: an action.
> - ✅ **You should see**: how to tell it worked.
> - 🧪 **Try it**: a small experiment. Break something on purpose and watch what happens.
> - 🧠 **Check yourself**: a question. Click the answer to reveal it.
> - ⚠️ **If it doesn't work**: the usual causes.

Every exercise in this tutorial is also run automatically by the project's browser tests
(`e2e/tutorial.e2e.ts`), so if a step ever stops working, the tests fail and the tutorial gets fixed.

**Your progress** (tick these in your own copy, or just keep count):

- [ ] 1. A tour of the screen
- [ ] 2. The Terminal: send raw bytes
- [ ] 3. The Builder: build and decode a Modbus request
- [ ] 4. The Poller and the Plot: watch values over time
- [ ] 5. The Sniffer: watch other people's traffic
- [ ] 6. The Simulator: be the device
- [ ] 7. DNP3: a master and an outstation
- [ ] 8. BACnet MS/TP and PROFIBUS DP
- [ ] 9. DMX512: lights, scenes and a monitor
- [ ] 10. The Library: save, share, move to another computer
- [ ] 11. Over the network: Modbus TCP and BACnet/IP
- [ ] 12. Using real hardware
- [ ] 13. When something goes wrong

**Running it on your own machine instead** (optional): `npm install`, then `npm run dev` and open the address it
prints. Everything in this tutorial works the same.

---

## 1. A tour of the screen

![The top bar and the sidebar, with numbered call-outs](tutorial/t01-overview.png)

▶️ **Open the app.** You see a top bar and a sidebar:

| #   | What                         | What it does                                                                                      |
| --- | ---------------------------- | ------------------------------------------------------------------------------------------------- |
| 1   | **Connect**                  | Opens the browser's port picker so you can choose a real USB-RS485 adapter.                       |
| 2   | **Demo port** drop-down      | Pretend devices: a Modbus slave, a DNP3 outstation, a DMX source… (more in each chapter).         |
| 3   | **Open demo**                | Connects to the demo you picked. **This is how you will practise.**                               |
| 4   | **Baud, Data, Parity, Stop** | The serial settings. They apply when a port opens, so change them _before_ connecting.            |
| 5   | **Command palette**          | Press `Ctrl+K` (`⌘K` on a Mac) and type: jump to any page, open a demo, switch theme. Try it now. |
| 6   | **Theme**                    | Light, dark, or follow your system.                                                               |
| 7   | **Sidebar**                  | The pages. `Alt+1` … `Alt+9` and `Alt+0` jump to them from the keyboard.                          |

▶️ **Try the command palette.** Press `Ctrl+K`, type `dnp3`, press `Enter`.

✅ **You should see** the top bar say **Connected · Demo (DNP3 outstation)**. You just did, with the keyboard,
what takes three clicks with the mouse.

![The command palette, filtered by "dnp3"](tutorial/t18-palette.png)

▶️ **Disconnect** (button in the top bar, or `Ctrl+K` → "disconnect").

### Cards fold away

Pages are built from cards. Click a card's **title** to collapse it. A one-line summary stays visible, and the
app remembers your choice.

![Collapsed Library and Response cards on the Builder page](tutorial/t19-collapse.png)

🧠 **Check yourself:** you changed the baud rate while a port was open and nothing happened. Why?

<details><summary>Answer</summary>

The serial settings are applied **when the port opens**. Disconnect, change them, connect again.

</details>

---

## 2. The Terminal: send raw bytes

The Terminal is the simplest page: you type bytes, you see what goes out (**TX**) and what comes back (**RX**).
It is the first thing to open when you want to know "is anything answering at all?".

![The Terminal after sending one Modbus request](tutorial/t02-terminal.png)

▶️ **Do this**

1. Pick **Demo: loopback** in the demo drop-down and press **Open demo**. A loopback port sends back
   every byte you send, like a wire from TX to RX.
2. Open **Terminal** in the sidebar.
3. Leave the format on **HEX**. In the **Checksum** drop-down (2) choose **Modbus CRC16**.
4. Click the input (1) and type `01 03 00 00 00 0A`, then press `Enter` (or click **Send** (3)).

✅ **You should see** two lines in the log (4):

```
TX  01 03 00 00 00 0A C5 CD
RX  01 03 00 00 00 0A C5 CD
```

The toolkit added the two CRC bytes `C5 CD`. The second line is the loopback echoing it back.

🧪 **Try it**

- Type the same bytes with the checksum set to **None**. The `C5 CD` disappears.
- Switch the input to **ASCII** and send `Hello`. Then switch the **display** chips above the log between
  **HEX**, **ASCII** and **Both**.
- Click **Pause** (the log stops scrolling, nothing is lost), then **Resume**. **Clear** empties the log.
- Accepted hex formats: `01 03`, `0x01,0x03`, `0103`, `\x01\x03`.

🧠 **Check yourself:** what is the CRC for?

<details><summary>Answer</summary>

It lets the receiver detect corrupted bytes. Modbus RTU frames end with a 16-bit CRC; if the receiver computes
a different value it throws the frame away. On a noisy bus, a wrong CRC is how you find out.

</details>

---

## 3. The Builder: build and decode a Modbus request

Typing hex gets old fast. The **Builder** has a form for each protocol: you fill in fields, it builds the
frame with the correct checksum, sends it, waits for the answer and decodes it.

![The Builder: protocol tabs (1), function chips (2), the request frame (3), Send (4)](tutorial/t03-builder.png)

▶️ **Do this: read ten registers**

1. Disconnect, then open **Demo: Modbus slave**.
2. Open **Builder**. The tabs at the top (1) choose the protocol; **Modbus RTU** is selected.
3. The **Function** chips (2) show **03 Read Holding Registers**. Leave **Start address 0** and
   **Quantity 10**.
4. Look at **Request frame** (3): `01 03 00 00 00 0A C5 CD`. **Hover a byte**: the matching field lights up
   below it (slave, function, start, count, CRC).
5. Click **Send** (4).

✅ **You should see** the **Response** card say **OK** with a table of ten registers: address, the 4xxxx
("Modicon") number, the raw hex, and the value.

![The response, decoded into a table](tutorial/t04-builder-response.png)

▶️ **Do this: write, then read back**

1. Click the **06 Write Single Register** chip. Set **Start address 5** and **Register value 291**.
   The summary reads _Write Single Register: register 5 = 291_. Press **Send**.
2. Click **03 Read Holding Registers** again (start 0, quantity 10) and press **Send**.

✅ **You should see** register **40006** (address 5) hold **291**. The demo slave remembers what you wrote.

🧪 **Try it: make the device complain**

1. Tick **Allow out-of-spec values**. (Normally the form stops you from sending nonsense; this switch is for
   testing how a device reacts.)
2. Set **Start address 65535** and **Quantity 2**. Press **Send**.

![An exception response](tutorial/t05-builder-exception.png)

✅ **You should see** **Exception code 02: Illegal Data Address**. A real device answers an exception when it
understands you but refuses. 01 = illegal function, 02 = illegal address, 03 = illegal value, 04 = device failure.

🧪 **More experiments**

- Type `999` in **Slave address**. The form refuses and **Send** is disabled. Good: errors are caught before
  they reach the bus.
- Try **Modbus ASCII**, **Pelco-D** and the other tabs. Every protocol uses the same screen.
- Under **Response**, switch the data type (u16, i16, u32, f32…) and word order. The same bytes read
  differently. This is the number-one reason "the values look wrong".

▶️ **Save it.** Under **Library**, type a name (for example `Read ten registers`) and click **Save to
library**. You will use it in chapter 10.

🧠 **Check yourself:** register "40001" in a manual. What start address do you put in the form?

<details><summary>Answer</summary>

**0.** Protocol addresses are zero-based: holding register 40001 is address 0. (Some devices are off by one;
if you get exception 02, try one more or one less.)

</details>

---

## 4. The Poller and the Plot: watch values over time

One request shows you a moment. The **Poller** asks again and again, in chunks if the range is big, and shows
the values with names and units. The **Plot** turns them into a live chart.

▶️ **Do this**

1. Open **Demo: Modbus slave** and go to **Poller**.
2. At the bottom, in the **Register map** card, click **Import JSON / CSV…** and choose
   [`docs/tutorial/meter-map.csv`](tutorial/meter-map.csv) from this repository. It names three registers
   (_Pressure_, _Flow_, _Counter_) and scales them (0.1 and a unit of kPa).
3. In the job form, choose that map in the **Register map** drop-down (3).
4. Set **Count 5** (1) and **Interval 200 ms** (2). Click **Start polling**.

![The Poller running with a register map](tutorial/t06-poller.png)

✅ **You should see** the statistics counting up (Requests, Responses, **Timeouts 0**) and a table where the
first rows are named **Pressure** and **Flow** with values in kPa that change by themselves. Changed values
flash. (The demo slave makes its first registers move like a sine wave.)

▶️ **Open the Plot** while it keeps polling.

![The Plot](tutorial/t07-plot.png)

✅ **You should see** two lines, _Pressure_ and _Flow_ (1), with a legend you can click to hide a line.

🧪 **Try it**

- Choose the **10 s** window (2), then **1 min**. **Pause** (3) freezes the chart while polling continues.
- Drag on the chart to zoom, scroll to zoom, double-click to reset. The buttons above do the same.
- **Export CSV** or **Export PNG** saves what you see.
- Go back to the **Poller** and click **Stop**.

🧠 **Check yourself:** you poll 500 registers. A Modbus request can read at most 125. What does the Poller do?

<details><summary>Answer</summary>

It splits the range into chunks of up to 125 registers and sends them one after another through the shared
request queue, so nothing else on the page transmits in between. The grid shows them as one table.

</details>

---

## 5. The Sniffer: watch other people's traffic

The Sniffer **only listens**. Connect it in parallel with a working master and slaves and it shows every
frame, decoded, without disturbing them. Its lock icon says it for a reason: while it runs, every transmit
button in the app is disabled.

▶️ **Do this**

1. Open **Demo: bus traffic (Sniffer)**: a pretend master talking to two pretend slaves.
2. Open **Sniffer**. Look at the **Protocol** chips (1): Modbus RTU is selected.
3. Click **Start sniffing**. After a few seconds rows appear.

![The Sniffer with a response selected](tutorial/t08-sniffer.png)

✅ **You should see**

- **requests** (blue) and **responses** (green). A response shows `↩50`: "this answers frame 50".
- An **exception** row (orange) and a few **BAD** rows (red). The demo injects errors on purpose, so you can see
  what bad frames look like.
- Click a **response** row. The inspector below opens with the frame's bytes, coloured by field, and a decoded
  table.

▶️ **Save a capture.** Click **Stop and save** (2). The frames are stored in your browser. Under
**Open a saved capture** (4) pick it and click **View**: you can replay and inspect it offline. It is also
listed in **Library → Captures**, where you can export it as CSV.

🧪 **Try it**

- Type `0x10` or `register` in the search box, or filter by **Slave**, **FC** or **CRC = Bad**.
- Untick **Follow newest** and click around while frames keep arriving.
- Look at the other protocol chips: **Raw frames**, **DNP3**, **BACnet MS/TP**, **PROFIBUS DP**. With a real
  bus of those kinds, the Sniffer finds frames by their own length fields and decodes them.

🧠 **Check yourself:** Modbus RTU has no start or end marker. How does the Sniffer know where a frame ends?

<details><summary>Answer</summary>

By **silence**: a gap longer than 3.5 character times (plus a small slack you can adjust) ends a frame. If an
adapter delivers bursts and two frames arrive glued together, the Sniffer cuts them apart again using the CRC
(the row is marked _cut from a merged chunk_).

</details>

---

## 6. The Simulator: be the device

Sometimes you have the **master** (a PLC, SCADA software) but not the device. The Simulator answers as a
Modbus slave from a register table you edit.

▶️ **Do this**

1. Open **Demo: a master polling you (Simulator)**: a pretend master that asks questions.
2. Open **Simulator**. Click **Load demo data** (fills the tables), then **Start simulator** (1).

![The Simulator answering the demo master](tutorial/t09-simulator.png)

✅ **You should see** the counters (2) climb: **Requests**, **Answered**. Your page is the slave now.

▶️ **Edit a register.** In **Holding registers** (3) change **Address 0** (4) to `1234`. The master reads your
value on its next poll.

🧪 **Try it**

- Open the tabs **Input registers**, **Coils**, **Discrete inputs**.
- Open **Generated values** (a fold-out under the table) and make a register change by itself: choose a table, an address, a kind (_sine_,
  _ramp_, _counter_, _random_), a minimum, a maximum and a period, then **Add**.
- Use **Unit address** and the **Modbus RTU / ASCII** switch to match your real master.

🧠 **Check yourself:** why can't the Simulator and the Poller run at the same time?

<details><summary>Answer</summary>

Both would sit on the same bus, one answering requests and one sending them. A bus has one master. The app
refuses to start the second one and tells you why.

</details>

---

## 7. DNP3: a master and an outstation

**DNP3** is the protocol of electric utilities and water works. A **master** polls an **outstation** for
points (binary inputs, analog inputs, counters) and for **events** (a point changed).

### 7a. Build one request

▶️ **Do this**

1. Open **Demo: DNP3 outstation**.
2. **Builder** → tab **DNP3 (serial)** (1). The **Message** chips (2) offer _Integrity poll_, _Read class
   1/2/3 events_, _Read all binary inputs_, _Cold restart_… The default is **Integrity poll**.
3. Look at the frame (3): `05 64 …`. Every DNP3 frame starts with `05 64`. Hover to see link header, CRCs,
   transport byte, application control and function.
4. Click **Send**.

![The DNP3 builder with the decoded answer](tutorial/t10-dnp3-builder.png)

✅ **You should see** a response such as _RESPONSE seq 0 Binary input g1v2 0..3 …; Analog input g30v2 …;
Counter g20v1 …_: the outstation's data, decoded. `g1v2` means group 1 (binary inputs), variation 2.

### 7b. The master

▶️ **Do this**

1. Still on the DNP3 demo outstation, open **DNP3** in the sidebar. The **Master (poller)** tab is open.
2. Leave the defaults (outstation 10, master 1). Click **Start polling**.

![The DNP3 master polling the demo outstation](tutorial/t11-dnp3-master.png)

✅ **You should see**, within a few seconds:

- **Points**: _Binary inputs_, _Analog inputs_, _Counters_. Cells flash when a value changes.
- **Statistics**: _Events received_ and _CONFIRMs sent_ growing, _Restarts seen 1_.
- **Events**: a log of what changed.

**What the master is doing for you.** It sends an **integrity poll** (everything) now and then, and **event
polls** (only what changed) more often. Whenever an answer asks for it, it sends a **CONFIRM** (so the
outstation can forget the events). The first answer carries the **device restart** bit in the **IIN**; the
master clears it and polls again. If the **IIN** says "class 1 events waiting", it polls right away, at most
every 100 ms.

▶️ Click **Stop**.

### 7c. The outstation

Now the other side. You will be the device, and a demo master will poll you.

▶️ **Do this**

1. Disconnect, then open **Demo: a DNP3 master polling you (Outstation)**.
2. **DNP3** → tab **Outstation (simulator)** → **Start outstation** (1).

![The DNP3 outstation: points, event classes and generators](tutorial/t12-dnp3-outstation.png)

3. Click binary point **0** (3) so it turns **ON**. This is a _change_, so it becomes an **event**.
4. In **Analog inputs**, set point **0**'s **Source** (4) to **sine**. It now moves by itself and produces a
   stream of events.

✅ **You should see** under **Status**: _Answered_ growing, and _Events waiting_ rising and falling as the demo
master collects and confirms them.

🧪 **Try it**

- Change **Binary events** (2) to **none**, then flip a point: no event is made. **class 1/2/3** are the
  priorities a master can poll separately.
- Set **Analog deadband** to `50`: small changes stop making events.
- Click **Drop pending events** under **Status**: the events that were waiting for the master are gone.
- **Simulate restart** sets the restart bit again; the demo master (like a real one) will clear it.

🧠 **Check yourself:** why does the outstation keep an event until the master confirms it?

<details><summary>Answer</summary>

If the answer is lost on a noisy line, the master never got the event. By keeping it until a **CONFIRM** with the
right sequence number arrives, the outstation can send it again on the next poll, so events are never silently lost.

</details>

> **Not included:** unsolicited responses, control outputs (switching things) and time sync. Those are
> documented in `docs/DECISIONS.md`.

---

## 8. BACnet MS/TP and PROFIBUS DP

Both are **token-passing** building and factory buses. The toolkit decodes them and can send single requests.

### BACnet MS/TP

▶️ **Do this**

1. Open **Demo: BACnet MS/TP node**.
2. **Builder** → **BACnet MS/TP** tab → **Message: ReadProperty**.
3. Set **Destination MAC 5** (the demo node). The defaults ask the **device** object 1001 for its
   **object-name**. Press **Send**.

![A BACnet ReadProperty and its decoded answer](tutorial/t13-bacnet.png)

✅ **You should see** the answer _…ReadProperty (invoke 0) device,1001 object-name = "RS485 Toolkit demo"_.

🧪 **Try it:** set **Object type** to `2` (_analog-value_; the field suggests names as you type), **Object
instance** `1` and **Property** `85` (_present-value_). You get `21.5`. Ask for an object that doesn't exist and you get an **Error** answer.

### PROFIBUS DP

▶️ **Do this**

1. Open **Demo: PROFIBUS DP slave**.
2. **Builder** → **PROFIBUS DP** → **Message: Slave diagnosis** → **Send**.

![A PROFIBUS Slave_Diag and its decoded status](tutorial/t14-profibus.png)

✅ **You should see** _Slave_Diag: Station_Not_Ready, Prm_Req, master none, ident 0x1234_: the slave is
waiting to be parameterised.

🧪 **Try it: walk the real start-up sequence**

1. **Set parameters (Set_Prm)** → Send. (Answer: a short acknowledge, `E5`.)
2. **Check configuration (Chk_Cfg)** with data `11` → Send.
3. **Slave diagnosis** again: now _no faults_, master 2.
4. **Data exchange (outputs)** with any hex → Send: the slave answers with two input bytes.

Before step 3, **data exchange** gets **no answer**: a real slave stays silent until it is configured.

> **Honest limits.** These two protocols are written from the standards and tested against the toolkit's own
> demo devices. Treat decoded details as unverified until you have checked them against your real equipment.

---

## 9. DMX512: lights, scenes and a monitor

DMX512 is the lighting protocol: 512 channels, 0–255 each, sent about 30 times a second.

> ⚠️ **Experimental.** DMX needs a **BREAK** signal. Many USB-RS485 adapters cannot make one, or make it
> badly. The toolkit offers two ways (below). If lights stay dark, try the other one first.

### 9a. Send a universe

▶️ **Do this**

1. Open **DMX**. A banner says the serial settings aren't DMX. Click **Use DMX settings (250000 8N2)**.
   (You have to be disconnected for this.)
2. Open **Demo: loopback**.
3. Drag the sliders for channels **1–5**.
4. Click **Start sending** (1).

![The DMX sender](tutorial/t15-dmx-sender.png)

✅ **You should see** "● Sending · N packets" counting up.

🧪 **Try it**

- **BREAK** (2): _control signal_ holds the line low with the port's control line; _baud-rate trick_ sends a
  single zero byte at a lower baud rate instead. It works with more adapters but is slower (max 20 packets a
  second).
- Reduce **Slots** to `24`: fewer slots allow a higher refresh rate.
- The **overview** grid shows all 512 channels; click a row to jump to its 32-channel page.

### 9b. Receive and record

▶️ **Do this**

1. **Stop**, disconnect, and open **Demo: DMX512 source (Monitor)**.
2. In **Receive monitor** click **Start monitor**.

![Scenes, fixtures and the receive monitor](tutorial/t16-dmx-monitor.png)

✅ **You should see** _Packets_ climbing, _Rate 25.0 Hz_, _Slots 24_, _Start code 0x00_ and a bar chart of the
last packet (3). The monitor cuts packets at each BREAK the port reports.

3. Click **Save as scene**.

### 9c. Scenes, fixtures, chases

- **Scenes** (1): **Save current levels** (give it a name), then **Recall** (fade over the **Fade** time) or
  **Jump** (instantly). **Update** overwrites a scene with the current levels.
- **Fixtures** (2): pick a type (RGB, dimmer, moving head…) and **Add fixture**. It takes the next free
  address, its channels get named sliders, and a colour swatch shows the mix. Overlaps are flagged.
- **Chases**: **New chase**, **Add step** (a scene, a fade time, a hold time), **Play**. It fades through the
  scenes and loops.

🧠 **Check yourself:** what is the "BREAK" and why does it matter?

<details><summary>Answer</summary>

A DMX packet starts with a long low pulse (the BREAK) followed by a short high one. Receivers use it to know
"a new packet starts now". Without a BREAK no fixture will accept your data.

</details>

---

## 10. The Library: save, share, move to another computer

Everything you save lives **in your browser** (IndexedDB). Nothing is uploaded anywhere.

![The Library: Import (1), Export all (2), the sections (3) and Share (4)](tutorial/t17-library.png)

▶️ **Do this**

1. Open **Library**. The tabs list **Packets**, **Register maps**, **Poll jobs**, **Captures** and
   **Protocols** (your own).
2. Your **Packets** tab holds what you saved in the Builder (chapter 3).
3. Click **Export all** (2): you get a `.json` file, a complete backup.
4. To restore (or move to another computer), **Import…** (1) or just **drop the file anywhere on the page**.
   Choose **Merge** (keep what you have) or **Replace**.

✅ **You should see** a summary ("Contains: 3 packets, 1 register map…") before anything changes.

▶️ **Share one packet as a link**

1. Click **Share** (4) next to a packet. The link is copied (or shown for you to copy).
2. Open that link in another browser or send it to a colleague. They get an **Add from a shared link** dialog and
   decide whether to add it.

The packet is **inside the link itself** (after the `#`), which browsers never send to a server.

🧪 **Try it:** in **Library → Protocols**, click **New from template**, **Save protocol**, and go back to the
Builder: your own protocol is now a tab next to Modbus. It is defined in JSON, with no code. The format is
described in `docs/PROTOCOL_PLUGINS.md`.

🧠 **Check yourself:** you clear your browser's site data. What happens to your library?

<details><summary>Answer</summary>

It is deleted, because it only exists in the browser. Export regularly. (The Library page can also ask the
browser to keep the data from being evicted: "Request persistence".)

</details>

---

## 11. Over the network: Modbus TCP and BACnet/IP

Until now the bytes went down a serial cable. **Modbus TCP** and **BACnet/IP** carry the same kind of
messages over an Ethernet or Wi-Fi network instead. The messages look a little different (no CRC, a different
header), and a web page cannot open network sockets by itself, so a **small helper program called the bridge**
runs on your PC and relays for the page:

```
browser page  ──WebSocket──  bridge (your PC)  ──TCP or UDP──  device on the network
```

You can learn all of it on **demo devices** first. The bridge only matters when you connect to something real.

### 11a. Modbus TCP: what changes

▶️ **Do this**

1. In the top bar choose **Demo: Modbus TCP slave (network)** and press **Open demo**.
2. **Builder** → **Modbus TCP** tab.
3. Leave **Read Holding Registers** (start 0, quantity 10) and press **Send**.

![The Modbus TCP builder with its header highlighted](tutorial/t21-modbus-tcp.png)

✅ **You should see** a request of **12 bytes**, with these fields highlighted (call-out 3):
**transaction** (a number that the answer repeats), **protocol 0**, **length 6**, **unit** (the slave
address), then the same function, start and count you know from chapter 3. The answer decodes to 10
registers. There is **no CRC**: TCP already protects the bytes.

🧪 **Try it:** change **Transaction id** to `4660` and send again. The request now starts `12 34`, and so does
the answer. That is how a client with several requests in flight knows which answer belongs to which question.

▶️ **Poll it.** **Poller** → set **Count 20**, **Interval 100** → **Start polling**.

✅ **You should see** the line _Framing: Modbus TCP_ above the form, and the statistics counting up with
**Timeouts 0**. The Poller and the Simulator speak whichever kind the connection uses, so nothing else needs
changing. Press **Stop**.

🧠 **Check yourself:** why is there no CRC in a Modbus TCP message?
<details><summary>Answer</summary>TCP has its own checksum and retransmission, so the application layer does not repeat it.</details>

### 11b. BACnet/IP: find devices on the network

BACnet devices announce themselves. A **Who-Is** broadcast asks "who is out there?", and each device answers
with an **I-Am** that says who it is.

▶️ **Do this**

1. Choose **Demo: BACnet/IP devices (network)** and press **Open demo**.
2. **Builder** → **BACnet/IP** tab.
3. Press **Find devices (Who-Is)** and wait about three seconds.

✅ **You should see** two devices listed (call-out 2): `192.168.1.50:47808` is device **1001** and
`192.168.1.51:47808` is device **1002**.

▶️ **Read one device's name.** Press **Read name** in the second row, then **Send**.

![Devices found, and the answer from the second one](tutorial/t22-bacnet-ip.png)

✅ **You should see** the request addressed to `192.168.1.51:47808` and the answer
_…ReadProperty (invoke 0) device,1002 object-name = "RS485 Toolkit demo 2"_.

🧪 **Try it:** the **Peer address** field is where the datagram goes. Type `192.168.1.99` (nobody lives
there) and send: you get a **timeout**, exactly as with a real address nobody answers.

▶️ **See what a device holds.** Press **List objects** in the first row. The app reads the device's
**object-list**, one object at a time, then each object's name.

✅ **You should see** "Objects of device 1001" with three rows: `device,1001`, `analog-value,1` ("Room
temperature") and `binary-value,1` ("Fan enable"). Press **Read value** on the analog-value row, then
**Send**: the answer is `present-value = 21.5`.

💡 One object at a time is deliberate. Real devices can hold thousands of objects, far more than fits in one
answer. Asking for element 0 gives the count, and elements 1, 2, 3… give the objects, so every answer is
small and the device never has to split it into segments. In the Builder you can do the same by hand: set
**Property** to `object-list` and **Array index** to `0`, `1`, `2`…

▶️ **Devices on another subnet.** A broadcast stops at the router, so Who-Is finds only your own subnet.
A **BBMD** on the network can pass it on. Tick **Through a BBMD (devices on other subnets)** and press **Find
devices** again: the app first registers with the BBMD (the demo shows "Registered for 300 s"), then asks it
to distribute the Who-Is. On a real network, start the bridge with the BBMD's address as `--udp-send`.

🧠 **Check yourself:** why is Who-Is a broadcast but ReadProperty is not?
<details><summary>Answer</summary>With Who-Is you do not yet know who is there, so you ask everyone. ReadProperty is a question to one device you already know, so it goes to that device only.</details>

### 11c. The real thing: start the bridge

You need **Node.js 18 or newer** ([nodejs.org](https://nodejs.org)) on a PC on the same network as the device.
**The app writes the command for you:**

▶️ **Do this**

1. Press **Network** (next to **Connect**) and open **Start the bridge on this PC**.
2. Choose what the device speaks: **Modbus TCP**, **BACnet/IP** or **Raw serial frames**.
3. Type the **device address** (for BACnet/IP: your network's **broadcast address**, such as
   `192.168.1.255`). The app already picked **your operating system**; change it if it guessed wrong.
4. Press **Copy command** and paste it into **PowerShell** (Windows) or a **terminal** (macOS, Linux). It
   downloads the bridge from this very site and starts it. Leave that window open.
5. Back in the app press **Connect** (the bridge address `ws://127.0.0.1:8765` is already filled in).

![The Network panel with the command to paste](tutorial/t20-network-panel.png)

✅ **You should see** the bridge print `Bridge ready` in its window, and the app say
_Connected · 127.0.0.1:8765_. The serial settings disappear, because a network link has no baud rate.
Everything from this chapter now works against the real device.

If you ever press **Connect** before the bridge runs, you get _"Cannot reach 127.0.0.1:8765. Is the bridge
running?"_ and the panel opens the same help for you.

The command has the same form for every system, and you can type it yourself if you cloned this project (use
the `tools/bridge/rs485-bridge.mjs` file):

| You want to…                                                    | Option                                 |
| --------------------------------------------------------------- | -------------------------------------- |
| Talk to a **Modbus TCP device** (port 502)                      | `--target tcp://192.168.1.50:502`      |
| Let a **Modbus TCP client** (a SCADA) talk to the **Simulator** | `--serve tcp://127.0.0.1:1502`         |
| Talk to **BACnet/IP** devices                                   | `--udp-send udp://192.168.1.255:47808` |

For example: `node tools/bridge/rs485-bridge.mjs --target tcp://192.168.1.50:502`.

⚠️ **If it doesn't work**

- _"Is the bridge running?"_ The command above is not running (the window was closed), or the bridge address
  in the app does not match its `--port`.
- _"Cannot reach host:port"_ (shown when the link drops): the bridge cannot reach the device. Check its
  address and that the device allows the connection.
- **BACnet/IP finds nothing:** the `--udp-send` address must be your network's **broadcast** address
  (for 192.168.1.x with mask 255.255.255.0, that is `192.168.1.255`). Another BACnet program may be using
  UDP port 47808: start the bridge with `--udp-bind 0`.
- To read a BACnet device you have not discovered, add `--allow 192.168.1.50` to the bridge command. The
  bridge only lets the page send to the addresses you approved.
- Safari does not allow a secure page to use `ws://127.0.0.1`. Use Chrome, Edge or Firefox.

**Safety.** The bridge listens only on this PC, always relays to the one address you gave it, and accepts
only the published app and `localhost` (add another page with `--allow-origin`). Modbus has no passwords:
anyone who can reach the bridge can write registers, so do not expose it.

The full reference is in [`NETWORK.md`](NETWORK.md).

## 12. Using real hardware

Everything so far used demo ports. Switching to a real device:

**Before you connect**

- [ ] You use **Chrome or Edge** on a computer, over `https` or `localhost` (the app's address is fine).
- [ ] A **USB-RS485 adapter** is plugged in. On Windows, install the chip's driver (FTDI, CH340, CP210x) if
      no port appears; on Linux your user needs access to the device (usually the `dialout` group).
- [ ] You know the device's **baud rate, data bits, parity and stop bits** (a common default is 9600 8N1 or
      9600 8E1) and its **address**.

**Wiring** (details in **Help → Wiring an RS485 bus**)

- [ ] **A to A and B to B** on every device. If nothing answers, swap A and B at the adapter: it does no harm.
- [ ] **Common ground** between devices (signal ground, or the cable shield at one end).
- [ ] **120 Ω termination** across A and B at **both ends** of the cable, and nowhere else. Short runs at low
      speed often work without it.
- [ ] One **daisy chain**, not a star. Twisted pair.

**In the app**

1. Set **Baud / Data / Parity / Stop** in the top bar to match the device.
2. Click **Connect** and pick the adapter in the browser's dialog.
3. Start with the **Builder**: function **03**, start **0**, quantity **1** or **2**.
4. Answers? Move on to the Poller. No answer? Chapter 13.

**To sniff a working system:** connect the adapter **in parallel** with the existing devices, use the
**Sniffer**, and on Windows with an FTDI adapter set the **latency timer to 1 ms** (Device Manager → Ports →
your port → Properties → Port Settings → Advanced). The default 16 ms delivers bytes in bursts and blurs the
timing.

**Adapters that echo** your own transmission back to you (you see your request in the "response"): tick
**Strip TX echo** in the Builder.

---

## 13. When something goes wrong

| You see                                      | Usually means                                                                             | Try                                                            |
| -------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **Timeout**, no answer at all                | Wrong baud/parity/stop bits, wrong address, A/B swapped, no ground or termination         | Check the top bar settings, swap A/B, raise the timeout        |
| **CRC errors on every frame**                | A parity or stop-bit mismatch, A/B swapped, noise on a long unterminated line             | Try 8E1 instead of 8N1; terminate the line                     |
| Your **own request** comes back              | The adapter echoes                                                                        | Tick **Strip TX echo**                                         |
| **Exception 02** (Illegal Data Address)      | The device doesn't have those registers; addressing may be one off                        | Register 40001 is address 0; try ±1                            |
| **Values look wrong**                        | Wrong data type or word order for 32-bit values                                           | Try another word order (ABCD, CDAB…) in the decode table       |
| **Many bad frames** in the Sniffer           | Adapter delivers bursts, or frames are cut in two                                         | FTDI latency 1 ms; raise the Sniffer **Slack**                 |
| The **Connect** button is disabled           | The browser has no Web Serial (Firefox, Safari)                                           | Use Chrome or Edge. The Builder, Library and replay still work |
| "**Transmit is disabled**"                   | The Sniffer is running, and it never transmits                                            | Stop the Sniffer                                               |
| "**Stop the … first**"                       | A master and a slave can't share one bus (Poller vs Simulator, DNP3 master vs outstation) | Stop the other one                                             |
| DMX lights stay dark                         | The adapter can't make a BREAK                                                            | Switch **BREAK by** to the other method; check 250000 8N2      |
| The page was open a long time and misbehaves | A very old copy of the app is cached                                                      | Reload; the app updates itself in the background               |

**Still stuck?** The **Help** page in the app covers wiring, adapters and troubleshooting. The **Terminal**
shows the raw bytes in both directions, which settles most arguments about "is it the device or the setup?".

---

## Appendix A: keyboard shortcuts

| Keys                     | Does                                                                          |
| ------------------------ | ----------------------------------------------------------------------------- |
| `Ctrl/⌘ + K`             | Command palette: go anywhere, connect, open a demo, theme                     |
| `Ctrl/⌘ + Enter`         | Run: send, start polling, sniffing, simulator or DMX                          |
| `Alt + P`                | Pause / stop                                                                  |
| `Alt + C`                | Clear the log, table or plot data                                             |
| `Alt + 1 … 9`, `Alt + 0` | Terminal, Builder, Poller, Sniffer, Plot, Simulator, DNP3, DMX, Library, Help |
| `?`                      | Show the shortcut list                                                        |

## Appendix B: a few things worth knowing

**Modbus function codes**

| Code | Name                   | Code    | Name                            |
| ---- | ---------------------- | ------- | ------------------------------- |
| `01` | Read Coils             | `0F`    | Write Multiple Coils            |
| `02` | Read Discrete Inputs   | `10`    | Write Multiple Registers        |
| `03` | Read Holding Registers | `17`    | Read/Write Multiple Registers   |
| `04` | Read Input Registers   | `+0x80` | An exception answer (e.g. `83`) |
| `05` | Write Single Coil      |         |                                 |
| `06` | Write Single Register  |         |                                 |

**Modbus exceptions:** 01 illegal function · 02 illegal data address · 03 illegal data value · 04 server
device failure · 06 server busy.

**DNP3 IIN bits you will meet:** _Device restart_ (the outstation just booted), _Class 1/2/3 events_ (events
waiting), _Event buffer overflow_ (events were lost), _Function code not supported_, _Object unknown_,
_Parameter error_.

**BACnet MS/TP frame types:** Token · Poll For Master · Reply To Poll For Master · Test Request/Response · Data
Expecting Reply · Data Not Expecting Reply · Reply Postponed.

**PROFIBUS telegrams:** `10` (SD1) fixed, no data · `68` (SD2) variable data · `A2` (SD3) fixed 8 bytes · `DC`
(SD4) token · `E5` short acknowledge.

## Appendix C: glossary

| Term               | Meaning                                                                                |
| ------------------ | -------------------------------------------------------------------------------------- |
| **RS485**          | A two-wire differential serial bus: many devices on one cable, over long distances.    |
| **Master / slave** | The device that asks, and the devices that answer. (DNP3 says master / outstation.)    |
| **Frame**          | One message on the bus.                                                                |
| **CRC / LRC**      | A checksum at the end of a frame that catches corruption.                              |
| **Register**       | A 16-bit value in a device that you can read (and often write).                        |
| **Coil**           | A single on/off bit in a Modbus device.                                                |
| **Exception**      | A Modbus answer that means "I understood, but no".                                     |
| **Event**          | A DNP3 record that a point changed, kept until confirmed.                              |
| **IIN**            | DNP3 "internal indications": status bits in every response.                            |
| **BREAK**          | A long low pulse on the line; DMX uses it to start a packet.                           |
| **Demo port**      | A fake device inside the app, for practising without hardware.                         |
| **Bridge**         | A small program on your PC that relays between the page and a TCP or UDP device.       |
| **MBAP**           | The 7-byte header of a Modbus TCP message (transaction id, protocol id, length, unit). |
| **BVLC**           | The 4-byte header of a BACnet/IP message.                                              |
| **Who-Is / I-Am**  | BACnet "who is out there?" and the answer "I am device N".                             |

## Appendix D: where next

- **In the app:** the **Help** page.
- **In this repository:** [`README.md`](../README.md) (features and status of each protocol),
  [`PROTOCOL_PLUGINS.md`](PROTOCOL_PLUGINS.md) (define your own protocol in JSON),
  [`JSON_FORMAT.md`](JSON_FORMAT.md) (the export format), [`DECISIONS.md`](DECISIONS.md) (why things are
  the way they are, and what has **not** been verified against real devices), [`ROADMAP.md`](ROADMAP.md).
- **A printable version of this tutorial:** `docs/RS485-Toolkit-Tutorial.pdf`, made from this file with
  `npm run tutorial:pdf`.
