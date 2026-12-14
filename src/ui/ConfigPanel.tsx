import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, ArrowUp, ArrowDown } from 'lucide-react';
import type { AclRule, Device, DeviceInterface, StaticRoute, Topology } from '../engine/types';
import { inspectRoutingTable, isPrivateIpv4 } from '../engine/simulator';
import { nextPort } from './canvasUtils';
import { isIpv4, isValidCidr, isValidMask } from '../engine/ip';
import CliTerminal from './CliTerminal';

interface Props {
  device: Device | null;
  /** 当前画布拓扑：用于实时计算所选路由器的路由表（随断线 / OSPF / 静态路由修改刷新） */
  topology?: Topology;
  onChange: (next: Device) => void;
  /** CLI 默写终端写配置命令产生的新拓扑：同步画布并清除过期诊断高亮 */
  onUpdateTopology?: (next: Topology) => void;
  /** 排障工具箱：自动切到 CLI 终端并执行一条命令 */
  pendingCli?: { id: number; huawei: string; cisco: string } | null;
}

const ROUTE_BADGE: Record<'C' | 'S' | 'O', string> = {
  C: 'bg-ok-soft text-ok-deep',
  S: 'bg-brand-soft text-brand',
  O: 'border border-line bg-canvas text-ink-muted',
};

interface FieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  mono?: boolean;
  validate?: (value: string) => boolean;
}

const optionalIp = (value: string) => !value || isIpv4(value);
const optionalMask = (value: string) => !value || isValidMask(value);
const validVlan = (value: string) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 4094;

function Field({ label, value, onChange, mono = true, validate }: FieldProps) {
  // 地址输入到一半时保留本地草稿，路由表和导出器只读取已通过校验的值。
  const [draft, setDraft] = useState<string>();
  const invalid = draft !== undefined && validate && !validate(draft.trim());
  return (
    <label className="block min-w-0">
      <span className="mb-0.5 block text-[10px] text-ink-faint">{label}</span>
      <input
        value={draft ?? value}
        aria-label={label}
        aria-invalid={invalid}
        onChange={(e) => validate ? setDraft(e.target.value) : onChange(e.target.value)}
        onBlur={() => {
          if (draft !== undefined && !invalid && draft.trim() !== value) onChange(draft.trim());
          setDraft(undefined);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') setDraft(undefined);
        }}
        className={`w-full rounded border border-line bg-white px-1.5 py-1 text-[11px] text-ink focus:border-brand focus:outline-none aria-invalid:border-danger ${mono ? 'font-mono tabular-nums' : ''}`}
      />
      {invalid && <span className="text-[10px] text-danger-deep">格式有误，离开时恢复原值</span>}
    </label>
  );
}

export default function ConfigPanel({ device, topology, onChange, onUpdateTopology, pendingCli }: Props) {
  // 可视化表单 / CLI 默写终端 分段切换
  const [mode, setMode] = useState<'form' | 'cli'>('form');

  // 排障工具箱发来命令时自动切到 CLI 终端
  useEffect(() => {
    if (pendingCli) setMode('cli');
  }, [pendingCli?.id]);

  // 实时路由表：随画布断线 / 恢复、OSPF 开关与静态路由修改自动重算
  const routeRows = useMemo(
    () => (topology && device?.type === 'router' ? inspectRoutingTable(topology, device.id) : []),
    [topology, device?.id, device?.type],
  );

  if (!device) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-xs text-ink-faint">
        点击画布中的任意设备，
        <br />
        在这里可视化修改它的接口、路由与 ACL。
      </div>
    );
  }

  const update = (patch: Partial<Device>) => onChange({ ...device, ...patch });

  const updateInterface = (idx: number, patch: Partial<DeviceInterface>) => {
    const interfaces = device.interfaces.map((iface, i) => (i === idx ? { ...iface, ...patch } : iface));
    update({ interfaces });
  };

  const removeInterface = (idx: number) => {
    update({ interfaces: device.interfaces.filter((_, i) => i !== idx) });
  };

  const addInterface = () => {
    update({
      interfaces: [
        ...device.interfaces,
        { name: nextPort(device), mode: device.type === 'switch' ? 'access' : 'routed' },
      ],
    });
  };

  const updateRoute = (idx: number, patch: Partial<StaticRoute>) => {
    const staticRoutes = (device.staticRoutes ?? []).map((r, i) => (i === idx ? { ...r, ...patch } : r));
    update({ staticRoutes });
  };

  const removeRoute = (idx: number) => {
    update({ staticRoutes: (device.staticRoutes ?? []).filter((_, i) => i !== idx) });
  };

  const addRoute = () => {
    update({ staticRoutes: [...(device.staticRoutes ?? []), { destination: '0.0.0.0/0', nextHop: '' }] });
  };

  const updateAcl = (idx: number, patch: Partial<AclRule>) => {
    const acls = (device.acls ?? []).map((r, i) => (i === idx ? { ...r, ...patch } : r));
    update({ acls });
  };

  const removeAcl = (idx: number) => {
    update({ acls: (device.acls ?? []).filter((_, i) => i !== idx) });
  };

  const moveAcl = (idx: number, delta: number) => {
    const list = [...(device.acls ?? [])];
    const target = idx + delta;
    if (target < 0 || target >= list.length) return;
    [list[idx], list[target]] = [list[target], list[idx]];
    // 调序后自动重排规则编号（10, 20, 30...）
    const renumbered = list.map((rule, i) => ({ ...rule, id: `${(i + 1) * 10}` }));
    update({ acls: renumbered });
  };

  const addAcl = () => {
    const seq = (device.acls ?? []).length + 1;
    update({
      acls: [
        ...(device.acls ?? []),
        { id: `${seq * 10}`, aclId: '3000', action: 'permit', srcCidr: '0.0.0.0/0', dstCidr: '0.0.0.0/0', protocol: 'icmp' },
      ],
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 紧凑分段切换：可视化表单 | CLI 默写终端 */}
      <div className="shrink-0 border-b border-line px-2.5 py-1.5">
        <div className="flex gap-1 rounded border border-line bg-canvas p-0.5">
          <button
            onClick={() => setMode('form')}
            className={`flex-1 rounded px-2 py-1 text-[11px] ${
              mode === 'form' ? 'bg-brand font-semibold text-white' : 'text-ink-muted hover:text-ink'
            }`}
          >
            可视化表单
          </button>
          <button
            onClick={() => setMode('cli')}
            disabled={!topology || !onUpdateTopology}
            className={`flex-1 rounded px-2 py-1 text-[11px] disabled:cursor-not-allowed disabled:opacity-40 ${
              mode === 'cli' ? 'bg-brand font-semibold text-white' : 'text-ink-muted hover:text-ink'
            }`}
          >
            CLI 默写终端
          </button>
        </div>
      </div>

      {mode === 'cli' && topology && onUpdateTopology ? (
        <div className="min-h-0 flex-1">
          <CliTerminal
            key={device.id}
            device={device}
            topology={topology}
            onUpdateTopology={onUpdateTopology}
            pendingCommand={pendingCli}
          />
        </div>
      ) : (
    <div key={device.id} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2.5 text-xs">
      <Field label="设备名" value={device.name} onChange={(v) => update({ name: v })} mono={false} />

      {device.type === 'router' && topology && (
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-faint">实时路由表 (RIB)</span>
            <span className="font-mono text-[10px] tabular-nums text-ink-faint">生效 {routeRows.filter(r => !r.standby).length} · 备选 {routeRows.filter(r => r.standby).length}</span>
          </div>
          <div className="overflow-hidden rounded border border-line bg-white">
            <table className="w-full table-fixed border-collapse font-mono text-[10px] tabular-nums">
              <thead>
                <tr className="border-b border-line bg-canvas text-ink-faint">
                  <th className="w-7 px-1 py-1 text-left font-semibold">协议</th>
                  <th className="px-1 py-1 text-left font-semibold">目标网段</th>
                  <th className="px-1 py-1 text-left font-semibold">下一跳</th>
                  <th className="w-11 px-1 py-1 text-right font-semibold">Metric</th>
                </tr>
              </thead>
              <tbody>
                {routeRows.map((row, idx) => (
                  <tr
                    key={`${row.protocol}-${row.destination}-${idx}`}
                    className="border-b border-line last:border-b-0"
                    title={row.outInterface ? `出接口 ${row.outInterface}` : undefined}
                  >
                    <td className="px-1 py-1">
                      <span className={`inline-block rounded px-1 font-semibold ${ROUTE_BADGE[row.code]}`}>
                        {row.code}
                      </span>
                    </td>
                    <td className="truncate px-1 py-1 text-ink">{row.destination}{row.standby && <span className="block text-amber-700">备选</span>}</td>
                    <td className="truncate px-1 py-1 text-ink-muted">{row.nextHop ?? '直连'}</td>
                    <td className="px-1 py-1 text-right text-ink-muted">{row.metric}</td>
                  </tr>
                ))}
                {routeRows.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-1 py-2 text-center text-ink-faint">
                      暂无路由表项
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-faint">接口</span>
          <button onClick={addInterface} className="flex items-center gap-0.5 text-[10px] text-brand hover:text-brand-hover">
            <Plus size={10} /> 添加
          </button>
        </div>
        <div className="space-y-1.5">
          {device.interfaces.map((iface, idx) => (
            <div key={idx} className="rounded border border-line bg-white p-1.5">
              <div className="flex items-center gap-1">
                <input
                  key={device.id + ':' + iface.name}
                  defaultValue={iface.name}
                  aria-label="接口名"
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                    if (event.key === 'Escape') event.currentTarget.value = iface.name;
                  }}
                  onBlur={(event) => {
                    const name = event.currentTarget.value.trim();
                    if (!name || device.interfaces.some((item) => item.name === name)) {
                      event.currentTarget.value = iface.name;
                      return;
                    }
                    updateInterface(idx, { name });
                  }}
                  className="w-24 rounded border border-line px-1 py-0.5 font-mono text-[10px] text-ink"
                />
                {device.type === 'switch' && (
                  <select
                    value={iface.mode ?? 'access'}
                    onChange={(e) => updateInterface(idx, { mode: e.target.value as DeviceInterface['mode'] })}
                    className="rounded border border-line px-1 py-0.5 text-[10px]"
                  >
                    <option value="access">access</option>
                    <option value="trunk">trunk</option>
                  </select>
                )}
                <button onClick={() => removeInterface(idx)} aria-label={`删除接口 ${iface.name}`} className="ml-auto text-ink-faint hover:text-danger">
                  <Trash2 size={10} />
                </button>
              </div>
              <div className="mt-1 grid grid-cols-2 gap-1">
                <Field label="IP" validate={optionalIp} value={iface.ip ?? ''} onChange={(v) => updateInterface(idx, { ip: v || undefined })} />
                <Field label="掩码" validate={optionalMask} value={iface.mask ?? ''} onChange={(v) => updateInterface(idx, { mask: v || undefined })} />
                {(device.type === 'pc' || device.type === 'server') && (
                  <Field label="网关" validate={optionalIp} value={iface.gateway ?? ''} onChange={(v) => updateInterface(idx, { gateway: v || undefined })} />
                )}
                {device.type === 'switch' && (iface.mode ?? 'access') === 'access' && (
                  <Field
                    label="PVID"
                    validate={validVlan}
                    value={String(iface.pvid ?? 1)}
                    onChange={(v) => updateInterface(idx, { pvid: Number(v) || 1 })}
                  />
                )}
                {device.type === 'switch' && iface.mode === 'trunk' && (
                  <Field
                    label="允许 VLAN（逗号分隔）"
                    validate={(value) => !value || value.split(',').every((item) => validVlan(item.trim()))}
                    value={(iface.allowedVlans ?? []).join(',')}
                    onChange={(v) => updateInterface(idx, { allowedVlans: v ? [...new Set(v.split(',').map(Number))] : undefined })}
                  />
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {device.type === 'router' && (
        <>
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-faint">静态路由</span>
              <button onClick={addRoute} className="flex items-center gap-0.5 text-[10px] text-brand hover:text-brand-hover">
                <Plus size={10} /> 添加
              </button>
            </div>
            <div className="space-y-1.5">
              {(device.staticRoutes ?? []).map((route, idx) => (
                <div key={idx} className="flex items-center gap-1 rounded border border-line bg-white p-1.5">
                  <Field label="目标网段" validate={isValidCidr} value={route.destination} onChange={(destination) => updateRoute(idx, { destination })} />
                  <Field label="下一跳" validate={isIpv4} value={route.nextHop} onChange={(nextHop) => updateRoute(idx, { nextHop })} />
                  <button onClick={() => removeRoute(idx)} aria-label={`删除静态路由 ${route.destination}`} className="text-ink-faint hover:text-danger">
                    <Trash2 size={10} />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-1.5 text-[11px] text-ink">
            <input
              type="checkbox"
              checked={!!device.ospfEnabled}
              onChange={(e) => update({ ospfEnabled: e.target.checked })}
            />
            启用 OSPF（区域 0）
          </label>

          <div className="rounded border border-line bg-white p-1.5">
            <label className="flex items-center gap-1.5 text-[11px] text-ink">
              <input
                type="checkbox"
                checked={!!device.natOutbound}
                onChange={(e) => {
                  if (!e.target.checked) {
                    update({ natOutbound: undefined });
                    return;
                  }
                  if (device.natRequirement) {
                    update({ natOutbound: { ...device.natRequirement } });
                    return;
                  }
                  // 默认选公网侧接口作为出口
                  const egress =
                    device.interfaces.find((iface) => iface.ip && !isPrivateIpv4(iface.ip)) ??
                    device.interfaces.find((iface) => iface.ip);
                  update({ natOutbound: { egressInterface: egress?.name ?? 'G0/0/1' } });
                }}
              />
              出口 NAT (Easy IP)
            </label>
            {device.natOutbound && (
              <label className="mt-1 block">
                <span className="mb-0.5 block text-[10px] text-ink-faint">出接口（公网侧）</span>
                <select
                  value={device.natOutbound.egressInterface}
                  onChange={(e) =>
                    update({
                      natOutbound: { ...device.natOutbound!, egressInterface: e.target.value },
                    })
                  }
                  className="w-full rounded border border-line bg-white px-1.5 py-1 font-mono text-[11px] tabular-nums text-ink focus:border-brand focus:outline-none"
                >
                  {device.interfaces
                    .filter((iface) => iface.ip)
                    .map((iface) => (
                      <option key={iface.name} value={iface.name}>
                        {iface.name} · {iface.ip}
                      </option>
                    ))}
                </select>
              </label>
            )}
          </div>
        </>
      )}

      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-faint">ACL 规则（从上到下，命中即停）</span>
          <button onClick={addAcl} className="flex items-center gap-0.5 text-[10px] text-brand hover:text-brand-hover">
            <Plus size={10} /> 添加
          </button>
        </div>
        <div className="space-y-1.5">
          {(device.acls ?? []).map((rule, idx) => (
            <div key={rule.id + idx} className="rounded border border-line bg-white p-1.5">
              <div className="flex items-center gap-1">
                <button
                  onClick={() => moveAcl(idx, -1)}
                  disabled={idx === 0}
                  aria-label="上移该 ACL 规则"
                  className="text-ink-faint hover:text-ink disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ArrowUp size={10} />
                </button>
                <button
                  onClick={() => moveAcl(idx, 1)}
                  disabled={idx === (device.acls ?? []).length - 1}
                  aria-label="下移该 ACL 规则"
                  className="text-ink-faint hover:text-ink disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ArrowDown size={10} />
                </button>
                <input
                  value={rule.id}
                  onChange={(e) => updateAcl(idx, { id: e.target.value })}
                  className="w-10 rounded border border-line px-1 py-0.5 font-mono text-[10px]"
                />
                <select
                  value={rule.action}
                  onChange={(e) => updateAcl(idx, { action: e.target.value as 'permit' | 'deny' })}
                  className={`rounded border px-1 py-0.5 text-[10px] ${rule.action === 'deny' ? 'border-danger bg-danger-soft text-danger-deep' : 'border-ok bg-ok-soft text-ok-deep'}`}
                >
                  <option value="permit">permit</option>
                  <option value="deny">deny</option>
                </select>
                <button onClick={() => removeAcl(idx)} aria-label={`删除 ACL 规则 ${rule.id}`} className="ml-auto text-ink-faint hover:text-danger"><Trash2 size={10} /></button>
              </div>
              <div className="mt-1 grid grid-cols-2 items-end gap-1">
                <Field label="源 CIDR" validate={isValidCidr} value={rule.srcCidr} onChange={(v) => updateAcl(idx, { srcCidr: v })} />
                <Field label="目的 CIDR" validate={isValidCidr} value={rule.dstCidr} onChange={(v) => updateAcl(idx, { dstCidr: v })} />
                <label className="block">
                  <span className="mb-0.5 block text-[10px] text-ink-faint">协议</span>
                  <select
                    value={rule.protocol}
                    onChange={(e) => updateAcl(idx, { protocol: e.target.value as AclRule['protocol'] })}
                    className="w-full rounded border border-line bg-white px-1 py-1 text-[11px] font-mono tabular-nums text-ink focus:border-brand focus:outline-none"
                  >
                    <option value="icmp">icmp</option>
                    <option value="tcp">tcp</option>
                    <option value="udp">udp</option>
                    <option value="any">any</option>
                  </select>
                </label>
                <Field
                  label="目的端口"
                  value={rule.dstPort !== undefined ? String(rule.dstPort) : ''}
                  onChange={(v) => updateAcl(idx, { dstPort: v ? Number(v) : undefined })}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
      )}
    </div>
  );
}
