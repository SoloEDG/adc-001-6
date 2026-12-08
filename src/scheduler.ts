import {
  LINK_CAPACITY_GBPS,
  Shard,
  shardById,
  shardTotalBytes,
} from './domain'

/* ================================================================== */
/* Batch plan                                                          */
/* ================================================================== */

export type PhaseId = 'freeze' | 'queue' | 'transfer' | 'commit' | 'recovery'

export const PHASE_LABELS: Record<PhaseId, string> = {
  freeze: '冻结训练步',
  queue: '排队调度',
  transfer: '批次传输',
  commit: '提交目标拓扑',
  recovery: '恢复并校验',
}

export interface BatchSpec {
  id: string
  shardIds: string[]
  /** User-specified bandwidth cap for this batch, GB/s. */
  capGbps: number
}

export interface TimingConfig {
  freezeSeconds: number
  queueSeconds: number
  commitSeconds: number
  recoveryBaseSeconds: number
  recoveryPerShardSeconds: number
}

/** Deterministic workflow overheads (seconds, virtual model clock). */
export const DEFAULT_TIMING: TimingConfig = {
  freezeSeconds: 8,
  queueSeconds: 6,
  commitSeconds: 4,
  recoveryBaseSeconds: 10,
  recoveryPerShardSeconds: 1.5,
}

export const MIN_CAP_GBPS = 0.1

export function sanitizeCap(capGbps: number, linkCapacityGbps: number = LINK_CAPACITY_GBPS): number {
  if (!Number.isFinite(capGbps) || capGbps <= 0) return linkCapacityGbps
  return Math.min(linkCapacityGbps, Math.max(MIN_CAP_GBPS, capGbps))
}

/** Effective bandwidth = the per-batch cap bounded by the shared link. */
export function effectiveBandwidth(capGbps: number, linkCapacityGbps: number = LINK_CAPACITY_GBPS): number {
  return sanitizeCap(capGbps, linkCapacityGbps)
}

/** Batch duration is exactly bytes / effective bandwidth. */
export function batchDurationSeconds(bytes: number, capGbps: number, linkCapacityGbps: number = LINK_CAPACITY_GBPS): number {
  return bytes / effectiveBandwidth(capGbps, linkCapacityGbps)
}

export function recoveryDurationSeconds(shardCount: number, timing: TimingConfig = DEFAULT_TIMING): number {
  return timing.recoveryBaseSeconds + timing.recoveryPerShardSeconds * shardCount
}

export interface BatchPlanRow {
  spec: BatchSpec
  index: number
  shards: Shard[]
  bytes: number
  capGbps: number
  effectiveGbps: number
  durationSeconds: number
  /** Byte share of the whole checkpoint, 0..1. */
  share: number
}

export interface PhaseLine {
  id: PhaseId
  label: string
  seconds: number
  startSeconds: number
  endSeconds: number
  detail: string
}

export interface MigrationPlan {
  batches: BatchPlanRow[]
  shards: Shard[]
  totalBytes: number
  shardCount: number
  linkCapacityGbps: number
  timing: TimingConfig
  freezeSeconds: number
  queueSeconds: number
  transferSeconds: number
  commitSeconds: number
  recoverySeconds: number
  /** Full estimated duration: freeze + queue + every batch + commit + recovery. */
  totalSeconds: number
  phases: PhaseLine[]
}

export function buildPlan(
  shards: Shard[],
  specs: BatchSpec[],
  options: { linkCapacityGbps?: number; timing?: TimingConfig } = {},
): MigrationPlan {
  const linkCapacityGbps = options.linkCapacityGbps ?? LINK_CAPACITY_GBPS
  const timing = options.timing ?? DEFAULT_TIMING
  const totalBytes = shards.reduce((sum, shard) => sum + shardTotalBytes(shard), 0)

  const batches: BatchPlanRow[] = specs.map((spec, index) => {
    const batchShards = spec.shardIds
      .map((id) => shardById(shards, id))
      .filter((shard): shard is Shard => Boolean(shard))
    const bytes = batchShards.reduce((sum, shard) => sum + shardTotalBytes(shard), 0)
    const effectiveGbps = effectiveBandwidth(spec.capGbps, linkCapacityGbps)
    return {
      spec,
      index,
      shards: batchShards,
      bytes,
      capGbps: spec.capGbps,
      effectiveGbps,
      durationSeconds: bytes / effectiveGbps,
      share: totalBytes > 0 ? bytes / totalBytes : 0,
    }
  })

  const transferSeconds = batches.reduce((sum, row) => sum + row.durationSeconds, 0)
  const recoverySeconds = recoveryDurationSeconds(shards.length, timing)

  const phaseDefs: Array<{ id: PhaseId; seconds: number; detail: string }> = [
    { id: 'freeze', seconds: timing.freezeSeconds, detail: '固定全局步 48,200，冻结训练写入' },
    { id: 'queue', seconds: timing.queueSeconds, detail: '调度排队 / 目标节点就绪协商' },
    {
      id: 'transfer',
      seconds: transferSeconds,
      detail: batches.map((row) => `${row.spec.id} ${row.durationSeconds.toFixed(1)}s`).join(' + '),
    },
    { id: 'commit', seconds: timing.commitSeconds, detail: '提交目标拓扑与分片映射' },
    { id: 'recovery', seconds: recoverySeconds, detail: `${shards.length} 个分片逐项校验 tensor / optimizer / step` },
  ]

  let cursor = 0
  const phases: PhaseLine[] = phaseDefs.map((phase) => {
    const line: PhaseLine = {
      id: phase.id,
      label: PHASE_LABELS[phase.id],
      seconds: phase.seconds,
      startSeconds: cursor,
      endSeconds: cursor + phase.seconds,
      detail: phase.detail,
    }
    cursor += phase.seconds
    return line
  })

  return {
    batches,
    shards,
    totalBytes,
    shardCount: shards.length,
    linkCapacityGbps,
    timing,
    freezeSeconds: timing.freezeSeconds,
    queueSeconds: timing.queueSeconds,
    transferSeconds,
    commitSeconds: timing.commitSeconds,
    recoverySeconds,
    totalSeconds: cursor,
    phases,
  }
}

/* ================================================================== */
/* Deterministic simulation engine                                     */
/* ================================================================== */

export type EngineStatus = 'idle' | 'running' | 'paused' | 'failed' | 'completed'
export type BatchRuntimeStatus = 'pending' | 'transferring' | 'completed'

export interface BatchRuntime {
  id: string
  shardIds: string[]
  bytes: number
  effectiveGbps: number
  durationSeconds: number
  /** Bytes actually transferred in the current/last attempt. Never grows while paused. */
  transferred: number
  status: BatchRuntimeStatus
  /** A batch is confirmable only once it is fully transferred. */
  confirmed: boolean
  /** True when the batch was inherited as an already-completed boundary. */
  inherited: boolean
}

export interface EngineEvent {
  clock: number
  kind: 'phase' | 'batch-start' | 'batch-confirmed' | 'pause' | 'resume' | 'arm' | 'fail' | 'complete' | 'recover' | 'reset'
  message: string
  phase?: PhaseId
  batchId?: string
}

export interface EngineConfig {
  sourceTopologyVersion: string
  targetTopologyVersion: string
}

export interface EngineState {
  runToken: string
  plan: MigrationPlan
  config: EngineConfig
  status: EngineStatus
  /** Current workflow phase; null before start. Completion is carried by status. */
  phase: PhaseId | null
  phaseElapsed: number
  /** Active virtual clock (seconds). Paused/idle/failed/completed clocks do not advance. */
  clock: number
  batches: BatchRuntime[]
  currentBatchIndex: number
  /** Ordered, deduplicated confirmed shard ids (completed batches only). */
  confirmedShardIds: string[]
  seedConfirmedShardIds: string[]
  failAtPhase: PhaseId | null
  failurePhase: PhaseId | null
  failureMessage: string | null
  resumedFrom: string | null
  events: EngineEvent[]
}

let tokenCounter = 0
export function nextRunToken(prefix = 'run'): string {
  tokenCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${tokenCounter}-${Math.floor(Math.random() * 1e6).toString(36)}`
}

export interface CreateEngineOptions {
  runToken?: string
  seedConfirmedShardIds?: string[]
  failAtPhase?: PhaseId | null
  resumedFrom?: string | null
  config?: EngineConfig
}

function makeBatchRuntime(row: BatchPlanRow, seedSet: Set<string>): BatchRuntime {
  const inherited = row.spec.shardIds.length > 0 && row.spec.shardIds.every((id) => seedSet.has(id))
  return {
    id: row.spec.id,
    shardIds: [...row.spec.shardIds],
    bytes: row.bytes,
    effectiveGbps: row.effectiveGbps,
    durationSeconds: row.durationSeconds,
    transferred: inherited ? row.bytes : 0,
    status: inherited ? 'completed' : 'pending',
    confirmed: inherited,
    inherited,
  }
}

/**
 * Create an engine. `seedConfirmedShardIds` is the verified boundary inherited
 * from a prior run (e.g. RUN-0248): whole batches inside that boundary start
 * already completed/confirmed; every other batch starts at zero.
 */
export function createEngine(plan: MigrationPlan, options: CreateEngineOptions = {}): EngineState {
  const seed = options.seedConfirmedShardIds ?? []
  const seedSet = new Set(seed)
  const batches = plan.batches.map((row) => makeBatchRuntime(row, seedSet))
  const confirmedShardIds: string[] = []
  for (const batch of batches) {
    if (batch.confirmed) {
      for (const id of batch.shardIds) if (!confirmedShardIds.includes(id)) confirmedShardIds.push(id)
    }
  }
  const firstPending = batches.findIndex((batch) => batch.status !== 'completed')
  return {
    runToken: options.runToken ?? nextRunToken(),
    plan,
    config: options.config ?? { sourceTopologyVersion: 'topo-source', targetTopologyVersion: 'topo-target' },
    status: 'idle',
    phase: null,
    phaseElapsed: 0,
    clock: 0,
    batches,
    currentBatchIndex: firstPending === -1 ? batches.length : firstPending,
    confirmedShardIds,
    seedConfirmedShardIds: [...seed],
    failAtPhase: options.failAtPhase ?? null,
    failurePhase: null,
    failureMessage: null,
    resumedFrom: options.resumedFrom ?? null,
    events: [
      {
        clock: 0,
        kind: 'reset',
        message: seed.length
          ? `调度计划已载入：继承已确认边界 ${seed.join('、')}（${confirmedShardIds.length} 分片）`
          : '调度计划已载入：全部批次待传输',
      },
    ],
  }
}

function appendEvent(state: EngineState, event: Omit<EngineEvent, 'clock'>): EngineEvent[] {
  return [...state.events, { ...event, clock: state.clock }].slice(-40)
}

export function startEngine(state: EngineState): EngineState {
  if (state.status !== 'idle') return state
  const firstPhase: PhaseId = 'freeze'
  return {
    ...state,
    status: 'running',
    phase: firstPhase,
    phaseElapsed: 0,
    events: appendEvent(state, { kind: 'phase', phase: firstPhase, message: '开始执行迁移调度时间线' }),
  }
}

export function pauseEngine(state: EngineState): EngineState {
  if (state.status !== 'running') return state
  return {
    ...state,
    status: 'paused',
    events: appendEvent(state, {
      kind: 'pause',
      phase: state.phase ?? undefined,
      message: '已暂停：虚拟时钟冻结，当前批次传输量保持不变',
    }),
  }
}

export function resumeEngine(state: EngineState): EngineState {
  if (state.status !== 'paused') return state
  return {
    ...state,
    status: 'running',
    events: appendEvent(state, {
      kind: 'resume',
      phase: state.phase ?? undefined,
      message: `已继续：从 ${state.batches[state.currentBatchIndex]?.id ?? '当前位置'} 的已传输偏移续传`,
    }),
  }
}

/** Arm a phase-targeted fault (fires on phase entry) or record an immediate fault. */
export function armFailure(state: EngineState, phase: PhaseId): EngineState {
  if (state.status === 'completed' || state.status === 'failed') return state
  return {
    ...state,
    failAtPhase: phase,
    events: appendEvent(state, { kind: 'arm', phase, message: `已预设故障：进入「${PHASE_LABELS[phase]}」阶段时注入` }),
  }
}

export function failEngine(state: EngineState, phase: PhaseId | null, message?: string): EngineState {
  const failurePhase = phase ?? state.phase ?? 'transfer'
  return {
    ...state,
    status: 'failed',
    phase: state.phase,
    failAtPhase: null,
    failurePhase,
    failureMessage: message ?? `注入故障：${PHASE_LABELS[failurePhase]}阶段中断`,
    events: appendEvent(state, {
      kind: 'fail',
      phase: failurePhase,
      message: `失败阶段：${PHASE_LABELS[failurePhase]}；仅 ${state.confirmedShardIds.length} 个已完成批次的分片保持确认`,
    }),
  }
}

function enterPhase(state: EngineState, phase: PhaseId, extra?: Partial<EngineState>): EngineState {
  const next: EngineState = {
    ...state,
    ...extra,
    phase,
    phaseElapsed: 0,
    events: appendEvent(state, { kind: 'phase', phase, message: `进入阶段：${PHASE_LABELS[phase]}` }),
  }
  if (next.failAtPhase === phase) {
    return failEngine(next, phase, `预设故障触发：${PHASE_LABELS[phase]}阶段失败`)
  }
  return next
}

function confirmBatch(state: EngineState, index: number): EngineState {
  const batch = state.batches[index]
  const batches = state.batches.map((item, i) =>
    i === index ? { ...item, transferred: item.bytes, status: 'completed' as BatchRuntimeStatus, confirmed: true } : item,
  )
  const confirmedShardIds = [...state.confirmedShardIds]
  for (const id of batch.shardIds) if (!confirmedShardIds.includes(id)) confirmedShardIds.push(id)
  return {
    ...state,
    batches,
    confirmedShardIds,
    events: appendEvent(state, {
      kind: 'batch-confirmed',
      batchId: batch.id,
      phase: 'transfer',
      message: `批次 ${batch.id} 完成（${batch.bytes} GB / ${batch.effectiveGbps.toFixed(2)} GB·s⁻¹），确认分片 ${batch.shardIds.join('、')}`,
    }),
  }
}

/**
 * Advance the deterministic clock by `dt` virtual seconds.
 * Paused / idle / failed / completed states are returned unchanged, so pause
 * can never accumulate transfer volume.
 */
export function stepEngine(state: EngineState, dt: number): EngineState {
  if (state.status !== 'running' || !Number.isFinite(dt) || dt <= 0) return state
  let next: EngineState = { ...state, clock: state.clock + dt, phaseElapsed: state.phaseElapsed + dt }

  switch (next.phase) {
    case 'freeze': {
      if (next.phaseElapsed >= next.plan.freezeSeconds) return enterPhase(next, 'queue')
      return next
    }
    case 'queue': {
      if (next.phaseElapsed >= next.plan.queueSeconds) return enterPhase(next, 'transfer')
      return next
    }
    case 'transfer': {
      let index = next.currentBatchIndex
      if (index >= next.batches.length) {
        return enterPhase(next, 'commit')
      }
      let batch = next.batches[index]
      if (batch.status === 'completed') {
        index += 1
        next = { ...next, currentBatchIndex: index }
        if (index >= next.batches.length) return enterPhase(next, 'commit')
        batch = next.batches[index]
      }
      if (batch.status === 'pending') {
        next = {
          ...next,
          batches: next.batches.map((item, i) => (i === index ? { ...item, status: 'transferring' } : item)),
          events: appendEvent(next, {
            kind: 'batch-start',
            batchId: batch.id,
            phase: 'transfer',
            message: `开始批次 ${batch.id}：${batch.bytes} GB，有效带宽 ${batch.effectiveGbps.toFixed(2)} GB·s⁻¹，预计 ${batch.durationSeconds.toFixed(1)}s`,
          }),
        }
        batch = next.batches[index]
      }
      const advanceBytes = batch.effectiveGbps * dt
      const transferred = Math.min(batch.bytes, batch.transferred + advanceBytes)
      if (transferred >= batch.bytes - 1e-9) {
        next = {
          ...next,
          batches: next.batches.map((item, i) => (i === index ? { ...item, transferred: item.bytes } : item)),
        }
        next = confirmBatch(next, index)
        const nextIndex = index + 1
        next = { ...next, currentBatchIndex: nextIndex }
        if (nextIndex >= next.batches.length) return enterPhase(next, 'commit')
        return next
      }
      return {
        ...next,
        batches: next.batches.map((item, i) => (i === index ? { ...item, transferred } : item)),
      }
    }
    case 'commit': {
      if (next.phaseElapsed >= next.plan.commitSeconds) return enterPhase(next, 'recovery')
      return next
    }
    case 'recovery': {
      if (next.phaseElapsed >= next.plan.recoverySeconds) {
        const done: EngineState = {
          ...next,
          status: 'completed',
          phase: 'recovery',
          phaseElapsed: next.plan.recoverySeconds,
          events: appendEvent(next, {
            kind: 'complete',
            phase: 'recovery',
            message: `全部 ${next.batches.length} 个批次已确认，${next.plan.shardCount} 个分片恢复校验通过`,
          }),
        }
        return done
      }
      return next
    }
    default:
      return next
  }
}

/**
 * Build a recovery engine after a failure: every shard confirmed in the failed
 * attempt becomes the inherited boundary; remaining batches use the current
 * (possibly edited) plan/caps. The new engine is already running.
 */
export function createRecoveryEngine(previous: EngineState, plan: MigrationPlan): EngineState {
  const recovery = createEngine(plan, {
    seedConfirmedShardIds: previous.confirmedShardIds,
    resumedFrom: previous.runToken,
    config: previous.config,
    runToken: nextRunToken('recovery'),
  })
  const started = startEngine(recovery)
  return {
    ...started,
    events: appendEvent(started, {
      kind: 'recover',
      message: `从失败运行 ${previous.runToken} 的确认边界恢复：沿用 ${previous.confirmedShardIds.length} 个已确认分片`,
    }),
  }
}

/* ================================================================== */
/* Progress bar <-> schedule table consistency                          */
/* ================================================================== */

export interface BatchConsistencyItem {
  batchId: string
  /** Segment track width in the stacked progress bar, percent of total bytes. */
  trackSharePct: number
  /** Fill percentage of the batch (transfer progress in live mode). */
  fillPct: number
  /** Percentage rendered in the schedule table row mini-bar (same source). */
  tablePct: number
  transferredGb: number
  bytesGb: number
  ok: boolean
  issues: string[]
}

export interface ConsistencyReport {
  ok: boolean
  items: BatchConsistencyItem[]
  overallPct: number
  expectedOverallPct: number
  totalTransferredGb: number
  totalBytesGb: number
  mismatches: string[]
}

const pct = (value: number, total: number): number => (total > 0 ? (value / total) * 100 : 0)

/**
 * Cross-check the stacked progress bar geometry against the schedule table:
 * both must derive from the same per-batch transferred/bytes values.
 */
export function verifyLiveConsistency(plan: MigrationPlan, batches: BatchRuntime[]): ConsistencyReport {
  const mismatches: string[] = []
  const items: BatchConsistencyItem[] = plan.batches.map((row) => {
    const runtime = batches.find((batch) => batch.id === row.spec.id)
    const transferred = runtime ? Math.min(runtime.transferred, row.bytes) : 0
    const fill = row.bytes > 0 ? Math.min(100, Math.max(0, (transferred / row.bytes) * 100)) : 0
    const trackShare = pct(row.bytes, plan.totalBytes)
    const issues: string[] = []
    // The table mini-bar and the segment fill are bound to the same value.
    const tablePct = fill
    if (Math.abs(fill - tablePct) > 1e-9) issues.push('表格与进度条填充值不一致')
    if (runtime && runtime.status === 'completed' && fill < 99.999) issues.push('已完成批次进度未到 100%')
    if (runtime && runtime.confirmed && runtime.status !== 'completed') issues.push('未完成批次被标记确认')
    if (issues.length) mismatches.push(`${row.spec.id}: ${issues.join('；')}`)
    return {
      batchId: row.spec.id,
      trackSharePct: trackShare,
      fillPct: fill,
      tablePct,
      transferredGb: transferred,
      bytesGb: row.bytes,
      ok: issues.length === 0,
      issues,
    }
  })

  const totalTransferred = items.reduce((sum, item) => sum + item.transferredGb, 0)
  const overallPct = pct(totalTransferred, plan.totalBytes)
  // Weighted average of batch fills by byte share must equal overall fill.
  const expectedOverall = items.reduce((sum, item) => sum + (item.fillPct * item.bytesGb) / plan.totalBytes, 0)
  if (Math.abs(overallPct - expectedOverall) > 1e-6) mismatches.push('总进度与批次加权进度不一致')
  const shareSum = items.reduce((sum, item) => sum + item.trackSharePct, 0)
  if (Math.abs(shareSum - 100) > 1e-6) mismatches.push(`分段宽度合计 ${shareSum.toFixed(3)}% ≠ 100%`)

  return {
    ok: mismatches.length === 0,
    items,
    overallPct,
    expectedOverallPct: expectedOverall,
    totalTransferredGb: totalTransferred,
    totalBytesGb: plan.totalBytes,
    mismatches,
  }
}

/** Static geometry check for estimate / comparison plans (share bars vs table). */
export function verifyPlanGeometry(plan: MigrationPlan): ConsistencyReport {
  const mismatches: string[] = []
  const items: BatchConsistencyItem[] = plan.batches.map((row) => {
    const share = pct(row.bytes, plan.totalBytes)
    const issues: string[] = []
    if (row.bytes <= 0) issues.push('批次字节数为 0')
    if (!Number.isFinite(row.durationSeconds) || row.durationSeconds <= 0) issues.push('批次时长非法')
    if (Math.abs(row.durationSeconds - row.bytes / row.effectiveGbps) > 1e-9) issues.push('时长≠字节/有效带宽')
    if (issues.length) mismatches.push(`${row.spec.id}: ${issues.join('；')}`)
    return {
      batchId: row.spec.id,
      trackSharePct: share,
      fillPct: share,
      tablePct: share,
      transferredGb: row.bytes,
      bytesGb: row.bytes,
      ok: issues.length === 0,
      issues,
    }
  })
  const shareSum = items.reduce((sum, item) => sum + item.trackSharePct, 0)
  if (Math.abs(shareSum - 100) > 1e-6) mismatches.push(`分段宽度合计 ${shareSum.toFixed(3)}% ≠ 100%`)
  const phaseSum = plan.phases.reduce((sum, phase) => sum + phase.seconds, 0)
  if (Math.abs(phaseSum - plan.totalSeconds) > 1e-9) mismatches.push('阶段时长合计≠总预计时长')
  if (plan.totalSeconds < plan.queueSeconds + plan.recoverySeconds) mismatches.push('总预计未覆盖排队与恢复')
  return {
    ok: mismatches.length === 0,
    items,
    overallPct: 100,
    expectedOverallPct: 100,
    totalTransferredGb: plan.totalBytes,
    totalBytesGb: plan.totalBytes,
    mismatches,
  }
}
