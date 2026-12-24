/**
 * A clock for replaying a recording on its own (with no simulation): play,
 * pause, speed and seek, in the recording's seconds. The time is worked out
 * from the wall clock you give it, so it is exact however often it is read.
 */
import type { TracksRecording } from './recording.js';
import { recordingSpan } from './recording.js';

export class TracksPlayer {
  private base: number;
  private wallAt: number | null = null;
  private rate = 1;
  readonly from: number;
  readonly to: number;

  /** `now` gives wall-clock milliseconds (default `performance.now`). */
  constructor(
    recording: TracksRecording,
    private readonly now: () => number = () => performance.now(),
  ) {
    [this.from, this.to] = recordingSpan(recording);
    this.base = this.from;
  }

  /** The recording time now, held between `from` and `to`. */
  get time(): number {
    const t = this.wallAt === null ? this.base : this.base + ((this.now() - this.wallAt) / 1000) * this.rate;
    return Math.min(this.to, Math.max(this.from, t));
  }

  get playing(): boolean {
    return this.wallAt !== null && this.time < this.to;
  }

  get speed(): number {
    return this.rate;
  }

  /** Play at `speed` recording seconds per real second (default the current speed, 1 at first). */
  play(speed = this.rate): void {
    if (!(typeof speed === 'number' && speed > 0 && Number.isFinite(speed))) throw new RangeError('TracksPlayer.play: speed must be a number above 0');
    this.base = this.time >= this.to ? this.from : this.time;
    this.rate = speed;
    this.wallAt = this.now();
  }

  pause(): void {
    this.base = this.time;
    this.wallAt = null;
  }

  seek(t: number): void {
    if (!Number.isFinite(t)) throw new RangeError('TracksPlayer.seek: t must be a number');
    this.base = Math.min(this.to, Math.max(this.from, t));
    if (this.wallAt !== null) this.wallAt = this.now();
  }
}
