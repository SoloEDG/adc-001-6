import { useMemo, useState } from 'react'
import { ArrowLeftRight, Check, Equal, Gauge, Scale } from 'lucide-react'
import {
  buildComparison,
  GROUP_A_PRESETS,
  GROUP_B_PRESETS,
  CompareGroupKey,
  StrategyPreset,
} from '../compare'
import { BatchPlanTable } from './BatchPlanTable'
import { formatDuration } from '../domain'
import type { ComparisonResult } from '../compare'

function capsFromPreset(preset: StrategyPreset): Record<string, number> {
  return Object.fromEntries(preset.build().map((spec) => [spec.id, spec.capGbps]))
}

interface LiftedGroupProps {
  groupKey: CompareGroupKey
  presets: StrategyPreset[]
  presetId: string
  onPreset: (id: string) => void
  caps: Record<string, number>
  onCap: (id: string, value: number) => void
  group: ComparisonResult['groupA']
}

function CompareGroupLifted({ groupKey, presets, presetId, onPreset, caps, onCap, group }: LiftedGroupProps) {
  const isA = groupKey === 'A'
  return (
    <section className={`compare-card compare-${groupKey.toLowerCase()}`}>
      <header className="compare-card-head">
        <div>
          <h3>{group.name}</h3>
          <p>{group.granularity}</p>
        </div>
        <span className={`compare-total ${isA ? 'tone-a' : 'tone-b'}`}>
          <small>总预计时长</small>
          <b>{group.plan.totalSeconds.toFixed(1)}s</b>
          <em>{formatDuration(group.plan.totalSeconds)}</em>
        </span>
      </header>

      <div className="compare-preset-row">
        <label htmlFor={`preset-${groupKey}`}>批次策略</label>
        <select id={`preset-${groupKey}`} value={presetId} onChange={(event) => onPreset(event.target.value)}>
          {presets.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </div>

      <div className="compare-breakdown">
        {group.plan.phases.map((phase) => (
          <span key={phase.id} title={phase.detail}>
            <i>{phase.label}</i>
            <b>{phase.seconds.toFixed(1)}s</b>
          </span>
        ))}
      </div>

      <div className="share-bar" aria-label={`${group.name} 字节占比分段进度条`}>
        {group.geometry.items.map((item) => (
          <span
            key={item.batchId}
            className={`share-segment share-${groupKey.toLowerCase()}`}
            style={{ width: `${item.trackSharePct}%` }}
            title={`${item.batchId} 占总字节 ${item.trackSharePct.toFixed(1)}%；计划表同值`}
          >
            <em>{item.trackSharePct >= 12 ? `${item.trackSharePct.toFixed(0)}%` : ''}</em>
          </span>
        ))}
      </div>

      <BatchPlanTable
        plan={group.plan}
        report={group.geometry}
        caps={caps}
        onCapChange={onCap}
        capsEditable
        idPrefix={`compare-${groupKey}`}
      />

      <div className={`geometry-check ${group.geometry.ok ? 'is-ok' : 'is-bad'}`}>
        <Check size={13} strokeWidth={3} />
        进度条分段与计划表逐项核对：{group.geometry.items.filter((item) => item.ok).length}/{group.geometry.items.length} 项一致
        {!group.geometry.ok && <span className="geometry-errors">{group.geometry.mismatches.join('；')}</span>}
      </div>
    </section>
  )
}

export function ComparePanel() {
  const [presetAId, setPresetAId] = useState(GROUP_A_PRESETS[0].id)
  const [presetBId, setPresetBId] = useState(GROUP_B_PRESETS[0].id)
  const [capsA, setCapsA] = useState<Record<string, number>>(() => capsFromPreset(GROUP_A_PRESETS[0]))
  const [capsB, setCapsB] = useState<Record<string, number>>(() => capsFromPreset(GROUP_B_PRESETS[0]))

  const presetA = GROUP_A_PRESETS.find((item) => item.id === presetAId) ?? GROUP_A_PRESETS[0]
  const presetB = GROUP_B_PRESETS.find((item) => item.id === presetBId) ?? GROUP_B_PRESETS[0]
  const specsA = useMemo(() => presetA.build(), [presetA])
  const specsB = useMemo(() => presetB.build(), [presetB])
  const comparison = useMemo(
    () => buildComparison(specsA, specsB, { A: capsA, B: capsB }, { A: presetAId, B: presetBId }),
    [specsA, specsB, capsA, capsB, presetAId, presetBId],
  )

  const phaseRows = comparison.groupA.plan.phases.map((phaseA) => {
    const phaseB = comparison.groupB.plan.phases.find((phase) => phase.id === phaseA.id)
    return { id: phaseA.id, label: phaseA.label, a: phaseA.seconds, b: phaseB?.seconds ?? 0 }
  })

  return (
    <article id="compare" className="panel compare-panel panel-wide">
      <div className="panel-head">
        <div>
          <h2>策略对比 · 同总字节 / 不同分片组与批次策略</h2>
          <p>两个大小不同的分片组承载相同 324 GB；修改任一批次带宽上限或策略后耗时即时重算。</p>
        </div>
        <span className="tag"><Scale size={12} /> 324 GB = 324 GB</span>
      </div>

      <div className="compare-verdict">
        <div className="verdict-byte">
          <Equal size={18} />
          <div><b>总字节一致</b><small>A {comparison.totalBytesA} GB · B {comparison.totalBytesB} GB（tensor 108 + optimizer 216）</small></div>
        </div>
        <div className="verdict-result">
          <Gauge size={18} />
          <div>
            <b>
              {comparison.faster === 'tie'
                ? '两组耗时相同'
                : `分片组 ${comparison.faster} 的策略更快 ${Math.abs(comparison.deltaSeconds).toFixed(1)}s`}
            </b>
            <small>
              A {comparison.groupA.plan.totalSeconds.toFixed(1)}s vs B {comparison.groupB.plan.totalSeconds.toFixed(1)}s
              （Δ {comparison.deltaSeconds >= 0 ? '+' : ''}{comparison.deltaSeconds.toFixed(1)}s，A−B）
            </small>
          </div>
        </div>
        <div className="verdict-delta">
          <ArrowLeftRight size={16} />
          <span>传输差 {comparison.transferDeltaSeconds >= 0 ? '+' : ''}{comparison.transferDeltaSeconds.toFixed(1)}s · 恢复差 {comparison.recoveryDeltaSeconds >= 0 ? '+' : ''}{comparison.recoveryDeltaSeconds.toFixed(1)}s</span>
        </div>
      </div>

      <div className="compare-grid">
        <CompareGroupLifted
          groupKey="A"
          presets={GROUP_A_PRESETS}
          presetId={presetAId}
          onPreset={(id) => {
            setPresetAId(id)
            const preset = GROUP_A_PRESETS.find((item) => item.id === id)
            if (preset) setCapsA(capsFromPreset(preset))
          }}
          caps={capsA}
          onCap={(id, value) => setCapsA((prev) => ({ ...prev, [id]: value }))}
          group={comparison.groupA}
        />
        <CompareGroupLifted
          groupKey="B"
          presets={GROUP_B_PRESETS}
          presetId={presetBId}
          onPreset={(id) => {
            setPresetBId(id)
            const preset = GROUP_B_PRESETS.find((item) => item.id === id)
            if (preset) setCapsB(capsFromPreset(preset))
          }}
          caps={capsB}
          onCap={(id, value) => setCapsB((prev) => ({ ...prev, [id]: value }))}
          group={comparison.groupB}
        />
      </div>

      <div className="compare-breakdown-table-wrap">
        <table className="compare-breakdown-table">
          <thead>
            <tr><th>阶段（总预计覆盖排队与恢复）</th><th className="num">分片组 A</th><th className="num">分片组 B</th><th className="num">差值 A−B</th></tr>
          </thead>
          <tbody>
            {phaseRows.map((row) => (
              <tr key={row.id}>
                <td>{row.label}</td>
                <td className="num mono">{row.a.toFixed(1)}s</td>
                <td className="num mono">{row.b.toFixed(1)}s</td>
                <td className={`num mono delta-${Math.sign(row.a - row.b)}`}>{row.a - row.b >= 0 ? '+' : ''}{(row.a - row.b).toFixed(1)}s</td>
              </tr>
            ))}
            <tr className="total-row">
              <td><b>总预计时长</b></td>
              <td className="num mono"><b>{comparison.groupA.plan.totalSeconds.toFixed(1)}s</b></td>
              <td className="num mono"><b>{comparison.groupB.plan.totalSeconds.toFixed(1)}s</b></td>
              <td className={`num mono delta-${Math.sign(comparison.deltaSeconds)}`}><b>{comparison.deltaSeconds >= 0 ? '+' : ''}{comparison.deltaSeconds.toFixed(1)}s</b></td>
            </tr>
          </tbody>
        </table>
      </div>

      <ul className="compare-explanation">
        {comparison.explanation.map((line) => <li key={line}><Check size={12} />{line}</li>)}
      </ul>
    </article>
  )
}
