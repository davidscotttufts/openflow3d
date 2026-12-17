import {run} from './fleet.mjs';
for(let s=0;s<150;s++){const x=run(s,{fail:false,T:1800});if(x.created!==x.out+x.inSys||x.dup||x.overlap||(x.worst>300&&x.out+3<x.created))console.log(JSON.stringify(x));}
