import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowDownUp,
  Boxes,
  ClipboardCheck,
  FileStack,
  Gauge,
  History,
  Play,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react'
import {
  seedShards,
  summarizeCheckpoint,
  buildSourceTopology,
  buildTargetTopology,
  evaluateCapacity,
  formatDuration,
} from './domain'
import {
  DEFAULT_LAB_SPECS,
  createLabEngine,
  createLabPlan,
  createFreshEngine,
} from './lab'
import {
  EngineState,
  PhaseId,
  armFailure,
  createRecoveryEngine,
  failEngine,
  pauseEngine,
  resumeEngine,
  startEngine,
  stepEngine,
  verifyLiveConsistency,
} from './scheduler'
import {
  RunRecord,
  appendRecord,
  buildRunRecord,
  buildStatusSummary,
  buildRecoveryConclusion,
  createSeedRecords,
  loadRecords,
  nextRunId,
  persistRecords,
} from './records'
import { TopologyPanel } from './components/TopologyPanel'
import { SchedulerPanel } from './components/SchedulerPanel'
import { RestorePanel } from './components/RestorePanel'
import { VerifyPanel } from './components/VerifyPanel'
import { ComparePanel } from './components/ComparePanel'
import { RecordsPanel } from './components/RecordsPanel'

const TICK_MS = 100
/** Virtual seconds advanced per real tick (deterministic time scale). */
const TIME_SCALE = 8
const TICK_VIRTUAL_SECONDS = (TICK_MS / 1000) * TIME_SCALE

const defaultCaps = (): Record<string, number> =>
  Object.fromEntries(DEFAULT_LAB_SPECS.map((spec) => [spec.id, spec.capGbps]))

const areas = [
  { id: 'topology', label: '训练拓扑', icon: Boxes },
  { id: 'shards', label: '分片检查点', icon: FileStack },
  { id: 'schedule', label: '迁移调度', icon: ArrowDownUp },
  { id: 'restore', label: '恢复验证', icon: ShieldCheck },
  { id: 'verify', label: '参数复验', icon: ClipboardCheck },
  { id: 'compare', label: '策略对比', icon: Gauge },
  { id: 'records', label: '运行记录', icon: History },
]

export function App() {
  const [nodes, setNodes] = useState(4)
  const [partitioned, setPartitioned] = useState(true)
  const [active, setActive] = useState('topology')
  const [caps, setCaps] = useState<Record<string, number>>(defaultCaps)
  const [records, setRecords] = useState<RunRecord[]>(() => loadRecords() ?? createSeedRecords())
  const [engine, setEngine] = useState<EngineState>(() => createLabEngine(createLabPlan(), 4, true))

  const plan = useMemo(() => createLabPlan(caps), [caps])
  const checkpoint = useMemo(() => summarizeCheckpoint(seedShards), [])
  const sourceTopology = useMemo(() => buildSourceTopology(seedShards), [])
  const targetTopology = useMemo(() => buildTargetTopology(nodes, partitioned, seedShards), [nodes, partitioned])
  const capacity = useMemo(() => evaluateCapacity(targetTopology, seedShards), [targetTopology])
  const consistency = useMemo(() => verifyLiveConsistency(plan, engine.batches), [plan, engine.batches])
  const statusSummary = useMemo(() => buildStatusSummary(engine), [engine])
  const recovery = useMemo(
    () => buildRecoveryConclusion(engine.confirmedShardIds, seedShards.map((shard) => shard.id), engine.failurePhase, capacity),
    [engine, capacity],
  )

  /* Deterministic virtual clock loop: paused engines are returned unchanged,
     so no transfer bytes can accumulate while paused. */
  useEffect(() => {
    const id = window.setInterval(() => {
      setEngine((previous) =>
        previous && previous.status === 'running' ? stepEngine(previous, TICK_VIRTUAL_SECONDS) : previous,
      )
    }, TICK_MS)
    return () => window.clearInterval(id)
  }, [])

  /* Append exactly one immutable record per terminal engine run. */
  const recordedTokens = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (engine.status !== 'completed' && engine.status !== 'failed') return
    if (recordedTokens.current.has(engine.runToken)) return
    recordedTokens.current.add(engine.runToken)
    const { id, seq } = nextRunId(records)
    const record = buildRunRecord({
      id,
      seq,
      engine,
      nodeCount: nodes,
      partitioned,
      trigger: engine.resumedFrom ? 'recovery' : 'manual',
    })
    setRecords((previous) => appendRecord(previous, record))
  }, [engine, records, nodes, partitioned])

  useEffect(() => {
    persistRecords(records)
  }, [records])

  function handleCapChange(batchId: string, capGbps: number) {
    setCaps((previous) => ({ ...previous, [batchId]: capGbps }))
  }

  function handlePrimary() {
    setEngine((previous) => {
      if (!previous) return previous
      if (previous.status === 'running') return previous
      if (previous.status === 'paused') return resumeEngine(previous)
      if (previous.status === 'failed') return createRecoveryEngine(previous, plan)
      if (previous.status === 'completed') {
        return startEngine(createFreshEngine(plan, nodes, partitioned))
      }
      // Idle lab state: (re)build with the current caps/topology, keeping the
      // inherited RUN-0248 confirmed boundary and any fault phase armed earlier.
      const lab = createLabEngine(plan, nodes, partitioned, { failAtPhase: previous.failAtPhase })
      return startEngine(lab)
    })
  }

  function handlePause() {
    setEngine((previous) => (previous ? pauseEngine(previous) : previous))
  }

  function handleResetSchedule() {
    setEngine(createLabEngine(plan, nodes, partitioned))
  }

  function handleInject(phase: PhaseId) {
    setEngine((previous) => {
      if (!previous) return previous
      if (previous.status === 'running' && previous.phase === phase) {
        return failEngine(previous, phase)
      }
      return armFailure(previous, phase)
    })
  }

  function handleFullReset() {
    setNodes(4)
    setPartitioned(true)
    setCaps(defaultCaps())
    setEngine(createLabEngine(createLabPlan(), 4, true))
  }

  const confirmedCount = engine.confirmedShardIds.length
  const restorePct = Math.round((confirmedCount / seedShards.length) * 100)
  const latestRunId = records[records.length - 1]?.id ?? 'RUN-0248'

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="#"><span className="brand-mark"><Activity size={18} /></span><span>Checkpoint Transfer Lab<small>TRAINING SYSTEMS / MIGRATION SCHEDULER</small></span></a>
        <div className="top-meta"><span className="live-dot" />模拟集群在线 <span className="divider" />{latestRunId.toLowerCase()} <button className="avatar">ML</button></div>
      </header>
      <div className="layout">
        <aside className="rail">
          <div className="rail-title">工作区</div>
          <nav>{areas.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className={active === id ? 'nav-item selected' : 'nav-item'}
              onClick={() => { setActive(id); document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }}
            ><Icon size={17} />{label}{id === 'restore' && confirmedCount === seedShards.length && <ShieldCheck className="nav-check" size={15} />}</button>
          ))}</nav>
          <div className="rail-bottom">
            <div className="rail-title">当前任务</div>
            <div className="task-card">
              <span className={`task-status ${engine.status === 'failed' ? 'task-status-failed' : engine.status === 'paused' ? 'task-status-paused' : ''}`}>
                {engine.status === 'failed' ? 'FAILED' : engine.status === 'paused' ? 'PAUSED' : engine.status === 'completed' ? 'DONE' : 'RUNNING'}
              </span>
              <b>decoder-v4 / 18B</b>
              <small>step 48,200 · optimizer AdamW</small>
              <small>global batch 512 · {confirmedCount}/6 shards confirmed</small>
            </div>
            <button className="rail-link" onClick={handleFullReset}><RotateCcw size={14} />重置实验（保留运行记录）</button>
          </div>
        </aside>
        <section className="work-area">
          <div className="page-head">
            <div>
              <div className="crumb">TRAINING / ELASTICITY / {latestRunId}</div>
              <h1>弹性检查点迁移调度</h1>
              <p>为每个传输批次指定带宽上限，按字节与有效带宽排程；暂停不计流量、完成批次才确认，历史运行仅追加留存。</p>
            </div>
            <button className="primary" onClick={handlePrimary} disabled={engine.status === 'running'}>
              <Play size={15} fill="currentColor" />
              {engine.status === 'paused' ? '继续迁移' : engine.status === 'failed' ? '恢复迁移' : engine.status === 'completed' ? '再次运行' : '运行迁移'}
            </button>
          </div>

          <div className="metrics">
            <div className="metric">
              <span>检查点总量</span>
              <b>{checkpoint.totalBytesGb}<i> GB</i></b>
              <small>Tensor {checkpoint.tensorBytesGb} GB · Optimizer {checkpoint.optimizerBytesGb} GB</small>
            </div>
            <div className="metric">
              <span>迁移阶段</span>
              <b className="metric-word">{statusSummary.phaseLabel}</b>
              <small>{statusSummary.batchesConfirmed}/{statusSummary.batchTotal} 批次已确认 · 增量提交</small>
            </div>
            <div className="metric">
              <span>恢复一致性</span>
              <b>{restorePct}%<i> 验证</i></b>
              <small>{confirmedCount}/6 分片 · tensor + optimizer + step</small>
            </div>
            <div className="metric">
              <span>计划总时长（含排队 / 恢复）</span>
              <b>{(plan.totalSeconds / 60).toFixed(1)}<i> min</i></b>
              <small>{formatDuration(plan.totalSeconds)} · 排队 {plan.queueSeconds}s · 恢复 {plan.recoverySeconds.toFixed(1)}s</small>
            </div>
          </div>

          <div className="content-grid content-grid--stack">
            <TopologyPanel
              nodes={nodes}
              partitioned={partitioned}
              onNodesChange={setNodes}
              onPartitionedChange={setPartitioned}
              source={sourceTopology}
              target={targetTopology}
              capacity={capacity}
            />
            <SchedulerPanel
              plan={plan}
              engine={engine}
              consistency={consistency}
              checkpoint={checkpoint}
              caps={caps}
              onCapChange={handleCapChange}
              onPrimary={handlePrimary}
              onPause={handlePause}
              onReset={handleResetSchedule}
              onInject={handleInject}
            />
            <RestorePanel confirmedShards={engine.confirmedShardIds} />
            <VerifyPanel
              target={targetTopology}
              capacity={capacity}
              summary={statusSummary}
              recovery={recovery}
              onRevalidate={() => undefined}
            />
            <ComparePanel />
            <RecordsPanel records={records} />
          </div>
          <footer>
            <span>Simulation model · tensor and optimizer digests are deterministic sample data · 批次时长 = 字节 / 有效带宽</span>
            <span>local experiment · run log {records.length} records · append-only</span>
          </footer>
        </section>
      </div>
    </main>
  )
}
