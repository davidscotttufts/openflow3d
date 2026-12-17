import { Simulation, OrderStream, RateProfile, Rng, failures, Sink, Source, Station, vec3 } from '../dist/core/index.js';
const sim=new Simulation({seed:1}); let calls=0,ran=0;
sim.atDrawn(()=>{calls++; return [calls===1?Infinity:50,()=>ran++];}); sim.run(10); sim.reseed(2); sim.run(100); console.log('Infinity first, then 50: draw calls',calls,'ran',ran);
for (const bad of [NaN,-5,-Infinity,'7']) { try { const s=new Simulation(); let r=null; s.atDrawn(()=>[bad,()=>{r=s.time}]); s.run(1); console.log('atDrawn',bad,'ran at',r);} catch(e){console.log('atDrawn',bad,e.message);} }
try { new Simulation().atDrawn(5) } catch(e){console.log(e.message)} try { new Simulation().atDrawn(()=>5) } catch(e){console.log(e.message)} try { new Simulation().atDrawn(()=>[5]) } catch(e){console.log(e.message)}
// order stream reseed: mean count conserved, distribution
let tot=0,tot2=0; for(let s=1;s<=300;s++){ const x=new Simulation({seed:s,dt:1}); let c=0; new OrderStream(x,{id:'o',rate:60,skus:{count:5},onOrder:()=>c++}); x.run(1800); const c1=c; x.reseed(1000+s); x.run(1800); tot+=c1;tot2+=c-c1;} console.log('orders/half hour before, after reseed',tot/300,tot2/300,'(30 expected)');
// cancel after reseed, inside own callback
{const s=new Simulation({seed:1});let r=0;const c=s.atDrawn(()=>[5+s.rng.next(),()=>r++]);s.reseed(3);c();s.run(20);console.log('cancelled after reseed ran',r);}
// reseed in a callback and at t=0
{const s=new Simulation({seed:1});const a=[];s.atDrawn(()=>[5+s.rng.next(),()=>a.push(s.time)]);s.at(5,()=>s.reseed(9));s.run(20);console.log('reseed in event',a);}
// profile wrap
const p=new RateProfile([[8,0],[12,100],[17,100],[18,0]]);const g=new Rng(3);const h=new Array(24).fill(0);let t=0;while(t<86400*200){t=p.next(t,g);h[Math.floor(t/3600)%24]++;}console.log('per hour over 200 days',h.map(x=>(x/200).toFixed(0)).join(' '));
for (const a of [[[8,50],[8,100]],[[0,1e-9]],[[0,0]],0]) console.log(JSON.stringify(a),new RateProfile(a).next(0,new Rng(1)));
