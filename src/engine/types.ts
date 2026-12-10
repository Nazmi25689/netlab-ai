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
}

export interface LinkEndpoint {
  deviceId: string;
  port: string;
}

export interface Link {
  id: string;
  source: LinkEndpoint;
  target: LinkEndpoint;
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
}
