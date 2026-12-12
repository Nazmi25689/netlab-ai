import type { Topology, PingResult } from './types';
import type { ConfigReviewReport } from './configReviewer';
import type { SkillDimension } from './learningProfile';
import { applyFix } from './fixApplier';
import { isIpv4 } from './ip';
import { simulatePing } from './simulator';

export interface Quiz {
  prompt: string;
  choices: string[];
  correct: number;
  explanation: string;
}

export interface Topic {
  title: string;
  dimension: SkillDimension;
  facts: string[];
  prompt: string;
  points: string[];
  probe: (answer: string) => Quiz;
}

export function markQuiz(quiz: Quiz, selected: number) {
  return selected === quiz.correct && selected >= 0 && selected < quiz.choices.length;
}

function choice(prompt: string, answer: string, others: [string, string], explanation: string): Quiz {
  const correct = Math.floor(Math.random() * 3);
  const choices: string[] = [...others];
  choices.splice(correct, 0, answer);
  return { prompt, choices, correct, explanation };
}

function pathOf(ping: PingResult) {
  return ping.forward.map(s => s.deviceName).join(' → ');
}

/** 仿真题只计算副本上的去回程结果，永远不调用编辑器或盲排考场的写操作。 */
function predict(prompt: string, ping: PingResult): Quiz {
  return {
    prompt,
    choices: ['请求和应答均能到达', '请求在去程丢失', '请求到达，但应答在回程丢失'],
    correct: ping.success ? 0 : ping.return.length ? 2 : 1,
    explanation: ping.summary + ' 去程经过 ' + pathOf(ping) + '。' +
      (ping.return.length ? ' 回程经过 ' + ping.return.map(s => s.deviceName).join(' → ') + '。' : ''),
  };
}

export function buildDefense(topo: Topology, srcId: string, target: string, review: ConfigReviewReport): Topic[] {
  const src = topo.devices.find(d => d.id === srcId);
  const dst = target.trim();
  if (!src || !src.interfaces.some(i => i.ip && isIpv4(i.ip)) || !isIpv4(dst) ||
      !topo.devices.some(d => d.id !== srcId && d.interfaces.some(i => i.ip === dst)) ||
      src.interfaces.some(i => i.ip === dst)) return [];

  const run = (t: Topology) => simulatePing(t, srcId, dst);
  const current = run(topo);
  const pair = `${src.name} → ${dst}`;
  const fix = current.failure?.fixSuggestion;
  const topics: Topic[] = [];
  const devices = [...topo.devices].sort((a,b) => Number(b.id === fix?.deviceId) - Number(a.id === fix?.deviceId));
  const name = (id: string) => devices.find(d => d.id === id)?.name ?? id;
  const ports = devices.flatMap(d => d.interfaces.map(i => ({ d, i })));
  const acl = ports.find(({i}) => i.inboundAclId || i.outboundAclId);
  if (acl) {
    const { d, i } = acl;
    const id = i.inboundAclId ?? i.outboundAclId;
    const rules = d.acls?.filter(r => r.aclId === id) ?? [];
    const direction = i.inboundAclId ? '入' : '出';
    topics.push({
      title: 'ACL 访问控制', dimension: 'acl',
      facts: [`${d.name} · ${i.name} · ${direction}方向 ACL ${id}`,
        ...rules.map(r => `#${r.id} ${r.action} ${r.protocol} ${r.srcCidr} → ${r.dstCidr}${r.dstPort ? ':' + r.dstPort : ''}`)],
      prompt: `${d.name} 已经配置了 ACL ${id}。它在哪个方向检查流量？如果一条报文同时符合两条规则，哪条生效？`,
      points: [`在 ${d.name} 的 ${i.name} 上检查${direction}方向的报文。`,
        '按列表顺序匹配，首次命中就停止。即使后面的规则也匹配，仍执行第一条命中规则的动作。'],
      probe: answer => {
        if (/入站|出站|方向|inbound|outbound/i.test(answer) && !/顺序|首|命中|先|第一/.test(answer)) {
          const copy = structuredClone(topo);
          const port = copy.devices.find(x => x.id === d.id)!.interfaces.find(x => x.name === i.name)!;
          if (i.inboundAclId) delete port.inboundAclId;
          else delete port.outboundAclId;
          return predict(`如果只在 ${d.name} 的 ${i.name} 解绑${direction}方向的 ACL ${id}，${pair} 会怎样？`, run(copy));
        }
        if (rules.length >= 2) {
          const copy = structuredClone(topo);
          const list = copy.devices.find(x => x.id === d.id)!.acls!;
          const a = list.findIndex(r => r.aclId === id);
          const b = list.findIndex((r,k) => k > a && r.aclId === id);
          [list[a], list[b]] = [list[b], list[a]];
          const lead = /顺序|首|命中|先|第一/.test(answer) ? '你提到了匹配顺序。' : '我们用一次实际发包来验证。';
          return predict(`${lead}只对调 ACL ${id} 的前两条规则，${pair} 的 Ping 结果会怎样？`, run(copy));
        }
        return choice('在这个仿真器里，如果报文没有命中该 ACL 的任何规则，会发生什么？',
          '隐式拒绝', ['默认放行', '自动改走其他端口'], '绑定 ACL 后，未命中的流量在末尾被隐式拒绝。');
      },
    });
  }

  const missingNat = review.issues.find(i => i.ruleCode === 'NAT_MISSING_ON_PUBLIC_EGRESS');
  const edge = devices.find(d => d.natRequirement || d.id === missingNat?.deviceId || d.natOutbound);
  if (edge) {
    const port = edge.natRequirement?.egressInterface ?? (missingNat?.deviceId === edge.id ? missingNat.interfaceName : undefined) ?? edge.natOutbound?.egressInterface;
    const ip = edge.interfaces.find(i => i.name === port)?.ip;
    topics.push({
      title: '出口地址转换', dimension: 'natGateway',
      facts: [`${edge.name} · ${port} · ${ip ?? '未设地址'}`, edge.natOutbound
        ? `NAT 出口 ${edge.natOutbound.egressInterface} · ${edge.natOutbound.aclId ? 'ACL ' + edge.natOutbound.aclId : edge.natOutbound.aclSrcCidr ?? '默认范围'}` : '当前未启用出口 NAT'],
      prompt: `如果在 ${edge.name} 的 ${port} 启用 Easy IP，匹配的请求和应答各会改写哪个地址？`,
      points: [`去程把源地址改为出口地址${ip ? ' ' + ip : ''}，使外部能向出口回包。`,
        '回程按会话映射把目的地址还原成原主机地址，再向内网转发。'],
      probe: answer => {
        if (fix?.kind === 'enable-nat' && fix.deviceId === edge.id) {
          return predict(`仅按实验要求在 ${edge.name} 的 ${port} 配置出口 NAT，${pair} 将怎样？`, run(applyFix(topo, fix)));
        }
        if (edge.natOutbound && /映射|回程|应答|回包/.test(answer)) {
          const copy = structuredClone(topo);
          delete copy.devices.find(d => d.id === edge.id)!.natOutbound;
          return predict(`如果只关掉 ${edge.name} 的出口 NAT，${pair} 会怎样？`, run(copy));
        }
        return choice('两台内网主机共享一个出口 IP，PAT 靠什么区分它们的 TCP 回包？',
          '端口和会话映射', ['交换机的 PVID', '回包的 TTL'], 'PAT 用端口等会话信息找到原始的内网地址和端口。');
      },
    });
  }

  const routers = devices.filter(d => d.ospfEnabled);
  if (routers.length) {
    const ids = new Set(routers.map(r => r.id));
    const links = topo.links.filter(l => ids.has(l.source.deviceId) && ids.has(l.target.deviceId) && !l.disabled);
    const hop = links.find(l => current.forward.some(s =>
      (s.deviceId === l.source.deviceId && s.outPort === l.source.port) ||
      (s.deviceId === l.target.deviceId && s.outPort === l.target.port))) ?? links[0];
    topics.push({
      title: 'OSPF 选路', dimension: 'ospf',
      facts: ['启用 OSPF · ' + routers.map(d => d.name).join('、'),
        ...links.map(l => name(l.source.deviceId) + ' ↔ ' + name(l.target.deviceId))],
      prompt: `${routers[0].name} 启用了 OSPF。相比手工维护静态路由，这给链路故障后的恢复带来什么好处？有什么前提？`,
      points: ['链路状态变化后，路由器重新计算最短路径，可自动更新路由表。', '要有可达的备用路径且能学到相应路由，单独开启 OSPF 无法消除物理单点。'],
      probe: () => {
        if (!hop) return choice('假设只有一台路由器启用 OSPF，能通过 OSPF 向未启用协议的邻居学习路由吗？',
          '不能建立 OSPF 邻接', ['可以，自动开启邻居的 OSPF', '能，但仅限默认路由'], '双方需要启用并正确配置 OSPF。');
        const copy = structuredClone(topo);
        copy.links.find(l => l.id === hop.id)!.disabled = true;
        return predict(`仅断开 ${name(hop.source.deviceId)}（${hop.source.port}）与 ${name(hop.target.deviceId)} 的链路，重新收敛后 ${pair} 会怎样？`, run(copy));
      },
    });
  }

  const trunk = ports.find(({i}) => i.mode === 'trunk');
  if (trunk) {
    const {d, i} = trunk;
    topics.push({
      title: 'VLAN 隔离', dimension: 'vlan',
      facts: [`${d.name} · ${i.name} · Trunk`, '放行 VLAN · ' + (i.allowedVlans ? i.allowedVlans.join('、') || '无' : '全部')],
      prompt: `为什么 ${d.name} 的 ${i.name} 适合用 Trunk？如果两个部门划入不同的 VLAN，靠这个端口就能互访吗？`,
      points: ['Trunk 可用 802.1Q 标签在一条链路上传输多个获准的 VLAN。', '不同 VLAN 属于不同广播域，跨 VLAN 通信还需要三层转发。'],
      probe: answer => /三层|路由|网关/.test(answer)
        ? choice('若要用一条物理链路连接路由器，让两个 VLAN 互访，应如何设计？',
          '为两个 VLAN 分别建立带对应标签的网关子接口', ['只扩大 Trunk 放行列表', '只在终端上修改 DNS'], '单臂路由通过子接口识别 VLAN，在不同网段之间转发。')
        : choice('标记为 VLAN 20 的帧到达只允许 VLAN 10 的 Trunk 口，会怎样？',
          '被过滤', ['自动改成 VLAN 10', '作为无标签帧透传'], '带标签的帧需要通过端口的 VLAN 放行检查。'),
    });
  }
  const route = devices.find(d => d.staticRoutes?.length);
  if (route) {
    const r = route.staticRoutes![0];
    topics.push({
      title: '静态路由', dimension: 'route', facts: [route.name + ' · ' + r.destination + ' via ' + r.nextHop],
      prompt: `请解释 ${route.name} 的这条静态路由。为什么只检查去程路由不足以证明双方能互通？`,
      points: [`选中这条路由时，匹配 ${r.destination} 的报文交给下一跳 ${r.nextHop}。`, '应答也要有到源地址的可达路径，回程可以与去程不同。'],
      probe: () => {
        const copy = structuredClone(topo);
        copy.devices.find(d => d.id === route.id)!.staticRoutes!.shift();
        return predict(`只删除 ${route.name} 上经 ${r.nextHop} 到 ${r.destination} 的这条路由，${pair} 会怎样？`, run(copy));
      },
    });
  }

  const nic = src.interfaces.find(i => i.ip === current.srcIp);
  if (nic && (src.type === 'pc' || src.type === 'server')) {
    topics.push({
      title: '网关与寻址', dimension: 'natGateway', facts: [`${src.name} · ${nic.ip} · 掩码 ${nic.mask ?? '未填写'}`, '默认网关 · ' + (nic.gateway ?? '未配置')],
      prompt: `${src.name} 怎样判断目标是否在本地网段？两种情况下，它分别要解析谁的 MAC 地址？`,
      points: ['用本机子网掩码分别与源、目的 IP 做按位与，比较网络号。', '同网段直接解析目标 MAC，跨网段通常解析默认网关的 MAC，IP 目的地址仍指向目标。'],
      probe: answer => nic.gateway && /网关|跨网|下一跳/.test(answer)
        ? predict(`仅清空 ${src.name} 的默认网关，${pair} 会怎样？`, run({...topo, devices: topo.devices.map(d => d !== src ? d :
          {...d, interfaces: d.interfaces.map(i => ({...i, gateway: undefined}))})}))
        : choice('假设另一台主机与源主机在同一子网和广播域，已知它的 IP，首次发送前如何获得对方 MAC？',
          '通过 ARP 请求目标主机', ['向 DNS 查询 MAC', '必须先交给默认网关'], '同一广播域内可直接通过 ARP 解析对端地址。'),
    });
  }

  topics.push({
    title: '双向验收', dimension: 'route', facts: [`发包测试 · ${pair}`, '协议 · ICMP'],
    prompt: `项目验收时，你会怎样证明 ${pair} 可以双向通信？一次 Ping 能说明网站服务正常吗？`,
    points: ['分别检查 Echo Request 到达目标、Echo Reply 返回源主机的逐跳记录。', 'ICMP 连通不代表业务端口可用，还要单独测试 HTTP 等实际服务。'],
    probe: () => predict('按画布上的现有配置直接发包，结果是哪一种？', current),
  });
  if (topics.length < 3) {
    topics.push({
      title: '网络扩展', dimension: 'route', facts: [pair, `${topo.devices.length} 台设备 · ${topo.links.length} 条链路`],
      prompt: `如果给 ${src.name} 所在网络新增一个独立子网，需要怎样规划地址与转发？`,
      points: ['按主机数量划分不重叠的地址段，预留网关地址。', '接入三层设备，在两端验证往返路由和访问策略。'],
      probe: () => choice('新子网至少容纳 60 台终端和一个网关，以下哪个常规 IPv4 前缀最节省地址且够用？',
        '/26', ['/27', '/25'], '/26 有 64 个地址，扣除网络和广播地址后有 62 个可用。'),
    });
  }
  if (topics.length < 3) topics.push({
    title: '链路容错', dimension: 'route', facts: [pair, '链路数 · ' + topo.links.length],
    prompt: `如果 ${src.name} 到目标的路径上有一条关键链路，你会如何设计和验证冗余？`,
    points: ['增加不依赖同一故障点的备用物理路径，配置适当的切换机制。', '断开主链路后复测去回程，再恢复链路验证路径。'],
    probe: () => choice('哪种做法能验证断线后实际业务是否可达？', '断开主链路后重测业务并核对路径', ['只统计设备数', '只查看原有拓扑图'], '冗余设计需要通过故障切换实测验证。'),
  });
  return topics;
}
