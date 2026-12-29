// The scenario error types on their own, so code that builds an already
// validated scenario (the page scripts) can report problems without the validator.

export interface ScenarioIssue {
  /** Where the problem is, like "nodes[3].exits[1]". */
  path: string;
  message: string;
  /** A stable name for the kind of problem, for pages that say it in their own words (`validateOperations` gives one: docs/operations.md). */
  code?: string;
  /** The values the message names, by name, beside `code`. */
  params?: Record<string, string | number>;
}

export class ScenarioError extends Error {
  constructor(readonly issues: ScenarioIssue[]) {
    super(`Invalid scenario:\n${issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
    this.name = 'ScenarioError';
  }
}
