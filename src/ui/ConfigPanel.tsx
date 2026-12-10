import { Plus, Trash2, ArrowUp, ArrowDown } from 'lucide-react';
import type { AclRule, Device, DeviceInterface, StaticRoute } from '../engine/types';

interface Props {
  device: Device | null;
  onChange: (next: Device) => void;
}

function Field({ label, value, onChange, mono = true }: { label: string; value: string; onChange: (v: string) => void; mono?: boolean }) {
  return (
    <label className="block">
      <span className="mb-0.5 block text-[10px] text-ink-faint">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full rounded border border-line bg-white px-1.5 py-1 text-[11px] text-ink focus:border-brand focus:outline-none ${mono ? 'font-mono tabular-nums' : ''}`}
      />
    </label>
  );
}

export default function ConfigPanel({ device, onChange }: Props) {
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
    const seq = device.interfaces.length + 1;
    update({
      interfaces: [
        ...device.interfaces,
        { name: `G0/0/${seq}`, mode: device.type === 'switch' ? 'access' : 'routed' },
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
    <div className="h-full space-y-3 overflow-y-auto p-2.5 text-xs">
      <Field label="设备名" value={device.name} onChange={(v) => update({ name: v })} mono={false} />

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
                  value={iface.name}
                  onChange={(e) => updateInterface(idx, { name: e.target.value })}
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
                <button onClick={() => removeInterface(idx)} className="ml-auto text-ink-faint hover:text-danger">
                  <Trash2 size={10} />
                </button>
              </div>
              <div className="mt-1 grid grid-cols-2 gap-1">
                <Field label="IP" value={iface.ip ?? ''} onChange={(v) => updateInterface(idx, { ip: v || undefined })} />
                <Field label="掩码" value={iface.mask ?? ''} onChange={(v) => updateInterface(idx, { mask: v || undefined })} />
                {(device.type === 'pc' || device.type === 'server') && (
                  <Field label="网关" value={iface.gateway ?? ''} onChange={(v) => updateInterface(idx, { gateway: v || undefined })} />
                )}
                {device.type === 'switch' && (iface.mode ?? 'access') === 'access' && (
                  <Field
                    label="PVID"
                    value={String(iface.pvid ?? 1)}
                    onChange={(v) => updateInterface(idx, { pvid: Number(v) || 1 })}
                  />
                )}
                {device.type === 'switch' && iface.mode === 'trunk' && (
                  <Field
                    label="允许 VLAN（逗号分隔）"
                    value={(iface.allowedVlans ?? []).join(',')}
                    onChange={(v) => updateInterface(idx, { allowedVlans: v.split(',').map((s) => Number(s.trim())).filter((n) => !Number.isNaN(n) && n > 0) })}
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
                  <input
                    value={route.destination}
                    onChange={(e) => updateRoute(idx, { destination: e.target.value })}
                    className="w-28 rounded border border-line px-1 py-0.5 font-mono text-[10px]"
                  />
                  <span className="text-[10px] text-ink-faint">via</span>
                  <input
                    value={route.nextHop}
                    onChange={(e) => updateRoute(idx, { nextHop: e.target.value })}
                    className="flex-1 rounded border border-line px-1 py-0.5 font-mono text-[10px]"
                  />
                  <button onClick={() => removeRoute(idx)} className="text-ink-faint hover:text-danger">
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
                  className="text-ink-faint hover:text-ink disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ArrowUp size={10} />
                </button>
                <button
                  onClick={() => moveAcl(idx, 1)}
                  disabled={idx === (device.acls ?? []).length - 1}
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
                <button onClick={() => removeAcl(idx)} className="ml-auto text-ink-faint hover:text-danger"><Trash2 size={10} /></button>
              </div>
              <div className="mt-1 grid grid-cols-2 items-end gap-1">
                <Field label="源 CIDR" value={rule.srcCidr} onChange={(v) => updateAcl(idx, { srcCidr: v })} />
                <Field label="目的 CIDR" value={rule.dstCidr} onChange={(v) => updateAcl(idx, { dstCidr: v })} />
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
  );
}
