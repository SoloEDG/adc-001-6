import { useState } from 'react'
import {
  Check,
  CircleAlert,
  Clock3,
  FileStack,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Zap,
} from 'lucide-react'
import {
  ConsistencyReport,
  EngineState,
  PHASE_LABELS,
  PhaseId,
  MigrationPlan,
} from '../scheduler'
import { CheckpointSummary } from '../domain'
import { BatchPlanTable } from './BatchPlanTable'

interface SchedulerPanelProps {
  plan: MigrationPlan
  engine: EngineState
  consistency: ConsistencyReport
  checkpoint: CheckpointSummary
  caps: Record<string, number>
  onCapChange: (batchId: string, capGbps: number) => void
  onPrimary: () => void
  onPause: () => void
  onReset: () => void
  onInject: (phase: PhaseId) => void
}

const FAULT_PHASES: PhaseId[] = ['freeze', 'queue', 'transfer', 'commit', 'recovery']

function phaseState(engine: EngineState, phase: PhaseId): 'done' | 'active' | 'failed' | 'pending' {
  const order: PhaseId[] = ['freeze', 'queue', 'transfer', 'commit', 'recovery']
  if (engine.status === 'completed') return 'done'
  if (engine.status === 'failed' && engine.failurePhase) {
    if (phase === engine.failurePhase) return 'failed'
    return order.indexOf(phase) < order.indexOf(engine.failurePhase) ? 'done' : 'pending'
  }
  if (!engine.phase || engine.status === 'idle') return 'pending'
  const currentIndex = order.indexOf(engine.phase as PhaseId)
  const phaseIndex = order.indexOf(phase)
  if (phaseIndex < currentIndex) return 'done'
  if (phaseIndex === currentIndex) return 'active'
  return 'pending'
}

export function SchedulerPanel({
  plan,
  engine,
  consistency,
  checkpoint,
  caps,
  onCapChange,
  onPrimary,
  onPause,
  onReset,
  onInject,
}: SchedulerPanelProps) {
  const [faultPhase, setFaultPhase] = useState<PhaseId>('transfer')
  const capsEditable = engine.status !== 'running' && engine.status !== 'paused'
  const okCount = consistency.items.filter((item) => item.ok).length

  const primaryLabel =
    engine.status === 'running'
      ? '调度运行中…'
      : engine.status === 'paused'
        ? '继续调度'
        : engine.status === 'failed'
          ? '从确认边界恢复'
          : engine.status === 'completed'
            ? '再次运行调度'
            : '运行调度'

  const statusTag =
    engine.status === 'running'
      ? { text: 'SCHEDULING', cls: 'tag' }
      : engine.status === 'paused'
        ? { text: 'PAUSED · 暂停不计流量', cls: 'tag tag-orange' }
        : engine.status === 'failed'
          ? { text: `FAILED · ${engine.failurePhase ? PHASE_LABELS[engine.failurePhase] : ''}`, cls: 'tag tag-red' }
          : engine.status === 'completed'
            ? { text: 'COMPLETED · 全部批次已确认', cls: 'tag' }
            : { text: 'PLAN READY · 待运行', cls: 'tag tag-orange' }

  const runtimeStatus = Object.fromEntries(
    engine.batches.map((batch) => [batch.id, { status: batch.status, confirmed: batch.confirmed, inherited: batch.inherited }]),
  )

  const notice =
    engine.status === 'paused'
      ? '暂停期间虚拟时钟冻结，当前批次不会累计任何传输量；继续后从已传输偏移续传，已完成批次保持确认。'
      : engine.status === 'failed'
        ? `运行在「${engine.failurePhase ? PHASE_LABELS[engine.failurePhase] : '未知'}」阶段失败：只有已完成批次（${engine.confirmedShardIds.join('、') || '无'}）被确认。可调整带宽上限或拓扑后点击「从确认边界恢复」，失败记录已追加到运行记录。`
        : engine.status === 'completed'
          ? '全部批次完成并确认，恢复校验通过；本次运行的拓扑版本、检查点摘要、确认分片与结论已写入运行记录，历史记录未被覆盖。'
          : engine.status === 'running'
            ? '批次时长 = 批次字节数 ÷ 有效带宽（用户上限与链路 7.2 GB/s 取小）；总预计时长已包含排队与恢复阶段。'
            : '当前载入 RUN-0248 的确认边界：B-01（S0、S1）已完成。为每个批次指定带宽上限后运行；暂停不累计传输量，只有完成的批次才能确认。'

  const recentEvents = engine.events.slice(-7).reverse()

  return (
    <article id="schedule" className="panel schedule-panel panel-wide">
      <div className="panel-head">
        <div>
          <h2>迁移调度 · 分批带宽上限</h2>
          <p>每个传输批次可单独指定带宽上限；时长由字节数与有效带宽计算，完成批次方可确认。</p>
        </div>
        <span className={statusTag.cls}>{statusTag.text}</span>
      </div>

      <div className="checkpoint-strip">
        <span className="checkpoint-strip-icon"><FileStack size={16} /></span>
        <div className="checkpoint-strip-main">
          <b>{checkpoint.id} · global step {checkpoint.step.toLocaleString('zh-CN')}</b>
          <small className="mono">{checkpoint.shardCount} shards · {checkpoint.totalBytesGb} GB（tensor {checkpoint.tensorBytesGb} + optimizer {checkpoint.optimizerBytesGb}）· digest {checkpoint.digest} · fp {checkpoint.fingerprint}</small>
        </div>
        <span className="checkpoint-strip-tag">输入检查点摘要</span>
      </div>

      <div className="eta-strip" aria-label="总预计时长分解">
        {plan.phases.map((phase) => (
          <div className={`eta-phase eta-${phase.id}`} key={phase.id} title={phase.detail}>
            <span className="eta-phase-label">{phase.label}</span>
            <b>{phase.seconds.toFixed(1)}s</b>
          </div>
        ))}
        <div className="eta-total">
          <span><Clock3 size={12} /> 总预计时长（含排队 + 恢复）</span>
          <b>{plan.totalSeconds.toFixed(1)}s</b>
          <small>≈ {Math.floor(plan.totalSeconds / 60)}m {Math.round(plan.totalSeconds % 60)}s</small>
        </div>
      </div>

      <div className="sched-controls">
        <div className="sched-buttons">
          <button className="primary" onClick={onPrimary} disabled={engine.status === 'running'}>
            {engine.status === 'paused' ? <Play size={15} fill="currentColor" /> : engine.status === 'failed' ? <ShieldCheck size={15} /> : <Play size={15} fill="currentColor" />}
            {primaryLabel}
          </button>
          <button className="btn-ghost" onClick={onPause} disabled={engine.status !== 'running'}>
            <Pause size={14} /> 暂停
          </button>
          <button className="btn-ghost" onClick={onReset}>
            <RotateCcw size={14} /> 重置计划
          </button>
        </div>
        <div className="fault-control">
          <label htmlFor="fault-phase">故障阶段</label>
          <select id="fault-phase" value={faultPhase} onChange={(event) => setFaultPhase(event.target.value as PhaseId)}>
            {FAULT_PHASES.map((phase) => <option key={phase} value={phase}>{PHASE_LABELS[phase]}</option>)}
          </select>
          <button className="btn-warn" onClick={() => onInject(faultPhase)} disabled={engine.status === 'completed' || engine.status === 'failed'}>
            <Zap size={14} /> 注入故障
          </button>
        </div>
      </div>

      <div className="progress-block">
        <div className="progress-headline">
          <b>传输进度</b>
          <span className="mono">{consistency.totalTransferredGb.toFixed(1)} / {consistency.totalBytesGb} GB · {consistency.overallPct.toFixed(1)}%</span>
        </div>
        <div className="overall-bar" role="progressbar" aria-valuenow={Math.round(consistency.overallPct)} aria-valuemin={0} aria-valuemax={100}>
          <i style={{ width: `${consistency.overallPct}%` }} />
        </div>
        <div className="segmented-bar" aria-label="批次分段进度条（与计划表逐项对应）">
          {consistency.items.map((item) => {
            const row = plan.batches.find((batch) => batch.spec.id === item.batchId)
            return (
              <span
                key={item.batchId}
                className={`segment segment-${item.batchId}`}
                style={{ width: `${item.trackSharePct}%` }}
                title={`${item.batchId}：分段占比 ${item.trackSharePct.toFixed(1)}%，进度 ${item.fillPct.toFixed(1)}%`}
              >
                <i style={{ width: `${item.fillPct}%` }} />
              </span>
            )
          })}
        </div>
        <div className="consistency-bar">
          <span className={`consistency-badge ${consistency.ok ? 'is-ok' : 'is-bad'}`}>
            <ShieldCheck size={13} />
            进度条 ↔ 计划表逐项核对：{okCount}/{consistency.items.length} 项一致
          </span>
          {consistency.items.map((item) => (
            <span key={item.batchId} className={`consistency-chip ${item.ok ? 'is-ok' : 'is-bad'}`} title={item.issues.join('；') || '分段填充与表格进度同源'}>
              <Check size={11} strokeWidth={3} />
              {item.batchId} {item.fillPct.toFixed(0)}%
            </span>
          ))}
        </div>
      </div>

      <BatchPlanTable
        plan={plan}
        report={consistency}
        caps={caps}
        onCapChange={onCapChange}
        capsEditable={capsEditable}
        runtimeStatus={runtimeStatus}
        idPrefix="sched"
      />

      <div className="sched-bottom-grid">
        <div className="phase-timeline">
          <h3>阶段时间线（模型时刻）</h3>
          <ul className="phase-list">
            {plan.phases.map((phase) => {
              const state = phaseState(engine, phase.id)
              return (
                <li key={phase.id} className={`phase-row phase-${state}`}>
                  <span className="phase-dot">{state === 'done' ? <Check size={11} strokeWidth={3} /> : state === 'failed' ? <CircleAlert size={11} /> : phase.startSeconds + 1}</span>
                  <div className="phase-main">
                    <b>{phase.label}</b>
                    <small>{phase.detail}</small>
                  </div>
                  <time className="mono">+{phase.startSeconds.toFixed(0)}s–+{phase.endSeconds.toFixed(0)}s · {phase.seconds.toFixed(1)}s</time>
                </li>
              )
            })}
          </ul>
        </div>
        <div className="event-log-panel">
          <h3>调度事件流</h3>
          <ul className="event-log">
            {recentEvents.map((event, index) => (
              <li key={`${event.clock}-${index}-${event.kind}`} className={`event-${event.kind}`}>
                <time className="mono">T+{event.clock.toFixed(1)}s</time>
                <span>{event.message}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className={`notice notice-${engine.status === 'failed' ? 'bad' : engine.status === 'paused' ? 'warn' : 'info'}`}>
        <CircleAlert size={16} />
        <span>{notice}</span>
      </div>
    </article>
  )
}
