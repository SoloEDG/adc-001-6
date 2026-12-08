import { Boxes, TriangleAlert, ArrowRight } from 'lucide-react'
import { seedShards, shardById, TopologyVersion, CapacityReport } from '../domain'

interface TopologyPanelProps {
  nodes: number
  partitioned: boolean
  onNodesChange: (nodes: number) => void
  onPartitionedChange: (partitioned: boolean) => void
  source: TopologyVersion
  target: TopologyVersion
  capacity: CapacityReport
}

export function TopologyPanel({
  nodes,
  partitioned,
  onNodesChange,
  onPartitionedChange,
  source,
  target,
  capacity,
}: TopologyPanelProps) {
  return (
    <article id="topology" className="panel topology-panel">
      <div className="panel-head">
        <div>
          <h2>拓扑与分片映射</h2>
          <p>节点数或分片模式改变后，目标布局、容量边界与拓扑版本立即重算。</p>
        </div>
        <span className={partitioned ? 'tag' : 'tag tag-orange'}>{partitioned ? 'PARAMETER SHARDING' : 'REPLICATED'}</span>
      </div>
      <div className="controls">
        <label className="toggle-row">
          参数分片
          <input type="checkbox" checked={partitioned} onChange={(event) => onPartitionedChange(event.target.checked)} />
          <span className="switch" />
        </label>
        <div className="stepper">
          <span>工作节点</span>
          <button aria-label="减少节点" onClick={() => onNodesChange(Math.max(2, nodes - 1))}>−</button>
          <b>{nodes}</b>
          <button aria-label="增加节点" onClick={() => onNodesChange(Math.min(8, nodes + 1))}>+</button>
        </div>
      </div>

      <div className="topo-versions">
        <span className="topo-version-chip" title={source.label}>
          <Boxes size={12} /> 源 <code>{source.version}</code>
        </span>
        <ArrowRight size={13} className="topo-arrow" />
        <span className={`topo-version-chip target ${capacity.ok ? '' : 'is-warn'}`} title={target.label}>
          <Boxes size={12} /> 目标 <code>{target.version}</code>
        </span>
      </div>

      <div id="shards" className="node-grid">
        {target.nodes.map((node) => {
          const assigned = node.shardIds
            .map((id) => shardById(seedShards, id))
            .filter((shard): shard is (typeof seedShards)[number] => Boolean(shard))
          const over = node.usedGb > node.capacityGb
          return (
            <div className={`node ${over ? 'node-over' : ''}`} key={node.id}>
              <div className="node-head">
                <span><i className="node-dot" />{node.id}</span>
                <small className={over ? 'bad-text' : ''}>{node.usedGb}/{node.capacityGb} GB{over ? ` · 超 ${node.usedGb - node.capacityGb}` : ''}</small>
              </div>
              <div className="capacity">
                <span style={{ width: `${Math.min(100, (node.usedGb / node.capacityGb) * 100)}%`, background: over ? '#c0563f' : undefined }} />
              </div>
              <div className="shard-list">
                {assigned.length ? assigned.map((shard) => (
                  <div className="shard" key={shard.id}>
                    <b>{shard.id}</b>
                    <span>{shard.bytes} GB weights</span>
                    <span>{shard.optimizerBytes} GB state</span>
                  </div>
                )) : <div className="empty-node">空闲节点，可接收迁移分片</div>}
              </div>
            </div>
          )
        })}
      </div>

      <div className={`capacity-strip ${capacity.ok ? 'is-ok' : 'is-bad'}`}>
        {capacity.ok ? (
          <>容量预检：{capacity.nodes.length} 个目标节点全部满足 {capacity.totalUsedGb}/{capacity.totalCapacityGb} GB 边界。</>
        ) : (
          <>
            <TriangleAlert size={13} />
            容量预检未通过：{capacity.overloaded.map((node) => `${node.nodeId} ${node.usedGb}/${node.capacityGb} GB（超 ${node.overflowGb} GB）`).join('；')}。修改节点数后请重新验证。
          </>
        )}
      </div>

      <div className="legend">
        <span><i className="legend-a" />张量权重</span>
        <span><i className="legend-b" />优化器状态</span>
        <span className="hint">拖动参数后自动重算目标分配与拓扑版本</span>
      </div>
    </article>
  )
}
