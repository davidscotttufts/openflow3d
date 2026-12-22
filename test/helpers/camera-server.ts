// A local test server for openflow3d/cameras' live sources (node:http, on
// 127.0.0.1 only): the recorded twin as an MJPEG-like multipart stream of
// PNG frames, streams that stall, break or are malformed, and a fake WHEP
// endpoint. Nothing here talks to the outside world.
// Node modules through a variable: the project has no Node type declarations.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { createServer }: Loose = await import(/* @vite-ignore */ 'node:http' as string);
const Buffer: Loose = (globalThis as Loose).Buffer;
type ServerResponse = Loose;

export interface StreamPlan {
  /** The frames (PNG bytes) to send, in a loop. */
  frames: Uint8Array[];
  /** Frames a second. */
  fps: number;
  /** Stop sending (but keep the connection open) after this many frames. */
  stallAfter?: number;
  /** Close the stream after this many frames (with the closing boundary). */
  endAfter?: number;
  /** Send Content-Length headers. Default true. */
  lengths?: boolean;
}

export interface WhepPlan {
  /** Status to answer with. Default 201. */
  status?: number;
  /** Body to answer with. Default a small SDP answer. */
  body?: string;
  /** Never answer (for the timeout). */
  hang?: boolean;
  /** Token the endpoint wants. */
  token?: string;
}

export interface CameraServer {
  url: string;
  /** Requests seen: method, path, headers and body. */
  log: { method: string; path: string; headers: Record<string, string | undefined>; body: string }[];
  /** Make /stream/<name> serve a plan. */
  stream(name: string, plan: StreamPlan): void;
  /** Make /whep/<name> answer as planned. */
  whep(name: string, plan: WhepPlan): void;
  /** Start sending again on stalled streams. */
  resume(name: string): void;
  close(): Promise<void>;
}

export const ANSWER_SDP = 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\nc=IN IP4 0.0.0.0\r\na=recvonly\r\n';

export async function startCameraServer(): Promise<CameraServer> {
  const streams = new Map<string, StreamPlan>();
  const whep = new Map<string, WhepPlan>();
  const stalled = new Map<string, (() => void)[]>();
  const log: CameraServer['log'] = [];
  const open = new Set<ServerResponse>();
  const server: Loose = createServer((req: Loose, res: Loose) => {
    let body = '';
    req.on('data', (c: Loose) => (body += c.toString('latin1')));
    req.on('end', () => {
      const path = (req.url ?? '/').split('?')[0]!;
      log.push({ method: req.method ?? '', path, headers: req.headers, body });
      const [, kind, name] = path.split('/');
      if (kind === 'stream' && name && streams.has(name)) return serveStream(name, streams.get(name)!, res);
      if (kind === 'status') return void res.writeHead(Number(name)).end('no');
      if (kind === 'plain') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<html>not a camera</html>');
      if (kind === 'garbage') return void res.writeHead(200, { 'content-type': 'multipart/x-mixed-replace; boundary=of3dframe' }).end(Buffer.alloc(80 * 1024, 7));
      if (kind === 'whep' && name && whep.has(name)) {
        const plan = whep.get(name)!;
        if (req.method === 'DELETE') return void res.writeHead(200).end();
        if (plan.hang) return;
        if (plan.token && req.headers.authorization !== `Bearer ${plan.token}`) return void res.writeHead(401).end('unauthorised');
        if (req.headers['content-type'] !== 'application/sdp') return void res.writeHead(415).end();
        const status = plan.status ?? 201;
        res.writeHead(status, status === 201 ? { 'content-type': 'application/sdp', location: `/whep/${name}/session/1` } : {});
        return void res.end(plan.body ?? (status === 201 ? ANSWER_SDP : 'error'));
      }
      res.writeHead(404).end('not found');
    });
  });
  const serveStream = (name: string, plan: StreamPlan, res: ServerResponse) => {
    open.add(res);
    res.on('close', () => open.delete(res));
    res.writeHead(200, { 'content-type': 'multipart/x-mixed-replace; boundary=of3dframe', 'cache-control': 'no-store' });
    let i = 0;
    const send = () => {
      if (res.destroyed) return;
      if (plan.endAfter !== undefined && i >= plan.endAfter) {
        res.end('--of3dframe--\r\n');
        return;
      }
      if (plan.stallAfter !== undefined && i === plan.stallAfter) {
        const waiting = stalled.get(name) ?? [];
        waiting.push(() => {
          i++;
          send();
        });
        stalled.set(name, waiting);
        return;
      }
      const f = plan.frames[i % plan.frames.length]!;
      const head = `--of3dframe\r\nContent-Type: image/png\r\n${plan.lengths === false ? '' : `Content-Length: ${f.length}\r\n`}\r\n`;
      res.write(Buffer.concat([Buffer.from(head, 'latin1'), Buffer.from(f), Buffer.from('\r\n')]));
      i++;
      setTimeout(send, 1000 / plan.fps);
    };
    send();
  };
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    log,
    stream: (name, plan) => void streams.set(name, plan),
    whep: (name, plan) => void whep.set(name, plan),
    resume: (name) => {
      for (const f of stalled.get(name)?.splice(0) ?? []) f();
    },
    close: () =>
      new Promise((r) => {
        for (const res of open) res.destroy();
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}
