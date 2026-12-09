// The MCP server's check_scenario on an overloaded goods-to-person system, for test/r4-data.test.ts
// to run in a child process (test/helpers/child.ts): an hour of 5000 orders/h is seconds of work.
import { goodsToPersonSpec } from '../../../examples/scenarios/goods-to-person.js';

export async function checkOverloaded() {
  const { handlers } = (await import('../../../bin/mcp-tools.mjs' as string)) as { handlers: Record<string, (a: unknown) => Promise<any>> };
  const g = goodsToPersonSpec();
  const r = await handlers.check_scenario!({ scenario: { ...g, demand: [{ ...g.demand![0]!, rate: 5000 }] }, duration: 3600 });
  return { status: r.status as string, keepingUp: r.checks.find((c: { name: string }) => c.name === 'keeping up')?.status as string | undefined };
}
