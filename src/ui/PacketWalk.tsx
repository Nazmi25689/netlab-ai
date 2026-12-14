import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Pause, Play, X } from 'lucide-react';
import type { PacketSnapshot, TraceStep } from '../engine/types';
import './packet.css';

const fields = [
  ['srcMac', '源 MAC'], ['dstMac', '目的 MAC'], ['vlanTag', 'VLAN 标签'],
  ['srcIp', '源 IP'], ['dstIp', '目的 IP'], ['ttl', 'TTL'],
  ['protocol', '协议'], ['icmpType', 'ICMP 类型'], ['dstPort', '目的端口'],
] as const;
function changes(before: PacketSnapshot | undefined, now: PacketSnapshot) {
  if (!before) return '本方向的首个报文，后续每一跳都和前一跳对照。';
  const notes: string[] = [];
  if (before.ttl > now.ttl) notes.push('三层转发使 TTL 减少 ' + (before.ttl - now.ttl) + '。');
  if (before.srcMac !== now.srcMac || before.dstMac !== now.dstMac) notes.push('下一段链路使用新的 MAC 地址。');
  if (before.vlanTag !== now.vlanTag) notes.push(now.vlanTag === undefined ? '移除 VLAN 标签。' : '当前 VLAN 标签为 ' + now.vlanTag + '。');
  const nat = now.natTranslated;
  if (nat) notes.push((nat.direction === 'snat' ? '源' : '目的') + '地址转换为 ' + nat.toIp + '。');
  return notes.join(' ') || '本跳所列报文字段保持不变。';
}

export function PacketWalk({ steps }: { steps: TraceStep[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, select] = useState(0);
  const [large, enlarge] = useState(false);
  const [playing, play] = useState(false);
  const last = steps.length - 1;
  const step = steps[Math.min(index, last)];
  const prev = index > 0 && steps[index - 1]?.direction === step?.direction ? steps[index - 1] : undefined;
  const now = step?.packetSnapshot;
  const before = prev?.packetSnapshot;
  useEffect(() => {
    if (!playing) return;
    if (index >= last) { play(false); return; }
    const timer = window.setTimeout(() => select(index + 1), 2000);
    return () => window.clearTimeout(timer);
  }, [playing, index, last]);
  if (!now) return null;
  const jump = (i: number) => { play(false); select(i); };
  return <>
    <button className="mx-2 mb-2 rounded border border-brand bg-brand-soft p-2 text-xs font-semibold text-brand"
      onClick={() => { jump(0); dialog.current?.showModal(); }}>数据包对比 · 逐跳回放</button>
    <dialog className={large ? 'packet-walk packet-large' : 'packet-walk'} ref={dialog} onClose={() => play(false)} aria-label="数据包对比">
      <header><strong>数据包对比</strong><button onClick={() => enlarge(!large)}>{large ? '还原窗口' : '投屏放大'}</button><button aria-label="关闭回放" onClick={() => dialog.current?.close()}><X size={20}/></button></header>
      <nav aria-label="选择报文跳次">{steps.map((s, i) =>
        <button key={i} aria-pressed={index === i} onClick={() => jump(i)}>{s.direction === 'forward' ? '去' : '回'} {s.hopIndex} · {s.deviceName}</button>)}</nav>
      <p>{step.humanSummary}</p>
      <table><thead><tr><th>字段</th><th>{before ? '上一跳 · ' + prev?.deviceName : '起点'}</th><th>本跳 · {step.deviceName}</th></tr></thead>
        <tbody>{fields.map(([field, label]) => {
          if (field !== 'vlanTag' && now[field] === undefined && before?.[field] === undefined) return null;
          const empty = field === 'vlanTag' ? '无标签' : '—';
          return <tr key={field}><th>{label}</th><td>{before ? before[field] ?? empty : '—'}</td>
            <td className={before && before[field] !== now[field] ? 'changed' : ''}>{now[field] ?? empty}</td></tr>;
        })}</tbody>
      </table>
      <p aria-live="polite">{changes(before, now)}</p>
      <small>基于模拟报文快照，MAC 为虚拟地址。蓝色表示本跳变化，回程从新报文开始。</small>
      <footer>
        <button disabled={index === 0} onClick={() => jump(index - 1)}><ArrowLeft size={16}/>上一跳</button>
        <button onClick={() => { if (index === last) select(0); play(!playing); }}>
          {playing ? <Pause size={16}/> : <Play size={16}/>}{playing ? '暂停' : index === last ? '重播' : '播放'}</button>
        <button disabled={index === last} onClick={() => jump(index + 1)}>下一跳<ArrowRight size={16}/></button>
      </footer>
    </dialog>
  </>;
}
