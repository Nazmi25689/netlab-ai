/** IPv4 与 CIDR 计算工具（纯函数，无副作用，供仿真与 CLI 导出共用） */

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isIpv4(value: string): boolean {
  const m = IPV4_RE.exec(value.trim());
  if (!m) return false;
  return m.slice(1).every((part) => Number(part) >= 0 && Number(part) <= 255);
}

/** 非法 IPv4 的具体原因：空输入 / 格式错误 / 某一段超出 0~255 */
export type Ipv4Issue = 'empty' | 'format' | 'range';

/**
 * 复用 isIpv4 判定合法性，并区分非法原因，供界面给出明确提示。
 * 合法地址返回 null；空输入、格式错误、超出 IPv4 范围分别返回对应原因。
 */
export function ipv4Issue(value: string): Ipv4Issue | null {
  const trimmed = value.trim();
  if (trimmed === '') return 'empty';
  if (isIpv4(trimmed)) return null;
  // 点分四段但某段 > 255（如 999.1.1.1）归为「超出范围」，其余归为「格式错误」
  return IPV4_RE.test(trimmed) ? 'range' : 'format';
}

export function ipToInt(ip: string): number {
  const m = IPV4_RE.exec(ip.trim());
  if (!m) throw new Error(`非法 IPv4 地址: ${ip}`);
  let result = 0;
  for (let i = 1; i <= 4; i += 1) {
    const octet = Number(m[i]);
    if (octet > 255) throw new Error(`非法 IPv4 地址: ${ip}`);
    result = result * 256 + octet;
  }
  return result >>> 0;
}

export function isValidMask(value: string): boolean {
  if (!value.trim()) return false;
  try {
    maskToPrefix(value);
    return true;
  } catch {
    return false;
  }
}

export function isValidCidr(value: string): boolean {
  const [ip, mask, ...extra] = value.split('/');
  return isIpv4(ip) && extra.length === 0 && (mask === undefined || isValidMask(mask));
}

export function intToIp(value: number): string {
  const n = value >>> 0;
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** 支持点分十进制掩码或前缀长度 */
export function maskToPrefix(mask?: string): number {
  if (!mask) return 32;
  const trimmed = mask.trim();
  if (/^\d{1,2}$/.test(trimmed)) {
    const prefix = Number(trimmed);
    if (prefix < 0 || prefix > 32) throw new Error(`非法掩码: ${mask}`);
    return prefix;
  }
  const value = ipToInt(trimmed);
  const binary = value.toString(2).padStart(32, '0');
  if (!/^1*0*$/.test(binary)) throw new Error(`非法掩码: ${mask}`);
  return binary.indexOf('0') === -1 ? 32 : binary.indexOf('0');
}

export function prefixToMask(prefix: number): string {
  if (prefix < 0 || prefix > 32) throw new Error(`非法前缀长度: ${prefix}`);
  const value = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return intToIp(value);
}

export function normalizeCidr(cidr: string): string {
  const [ip, prefixRaw] = cidr.trim().split('/');
  const prefix = prefixRaw === undefined ? 32 : maskToPrefix(prefixRaw);
  return `${ip}/${prefix}`;
}

export interface CidrRange {
  network: number;
  broadcast: number;
  prefix: number;
  cidr: string;
}

export function parseCidr(cidr: string): CidrRange {
  const [ip, prefixRaw] = cidr.trim().split('/');
  const prefix = prefixRaw === undefined ? 32 : maskToPrefix(prefixRaw);
  const ipInt = ipToInt(ip);
  const hostMask = prefix >= 32 ? 0 : (0xffffffff >>> prefix) >>> 0;
  const network = (ipInt & ~hostMask) >>> 0;
  const broadcast = (network | hostMask) >>> 0;
  return { network, broadcast, prefix, cidr: `${intToIp(network)}/${prefix}` };
}

/** ip 是否落在 cidr 网段内（含网络地址与广播地址） */
export function ipInCidr(ip: string, cidr: string): boolean {
  const range = parseCidr(cidr);
  const value = ipToInt(ip);
  return value >= range.network && value <= range.broadcast;
}

export function networkAddress(ip: string, mask?: string): string {
  const prefix = maskToPrefix(mask);
  return parseCidr(`${ip}/${prefix}`).cidr;
}

export function sameSubnet(a: string, b: string, mask?: string): boolean {
  return networkAddress(a, mask) === networkAddress(b, mask);
}

/** 生成用于展示的网段，例如 10.0.10.0/24 */
export function interfaceCidr(ip: string, mask?: string): string {
  return networkAddress(ip, mask);
}

/** 从一段网段中推一个可读的网段字符串（用于修复建议） */
export function suggestNextHop(ip: string, mask?: string): string {
  const range = parseCidr(interfaceCidr(ip, mask));
  if (range.prefix >= 31) return ip;
  return intToIp(range.network + 1);
}
