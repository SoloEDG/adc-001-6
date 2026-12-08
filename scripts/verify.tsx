/**
 * Deterministic verification for the migration scheduler.
 *
 * Run via: npm run verify
 * (bundled with esbuild and executed by Node; no browser / network needed.)
 *
 * Covers the task contract:
 *  1. batch duration = bytes / effective bandwidth; ETA covers queue + recovery
 *  2. two differently-sized shard groups, same 324 GB, different strategies
 *  3. pause accumulates zero bytes; only completed batches are confirmed
 *  4. progress bar <-> schedule table consistency
 *  5. run records retain topology versions, checkpoint summary, confirmed shards,
 *     failure phase; parameter changes re-verify; history is append-only
 *  6. recovery from a failed boundary with edited parameters
 *  7. full App SSR render smoke (all panels + required Chinese labels)
 */
import { renderToString } from 'react-dom/server'
import { App } from '../src/App'
import { seedShards, checksum, buildTargetTopology, evaluateCapacity } from '../src/domain'
import {
  buildPlan,
  createEngine,
  createRecoveryEngine,
  startEngine,
  pauseEngine,
  resumeEngine,
  stepEngine,
  failEngine,
  armFailure,
  verifyLiveConsistency,
  verifyPlanGeometry,
} from '../src/scheduler'
import {
  buildComparison,
  GROUP_A_PRESETS,
  GROUP_B_PRESETS,
} from '../src/compare'
import { DEFAULT_LAB_SPECS, createLabEngine, createLabPlan, createFreshEngine } from '../src/lab'
import {
  appendRecord,
  buildRunRecord,
  createSeedRecords,
  nextRunId,
} from '../src/records'

let failures = 0
let checks = 0
function check(name: string, cond: boolean, detail = ''): void {
  checks += 1
  if (cond) {
    console.log(`  PASS  ${name}`)
  } else {
    failures += 1
    console.error(`  FAIL  ${name}${detail ? `  -> ${detail}` : ''}`)
  }
}
function approx(actual: number, expected: number, eps = 1e-6): boolean {
  return Math.abs(actual - expected) <= eps
}
function driveToEnd(state: ReturnType<typeof createEngine>, dt = 0.5, maxTicks = 2000) {
  let current = state
  const invariants: string[] = []
  for (let i = 0; i < maxTicks; i += 1) {
    if (current.status === 'completed' || current.status === 'failed') return { state: current, invariants }
    current = stepEngine(current, dt)
    for (const batch of current.batches) {
      if (batch.confirmed && batch.status !== 'completed') invariants.push(`${batch.id} confirmed but not completed`)
      if (batch.status === 'completed' && !batch.confirmed) invariants.push(`${batch.id} completed but not confirmed`)
      if (batch.transferred > batch.bytes + 1e-9) invariants.push(`${batch.id} over-transferred`)
    }
    const consistency = verifyLiveConsistency(current.plan, current.batches)
    if (!consistency.ok) invariants.push(`consistency: ${consistency.mismatches.join('；')}`)
  }
  invariants.push('drive did not terminate')
  return { state: current, invariants }
}

console.log('\n[1] Planner math and ETA coverage')
{
  const plan = createLabPlan()
  check('three default batches', plan.batches.length === 3)
  check('batch bytes are 114 / 114 / 96',
    plan.batches[0].bytes === 114 && plan.batches[1].bytes === 114 && plan.batches[2].bytes === 96,
    plan.batches.map((b) => b.bytes).join(','))
  check('effective bandwidth = min(cap, 7.2)',
    approx(plan.batches[0].effectiveGbps, 6) &&
    approx(plan.batches[1].effectiveGbps, 7.2) &&
    approx(plan.batches[2].effectiveGbps, 5),
    plan.batches.map((b) => b.effectiveGbps).join(','))
  check('batch duration = bytes / effective bandwidth',
    approx(plan.batches[0].durationSeconds, 114 / 6) &&
    approx(plan.batches[1].durationSeconds, 114 / 7.2) &&
    approx(plan.batches[2].durationSeconds, 96 / 5),
    plan.batches.map((b) => b.durationSeconds.toFixed(3)).join(','))
  check('transfer total is sum of batch durations', approx(plan.transferSeconds, 114 / 6 + 114 / 7.2 + 96 / 5))
  check('queue phase exists with 6s', plan.queueSeconds === 6)
  check('recovery covers 6 shards: 10 + 1.5*6 = 19s', approx(plan.recoverySeconds, 19))
  check('total ETA = freeze+queue+transfer+commit+recovery',
    approx(plan.totalSeconds, 8 + 6 + plan.transferSeconds + 4 + 19),
    `total=${plan.totalSeconds}`)
  check('total ETA covers queue and recovery', plan.totalSeconds >= plan.queueSeconds + plan.recoverySeconds)
  check('phase lines are contiguous and sum to total',
    approx(plan.phases.reduce((s, p) => s + p.seconds, 0), plan.totalSeconds) &&
    plan.phases.every((p, i) => i === 0 || approx(p.startSeconds, plan.phases[i - 1].endSeconds)))
  const geometry = verifyPlanGeometry(plan)
  check('plan geometry consistency report ok', geometry.ok, geometry.mismatches.join('；'))
}

console.log('\n[2] Two shard groups, same bytes, different strategies')
{
  const cmp = buildComparison()
  check('groups have different shard counts (3 vs 6)',
    cmp.groupA.plan.shardCount === 3 && cmp.groupB.plan.shardCount === 6)
  check('both groups total exactly 324 GB', cmp.bytesEqual && cmp.totalBytesA === 324 && cmp.totalBytesB === 324)
  check('default strategies yield A=77.5s', approx(cmp.groupA.plan.totalSeconds, 77.5), `A=${cmp.groupA.plan.totalSeconds}`)
  check('default strategies yield B=91.0s', approx(cmp.groupB.plan.totalSeconds, 91), `B=${cmp.groupB.plan.totalSeconds}`)
  check('A is faster by 13.5s', cmp.faster === 'A' && approx(cmp.deltaSeconds, -13.5), `delta=${cmp.deltaSeconds}`)
  check('both geometry checks pass', cmp.groupA.geometry.ok && cmp.groupB.geometry.ok)

  const fastB = buildComparison(
    GROUP_A_PRESETS[0].build(),
    GROUP_B_PRESETS[0].build(),
    { B: { 'B-B1': 7.2, 'B-B2': 7.2 } },
  )
  check('raising B caps to link makes B total 82.0s', approx(fastB.groupB.plan.totalSeconds, 82), `B=${fastB.groupB.plan.totalSeconds}`)
  check('gap shrinks to 4.5s (recovery granularity remains)', approx(fastB.deltaSeconds, -4.5))

  const slowA = buildComparison(
    GROUP_A_PRESETS[0].build(),
    GROUP_B_PRESETS[0].build(),
    { A: { 'A-B1': 4, 'A-B2': 4, 'A-B3': 4 } },
  )
  check('throttling A to 4 GB/s makes A total 113.5s', approx(slowA.groupA.plan.totalSeconds, 113.5), `A=${slowA.groupA.plan.totalSeconds}`)
  check('strategy winner flips to B', slowA.faster === 'B' && slowA.deltaSeconds > 0)

  const singleA = buildComparison(GROUP_A_PRESETS[2].build(), GROUP_B_PRESETS[1].build())
  check('preset swap works (1 batch A / 6 batches B)',
    singleA.groupA.plan.batches.length === 1 && singleA.groupB.plan.batches.length === 6)
}

console.log('\n[3] Pause semantics and confirmation rule')
{
  const plan = createLabPlan()
  let engine = startEngine(createEngine(plan, { seedConfirmedShardIds: [] }))
  // Advance through freeze (8s) + queue (6s) and ~6s into B-01 (cap 6).
  for (let i = 0; i < 40; i += 1) engine = stepEngine(engine, 0.5)
  check('engine reaches transfer phase', engine.phase === 'transfer', engine.phase ?? 'null')
  const b0 = engine.batches[0]
  check('B-01 is transferring with ~36 GB accumulated',
    b0.status === 'transferring' && approx(b0.transferred, 36, 0.01), `transferred=${b0.transferred}`)
  check('partial batch is NOT confirmed', !b0.confirmed && engine.confirmedShardIds.length === 0)

  const paused = pauseEngine(engine)
  check('pause sets status', paused.status === 'paused')
  const frozenBatches = JSON.stringify(paused.batches.map((b) => b.transferred))
  const frozenClock = paused.clock
  const afterHugeDt = stepEngine(paused, 1000)
  check('stepping while paused returns the same state (no accumulation)', afterHugeDt === paused)
  check('pause freezes transferred bytes',
    JSON.stringify(afterHugeDt.batches.map((b) => b.transferred)) === frozenBatches)
  check('pause freezes virtual clock', afterHugeDt.clock === frozenClock)

  const resumed = resumeEngine(afterHugeDt)
  const afterOneTick = stepEngine(resumed, 0.5)
  check('resume continues from offset: +3 GB at 6 GB/s',
    approx(afterOneTick.batches[0].transferred, 39, 1e-6), `now=${afterOneTick.batches[0].transferred}`)

  const run = driveToEnd(startEngine(createEngine(plan, { seedConfirmedShardIds: [] })))
  check('fresh run terminates completed', run.state.status === 'completed', run.state.status)
  check('no confirmation/over-transfer/consistency invariant violations',
    run.invariants.length === 0, run.invariants.join('；'))
  check('all six shards confirmed in batch order',
    JSON.stringify(run.state.confirmedShardIds) === JSON.stringify(['S0', 'S1', 'S2', 'S3', 'S4', 'S5']),
    run.state.confirmedShardIds.join(','))
  check('all three batches completed+confirmed',
    run.state.batches.every((b) => b.status === 'completed' && b.confirmed))
  const finalConsistency = verifyLiveConsistency(plan, run.state.batches)
  check('final progress/table consistency ok and 100%',
    finalConsistency.ok && approx(finalConsistency.overallPct, 100), finalConsistency.mismatches.join('；'))

  // Immediate failure mid-batch leaves the partial batch unconfirmed.
  let mid = startEngine(createEngine(plan, { seedConfirmedShardIds: [] }))
  for (let i = 0; i < 40; i += 1) mid = stepEngine(mid, 0.5)
  const failedMid = failEngine(mid, 'transfer')
  check('mid-transfer failure records phase transfer',
    failedMid.status === 'failed' && failedMid.failurePhase === 'transfer')
  check('partial B-01 stays unconfirmed after failure',
    failedMid.batches[0].transferred > 0 && failedMid.batches[0].transferred < failedMid.batches[0].bytes &&
    !failedMid.batches[0].confirmed && failedMid.confirmedShardIds.length === 0)
}

console.log('\n[4] Seed run record: required preserved fields')
{
  const seedRecords = createSeedRecords()
  check('exactly one seed record RUN-0248', seedRecords.length === 1 && seedRecords[0].id === 'RUN-0248')
  const rec = seedRecords[0]
  check('status failed with failure phase transfer',
    rec.status === 'failed' && rec.failurePhase === 'transfer' && rec.failurePhaseLabel === '批次传输')
  check('source topology version retained', rec.sourceTopology.version.startsWith('topo-source-train-4w-'))
  check('target topology version retained (n=4 sharded)',
    rec.targetTopology.version.startsWith('topo-target-shard-n4-') && rec.targetTopology.nodeCount === 4)
  check('checkpoint summary digest matches domain checksum',
    rec.checkpoint.digest === checksum(seedShards) && rec.checkpoint.totalBytesGb === 324 &&
    rec.checkpoint.id === 'checkpoint-48200' && rec.checkpoint.step === 48200)
  check('confirmed shards snapshot is S0,S1', JSON.stringify(rec.confirmedShards) === JSON.stringify(['S0', 'S1']))
  check('capacity snapshot flags worker-02 114/96 overflow',
    !rec.capacity.ok && rec.capacity.overloaded[0]?.nodeId === 'worker-02' &&
    rec.capacity.overloaded[0]?.usedGb === 114 && rec.capacity.overloaded[0]?.overflowGb === 18)
  check('status summary says 2/6 shards', rec.statusSummary.shardsConfirmed === 2 && rec.statusSummary.batchTotal === 3)
  check('recovery conclusion references the boundary',
    rec.recovery.recoverable && rec.recovery.text.includes('2/6') && rec.recovery.text.includes('worker-02'))
  check('strategy snapshot records per-batch caps/durations',
    rec.strategy.batches.length === 3 && approx(rec.strategy.batches[0].durationSeconds, 19))
}

console.log('\n[5] Armed phase failure -> record, then parameter re-verification & append-only history')
{
  const plan = createLabPlan()
  let armed = createLabEngine(plan, 4, true)
  armed = armFailure(armed, 'transfer')
  armed = startEngine(armed)
  const run = driveToEnd(armed, 1)
  check('armed transfer fault terminates as failed', run.state.status === 'failed' && run.state.failurePhase === 'transfer')
  check('inherited boundary S0,S1 stays confirmed',
    JSON.stringify(run.state.confirmedShardIds) === JSON.stringify(['S0', 'S1']))

  const first = createSeedRecords()[0]
  const { id, seq } = nextRunId([first])
  const rec249 = buildRunRecord({ id, seq, engine: run.state, nodeCount: 4, partitioned: true, trigger: 'manual' })
  check('new record gets RUN-0249', rec249.id === 'RUN-0249' && rec249.seq === 249)
  check('RUN-0249 capacity still flags n=4 overflow', !rec249.capacity.ok)

  // Parameter change: 6 nodes -> capacity re-verifies OK; fresh full run.
  const target6 = buildTargetTopology(6, true, seedShards)
  const cap6 = evaluateCapacity(target6, seedShards)
  check('capacity re-verified at 6 nodes: all OK', cap6.ok && cap6.nodes.length === 6)
  const replicated = evaluateCapacity(buildTargetTopology(4, false, seedShards), seedShards)
  check('replicated mode 4x384 GB passes (324 used)', replicated.ok && replicated.nodes[0].usedGb === 324)

  let fresh6 = startEngine(createFreshEngine(plan, 6, true))
  const done6 = driveToEnd(fresh6, 1)
  check('n=6 fresh run completes', done6.state.status === 'completed' && done6.invariants.length === 0, done6.invariants.join('；'))
  const { id: id2, seq: seq2 } = nextRunId([first, rec249])
  const rec250 = buildRunRecord({ id: id2, seq: seq2, engine: done6.state, nodeCount: 6, partitioned: true, trigger: 'manual' })
  check('second new record gets RUN-0250 and n6 version',
    rec250.id === 'RUN-0250' && rec250.targetTopology.version.startsWith('topo-target-shard-n6-') && rec250.capacity.ok)
  check('completed record confirms all shards and conclusion',
    rec250.status === 'completed' && rec250.confirmedShards.length === 6 && rec250.recovery.title.includes('全部确认'))

  const snapshot = JSON.stringify(first)
  let history = appendRecord([first], rec249)
  history = appendRecord(history, rec250)
  check('history grows append-only to 3 records', history.length === 3)
  check('seed record untouched after appends (immutable snapshot)', JSON.stringify(history[0]) === snapshot)
  check('old RUN-0248 still reports n=4 / failed / S0,S1',
    history[0].targetTopology.nodeCount === 4 && history[0].status === 'failed' &&
    history[0].failurePhase === 'transfer' && JSON.stringify(history[0].confirmedShards) === JSON.stringify(['S0', 'S1']))
  const next = nextRunId(history)
  check('next run id continues at RUN-0251', next.id === 'RUN-0251' && next.seq === 251)
}

console.log('\n[6] Recovery after failure with edited parameters')
{
  const plan = createLabPlan()
  let engine = startEngine(createLabEngine(plan, 4, true))
  for (let i = 0; i < 40; i += 1) engine = stepEngine(engine, 0.5)
  // B-01 inherited; ~6s into B-02 at 7.2 GB/s -> ~43 GB partial.
  check('B-02 is partially transferred before failure',
    engine.batches[1].status === 'transferring' && engine.batches[1].transferred > 40 && engine.batches[1].transferred < 114)
  const failed = failEngine(engine, 'transfer')

  // User lowers B-02 cap to 4.0 before recovering.
  const newCaps = { ...DEFAULT_LAB_SPECS.reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.id]: s.capGbps }), {}), 'B-02': 4 }
  const newPlan = createLabPlan(newCaps)
  check('edited plan recomputes B-02 duration to 28.5s', approx(newPlan.batches[1].durationSeconds, 28.5))

  const recovery = createRecoveryEngine(failed, newPlan)
  check('recovery engine is running and linked to failed token',
    recovery.status === 'running' && recovery.resumedFrom === failed.runToken)
  check('recovery inherits only confirmed S0,S1; B-01 stays confirmed',
    JSON.stringify(recovery.confirmedShardIds) === JSON.stringify(['S0', 'S1']) && recovery.batches[0].confirmed)
  check('recovery uses new effective bandwidth for B-02', approx(recovery.batches[1].effectiveGbps, 4))

  const run = driveToEnd(recovery, 0.5)
  check('recovery run completes with no invariant violations',
    run.state.status === 'completed' && run.invariants.length === 0, run.invariants.join('；'))
  check('recovery confirms all six shards', run.state.confirmedShardIds.length === 6)

  const failedRecord = buildRunRecord({ id: 'RUN-0249', seq: 249, engine: failed, nodeCount: 4, partitioned: true, trigger: 'manual' })
  const recoveryRecord = buildRunRecord({ id: 'RUN-0250', seq: 250, engine: run.state, nodeCount: 4, partitioned: true, trigger: 'recovery' })
  check('recovery record links to failed run', recoveryRecord.recoveredFrom === failed.runToken && recoveryRecord.status === 'completed')
  check('failed record keeps partial B-02 unconfirmed (2 shards)',
    failedRecord.status === 'failed' && failedRecord.confirmedShards.length === 2)
  const history = appendRecord(appendRecord([createSeedRecords()[0]], failedRecord), recoveryRecord)
  check('history retains both failed and recovery outcomes',
    history.length === 3 && history[1].status === 'failed' && history[2].status === 'completed')
}

console.log('\n[7] Consistency checker guards')
{
  const plan = createLabPlan()
  const good = verifyLiveConsistency(plan, createEngine(plan).batches)
  check('idle plan consistency ok (inherited B-01 at 100%)', good.ok, good.mismatches.join('；'))
  const tampered = createEngine(plan)
  tampered.batches[0] = { ...tampered.batches[0], confirmed: true, status: 'pending' }
  const bad = verifyLiveConsistency(plan, tampered.batches)
  check('checker flags confirmed-flag/state contradiction', !bad.ok && bad.mismatches.some((m) => m.includes('未完成批次被标记确认')))
}

console.log('\n[8] App SSR render smoke (all panels + required vocabulary)')
{
  const html = renderToString(<App />)
  const required = [
    '弹性检查点迁移调度',
    '迁移调度 · 分批带宽上限',
    '带宽上限',
    '总预计时长（含排队 + 恢复）',
    '进度条 ↔ 计划表逐项核对',
    '输入检查点摘要',
    '策略对比 · 同总字节 / 不同分片组与批次策略',
    '分片组 A · 粗粒度',
    '分片组 B · 细粒度',
    '总字节一致',
    '分片恢复验证',
    '参数复验 · 容量 / 状态摘要 / 恢复结论',
    '运行记录 · 不可变历史',
    'RUN-0248',
    '源拓扑版本',
    '目标拓扑版本',
    '已确认分片',
    '失败阶段',
    '历史运行不会被新结果覆盖',
    '暂停期间',
  ]
  const missing = required.filter((text) => !html.includes(text))
  check('SSR HTML contains every required label', missing.length === 0, `missing: ${missing.join(' | ')}`)
  check('SSR HTML has no NaN', !html.includes('NaN'))
  check('SSR HTML renders batch rows B-01/B-02/B-03', ['B-01', 'B-02', 'B-03'].every((id) => html.includes(id)))
  check('SSR HTML renders comparison batches A-B1 / B-B1', html.includes('A-B1') && html.includes('B-B1'))
  console.log(`  (SSR HTML ${html.length} chars)`)
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`} — ${checks} assertions\n`)
if (failures > 0) process.exitCode = 1
