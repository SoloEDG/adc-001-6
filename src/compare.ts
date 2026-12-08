import { seedShards, Shard } from './domain'
import { BatchSpec, buildPlan, MigrationPlan, verifyPlanGeometry, ConsistencyReport } from './scheduler'

/*
 * Two shard groups of different granularity, engineered to carry the SAME
 * total checkpoint bytes (324 GB, tensor 108 + optimizer 216):
 *
 *   分片组 A — 3 个粗分片，每个 36 GB weights + 72 GB state = 108 GB
 *   分片组 B — 6 个细分片（checkpoint-48200 原始种子），合计 324 GB
 *
 * Each group runs a different batch strategy with user-editable caps.
 */

export const GROUP_A_SHARDS: Shard[] = [
  { id: 'A1', bytes: 36, optimizerBytes: 72, tensorHash: 'c0a1-11' },
  { id: 'A2', bytes: 36, optimizerBytes: 72, tensorHash: 'c0a2-22' },
  { id: 'A3', bytes: 36, optimizerBytes: 72, tensorHash: 'c0a3-33' },
]

export const GROUP_B_SHARDS: Shard[] = seedShards

export type CompareGroupKey = 'A' | 'B'

export interface StrategyPreset {
  id: string
  label: string
  build: () => BatchSpec[]
}

export const GROUP_A_PRESETS: StrategyPreset[] = [
  {
    id: 'a-coarse-full',
    label: '3 批 · 每片一批 · 满速 7.2',
    build: () => [
      { id: 'A-B1', shardIds: ['A1'], capGbps: 7.2 },
      { id: 'A-B2', shardIds: ['A2'], capGbps: 7.2 },
      { id: 'A-B3', shardIds: ['A3'], capGbps: 7.2 },
    ],
  },
  {
    id: 'a-coarse-throttle',
    label: '3 批 · 每片一批 · 限速 4.0',
    build: () => [
      { id: 'A-B1', shardIds: ['A1'], capGbps: 4 },
      { id: 'A-B2', shardIds: ['A2'], capGbps: 4 },
      { id: 'A-B3', shardIds: ['A3'], capGbps: 4 },
    ],
  },
  {
    id: 'a-single-batch',
    label: '1 批 · 整组打包 · 上限 6.0',
    build: () => [{ id: 'A-B1', shardIds: ['A1', 'A2', 'A3'], capGbps: 6 }],
  },
]

export const GROUP_B_PRESETS: StrategyPreset[] = [
  {
    id: 'b-two-balanced',
    label: '2 批 · 每批 3 片 · 上限 6.0',
    build: () => [
      { id: 'B-B1', shardIds: ['S0', 'S1', 'S2'], capGbps: 6 },
      { id: 'B-B2', shardIds: ['S3', 'S4', 'S5'], capGbps: 6 },
    ],
  },
  {
    id: 'b-six-per-shard',
    label: '6 批 · 每片一批 · 满速 7.2',
    build: () => [
      { id: 'B-B1', shardIds: ['S0'], capGbps: 7.2 },
      { id: 'B-B2', shardIds: ['S1'], capGbps: 7.2 },
      { id: 'B-B3', shardIds: ['S2'], capGbps: 7.2 },
      { id: 'B-B4', shardIds: ['S3'], capGbps: 7.2 },
      { id: 'B-B5', shardIds: ['S4'], capGbps: 7.2 },
      { id: 'B-B6', shardIds: ['S5'], capGbps: 7.2 },
    ],
  },
  {
    id: 'b-three-pairs',
    label: '3 批 · 每批 2 片 · 上限 5.0',
    build: () => [
      { id: 'B-B1', shardIds: ['S0', 'S1'], capGbps: 5 },
      { id: 'B-B2', shardIds: ['S2', 'S3'], capGbps: 5 },
      { id: 'B-B3', shardIds: ['S4', 'S5'], capGbps: 5 },
    ],
  },
]

export interface CompareGroup {
  key: CompareGroupKey
  name: string
  granularity: string
  shards: Shard[]
  specs: BatchSpec[]
  plan: MigrationPlan
  geometry: ConsistencyReport
  presetId: string
}

export interface ComparisonResult {
  groupA: CompareGroup
  groupB: CompareGroup
  bytesEqual: boolean
  totalBytesA: number
  totalBytesB: number
  deltaSeconds: number
  faster: CompareGroupKey | 'tie'
  transferDeltaSeconds: number
  recoveryDeltaSeconds: number
  explanation: string[]
}

export function buildCompareGroup(
  key: CompareGroupKey,
  specs: BatchSpec[],
  presetId: string,
): CompareGroup {
  const shards = key === 'A' ? GROUP_A_SHARDS : GROUP_B_SHARDS
  const plan = buildPlan(shards, specs)
  return {
    key,
    name: key === 'A' ? '分片组 A · 粗粒度' : '分片组 B · 细粒度',
    granularity: key === 'A' ? '3 个大分片 · 每片 108 GB' : '6 个细分片 · 42–66 GB/片',
    shards,
    specs,
    plan,
    geometry: verifyPlanGeometry(plan),
    presetId,
  }
}

export interface CompareCapOverrides {
  A?: Record<string, number>
  B?: Record<string, number>
}

function applyCaps(specs: BatchSpec[], overrides?: Record<string, number>): BatchSpec[] {
  if (!overrides) return specs
  return specs.map((spec) => (Object.prototype.hasOwnProperty.call(overrides, spec.id)
    ? { ...spec, capGbps: overrides[spec.id] as number }
    : spec))
}

export function buildComparison(
  specsA: BatchSpec[] = GROUP_A_PRESETS[0].build(),
  specsB: BatchSpec[] = GROUP_B_PRESETS[0].build(),
  caps?: CompareCapOverrides,
  presetIds: { A?: string; B?: string } = {},
): ComparisonResult {
  const groupA = buildCompareGroup('A', applyCaps(specsA, caps?.A), presetIds.A ?? GROUP_A_PRESETS[0].id)
  const groupB = buildCompareGroup('B', applyCaps(specsB, caps?.B), presetIds.B ?? GROUP_B_PRESETS[0].id)
  const bytesEqual = groupA.plan.totalBytes === groupB.plan.totalBytes
  const deltaSeconds = groupA.plan.totalSeconds - groupB.plan.totalSeconds
  const faster: ComparisonResult['faster'] = Math.abs(deltaSeconds) < 1e-9 ? 'tie' : deltaSeconds < 0 ? 'A' : 'B'
  const transferDeltaSeconds = groupA.plan.transferSeconds - groupB.plan.transferSeconds
  const recoveryDeltaSeconds = groupA.plan.recoverySeconds - groupB.plan.recoverySeconds

  const explanation: string[] = [
    `两组输入总字节相同：A = ${groupA.plan.totalBytes} GB，B = ${groupB.plan.totalBytes} GB（tensor 108 + optimizer 216）。`,
    `传输耗时仅由 Σ(批次字节 / 有效带宽) 决定：A 传输 ${groupA.plan.transferSeconds.toFixed(1)}s，B 传输 ${groupB.plan.transferSeconds.toFixed(1)}s（差值 ${transferDeltaSeconds >= 0 ? '+' : ''}${transferDeltaSeconds.toFixed(1)}s）。`,
    `恢复校验随分片数变化：A ${groupA.plan.shardCount} 片 → ${groupA.plan.recoverySeconds.toFixed(1)}s；B ${groupB.plan.shardCount} 片 → ${groupB.plan.recoverySeconds.toFixed(1)}s（差值 ${recoveryDeltaSeconds >= 0 ? '+' : ''}${recoveryDeltaSeconds.toFixed(1)}s）。`,
    `总预计 = 冻结 ${groupA.plan.freezeSeconds}s + 排队 ${groupA.plan.queueSeconds}s + 传输 + 提交 ${groupA.plan.commitSeconds}s + 恢复，已完整覆盖排队与恢复阶段。`,
  ]

  return {
    groupA,
    groupB,
    bytesEqual,
    totalBytesA: groupA.plan.totalBytes,
    totalBytesB: groupB.plan.totalBytes,
    deltaSeconds,
    faster,
    transferDeltaSeconds,
    recoveryDeltaSeconds,
    explanation,
  }
}
