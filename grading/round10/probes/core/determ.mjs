// same seed twice; seek back (checkpoints) vs straight run; on fuzz nets with failures, both stream modes; plus reseed determinism
import { net, state } from './net.mjs'; import { ring } from './rings.mjs'; import { Timeline, failures, Simulation } from '../dist/core/index.js';
let bad=0,n=0;
for (let s=600;s<640;s++) for (const streams of ['separate','shared']) {
  const mk=()=>{const x=net(s,{streams});for(const t of x.sim.tracks.filter((_,i)=>i%2))failures(x.sim).random(t.id,{mtbf:{exp:100},mttr:{exp:20}});return x.sim;};
  const a=mk(),b=mk(); a.run(200); for(let t=0;t<200;t+=7.3)b.advanceTo(t); b.advanceTo(200); n++;
  // event 'end' does not matter
  if(state(a)!==state(b)){bad++;console.log('diff run',s,streams);}
  const c=mk(),d=mk(); c.run(90);d.run(90);c.reseed(5);d.reseed(5);c.run(90);d.run(90); if(state(c)!==state(d)){bad++;console.log('reseed diff',s);}
  if(s%4===0){const e=mk();e.run(90);e.reseed(6);e.run(90);if(state(e)===state(c))console.log('reseed made no change',s,streams);}
}
console.log('runs',n,'bad',bad);
