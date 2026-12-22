// A reference participant with a closed-form answer: a tank filled through an
// input and drained in proportion to its level. Used to test masters and
// transports, and as a template for writing a participant.
import type { CosimModel, CosimValue } from './model.js';
import { type CosimStepResult, ParticipantBase, stepDone } from './participant.js';

/** The tank's model description: input `inflow`, output `level`, parameters `gain`, `drain` and `level0`. */
export function tankModel(opts: { gain?: number; drain?: number; level0?: number } = {}): CosimModel {
  return {
    cosim: 1,
    name: 'tank',
    description: 'dV/dt = gain × inflow − drain × V, with inflow held constant over each step (exact for that).',
    capabilities: { canGetAndSetState: true, mightReturnEarly: false },
    variables: [
      { name: 'inflow', type: 'Float64', causality: 'input', start: 0, description: 'Inflow; held over each step.' },
      { name: 'level', type: 'Float64', causality: 'output', start: opts.level0 ?? 0, description: 'V, the volume in the tank.' },
      { name: 'gain', type: 'Float64', causality: 'parameter', start: opts.gain ?? 1, description: 'Volume per unit of inflow per second.' },
      { name: 'drain', type: 'Float64', causality: 'parameter', variability: 'tunable', start: opts.drain ?? 0.1, unit: '1/s', description: 'Share of the volume that drains each second.' },
      { name: 'level0', type: 'Float64', causality: 'parameter', start: opts.level0 ?? 0, description: 'Volume at the start.' },
    ],
  };
}

/**
 * The tank as a participant. With the inflow `u` held over a step of `h`
 * seconds, the level after it is exactly
 * `V·e^(−b·h) + (a·u/b)·(1 − e^(−b·h))` (`V + a·u·h` when `b` is 0).
 */
export class TankParticipant extends ParticipantBase {
  constructor(name = 'tank', opts: { gain?: number; drain?: number; level0?: number } = {}) {
    super(name, tankModel(opts));
  }

  /** The level after `h` seconds from `level` with inflow `u` (the closed form). */
  static next(level: number, u: number, h: number, gain: number, drain: number): number {
    if (drain === 0) return level + gain * u * h;
    const e = Math.exp(-drain * h);
    return level * e + ((gain * u) / drain) * (1 - e);
  }

  protected override checkInput(name: string, value: CosimValue): string | null {
    if (name === 'drain' && (value as number) < 0) return `must be 0 or more, got ${value}`;
    return null;
  }

  protected override onSet(name: string, value: CosimValue): void {
    if (name === 'level0' && this.phase !== 'stepMode') this.output('level', value);
  }

  protected advance(t: number, h: number): CosimStepResult {
    const level = TankParticipant.next(this.value('level') as number, this.value('inflow') as number, h, this.value('gain') as number, this.value('drain') as number);
    this.output('level', level);
    this.time = t + h;
    return stepDone(this.time);
  }
}
