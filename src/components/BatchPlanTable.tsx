import { Check, Lock } from 'lucide-react'
import { ConsistencyReport, MigrationPlan } from '../scheduler'

interface BatchPlanTableProps {
  plan: MigrationPlan
  report: ConsistencyReport
  caps: Record<string, number>
  onCapChange?: (batchId: string, capGbps: number) => void
  capsEditable?: boolean
  /** Live runtime status lookup; absent in estimate mode. */
  runtimeStatus?: Record<string, { status: string; confirmed: boolean; inherited: boolean }>
  idPrefix?: string
}

const STATUS_LABEL: Record<string, { text: string; className: string }> = {
  completed: { text: '已完成 · 已确认', className: 'batch-status-ok' },
  transferring: { text: '传输中', className: 'batch-status-run' },
  pending: { text: '排队待传', className: 'batch-status-pending' },
}

export function BatchPlanTable({
  plan,
  report,
  caps,
  onCapChange,
  capsEditable = false,
  runtimeStatus,
  idPrefix = 'batch',
}: BatchPlanTableProps) {
  return (
    <div className="table-wrap batch-table-wrap">
      <table className="batch-table">
        <thead>
          <tr>
            <th>传输批次</th>
            <th>包含分片</th>
            <th className="num">字节</th>
            <th className="num">带宽上限<br /><span className="th-unit">GB/s</span></th>
            <th className="num">有效带宽<br /><span className="th-unit">min(上限, 链路)</span></th>
            <th className="num">批次时长</th>
            <th className="progress-th">进度 / 占比</th>
            {runtimeStatus ? <th>状态 / 核对</th> : <th>核对</th>}
          </tr>
        </thead>
        <tbody>
          {plan.batches.map((row) => {
            const item = report.items.find((entry) => entry.batchId === row.spec.id)
            const pct = item ? item.tablePct : 0
            const capValue = caps[row.spec.id] ?? row.capGbps
            const runtime = runtimeStatus?.[row.spec.id]
            const status = runtime ? STATUS_LABEL[runtime.status] ?? STATUS_LABEL.pending : null
            return (
              <tr key={row.spec.id} className={runtime?.status === 'transferring' ? 'row-transferring' : undefined}>
                <td>
                  <span className="batch-id">{row.spec.id}</span>
                  {runtime?.inherited && <span className="inherited-tag">历史边界</span>}
                </td>
                <td>
                  <span className="shard-chip-row">
                    {row.shards.map((shard) => (
                      <span className="shard-chip" key={shard.id}>{shard.id}</span>
                    ))}
                  </span>
                </td>
                <td className="num mono">{row.bytes} GB</td>
                <td className="num">
                  <label className="cap-input-wrap">
                    <input
                      id={`${idPrefix}-cap-${row.spec.id}`}
                      className="cap-input"
                      type="number"
                      min={0.1}
                      max={20}
                      step={0.1}
                      value={Number.isFinite(capValue) ? capValue : ''}
                      disabled={!capsEditable}
                      aria-label={`${row.spec.id} 带宽上限（GB 每秒）`}
                      onChange={(event) => {
                        const value = Number.parseFloat(event.target.value)
                        if (Number.isFinite(value)) onCapChange?.(row.spec.id, value)
                      }}
                    />
                    {!capsEditable && <Lock size={10} className="cap-lock" />}
                  </label>
                </td>
                <td className="num mono">{row.effectiveGbps.toFixed(2)}</td>
                <td className="num mono batch-duration">{row.durationSeconds.toFixed(2)}s</td>
                <td>
                  <div className="row-progress">
                    <span className="mini-bar"><i style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></span>
                    <b>{pct.toFixed(0)}%</b>
                  </div>
                </td>
                <td>
                  <span className="row-check-cell">
                    {status && <span className={`batch-status ${status.className}`}>{status.text}</span>}
                    <span className={`consistency-tick ${item?.ok ? 'is-ok' : 'is-bad'}`} title={item?.issues.join('；') || '进度条与计划表逐项一致'}>
                      <Check size={11} strokeWidth={3} />
                    </span>
                  </span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
