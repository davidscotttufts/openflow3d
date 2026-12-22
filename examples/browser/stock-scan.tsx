// A stock scan against the book: the invented scanning-robot export of
// examples/operations/stock-scan/ over the rack of the goods-to-person example,
// with its places coloured by how they compare, in 3D and on the scan view.
// Click a place, in either, for its scan and its book. "Start a what-if from
// the scan" runs the site again from the scanned stock, labelled as such.
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import scanText from '../operations/stock-scan/goods-to-person-scan.csv';
import scanMap from '../operations/stock-scan/scan-map.json';
import goodsToPerson from '../scenarios/goods-to-person.json';
import { type LocationCheck, type ScanMap, type ScanStatus, adoptScan, checkStockScan, operationsTimeline } from '../../src/operations/index.js';
import { StockScanView } from '../../src/operations/react/index.js';
import { scanColors, scanMarkers } from '../../src/operations/three.js';
import { FlowView } from '../../src/three/index.js';

const operations = { operations: 1 as const };
const book = operationsTimeline(goodsToPerson, operations);
const scan = checkStockScan(book.context, scanText, { map: scanMap as ScanMap });
const box = document.getElementById('view')!;
const label = document.getElementById('label')!;

function App() {
  const [show, setShow] = useState<ScanStatus[] | undefined>(undefined);
  const [place, setPlace] = useState<LocationCheck | undefined>(undefined);
  const [fromScan, setFromScan] = useState(false);
  const source = useMemo(() => (fromScan ? operationsTimeline(goodsToPerson, operations, { startStock: adoptScan(scan).start }) : book), [fromScan]);
  const [markers, setMarkers] = useState<ReturnType<typeof scanMarkers> | null>(null);
  const shown = useMemo(() => ({ now: show as ScanStatus[] | undefined }), []);
  shown.now = show;

  useEffect(() => {
    const view = new FlowView({ container: box, source, colorOf: scanColors(scan, () => shown.now ?? null), autoplay: false, speed: 10 });
    view.setCamera({ x: 30, y: 14, z: 22 }, { x: 14, y: 3, z: 0 });
    const m = scanMarkers(view, scan, { onPick: (l) => l && setPlace(l) });
    setMarkers(m);
    label.textContent = source.context.startStock?.label ?? '';
    label.style.display = fromScan ? 'block' : 'none';
    return () => {
      m.dispose();
      view.dispose();
    };
  }, [source, fromScan, shown]);

  useEffect(() => {
    // Boxes only round the exceptions shown.
    markers?.setShow(show ? show.filter((s) => s !== 'match' && s !== 'not-scanned') : null);
  }, [markers, show]);

  return (
    <StockScanView
      scan={scan}
      {...(show !== undefined && { show })}
      onShow={setShow}
      location={place?.location ?? null}
      onLocation={setPlace}
      {...(!fromScan && { onAdopt: () => setFromScan(true) })}
    />
  );
}

createRoot(document.getElementById('report')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
