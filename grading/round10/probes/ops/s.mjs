import * as O from '../dist/operations/index.js';
console.warn=()=>{};
const sc={version:1,seed:3,duration:9000,nodes:[{type:'dock',id:'d',position:[0,0,0],mode:'inbound',interval:3600,output:'k',maneuverTime:60,handlingTime:10,capacity:10},{type:'sink',id:'k'}]};
const ops={operations:1,docks:{d:{appointments:[{id:'A',at:600,late:{uniform:[0,2000]},noShow:0.2,loads:5,leaveBy:2000}]}}};
const seeds=Array.from({length:600},(_,i)=>i+1);
const exp=0.2/(0.2+0.8*0.8);const f=O.forecastTrucks(sc,ops,{now:1000,arrivals:[],seeds}).trucks[0];
// late: comes after 2000-110=1890 : uniform on (1000,2600): P=(2600-1890)/1600*(1-exp)
console.log('never',f.missing.share,'expect',exp.toFixed(3),'late',f.late.share,'expect',((710/1600)*(1-exp)).toFixed(3),'median leave',f.leaves.middle,'expect',1800+110);
for(const seed of [1,2,3,4,5,6,7,8]){const g=O.forecastTrucks(sc,ops,{now:1000,seed,seeds}).trucks[0];console.log(seed,g.now,g.missing.share,g.late.share)}
// no-show share over seeds & lateness mean
let no=0,l=0,n=0;for(let s=1;s<=600;s++){const v=O.runOperations(sc,ops,{seed:s}).built.doors[0].visits[0];if(v.noShow)no++;else{l+=v.arrived-600;n++}}console.log('noshow',no/600,'mean late',l/n,'(1000)');
// activities unload rows at a both door
const b={version:1,seed:1,duration:9000,nodes:[...sc.nodes,{type:'source',id:'s',interval:30,output:'b'},{type:'track',id:'b',path:{start:[10,0.5,0],heading:180,segments:[{straight:9}]},exits:['d']}]};
const bo={operations:1,docks:{d:{mode:'both',staging:{capacity:20},appointments:[{id:'A',at:1000,loads:5,takes:4,leaveBy:1150}]}}};
const r=O.runOperations(b,bo,{activities:true});console.log('unload rows',r.built.activities.rows({work:'unload'}).length);const w=O.whyLate(b,bo,{fixes:false});console.log(JSON.stringify(w.chain[0].steps.find(s=>s.step==='unload')));
// yard with service: capacity/doors, leaveBy ordering hand check
const y={version:1,seed:1,duration:9000,nodes:[sc.nodes[0],{...sc.nodes[0],id:'e',position:[0,0,8]},sc.nodes[1]]};
const yo={operations:1,yards:[{id:'y',doors:['d','e'],serve:'leaveBy',doorChoice:'idle',appointments:[{id:'1',at:0,loads:10},{id:'2',at:0,loads:5},{id:'3',at:10,loads:5,leaveBy:900},{id:'4',at:20,loads:5,leaveBy:800},{id:'5',at:30,loads:5,doors:['d'],leaveBy:100}]}]};
const q=O.runOperations(y,yo);console.log(q.built.yards[0].visits.map(v=>[v.id,v.door,v.called.toFixed(0),v.left.toFixed(0)].join(':')).join(' '),q.sim.metrics.stat('y.wait').mean,q.sim.metrics.count('y.leftLate'));
