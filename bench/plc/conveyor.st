(*
  Soft-PLC bench: one conveyor (invented), IEC 61131-3 Structured Text.

  Pairs with bench/plc/conveyor-modbus.json (bridge map), conveyor-map.json
  (controller map) and conveyor-scenario.json. The located addresses below
  use the usual soft-PLC Modbus server layout (%QX0.n is coil n, %QWn is
  holding register n); check your runtime's addressing page and change the
  bridge map if yours differs. The table is in bench/plc/README.md.

  With no I/O hardware attached, a photo-eye input cannot change, so the
  program makes its own cartons: while the belt runs, one breaks the beam
  for 0.6 s every 2 s, and each one that clears the beam is counted.

  Commands (coils 0, 1, 3, 4) are written only by run-bench.mjs with
  --allow-writes. The program reads them and never writes them, so a write
  from Modbus is not overwritten on the next scan.
*)
PROGRAM BenchConveyor
  VAR
    CmdRun     AT %QX0.0 : BOOL;  (* coil 0: run request (written by the bench) *)
    CmdStop    AT %QX0.1 : BOOL;  (* coil 1: stop request (written by the bench) *)
    PhotoEye   AT %QX0.2 : BOOL;  (* coil 2: the photo-eye, TRUE when a carton breaks the beam (read by the bridge) *)
    SimFault   AT %QX0.3 : BOOL;  (* coil 3: simulate a motor overload (written by the bench) *)
    FaultReset AT %QX0.4 : BOOL;  (* coil 4: reset the fault once SimFault is off (written by the bench) *)
    StateCode  AT %QW0 : UINT;    (* holding 0: 0 stopped, 1 running, 3 faulted (read by the bridge) *)
    FaultCode  AT %QW1 : UINT;    (* holding 1: 0 none, 7 motor overload (read by the bridge) *)
    Count      AT %QW2 : UINT;    (* holding 2: cartons past the photo-eye, wraps at 65535 (read by the bridge) *)
  END_VAR
  VAR
    Running : BOOL := FALSE;
    Faulted : BOOL := FALSE;
    Gap     : TON;  (* beam clear this long while running: the next carton arrives *)
    Pass    : TON;  (* beam broken this long: the carton has passed *)
  END_VAR

  (* Faults: latched until reset, and a reset only works once the cause is gone. *)
  IF SimFault AND NOT Faulted THEN
    Faulted := TRUE;
    FaultCode := 7;
  END_IF;
  IF FaultReset AND NOT SimFault AND Faulted THEN
    Faulted := FALSE;
    FaultCode := 0;
  END_IF;

  (* Run and stop: stop and a fault win over run. *)
  IF CmdStop OR Faulted THEN
    Running := FALSE;
  ELSIF CmdRun THEN
    Running := TRUE;
  END_IF;

  (* Simulated cartons: only a running belt moves them. *)
  Gap(IN := Running AND NOT PhotoEye, PT := T#1400ms);
  IF Gap.Q THEN
    PhotoEye := TRUE;
  END_IF;
  Pass(IN := Running AND PhotoEye, PT := T#600ms);
  IF Pass.Q THEN
    PhotoEye := FALSE;
    Count := Count + 1;
  END_IF;

  (* The state the bridge reads. *)
  IF Faulted THEN
    StateCode := 3;
  ELSIF Running THEN
    StateCode := 1;
  ELSE
    StateCode := 0;
  END_IF;
END_PROGRAM

CONFIGURATION Config0
  RESOURCE Res0 ON PLC
    TASK task0(INTERVAL := T#20ms, PRIORITY := 0);
    PROGRAM instance0 WITH task0 : BenchConveyor;
  END_RESOURCE
END_CONFIGURATION
