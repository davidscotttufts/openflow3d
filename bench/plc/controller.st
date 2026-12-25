(*
  Soft-PLC bench, emulator direction: the controller program, IEC 61131-3
  Structured Text. The soft PLC runs this program and openflow3d plays the
  plant (virtual commissioning): `node bench/plc/emulate-bench.mjs` serves
  the plant of bench/plc/emulator-scenario.json over Modbus TCP, and the soft
  PLC's Modbus master polls it. Everything here is invented.

  The plant, as the emulator serves it (bench/plc/emulator-map.json, Modbus
  addresses from 0):
    discrete input 0   the photo-eye at 9 m on conveyor cv1 (TRUE: a carton breaks the beam)
    input register 0   the drive's state: 0 stopped, 1 running, 2 blocked, 3 faulted
    input register 1   the drive's fault code: 0 none, 7 motor overload
    coil 0             run the belt (TRUE) or stop it
    coil 1             the photo-eye as this program saw it (a latency probe)
    coil 2             the alarm
    holding 0          the divert at the end of cv1: 1 on to "out", 2 to "reject"
    holding 1          the alarm code: 0 none, the drive's fault code, 20 jam
    holding 2          lockstep only: steps for the emulator to take. In real time the emulator
                       refuses writes here, so the master's write block covers holding 0 and 1 only

  The located addresses below (%IX100.0, %IW100, %QX100.0, %QW100) are where
  a soft PLC's Modbus master commonly places the first remote device's
  discrete inputs, input registers, coils and holding registers. Check your
  runtime's page on its Modbus master ("slave devices") and change them if
  it places them elsewhere. The table is in bench/plc/README.md.

  bench/plc/controller.mjs is a JavaScript copy of this logic, which CI runs
  against the emulator (test/plc-bench-emulate.test.ts). This file itself has
  NOT yet been compiled or run in a real soft PLC.
*)
PROGRAM BenchController
  VAR
    PhotoEye  AT %IX100.0 : BOOL;  (* discrete input 0 *)
    DriveState AT %IW100 : UINT;   (* input register 0 *)
    DriveFault AT %IW101 : UINT;   (* input register 1 *)
    RunCmd    AT %QX100.0 : BOOL;  (* coil 0 *)
    EyeEcho   AT %QX100.1 : BOOL;  (* coil 1 *)
    Alarm     AT %QX100.2 : BOOL;  (* coil 2 *)
    Divert    AT %QW100 : UINT := 1; (* holding 0 *)
    AlarmCode AT %QW101 : UINT;    (* holding 1 *)
    StepsOut  AT %QW102 : UINT;    (* holding 2 *)
  END_VAR
  VAR
    StepsPerScan : UINT := 5;      (* lockstep only (emulate-bench.mjs --lockstep): plant steps (0.02 s each) per write of the master *)
    Faulted : BOOL;
    Jammed  : BOOL := FALSE;
    EyeWas  : BOOL := FALSE;
    Count   : INT := 0;            (* cartons seen at the eye *)
    ClearT  : TON;                 (* drive free of a fault this long: (re)start *)
    JamT    : TON;                 (* eye blocked this long on a running belt: a jam *)
    RetryT  : TON;                 (* this long after a jam stop: try again *)
  END_VAR

  Faulted := DriveState = 3;

  (* A jam: the eye blocked for 3 s while the belt is meant to run and the drive is fine. *)
  JamT(IN := RunCmd AND NOT Faulted AND PhotoEye, PT := T#3s);
  IF JamT.Q THEN
    Jammed := TRUE;
  END_IF;

  (* Retry 5 s after a jam stop: if it is still jammed, the eye stays blocked and it stops again. *)
  RetryT(IN := Jammed, PT := T#5s);
  IF RetryT.Q THEN
    Jammed := FALSE;
  END_IF;

  (* Run once the drive has been free of a fault for 1 s, and not while jammed. *)
  ClearT(IN := NOT Faulted, PT := T#1s);
  RunCmd := ClearT.Q AND NOT Jammed;

  (* Every 5th carton to reject, decided as its front reaches the eye (1 m before the divert). *)
  IF PhotoEye AND NOT EyeWas THEN
    Count := (Count + 1) MOD 32767;
    IF Count MOD 5 = 0 THEN
      Divert := 2;
    ELSE
      Divert := 1;
    END_IF;
  END_IF;
  EyeWas := PhotoEye;

  (* What the bench checks: the eye echoed, the alarm and its code. *)
  EyeEcho := PhotoEye;
  Alarm := Faulted OR Jammed;
  IF Faulted THEN
    IF DriveFault <> 0 THEN
      AlarmCode := DriveFault;
    ELSE
      AlarmCode := 1;
    END_IF;
  ELSIF Jammed THEN
    AlarmCode := 20;
  ELSE
    AlarmCode := 0;
  END_IF;
  StepsOut := StepsPerScan;
END_PROGRAM

CONFIGURATION Config0
  RESOURCE Res0 ON PLC
    TASK task0(INTERVAL := T#20ms, PRIORITY := 0);
    PROGRAM instance0 WITH task0 : BenchController;
  END_RESOURCE
END_CONFIGURATION
