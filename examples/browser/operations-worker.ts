// The worker of examples/browser/operations.tsx: openflow3d/operations/worker
// (the staffing comparisons <StaffingChart> asks for), plus plan against
// actual and the shift handover, which take some seconds each. Built into the
// page as text by scripts/build-demo.mjs.
import '../../src/operations/worker.js';
import { handover, handoverPage, planAgainstActual } from '../../src/operations/index.js';

interface Ask {
  demo: 'plan' | 'handover';
  id: number;
  scenario: unknown;
  operations: unknown;
  now: number;
  ahead?: number;
}
const scope = globalThis as unknown as { addEventListener(type: 'message', fn: (e: { data: unknown }) => void): void; postMessage(m: unknown): void };
scope.addEventListener('message', (e) => {
  const m = e.data as Ask;
  if (!m || (m.demo !== 'plan' && m.demo !== 'handover')) return; // a staffing request: the import above answers it
  try {
    if (m.demo === 'plan') scope.postMessage({ id: m.id, plan: planAgainstActual(m.scenario, m.operations, { now: m.now }) });
    else scope.postMessage({ id: m.id, html: handoverPage(handover(m.scenario, m.operations, { now: m.now, ahead: m.ahead })) });
  } catch (err) {
    scope.postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) });
  }
});
