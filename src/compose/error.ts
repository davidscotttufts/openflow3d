/** One problem with a compose file, a fragment or the scenario they make. */
export interface ComposeIssue {
  /** Where, like "fragments.cell.use[0].fragment" or "connect[1]". */
  path: string;
  message: string;
}

/** Thrown by `composeScenario` with every problem found. */
export class ComposeError extends Error {
  constructor(readonly issues: ComposeIssue[]) {
    super(`Cannot compose the site:\n${issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
    this.name = 'ComposeError';
  }
}
