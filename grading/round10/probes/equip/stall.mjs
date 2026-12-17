import fs from 'fs';
let src=fs.readFileSync(new URL('./fleet.mjs',import.meta.url),'utf8').replace("if(consumed.size>last)","if(t-lastT===300&&globalThis.DBG){console.log('STALL',seed,f.traffic,t,'warn',sim.warnings.slice(-3));for(const v of f.vehicles)console.log(v.index,v.state,v.down,'node',f.waypointIds[v.node],'mov',v.moving,'route',v.route.map(i=>f.waypointIds[i]).join(),'load',v.load?.dest,'yield',v.yieldTo,'wr',v.waitRepair);console.log('pick',f.pickups.map(p=>[p.id,f.waypointIds[p.waypoint],p.waiting.length,p.claimed].join(':')).join(' '),'drop',f.dropoffs.map(p=>[p.id,f.waypointIds[p.waypoint]].join(':')).join(' '));console.log(lanes.map(l=>l.join('-')).join(' '))} if(consumed.size>last)").replace("'../dist","'../dist").replace(/if\(process[\s\S]*$/,'');
fs.writeFileSync(new URL('./_s.mjs',import.meta.url),src);
const {run}=await import('./_s.mjs');globalThis.DBG=1;
for(const s of process.argv.slice(2))run(+s);
