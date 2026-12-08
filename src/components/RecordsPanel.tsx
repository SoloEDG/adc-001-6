import { useState, type ReactNode } from 'react'
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  CircleX,
  GitBranch,
  History,
  Layers,
  ShieldCheck,
} from 'lucide-react'
import { RunRecord } from '../records'

function formatTime(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}

function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`record-field${wide ? ' record-field-wide' : ''}`}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function RecordCard({ record }: { record: RunRecord }) {
  const [open, setOpen] = useState(record.trigger === 'seed')
  const failed = record.status === 'failed'
  return (
    <article className={`record-card ${failed ? 'record-failed' : 'record-completed'}`}>
      <header className="record-card-head">
        <span className="record-id"><History size={14} />{record.id}</span>
        <span className={`record-status ${failed ? 'is-failed' : 'is-ok'}`}>
          {failed ? <CircleX size={12} /> : <CheckCircle2 size={12} />}
          {failed ? `失败 · ${record.failurePhaseLabel ?? '未知阶段'}` : '已完成'}
        </span>
        <span className="record-time mono">{formatTime(record.finishedAt ?? record.createdAt)}</span>
        <span className="record-trigger">{record.trigger === 'seed' ? '基线快照' : record.trigger === 'recovery' ? '恢复尝试' : '手动运行'}</span>
        {record.recoveredFrom && <span className="record-link"><GitBranch size={11} />恢复自 {record.recoveredFrom}</span>}
        <button className="record-expand" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
          {open ? '收起快照' : '展开快照'}<ChevronDown size={13} className={open ? 'rotated' : ''} />
        </button>
      </header>

      <dl className="record-grid">
        <Field label="源拓扑版本">
          <span className="mono topology-version">{record.sourceTopology.version}</span>
          <small>{record.sourceTopology.label}</small>
        </Field>
        <Field label="目标拓扑版本">
          <span className="mono topology-version">{record.targetTopology.version}</span>
          <small>{record.targetTopology.label} · revision {record.targetTopology.revision}</small>
        </Field>
        <Field label="输入检查点摘要" wide>
          <span className="mono">{record.checkpoint.id} · step {record.checkpoint.step.toLocaleString('zh-CN')} · {record.checkpoint.shardCount} shards · {record.checkpoint.totalBytesGb} GB</span>
          <small className="mono">digest {record.checkpoint.digest} · fp {record.checkpoint.fingerprint} · tensor {record.checkpoint.tensorBytesGb} + optimizer {record.checkpoint.optimizerBytesGb} GB</small>
        </Field>
        <Field label="已确认分片">
          <span className="confirmed-shard-row">
            {record.confirmedShards.length ? record.confirmedShards.map((id) => <span className="shard-chip shard-chip-confirmed" key={id}>{id}</span>) : <em className="muted-text">无（尚无完成批次）</em>}
          </span>
          <small>{record.statusSummary.shardsConfirmed}/{record.statusSummary.shardTotal} 分片 · {record.statusSummary.batchesConfirmed}/{record.statusSummary.batchTotal} 批次</small>
        </Field>
        <Field label="失败阶段">
          {record.failurePhase ? (
            <span className="failure-phase-badge">{record.failurePhaseLabel} <code>{record.failurePhase}</code></span>
          ) : (
            <span className="ok-text"><ShieldCheck size={12} /> 无失败阶段</span>
          )}
          <small>{record.note}</small>
        </Field>
        <Field label="容量校验快照">
          <span className={record.capacity.ok ? 'ok-text' : 'bad-text'}>
            {record.capacity.ok ? '全部节点容量通过' : `${record.capacity.overloaded.length} 个节点超限`}
          </span>
          <small className="mono">
            {record.capacity.nodes.map((node) => `${node.nodeId}:${node.usedGb}/${node.capacityGb}`).join(' · ')}
          </small>
        </Field>
        <Field label="状态摘要">
          <span>{record.statusSummary.phaseLabel}</span>
          <small className="mono">传输 {record.statusSummary.bytesTransferredGb.toFixed(1)}/{record.statusSummary.bytesTotalGb} GB · {record.statusSummary.progressPct.toFixed(1)}% · 虚拟耗时 {record.elapsedSeconds?.toFixed(1) ?? '—'}s</small>
        </Field>
        <Field label="恢复结论" wide>
          <span className={record.recovery.recoverable ? 'ok-text' : 'bad-text'}><ShieldCheck size={12} />{record.recovery.title}</span>
          <small>{record.recovery.text}</small>
        </Field>
      </dl>

      {open && (
        <div className="record-detail">
          <h4><Layers size={13} /> 批次策略快照（{record.strategy.batches.length} 批 · 链路 {record.strategy.linkCapacityGbps} GB/s · 预计总时长 {record.strategy.estimatedTotalSeconds.toFixed(1)}s，含排队 {record.strategy.queueSeconds}s / 恢复 {record.strategy.recoverySeconds.toFixed(1)}s）</h4>
          <div className="table-wrap">
            <table className="record-strategy-table">
              <thead><tr><th>批次</th><th>分片</th><th className="num">字节</th><th className="num">带宽上限</th><th className="num">有效带宽</th><th className="num">批次时长</th></tr></thead>
              <tbody>
                {record.strategy.batches.map((batch) => (
                  <tr key={batch.id}>
                    <td className="mono">{batch.id}</td>
                    <td><span className="shard-chip-row">{batch.shardIds.map((id) => <span className="shard-chip" key={id}>{id}</span>)}</span></td>
                    <td className="num mono">{batch.bytesGb} GB</td>
                    <td className="num mono">{batch.capGbps.toFixed(1)} GB/s</td>
                    <td className="num mono">{batch.effectiveGbps.toFixed(2)} GB/s</td>
                    <td className="num mono">{batch.durationSeconds.toFixed(2)}s</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </article>
  )
}

export function RecordsPanel({ records }: { records: RunRecord[] }) {
  const newestFirst = [...records].reverse()
  return (
    <article id="records" className="panel records-panel panel-wide">
      <div className="panel-head">
        <div>
          <h2>运行记录 · 不可变历史</h2>
          <p>每次运行（含失败与恢复尝试）追加一条快照：拓扑版本、检查点摘要、已确认分片与失败阶段；修改参数产生新记录，历史运行不会被新结果覆盖。</p>
        </div>
        <span className="tag"><Archive size={12} /> {records.length} 条记录 · 仅追加</span>
      </div>
      <div className="records-list">
        {newestFirst.map((record) => <RecordCard key={`${record.id}-${record.seq}-${record.createdAt}`} record={record} />)}
      </div>
    </article>
  )
}
