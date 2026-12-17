import { Simulation, StorageAisle, Station, Sink, PickRelease, OrderStream, vec3 } from '../dist/core/index.js';
for (const choice of ['rotate','first']) for (const where of [[0,1],[0,1,2,3],[0,2]]) {
 const sim=new Simulation({seed:1,dt:0.1}); sim.on('warning',()=>{}); const k=new Sink(sim,{id:'k'});
 const st=[0,1].map(i=>new Station(sim,{id:'s'+i,position:vec3(-10,0.8,5*i),capacity:20,processTime:1,output:k}));
 const got=[0,0,0,0];
 const aisles=[0,1,2,3].map(i=>{const a=new StorageAisle(sim,{id:'a'+i,position:vec3(0,0,i*5),levels:4,bays:40,lifts:1,output:st[0],onRetrieved:()=>got[i]++}); return a;});
 aisles.forEach((a,i)=>a.fill(250,()=>({data:{sku:where.includes(i)?'SKU-0001':'other'}})));
 const rel=new PickRelease(sim,{storage:aisles,stations:[st[0]],wip:20,aisleChoice:choice});
 new OrderStream(sim,{id:'o',rate:120,skus:{count:1},onOrder:(o)=>rel.add(o)});
 sim.run(7200); const left=aisles.map(a=>250-[...sim.loads].filter(l=>l.holder===a).length);
 console.log(choice,'SKU in aisles',where.join(','),'totes retrieved per aisle',left.join(' ')); }
