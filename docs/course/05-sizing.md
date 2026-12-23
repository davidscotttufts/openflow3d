# Lesson 5: Sizing a line

**Goal:** answer "how many stations do I need?" from two figures, and know
what the answer leaves out.

`sizeLine` (`openflow3d size`, the assistant tool `size_line`) takes the demand
in the busiest hour and the seconds of work per unit. It starts from the
arithmetic (demand × process time ÷ the busy share allowed, 85% by default) and
adds stations until a simulated line takes the demand on every seed.

## How many stations for 300 units an hour at 40 s each?

```ts run
import { sizeLine } from 'openflow3d/ai';

const s = sizeLine({ demandPerHour: 300, processTime: 40 });
console.log(s.answer[0]); // You need 5 stations for 300 units an hour at 40 s each.
console.log(`arithmetic ${s.arithmetic}, simulation ${s.stations}`);
for (const t of s.trials) console.log(t.stations, t.meets ? 'meets the brief' : t.reason);
if (s.stations !== 5) throw new Error('expected 5 stations');
```

The arithmetic says 4 (300 × 40 s = 12,000 s of work an hour, 3.3 stations'
worth, 3.9 at 85%); the simulation needs one more, because work does not
arrive evenly and queues take up the difference. `s.scenario` is the line it
simulated and `s.proof` its [proof](06-proofs.md).

From the command line: `npx openflow3d size --demand 300 --process 40`.

## Exercise

Demand grows to 420 units an hour, still 40 s each. How many stations, and
how many does the arithmetic alone say?

<details>
<summary>Answer</summary>

**7 stations; the arithmetic alone says 6** (420 × 40 s = 16,800 s of work an
hour, 4.7 stations' worth, 5.5 at 85%, so 6). Check it:

```ts run
const grown = sizeLine({ demandPerHour: 420, processTime: 40 });
console.log(grown.arithmetic, grown.stations); // 6 7
if (grown.arithmetic !== 6 || grown.stations !== 7) throw new Error('expected 6 by arithmetic, 7 simulated');
```

</details>

What sizing leaves out: shifts, breaks, breakdowns, replenishment and
everything upstream and downstream. Use it to open a conversation, then model
the layout. Read more: [sizing a line](../sizing.md), [capacity sweeps](../capacity.md).

Next: [Lesson 6: Proofs](06-proofs.md)
