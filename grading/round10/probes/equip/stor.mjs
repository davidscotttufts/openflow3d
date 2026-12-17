import { Simulation, StorageAisle, Sink, Source, Track, failures } from '../dist/core/index.js';
const rnd=(s)=>{let x=(s+1)*2654435761>>>0;return()=>{x^=x<<13;x>>>=0;x^=x>>>17;x^=x<<5;x>>>=0;return x/4294967296}};
function run(seed,listen){const r=rnd(seed);const sim=new Simulation({seed});sim.on('warning',()=>{});
 const acts=[];if(listen)sim.on('activity',a=>acts.push(a));
 let consumed=new Set(),dup=0;const s=new Sink(sim,{id:'out',onConsume:l=>{if(consumed.has(l.id))dup++;consumed.add(l.id)}});
 const depth=r()<.6?2:1,levels=1+Math.floor(r()*4),bays=2+Math.floor(r()*5),lifts=r()<.5?2:1;
 const a=new StorageAisle(sim,{id:'a',position:{x:0,y:0,z:0},levels,bays,depth,lifts,liftLoads:1+Math.floor(r()*3),bufferCapacity:1+Math.floor(r()*3),queueCapacity:1+Math.floor(r()*4),output:s});
 const init=a.fill(Math.floor(a.slotCount*r())).length;
 const src=new Source(sim,{id:'src',output:a,interval:(q,g)=>g.exp(8)});
 const fl=failures(sim);const lim=4000;
 const targets=[];for(let l=0;l<levels;l++)targets.push(`a/shuttle/${l}`);for(let l=0;l<lifts;l++)targets.push(`a/lift/${l}`);
 const hs=targets.map(t=>fl.random(t,{mtbf:{exp:300},mttr:{exp:60}}));
 let held=new Set();let req=0,bad='';
 for(let t=0;t<lim;t+=5){sim.run(5);
  if(r()<.5){const l=a.retrieveWhere(()=>true);if(l){req++;if(held.has(l))bad='held retrieved'}}
  if(r()<.1){const av=a.available();if(av.length){const l=av[Math.floor(r()*av.length)];a.hold(l,'x');held.add(l)}}
  // each load in one place
  const ids=new Map();for(const l of sim.loads.values?.()??sim.loads){const sp=a.locate(l);if(sp?.at==='slot'){if(ids.has(sp.slot))bad='two in a slot';ids.set(sp.slot,l)}}
  if(a.freePlaces<0)bad='neg free';
 }
 hs.forEach(h=>h.stop());src.stop();sim.run(4000);
 const inS=[...(sim.loads.values?.()??sim.loads)].length;const cre=init+src.count;
 const left=[...a.requested].length; let badAct=0; for(const x of acts)if(x.ended===undefined||x.reached<x.began||x.lifted<x.reached||x.delivered<x.lifted||x.ended<x.delivered)badAct++;
 if(cre!==consumed.size+inS||dup||bad||consumed.size!==req||badAct)console.log(JSON.stringify({seed,depth,levels,bays,lifts,cre,out:consumed.size,req,inS,left,dup,bad,badAct,cap:a.slotCount,free:a.freePlaces,walled:sim.metrics.count('a.relocationBlocked')}));
 return sim.metrics.snapshot();
}
for(let s=0;s<120;s++){const A=run(s,false),B=run(s,true);if(JSON.stringify(A)!==JSON.stringify(B))console.log('listener changed result',s)}
console.log('ok');
