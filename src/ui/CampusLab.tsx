import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Network,
  Router,
  Monitor,
  Server,
  ChevronRight,
  ArrowLeft,
  CheckCircle2,
  TriangleAlert,
  Copy,
  Download,
} from 'lucide-react';
import { plan, ports, devices, ios, handoff, validPlan, type Table } from '../scenarios/campusPlan';
import { audit, simulate, redact, runtime, observations } from '../engine/campusAudit';
import './campus.css';

function copyButton(value: string, label: string) {
  return <CopyButton value={value} label={label} />;
}
function CopyButton({ value, label }: { value: string; label: string }) {
  const [msg, set] = useState('');
  return (
    <button
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          set('已复制');
        } catch {
          set('请手动复制');
        }
        setTimeout(() => set(''), 1500);
      }}
    >
      <Copy size={14} />
      {msg || label}
    </button>
  );
}
const tabs = ['配置练习', '思科排错', '连线与导出', '全网验收'];
const targets: Table = {
  S3: '接入 PC0、1、2，依次划入 VLAN 10、20、30。',
  S4: '接入 PC5、4、3，依次划入 VLAN 10、20、30。',
  S1: '三条 Trunk 放行 VLAN 10、20、30。',
  R1: '配置单臂路由、三个 DHCP 池。用户网段放入区域 100，骨干放入区域 0。',
  R2: '在骨干区域 0 连接 R1 和 R3，检查两侧邻居。',
  R3: '在外口配置 PAT，向 OSPF 发布默认路由。',
  R4: '作为 DCE 提供时钟，向 R5 启用 PPP 和 CHAP。',
  R5: '核对 R4 对端名与共享口令，配置回程路由。',
  SW0: '连接 R5、PC6 和 Server0，使用默认 VLAN。',
};
const initial = plan().configs;
const maxInputLength = 512 * 1024;
function fault(config: Table) {
  return { ...config, R3: config.R3.replace(' ip nat outside\n', '') };
}
export function CampusLab({ close, backText = '返回画布' }: { close: () => void; backText?: string }) {
  const [tab, T] = useState(0),
    [d, D] = useState('R3'),
    [pc, P] = useState(0);
  const [prefix, A] = useState('200.10'),
    [map, M] = useState(ports);
  const [draft, B] = useState(prefix),
    [wire, W] = useState(ports);
  const ref = useMemo(() => plan(prefix, map), [prefix, map]);
  const [work, E] = useState<Table>(() => fault(initial)),
    [logs, L] = useState<Table>({});
  const [example, X] = useState(false);
  const [inputError, setInputError] = useState('');
  const [show, H] = useState(false);
  const { tests, issues, backbone, ppp, advertised } = useMemo(
    () => simulate(ref.configs, work, prefix, map),
    [ref, work, prefix, map],
  );
  const test = tests[pc],
    live = tab === 1,
    exporting = tab === 2;
  const raw = logs[d] || '';
  const ready = /^hostname\s+\S+/im.test(raw) && /^interface\s+\S+/im.test(raw);
  const list = live
    ? ready
      ? audit(d, ref.configs[d], raw, true, prefix)
      : []
    : issues.filter((x) => x.device === d);
  const mismatch = live && ready && raw.match(/^hostname\s+(\S+)/im)?.[1].toUpperCase() !== d;
  const states = Object.keys(map)
    .filter((k) => k.startsWith(d + '-'))
    .map((k) => [map[k], runtime(raw, map[k])])
    .filter((x) => x[1]);
  const status = live
    ? !ready
      ? '等待配置'
      : list.length || states.some((x) => x[1] !== 'up/up')
        ? '待核对'
        : '未发现模板差异'
    : exporting
      ? '参考方案'
      : test.stop
        ? '待核对 · ' + test.stop
        : test.ping?.success
          ? '模拟 Ping 通过'
          : '模拟未通过';
  function select(device: string) {
    setInputError('');
    D(device);
    H(false);
  }
  function reset(config: Table) {
    if (confirm('将覆盖本次练习，继续吗？')) {
      E(config);
      select('R3');
    }
  }
  function apply() {
    if (!confirm('按新规划重建练习并清空诊断输入，继续吗？')) return;
    A(draft);
    M(wire);
    E(fault(plan(draft, wire).configs));
    L({});
    X(false);
  }
  function download() {
    const url = URL.createObjectURL(new Blob([handoff(prefix, map)], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'NetLab-Cisco-' + prefix + '.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  return createPortal(
    <div className="campus" role="dialog" aria-label="校园网综合实训" aria-modal="true">
      <header>
        <div>
          <Network size={23} />
          NetLab AI <small>v5.2.1</small>
          <button onClick={close}>
            <ArrowLeft size={15} />
            {backText}
          </button>
        </div>
      </header>
      <main>
        <div className="labTitle">
          <h1>校园网综合实训</h1>
          <nav>
            {tabs.map((t, i) => (
              <button
                key={t}
                className={tab === i ? 'on' : ''}
                onClick={() => {
                  setInputError('');
                  T(i);
                  H(false);
                }}
              >
                {t}
              </button>
            ))}
          </nav>
        </div>
        <section className="route">
          <div className="bar">
            <b>
              访问路径　
              <select aria-label="源电脑" value={pc} onChange={(e) => P(+e.target.value)}>
                {tests.map((t, i) => (
                  <option key={t.host} value={i}>
                    {t.host}
                  </option>
                ))}
              </select>
              　→　222.222.222.192
            </b>
            <strong>{status}</strong>
          </div>
          <div className="hops">
            {test.path.map((node, i) => {
              const Icon = i === 0 ? Monitor : i === 9 ? Server : Router;
              return (
                <div key={node}>
                  {i > 0 && <ChevronRight size={16} />}
                  <button
                    disabled={!devices.includes(node)}
                    className={
                      node === d ? 'chosen' : node === test.stop && !live && !exporting ? 'warn' : ''
                    }
                    onClick={() => {
                      select(node);
                      if (tab === 3) T(0);
                    }}
                  >
                    <Icon size={22} />
                    {node}
                  </button>
                </div>
              );
            })}
          </div>
          <div className="legend">
            <span>VLAN {test.vlan}　·　Area 100</span>
            <span>OSPF　·　Area 0</span>
            <span>R3　·　PAT</span>
            <span>PPP　·　CHAP</span>
            <span>Server0　/24</span>
          </div>
        </section>
        {tab !== 3 && (
          <div className="devices">
            {devices.map((n) => (
              <button key={n} className={n === d ? 'on' : ''} onClick={() => select(n)}>
                {n}
                {!live && !exporting && issues.some((x) => x.device === n) ? ' •' : ''}
              </button>
            ))}
          </div>
        )}
        {tab < 2 && (
          <div className="columns">
            <section className="editor">
              <div className="bar">
                <b>
                  {d}　{live ? 'IOS 采集记录' : 'IOS 配置练习'}
                </b>
                {live ? (
                  <button
                    onClick={() => {
                      if (logs.R3 && !confirm('是否覆盖 R3 的原有输入？')) return;
                      select('R3');
                      L({
                        ...logs,
                        R3:
                          redact(fault(ref.configs).R3) +
                          '\n' +
                          map['R3-R4'] +
                          ' ' +
                          prefix +
                          '.255.1 YES manual up up',
                      });
                      X(true);
                    }}
                  >
                    载入 R3 故障示例
                  </button>
                ) : (
                  <button onClick={() => H(!show)}>{show ? '返回编辑' : '对照参考配置'}</button>
                )}
              </div>
              <p>
                {live
                  ? example && d === 'R3'
                    ? '内置模拟记录 · 编辑后将按新输入分析'
                    : '粘贴完整 show running-config，可追加 show ip interface brief。仅在本页处理，请先脱敏。'
                  : targets[d]}
              </p>
              {inputError && <p role="alert">{inputError}</p>}
              <textarea
                aria-label="设备配置"
                spellCheck={false}
                readOnly={!live && show}
                placeholder="粘贴包含 hostname 和 interface 的 IOS 配置…"
                key={d + tab + String(show)}
                value={live ? raw : show ? ref.configs[d] : work[d]}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.length > maxInputLength) {
                    setInputError('输入超过 524288 个字符，未更新。请按设备拆分，当前结果仍对应原内容。');
                    return;
                  }
                  setInputError('');
                  if (live) {
                    L({ ...logs, [d]: redact(v) });
                    if (d === 'R3') X(false);
                  } else E({ ...work, [d]: v });
                }}
              />
              <div className="actions">
                {live ? (
                  <button
                    onClick={() => {
                      setInputError('');
                      L({ ...logs, [d]: '' });
                      if (d === 'R3') X(false);
                    }}
                  >
                    清空本机输入
                  </button>
                ) : (
                  <>
                    <button onClick={() => reset(fault(ref.configs))}>重置故障</button>
                    <button
                      onClick={() => reset(Object.fromEntries(devices.map((n) => [n, 'hostname ' + n])))}
                    >
                      从空白练习
                    </button>
                    <button
                      onClick={() => {
                        E({ ...work, [d]: ref.configs[d] });
                        H(false);
                      }}
                    >
                      载入本机参考配置
                    </button>
                  </>
                )}
              </div>
            </section>
            <section className="findings">
              <div className="bar">
                <b>{d}　诊断结果</b>
                <small>{live ? '本地解析' : '实时预检'}</small>
              </div>
              {live && observations(d, raw, prefix).map((note) => <p key={note}>{note}</p>)}
              {mismatch && <p>主机名与所选设备不符，已隐藏补丁。请检查导入对象。</p>}
              {states.length > 0 &&
                live &&
                states.map(([port, state]) => (
                  <p key={port}>
                    {port}　{state}
                    {state !== 'up/up' && ' · 请检查接口、时钟与两端封装'}
                  </p>
                ))}
              {live && !ready ? (
                <p>需要完整配置才能比较。请先在对应设备执行 show running-config，再补充接口状态。</p>
              ) : list.length === 0 ? (
                <p>
                  <CheckCircle2 color="#047857" /> 本机参考项未发现缺失。请继续检查运行状态与回程。
                </p>
              ) : (
                list.map((f, i) => (
                  <article key={i}>
                    <h3>
                      <TriangleAlert size={18} />
                      {f.reason}
                    </h3>
                    <p>
                      {f.head}　{f.cmd}
                    </p>
                    {f.fix && (
                      <>
                        <div className="bar">
                          <b>建议补丁</b>
                          {copyButton(f.fix, '复制补丁')}
                        </div>
                        <pre>{f.fix}</pre>
                      </>
                    )}
                    <b>复测</b>
                    <pre>{f.verify}</pre>
                  </article>
                ))
              )}
              {live ? (
                <p>
                  可追加 show ip dhcp binding、show ip ospf neighbor 或 show ip nat
                  translations。修复后重新粘贴完整输出复查。无法比较隐藏的共享口令，等效配置需人工确认。请勿直接覆盖已有工程。
                </p>
              ) : (
                <button className="primary" onClick={() => T(3)}>
                  查看 6 台电脑的预检结果 →
                </button>
              )}
            </section>
          </div>
        )}
        {exporting && (
          <div className="columns">
            <section>
              <div className="bar">
                <b>设备与端口</b>
                <button onClick={apply} disabled={!validPlan(draft, wire)}>
                  应用规划
                </button>
              </div>
              <p>2811 + NM-4A/S　·　2960　·　串口先连接 DCE 端</p>
              <label>
                地址前缀
                <input value={draft} onChange={(e) => B(e.target.value)} />
              </label>
              {Object.keys(wire)
                .filter((k) => k.startsWith(d + '-'))
                .map((k) => (
                  <label key={k}>
                    {k.replace('-', ' → ')}
                    <input value={wire[k]} onChange={(e) => W({ ...wire, [k]: e.target.value })} />
                  </label>
                ))}
              {!validPlan(draft, wire) && <p>检查前缀、端口类型与本机重复端口，请用完整接口名。</p>}
              {(draft !== prefix || wire !== map) && <p>改动尚未应用，右侧仍为已应用方案。</p>}
              <h3>连线表</h3>
              <pre>{ref.cable.join('\n')}</pre>
            </section>
            <section>
              <div className="bar">
                <b>{d}　参考命令</b>
                {copyButton(ios(ref.configs[d]), '复制本机')}
              </div>
              <p>
                导出已应用规划的参考配置，不包含练习或诊断输入。仅供空白实验设备使用，按实际槽位核对接口。
              </p>
              <button className="primary" onClick={download}>
                <Download size={15} />
                下载 9 台配置与连线表
              </button>
              <pre>{ios(ref.configs[d])}</pre>
            </section>
          </div>
        )}
        {tab === 3 && (
          <div className="columns">
            <section>
              <div className="bar">
                <b>练习预检　{tests.filter((t) => t.ping?.success).length} / 6</b>
                <small>目标 Server0</small>
              </div>
              <p>先核对参考项，再模拟去程与回程。点击行定位首个差异。</p>
              <p>
                骨干区域 {backbone ? '符合' : '待核对'}　默认路由 {advertised ? '已发布' : '待核对'}　PPP{' '}
                {ppp ? '匹配' : '待核对'}
              </p>
              {tests.map((t, i) => (
                <button
                  className="row"
                  key={i}
                  onClick={() => {
                    P(i);
                    select(t.stop || 'R3');
                    T(0);
                  }}
                >
                  <b>{t.host}</b> VLAN {t.vlan}
                  <code>{t.lease}</code>
                  <span>{t.stop ? '核对 ' + t.stop : t.ping?.success ? '模拟可达' : '未通过'}</span>
                </button>
              ))}
              {test.ping && (
                <details>
                  <summary>{test.host} · 查看模拟去程与回程</summary>
                  {test.ping.steps.map((s, i) => (
                    <p key={i}>{s.humanSummary}</p>
                  ))}
                </details>
              )}
              <p>
                PC0–5 选 DHCP。Server0 用 222.222.222.192/24，PC6 用 222.222.222.10/24，网关均为
                222.222.222.1。
              </p>
              <button onClick={() => window.print()}>打印 / 保存预检报告</button>
            </section>
            <section>
              <b>Packet Tracer 实测清单</b>
              <pre>
                {'S1/3/4 show interfaces trunk\nR1     show ip dhcp binding\nR2     show ip ospf neighbor\nR3     show ip route\nR4     show interfaces ' +
                  map['R4-R5'] +
                  '\nR5     show interfaces ' +
                  map['R5-R4'] +
                  '\nPC0–5  ping 222.222.222.192\nR3     show ip nat translations'}
              </pre>
              <p>
                先验证同 VLAN 和跨 VLAN，再逐台访问服务器。确认 OSPF 邻居 FULL、串口 up/up、PPP 已开启、R3
                转换地址为 {prefix}.255.1。全部通过后逐台 write memory。
              </p>
              <button onClick={() => T(1)}>遇到问题，粘贴设备输出 →</button>
            </section>
          </div>
        )}
        <footer>场景 ⑩　·　固定单上联拓扑，按参考配置预检，不代表实际 Ping 结果。关闭后清空此页数据。</footer>
      </main>
    </div>,
    document.body,
  );
}
