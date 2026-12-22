// A sample control program for the example parcel hub, written in JavaScript
// to play the part of the PLC program in virtual commissioning
// (docs/emulate.md). It talks to the plant emulator over Modbus TCP, with the
// addresses of parcel-hub-plant.json, one scan at a time in lockstep:
//
//   read the photo-eyes (discrete inputs 0-4), the conveyor states (input
//   registers 0-4), the scanner (20-22) and the clock (100-102);
//   run the four conveyor motors (coils 0-3);
//   divert from the barcode scan: each scan's destination code goes into a
//   queue, and when a load reaches the photo-eye before the diverter the
//   next code sets the divert register (holding 0: 1 the pack spur, 2 on to
//   shipping); everything goes on to shipping while the spur is faulted;
//   jam detection by photo-eye timeout: the photo-eye in the middle of the
//   main conveyor blocked for over 3 s while the end of it is clear is a jam:
//   stop the induct and main conveyors and set the jam alarm (coil 10);
//   then write the step register (holding 100) to move the plant one scan on.
//
// With { handleJams: false } it is the buggy version: no jam handling. The
// plant restarts for each test case (input register 102 changes), and so
// does the program's memory.
//
// Run it against `openflow3d emulate`:
//   openflow3d emulate examples/live/parcel-hub.json --map examples/emulate/parcel-hub-plant.json \
//     --controller-map examples/live/parcel-hub-map.json --modbus 1502 --lockstep \
//     --test examples/emulate/parcel-hub-cases.json --junit results.xml
//   node examples/emulate/control-program.mjs --port 1502 [--no-jam-handling]

/** Addresses, as parcel-hub-plant.json has them. */
const IO = {
  eyes: 0, // discrete inputs 0..4: induct@7, main@5, main@9.5, spur@3, main2@2
  states: 0, // input registers 0..3: induct, main, spur, main2 (0 stopped, 1 running, 2 blocked, 3 faulted)
  scan: 20, // input registers 20..22: destination code, scan count, load id
  clock: 100, // input registers 100..102: time (ms, uint32), case
  run: 0, // coils 0..3
  alarm: 10, // coil 10
  divert: 0, // holding 0: 1 pack, 2 ship
  step: 100, // holding 100
};
const FAULTED = 3;
const PACK = 1;
const SHIP = 2;

/** A fresh program memory. */
function freshMemory() {
  return { queue: [], lastSeq: null, eyeBefore: false, blockedFor: 0, jam: false, divert: SHIP };
}

/**
 * Run the program until `stop()` returns true (checked each scan). `client`
 * is a connected ModbusClient. `scan` is the program's scan time in
 * seconds, and `dt` the plant's time step: each scan moves the plant
 * round(scan / dt) steps.
 */
export async function runControlProgram({ client, scan = 0.1, dt = 0.02, handleJams = true, jamAfter = 3, stop = () => false, onScan }) {
  const steps = Math.max(1, Math.round(scan / dt));
  let mem = freshMemory();
  let caseNo = null;
  let scans = 0;
  while (!stop()) {
    // Inputs.
    const eyes = await client.readDiscreteInputs(IO.eyes, 5);
    const states = await client.readInputRegisters(IO.states, 4);
    const [code, seq] = await client.readInputRegisters(IO.scan, 3);
    const [, , c] = await client.readInputRegisters(IO.clock, 3);
    if (c !== caseNo) {
      // A new test case: the plant started again, so does the program.
      caseNo = c;
      mem = freshMemory();
      mem.lastSeq = seq;
    }
    // A new scan: its destination joins the queue (loads cannot overtake between the scanner and the diverter).
    if (seq !== mem.lastSeq) {
      mem.queue.push(code);
      mem.lastSeq = seq;
    }
    // Divert from the scan, as a load reaches the photo-eye before the diverter.
    const eyeBefore = eyes[2] === 1;
    if (eyeBefore && !mem.eyeBefore) mem.divert = (mem.queue.shift() ?? SHIP) === PACK ? PACK : SHIP;
    mem.eyeBefore = eyeBefore;
    // Reroute: the pack spur faulted, everything goes on to shipping.
    const divert = states[2] === FAULTED ? SHIP : mem.divert;
    // Jam detection by photo-eye timeout, on the main conveyor.
    if (eyes[1] === 1 && eyes[2] === 0) mem.blockedFor += scan;
    else mem.blockedFor = 0;
    if (handleJams && mem.blockedFor > jamAfter) mem.jam = true;
    // Outputs, then one scan of plant time.
    await client.writeCoils(IO.run, [!mem.jam, !mem.jam, true, true]);
    await client.writeCoil(IO.alarm, mem.jam);
    await client.writeRegister(IO.divert, divert);
    await client.writeRegister(IO.step, steps);
    scans++;
    onScan?.(scans, mem);
  }
  return scans;
}

// From the command line: connect and run until the emulator goes away.
const { pathToFileURL } = await import('node:url');
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { ModbusClient } = await import('../../dist/emulate/index.js');
  const arg = (name, dflt) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : dflt;
  };
  // allowWrite: this program drives the plant emulator's coils and registers. Never point it at real equipment.
  const client = new ModbusClient({ host: arg('--host', '127.0.0.1'), port: Number(arg('--port', '1502')), allowWrite: true });
  await client.connect();
  console.log(`control program: connected to ${arg('--host', '127.0.0.1')}:${arg('--port', '1502')}${process.argv.includes('--no-jam-handling') ? ' (no jam handling)' : ''}`);
  let closed = false;
  try {
    await runControlProgram({ client, handleJams: !process.argv.includes('--no-jam-handling'), stop: () => closed });
  } catch (e) {
    closed = true;
    console.log(`control program: stopped (${e.message})`);
  }
  client.close();
}
