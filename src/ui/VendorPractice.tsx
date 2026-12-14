import { useState } from 'react';
import { SCENARIO_PRESETS } from '../scenarios/presets';
import { simulatePing } from '../engine/simulator';
import type { CliVendor } from '../engine/cliExporter';
import CliTerminal from './CliTerminal';

const task = SCENARIO_PRESETS.find(p => p.id === 'trouble-return-route')!;
const guide = {
  huawei: ['display ip routing-table', 'system-view', 'ip route-static 192.168.1.0 255.255.255.0 10.0.12.1', 'return'],
  cisco: ['enable', 'show ip route', 'configure terminal', 'ip route 192.168.1.0 255.255.255.0 10.0.12.1', 'end'],
};

export function VendorPractice({ initial }: { initial: CliVendor }) {
  const [vendor, setVendor] = useState(initial);
  const [topology, setTopology] = useState(task.topology);
  const [round, setRound] = useState(0);
  const [result, setResult] = useState<ReturnType<typeof simulatePing>>();
  const device = topology.devices.find(d => d.id === 'r2')!;
  return <div className="vendor-practice">
    <div>
      <h2>让应答回到 PC1</h2>
      <p>PC1 能把请求发给 PC2，回包却停在 R2。先查 R2 的路由表，再补一条到 192.168.1.0/24 的静态路由。</p>
      <p>PC1 → R1 → R2 → PC2<br/>R1 与 R2 相连的接口地址为 10.0.12.1。</p>
      <details key={vendor}>
        <summary>查看{vendor === 'huawei' ? '华为' : '思科'}参考命令</summary>
        <pre>{guide[vendor].join('\n')}</pre>
      </details>
      <p>在 R2 终端逐行输入。切换厂商会保留拓扑，想重新练习可点重置。</p>
      <div className="hub-actions">
        <button onClick={() => setResult(simulatePing(topology, task.srcDeviceId, task.dstIp))}>模拟验收</button>
        <button onClick={() => { setTopology(task.topology); setResult(undefined); setRound(r => r + 1); }}>重置练习</button>
      </div>
      <p role="status">{result && (result.success ? '通过 · PC1 和 PC2 已能双向通信。' : '未通过 · ' + result.summary)}</p>
    </div>
    <div className="vendor-console">
      <CliTerminal key={round} initialVendor={vendor} onVendorChange={setVendor}
        topology={topology} device={device}
        onUpdateTopology={next => { setTopology(next); setResult(undefined); }}/>
    </div>
  </div>;
}
