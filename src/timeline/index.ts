// openflow3d/timeline (experimental): a timeline file of keyframed values on
// tracks. Each track animates one property by an address the consumer
// understands; `evaluateTimeline` is a pure function of time. Checks with
// JSON paths, exact frame times, and edits that return a new timeline. Node
// and browser, no three.js, no DOM. Not part of openflow3d.js or any page bundle.
export {
  TIMELINE_CURVES,
  TIMELINE_FIELDS,
  TIMELINE_LIMITS,
  TIMELINE_VALUE_KINDS,
  type Timeline,
  type TimelineBezier,
  type TimelineClip,
  type TimelineCurve,
  type TimelineKey,
  type TimelineMarker,
  type TimelineOutside,
  type TimelineTrack,
  type TimelineValue,
  type TimelineValueKind,
} from './spec.js';
export { bezierEase, curveAt, isStepCurve, isTimelineCurve } from './curve.js';
export { clipLocalTime, evaluateTimeline, evaluateTrack, frameAt, keysAt, snapToFrame, timelineColor, timelineFrameCount, timelineFrames } from './evaluate.js';
export { type TimelineIssue, assertTimeline, validateTimeline } from './validate.js';
export { timelineJsonSchema } from './schema.js';
export { type ClipRef, type KeyRef, addClip, addKey, addTrack, keyIndexAt, moveClip, moveKey, removeClip, removeKey, removeTrack, setKey } from './edits.js';
