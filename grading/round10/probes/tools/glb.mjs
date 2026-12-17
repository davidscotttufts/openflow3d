import {writeFileSync} from 'node:fs';
export function box(file,lo,hi,extra={}){const p=[];for(const x of[lo[0],hi[0]])for(const y of[lo[1],hi[1]])for(const z of[lo[2],hi[2]])p.push(x,y,z);
const idx=[0,1,2,1,3,2,4,6,5,5,6,7,0,4,1,1,4,5,2,3,6,3,7,6,0,2,4,2,6,4,1,5,3,3,5,7];
const b=Buffer.alloc(96+72);p.forEach((v,i)=>b.writeFloatLE(v,i*4));idx.forEach((v,i)=>b.writeUInt16LE(v,96+i*2));
const j={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0,...extra}],meshes:[{primitives:[{attributes:{POSITION:0},indices:1}]}],buffers:[{byteLength:b.length}],bufferViews:[{buffer:0,byteLength:96},{buffer:0,byteOffset:96,byteLength:72}],accessors:[{bufferView:0,componentType:5126,count:8,type:'VEC3',min:lo,max:hi},{bufferView:1,componentType:5123,count:36,type:'SCALAR'}]};
let s=JSON.stringify(j);while(s.length%4)s+=' ';const J=Buffer.from(s);const h=Buffer.alloc(20);h.write('glTF',0);h.writeUInt32LE(2,4);h.writeUInt32LE(28+J.length+b.length,8);h.writeUInt32LE(J.length,12);h.write('JSON',16);const c=Buffer.alloc(8);c.writeUInt32LE(b.length,0);c.write('BIN\0',4);writeFileSync(file,Buffer.concat([h,J,c,b]));}
box('mm.glb',[100,0,200],[700,320,600]);box('zup.glb',[0,0,0],[1.2,0.8,1.9]);box('tiny.glb',[0,0,0],[0,0,0]);box('rot.glb',[0,0,0],[2,1,3],{rotation:[0.7071068,0,0,0.7071068]});box('neg.glb',[-300,-200,0],[300,200,320]);
