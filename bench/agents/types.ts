import type { ScenarioSpec } from '../../src/core/index.js';
import type { Expectation } from './expect.js';

export type Category = 'conveyors' | 'stations' | 'crews' | 'fleets' | 'storage' | 'sorters' | 'failures' | 'demand' | 'docks';

export interface Task {
  id: string;
  category: Category;
  /** The plain-language request, as a user would write it. */
  prompt: string;
  /** Everything a correct scenario must satisfy (graded on GRADE_SEEDS). */
  expect: Expectation[];
  /** A scenario that meets the expectations: the mock provider's answer and a check on the task itself. Never shown to the model. */
  reference: ScenarioSpec;
}

/** How one attempt ended. */
export type Outcome = 'correct' | 'caught' | 'flagged' | 'silent';
