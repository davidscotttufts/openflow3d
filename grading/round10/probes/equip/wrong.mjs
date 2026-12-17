import { Simulation, VerticalLift, Fleet, Sink, Source, Station, Track, Path, failures } from '../dist/core/index.js';
const P=(x,z=0,y=0)=>({x,y,z});
function go(kind){const sim=new Simulation({seed:1});const w=[];sim.on('warning',x=>w.push(x.message));const got={A:0,B:0};
 const sA=new Sink(sim,{id:'A',onConsume:l=>got.A++}),sB=new Sink(sim,{id:'B',onConsume:()=>got.B++});
 const tA=new Station(sim,{id:'checkA',position:P(9),processTime:1,output:sA}),tB=new Station(sim,{id:'checkB',position:P(9,5),processTime:1,output:sB});
 let inp;
 if(kind==='lift'){const l=new VerticalLift(sim,{id:'l',position:P(0),levels:[0,3,6],output:k=>[null,tA,tB][k]});inp=l.inlet(0);}
 if(kind==='fleet'){const f=new Fleet(sim,{id:'f',vehicles:1,waypoints:{h:P(0,5),p:P(0),a:P(5),b:P(5,5)},lanes:[['h','p'],['p','a'],['a','b'],['b','h']]});f.addDropoff({id:'da',at:'a',output:tA});f.addDropoff({id:'db',at:'b',output:tB});inp=f.addPickup({id:'p1',at:'p'});}
 if(kind==='track'){const t=new Track(sim,{id:'t',path:Path.line(P(0),P(5))});t.connect(tA);t.connect(tB);inp=t;}
 new Source(sim,{id:'s',output:inp,interval:30,limit:10,make:()=>({dest:'B'})});
 failures(sim).schedule('checkB',60,120);
 sim.run(1200);console.log(kind,'all 10 loads are for B; delivered',got,'warnings',w,'route.unreachable',sim.metrics.count('route.unreachable'));}
go('lift');go('fleet');go('track');
