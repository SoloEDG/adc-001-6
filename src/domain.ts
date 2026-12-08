export type Shard = { id: string; bytes: number; optimizerBytes: number; tensorHash: string }
export type NodeSlot = { id: string; shards: string[]; capacity: number }

export const seedShards: Shard[] = [
  { id: 'S0', bytes: 18, optimizerBytes: 36, tensorHash: 'a91c' },
  { id: 'S1', bytes: 20, optimizerBytes: 40, tensorHash: 'e20f' },
  { id: 'S2', bytes: 16, optimizerBytes: 32, tensorHash: '53b8' },
  { id: 'S3', bytes: 22, optimizerBytes: 44, tensorHash: 'c184' },
  { id: 'S4', bytes: 14, optimizerBytes: 28, tensorHash: '14da' },
  { id: 'S5', bytes: 18, optimizerBytes: 36, tensorHash: '7f33' },
]

export function allocateShards(count: number, shards = seedShards): NodeSlot[] {
  const nodes = Array.from({ length: count }, (_, index) => ({ id: `worker-${String(index + 1).padStart(2, '0')}`, shards: [] as string[], capacity: 96 }))
  shards.forEach((shard, index) => nodes[index % count].shards.push(shard.id))
  return nodes
}

export function checksum(shards: Shard[]): string {
  return shards.map((shard) => shard.tensorHash).join('-')
}

/* ------------------------------------------------------------------ */
/* Migration scheduling domain: units are deterministic GB / GB·s⁻¹.   */
/* ------------------------------------------------------------------ */

/** Shared uplink / effective link ceiling used by the scheduling model. */
export const LINK_CAPACITY_GBPS = 7.2
export const CHECKPOINT_ID = 'checkpoint-48200'
export const GLOBAL_STEP = 48_200

export const shardTotalBytes = (shard: Shard): number => shard.bytes + shard.optimizerBytes

export function shardById(shards: Shard[], id: string): Shard | undefined {
  return shards.find((shard) => shard.id === id)
}

export function totalCheckpointBytes(shards: Shard[]): { tensor: number; optimizer: number; total: number } {
  const tensor = shards.reduce((sum, shard) => sum + shard.bytes, 0)
  const optimizer = shards.reduce((sum, shard) => sum + shard.optimizerBytes, 0)
  return { tensor, optimizer, total: tensor + optimizer }
}

/** Deterministic 32-bit FNV-1a hash rendered as 8 hex chars. */
export function hash8(input: string): string {
  let hash = 0x811c_9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x0100_0193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export type TopologyMode = 'parameter-sharding' | 'replicated'

export interface TopologyNode {
  id: string
  shardIds: string[]
  capacityGb: number
  usedGb: number
}

export interface TopologyVersion {
  /** Stable machine-readable version, changes whenever layout/params change. */
  version: string
  label: string
  kind: 'source' | 'target'
  nodeCount: number
  mode: TopologyMode
  revision: string
  nodes: TopologyNode[]
  /** Hash of the ordered allocation, used inside the version string. */
  allocationDigest: string
}

function toTopologyNodes(slots: NodeSlot[], shards: Shard[]): TopologyNode[] {
  return slots.map((slot) => ({
    id: slot.id,
    shardIds: [...slot.shards],
    capacityGb: slot.capacity,
    usedGb: slot.shards.reduce((sum, id) => {
      const shard = shardById(shards, id)
      return sum + (shard ? shardTotalBytes(shard) : 0)
    }, 0),
  }))
}

/** Fixed source (training) topology that owns checkpoint-48200. */
export function buildSourceTopology(shards: Shard[] = seedShards): TopologyVersion {
  const slots = allocateShards(4, shards)
  const nodes = toTopologyNodes(slots, shards)
  const allocationDigest = hash8(nodes.map((node) => `${node.id}:${node.shardIds.join('+')}`).join('|'))
  return {
    version: `topo-source-train-4w-${allocationDigest.slice(0, 4)}`,
    label: '源拓扑 · 训练集群 · 4 worker · 参数分片',
    kind: 'source',
    nodeCount: 4,
    mode: 'parameter-sharding',
    revision: allocationDigest.slice(0, 8),
    nodes,
    allocationDigest,
  }
}

/** Target topology derived from the current workbench parameters. */
export function buildTargetTopology(nodeCount: number, partitioned: boolean, shards: Shard[] = seedShards): TopologyVersion {
  const mode: TopologyMode = partitioned ? 'parameter-sharding' : 'replicated'
  const slots: NodeSlot[] = partitioned
    ? allocateShards(nodeCount, shards)
    : Array.from({ length: nodeCount }, (_, index) => ({
        id: `worker-${String(index + 1).padStart(2, '0')}`,
        shards: shards.map((shard) => shard.id),
        capacity: 384,
      }))
  const nodes = toTopologyNodes(slots, shards)
  const allocationDigest = hash8(`${mode}|${nodeCount}|${nodes.map((node) => node.shardIds.join('+')).join('|')}`)
  const modeTag = partitioned ? 'shard' : 'repl'
  return {
    version: `topo-target-${modeTag}-n${nodeCount}-${allocationDigest.slice(0, 4)}`,
    label: `目标拓扑 · ${partitioned ? '参数分片' : '全量复制'} · ${nodeCount} 节点`,
    kind: 'target',
    nodeCount,
    mode,
    revision: allocationDigest.slice(0, 8),
    nodes,
    allocationDigest,
  }
}

export interface CheckpointSummary {
  id: string
  step: number
  shardCount: number
  tensorBytesGb: number
  optimizerBytesGb: number
  totalBytesGb: number
  /** Per-shard tensor digests joined in shard order (input checkpoint summary). */
  digest: string
  /** Compact fingerprint over digest + byte totals. */
  fingerprint: string
}

export function summarizeCheckpoint(shards: Shard[] = seedShards, id = CHECKPOINT_ID, step = GLOBAL_STEP): CheckpointSummary {
  const totals = totalCheckpointBytes(shards)
  const digest = checksum(shards)
  const fingerprint = hash8(`${id}|${step}|${digest}|${totals.total}`)
  return {
    id,
    step,
    shardCount: shards.length,
    tensorBytesGb: totals.tensor,
    optimizerBytesGb: totals.optimizer,
    totalBytesGb: totals.total,
    digest,
    fingerprint,
  }
}

export interface NodeCapacityReport {
  nodeId: string
  usedGb: number
  capacityGb: number
  utilization: number
  ok: boolean
  overflowGb: number
}

export interface CapacityReport {
  ok: boolean
  nodes: NodeCapacityReport[]
  overloaded: NodeCapacityReport[]
  totalUsedGb: number
  totalCapacityGb: number
}

/** Re-verify target storage capacity for every node after parameter changes. */
export function evaluateCapacity(topology: Pick<TopologyVersion, 'nodes'> | NodeSlot[], shards: Shard[] = seedShards): CapacityReport {
  const slots: NodeSlot[] = (topology as TopologyVersion).nodes
    ? (topology as TopologyVersion).nodes.map((node) => ({ id: node.id, shards: node.shardIds, capacity: node.capacityGb }))
    : (topology as NodeSlot[])
  const nodes: NodeCapacityReport[] = slots.map((slot) => {
    const used = slot.shards.reduce((sum, id) => {
      const shard = shardById(shards, id)
      return sum + (shard ? shardTotalBytes(shard) : 0)
    }, 0)
    const overflowGb = Math.max(0, used - slot.capacity)
    return {
      nodeId: slot.id,
      usedGb: used,
      capacityGb: slot.capacity,
      utilization: slot.capacity > 0 ? used / slot.capacity : 0,
      ok: overflowGb === 0,
      overflowGb,
    }
  })
  const overloaded = nodes.filter((node) => !node.ok)
  return {
    ok: overloaded.length === 0,
    nodes,
    overloaded,
    totalUsedGb: nodes.reduce((sum, node) => sum + node.usedGb, 0),
    totalCapacityGb: nodes.reduce((sum, node) => sum + node.capacityGb, 0),
  }
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.round(seconds)
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  if (minutes === 0) return `${rest}s`
  return `${minutes}m ${String(rest).padStart(2, '0')}s`
}

export function formatSeconds(seconds: number, digits = 1): string {
  return `${seconds.toFixed(digits)}s`
}

export function formatTime(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}
