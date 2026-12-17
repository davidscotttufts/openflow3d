import { readFileSync } from 'node:fs'; import { createHash } from 'node:crypto';
const root=process.argv[2]; const {runOperations,recordActivities,buildOperations}=await import(root+'/dist/operations/index.js');
const r=(f)=>JSON.parse(readFileSync(root+'/examples/operations/'+f,'utf8'));
for(const n of ['truck-yard','person-to-goods','ship-waves','forklift-crew']) for(const seed of [1,2,3]) for (const streams of ['shared','separate']){
 const {sim,built}=runOperations(r(n+'.json'),r(n+'-operations.json'),{seed,streams});
 const h=createHash('md5').update(JSON.stringify([built.kpis.map(k=>k.value(sim)),built.doors.map(d=>d.visits),built.yards.map(y=>y.visits),sim.loadsCreated,sim.rng.getState(),built.shipping.map(p=>p.records.map(x=>[x.truck,x.left,x.loaded]))])).digest('hex');
 console.log(n,seed,streams,h);}
