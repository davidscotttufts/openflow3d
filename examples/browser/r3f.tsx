import { Canvas } from '@react-three/fiber';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulation } from '../../src/core/index.js';
import { FlowScene } from '../../src/r3f/index.js';
import { goodsToPerson } from '../scenarios/goods-to-person.js';

const sim = new Simulation({ seed: 3 });
goodsToPerson(sim, { stations: 3 });

function App() {
  const [selected, setSelected] = useState<number | null>(null);
  return (
    <>
      <Canvas shadows camera={{ position: [-22, 16, 22], fov: 45 }} onCreated={({ camera }) => camera.lookAt(2, 0, 4)} style={{ position: 'fixed', inset: 0, background: '#eef1f4' }}>
        <hemisphereLight args={[0xffffff, 0x8d8d8d, 1.6]} />
        <directionalLight position={[10, 20, 8]} intensity={2.2} />
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.001, 0]}>
          <planeGeometry args={[120, 120]} />
          <meshStandardMaterial color={0xdfe3e8} />
        </mesh>
        <FlowScene source={sim} speed={20} selectedId={selected} onSelectLoad={setSelected} />
      </Canvas>
      <div id="hud" style={{ position: 'fixed', top: 12, left: 12, background: '#fff', padding: '6px 10px', borderRadius: 6, font: '13px system-ui' }}>
        react-three-fiber · {selected === null ? 'click a tote' : `tote #${selected} selected`}
      </div>
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
