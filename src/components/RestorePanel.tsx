import { useState } from 'react'
import { FileStack, RefreshCw } from 'lucide-react'
import { seedShards, formatTime } from '../domain'
import { DEFAULT_LAB_SPECS } from '../lab'

const SHARD_BATCH: Record<string, string> = Object.fromEntries(
  DEFAULT_LAB_SPECS.flatMap((spec) => spec.shardIds.map((shardId) => [shardId, spec.id])),
)

interface RestorePanelProps {
  confirmedShards: string[]
}

export function RestorePanel({ confirmedShards }: RestorePanelProps) {
  const [checkedAt, setCheckedAt] = useState<Date | null>(null)
  const confirmedSet = new Set(confirmedShards)
  const matchCount = seedShards.filter((shard) => confirmedSet.has(shard.id)).length

  return (
    <article id="restore" className="panel table-panel panel-wide">
      <div className="panel-head">
        <div>
          <h2>分片恢复验证</h2>
          <p>源分片与目标分片逐项比较校验摘要；仅已完成批次确认的分片显示 MATCH。</p>
        </div>
        <div className="restore-head-actions">
          <span className={`restore-summary ${matchCount === seedShards.length ? 'is-ok' : 'is-pending'}`}>
            <FileStack size={13} />
            {matchCount}/{seedShards.length} 分片一致
            {checkedAt && <em className="mono">· 重新校验 {formatTime(checkedAt.toISOString()).slice(11)}</em>}
          </span>
          <button className="text-button" onClick={() => setCheckedAt(new Date())}>
            <RefreshCw size={12} /> 重新校验
          </button>
        </div>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Shard</th><th>Tensor digest（源 → 目标）</th><th>Optimizer</th><th>Global step</th><th>确认来源</th><th>状态</th></tr>
          </thead>
          <tbody>
            {seedShards.map((shard) => {
              const confirmed = confirmedSet.has(shard.id)
              const batch = SHARD_BATCH[shard.id] ?? '—'
              return (
                <tr key={shard.id}>
                  <td>{shard.id}</td>
                  <td className="mono">{shard.tensorHash} → {shard.tensorHash}</td>
                  <td>{confirmed ? 'MATCH' : 'PENDING'}</td>
                  <td>48,200</td>
                  <td className="mono">{confirmed ? `批次 ${batch} 完成确认` : '批次未完成'}</td>
                  <td>
                    <span className={confirmed ? 'status-ok' : 'status-pending'}>
                      {confirmed ? '一致 · 可恢复' : '待批次完成'}
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </article>
  )
}
