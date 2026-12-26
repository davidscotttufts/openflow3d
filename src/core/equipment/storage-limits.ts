/**
 * What limits a storage aisle: each shuttle's, lift's and front place's time split into busy, blocked, starved,
 * waiting and down, and the group that holds the aisle back (docs/equipment.md, "What limits an aisle").
 * Read-only bookkeeping: it schedules nothing and draws no random numbers.
 */

/** What a shuttle, lift or front place is doing. */
export type AisleState = 'busy' | 'blocked' | 'starved' | 'waiting' | 'down';

/** Seconds spent in each state. They add up to the time since the aisle was built. */
export interface AisleTimeSplit {
  /** Moving or handling a load. */
  busy: number;
  /** Holding a finished load it cannot hand on (a lift at an outfeed place still taken; an outfeed load `output` won't take). */
  blocked: number;
  /** Idle with nothing to do. */
  starved: number;
  /** Idle with work it cannot start because another resource holds it up (the next place full, a deep load walled in, a policy waiting). */
  waiting: number;
  /** Out of service (`setShuttleDown`, `setLiftDown`). */
  down: number;
}

/** One shuttle, lift or front place. */
export interface AisleMemberLimits extends AisleTimeSplit {
  /**
   * `shuttle/<level>`, `lift/<i>`, `infeed` or `outfeed` (with front lanes, `F<k>.in` and `F<k>.out`); `shuttle-lift`
   * for the lift for shuttles only (`shuttle.changeLift`, in `AisleLimits.shuttleLift`).
   */
  id: string;
  /** Busy share of the time, 0 to 1. */
  utilisation: number;
  /** Busy plus blocked share of the time, 0 to 1: what `limitedBy` compares. */
  active: number;
  /**
   * A lift, with shuttles that serve several levels (since 1.4): seconds of its `busy` time spent moving shuttles
   * from level to level (fetching, carrying and setting down a shuttle), rather than loads.
   */
  movingShuttles?: number;
}

/** One group: the shuttles, the lifts or the front (infeed and outfeed). */
export interface AisleGroupLimits {
  members: AisleMemberLimits[];
  /** Busy share: mean and highest over the members. */
  utilisation: { mean: number; max: number };
  /** Busy plus blocked share of the group's most active member, 0 to 1. */
  score: number;
  /** Starved share, mean over the members. */
  starved: number;
}

/** Storages and retrievals per hour: mean over the levels (or shuttles), lowest and highest. */
export interface AisleRates {
  storagesPerHour: { mean: number; min: number; max: number };
  retrievalsPerHour: { mean: number; min: number; max: number };
}

export type AisleGroup = 'shuttles' | 'lifts' | 'front';

/** `aisle.limits()`. */
export interface AisleLimits {
  aisle: string;
  /** Seconds since the aisle was built. */
  elapsed: number;
  /** Score difference within which groups count as equally limiting (`limits({ margin })`). */
  margin: number;
  groups: Record<AisleGroup, AisleGroupLimits>;
  /**
   * The groups that limit the aisle (`AisleGroup` names), highest score first: the top group, and any other within
   * `margin` of it. `['work']` when no group's score reaches `AISLE_WORK_THRESHOLD`: the aisle is mostly starved and
   * would take more work.
   */
  // string[], not a union with 'work': a new 'work' literal reorders how other exported unions print (api/signatures.json)
  limitedBy: string[];
  /** The same in words, e.g. "lifts and shuttles, 81% vs 80%". */
  text: string;
  /** Rates of each storage level. */
  perLevel: AisleRates;
  /**
   * Rates of each shuttle (the same as `perLevel` while every shuttle serves one level). With shuttles that serve
   * bands of levels, a shuttle's rate is its band's levels' together, so a per-level rate is lower than a shuttle's.
   */
  perShuttle: AisleRates & { shuttles: number };
  /** The whole aisle's storages and retrievals per hour. */
  storagesPerHour: number;
  retrievalsPerHour: number;
  /**
   * With front lanes (`front`): loads that entered at one lane and left at another without being stored, by
   * "<from>><to>" ("F2>F3"). The front group's members are then each lane's ends, "F1.in", "F1.out", …
   */
  passThrough?: Record<string, number>;
  /**
   * With shuttles that serve several levels (since 1.4): level changes made, and the share of the run the lifts
   * (all of them together, as lift-seconds over seconds) spent moving shuttles. Each lift's own seconds are its
   * member's `movingShuttles`.
   */
  levelChanges?: { count: number; liftShare: number };
  /**
   * With a lift for shuttles only (`shuttle.changeLift`, since 1.4): its own group, one member `shuttle-lift` (busy
   * fetching, carrying and setting down shuttles; waiting at a level for a shuttle still driving to it; starved idle).
   * It is ranked with the other groups, so `limitedBy` can name it as "shuttle-lift"; the `lifts` group is then the
   * load lifts only (their `movingShuttles` stays 0).
   */
  shuttleLift?: AisleGroupLimits;
}

/** `limitedBy` is `['work']` when every group's score is below this share (0.5: busy or blocked less than half the time). */
export const AISLE_WORK_THRESHOLD = 0.5;

/** @internal A state over time, with an optional switch at a known time (a front place that clears). */
export class TimeSplit {
  private state: AisleState = 'starved';
  private until = Infinity;
  private then: AisleState = 'starved';
  private readonly total: AisleTimeSplit = { busy: 0, blocked: 0, starved: 0, waiting: 0, down: 0 };

  constructor(private since: number) {}

  /** From `now` the state is `s` (until `until`, then `then`). */
  set(now: number, s: AisleState, until = Infinity, then: AisleState = 'starved'): void {
    this.settle(now);
    if (s !== this.state) {
      this.total[this.state] += now - this.since;
      this.state = s;
      this.since = now;
    }
    this.until = until;
    this.then = then;
  }

  private settle(now: number): void {
    if (now < this.until) return;
    this.total[this.state] += this.until - this.since;
    this.since = this.until;
    this.state = this.then;
    this.until = Infinity;
  }

  /** Seconds in each state up to `now`. */
  read(now: number): AisleTimeSplit {
    const t = { ...this.total };
    let s = this.state, since = this.since;
    if (now >= this.until) {
      t[s] += this.until - since;
      since = this.until;
      s = this.then;
    }
    t[s] += Math.max(0, now - since);
    return t;
  }
}

/** @internal What `StorageAisle.limits` hands over. */
export interface AisleLimitsInput {
  aisle: string;
  elapsed: number;
  /** Default 0.05; checked here. */
  margin?: number;
  shuttles: AisleTimeSplit[];
  lifts: AisleTimeSplit[];
  infeed: AisleTimeSplit;
  outfeed: AisleTimeSplit;
  /** Storages and retrievals finished by each level's shuttle. */
  stored: number[];
  retrieved: number[];
  /** Front lanes' ends, in place of `infeed` and `outfeed`, and loads passed through by lane pair. */
  front?: { id: string; split: AisleTimeSplit }[];
  passThrough?: Record<string, number>;
  /** Banded shuttles: each shuttle's levels (`shuttles` is then one split per shuttle), lift-seconds moving shuttles, level changes. */
  bands?: { levels: number[][]; liftSeconds: number[]; changes: number; byShuttle?: [stored: number[], retrieved: number[]] };
}

const share = (x: number, e: number): number => (e > 0 ? x / e : 0);
const pct = (x: number): string => `${Math.round(x * 100)}%`;

function group(ids: string[], splits: AisleTimeSplit[], e: number): AisleGroupLimits {
  const members = splits.map((s, i) => ({ id: ids[i] as string, ...s, utilisation: share(s.busy, e), active: share(s.busy + s.blocked, e) }));
  const n = Math.max(1, members.length);
  return {
    members,
    utilisation: { mean: members.reduce((a, m) => a + m.utilisation, 0) / n, max: Math.max(0, ...members.map((m) => m.utilisation)) },
    score: Math.max(0, ...members.map((m) => m.active)),
    starved: members.reduce((a, m) => a + share(m.starved, e), 0) / n,
  };
}

function rates(counts: number[], e: number): { mean: number; min: number; max: number } {
  const r = counts.map((c) => share(c * 3600, e));
  return { mean: r.reduce((a, x) => a + x, 0) / Math.max(1, r.length), min: Math.min(...r), max: Math.max(...r) };
}

/** @internal */
export function aisleLimits(x: AisleLimitsInput): AisleLimits {
  const e = x.elapsed, b = x.bands;
  const margin = x.margin ?? 0.05;
  if (!(typeof margin === 'number' && margin >= 0 && margin <= 1)) throw new RangeError(`"${x.aisle}": limits margin must be a share from 0 to 1 (got ${String(margin)})`);
  const lifts = group(x.lifts.map((_, i) => `lift/${i}`), x.lifts, e);
  if (b) lifts.members.forEach((m, i) => (m.movingShuttles = b.liftSeconds[i]!));
  const groups: Record<AisleGroup, AisleGroupLimits> = {
    shuttles: group(x.shuttles.map((_, i) => `shuttle/${i}`), x.shuttles, e),
    lifts,
    front: x.front ? group(x.front.map((f) => f.id), x.front.map((f) => f.split), e) : group(['infeed', 'outfeed'], [x.infeed, x.outfeed], e),
  };
  // Highest score first; ties keep the order shuttles, lifts, front.
  const order = (['shuttles', 'lifts', 'front'] as const).slice().sort((a, b) => groups[b].score - groups[a].score);
  const first = order[0] as AisleGroup;
  const top = groups[first].score;
  let limitedBy: AisleLimits['limitedBy'];
  let text: string;
  if (top < AISLE_WORK_THRESHOLD) {
    limitedBy = ['work'];
    text = `work: no part is busy half the time (most: ${first} ${pct(top)})`;
  } else {
    const close = order.filter((g) => top - groups[g].score <= margin + 1e-12);
    limitedBy = close;
    const rest = order.filter((g) => !close.includes(g)).map((g) => `${g} ${pct(groups[g].score)}`);
    text = close.length > 1 ? `${close.slice(0, -1).join(', ')} and ${close.at(-1)}, ${close.map((g) => pct(groups[g].score)).join(' vs ')}` : `${close[0]}, ${pct(top)}${rest.length ? ` (${rest.join(', ')})` : ''}`;
  }
  const perLevel: AisleRates = { storagesPerHour: rates(x.stored, e), retrievalsPerHour: rates(x.retrieved, e) };
  const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);
  // A banded shuttle's count is its levels' together.
  // (With several shuttles in a band, each one's own count, `own`.)
  const per = (c: number[], own?: number[]) => own ?? (b ? b.levels.map((l) => sum(l.map((v) => c[v]!))) : c);
  return {
    aisle: x.aisle,
    elapsed: e,
    margin,
    groups,
    limitedBy,
    text,
    perLevel,
    // Each shuttle's rate is its band's levels' together (its own level's, without bands).
    perShuttle: { storagesPerHour: rates(per(x.stored, b?.byShuttle?.[0]), e), retrievalsPerHour: rates(per(x.retrieved, b?.byShuttle?.[1]), e), shuttles: x.shuttles.length },
    storagesPerHour: share(sum(x.stored) * 3600, e),
    retrievalsPerHour: share(sum(x.retrieved) * 3600, e),
    ...(x.passThrough && { passThrough: x.passThrough }),
    ...(b && { levelChanges: { count: b.changes, liftShare: share(sum(b.liftSeconds), e) } }),
  };
}
