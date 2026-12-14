/**
 * NetLab AI 核心数据结构
 * 拓扑 JSON 是前端编辑器、仿真引擎、CLI 导出器之间唯一的数据契约。
 */

export type DeviceType = 'pc' | 'switch' | 'router' | 'server';

/** access：接入口；trunk：干道口；routed：三层路由口（含单臂路由物理口） */
export type InterfaceMode = 'access' | 'trunk' | 'routed';

export type PacketProtocol = 'any' | 'icmp' | 'tcp' | 'udp';

export interface Position {
  x: number;
  y: number;
}

export interface DeviceInterface {
  /** 端口名，与 UI/CLI 保持一致，例如 G0/0/1、G0/0/0.10 */
  name: string;
  /** IPv4 地址，PC/Server 的网卡、路由器的三层接口 */
  ip?: string;
  /** 子网掩码，支持点分十进制或前缀长度（如 24） */
  mask?: string;
  /** 终端设备的默认网关 */
  gateway?: string;
  /** 二层模式；交换机端口默认 access，路由器端口默认 routed */
  mode?: InterfaceMode;
  /** access 口的 PVID（默认 1） */
  pvid?: number;
  /** trunk 口允许通过的 VLAN 列表；缺省表示全部放行 */
  allowedVlans?: number[];
  /** 单臂路由子接口所属 VLAN */
  vlanId?: number;
  /** 单臂路由子接口的物理父接口，例如 G0/0/0 */
  parentInterface?: string;
  /** 入方向绑定的 ACL 组 ID */
  inboundAclId?: string;
  /** 出方向绑定的 ACL 组 ID */
  outboundAclId?: string;
}

export interface StaticRoute {
  /** 目标网段，CIDR 格式，如 10.0.20.0/24 或 0.0.0.0/0 */
  destination: string;
  nextHop: string;
  /** 可选：强制出接口 */
  interfaceName?: string;
  metric?: number;
}

export interface AclRule {
  /** 规则唯一 ID */
  id: string;
  /** 所属 ACL 组，接口通过 inboundAclId/outboundAclId 引用 */
  aclId: string;
  action: 'permit' | 'deny';
  /** 源地址，CIDR；any 可写 0.0.0.0/0 */
  srcCidr: string;
  /** 目的地址，CIDR */
  dstCidr: string;
  protocol: PacketProtocol;
  /** 目的端口，仅对 tcp/udp 生效；缺省表示任意端口 */
  dstPort?: number;
}

export interface Device {
  id: string;
  name: string;
  type: DeviceType;
  position: Position;
  interfaces: DeviceInterface[];
  staticRoutes?: StaticRoute[];
  /** 是否启用简化 OSPF（同区域 area 0） */
  ospfEnabled?: boolean;
  /** ACL 规则集合，同 aclId 的规则按数组顺序逐条匹配 */
  acls?: AclRule[];
  /** 实验指定的出口转换要求。教学网段可以使用非 RFC1918 地址，实际配置仍由 natOutbound 决定。 */
  natRequirement?: { egressInterface: string; aclSrcCidr: string };
  /** 出口 NAT（Easy IP / PAT）：将匹配的源地址转换成出接口 IP */
  natOutbound?: {
    /** 出口（公网侧）接口名，例如 G0/0/1 */
    egressInterface: string;
    /** 引用设备上的 ACL 时按当前规则顺序匹配，优先于内联源网段。 */
    aclId?: string;
    /** 允许被转换的内网源网段（CIDR）；缺省表示全部私网源 */
    aclSrcCidr?: string;
  };
}

export interface LinkEndpoint {
  deviceId: string;
  port: string;
}

export interface Link {
  id: string;
  source: LinkEndpoint;
  target: LinkEndpoint;
  /** true = 模拟物理断线：仿真引擎会把它从物理邻接与 OSPF 计算中剔除；缺省/false 表示链路正常 */
  disabled?: boolean;
}

export interface Topology {
  devices: Device[];
  links: Link[];
}

export type TraceStatus = 'pass' | 'drop' | 'delivered';

export type TraceLayer = 'L1' | 'L2' | 'L3' | 'L4';

export type FixKind =
  | 'add-static-route'
  | 'add-default-route'
  | 'add-gateway'
  | 'add-trunk-vlan'
  | 'change-access-pvid'
  | 'add-subinterface'
  | 'reorder-acl'
  | 'add-acl-permit'
  | 'enable-ospf'
  | 'enable-nat'
  | 'check-cabling'
  | 'check-ip-config';

export interface FixSuggestion {
  kind: FixKind;
  deviceId: string;
  interfaceName?: string;
  /** 一句话修复标题 */
  title: string;
  /** 可直接抄进设备的命令或配置说明 */
  description: string;
  /** 结构化补丁，便于 UI 一键应用 */
  patch?: Record<string, unknown>;
}

/** 802.1Q 标签在当前这一跳链路上的处理动作 */
export type VlanAction = 'untagged' | 'tagged' | 'pushed' | 'popped';

/**
 * Wireshark 风格逐跳报文头快照：这一跳链路上实际跑的那一帧长什么样。
 * 全部为确定性推导值（虚拟 MAC 基于设备 ID + 端口生成），便于教学与单测断言。
 */
export interface PacketSnapshot {
  /** 源 MAC，基于设备 ID + 端口生成的确定性虚拟 MAC（02:xx:xx:xx:xx:xx） */
  srcMac: string;
  /** 目的 MAC */
  dstMac: string;
  /** 以太类型，如 0x0800 (IPv4) / 0x8100 (802.1Q → IPv4) */
  etherType: string;
  /** 802.1Q VLAN ID，帧不带标签时缺省 */
  vlanTag?: number;
  /** 这一跳对 VLAN 标签做了什么 */
  vlanAction?: VlanAction;
  srcIp: string;
  dstIp: string;
  /** IPv4 TTL：初始 64，每经过一跳三层路由器减 1，经过二层交换机保持不变 */
  ttl: number;
  /** 如 ICMP (1) / TCP (6) / UDP (17) */
  protocol: string;
  /** ICMP 类型：去程 Type 8 (Echo Request)、回程 Type 0 (Echo Reply) */
  icmpType?: string;
  /** TCP / UDP 目的端口 */
  dstPort?: number;
  /** 这一跳若发生了出口 NAT 地址转换，记录转换前后的地址与方向 */
  natTranslated?: {
    fromIp: string;
    toIp: string;
    /** snat = 去程私网源 → 公网出口 IP；dnat = 回程公网目的 → 内网原主机 */
    direction: 'snat' | 'dnat';
  };
}

/** 实时路由表（RIB）的一行：设备当前生效的路由表项 */
export interface RouteTableRow {
  /** 同前缀存在更优先的路由，本条没有用于转发。 */
  standby?: boolean;
  protocol: 'connected' | 'static' | 'ospf';
  /** 协议缩写徽章：C 直连 / S 静态 / O OSPF */
  code: 'C' | 'S' | 'O';
  /** 目标网段，CIDR 格式 */
  destination: string;
  /** 下一跳 IP；直连网段缺省 */
  nextHop?: string;
  /** 出接口名 */
  outInterface?: string;
  /** 路由开销：直连 0、静态取配置值、OSPF 取跳数 */
  metric: number;
}

export interface TraceStep {
  /** 从 1 开始的跳数，去程与回程分别编号 */
  hopIndex: number;
  direction: 'forward' | 'return';
  deviceId: string;
  deviceName: string;
  inPort?: string;
  outPort?: string;
  vlan?: number;
  layer: TraceLayer;
  status: TraceStatus;
  /** 大白话：非网络专业的人也能看懂发生了什么 */
  humanSummary: string;
  /** 专业证据：报文五元组、命中的表项/规则、接口状态 */
  techDetail: string;
  fixSuggestion?: FixSuggestion;
  /** 逐跳报文头透视：这一跳链路上的 Ethernet II / 802.1Q / IPv4 / L4 字段 */
  packetSnapshot?: PacketSnapshot;
}

export interface PingResult {
  success: boolean;
  srcDeviceId: string;
  dstIp: string;
  srcIp?: string;
  protocol: PacketProtocol;
  dstPort?: number;
  /** 去程链路明细 */
  forward: TraceStep[];
  /** 回程链路明细 */
  return: TraceStep[];
  /** 去程 + 回程拼接后的完整明细 */
  steps: TraceStep[];
  /** 第一处丢包（若有） */
  failure?: TraceStep;
  /** 一句话总体结论 */
  summary: string;
  /**
   * 输入不合法（目标 IP 为空 / 格式错误 / 超出 IPv4 范围）：属于操作错误而非协议故障，
   * 界面给出明确提示，且不计入错题画像。
   */
  invalidInput?: boolean;
}
