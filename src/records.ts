import {
  CheckpointSummary,
  CapacityReport,
  buildSourceTopology,
  buildTargetTopology,
  evaluateCapacity,
  summarizeCheckpoint,
  seedShards,
  TopologyVersion,
} from './domain'
import {
  buildPlan,
  BatchRuntime,
  EngineState,
  PHASE_LABELS,
  PhaseId,
  MigrationPlan,
} from './scheduler'
import { DEFAULT_LAB_SPECS, LAB_INHERITED_CONFIRMED } from './lab'

/* ================================================================== */
/* Run records — append-only snapshots                                  */
/* ================================================================== */

export interface RecordedBatchStrategy {
  id: string
  shardIds: string[]
  bytesGb: number
  capGbps: number
  effectiveGbps: number
  durationSeconds: number
}

export interface StatusSummary {
  engineStatus: EngineState['status']
  phase: PhaseId | null
  phaseLabel: string
  batchTotal: number
  batchesConfirmed: number
  shardTotal: number
  shardsConfirmed: number
  bytesTotalGb: number
  bytesTransferredGb: number
  progressPct: number
  paused: boolean
  failed: boolean
}

export interface RecoveryConclusion {
  recoverable: boolean
  title: string
  text: string
}

export interface RunRecord {
  id: string
  seq: number
  createdAt: string
  finishedAt: string | null
  trigger: 'seed' | 'manual' | 'recovery'
  status: 'completed' | 'failed'
  sourceTopology: TopologyVersion
  targetTopology: TopologyVersion
  checkpoint: CheckpointSummary
  strategy: {
    linkCapacityGbps: number
    timing: MigrationPlan['timing']
    batches: RecordedBatchStrategy[]
    estimatedTotalSeconds: number
    queueSeconds: number
    recoverySeconds: number
  }
  confirmedShards: string[]
  failurePhase: PhaseId | null
  failurePhaseLabel: string | null
  elapsedSeconds: number | null
  capacity: CapacityReport
  statusSummary: StatusSummary
  recovery: RecoveryConclusion
  recoveredFrom: string | null
  note: string
}

export function buildStatusSummary(engine: EngineState): StatusSummary {
  const batchesConfirmed = engine.batches.filter((batch) => batch.confirmed).length
  const bytesTransferred = engine.batches.reduce((sum, batch) => sum + Math.min(batch.transferred, batch.bytes), 0)
  const bytesTotal = engine.plan.totalBytes
  const phaseLabel = engine.status === 'completed'
    ? '已完成'
    : engine.status === 'failed'
      ? `失败于${engine.failurePhase ? PHASE_LABELS[engine.failurePhase] : '未知阶段'}`
      : engine.status === 'paused'
        ? `已暂停 · ${engine.phase ? PHASE_LABELS[engine.phase] : ''}`
        : engine.status === 'running' && engine.phase
          ? PHASE_LABELS[engine.phase]
          : '待调度'
  return {
    engineStatus: engine.status,
    phase: engine.phase,
    phaseLabel,
    batchTotal: engine.batches.length,
    batchesConfirmed,
    shardTotal: engine.plan.shardCount,
    shardsConfirmed: engine.confirmedShardIds.length,
    bytesTotalGb: bytesTotal,
    bytesTransferredGb: bytesTransferred,
    progressPct: bytesTotal > 0 ? (bytesTransferred / bytesTotal) * 100 : 0,
    paused: engine.status === 'paused',
    failed: engine.status === 'failed',
  }
}

export function buildRecoveryConclusion(
  confirmedShards: string[],
  allShardIds: string[],
  failurePhase: PhaseId | null,
  capacity: CapacityReport,
): RecoveryConclusion {
  const confirmed = new Set(confirmedShards)
  const missing = allShardIds.filter((id) => !confirmed.has(id))
  if (missing.length === 0) {
    return {
      recoverable: true,
      title: '恢复结论：可恢复（全部确认）',
      text: `${allShardIds.length} 个分片均已由完成批次确认，checkpoint 摘要与目标摘要一致，可在目标拓扑恢复训练步 48,200。`,
    }
  }
  const phaseText = failurePhase ? `失败阶段为「${PHASE_LABELS[failurePhase]}」` : '运行尚未完成'
  const capacityText = capacity.ok
    ? '目标容量预检通过。'
    : `目标容量预检未通过：${capacity.overloaded.map((node) => `${node.nodeId} ${node.usedGb}/${node.capacityGb} GB`).join('、')}，扩容后再恢复。`
  return {
    recoverable: true,
    title: '恢复结论：可从确认边界恢复',
    text: `${phaseText}；已确认 ${confirmedShards.length}/${allShardIds.length} 分片（${confirmedShards.join('、') || '无'}），未确认 ${missing.join('、')} 的批次将重传，已确认分片不重复传输。${capacityText}`,
  }
}

function strategySnapshot(plan: MigrationPlan): RunRecord['strategy'] {
  return {
    linkCapacityGbps: plan.linkCapacityGbps,
    timing: { ...plan.timing },
    batches: plan.batches.map((row) => ({
      id: row.spec.id,
      shardIds: [...row.spec.shardIds],
      bytesGb: row.bytes,
      capGbps: row.capGbps,
      effectiveGbps: row.effectiveGbps,
      durationSeconds: row.durationSeconds,
    })),
    estimatedTotalSeconds: plan.totalSeconds,
    queueSeconds: plan.queueSeconds,
    recoverySeconds: plan.recoverySeconds,
  }
}

export interface BuildRecordInput {
  id: string
  seq: number
  engine: EngineState
  nodeCount: number
  partitioned: boolean
  trigger: RunRecord['trigger']
  createdAt?: string
  finishedAt?: string
  note?: string
}

/** Snapshot an immutable run record from a terminal engine state. */
export function buildRunRecord(input: BuildRecordInput): RunRecord {
  const { engine } = input
  const sourceTopology = buildSourceTopology(seedShards)
  const targetTopology = buildTargetTopology(input.nodeCount, input.partitioned, seedShards)
  const checkpoint = summarizeCheckpoint(seedShards)
  const capacity = evaluateCapacity(targetTopology, seedShards)
  const statusSummary = buildStatusSummary(engine)
  const recovery = buildRecoveryConclusion(engine.confirmedShardIds, seedShards.map((shard) => shard.id), engine.failurePhase, capacity)
  return {
    id: input.id,
    seq: input.seq,
    createdAt: input.createdAt ?? new Date().toISOString(),
    finishedAt: input.finishedAt ?? new Date().toISOString(),
    trigger: input.trigger,
    status: engine.status === 'completed' ? 'completed' : 'failed',
    sourceTopology,
    targetTopology,
    checkpoint,
    strategy: strategySnapshot(engine.plan),
    confirmedShards: [...engine.confirmedShardIds],
    failurePhase: engine.failurePhase,
    failurePhaseLabel: engine.failurePhase ? PHASE_LABELS[engine.failurePhase] : null,
    elapsedSeconds: engine.clock,
    capacity,
    statusSummary,
    recovery,
    recoveredFrom: engine.resumedFrom,
    note: input.note ?? (engine.status === 'completed' ? '调度时间线全部阶段完成' : engine.failureMessage ?? '运行终止'),
  }
}

/* ------------------------------------------------------------------ */
/* Seed history: RUN-0248 (the interrupted attempt shown in the shell). */
/* ------------------------------------------------------------------ */

export function createSeedRecords(): RunRecord[] {
  const plan = buildPlan(seedShards, DEFAULT_LAB_SPECS)
  // Reconstruct the RUN-0248 terminal engine view without running the clock.
  const engine: EngineState = {
    runToken: 'seed-run-0248',
    plan,
    config: {
      sourceTopologyVersion: buildSourceTopology(seedShards).version,
      targetTopologyVersion: buildTargetTopology(4, true, seedShards).version,
    },
    status: 'failed',
    phase: 'transfer',
    phaseElapsed: 0,
    clock: 41.6,
    batches: plan.batches.map((row): BatchRuntime => {
      const base = {
        id: row.spec.id,
        shardIds: [...row.spec.shardIds],
        bytes: row.bytes,
        effectiveGbps: row.effectiveGbps,
        durationSeconds: row.durationSeconds,
      }
      if (row.spec.id === 'B-01') {
        return { ...base, transferred: row.bytes, status: 'completed', confirmed: true, inherited: true }
      }
      if (row.spec.id === 'B-02') {
        // Failed mid-batch: partial transfer is NOT confirmed.
        const partial = Math.round(row.bytes * 0.42 * 10) / 10
        return { ...base, transferred: partial, status: 'transferring', confirmed: false, inherited: false }
      }
      return { ...base, transferred: 0, status: 'pending', confirmed: false, inherited: false }
    }),
    currentBatchIndex: 1,
    confirmedShardIds: [...LAB_INHERITED_CONFIRMED],
    seedConfirmedShardIds: [...LAB_INHERITED_CONFIRMED],
    failAtPhase: null,
    failurePhase: 'transfer',
    failureMessage: '模拟中断：传输阶段连接重置，停在 B-02 未确认边界',
    resumedFrom: null,
    events: [],
  }
  const record = buildRunRecord({
    id: 'RUN-0248',
    seq: 248,
    engine,
    nodeCount: 4,
    partitioned: true,
    trigger: 'seed',
    createdAt: '2026-12-08T09:41:03.000Z',
    finishedAt: '2026-12-08T09:41:45.000Z',
    note: '基线快照：02/04 阶段中断，仅 B-01（S0、S1）完成并确认',
  })
  return [record]
}

/* ------------------------------------------------------------------ */
/* Append-only localStorage log                                        */
/* ------------------------------------------------------------------ */

const STORAGE_KEY = 'adc001.runLog.v1'

export function loadRecords(): RunRecord[] | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as RunRecord[]
    if (!Array.isArray(parsed)) return null
    return parsed
  } catch {
    return null
  }
}

export function persistRecords(records: RunRecord[]): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records))
  } catch {
    // Storage may be unavailable (private mode / quota); in-memory log still works.
  }
}

export function nextRunId(records: RunRecord[]): { id: string; seq: number } {
  const maxSeq = records.reduce((max, record) => Math.max(max, record.seq), 248)
  const seq = maxSeq + 1
  return { seq, id: `RUN-${String(seq).padStart(4, '0')}` }
}

/** Append a record without mutating any previous record. */
export function appendRecord(records: RunRecord[], record: RunRecord): RunRecord[] {
  return [...records, record]
}
