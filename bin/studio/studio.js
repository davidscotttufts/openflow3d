// openflow3d studio: the page. Talks only to the studio server that served it,
// with the session token from the address's #token=… on every call. Every value
// from a file is put in the page as text (textContent), never as markup.
(() => {
  'use strict';
  const KEY = 'openflow3d-studio-token';
  const m = /[#&]token=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (m) {
    sessionStorage.setItem(KEY, m[1]);
    // Out of the address bar (and so out of bookmarks and screenshots); the tab keeps it for reloads.
    history.replaceState(null, '', location.pathname);
  }
  const token = sessionStorage.getItem(KEY) || '';
  const $ = (id) => document.getElementById(id);
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    for (const k of kids) e.append(k);
    return e;
  };
  const SVG = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs = {}) => {
    const e = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  };
  const status = (text, error = false) => {
    $('status').textContent = text;
    $('status').className = error ? 'error' : '';
  };
  const fmt = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : Math.abs(v) < 10 && v % 1 !== 0 ? v.toFixed(2) : Math.round(v).toLocaleString('en-US'));

  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: { 'x-studio-token': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
    });
    const out = await res.json().catch(() => ({ error: `${res.status} ${res.statusText}` }));
    if (!res.ok) throw new Error(out.error || `${res.status}`);
    return out;
  }

  /** The open file: { path, kind, text } and, for a scenario, the editor. */
  let current = null;
  let editor = null;
  let dirty = false;
  let files = [];
  let editorScript = null;

  const loadEditorScript = () =>
    (editorScript ??= new Promise((ok, no) => {
      const s = el('script', { src: '/lib/openflow3d-editor.js' });
      s.onload = ok;
      s.onerror = () => no(new Error('could not load the layout editor script'));
      document.body.append(s);
    }));

  const setDirty = (v) => {
    dirty = v;
    $('save').disabled = !current || !v;
    $('current').textContent = current ? `${current.path}${v ? ' (not saved)' : ''}` : 'No file open';
  };

  function listFiles() {
    for (const [id, kind] of [['scenarios', 'scenario'], ['operations', 'operations']]) {
      const ul = $(id);
      ul.replaceChildren();
      for (const f of files.filter((x) => x.kind === kind)) {
        const b = el('button', { type: 'button', 'aria-current': String(current?.path === f.path) }, f.path);
        if (f.name) b.append(el('small', {}, f.name));
        b.onclick = () => open(f.path);
        ul.append(el('li', {}, b));
      }
      if (!ul.children.length) ul.append(el('li', { class: 'muted' }, 'none'));
    }
    const ops = $('ops');
    const keep = ops.value;
    ops.replaceChildren(el('option', { value: '' }, 'no operations file'), ...files.filter((f) => f.kind === 'operations').map((f) => el('option', { value: f.path }, f.path)));
    ops.value = keep;
    const against = $('against');
    against.replaceChildren(...files.filter((f) => f.kind === 'scenario' && f.path !== current?.path).map((f) => el('option', { value: f.path }, f.path)));
  }

  async function refresh() {
    const r = await api('GET', '/api/files');
    $('folder').textContent = r.folder;
    files = r.files;
    listFiles();
    if (r.more) status(`Only the first ${files.length} files are listed`);
  }

  async function open(path) {
    if (dirty && !confirm(`${current.path} has changes that are not saved. Open ${path} anyway?`)) return;
    status(`Opening ${path}…`);
    const f = await api('GET', `/api/file?path=${encodeURIComponent(path)}`);
    editor?.dispose();
    editor = null;
    current = f;
    const isScenario = f.kind === 'scenario';
    document.querySelector('main').classList.toggle('text', !isScenario);
    $('text').hidden = isScenario;
    $('editor').hidden = !isScenario;
    for (const id of ['run', 'show3d', 'replicate', 'compare']) $(id).disabled = !isScenario;
    if (isScenario) {
      await loadEditorScript();
      $('editor').replaceChildren();
      editor = window.OpenFlow3DEditor.mountLayoutEditor($('editor'), { scenario: JSON.parse(f.text), grid: 0.5, onChange: () => setDirty(true) });
      const paired = files.find((x) => x.path === path)?.operations;
      $('ops').value = paired ?? '';
    } else {
      $('text').value = f.text;
    }
    setDirty(false);
    listFiles();
    status(`Opened ${path}`);
  }

  const scenarioNow = () => editor.model.exportScenario();
  const textNow = () => (editor ? editor.model.exportJson() : $('text').value);
  const opsPath = () => $('ops').value || null;
  const num = (id) => ($(id).value === '' ? undefined : Number($(id).value));

  async function save() {
    if (!current) return;
    const r = await api('PUT', '/api/file', { path: current.path, text: textNow() });
    setDirty(false);
    status(`Saved ${r.saved}${r.backup ? `; the old version is in ${r.backup}` : ''}${r.issues.length ? ` (${r.issues.length} problem${r.issues.length === 1 ? '' : 's'}: ${r.issues[0].path}: ${r.issues[0].message})` : ''}`, r.issues.length > 0);
    await refresh();
  }

  function table(head, rows, numeric = []) {
    const t = el('table', {}, el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { scope: 'col' }, h)))));
    const body = el('tbody');
    for (const r of rows) body.append(el('tr', {}, ...r.map((c, i) => el('td', numeric.includes(i) ? { class: 'n' } : {}, c))));
    t.append(body);
    return t;
  }

  // The colours of <GanttChart> (openflow3d/react), so the two read the same.
  const STATE_COLOURS = { busy: '#257de0', blocked: '#f47230', travel: '#00b894', starved: '#f2a600', off: '#ee7fac', idle: '#6a4ce2', down: '#ec4647' };
  const STATE_NAMES = { busy: 'Busy', blocked: 'Blocked', travel: 'Travel', starved: 'Starved', off: 'Off shift', idle: 'Idle', down: 'Down' };

  function gantt(states) {
    const box = el('div');
    const shown = states.resources.slice(0, 60);
    if (!shown.length) {
      box.append(el('p', { class: 'muted' }, 'No resources with states (stations, vehicles, people, lifts, shuttles) in this scenario.'));
      return box;
    }
    const W = 900;
    const left = 160;
    const row = 16;
    const span = Math.max(1e-9, states.to - states.from);
    const x = (t) => left + ((t - states.from) / span) * (W - left - 10);
    const g = svg('svg', { class: 'gantt', viewBox: `0 0 ${W} ${shown.length * row + 24}`, width: W, role: 'img', 'aria-label': `Resource states of ${shown.length} resources from ${fmt(states.from)} s to ${fmt(states.to)} s; the table below gives the shares` });
    shown.forEach((r, i) => {
      const label = svg('text', { x: left - 6, y: i * row + 12, 'text-anchor': 'end', 'font-size': 11, fill: '#1d2733' });
      label.textContent = r.length > 24 ? `${r.slice(0, 23)}…` : r;
      g.append(label);
    });
    const index = new Map(shown.map((r, i) => [r, i]));
    for (const s of states.segments) {
      const i = index.get(s.resource);
      if (i === undefined) continue;
      const rect = svg('rect', { x: x(s.from), y: i * row + 2, width: Math.max(0.5, x(s.to) - x(s.from)), height: row - 4, fill: STATE_COLOURS[s.state] ?? '#999' });
      const tip = svg('title');
      tip.textContent = `${s.resource}: ${STATE_NAMES[s.state] ?? s.state}, ${fmt(s.from)}–${fmt(s.to)} s`;
      rect.append(tip);
      g.append(rect);
    }
    for (const t of [states.from, (states.from + states.to) / 2, states.to]) {
      const tick = svg('text', { x: x(t), y: shown.length * row + 16, 'text-anchor': 'middle', 'font-size': 11, fill: '#5d6773' });
      tick.textContent = `${fmt(t)} s`;
      g.append(tick);
    }
    box.append(g);
    const legend = el('div', { class: 'legend' });
    for (const [k, c] of Object.entries(STATE_COLOURS)) {
      const i = el('i');
      i.style.background = c;
      legend.append(el('span', {}, i, STATE_NAMES[k]));
    }
    box.append(legend);
    if (states.resources.length > shown.length) box.append(el('p', { class: 'muted' }, `The first ${shown.length} of ${states.resources.length} resources are drawn; the table has them all.`));
    if (states.dropped) box.append(el('p', { class: 'muted' }, `The oldest ${states.dropped} segments are not drawn; the shares cover the whole run.`));
    const order = Object.keys(STATE_COLOURS);
    box.append(table(['Resource', ...order.map((k) => STATE_NAMES[k])], states.summary.map((s) => [s.resource, ...order.map((k) => `${Math.round((s.share[k] ?? 0) * 100)}%`)]), order.map((_, i) => i + 1)));
    return box;
  }

  async function run() {
    status('Running…');
    const out = $('results');
    const r = await api('POST', '/api/run', { scenario: scenarioNow(), operationsPath: opsPath(), seed: num('seed'), duration: num('duration') });
    if (!r.ok) {
      out.replaceChildren(el('h3', { class: 'fail' }, 'The scenario has problems'), el('ul', {}, ...r.issues.map((i) => el('li', {}, `${i.path}: ${i.message}`))));
      status('Not run: the scenario has problems', true);
      return;
    }
    out.replaceChildren(
      el('h3', {}, `KPIs (seed ${r.seed}, ${fmt(r.time)} s simulated)`),
      table(['KPI', 'Value'], r.kpis.map((k) => [k.name, fmt(k.value)]), [1]),
      el('p', { class: r.conservation.ok ? 'pass' : 'fail' }, `${r.conservation.ok ? '✓' : '✗'} ${r.conservation.line}`),
      el('h3', {}, 'Checks'),
      el('ul', {}, ...r.checks.map((c) => el('li', { class: c.status }, `${c.status}: ${c.name}: ${c.detail}`))),
      el('h3', {}, 'Resource states (Gantt)'),
      gantt(r.states),
    );
    status('Run done');
  }

  async function show3d() {
    status('Building the 3D view…');
    const r = await api('POST', '/api/view', { scenario: scenarioNow(), operationsPath: opsPath(), title: current.path });
    // Sandboxed: the page runs its own script in an origin of its own, with no way to this page or its token.
    const frame = el('iframe', { src: r.url, sandbox: 'allow-scripts', title: `3D view of ${current.path}` });
    $('view3d').replaceChildren(frame);
    status(r.warnings?.length ? r.warnings[0] : 'The 3D view is ready: the heat map buttons are in its bar', !!r.warnings?.length);
  }

  async function replicate() {
    status('Running replications…');
    const r = await api('POST', '/api/replicate', { scenario: scenarioNow(), operationsPath: opsPath(), seeds: $('seeds').value, duration: num('duration'), warmup: num('warmup') ?? 0 });
    $('reps').replaceChildren(
      el('h3', {}, `${r.seeds.length} seeds (${r.seeds[0]}–${r.seeds[r.seeds.length - 1]}); ± is the 95% half-width`),
      table(['KPI', 'Mean', '±', 'Low', 'High'], r.summary.map((s) => [s.kpi, fmt(s.mean), fmt(s.half), fmt(s.low), fmt(s.high)]), [1, 2, 3, 4]),
      el('details', {}, el('summary', {}, 'Every run'), table(['Seed', ...r.summary.map((s) => s.kpi)], r.runs.map((x) => [String(x.seed), ...x.kpis.map((k) => fmt(k.value))]), r.summary.map((_, i) => i + 1))),
    );
    status('Replications done');
  }

  async function compare() {
    const other = $('against').value;
    if (!other) return status('There is no other scenario in the folder to compare with', true);
    status('Comparing…');
    const r = await api('POST', '/api/compare', {
      variants: [
        { name: `${current.path}${dirty ? ' (not saved)' : ''}`, scenario: scenarioNow(), operationsPath: opsPath() },
        { name: other, path: other, operationsPath: files.find((f) => f.path === other)?.operations ?? null },
      ],
      seeds: $('cmpSeeds').value,
      duration: num('duration'),
    });
    const res = r.results[0];
    $('cmp').replaceChildren(
      el('h3', {}, `${res.name} against ${r.baseline}, ${r.seeds.length} seeds paired by seed; * = the difference's 95% interval excludes 0`),
      table(['KPI', r.baseline, res.name, 'Difference', ''], res.differences.map((d) => [d.kpi, fmt(d.base.mean), fmt(d.variant.mean), `${d.diff.mean >= 0 ? '+' : ''}${fmt(d.diff.mean)} ± ${fmt(d.diff.half)}`, d.significant ? '*' : '']), [1, 2, 3]),
    );
    status('Comparison done');
  }

  const guard = (fn) => async () => {
    try {
      await fn();
    } catch (e) {
      status(e.message, true);
    }
  };
  $('save').onclick = guard(save);
  $('run').onclick = guard(run);
  $('show3d').onclick = guard(show3d);
  $('replicate').onclick = guard(replicate);
  $('compare').onclick = guard(compare);
  $('refresh').onclick = guard(refresh);
  $('text').addEventListener('input', () => setDirty(true));
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      if (!$('save').disabled) guard(save)();
    }
  });
  window.addEventListener('beforeunload', (e) => {
    if (dirty) e.preventDefault();
  });
  // Tabs: click or arrow keys.
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const pick = (t) => {
    for (const x of tabs) {
      const on = x === t;
      x.setAttribute('aria-selected', String(on));
      x.tabIndex = on ? 0 : -1;
      $(x.getAttribute('aria-controls')).hidden = !on;
    }
    t.focus();
  };
  tabs.forEach((t, i) => {
    t.tabIndex = i === 0 ? 0 : -1;
    t.onclick = () => pick(t);
    t.onkeydown = (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') pick(tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]);
    };
  });

  if (!token) status('No session token: open the address the studio printed (with its #token=…)', true);
  else guard(refresh)();
})();
