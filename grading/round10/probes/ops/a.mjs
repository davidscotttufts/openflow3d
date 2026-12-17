import * as O from '../dist/operations/index.js';
import { Simulation } from '../dist/core/simulation.js';
const ok=(n,c,x='')=>console.log(c?'ok  ':'FAIL',n,x);
// 1 hand calc inbound: at 600, maneuver 60, 20 loads * 30 -> left 1260
const sc={version:1,nodes:[{type:'dock',id:'door',position:[0,0,0],mode:'inbound',interval:3600,output:'stock'},{type:'sink',id:'stock'}]};
{const {built,sim}=O.runOperations(sc,{operations:1,docks:{door:{appointments:[{id:'n',at:600,loads:20,leaveBy:1200}]}}},{duration:3600});
console.log(built.doors[0].visits[0],sim.metrics.count('door.leftLate'));}
// 2 hold overlap
{const s={version:1,nodes:[{type:'aisle',id:'a',position:[0,0,0],bays:10,levels:2,fill:{share:0.9,skus:4},input:undefined}]};
 console.log(O.validateOperations({operations:1,stock:{a:{hold:[{reason:'x',share:1,until:100}]}}},s));}
// 3 pallets & links
const ship=(pal,extra={})=>({sc:{version:1,duration:7200,seed:3,nodes:[{type:'crew',id:'p',position:[0,0,-3],size:4},{type:'dock',id:'d',position:[20,0,0],mode:'outbound',interval:3600},{type:'track',id:'b',path:[[0,0,0],[18,0,0]],to:'d'}]},
 ops:{operations:1,docks:{d:{staging:{capacity:60,loadTime:12,...(pal&&{pallets:{orders:pal}})},appointments:[{id:'T1',at:2400,loads:10,leaveBy:3600},{id:'T2',at:5000,loads:10,leaveBy:6600}]}},
 pickAreas:[{id:'area',position:[-20,0,0],aisles:2,bays:5,crew:'p',output:'b',batch:2}],shipping:[{id:'s',doors:['d'],services:[{name:'x',lead:1200}]}],orders:[{area:'area',shipping:'s',rate:40,skus:{count:30},...extra}]}});
for(const pal of [0,4]){const {sc,ops}=ship(pal);const v=O.validateOperations(ops,sc);if(v.length){console.log(v);continue}
 const sim=new Simulation({seed:3});const site=O.buildOperations(sim,sc,ops);const links=O.recordLinks(sim,{shipping:site.shipping});sim.run(7200);
 const plan=site.shipping[0];const t1=links.related({truck:'T1'});const on=plan.records.filter(r=>r.truck==='T1');
 console.log('pal',pal,'orders on T1',on.length,'related loads',t1.loads.length,t1.loads.map(l=>l.kind+':'+l.carries.length).join(' '),'orders',t1.orders.length);
 if(pal){const r=on[1];const rel=links.related({order:O.orderKey(r.order)});console.log('order',O.orderKey(r.order),'trucks',rel.trucks.map(t=>t.id),'loads',rel.loads.map(l=>l.kind));}
 console.log(site.doors[0].visits, ['orders','unplanned','shipped','late','moved','stranded'].map(k=>k+'='+sim.metrics.count('s.'+k)).join(' '));
}
