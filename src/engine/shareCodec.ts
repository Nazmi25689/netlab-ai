/**
 * 零后端「URL 一键分享拓扑」编解码器（纯函数，不引入任何第三方依赖）。
 *
 * - 优先使用浏览器原生 CompressionStream('deflate-raw') + base64url，前缀 #topo=v1.z.
 * - 环境不支持时自动降级为 UTF-8 base64url，前缀 #topo=v1.raw.
 * - 解码遇到非法 / 损坏字符串时安全返回 null，绝不抛异常。
 */

import type { Topology } from './types';
import { isIpv4, isValidCidr, isValidMask } from './ip';

export interface SharePayload {
  v: 1;
  name?: string;
  srcDeviceId?: string;
  dstIp?: string;
  topology: Topology;
}

const HASH_KEY = 'topo=';
const BODY_Z = 'v1.z.';
const BODY_RAW = 'v1.raw.';
export const SHARE_HASH_PREFIX = `#${HASH_KEY}`;

interface ByteTransform {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

type StreamCtor = new (format: string) => ByteTransform;

function getStreamCtor(name: 'CompressionStream' | 'DecompressionStream'): StreamCtor | undefined {
  const ctor = (globalThis as unknown as Record<string, unknown>)[name];
  return typeof ctor === 'function' ? (ctor as StreamCtor) : undefined;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(value: string): Uint8Array | null {
  if (value.length === 0 || !/^[A-Za-z0-9\-_]+$/.test(value)) return null;
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.length % 4 === 0 ? normalized : normalized + '='.repeat(4 - (normalized.length % 4));
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** 把字节流灌进压缩 / 解压 TransformStream，收集输出 */
async function pump(bytes: Uint8Array, stream: ByteTransform): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  // 写入侧的错误交给读取侧的错误传播，避免出现未处理的 Promise rejection
  const written = writer
    .write(bytes)
    .then(() => writer.close())
    .catch(() => undefined);
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.length;
    }
  }
  await written;
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

function optionalText(value: unknown, validate: (text: string) => boolean): boolean {
  return value === undefined || value === '' || (typeof value === 'string' && validate(value));
}

export function isTopology(value: unknown): value is Topology {
  if (!value || typeof value !== 'object') return false;
  const topo = value as Record<string, unknown>;
  if (!Array.isArray(topo.devices) || !Array.isArray(topo.links)) return false;

  for (const raw of topo.devices) {
    if (!raw || typeof raw !== 'object') return false;
    const device = raw as Record<string, unknown>;
    if (typeof device.id !== 'string' || typeof device.name !== 'string') return false;
    if (!['pc', 'server', 'router', 'switch'].includes(String(device.type))) return false;
    const position = device.position as Record<string, unknown> | undefined;
    if (!Number.isFinite(position?.x) || !Number.isFinite(position?.y)) return false;
    if (!Array.isArray(device.interfaces)) return false;
    for (const iface of device.interfaces) {
      if (typeof iface?.name !== 'string' || !optionalText(iface.ip, isIpv4) ||
          !optionalText(iface.gateway, isIpv4) || !optionalText(iface.mask, isValidMask)) return false;
      if (iface.allowedVlans !== undefined && !Array.isArray(iface.allowedVlans)) return false;
    }
    if (device.staticRoutes !== undefined && (!Array.isArray(device.staticRoutes) ||
        device.staticRoutes.some(route => typeof route?.destination !== 'string' ||
          !isValidCidr(route.destination) || !optionalText(route.nextHop, isIpv4)))) return false;
    if (device.acls !== undefined && (!Array.isArray(device.acls) ||
        device.acls.some(rule => typeof rule?.srcCidr !== 'string' || !isValidCidr(rule.srcCidr) ||
          typeof rule.dstCidr !== 'string' || !isValidCidr(rule.dstCidr)))) return false;
    for (const nat of [device.natRequirement, device.natOutbound]) {
      if (nat === undefined) continue;
      if (!nat || typeof nat !== 'object' || !('egressInterface' in nat) || typeof nat.egressInterface !== 'string') return false;
      if (nat === device.natRequirement || 'aclSrcCidr' in nat) {
        if (!('aclSrcCidr' in nat) || typeof nat.aclSrcCidr !== 'string' || !isValidCidr(nat.aclSrcCidr)) return false;
      }
    }
  }

  for (const raw of topo.links) {
    if (!raw || typeof raw !== 'object') return false;
    const link = raw as Record<string, unknown>;
    if (typeof link.id !== 'string') return false;
    const source = link.source as Record<string, unknown> | undefined;
    const target = link.target as Record<string, unknown> | undefined;
    if (!source || !target) return false;
    if (typeof source.deviceId !== 'string' || typeof source.port !== 'string') return false;
    if (typeof target.deviceId !== 'string' || typeof target.port !== 'string') return false;
  }

  return true;
}

/** 结构校验：只接受 v1 且 topology 形状合法的负载，否则返回 null */
function normalizePayload(value: unknown): SharePayload | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== 1) return null;
  if (!isTopology(raw.topology)) return null;

  const payload: SharePayload = { v: 1, topology: raw.topology };
  if (typeof raw.name === 'string') payload.name = raw.name;
  if (typeof raw.srcDeviceId === 'string') payload.srcDeviceId = raw.srcDeviceId;
  if (typeof raw.dstIp === 'string') payload.dstIp = raw.dstIp;
  return payload;
}

/** 解析 JSON 文本（分享链接体 / 导入的 JSON 文件），非法时返回 null */
export function parseSharePayload(text: string): SharePayload | null {
  try {
    return normalizePayload(JSON.parse(text));
  } catch {
    return null;
  }
}

/** 拓扑 → location.hash 片段（含 # 前缀） */
export async function encodeTopologyToHash(payload: SharePayload): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const CompressionCtor = getStreamCtor('CompressionStream');
  if (CompressionCtor) {
    try {
      const compressed = await pump(bytes, new CompressionCtor('deflate-raw'));
      return `#${HASH_KEY}${BODY_Z}${bytesToBase64Url(compressed)}`;
    } catch {
      // 压缩不可用（如格式不被支持）时降级为未压缩
    }
  }
  return `#${HASH_KEY}${BODY_RAW}${bytesToBase64Url(bytes)}`;
}

/** location.hash → 拓扑负载；非法 / 损坏 / 版本不符一律返回 null，不抛异常 */
export async function decodeTopologyFromHash(hash: string): Promise<SharePayload | null> {
  try {
    if (typeof hash !== 'string') return null;
    let value = hash.trim();
    if (value.startsWith('#')) value = value.slice(1);
    if (!value.startsWith(HASH_KEY)) return null;
    const body = value.slice(HASH_KEY.length);

    let json: string;
    if (body.startsWith(BODY_Z)) {
      const bytes = base64UrlToBytes(body.slice(BODY_Z.length));
      if (!bytes) return null;
      const DecompressionCtor = getStreamCtor('DecompressionStream');
      if (!DecompressionCtor) return null;
      const inflated = await pump(bytes, new DecompressionCtor('deflate-raw'));
      json = new TextDecoder().decode(inflated);
    } else if (body.startsWith(BODY_RAW)) {
      const bytes = base64UrlToBytes(body.slice(BODY_RAW.length));
      if (!bytes) return null;
      json = new TextDecoder().decode(bytes);
    } else {
      return null;
    }

    return parseSharePayload(json);
  } catch {
    return null;
  }
}
