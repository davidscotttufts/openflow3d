import { ring } from './rings.mjs';
for (const mp of ['first-come','alternate','priority']) { process.env.MP = mp;
  const bad = [];
  for (const s of [124,170]) { const { sim } = ring(s); let n=0,last=0; for (let t=1;t<=1500;t++){ sim.advanceTo(t); const c=sim.metrics.count('k.consumed'); if(c>n){n=c;last=t;} } bad.push([s,'out',n,'last out at',last]); }
  console.log(mp, JSON.stringify(bad)); }
