import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import './helpers/polyfills';
import { app } from '../src/app/state.svelte';
import { busUse } from '../src/app/busUse.svelte';
import {
  applyOutstationSettings,
  dnp3Ui,
  generatorOf,
  setAnalog,
  setBinary,
  setGenerator,
  sim,
  startMaster,
  startSim,
} from '../src/modes/dnp3/dnp3.svelte';

beforeEach(() => {
  vi.useFakeTimers();
  app.port.status = 'disconnected';
  app.port.readOnlyBy = null;
  busUse.dnp3Master = false;
  busUse.dnp3Outstation = false;
  busUse.simulator = false;
  Object.assign(dnp3Ui.outstation, {
    address: 10,
    binaryCount: 8,
    analogCount: 8,
    counterCount: 4,
  });
  dnp3Ui.generators = [];
  applyOutstationSettings();
});
afterEach(() => vi.useRealTimers());

describe('DNP3 page state', () => {
  it('refuses to start without a connection, with bad settings, or against another bus user', () => {
    expect(startMaster()).toMatch(/Connect a port/);
    expect(startSim()).toMatch(/Connect a port/);
    app.port.status = 'connected';
    busUse.simulator = true;
    expect(startMaster()).toMatch(/answers on this bus/);
    busUse.simulator = false;
    busUse.dnp3Outstation = true;
    expect(startMaster()).toMatch(/answers on this bus/);
    busUse.dnp3Outstation = false;
    const keep = dnp3Ui.master.master;
    dnp3Ui.master.master = dnp3Ui.master.outstation; // same address on both ends
    expect(startMaster()).toMatch(/different addresses/);
    dnp3Ui.master.master = keep;
    dnp3Ui.outstation.address = 70000;
    expect(startSim()).toMatch(/0–65519/);
    app.port.readOnlyBy = 'Sniffer';
    dnp3Ui.outstation.address = 10;
    expect(startSim()).toMatch(/Sniffer/);
  });

  it('resizing tables keeps the values that fit and drops generators of removed points', () => {
    setBinary(2, true);
    setAnalog(1, 55);
    setGenerator(
      { kind: 'analog', index: 6, shape: 'sine', min: 0, max: 10, periodS: 5 },
      'analog',
      6,
    );
    expect(generatorOf('analog', 6)).toBeDefined();
    dnp3Ui.outstation.binaryCount = 4;
    dnp3Ui.outstation.analogCount = 4;
    applyOutstationSettings();
    expect(sim.outstation.binary).toHaveLength(4);
    expect(sim.outstation.binary[2]).toBe(true);
    expect(sim.outstation.analog[1]).toBe(55);
    expect(generatorOf('analog', 6)).toBeUndefined();
  });

  it('typing a value into a generated point replaces its generator', () => {
    setGenerator(
      { kind: 'analog', index: 0, shape: 'ramp', min: 0, max: 10, periodS: 5 },
      'analog',
      0,
    );
    setAnalog(0, 3);
    expect(generatorOf('analog', 0)).toBeUndefined();
    expect(sim.outstation.analog[0]).toBe(3);
  });

  it('settings are copied onto the database: address, classes, deadband, buffer', () => {
    Object.assign(dnp3Ui.outstation, { address: 25, deadband: 7, maxEvents: 5 });
    dnp3Ui.outstation.classes.analog = 3;
    applyOutstationSettings();
    expect(sim.outstation.address).toBe(25);
    expect(sim.outstation.analogDeadband).toBe(7);
    expect(sim.outstation.classes.analog).toBe(3);
  });
});
