# Sizing a line without a simulation team

`openflow3d size` answers the first question most automation projects start with: **how many stations do
I need?** You give two figures you already know. It gives back an answer in sentences, the model behind it,
and the [proof](proof.md) of that model's figures.

```sh
openflow3d size --demand 300 --process 40 --page line.html -o line.json --proof line.proof.json
```

```text
You need 5 stations for 300 units an hour at 40 s each.
With 5, the line finishes 306.7 units an hour and the busiest station works 76% of the time.
Arithmetic alone says 4; the simulation needs 1 more, because work does not arrive evenly: on seed 2 the
busiest station is busy 92.22% of the time, above the 85% allowed with 4.
One station down leaves 4, which does not take the demand: plan cover for breaks and absences.
The model's checks passed with caveats: arrivals turned away.
This sizes the stations only. It assumes units are shared evenly between stations, and it does not model
shifts, breakdowns or what happens upstream and downstream.

    4 stations     304.4 units/h  busiest  91%  ✗ on seed 2 the busiest station is busy 92.22% of the time, above the 85% allowed
    5 stations     306.7 units/h  busiest  76%  ✓
```

- `--demand`: units arriving per hour in the busiest hour.
- `--process`: seconds of work per unit at a station.
- `--page`: one self-contained page showing the line running, with its evidence. Send the file or host it.

A brief file takes a distribution for the process time and the other settings:

```json
{ "demandPerHour": 400, "processTime": { "triangular": [25, 40, 70] }, "maxUtilisation": 0.8, "hours": 4 }
```

```sh
openflow3d size brief.json --page line.html
```

## How it decides

It starts at the fewest stations the arithmetic allows (demand × process time ÷ the busy share allowed,
85% by default) and adds one at a time. A station count is accepted when a simulated line takes the demand
on every seed (1, 2 and 3 by default): at most 1% of arrivals are turned away at the infeed (two units
arriving in the same instant can't both step onto the belt), no backlog keeps growing, and no station is
busier than allowed. One seed over the busy limit is enough to add a station. The line must also deliver
at least 97% of the demand over the seeds, unless the shortfall is within three times the Poisson error of
the count: at 1 or 2 units an hour, a couple of arrivals more or less is chance, not a limit. The table of station counts tried
shows the busiest station's share as the mean over the seeds, so a count can be refused with a mean
below the limit; its reason names the seed. The arithmetic is often one or two stations short, because work does not arrive evenly and
queues take up the difference.

The model is a belt with one spur per station. Each unit is sent to a station at random, so the stations
share the work evenly.

## What it does not tell you

This sizes the stations only. It does not model shifts, breaks, breakdowns, replenishment, or what happens
upstream and downstream. Use the answer to open a conversation with an integrator, not to close one. When
you have a layout, [import it](import.md) and [prove](proof.md) that.

In code it is `sizeLine(brief)` from `openflow3d/ai`; the MCP tool is `size_line`.
