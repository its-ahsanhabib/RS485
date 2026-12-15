/** Which modes currently act on the bus as a slave, so a master mode can refuse to start. */
export const busUse = $state({ simulator: false, dnp3Outstation: false, dnp3Master: false });
