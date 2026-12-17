import { Simulation, Fleet, Sink, Source } from '../dx/core/index.js';
const rnd=s=>()=>((s=Math.imul(s^s>>>15,s|1),s^=s+Math.imul(s^s>>>7,s|61),((s^s>>>14)>>>0)/4294967296)+(s=(s+0x6D2B79F5)|0,0))%1;
function mk(seed){let a=seed*7919+13;const r=()=>{a=(a*1103515245+12345)%2147483648;return a/2147483648};for(let i=0;i<5;i++)r();return r}
function run(seed,traffic,mode,T){globalThis.MODE=mode;const r=mk(seed);const W=3+Math.floor(r()*4),H=2+Math.floor(r()*4);const wp={},lanes=[];const k=(i,j)=>`w${i}_${j}`;
 for(let i=0;i<W;i++)for(let j=0;j<H;j++){wp[k(i,j)]={x:i*4,y:0,z:j*4};if(i&&r()>.12)lanes.push([k(i-1,j),k(i,j)]);if(j&&r()>.12)lanes.push([k(i,j-1),k(i,j)]);}
 const P=1+Math.floor(r()*3),D=1+Math.floor(r()*2);const ps=[],ds=[];
 for(let p=0;p<P;p++){const j=Math.min(p,H-1);wp['p'+p]={x:-4,y:0,z:j*4+p*.01};lanes.push(['p'+p,k(0,j)]);ps.push('p'+p)}
 for(let d=0;d<D;d++){const j=Math.min(d,H-1);wp['d'+d]={x:W*4,y:0,z:j*4+d*.01};lanes.push(['d'+d,k(W-1,j)]);ds.push('d'+d)}
 const n=2+Math.floor(r()*Math.min(9,W*H*.55));
 const sim=new Simulation({seed});sim.on('warning',()=>{});let f;f=new Fleet(sim,{id:'f',waypoints:wp,lanes,vehicles:n,traffic});
 let cnt=0,last=0,gap=0;const s=new Sink(sim,{id:'s',onConsume:()=>{cnt++;gap=Math.max(gap,sim.time-last);last=sim.time}});ds.forEach(d=>f.addDropoff({id:'x'+d,at:d,output:s}));ps.forEach(p=>new Source(sim,{id:'s'+p,output:f.addPickup({id:'y'+p,at:p}),interval:(q,g)=>g.exp(15)}));
 sim.run(T);gap=Math.max(gap,T-last);return {cnt,gap,dl:sim.metrics.count('f.deadlocks')}}
const N=+process.argv[2]||120,T=3600;for(const tr of ['pibt','reserve'])for(const m of (process.argv[3]||'broad').split(',')){let c=0,g=0,d=0,e=0;for(let s=1;s<=N;s++){const x=run(s,tr,m,T);c+=x.cnt;d+=x.dl;if(x.dl)e++;if(x.gap>900)g++}console.log(tr.padEnd(8),m.padEnd(13),'loads',c,'lockups',d,'in',e,'runs; >15 min without a delivery:',g)}
