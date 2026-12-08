import { useState } from 'react'
import { CheckCircle2, ClipboardCheck, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react'
import { CapacityReport, TopologyVersion, formatTime } from '../domain'
import { RecoveryConclusion, StatusSummary } from '../records'

interface VerifyPanelProps {
  target: TopologyVersion
  capacity: CapacityReport
  summary: StatusSummary
  recovery: RecoveryConclusion
  onRevalidate: () => void
}

export function VerifyPanel({ target, capacity, summary, recovery, onRevalidate }: VerifyPanelProps) {
  const [checkedAt, setCheckedAt] = useState<Date | null>(null)
  const [spinning, setSpinning] = useState(false)

  function handleRevalidate() {
    setSpinning(true)
    onRevalidate()
    window.setTimeout(() => {
      setCheckedAt(new Date())
      setSpinning(false)
    }, 350)
  }

  return (
    <article id="verify" className="panel verify-panel panel-wide">
      <div className="panel-head">
        <div>
          <h2>参数复验 · 容量 / 状态摘要 / 恢复结论</h2>
          <p>修改节点数、拓扑模式或批次带宽后，按当前参数重新计算三项结论；运行记录中的快照保持不变。</p>
        </div>
        <div className="verify-actions">
          <span className="verify-time mono">{checkedAt ? `最近复验 ${formatTime(checkedAt.toISOString())}` : '参数变化即时重算'}</span>
          <button className="btn-ghost" onClick={handleRevalidate}>
            <RefreshCw size={14} className={spinning ? 'spin' : ''} /> 重新验证
          </button>
        </div>
      </div>

      <div className="verify-grid">
        <section className={`verify-card ${capacity.ok ? 'is-ok' : 'is-warn'}`}>
          <header>
            <ClipboardCheck size={16} />
            <h3>容量校验</h3>
            <span className={`verify-badge ${capacity.ok ? 'is-ok' : 'is-bad'}`}>
              {capacity.ok ? <CheckCircle2 size={12} /> : <TriangleAlert size={12} />}
              {capacity.ok ? '通过' : `${capacity.overloaded.length} 节点超限`}
            </span>
          </header>
          <p className="verify-target mono">{target.version}</p>
          <div className="cap-check-list">
            {capacity.nodes.map((node) => (
              <div className="cap-check-row" key={node.nodeId}>
                <span className="cap-check-node">{node.nodeId}</span>
                <span className="capacity cap-check-bar"><i style={{ width: `${Math.min(100, node.utilization * 100)}%`, background: node.ok ? undefined : '#c0563f' }} /></span>
                <span className={`mono cap-check-num ${node.ok ? '' : 'bad-text'}`}>{node.usedGb}/{node.capacityGb} GB</span>
                {!node.ok && <TriangleAlert size={12} className="bad-text" />}
              </div>
            ))}
          </div>
          <small className="verify-foot">合计已分配 {capacity.totalUsedGb}/{capacity.totalCapacityGb} GB · 容量按分片字节（权重+优化器状态）核算</small>
        </section>

        <section className="verify-card">
          <header>
            <ClipboardCheck size={16} />
            <h3>状态摘要</h3>
            <span className={`verify-badge ${summary.failed ? 'is-bad' : summary.paused ? 'is-warn' : 'is-ok'}`}>{summary.phaseLabel}</span>
          </header>
          <ul className="summary-list">
            <li><span>批次确认</span><b className="mono">{summary.batchesConfirmed}/{summary.batchTotal}</b></li>
            <li><span>分片确认</span><b className="mono">{summary.shardsConfirmed}/{summary.shardTotal}</b></li>
            <li><span>已传输字节</span><b className="mono">{summary.bytesTransferredGb.toFixed(1)} / {summary.bytesTotalGb} GB</b></li>
            <li><span>整体进度</span><b className="mono">{summary.progressPct.toFixed(1)}%</b></li>
          </ul>
          <div className="overall-bar verify-summary-bar"><i style={{ width: `${summary.progressPct}%` }} /></div>
          <small className="verify-foot">仅 completed 批次计入确认；暂停期间传输量不增长</small>
        </section>

        <section className={`verify-card ${recovery.recoverable ? 'is-ok' : 'is-bad'}`}>
          <header>
            <ShieldCheck size={16} />
            <h3>恢复结论</h3>
            <span className={`verify-badge ${recovery.recoverable ? 'is-ok' : 'is-bad'}`}>{recovery.recoverable ? '可恢复' : '不可恢复'}</span>
          </header>
          <h4 className="recovery-title">{recovery.title}</h4>
          <p className="recovery-text">{recovery.text}</p>
          <small className="verify-foot">结论随当前引擎确认边界与容量预检实时重算；历史记录保留当时结论</small>
        </section>
      </div>
    </article>
  )
}
