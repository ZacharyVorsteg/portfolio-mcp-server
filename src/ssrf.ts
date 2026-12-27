// SSRF protection for verify_agent_trust_score.
// Rules: https only, default port only, no credentials, no localhost / internal TLDs,
// no private, loopback, link-local, CGNAT, multicast, reserved or metadata addresses
// (IPv4, IPv6, IPv4-mapped/NAT64/6to4 IPv6), and every DNS answer must be public.
// Redirects are followed manually and every hop is re-validated.

export class ProbeTargetError extends Error {}

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home", ".corp", ".intranet", ".arpa", ".onion", ".test", ".invalid", ".example"];
const BLOCKED_HOSTS = new Set(["localhost", "metadata", "metadata.google.internal", "instance-data", "kubernetes", "kubernetes.default", "kubernetes.default.svc"]);

export function parseIpv4(s: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((x) => x >= 0 && x <= 255) ? o : null;
}

export function isPublicIpv4(o: number[]): boolean {
  const [a, b, c] = o;
  if (a === 0) return false; // 0.0.0.0/8
  if (a === 10) return false; // RFC1918
  if (a === 127) return false; // loopback
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT 100.64/10
  if (a === 169 && b === 254) return false; // link-local + cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return false; // RFC1918
  if (a === 192 && b === 168) return false; // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF protocol assignments, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay anycast
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

/** Expand an IPv6 literal (optionally with embedded IPv4) to 8 hextets, or null. */
export function parseIpv6(input: string): number[] | null {
  let s = input.toLowerCase();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(":")) return null;
  // Embedded IPv4 tail
  const lastColon = s.lastIndexOf(":");
  const tail = s.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    s = s.slice(0, lastColon + 1) + ((v4[0] << 8) | v4[1]).toString(16) + ":" + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === "" ? [] : part.split(":").map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN)));
  const head = parse(halves[0]);
  const rest = halves.length === 2 ? parse(halves[1]) : [];
  if ([...head, ...rest].some((x) => Number.isNaN(x))) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const fill = 8 - head.length - rest.length;
  if (fill < 1) return null;
  return [...head, ...Array(fill).fill(0), ...rest];
}

export function isPublicIpv6(h: number[]): boolean {
  const allZero = (from: number, to: number) => h.slice(from, to).every((x) => x === 0);
  if (allZero(0, 7) && (h[7] === 0 || h[7] === 1)) return false; // :: and ::1
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (allZero(0, 5) && (h[5] === 0xffff || h[5] === 0)) return isPublicIpv4([h[6] >> 8, h[6] & 255, h[7] >> 8, h[7] & 255]);
  // NAT64 well-known prefix 64:ff9b::/96
  if (h[0] === 0x64 && h[1] === 0xff9b && allZero(2, 6)) return isPublicIpv4([h[6] >> 8, h[6] & 255, h[7] >> 8, h[7] & 255]);
  // 6to4 2002::/16 embeds an IPv4
  if (h[0] === 0x2002) return isPublicIpv4([h[1] >> 8, h[1] & 255, h[2] >> 8, h[2] & 255]);
  if ((h[0] & 0xfe00) === 0xfc00) return false; // unique local fc00::/7
  if ((h[0] & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
  if ((h[0] & 0xffc0) === 0xfec0) return false; // deprecated site-local
  if ((h[0] & 0xff00) === 0xff00) return false; // multicast
  if (h[0] === 0x2001 && h[1] === 0x0db8) return false; // documentation
  if (h[0] === 0x0100 && allZero(1, 4)) return false; // discard 100::/64
  return true;
}

/** Validate URL syntax and literal host. Throws ProbeTargetError with a safe message. */
export function validateProbeUrl(raw: string): URL {
  if (typeof raw !== "string" || !raw.trim()) throw new ProbeTargetError("'endpoint_url' is required.");
  if (raw.length > 2048) throw new ProbeTargetError("'endpoint_url' must be 2048 characters or fewer.");
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new ProbeTargetError("'endpoint_url' must be an absolute https:// URL.");
  }
  if (u.protocol !== "https:") throw new ProbeTargetError("Only https:// endpoints can be probed (got '" + u.protocol.replace(":", "") + "').");
  if (u.username || u.password) throw new ProbeTargetError("URLs with embedded credentials are not allowed.");
  if (u.port && u.port !== "443") throw new ProbeTargetError("Only the default HTTPS port (443) can be probed.");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) throw new ProbeTargetError("'endpoint_url' has no hostname.");
  if (BLOCKED_HOSTS.has(host) || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s)))
    throw new ProbeTargetError("Blocked target: localhost, internal and reserved hostnames cannot be probed.");
  if (host.startsWith("[")) {
    const v6 = parseIpv6(host);
    if (!v6 || !isPublicIpv6(v6)) throw new ProbeTargetError("Blocked target: private, loopback, link-local or reserved IP addresses cannot be probed.");
    return u;
  }
  const v4 = parseIpv4(host);
  if (v4) {
    if (!isPublicIpv4(v4)) throw new ProbeTargetError("Blocked target: private, loopback, link-local, metadata or reserved IP addresses cannot be probed.");
    return u;
  }
  // Reject numeric / hex / octal IPv4 spellings and single-label hosts.
  if (/^[0-9.]+$/.test(host) || /^0x[0-9a-f]+$/.test(host)) throw new ProbeTargetError("Blocked target: non-standard numeric IP address.");
  if (!host.includes(".")) throw new ProbeTargetError("Blocked target: single-label hostnames cannot be probed.");
  if (!/^[a-z0-9.-]+$/.test(host) && !host.startsWith("xn--") && !host.includes("xn--")) throw new ProbeTargetError("'endpoint_url' hostname contains unsupported characters.");
  return u;
}

async function doh(host: string, type: "A" | "AAAA", timeoutMs: number): Promise<string[]> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch("https://cloudflare-dns.com/dns-query?name=" + encodeURIComponent(host) + "&type=" + type, {
      headers: { accept: "application/dns-json" },
      signal: ctl.signal,
    });
    if (!r.ok) throw new Error("doh " + r.status);
    const j = (await r.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
    const want = type === "A" ? 1 : 28;
    return (j.Answer ?? []).filter((a) => a.type === want).map((a) => a.data);
  } finally {
    clearTimeout(t);
  }
}

export interface DnsCheck {
  checked: boolean;
  addresses: string[];
  note?: string;
}

/** Resolve via DNS-over-HTTPS and require every answer to be a public address. Fails closed on resolver errors. */
export async function assertPublicDns(u: URL, timeoutMs = 2500): Promise<DnsCheck> {
  const host = u.hostname.toLowerCase();
  if (host.startsWith("[") || parseIpv4(host)) return { checked: false, addresses: [host], note: "IP literal validated directly." };
  let a: string[];
  let aaaa: string[];
  try {
    [a, aaaa] = await Promise.all([doh(host, "A", timeoutMs), doh(host, "AAAA", timeoutMs)]);
  } catch {
    throw new ProbeTargetError("DNS safety check could not be completed for '" + host + "'; refusing to probe.");
  }
  for (const ip of a) {
    const o = parseIpv4(ip);
    if (!o || !isPublicIpv4(o)) throw new ProbeTargetError("Blocked target: '" + host + "' resolves to a private, loopback, link-local or reserved address.");
  }
  for (const ip of aaaa) {
    const h = parseIpv6(ip);
    if (!h || !isPublicIpv6(h)) throw new ProbeTargetError("Blocked target: '" + host + "' resolves to a private, loopback, link-local or reserved IPv6 address.");
  }
  if (a.length + aaaa.length === 0) return { checked: true, addresses: [], note: "No A/AAAA records found." };
  return { checked: true, addresses: [...a, ...aaaa] };
}
