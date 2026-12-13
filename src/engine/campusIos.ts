import { ipToInt, isIpv4, isValidMask, parseCidr, maskToPrefix } from './ip';
import type { StaticRoute } from './types';

type Range = { first: number; last: number };

// Sort once; matching a large exclusion never allocates one entry per address.
export function exclusions(commands: string[]) {
  const ranges: Range[] = [];
  for (const cmd of commands) {
    const match = cmd.match(/^ip dhcp excluded-address (\S+)(?: (\S+))?$/i);
    if (!match || !isIpv4(match[1]) || !isIpv4(match[2] ?? match[1])) continue;
    const first = ipToInt(match[1]),
      last = ipToInt(match[2] ?? match[1]);
    if (first <= last) ranges.push({ first, last });
  }
  ranges.sort((a, b) => a.first - b.first);
  const merged: Range[] = [];
  for (const r of ranges) {
    const prev = merged.at(-1);
    if (prev && prev.last + 1 >= r.first) prev.last = Math.max(prev.last, r.last);
    else merged.push(r);
  }
  return (ip: string) => {
    const n = ipToInt(ip);
    let lo = 0,
      hi = merged.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (merged[mid].last < n) lo = mid + 1;
      else hi = mid;
    }
    return lo < merged.length && merged[lo].first <= n;
  };
}

export function staticRoute(cmd: string): StaticRoute | undefined {
  const m = cmd.match(/^ip route (\S+) (\S+) (\S+)$/i);
  if (!m || !isIpv4(m[1]) || !isIpv4(m[2]) || !isValidMask(m[2]) || !isIpv4(m[3])) return;
  const range = parseCidr(m[1] + '/' + maskToPrefix(m[2]));
  if (range.network !== ipToInt(m[1])) return;
  return { destination: range.cidr, nextHop: m[3] };
}

// Compare the effective path, including more specific overrides. R3 needs
// an actual default to originate it. R4/R5 only return traffic to the PAT IP.
export function matchesRoute(device: string, expected: StaticRoute, routes: StaticRoute[], prefix?: string) {
  const ref = parseCidr(expected.destination);
  const natIp =
    device === 'R4' ? expected.nextHop : device === 'R5' && prefix ? prefix + '.255.1' : undefined;
  const scopedReturn = ref.prefix === 0 && natIp && isIpv4(natIp);
  const serverRoute = device === 'R4' && ref.cidr === '222.222.222.0/24';
  const target = scopedReturn ? ipToInt(natIp) : serverRoute ? ipToInt('222.222.222.192') : ref.network;
  const end = scopedReturn || serverRoute ? target : ref.broadcast;
  let best = -1,
    correct = false;
  for (const route of routes) {
    const r = parseCidr(route.destination);
    if (r.network > target || r.broadcast < end || r.prefix < best) continue;
    // A default alone cannot stand in for R4's external subnet.
    if (ref.prefix > 0 && r.prefix === 0) continue;
    if (r.prefix > best) correct = true;
    best = r.prefix;
    correct = correct && route.nextHop === expected.nextHop;
  }
  return correct;
}
