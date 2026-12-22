// An invented site with cameras of each kind (openflow3d/cameras): click a
// camera (or Tab to the list of cameras) to glide into its view, Back or
// Escape to return; "All cameras" shows every camera small; "Coverage" tints
// the floor with what the cameras see and lists the blind spots.
//
// Live video: the "AMR loop" camera has a stand-in for a real camera. It is
// the twin itself, re-rendered through the camera's real lens (with its
// distortion), with noise, a 0.3 s delay and a mounting error of about 25 cm
// and a degree or so, encoded as JPEG pictures in an MJPEG stream and read by
// the same MJPEG source a real camera would use. Click the camera, choose
// Live, Blend or Split, turn on Check to see the error, and Line up to fix it.
// "Stall the camera" stops its pictures: the view falls back to the
// simulation and says so. No video here comes from a real site.
import { Timeline } from '../../src/core/index.js';
import { buildScenario } from '../../src/scenario/build.js';
import { FlowView } from '../../src/three/index.js';
import { attachCameras, attachLiveVideo, cameraCoverage, everySeenBy, mjpegSource, openCameraGrid, visibilityMatrix, type CameraVisibility } from '../../src/cameras/index.js';
import { cameraSiteScenario } from '../cameras/site.js';
import { RECORDED_CAMERA, recordedCamera, recordedCamerasFile, renderCameraFrame } from '../cameras/recording.js';

const scenario = cameraSiteScenario();
const file = recordedCamerasFile('mjpeg:demo/twin-camera');
const timeline = new Timeline((sim) => buildScenario(sim, scenario), { seed: 7 });
const view = new FlowView({ container: document.getElementById('view')!, source: timeline, speed: 2 });
const matrix = visibilityMatrix(file, view.sim);
const cams = attachCameras(view, file, {
  scenario,
  // The page's toolbar sits above the view; the camera bar goes along the view's bottom (the default).
  barPosition: 'bottom',
  // What each camera sees, read out in the keyboard list.
  describe: (c) => {
    const sees = matrix.cameras.find((m) => m.id === c.id)?.sees ?? [];
    return sees.length ? `sees ${sees.slice(0, 4).join(', ')}${sees.length > 4 ? '…' : ''}` : null;
  },
});

// The stand-in camera: an MJPEG stream of the twin as the real camera sees it, made in this page.
const real = recordedCamera(file);
let stalled = false;
const twinCamera = async (): Promise<Response> => {
  const enc = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 180;
  const g = canvas.getContext('2d')!;
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      const tick = async () => {
        if (!stalled) {
          g.putImageData(new ImageData(renderCameraFrame(view.sim, file, real.pose, real.lens, 320, 180) as Uint8ClampedArray<ArrayBuffer>, 320, 180), 0, 0);
          const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/jpeg', 0.85));
          const jpeg = new Uint8Array(await blob.arrayBuffer());
          // Delivered 0.3 s late, like a real camera and its network.
          setTimeout(() => {
            try {
              ctrl.enqueue(enc.encode(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`));
              ctrl.enqueue(jpeg);
              ctrl.enqueue(enc.encode('\r\n'));
            } catch {
              // the viewer has gone
            }
          }, 300);
        }
        timer = setTimeout(tick, 1000 / 6);
      };
      void tick();
    },
    cancel() {
      clearTimeout(timer);
    },
  });
  return new Response(body, { headers: { 'content-type': 'multipart/x-mixed-replace; boundary=frame' } });
};
const live = attachLiveVideo(cams, {
  sources: { [RECORDED_CAMERA]: mjpegSource({ url: 'demo/twin-camera', fetch: twinCamera, maxFps: 10 }) },
  onAlign: (f, id) => {
    const a = f.list.find((c) => c.id === id)!.alignment;
    out.textContent = `Saved: ${id} lined up to ${a?.error ?? '?'} px, delay ${a?.delay ?? 0} s. A real page would save the cameras file now.`;
  },
});
Object.assign(globalThis, { view, cams, live });

const out = document.getElementById('out')!;
document.getElementById('grid')!.onclick = () => openCameraGrid(cams);
(document.getElementById('vis') as HTMLSelectElement).onchange = (e) => cams.setVisibility((e.target as HTMLSelectElement).value as CameraVisibility);
const stall = document.getElementById('stall')!;
stall.onclick = () => {
  stalled = !stalled;
  stall.setAttribute('aria-pressed', String(stalled));
};
document.getElementById('amr-cam')!.onclick = () => void cams.enter(RECORDED_CAMERA);
const cover = document.getElementById('cover')!;
cover.onclick = () => {
  const on = cover.getAttribute('aria-pressed') !== 'true';
  cover.setAttribute('aria-pressed', String(on));
  if (!on) {
    cams.showCoverage(null);
    out.textContent = '';
    return;
  }
  // Rays from each camera to each 0.5 m floor cell, blocked by the racks, beds, tables and the wall.
  const r = cameraCoverage(file, { sim: view.sim });
  cams.showCoverage(r);
  const lifts = everySeenBy(matrix, 2, 'lift');
  const zones = r.zones.map((z) => `${z.name}: ${Math.round(z.share * 100)}% seen, ${Math.round(z.twice * 100)}% by two or more`);
  const spots = r.blindSpots.slice(0, 3).map((b) => `${b.area} m² near (${b.centre[0].toFixed(1)}, ${b.centre[1].toFixed(1)})`);
  out.replaceChildren(
    ...[...zones, `Largest blind spots: ${spots.join('; ') || 'none'}`, lifts.ok ? 'Every lift is seen by two cameras.' : `Lifts seen by fewer than two cameras: ${lifts.short.map((s) => s.id).join(', ')}`].map((t) => {
      const p = document.createElement('p');
      p.textContent = t;
      return p;
    }),
  );
};
