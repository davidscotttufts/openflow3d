import { Simulation, VerticalLift, Sink, Source, Buffer, Workstation, failures } from '../dist/core/index.js';
const rnd=(s)=>{let x=(s+1)*2654435761>>>0;return()=>{x^=x<<13;x>>>=0;x^=x>>>17;x^=x<<5;x>>>=0;return x/4294967296}};
let nb=0;for(let s=0;s<120;s++){const r=rnd(s);const run=(listen)=>{const r=rnd(s);const sim=new Simulation({seed:s});sim.on('warning',()=>{});const acts=[];if(listen)sim.on('activity',a=>acts.push(a));
 const n=2+Math.floor(r()*4);const ids=new Map();let dup=0,wrong=0;
 const sinks=Array.from({length:n},(_,k)=>new Sink(sim,{id:'s'+k,onConsume:l=>{if(ids.has(l.id))dup++;ids.set(l.id,1);if(l.dest!=='s'+k)wrong++}}));
 const li=new VerticalLift(sim,{id:'l',position:{x:0,y:0,z:0},levels:Array.from({length:n},(_,k)=>k*3),carriage:{loads:1+Math.floor(r()*3)},queueCapacity:1+Math.floor(r()*3),output:k=>new Buffer(sim,{id:'b'+k,output:sinks[k],capacity:1})});
 const srcs=Array.from({length:n},(_,k)=>new Source(sim,{id:'q'+k,output:li.inlet(k),interval:(q,g)=>g.exp(20),make:(q,i,g)=>({dest:'s'+g.int(0,n-1)})}));
 const F=failures(sim);const hs=[F.random('l',{mtbf:{exp:200},mttr:{exp:30}})];for(let k=0;k<n;k++)hs.push(F.random('b'+k,{mtbf:{exp:200},mttr:{exp:30}}));
 sim.run(3000);hs.forEach(h=>h.stop());srcs.forEach(x=>x.stop());sim.run(2000);
 return{made:srcs.reduce((a,b)=>a+b.count,0),out:ids.size,dup,wrong,open:acts.filter(a=>a.ended===undefined).length,ord:acts.filter(a=>!a.dropped&&!(a.began<=a.reached&&a.reached<=a.lifted&&a.lifted<=a.delivered&&a.delivered<=a.ended)).length,nact:acts.filter(a=>!a.dropped).length,snap:JSON.stringify(sim.metrics.snapshot())}};
 const a=run(0),b=run(1);if(a.made!==a.out||a.dup||a.wrong||b.open||b.ord||b.nact!==b.out||a.snap!==b.snap){nb++;console.log(s,{...b,snap:0},a.made,a.out)}}
console.log('lift bad',nb);
nb=0;for(let s=0;s<150;s++){const r=rnd(s+1000);const sim=new Simulation({seed:s});sim.on('warning',()=>{});const acts=[];sim.on('activity',a=>acts.push(a));
 const K=2+Math.floor(r()*3);let want=0,got=0,orders=0,oin=0;
 const w=new Workstation(sim,{id:'w',position:{x:0,y:0,z:0},orderPorts:1+Math.floor(r()*3),sourcePorts:1+Math.floor(r()*2),pickTime:r()*3,holdSource:r()<.5,maxHold:20,orderOutput:new Sink(sim,{id:'os',onConsume:l=>{orders++;if(Object.values(l.data.need).some(v=>v>0))got=-1e9}}),sourceOutput:new Sink(sim,{id:'ss'})});
 const bo=new Buffer(sim,{id:'bo',output:w.orderPort}),bs=new Buffer(sim,{id:'bs',output:w.sourcePort,capacity:4,position:{x:0,y:0,z:9}});
 new Source(sim,{id:'o',output:bo,interval:(q,g)=>g.exp(30),limit:40,make:(q,i,g)=>{const need={};const m=g.int(1,K);for(let k=0;k<m;k++){const u=g.int(1,3);need['k'+k]=u;want+=u}oin++;return{dest:'w.order',data:{need}}}});
 new Source(sim,{id:'t',output:bs,interval:(q,g)=>g.exp(5),make:(q,i,g)=>({data:{sku:'k'+g.int(0,K-1)}})});
 failures(sim).random('w',{mtbf:{exp:200},mttr:{exp:20}});
 sim.run(6000);const p=sim.metrics.count('w.picks');if(p!==want||orders!==40||acts.some(a=>a.actor==='w'&&a.ended===undefined)){nb++;console.log(s,{p,want,orders,got})}}
console.log('ws bad',nb);
