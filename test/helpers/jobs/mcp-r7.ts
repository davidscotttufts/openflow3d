// MCP handler runs for test/r7-mcp.test.ts, in a child process (test/helpers/child.ts):
// an hour of the storage-aisle cookbook at 1200 orders/h is seconds of work.
const mod = (m: string) => import(m) as Promise<any>;

async function setup() {
  const { readFileSync } = await mod('node:fs');
  const { handlers } = (await import('../../../bin/mcp-tools.mjs' as string)) as { handlers: Record<string, (a: unknown) => Promise<any>> };
  const aisle = JSON.parse(readFileSync(new URL('../../../docs/cookbook/storage-aisle.json', import.meta.url), 'utf8'));
  return { handlers, aisle };
}

/**
 * explain_bottleneck and check_scenario on the storage aisle held to one order
 * in release (WIP 1) at 1200 orders/h, far over what it can do, and as it is.
 */
export async function explainOverloaded() {
  const { handlers, aisle } = await setup();
  const over = structuredClone(aisle);
  over.demand[0].rate = 1200;
  over.demand[0].release.wip = 1;
  const why = await handlers.explain_bottleneck!({ scenario: over });
  const check = await handlers.check_scenario!({ scenario: over });
  const run = await handlers.run_scenario!({ scenario: over });
  const calm = await handlers.explain_bottleneck!({ scenario: aisle });
  const calmCheck = await handlers.check_scenario!({ scenario: aisle });
  const status = (c: { checks: { name: string; status: string }[] }, name: string) => c.checks.find((x) => x.name === name)?.status;
  return {
    over: { explanation: why.explanation as string, keepingUp: why.keepingUp as boolean, check: status(check, 'keeping up'), created: run.counters['orders.created'] as number, completed: run.counters['orders.completed'] as number },
    calm: { explanation: calm.explanation as string, keepingUp: calm.keepingUp as boolean, check: status(calmCheck, 'keeping up') },
  };
}
