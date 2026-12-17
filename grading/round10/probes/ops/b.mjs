import * as O from '../dist/operations/index.js';
import { Simulation } from '../dist/core/simulation.js';
import {readFileSync} from 'node:fs';
const J=f=>JSON.parse(readFileSync('examples/operations/'+f+'.json'));
const sc=J('ship-waves');
for(const pal of [0,6]){const ops=J('ship-waves-operations');
 if(pal) for(const d of Object.values(ops.docks)){d.staging.pallets={orders:pal};delete d.staging.pitch;for(const a of d.appointments){a.loads=20}}
 const sim=new Simulation({seed:7});const site=O.buildOperations(sim,sc,ops);const links=O.recordLinks(sim,{shipping:site.shipping});sim.run(28800);
 const plan=site.shipping[0];
 let bad=0,tot=0;
 for(const a of site.doors.flatMap(d=>d.visits)){const t=links.related({truck:a.id});const on=plan.records.filter(r=>r.truck===a.id&&r.loaded);
  console.log(pal,a.id,'orders loaded',on.length,'order loads linked',t.loads.filter(l=>l.kind!=='pallet').length,'pallets',t.loads.filter(l=>l.kind==='pallet').map(l=>l.carries.length).join(','));
  for(const r of on){tot++;const rel=links.related({order:O.orderKey(r.order)});if(pal&&!rel.loads.some(l=>l.kind==='pallet'))bad++;}}
 console.log('orders whose pallet is not found',bad,'of',tot);
}
