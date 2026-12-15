import { buildTelegram, isRequestFc, parseTelegram } from '../protocols/profibus/telegram';

export interface ProfibusSlaveOptions {
  /** Station address (0–126). Default 3. */
  address?: number;
  identNumber?: number;
}

const EXPECTED_CONFIG = 0x11; // one module: 2 bytes of input

/**
 * A scripted PROFIBUS DP slave for the Demo port and tests. It walks the real start-up sequence:
 * Slave_Diag (reports Prm_Req / Cfg_Fault), Set_Prm (checks the ident number), Chk_Cfg (expects one
 * 2-byte input module), then cyclic data exchange returns a counting input. Before it is parameterised
 * and configured it stays silent on data exchange, as a real slave does. Not a master and not
 * for use on a live plant network.
 */
export class ProfibusSlave {
  readonly address: number;
  readonly identNumber: number;
  private prmOk = false;
  private cfgOk = false;
  private prmFault = false;
  private cfgFault = false;
  private master = 255;
  private counter = 0;
  /** The last output bytes received, for tests. */
  outputs: Uint8Array = new Uint8Array(0);

  constructor(opts: ProfibusSlaveOptions = {}) {
    this.address = opts.address ?? 3;
    this.identNumber = opts.identNumber ?? 0x1234;
  }

  handle(frame: Uint8Array): Uint8Array | null {
    const p = parseTelegram(frame);
    const t = p.telegram;
    if (
      !p.ok ||
      !p.integrityOk ||
      !t ||
      t.dest !== this.address ||
      t.fc === null ||
      !isRequestFc(t.fc)
    )
      return null;
    const fn = t.fc & 0x0f;
    const src = t.src!;
    const answer = (dsap: number | null, data: Uint8Array) =>
      buildTelegram({
        kind: 'SD2',
        dest: src,
        src: this.address,
        fc: 0x08, // slave, data low
        ...(dsap === null ? {} : { dsap: t.ssap ?? 62, ssap: dsap }),
        data,
      });
    if (fn === 9) return buildTelegram({ kind: 'SD1', dest: src, src: this.address, fc: 0x00 }); // FDL status: OK, slave
    if (fn === 4 || fn === 6) return this.sdn(t.dsap, t.data); // no acknowledge for SDN
    if (fn !== 12 && fn !== 13 && fn !== 3 && fn !== 5) return null;
    switch (t.dsap) {
      case 59:
        return answer(59, this.diagnosis());
      case 61:
        return this.setPrm(t.data, src);
      case 62:
        return this.chkCfg(t.data);
      case 58:
        return answer(58, Uint8Array.of(EXPECTED_CONFIG));
      case 56:
        return answer(56, this.inputs());
      case 57:
        return answer(57, this.outputs);
      case null:
        break;
      default:
        return null;
    }
    // cyclic data exchange
    if (!this.prmOk || !this.cfgOk) return null;
    if (t.data.length) this.outputs = t.data;
    return answer(null, this.inputs());
  }

  private sdn(dsap: number | null, data: Uint8Array): null {
    if (dsap === 60 && data.length >= 2) {
      const command = data[0]!;
      if (command & 0x02) this.outputs = new Uint8Array(this.outputs.length); // Clear_Data
    }
    return null;
  }

  private inputs(): Uint8Array {
    this.counter = (this.counter + 1) & 0xffff;
    return Uint8Array.of(this.counter >> 8, this.counter & 0xff);
  }

  private diagnosis(): Uint8Array {
    const s1 = (this.prmOk ? 0 : 0x02) | (this.cfgFault ? 0x04 : 0) | (this.prmFault ? 0x40 : 0);
    const s2 = 0x04 | (this.prmOk && !this.prmFault ? 0 : 0x01);
    return Uint8Array.of(
      s1,
      s2,
      0,
      this.prmOk ? this.master : 255,
      this.identNumber >> 8,
      this.identNumber & 0xff,
    );
  }

  private setPrm(d: Uint8Array, master: number): Uint8Array | null {
    if (d.length < 7) return null;
    const ident = (d[4]! << 8) | d[5]!;
    this.prmFault = ident !== this.identNumber;
    this.prmOk = !this.prmFault;
    if (this.prmOk) this.master = master;
    return Uint8Array.of(0xe5);
  }

  private chkCfg(d: Uint8Array): Uint8Array {
    this.cfgOk = d.length === 1 && d[0] === EXPECTED_CONFIG;
    this.cfgFault = !this.cfgOk;
    return Uint8Array.of(0xe5);
  }
}
