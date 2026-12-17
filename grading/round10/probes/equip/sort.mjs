import { Simulation, LoopSorter, Sink, Source, Path, Buffer, failures } from '../dist/core/index.js';
const rnd=(s)=>{let x=(s+1)*2654435761>>>0;return()=>{x^=x<<13;x>>>=0;x^=x>>>17;x^=x<<5;x>>>=0;return x/4294967296}};
let nb=0;for(let s=0;s<120;s++){const r=rnd(s);const sim=new Simulation({seed:s});sim.on('warning',()=>{});const acts=[];if(s%2)sim.on('activity',a=>acts.push(a));
 const L=5+r()*15;const path=Path.from({x:0,y:0,z:0}).straight(L).arc(2,180).straight(L).arc(2,180).build();
 const so=new LoopSorter(sim,{id:'so',path,speed:.5+r()*3,pitch:.6+r(),maxLaps:1+Math.floor(r()*3)});
 const ids=new Map();let dup=0,wrong=0;const nc=1+Math.floor(r()*4);
 for(let k=0;k<nc;k++){const snk=new Sink(sim,{id:'s'+k,onConsume:l=>{if(ids.has(l.id))dup++;ids.set(l.id,1);if(l.dest!=='s'+k)wrong++}});
  so.addChute({at:r()*(so.length-.01),node:new Buffer(sim,{id:'b'+k,output:snk,capacity:2})});}
 const rej=r()<.6;if(rej)so.addChute({at:r()*(so.length-.01),node:new Sink(sim,{id:'rej',onConsume:l=>{if(ids.has(l.id))dup++;ids.set(l.id,1)}}),reject:true});
 const srcs=[];for(let k=0;k<2;k++)srcs.push(new Source(sim,{id:'q'+k,output:so.addInduct({id:'i'+k,at:r()*(so.length-.01),capacity:2}),interval:(q,g)=>g.exp(1.5),make:(q,i,g)=>({dest:'s'+g.int(0,nc-1)})}));
 const F=failures(sim);const hs=[F.random('so',{mtbf:{exp:300},mttr:{exp:20}})];for(let k=0;k<nc;k++)hs.push(F.random('so/chute/'+k,{mtbf:{exp:150},mttr:{exp:60}}));
 sim.run(1500);hs.forEach(h=>h.stop());srcs.forEach(x=>x.stop());sim.run(1500);
 const made=srcs.reduce((a,b)=>a+b.count,0);const inS=[...(sim.loads.values?.()??sim.loads)].length;const m=n=>sim.metrics.count(n);
 if(made!==ids.size+inS||dup||wrong||inS||m('so.inducted')!==m('so.sorted')+m('so.rejected')||acts.some(a=>a.ended===undefined)){nb++;console.log(s,{made,out:ids.size,inS,dup,wrong,ind:m('so.inducted'),so:m('so.sorted'),rj:m('so.rejected')})}}
console.log('bad',nb);
