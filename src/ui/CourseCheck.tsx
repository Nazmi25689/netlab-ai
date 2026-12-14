import { useState } from 'react';

const questions: Record<string, { task: string; ask: string; options: string[]; correct: number; why: string }> = {
  'teach-same-cross': {
    task: '先向 PC3 发包，再把目标改为 PC2（192.168.10.20）重测。对比两条路径。',
    ask: '从 PC1 发出的哪一组请求经过了 R1？',
    options: ['访问 PC2', '访问 PC3'], correct: 1,
    why: 'PC1 和 PC2 在同一网段。访问另一网段的 PC3 时，需要先将帧交给网关。',
  },
  'teach-vlan-trunk': {
    task: '发包后打开数据包对比，观察 SW1 和 SW2 转发时的 VLAN 标签。',
    ask: 'PC-A 访问 PC-C，哪段链路携带 VLAN 10 标签？',
    options: ['SW1 到 SW2', 'PC-A 到 SW1'], correct: 0,
    why: '这条 Trunk 需要区分多个 VLAN。通往终端的 Access 链路使用无标签帧。',
  },
  'teach-rs': {
    task: '发包后对比 R1 前后的 VLAN 标签，再点开 R1 查看子接口。',
    ask: 'PC-V10 访问 PC-V20，R1 转发出去的帧带哪个标签？',
    options: ['VLAN 10', 'VLAN 20'], correct: 1,
    why: '路由器将报文转到目标网段，在返回交换机时使用目标 VLAN 的标签。',
  },
  'teach-ospf': {
    task: '先发包，再断开 R1 与 R3 的直连链路并重测。点击 R1 查看下一跳。',
    ask: '直连链路断开后，去往 PC2 的流量怎样到达 R3？',
    options: ['经 R2 绕行', '仍走原链路'], correct: 0,
    why: '在这个三角拓扑中，模拟器重新计算最短可用路径，R2 成为下一跳。',
  },
};

export function CourseCheck({ id, tested }: { id: string; tested: boolean }) {
  const [answer, choose] = useState<number>();
  const q = questions[id];
  if (!q) return null;
  return <div className="mt-2 space-y-2 border-t border-line pt-2 text-xs text-ink">
    <p>{q.task}</p>
    {tested && <>
      <strong className="block">想一想 · {q.ask}</strong>
      {q.options.map((option, index) => <button key={option} onClick={() => choose(index)}
        className="block w-full rounded border border-line bg-white p-1 text-left hover:border-brand aria-pressed:border-brand aria-pressed:text-brand"
        aria-pressed={index === answer}>{option}</button>)}
      {answer !== undefined && <p role="status">{answer === q.correct ? '答对了！' + q.why : '再对照预设拓扑和逐跳记录看看。'}</p>}
    </>}
  </div>;
}
