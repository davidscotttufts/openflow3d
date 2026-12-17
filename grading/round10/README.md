# Round 10 grading notes

Not meant to be merged. The reports of the independent graders of main at 7e9015a, with the scripts behind them, kept so that the open findings can be picked up on any machine. The open items are in TODO.md on main.

To run a script of `probes/<area>`: in a checkout of 7e9015a with `npm ci` and `npm run build`, copy that folder to `_grade/` in the checkout's root and run it from the root, for example `node _grade/rings.mjs 200 290 900`. Saved paths that were on one machine read `<scratch>` or `<dev>`; replace them. Output folders, copies of old releases and large files of the graders were left out, so a few comparison scripts (those ending in `8`, `-fix`) need their build made again.

- `brief.md`: the rules every grader follows.
- `tools/golden.mts <checkout>` and `tools/ops.mjs <checkout>` print the bundled examples' results; compare with `g-182.txt` and `o-182.txt` (main after #182) to see whether a change moves them.
