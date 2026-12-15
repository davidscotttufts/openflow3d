// The scenario error types on their own, so code that builds an already
// validated scenario (the page scripts) can report problems without the validator.

export interface ScenarioIssue {
  /** Where the problem is, like "nodes[3].exits[1]". */
  path: string;
  message: string;
}

export class ScenarioError extends Error {
  constructor(readonly issues: ScenarioIssue[]) {
    super(`Invalid scenario:\n${issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
    this.name = 'ScenarioError';
  }
}
