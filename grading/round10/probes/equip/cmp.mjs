import {run} from './fleet.mjs';
let A=0,B=0,bad=[];
for(let s=0;s<400;s++){const a=run(s,{fail:false,T:1800,traffic:'reserve'}),b=run(s,{fail:false,T:1800,traffic:'reserve',ua:Infinity});A+=a.out;B+=b.out;
 if(a.out<b.out*0.8-2||(a.out===0&&a.created>1))bad.push([s,a.n,a.W,a.H,a.out,b.out,a.created,a.worst,b.worst].join(' '));}
console.log('default',A,'off',B);console.log(bad.join('\n'));
