import fs from 'fs';
let src=fs.readFileSync(new URL('./fleet.mjs',import.meta.url),'utf8').replace("sim.on('warning',()=>{})","sim.on('warning',w=>console.log(sim.time.toFixed(0),w.message.slice(0,200)))").replace("for(let t=1;t<=T;t++){sim.run(1);","for(let t=1;t<=T;t++){sim.run(1);if(t%(globalThis.EV||60)===0&&t<=(globalThis.UP||1200))console.log(t,f.rescueBy,f.rescueIsLockup,Math.round(f.rescueUntil),f.vehicles.map(v=>v.index+(v.load?'L':'')+'@'+f.waypointIds[v.node]+'>'+v.route.map(i=>f.waypointIds[i]).join('.')).join(' | '));").replace(/if\(process[\s\S]*$/,'');
fs.writeFileSync(new URL('./_t.mjs',import.meta.url),src);
const {run}=await import('./_t.mjs');console.log(JSON.stringify(run(+process.argv[2],{fail:false,T:3600})));
