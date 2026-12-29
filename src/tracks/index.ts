/**
 * openflow3d/tracks: what really happened on the floor. Tag positions from a
 * location system (a generic JSON message or omlox Locations), live cards per
 * tag, recordings, gaps, jumps and stale tags, and the paths, occupancy and
 * dwell grids and movement figures from them, for a real recording and a
 * simulation's alike (docs/tracks.md). Experimental (v1.x).
 */
export { readTagMessage, TRACK_LIMITS, type TagPosition, type TagMessage, type ReadResult, type OmloxOptions } from './messages.js';
export { validateTagMap, maxSpeedOf, TAG_KINDS, DEFAULT_MAX_SPEED, type TagMap, type TagInfo, type TagKind } from './tags.js';
export { LiveTracks, type LiveTracksOptions, type TagCard, type TrackApplyResult } from './live.js';
export { validateRecording, recordingSpan, positionAt, positionsAt, trackIssues, type TracksRecording, type TrackPoint, type TrackIssue } from './recording.js';
export { trackPaths, trackGrid, trackMovement, compareMovement, STILL_SPEED, type TrackFilter, type TrackPath, type TrackGrid, type TagMovement, type MovementComparison } from './analysis.js';
export { recordSimTracks, simPositions, SimTracksRecorder, type SimPosition, type SimTracksOptions } from './from-sim.js';
export { readTracksCsv, type ReadTracksCsvOptions, type TracksCsvResult } from './csv.js';
export { TracksPlayer } from './player.js';
export { tagPositionsJsonSchema, tagMapJsonSchema, tracksJsonSchema } from './schema.js';
export { TRACKS_SUMMARY_TOOL, checkTracksSummaryArgs, tracksSummaryAnswer, type TracksSummaryArgs } from './tool.js';
