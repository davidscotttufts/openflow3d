// @vitest-environment jsdom
// <FlowSankey>: boxes and bands, hover details, keyboard moves and
// announcements, the tables, themes, strings and checks.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flowSankey, type LogEvent } from '../src/data/index.js';
import { FlowSankey } from '../src/react/index.js';

afterEach(cleanup);

const ev = (t: number, load: string, at: string, event = 'enter'): LogEvent => ({ t, load, kind: 'tote', at, event });
// Five totes: in → belt → pack → out (3), in → belt → rework → pack → out (1), one still on the belt.
const log: LogEvent[] = [];
for (let i = 0; i < 5; i++) {
  log.push(ev(i, `${i}`, 'in', 'created'), ev(i + 1, `${i}`, 'belt'));
  if (i === 4) continue;
  if (i === 3) log.push(ev(i + 2, `${i}`, 'rework'));
  log.push(ev(i + 3, `${i}`, 'pack'), ev(i + 4, `${i}`, 'out', 'consumed'));
}
const flow = flowSankey(log);

const chart = (c: HTMLElement) => c.querySelector('svg[role="application"]') as SVGSVGElement;
const live = (c: HTMLElement) => c.querySelector('[aria-live="polite"]')!.textContent;
const tip = (c: HTMLElement) => c.querySelector('[role="tooltip"]')?.textContent;
const activeBox = (c: HTMLElement) => c.querySelector('rect[stroke-width="2"]')?.parentElement?.getAttribute('data-node');

describe('<FlowSankey>', () => {
  it('draws a box per node and a band per link, with names and values', () => {
    const { container, getByText } = render(<FlowSankey flow={flow} />);
    const svg = chart(container);
    expect([...svg.querySelectorAll('[data-node]')].map((g) => g.getAttribute('data-node'))).toEqual(['in', 'belt', 'pack', 'out', 'rework']);
    expect(svg.querySelectorAll('path[data-link]')).toHaveLength(flow.links.length);
    expect(svg.querySelector('path[data-link="belt>pack"]')!.getAttribute('data-value')).toBe('3');
    expect(svg.querySelector('path[data-link="belt>pack"]')!.getAttribute('d')).toMatch(/^M[\d.,]+C/);
    // The band is as wide as its share: belt→pack (3) wider than belt→rework (1).
    const width = (k: string) => Number(svg.querySelector(`path[data-link="${k}"]`)!.getAttribute('stroke-width'));
    expect(width('belt>pack')).toBeGreaterThan(width('belt>rework'));
    expect([...svg.querySelectorAll('[data-node="belt"] text')].map((x) => x.textContent)).toEqual(['belt · 5']);
    expect(getByText('Where loads went')).toBeTruthy();
    expect(svg.getAttribute('aria-roledescription')).toBe('Sankey diagram');
    expect(svg.querySelector('desc')!.textContent).toMatch(/^5 boxes, 5 loads, 4 left the building\./);
  });

  it('shows the figures of a box or a band on hover', () => {
    const { container } = render(<FlowSankey flow={flow} />);
    const svg = chart(container);
    fireEvent.pointerEnter(svg.querySelector('[data-node="belt"]')!);
    expect(tip(container)).toBe('belt: 5 loads in, 4 loads on, 1 load ended here, 0 loads left the building here');
    fireEvent.pointerEnter(svg.querySelector('path[data-link="belt>pack"]')!);
    expect(tip(container)).toBe('belt to pack: 3 loads (75% of what left belt)');
    fireEvent.pointerLeave(svg);
    expect(tip(container)).toBeUndefined();
  });

  it('moves between boxes with the arrow keys and reads one on Enter', () => {
    const onSelect = vi.fn();
    const { container } = render(<FlowSankey flow={flow} onSelect={onSelect} />);
    const svg = chart(container);
    fireEvent.focus(svg);
    fireEvent.keyDown(svg, { key: 'ArrowRight' }); // the first press picks the first box
    expect(activeBox(container)).toBe('in');
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    expect(activeBox(container)).toBe('belt');
    fireEvent.keyDown(svg, { key: 'Enter' });
    expect(live(container)).toBe('belt: 5 loads in, 4 loads on, 1 load ended here, 0 loads left the building here. belt to pack: 3 loads (75% of what left belt). belt to rework: 1 load (25% of what left belt)');
    expect(onSelect).toHaveBeenCalledWith({ node: flow.nodes[1] });
    // Focus alone shows the active box's figures.
    expect(tip(container)).toMatch(/^belt:/);
    fireEvent.keyDown(svg, { key: 'End' });
    expect(activeBox(container)).toBe('out');
    fireEvent.keyDown(svg, { key: 'Escape' });
    expect(activeBox(container)).toBeUndefined();
  });

  it('has tables of boxes and links, and shows them instead of the diagram', () => {
    const { container, getByText } = render(<FlowSankey flow={flow} />);
    const tables = container.querySelectorAll('table');
    expect(tables).toHaveLength(2);
    const rows = (t: Element) => [...t.querySelectorAll('tbody tr')].map((r) => [...r.children].map((x) => x.textContent));
    expect(rows(tables[0]!)).toContainEqual(['out', '4', '0', '4', '4']);
    expect(rows(tables[1]!)).toContainEqual(['belt', 'pack', '3']);
    fireEvent.click(getByText('Table'));
    expect(chart(container)).toBeNull();
    expect(getByText('Table').getAttribute('aria-pressed')).toBe('true');
    expect((container.querySelector('table') as HTMLElement).style.position).toBe('');
  });

  it('takes a dark theme, names and translated text', () => {
    const { container } = render(<FlowSankey flow={flow} theme="dark" names={{ belt: 'Belt 1' }} strings={{ title: 'Wohin', count: (n) => `${n} Stk.` }} />);
    expect(container.firstElementChild!.getAttribute('data-theme')).toBe('dark');
    expect(container.textContent).toContain('Wohin');
    expect(chart(container).querySelector('[data-node="belt"] text')!.textContent).toBe('Belt 1 · 5');
    expect(chart(container).querySelector('[data-node="in"] rect')!.getAttribute('fill')).toBe('var(--of3d-sankey-0, #338ced)');
  });

  it('shows "other" by name, and an empty flow plainly', () => {
    const f = flowSankey(log, { threshold: 2 });
    const { container, unmount } = render(<FlowSankey flow={f} />);
    expect(chart(container).querySelector('[data-node="other"] text')!.textContent).toBe('Other · 1');
    unmount();
    const { getByText } = render(<FlowSankey flow={flowSankey([])} />);
    expect(getByText('No loads in this period')).toBeTruthy();
  });

  it('names a wrong prop', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<FlowSankey flow={{} as any} />)).toThrow(/flow must be what flowSankey returns/);
    expect(() => render(<FlowSankey flow={flow} theme={'blue' as any} />)).toThrow(/theme must be 'light' or 'dark'/);
    expect(() => render(<FlowSankey flow={flow} width={-1} />)).toThrow(/width must be a number of pixels/);
    expect(() => render(<FlowSankey flow={flow} strings={{ count: 'n' as any }} />)).toThrow(/strings.count must be a function/);
    quiet.mockRestore();
  });
});
