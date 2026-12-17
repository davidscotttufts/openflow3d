import { Path, Simulation, Sink, Source, Station, vec3, loadOverlaps, failures } from '../dist/core/index.js';
const V=(x,z)=>vec3(x,0.8,z), L=(a,b)=>Path.line(V(...a),V(...b));
const run=(name,sim,T=300)=>{let n=0,first;for(let t=0.5;t<=T;t+=0.5){sim.advanceTo(t);const o=loadOverlaps(sim,0.01);if(o.length){n++;first??=[t,...o[0].map(i=>{const l=sim.getLoad(+i);return `${l.holder.id}@${l.s.toFixed(2)}`})];}}console.log(name,'samples with overlap',n,'of',T*2,JSON.stringify(first),'warnings',sim.warnings.length)};
// four-way: main m1->m2, spur out at z+, infeed from z- at the same point; 0.6x0.4 totes
for (const both of [false,true]) { const sim=new Simulation({seed:1}); sim.on('warning',()=>{}); const k=new Sink(sim,{id:'k'}),q=new Sink(sim,{id:'q'});
 const m1=sim.track({id:'m1',path:L([0,0],[8,0])}),m2=sim.track({id:'m2',path:L([8,0],[16,0])}).connect(k),s=sim.track({id:'spur',path:L([8,0],[8,6])}).connect(q),f=sim.track({id:'infeed',path:L([8,-6],[8,0])});
 m1.connect(m2,s); both?f.connect(m2,s):f.connect(m2);
 const mk=(a)=>{let i=0;return()=>({length:.6,width:.4,height:.3,dest:a[i++%a.length]})};
 new Source(sim,{id:'a',output:m1,interval:1,make:mk(['k','q'])}); new Source(sim,{id:'b',output:f,interval:1.5,make:mk(both?['k','q']:['k'])}); run('four-way, infeed connects to both='+both,sim); }
// divert, wide loads, way down
for (const down of [false,true]) { const sim=new Simulation({seed:1}); sim.on('warning',()=>{}); const k=new Sink(sim,{id:'k'}),q=new Sink(sim,{id:'q'});
 const i=sim.track({id:'in',path:L([0,0],[8,0])}),s=sim.track({id:'spur',path:L([8,0],[8,6])}).connect(q),m=sim.track({id:'m',path:L([8,0],[16,0])}).connect(k); i.connect(s,m);
 new Source(sim,{id:'a',output:i,interval:.3,make:()=>({length:.4,width:.8,height:.3,dest:'k'})}); if(down) failures(sim).schedule('m',60,60); run('divert 0.4x0.6, m down 60-120 s='+down,sim,180); }
// short belt
for (const len of [1,1.3]) { const sim=new Simulation({seed:1}); sim.on('warning',()=>{}); const st=new Station(sim,{id:'st',position:V(9.2+len,0),processTime:6,output:new Sink(sim,{id:'k'})});
 const a=sim.track({id:'a',path:L([0,0],[5,0])}),b=sim.track({id:'b',path:L([5,0],[5+len,0])}),c=sim.track({id:'c',path:L([5+len,0],[8+len,0])}).connect(st); a.connect(b);b.connect(c);
 new Source(sim,{id:'s',output:a,interval:3,make:()=>({length:1.2,width:.8,height:.3})}); run('1.2 m loads, middle belt '+len+' m',sim); }
