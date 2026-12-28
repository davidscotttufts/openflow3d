// openflow3d/assistant (experimental): an assistant that works on the page's
// scenario with the simulation tools, through the host's own model call. No
// DOM, no SDK, no key: browsers, workers and Node. The panel is in
// openflow3d/assistant/react.
import '../core/aisle-stages.js';
export {
  Assistant,
  ASSISTANT_INSTRUCTIONS,
  ASSISTANT_TOOLS,
  APPLY_SCENARIO,
  CURRENT_SCENARIO,
  DEFAULT_ASSISTANT_LIMITS,
  type AssistantEntry,
  type AssistantLimits,
  type AssistantOptions,
  type AssistantState,
  type ChatFunction,
  type ChatMessage,
  type ChatReply,
  type NoticeCode,
  type Proposal,
  type ToolCall,
  type TurnResult,
} from './assistant.js';
export { SIMULATION_TOOLS, SIMULATION_TOOL_DEFS, ToolLimitError, checkToolArguments, runSimulationTool, type AssistantTool, type SimulationToolName, type ToolLimits } from './tools.js';
export type { ToolProvenance } from './provenance.js';
export { inThreadToolRunner, serveAssistantTools, workerToolRunner, type ToolRunner, type WorkerToolRunnerOptions } from './worker.js';
export { scriptedChat, type ScriptStep, type ScriptedChat } from './scripted.js';
