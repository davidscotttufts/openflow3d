# Round 10 grading brief (openflow3d, main at 7e9015a)

You are an independent, skeptical grader. You have not seen the fixes and nobody will tell you what to expect. Grade the code as it is.

## Rules
- Work only inside the worktree you were given (a detached copy with node_modules and a built dist/). Never touch ~/dev/openflow3d or any other directory except your own new subfolder for scripts and notes inside the worktree, named `_grade/`.
- No commits, pushes, stashes, PRs, installs, network calls or paid API calls. Don't message other sessions.
- This Mac is shared. Run one process at a time, prefix with `nice -n 15`, at most one vitest worker (`--maxWorkers=1`), only the test files you need. Never run the full test suite, and never use scripts/heavy.sh. Stop any process you start; kill only your own by PID.
- Break-the-code checks: edit one src file, run the test that should notice, see it fail (or not), then restore with `git checkout -- <file>` and confirm `git diff` is empty. Rebuild dist with `npx tsc -p tsconfig.build.json` if a test needs dist.
- At the end leave `git status` clean except `_grade/`.

## Grading
Split your area into features (usually 5 to 12). Give each a grade A to F.
- A: does what the docs say, correct on edge cases you tried, helpful errors, documented, and a deliberate break of its key logic is caught by an existing test. You must have done that break yourself to give an A.
- B: works, with minor gaps. C: a real bug a user would meet, or docs that are wrong. D/F: broken or misleading results.
Look for wrong results first: conservation, determinism (same seed twice, seek vs straight run), boundary values, bad input, interaction between features, docs figures and code samples that don't hold. Try your own random/adversarial cases, not just the repo's tests.
Report only what you reproduced. For each finding give: severity (bug / gap / nit), file:line, the exact script or command and its output, what should happen, and a suggested fix. If you suspected something and it was fine, don't list it. Don't invent findings to look thorough: "no bugs found" is a good answer when true.
Say plainly what you did not check.

## Output
Return a table (feature, grade, one-line evidence, the break you made and which test caught it), then the findings most severe first, then what you didn't check. Under 1,200 words.
