import { simulateDelivery, checkDelivery, improveLoadPlan, validateLoadPlan } from '../dist/delivery/index.js';
const rnd=(s)=>{let x=(s+1)*2654435761>>>0;return()=>{x^=x<<13;x>>>=0;x^=x>>>17;x^=x<<5;x>>>=0;return x/4294967296}};
let bad=0,n=0,worse=0;
for(let s=0;s<400;s++){const r=rnd(s);const stops=Array.from({length:1+Math.floor(r()*5)},(_,i)=>'S'+i);const np=1+Math.floor(r()*4);const pallets=[],cases=[];
 for(let p=0;p<np;p++){pallets.push({id:'P'+p,size:[1.2,.8],maxHeight:2});const tops=[];
  for(let k=0;k<25;k++){const size=[.1*(2+Math.floor(r()*4)),.1*(2+Math.floor(r()*3)),.1*(1+Math.floor(r()*4))];const rot=r()<.4;const L=rot?size[1]:size[0],W=rot?size[0]:size[1];const x=Math.round(r()*(12-L*10))*.1,y=Math.round(r()*(8-W*10))*.1;
   let z=0;for(const c of tops)if(Math.min(x+L,c.x+c.L)-Math.max(x,c.x)>1e-3&&Math.min(y+W,c.y+c.W)-Math.max(y,c.y)>1e-3)z=Math.max(z,c.z+c.h);
   if(x+L>1.2001||y+W>.8001||z+size[2]>2)continue;tops.push({x,y,L,W,z,h:size[2]});cases.push({id:`c${p}_${k}`,size,position:[x,y,z],rotated:rot,pallet:'P'+p,order:'o',stop:stops[Math.floor(r()*stops.length)]});}}
 const plan={stops,pallets,cases,trailer:{compartments:[{id:'m',rows:pallets.map(p=>[p.id])}]}};
 const iss=validateLoadPlan(plan);if(iss.length){console.log(s,iss[0]);continue}n++;
 const res=simulateDelivery(plan,{access:true});
 // own oracle
 const geo=cases.map(c=>{const L=c.rotated?c.size[1]:c.size[0],W=c.rotated?c.size[0]:c.size[1];return{c,x:c.position[0],y:c.position[1],z:c.position[2],L,W,t:c.position[2]+c.size[2]}});
 let on=new Set(geo),tot=0,moves=0;
 const left=new Map(pallets.map(p=>[p.id,0]));for(const g of geo)left.set(g.c.pallet,left.get(g.c.pallet)+1);
 stops.forEach((st,i)=>{const go=[...on].filter(g=>g.c.stop===st);const lift=new Set(go);const q=[...go];while(q.length){const a=q.pop();for(const b of on)if(!lift.has(b)&&b.c.pallet===a.c.pallet&&b.z>=a.t-1e-3&&Math.min(a.x+a.L,b.x+b.L)-Math.max(a.x,b.x)>1e-3&&Math.min(a.y+a.W,b.y+b.W)-Math.max(a.y,b.y)>1e-3){lift.add(b);q.push(b)}}
  const re=lift.size-go.length;tot+=re;const need=new Set(go.map(g=>g.c.pallet));let mv=0;pallets.forEach((p,k)=>{const has=[...on].some(g=>g.c.pallet===p.id);if(has&&!need.has(p.id)&&pallets.slice(0,k).some(q=>need.has(q.id)))mv++});moves+=mv;
  if(res.stops[i].rehandled!==re||res.stops[i].palletMoves!==mv||res.stops[i].unloaded!==go.length){bad++;if(bad<4)console.log('diff',s,st,res.stops[i].rehandled,re,res.stops[i].palletMoves,mv)}
  for(const g of go)on.delete(g)});
 if(!res.conservation.ok||!checkDelivery(plan,res,{access:true}).ok){bad++;console.log('cons',s)}
 const im=improveLoadPlan(plan,{access:'rear'});if(im.after.rehandled>im.before.rehandled||im.after.palletMoves>im.before.palletMoves||validateLoadPlan(im.plan).length)worse++;
}
console.log({n,bad,worse});
