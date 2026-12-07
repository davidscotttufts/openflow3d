// A stand-in for the OpenWOP host side of ui-plugin/1, to test the plugin viewer page.
import { goodsToPersonSpec } from '../scenarios/goods-to-person.js';

const PROTO = 'ui-plugin/1';
const ALLOW = new Set(['artifact.read']);
const iframe = document.getElementById('plugin') as HTMLIFrameElement;
const log = document.getElementById('log')!;
const artifact = { artifactId: 'art_demo', version: '1', payload: { title: 'Twin: goods-to-person', scenario: goodsToPersonSpec({ stations: 4 }), view: { heat: 'utilisation', speed: 20 } } };
const calls: string[] = [];
(globalThis as unknown as { calls: string[] }).calls = calls;

window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (ev.source !== iframe.contentWindow || !m || m.openwop !== PROTO) return;
  if (m.type === 'event' && m.event === 'plugin.ready') {
    calls.push('plugin.ready');
    iframe.contentWindow!.postMessage({ openwop: PROTO, type: 'event', event: 'host.init', data: { artifactId: artifact.artifactId } }, '*');
  } else if (m.type === 'request') {
    calls.push(m.method);
    const ok = ALLOW.has(m.method);
    const reply = ok
      ? { openwop: PROTO, id: m.id, type: 'response', ok: true, result: { version: artifact.version, payload: artifact.payload } }
      : { openwop: PROTO, id: m.id, type: 'response', ok: false, error: { code: 'method_not_allowed', message: `method '${m.method}' is not allowed` } };
    iframe.contentWindow!.postMessage(reply, '*');
  }
  log.textContent = calls.join(' → ');
});
iframe.srcdoc = await (await fetch('openwop-entry.html')).text();
