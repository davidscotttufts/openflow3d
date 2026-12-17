import * as O from '../dist/operations/index.js';
import { Simulation } from '../dist/core/simulation.js';
import {readFileSync} from 'node:fs';
const J=f=>JSON.parse(readFileSync('examples/operations/'+f+'.json'));
let s=12345;const R=()=>(s=(s*1103515245+12345)%2147483648)/2147483648;const I=(a,b)=>a+Math.floor(R()*(b-a+1));const P=p=>R()<p;
const pick=a=>a[I(0,a.length-1)];
let fails=0;const bad=(i,...m)=>{fails++;console.log('FAIL',i,...m)};
for(let i=0;i<60;i++){
 const sc=J('ship-waves'),ops=J('ship-waves-operations');
 sc.dt=pick([0.02,0.05,0.1,0.5]);sc.seed=I(1,1e6);sc.streams=pick(['shared','separate']);sc.duration=pick([14400,28800]);
 sc.nodes[0].size=I(1,7);
 const pal=P(.5)?I(2,8):0;
 for(const [d,x] of Object.entries(ops.docks)){x.staging.capacity=I(3,60);x.staging.loadTime=I(0,30);if(pal){x.staging.pallets={orders:pal};delete x.staging.pitch}
  const n=sc.nodes.find(k=>k.id===d);n.capacity=I(5,60);if(P(.3))n.maxDwell=I(300,4000);
  x.appointments.forEach(a=>{a.loads=I(1,n.capacity);a.noShow=P(.4)?R():0;a.late={uniform:[-I(0,1500),I(1,5000)]}});
  if(P(.4))x.closures=[{from:I(0,10000),to:I(10001,20000)}];}
 const p=ops.shipping[0];if(P(.3))delete p.waves;else p.waves={every:I(300,4000),ahead:I(300,9000)};p.hold=P(.3);
 ops.orders[0].rate=I(5,150);ops.pickAreas[0].route=pick(['serpentine','return','short']);ops.pickAreas[0].batch=I(1,5);
 const v=O.validateOperations(ops,sc);if(v.length){bad(i,JSON.stringify(v));continue}
 const go=()=>{const sim=new Simulation({seed:sc.seed,dt:sc.dt,streams:sc.streams});const b=O.buildOperations(sim,sc,ops);sim.run(sc.duration);return{sim,b}};
 const {sim,b}=go();const m=k=>sim.metrics.count(p.id+'.'+k);const pl=b.shipping[0];
 const rec=pl.records;const created=sim.metrics.count((ops.orders[0].id??'orders')+'.created');
 const o={created,orders:m('orders'),un:m('unplanned'),rec:rec.length,shipped:m('shipped'),strand:m('stranded'),late:m('late'),moved:m('moved')};
 if(o.orders!==created||o.orders!==o.un+o.rec)bad(i,'orders',JSON.stringify(o));
 if(rec.filter(r=>r.left!==undefined).length!==o.shipped)bad(i,'shipped',JSON.stringify(o));
 if(rec.filter(r=>r.truck===undefined).length!==o.strand)bad(i,'strand',JSON.stringify(o));
 if(rec.reduce((n,r)=>n+r.moved,0)!==o.moved)bad(i,'moved',JSON.stringify(o));
 if(rec.filter(r=>r.left>r.shipBy+1e-9).length!==o.late)bad(i,'late',JSON.stringify(o));
 for(const d of b.doors)for(const x of d.visits){const on=rec.filter(r=>r.truck===x.id&&r.loaded!==undefined);const a=d.booked.find(q=>q.id===x.id);
  if(!pal&&on.length!==x.loaded)bad(i,'truck loaded',x.id,on.length,x.loaded);
  if(x.loaded>a.loads)bad(i,'over loads',x.id,x.loaded,a.loads);
  if(pal&&on.length>x.loaded*pal)bad(i,'pal orders',x.id);
  if(p.hold&&x.left&&!sc.nodes.find(k=>k.id===d.id).maxDwell&&pl.leftBehind(x.id))bad(i,'hold left behind',x.id,pl.leftBehind(x.id));
  if(x.left&&x.left<x.leaveBy-1e-6&&x.loaded<a.loads&&!sc.nodes.find(k=>k.id===d.id).maxDwell){const later=rec.filter(r=>r.promised===x.id&&r.left!==x.left);if(later.length)bad(i,'early without',x.id,later.length,x.left,x.leaveBy)}
  if(!p.hold&&x.left&&x.left>Math.max(x.leaveBy,x.docked)+60)bad(i,'left long after leaveBy',x.id,x.left-Math.max(x.leaveBy,x.docked),JSON.stringify(p.waves));
  if(x.docked&&x.called<x.arrived)bad(i,'called before arrived');}
 for(const r of rec){const t=[r.placed,r.released,r.picked,r.staged,r.loaded,r.left].filter(x=>x!==undefined);for(let k=1;k<t.length;k++)if(t[k]<t[k-1]-1e-9)bad(i,'order of times',JSON.stringify(r))}
 const two=go();if(JSON.stringify(two.b.doors.map(d=>d.visits))!==JSON.stringify(b.doors.map(d=>d.visits)))bad(i,'determinism');
 if(i%10==0){const tl=O.operationsTimeline(sc,ops);tl.seek(9000);tl.seek(3000);tl.seek(sc.duration);const q=tl.context;if(JSON.stringify(q.doors.map(d=>d.visits))!==JSON.stringify(b.doors.map(d=>d.visits)))bad(i,'seek');
  const op=O.orderProgress(b);const tot=op.reduce((n,g)=>n+g.total,0);if(tot!==rec.length)bad(i,'progress',tot);
  console.log(i,JSON.stringify(o));}
}
console.log('fails',fails);
