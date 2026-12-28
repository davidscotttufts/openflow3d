// openflow3d/ai: agents, recorded and replayed decisions, and outside deciders
// (people, language models, learning agents) that keep runs reproducible.
import '../core/aisle-stages.js';
export { fleetAgents, crewAgents, type Agent, type AgentKind, type AttributeMaker, type VehicleAgentPolicy, type PersonAgentPolicy, type FleetAgents, type FleetAgentsOptions, type CrewAgents, type CrewAgentsOptions } from './agents.js';
export { recordPolicy, replayPolicy, ReplayCursor, type ReplayCursorOptions, DivergenceError, observationDigest, emptyLog, DECISION_POINTS, type DecisionLog, type DecisionRecord } from './record.js';
export { DecisionDriver, runDecisions, runDecisionsSync, type DecisionDriverOptions, type DecisionRequest, type DecisionAnswer, type DriverPoint, type AssignView, type ChooseTaskView, type StationView, type Decider } from './driver.js';
export { languageModelDecider, decisionPrompt, parseDecision, type LanguageModel, type LanguageModelDecider, type LanguageModelDeciderOptions, type DeciderStats } from './llm.js';
export { agentMarkers, nearMissMarkers, decisionMarkers, combineMarkers, type AgentMarker, type AgentState, type AgentMarkerOptions } from './overlays.js';
export { ScenarioEnv, ENV_FEATURES, defaultRewardCounters, type EnvOptions, type EnvStep, type EnvDecision, type RewardSpec } from './env.js';
export { modelDecider, type ScoreModel } from './model.js';
export { applyVariables, decodeValue, evaluateBatch, CmaEs, optimize, type DecisionVariable, type EvaluateOptions, type Evaluation, type CmaOptions, type OptimizeOptions, type OptimizeResult } from './optimize.js';
export { FlowMonitor, sanityChecks, mmcReference, type SanityCheck, type CheckStatus, type QueueReference } from './checks.js';
export { conservation, conservationLine, type Conservation } from './conservation.js';
export { diffScenarios, type ScenarioChange } from './diff.js';
export { fitGaussianProcess, surrogateSearch, type Surrogate, type GaussianProcess, type SurrogateSearchOptions, type SurrogateSearchResult } from './surrogate.js';
export { drain, runSteps, type StepOptions, type StepProgress, type Steps } from '../core/steps.js';
export { proveScenario, proveScenarioAsync, proveScenarioSteps, verifyProof, proofReport, proofDigest, engineSelfTest, PROOF_FORMAT, PROOF_ENGINE, PROOF_REVISION, type Proof, type ProofCheck, type ProofKpi, type ProofOptions, type ProofStatus, type ProofVerification, type ExternalReference, type SelfTestRow } from './proof.js';
export { sizeLine, sizingScenario, type SizingBrief, type SizingResult, type SizingTrial } from './sizing.js';
