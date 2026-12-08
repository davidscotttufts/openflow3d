# openflow3d starter

A conveyor line with three pick stations, in 3D. Open it in the browser with nothing to install:

[Open in StackBlitz](https://stackblitz.com/github/davidscotttufts/openflow3d/tree/main/examples/starter?file=src/main.ts)

Or locally: `npm install && npm run dev`.

Things to try in `src/main.ts`: add a fourth station, make arrivals faster
(`rng.exp(5)`), or slow the stations down, and watch the bottleneck callout move.
