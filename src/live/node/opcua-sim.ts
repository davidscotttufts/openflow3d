// A small simulated PLC with an OPC UA server, for tests and for trying a
// bridge map without a plant (examples/live/sim-opcua-plc.mjs). Its variables
// are the ones you name ("Line1.CV01.State" is the node
// "nsu=urn:openflow3d:simulated-plc;s=Line1.CV01.State" in folders Line1 and CV01); you change their
// values from code, with a status if you like. It records the service
// requests it receives, so a test can check that a client only reads. Built on
// the optional package node-opcua. Node only. Not a PLC: do not expose it on
// a network (it listens on 127.0.0.1 by default).
import { type NodeOpcUa, loadNodeOpcUa } from './opcua-lib.js';

/** The data types a simulated variable can have. */
export type SimulatedOpcUaType = 'Boolean' | 'SByte' | 'Byte' | 'Int16' | 'UInt16' | 'Int32' | 'UInt32' | 'Int64' | 'UInt64' | 'Float' | 'Double' | 'String';
const TYPES: readonly SimulatedOpcUaType[] = ['Boolean', 'SByte', 'Byte', 'Int16', 'UInt16', 'Int32', 'UInt32', 'Int64', 'UInt64', 'Float', 'Double', 'String'];

export interface SimulatedOpcUaVariable {
  type: SimulatedOpcUaType;
  /** The starting value. */
  value: number | boolean | string;
}

export interface SimulatedOpcUaPlcOptions {
  /** The variables, by name: dots make folders ("Line1.CV01.State"). */
  variables: Record<string, SimulatedOpcUaVariable>;
  /** Host to listen on. Default 127.0.0.1 (this machine only). */
  host?: string;
  /** Port. Default 0: any free port (read `port` once listening); kept for a later `listen()` after `close()`. */
  port?: number;
  /** The namespace URI of its variables (namespace 1). Default "urn:openflow3d:simulated-plc". */
  namespaceUri?: string;
  /** User names and passwords it accepts. When given, anonymous sessions are refused. */
  users?: Record<string, string>;
  /** Require security: Basic256Sha256 with Sign or SignAndEncrypt only (and trust any client certificate). Default false: security None. */
  secure?: boolean;
  /** A folder for the server's certificate. Default a new temporary folder, removed by `close()`. */
  pki?: string;
}

/** Service requests the simulated PLC received, by name ("ReadRequest", "CreateMonitoredItemsRequest", ...). */
export type SimulatedOpcUaRequests = Record<string, number>;

const node = <T>(m: string): T => {
  const g = globalThis as { process?: { getBuiltinModule?: (m: string) => unknown } };
  const mod = g.process?.getBuiltinModule?.(m) as T | undefined;
  if (!mod) throw new Error(`SimulatedOpcUaPlc: needs Node 20.16 or newer (${m})`);
  return mod;
};

/**
 * A simulated PLC with an OPC UA server, for tests and examples.
 *
 *   const plc = new SimulatedOpcUaPlc({ variables: { 'Line1.CV01.State': { type: 'Int32', value: 1 } } });
 *   await plc.listen();                       // plc.endpoint: opc.tcp://127.0.0.1:<port>
 *   plc.set('Line1.CV01.State', 3);           // the conveyor faults
 *   plc.set('Line1.CV01.State', 3, 'bad');    // or its value is not known
 *   await plc.close();
 */
export class SimulatedOpcUaPlc {
  readonly host: string;
  readonly namespaceUri: string;
  /** Requests received since it was made, by service. */
  readonly requests: SimulatedOpcUaRequests = {};
  private readonly vars: Record<string, SimulatedOpcUaVariable>;
  private readonly values = new Map<string, { value: number | boolean | string; status: 'good' | 'uncertain' | 'bad' }>();
  private readonly opts: SimulatedOpcUaPlcOptions;
  private wantPort: number;
  private server: NodeOpcUa = null;
  private ua: NodeOpcUa = null;
  private nodes = new Map<string, NodeOpcUa>();
  private tmp: string | null = null;
  private boundPort = 0;
  private nsIndex = 0;

  constructor(opts: SimulatedOpcUaPlcOptions) {
    if (!opts || typeof opts !== 'object' || !opts.variables || typeof opts.variables !== 'object') throw new Error('SimulatedOpcUaPlc: give variables { "Line1.CV01.State": { type: "Int32", value: 1 } }');
    const names = Object.keys(opts.variables);
    if (!names.length) throw new Error('SimulatedOpcUaPlc: variables is empty');
    for (const [name, v] of Object.entries(opts.variables)) {
      if (!/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(name) || name.length > 200) throw new Error(`SimulatedOpcUaPlc: variable name "${name.slice(0, 50)}" must be words of letters, digits, _ or - joined by dots`);
      if (!v || !TYPES.includes(v.type)) throw new Error(`SimulatedOpcUaPlc: ${name}.type must be one of ${TYPES.join(', ')}`);
      if (names.some((n) => n.startsWith(`${name}.`))) throw new Error(`SimulatedOpcUaPlc: "${name}" is both a variable and a folder`);
      this.check(name, v.type, v.value);
      this.values.set(name, { value: v.value, status: 'good' });
    }
    if (opts.port !== undefined && !(Number.isInteger(opts.port) && opts.port >= 0 && opts.port <= 65535)) throw new Error(`SimulatedOpcUaPlc: port must be 0 to 65535, got ${String(opts.port)}`);
    if (opts.users !== undefined && (typeof opts.users !== 'object' || !Object.keys(opts.users).length)) throw new Error('SimulatedOpcUaPlc: users must be an object { name: password } with at least one user');
    this.vars = opts.variables;
    this.opts = opts;
    this.host = opts.host ?? '127.0.0.1';
    this.wantPort = opts.port ?? 0;
    this.namespaceUri = opts.namespaceUri ?? 'urn:openflow3d:simulated-plc';
  }

  private check(name: string, type: SimulatedOpcUaType, value: unknown): void {
    const ok = type === 'Boolean' ? typeof value === 'boolean' : type === 'String' ? typeof value === 'string' : typeof value === 'number' && Number.isFinite(value) && (type === 'Float' || type === 'Double' || Number.isInteger(value));
    if (!ok) throw new Error(`SimulatedOpcUaPlc: ${name} is ${type}; ${JSON.stringify(value)?.slice(0, 40)} does not fit`);
  }

  /** The port it listens on (after `listen()`). */
  get port(): number {
    return this.boundPort;
  }

  /** opc.tcp://host:port (after `listen()`). */
  get endpoint(): string {
    return `opc.tcp://${this.host}:${this.boundPort}`;
  }

  /** The node id of a variable: "ns=<index>;s=<name>" once listening (the index the server gave the namespace), else "nsu=<namespaceUri>;s=<name>". */
  nodeId(name: string): string {
    return this.nsIndex > 0 ? `ns=${this.nsIndex};s=${name}` : `nsu=${this.namespaceUri};s=${name}`;
  }

  /** The current value of a variable. */
  get(name: string): number | boolean | string {
    const v = this.values.get(name);
    if (!v) throw new Error(`SimulatedOpcUaPlc: no variable "${name}"`);
    return v.value;
  }

  /** Change a variable's value, and its status (default good). */
  set(name: string, value: number | boolean | string, status: 'good' | 'uncertain' | 'bad' = 'good'): void {
    const def = this.vars[name];
    if (!def) throw new Error(`SimulatedOpcUaPlc: no variable "${name}" (it has ${Object.keys(this.vars).slice(0, 10).join(', ')})`);
    this.check(name, def.type, value);
    this.values.set(name, { value, status });
    this.push(name);
  }

  private push(name: string): void {
    const n = this.nodes.get(name);
    const ua = this.ua;
    if (!n || !ua) return;
    const v = this.values.get(name)!;
    const status = v.status === 'good' ? ua.StatusCodes.Good : v.status === 'uncertain' ? ua.StatusCodes.UncertainLastUsableValue : ua.StatusCodes.BadSensorFailure;
    n.setValueFromSource(new ua.Variant({ dataType: ua.DataType[this.vars[name]!.type], value: v.value }), status, new Date());
  }

  /** Start the server. After `close()`, listens again on the same port (a restart). */
  async listen(): Promise<void> {
    if (this.server) return;
    const ua = await loadNodeOpcUa('SimulatedOpcUaPlc');
    this.ua = ua;
    const fs = node<{ mkdtempSync(p: string): string; rmSync(p: string, o: object): void }>('node:fs');
    const os = node<{ tmpdir(): string }>('node:os');
    const path = node<{ join(...p: string[]): string }>('node:path');
    let pki = this.opts.pki;
    if (pki === undefined) {
      this.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'of3d-opcua-plc-'));
      pki = this.tmp;
    }
    const cm = new ua.OPCUACertificateManager({ rootFolder: path.join(pki, 'pki'), automaticallyAcceptUnknownCertificate: true });
    const secure = !!this.opts.secure;
    const users = this.opts.users;
    const server = new ua.OPCUAServer({
      port: this.wantPort,
      host: this.host,
      hostname: this.host,
      serverCertificateManager: cm,
      userCertificateManager: cm,
      nodeset_filename: [ua.nodesets.standard],
      // Secure: Basic256Sha256 only, signed or encrypted. Otherwise None, and with users Basic256Sha256
      // too, which is what a password is encrypted with on a channel with no security.
      securityPolicies: secure ? [ua.SecurityPolicy.Basic256Sha256] : users ? [ua.SecurityPolicy.None, ua.SecurityPolicy.Basic256Sha256] : [ua.SecurityPolicy.None],
      securityModes: secure ? [ua.MessageSecurityMode.Sign, ua.MessageSecurityMode.SignAndEncrypt] : [ua.MessageSecurityMode.None],
      allowAnonymous: !users,
      ...(users ? { userManager: { isValidUser: (u: string, p: string) => Object.hasOwn(users, u) && users[u] === p } } : {}),
      serverInfo: { applicationName: { text: 'openflow3d simulated PLC' }, applicationUri: `${this.namespaceUri}:server` },
      buildInfo: { productName: 'openflow3d simulated PLC', manufacturerName: 'openflow3d (simulated)' },
    });
    server.on('request', (req: { constructor?: { name?: string }; schema?: { name?: string } }) => {
      const name = req?.schema?.name ?? req?.constructor?.name ?? '?';
      this.requests[name] = (this.requests[name] ?? 0) + 1;
    });
    await server.initialize();
    const space = server.engine.addressSpace;
    const ns = space.registerNamespace(this.namespaceUri);
    this.nsIndex = ns.index;
    const folders = new Map<string, NodeOpcUa>();
    const folderOf = (parts: string[]): NodeOpcUa => {
      if (!parts.length) return space.rootFolder.objects;
      const key = parts.join('.');
      let f = folders.get(key);
      if (!f) {
        f = ns.addObject({ organizedBy: folderOf(parts.slice(0, -1)), browseName: parts[parts.length - 1], nodeId: `s=${key}` });
        folders.set(key, f);
      }
      return f;
    };
    this.nodes.clear();
    for (const [name, def] of Object.entries(this.vars)) {
      const parts = name.split('.');
      const v = ns.addVariable({
        componentOf: folderOf(parts.slice(0, -1)),
        browseName: parts[parts.length - 1],
        nodeId: `s=${name}`,
        dataType: def.type,
        minimumSamplingInterval: 10,
      });
      this.nodes.set(name, v);
      this.push(name);
    }
    await server.start();
    this.server = server;
    this.boundPort = server.endpoints?.[0]?.port ?? this.wantPort;
    // A restart listens on the same port.
    this.wantPort = this.boundPort;
  }

  /** Stop the server (clients see the connection drop). */
  async close(): Promise<void> {
    const s = this.server;
    this.server = null;
    // Values set while it is down are kept, and served when it listens again.
    this.nodes.clear();
    if (s) await s.shutdown(0);
    if (this.tmp) {
      node<{ rmSync(p: string, o: object): void }>('node:fs').rmSync(this.tmp, { recursive: true, force: true });
      this.tmp = null;
    }
  }
}
