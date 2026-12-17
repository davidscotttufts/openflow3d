import { Path, Simulation, Sink, Source, vec3, loadOverlaps, failures } from '../dist/core/index.js';
const V=(x,z)=>vec3(x,0.8,z), L=(a,b)=>Path.line(V(...a),V(...b));
for (const [l,w] of [[.6,.4],[.6,.6],[.4,.6],[.6,.8]]) for (const down of [false,true]) { const sim=new Simulation({seed:1}); sim.on('warning',()=>{}); const k=new Sink(sim,{id:'k'}),q=new Sink(sim,{id:'q'});
 const i=sim.track({id:'in',path:L([0,0],[8,0]),speed:1}),s=sim.track({id:'spur',path:L([8,0],[8,6]),speed:.3}).connect(q),m=sim.track({id:'m',path:L([8,0],[16,0]),speed:3}).connect(k); i.connect(m,s);
 new Source(sim,{id:'a',output:i,interval:1.2,make:(n)=>({length:l,width:w,height:.3,dest:'k'})}); if(down) failures(sim).schedule('m',60,60);
 let n=0,f;for(let t=0.1;t<=180;t+=0.1){sim.advanceTo(t);const o=loadOverlaps(sim);if(o.length){n++;f??=[t.toFixed(1),...o[0].map(i=>{const l=sim.getLoad(+i);return `${l.holder.id}@${l.s.toFixed(2)}`})];}}
 console.log(`${l}x${w}`,down?'m down 60-120 s':'all up','overlapping samples',n,'of 1800',JSON.stringify(f),'sent to q',sim.metrics.count('q.consumed')); }
