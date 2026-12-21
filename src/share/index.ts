// openflow3d/share: several people watch one simulation together. Runs are
// deterministic, so only shared state travels (the clock, who presents, the
// presenter's view), never the positions of loads. docs/share.md
export { ShareSession, systemClock, type ShareOptions, type ShareClock, type SharePeer, type ShareClockState, type ShareCorrection, type ShareStats, type ShareEvents } from './session.js';
export { broadcastChannelTransport, callbackTransport, relayTransport, type ShareTransport, type CallbackTransport, type RelayTransportOptions } from './transports.js';
export { attachView, type AttachViewOptions } from './view.js';
export {
  parseShareMessage,
  SHARE_LIMITS,
  type ShareMessage,
  type ShareMessageType,
  type ParsedShareMessage,
  type ShareLimits,
  type ShareLook,
  type ShareCamera,
  type ShareMode,
  type ShareViewMode,
  type ShareHeat,
  type Vec3,
} from './protocol.js';
