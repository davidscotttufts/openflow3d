import { Simulation, Timeline, StorageAisle, Sink, Source, Track, Path, TruckDock, Station, Crew, Depalletizer, Palletizer, Buffer, VerticalLift, Fleet, LoopSorter, failures } from '../dist/core/index.js';
const rnd=(s)=>{let x=(s+1)*2654435761>>>0;return()=>{x^=x<<13;x>>>=0;x^=x>>>17;x^=x<<5;x>>>=0;return x/4294967296}};
export function build(seed,fail=true){return(simIn)=>{const r=rnd(seed);const sim=simIn??new Simulation({seed});sim.on('warning',()=>{});
 const P=(x,z=0,y=0)=>({x,y,z});
 const st={seed,out:0,ids:new Set(),dup:0,cases:0};
 const eat=l=>{if(st.ids.has(l.id))st.dup++;st.ids.add(l.id);st.out++;if(l.data.cases)st.cases+=l.data.cases.length;else st.cases++};
 const outDock=new TruckDock(sim,{id:'do',position:P(60),mode:'outbound',interval:200+r()*400,capacity:2+Math.floor(r()*8),maxDwell:300+r()*600,maneuverTime:r()*40});
 const fl=new Fleet(sim,{id:'f',vehicles:1+Math.floor(r()*3),waypoints:{a:P(40),b:P(50),c:P(50,5),d:P(40,5),e:P(45,5)},lanes:[['a','b'],['b','c'],['c','e'],['e','d'],['d','a']]});
 fl.addDropoff({id:'fd',at:'b',output:outDock});const pk=fl.addPickup({id:'fp',at:'a'});
 const pal=new Palletizer(sim,{id:'pal',position:P(35),perLayer:1+Math.floor(r()*4),layers:1+Math.floor(r()*3),cycleTime:r()*4,output:pk});
 st.size=pal.size;const buf=new Buffer(sim,{id:'buf',output:pal,capacity:5,position:P(30,3),pitch:.7});
 const crew=new Crew(sim,{id:'crew',home:P(25,5),size:1+Math.floor(r()*2),breaks:{after:400,length:60},returnHome:r()<.5});
 const stn=new Station(sim,{id:'stn',position:P(28),capacity:1+Math.floor(r()*3),processTime:(l,s)=>s.stream('pt').exp(3),output:buf,crew});
 const lift=new VerticalLift(sim,{id:'lift',position:P(25),levels:[0,3],carriage:{loads:1+Math.floor(r()*3)},output:k=>k===1?stn:null});
 const depa=new Depalletizer(sim,{id:'dep',position:P(20),cycleTime:r()*4,cases:1+Math.floor(r()*8),output:lift.inlet(0)});
 const inDock=new TruckDock(sim,{id:'di',position:P(0),mode:'inbound',interval:300+r()*300,capacity:1+Math.floor(r()*12),handlingTime:r()*20,output:depa,maneuverTime:r()*40});
 const src=0;
 if(fail){const F=failures(sim);for(const t of ['do','f','f/vehicle/0','pal','stn','lift','dep','di','buf'])if(r()<.6)try{F.random(t,{mtbf:{exp:250},mttr:{exp:50}})}catch(e){if(!st.err)st.err=t+e.message}}
 st.sim=sim;sim.__st=st;return sim;}}
function total(sim){const m=sim.metrics;let onFloor=0;return m.snapshot()}
let nBad=0;
for(let s=0;s<+process.argv[2];s++){
 const a=build(s)();a.run(7200);const b=build(s)();for(let i=0;i<7200;i+=90)b.run(90);
 const sa=JSON.stringify(a.metrics.snapshot()),sb=JSON.stringify(b.metrics.snapshot());
 const c=new Simulation({seed:s});c.on('activity',()=>{});build(s)(c);c.run(7200);const sc=JSON.stringify(c.metrics.snapshot());
 // cases: unstacked = in lift/stn/buf/pal stack + palletized*size
 const n=x=>a.metrics.count(x);const size=a.__st.size;
 let cs=0,ps=0,bad='';const loads=[...(a.loads.values?.()??a.loads)];
 for(const l of loads){if(!l.holder)bad+='noholder ';if(l.kind==='case')cs++;else if(Array.isArray(l.data.cases))ps++;}
 const made=n('dep.cases'),pals=n('pal.pallets');
 if(made!==cs+pals*size)bad+=`cases ${made} vs ${cs}+${pals}*${size} `;
 if(sa!==sb)bad+='chunk ';if(sa!==sc)bad+='listener ';if(a.__st.err)bad+=a.__st.err;
 const ship=n('do.loads');const tr=loads.filter(l=>l.holder?.id==='do').length;
 if(pals<ship)bad+='ship ';
 if(bad){nBad++;console.log(s,bad)}
 if(s<3)console.log(s,made,pals,ship,n('do.trucks'),n('di.trucks'));
}
console.log('bad',nBad);
