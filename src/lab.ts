import { seedShards, buildSourceTopology, buildTargetTopology } from './domain'
import { BatchSpec, createEngine, EngineState, MigrationPlan, buildPlan, PhaseId } from './scheduler'

/**
 * Default lab batch strategy over checkpoint-48200's six shards:
 * three batches of two shards. Caps are user-editable per batch.
 */
export const DEFAULT_LAB_SPECS: BatchSpec[] = [
  { id: 'B-01', shardIds: ['S0', 'S1'], capGbps: 6.0 },
  { id: 'B-02', shardIds: ['S2', 'S3'], capGbps: 7.2 },
  { id: 'B-03', shardIds: ['S4', 'S5'], capGbps: 5.0 },
]

/** Shards confirmed by the historical RUN-0248 attempt (batch B-01). */
export const LAB_INHERITED_CONFIRMED: string[] = ['S0', 'S1']

export const DEFAULT_NODE_COUNT = 4
export const DEFAULT_PARTITIONED = true

export function createLabPlan(caps?: Record<string, number>): MigrationPlan {
  const specs = DEFAULT_LAB_SPECS.map((spec) =>
    caps && Object.prototype.hasOwnProperty.call(caps, spec.id) ? { ...spec, capGbps: caps[spec.id] as number } : spec,
  )
  return buildPlan(seedShards, specs)
}

/**
 * Initial workbench engine: the interrupted RUN-0248 boundary is inherited,
 * so B-01 (S0,S1) starts as a completed+confirmed batch. The user runs the
 * scheduler to transfer B-02/B-03; "从头重排" builds a zero-boundary engine.
 */
export function createLabEngine(
  plan: MigrationPlan = createLabPlan(),
  nodeCount: number = DEFAULT_NODE_COUNT,
  partitioned: boolean = DEFAULT_PARTITIONED,
  options: { failAtPhase?: PhaseId | null } = {},
): EngineState {
  return createEngine(plan, {
    seedConfirmedShardIds: LAB_INHERITED_CONFIRMED,
    failAtPhase: options.failAtPhase ?? null,
    config: {
      sourceTopologyVersion: buildSourceTopology(seedShards).version,
      targetTopologyVersion: buildTargetTopology(nodeCount, partitioned, seedShards).version,
    },
  })
}

/** Clean engine with no inherited confirmation (every batch must complete). */
export function createFreshEngine(plan: MigrationPlan, nodeCount: number, partitioned: boolean): EngineState {
  return createEngine(plan, {
    seedConfirmedShardIds: [],
    config: {
      sourceTopologyVersion: buildSourceTopology(seedShards).version,
      targetTopologyVersion: buildTargetTopology(nodeCount, partitioned, seedShards).version,
    },
  })
}
