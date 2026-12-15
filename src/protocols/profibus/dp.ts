/** PROFIBUS DP (EN 50170 / IEC 61158) services carried in FDL telegrams, by service access point. */

export const SAPS: Record<number, string> = {
  55: 'Set_Slave_Add',
  56: 'Rd_Inp',
  57: 'Rd_Outp',
  58: 'Get_Cfg',
  59: 'Slave_Diag',
  60: 'Global_Control',
  61: 'Set_Prm',
  62: 'Chk_Cfg',
};
export const sapName = (s: number) => SAPS[s] ?? `SAP ${s}`;

/** The DP service a request carries: named by its destination SAP (none = cyclic data exchange). */
export const serviceOfRequest = (dsap: number | null): string =>
  dsap === null ? 'Data_Exchange' : (SAPS[dsap] ?? `SAP ${dsap}`);

const bits = (v: number, names: Array<string | null>) =>
  names.filter((n, i) => n && v & (1 << i)) as string[];

export const STATION_STATUS_1 = [
  'Station_Non_Existent',
  'Station_Not_Ready',
  'Cfg_Fault',
  'Ext_Diag',
  'Not_Supported',
  'Invalid_Slave_Response',
  'Prm_Fault',
  'Master_Lock',
];
export const STATION_STATUS_2 = [
  'Prm_Req',
  'Stat_Diag',
  null,
  'WD_On',
  'Freeze_Mode',
  'Sync_Mode',
  null,
  'Deactivated',
];

export interface Diagnosis {
  status1: string[];
  status2: string[];
  extDiagOverflow: boolean;
  masterAddress: number | null;
  identNumber: number;
  /** Extended diagnosis bytes after the six standard ones. */
  extended: number;
}

export function parseDiagnosis(d: Uint8Array): Diagnosis | null {
  if (d.length < 6) return null;
  return {
    status1: bits(d[0]!, STATION_STATUS_1),
    status2: bits(d[1]!, STATION_STATUS_2),
    extDiagOverflow: !!(d[2]! & 0x80),
    masterAddress: d[3] === 255 ? null : d[3]!,
    identNumber: (d[4]! << 8) | d[5]!,
    extended: d.length - 6,
  };
}

export interface SetPrm {
  lockRequest: boolean;
  unlockRequest: boolean;
  syncRequired: boolean;
  freezeRequired: boolean;
  watchdog: boolean;
  wdFact1: number;
  wdFact2: number;
  minTsdr: number;
  identNumber: number;
  groupIdent: number;
  userPrm: number;
}

export function parseSetPrm(d: Uint8Array): SetPrm | null {
  if (d.length < 7) return null;
  const s = d[0]!;
  return {
    lockRequest: !!(s & 0x80),
    unlockRequest: !!(s & 0x40),
    syncRequired: !!(s & 0x20),
    freezeRequired: !!(s & 0x10),
    watchdog: !!(s & 0x08),
    wdFact1: d[1]!,
    wdFact2: d[2]!,
    minTsdr: d[3]!,
    identNumber: (d[4]! << 8) | d[5]!,
    groupIdent: d[6]!,
    userPrm: d.length - 7,
  };
}

export const GLOBAL_COMMANDS: Array<[number, string]> = [
  [0x02, 'Clear_Data'],
  [0x04, 'Unfreeze'],
  [0x08, 'Freeze'],
  [0x10, 'Unsync'],
  [0x20, 'Sync'],
];

export function parseGlobalControl(d: Uint8Array): { commands: string[]; group: number } | null {
  if (d.length < 2) return null;
  return { commands: GLOBAL_COMMANDS.filter(([m]) => d[0]! & m).map(([, n]) => n), group: d[1]! };
}

const hex = (n: number, w = 4) => '0x' + n.toString(16).toUpperCase().padStart(w, '0');

/** One-line description and decoded fields for the data of a DP telegram. */
export function describeDp(
  request: boolean,
  dsap: number | null,
  ssap: number | null,
  data: Uint8Array,
): { text: string; fields: Record<string, unknown> } {
  const fields: Record<string, unknown> = {};
  // A response names the service by the SSAP it came from; a request by the DSAP it goes to.
  const sap = request ? dsap : ssap;
  const service = request ? serviceOfRequest(dsap) : sap === null ? 'Data_Exchange' : sapName(sap);
  fields.service = service;
  if (sap === 59 && !request) {
    const d = parseDiagnosis(data);
    if (d) {
      Object.assign(fields, {
        status1: d.status1,
        status2: d.status2,
        masterAddress: d.masterAddress,
        identNumber: hex(d.identNumber),
      });
      const flags = [...d.status1, ...d.status2.filter((x) => x !== 'Stat_Diag')];
      return {
        text: `${service}: ${flags.length ? flags.join(', ') : 'no faults'}, master ${d.masterAddress ?? 'none'}, ident ${hex(d.identNumber)}${d.extended ? `, +${d.extended} ext. diag bytes` : ''}`,
        fields,
      };
    }
  }
  if (sap === 61 && request) {
    const p = parseSetPrm(data);
    if (p) {
      Object.assign(fields, { ...p, identNumber: hex(p.identNumber) });
      const flags = [
        p.lockRequest && 'Lock',
        p.unlockRequest && 'Unlock',
        p.syncRequired && 'Sync',
        p.freezeRequired && 'Freeze',
        p.watchdog && `Watchdog ${p.wdFact1}×${p.wdFact2}`,
      ].filter(Boolean);
      return {
        text: `${service}: ident ${hex(p.identNumber)}, min TSDR ${p.minTsdr}${flags.length ? ', ' + flags.join(', ') : ''}${p.userPrm ? `, ${p.userPrm} user bytes` : ''}`,
        fields,
      };
    }
  }
  if (sap === 60 && request) {
    const g = parseGlobalControl(data);
    if (g) {
      Object.assign(fields, g);
      return {
        text: `${service}: ${g.commands.join(', ') || 'no command'}, group ${g.group === 0 ? 'all' : g.group.toString(2).padStart(8, '0')}`,
        fields,
      };
    }
  }
  if (sap === 62 && request) {
    fields.configBytes = data.length;
    return {
      text: `${service}: ${data.length} configuration byte${data.length === 1 ? '' : 's'}`,
      fields,
    };
  }
  fields.dataBytes = data.length;
  return {
    text: `${service}${data.length ? `: ${data.length} byte${data.length === 1 ? '' : 's'}` : ''}`,
    fields,
  };
}
