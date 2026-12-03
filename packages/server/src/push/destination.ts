import dns from 'node:dns'
import https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import type { Duplex } from 'node:stream'

/**
 * Where a push may be sent. An endpoint is a URL an authenticated caller chose,
 * and the server POSTs to it with a VAPID signature on every new lead — so it
 * must never be an address the internet could not reach: loopback, private,
 * link-local (cloud metadata lives there), CGNAT, multicast, or reserved.
 *
 * The check that counts is the one in `PUSH_AGENT`, made on the address the
 * socket is about to dial. A check on the stored URL alone would race the
 * resolver: a name can answer one address to the check and another to the
 * connection.
 */

/** IPv4 blocks that are not globally reachable — the IANA special-purpose registry. */
const NON_PUBLIC_V4: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]

function v4ToInt(address: string): number {
  return address.split('.').reduce((value, octet) => value * 256 + Number(octet), 0)
}

const NON_PUBLIC_V4_RANGES = NON_PUBLIC_V4.map(([base, bits]) => {
  const size = 2 ** (32 - bits)
  const start = v4ToInt(base)
  return { start, end: start + size - 1 }
})

function isPublicV4Int(value: number): boolean {
  return !NON_PUBLIC_V4_RANGES.some(({ start, end }) => value >= start && value <= end)
}

function hexGroups(part: string): number[] {
  return part === '' ? [] : part.split(':').map((group) => parseInt(group, 16))
}

/** Eight 16-bit groups. Only called on what `isIP` already accepted as IPv6. */
function v6Groups(address: string): number[] {
  let text = address
  const tail: number[] = []
  const lastColon = text.lastIndexOf(':')
  const last = text.slice(lastColon + 1)
  if (last.includes('.')) {
    const value = v4ToInt(last)
    tail.push(Math.floor(value / 0x10000), value % 0x10000)
    text = text.slice(0, lastColon + 1)
    if (!text.endsWith('::')) text = text.slice(0, -1)
  }
  const halves = text.split('::')
  const front = hexGroups(halves[0] ?? '')
  if (halves.length === 1) return [...front, ...tail]
  const back = hexGroups(halves[1] ?? '')
  const fill = 8 - front.length - back.length - tail.length
  return [...front, ...Array<number>(Math.max(fill, 0)).fill(0), ...back, ...tail]
}

function isPublicV6(address: string): boolean {
  const g = v6Groups(address)
  if (g.length !== 8) return false
  const embeddedV4 = (g[6] ?? 0) * 0x10000 + (g[7] ?? 0)
  // ::ffff:0:0/96, IPv4-mapped: the socket dials the IPv4 address inside it.
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return isPublicV4Int(embeddedV4)
  }
  // 64:ff9b::/96, NAT64: a DNS64 resolver hands these out for IPv4-only hosts.
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return isPublicV4Int(embeddedV4)
  }
  const first = g[0] ?? 0
  const second = g[1] ?? 0
  // Global unicast is 2000::/3. Everything outside it — ::, ::1, fc00::/7,
  // fe80::/10, ff00::/8, the deprecated compatible and site-local forms — is not.
  if ((first & 0xe000) !== 0x2000) return false
  if (first === 0x2001 && second < 0x0200) return false // 2001::/23, IETF protocol assignments (Teredo among them)
  if (first === 0x2001 && second === 0x0db8) return false // documentation
  if (first === 0x2002) return false // 6to4, which embeds an arbitrary IPv4 address
  if (first === 0x3fff && second < 0x1000) return false // 3fff::/20, documentation
  return true
}

/** True only for an IP address the internet at large could route to. */
export function isPublicAddress(address: string): boolean {
  // A zone index only means something on a link-local address.
  if (address.includes('%')) return false
  const family = isIP(address)
  if (family === 4) return isPublicV4Int(v4ToInt(address))
  if (family === 6) return isPublicV6(address)
  return false
}

function bare(hostname: string): string {
  const unbracketed = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
  return unbracketed.toLowerCase().replace(/\.$/, '')
}

/**
 * What can be refused from the host alone: an address literal that is not
 * public, or a name reserved for this machine (RFC 6761). Anything else needs
 * resolving.
 */
export function isRefusedHost(hostname: string): boolean {
  const host = bare(hostname)
  if (host === '') return true
  if (isIP(host) !== 0 || host.includes('%')) return !isPublicAddress(host)
  return host === 'localhost' || host.endsWith('.localhost')
}

function refusal(host: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(`push: refused to connect to ${host}, which is not a public address`)
  error.code = 'ERR_PUSH_DESTINATION_REFUSED'
  return error
}

/**
 * Resolves the name and hands the socket only what was checked. Every address
 * the name answers with must be public — a name that mixes in one internal
 * address is refused outright rather than filtered, since there is no honest
 * push service that does that.
 */
const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error !== null) {
      callback(error, '')
      return
    }
    const first = addresses[0]
    if (first === undefined || addresses.some(({ address }) => !isPublicAddress(address))) {
      callback(refusal(hostname), '')
      return
    }
    if (options.all === true) callback(null, addresses)
    else callback(null, first.address, first.family)
  })
}

/**
 * The agent every push goes out on. An address literal never reaches a lookup
 * — the socket dials it directly — so it is checked here, on the host the
 * request is actually being made to, after whatever parsing `web-push` did.
 * A name is dialed only at an address `publicOnlyLookup` returned.
 */
class PublicDestinationAgent extends https.Agent {
  constructor() {
    super({ lookup: publicOnlyLookup })
  }

  override createConnection(
    options: Parameters<https.Agent['createConnection']>[0],
    callback?: (err: Error | null, stream: Duplex) => void,
  ): Duplex | null | undefined {
    const host = options.host ?? options.hostname
    if (typeof host !== 'string' || options.socketPath !== undefined || isRefusedHost(host)) {
      const error = refusal(typeof host === 'string' ? host : '(none)')
      if (callback === undefined) throw error
      callback(error, undefined as never)
      return undefined
    }
    return super.createConnection({ ...options, lookup: publicOnlyLookup }, callback)
  }
}

export const PUSH_AGENT: https.Agent = new PublicDestinationAgent()

/**
 * The check at subscribe time, so a caller learns now that an endpoint will
 * never be delivered to. Advisory: a name that does not resolve yet is let
 * through, because `PUSH_AGENT` checks again on every send and is what
 * actually decides.
 */
export async function resolvesOnlyToPublicAddresses(endpoint: string): Promise<boolean> {
  let host: string
  try {
    host = bare(new URL(endpoint).hostname)
  } catch {
    return false
  }
  if (isRefusedHost(host)) return false
  if (isIP(host) !== 0) return true
  let addresses: dns.LookupAddress[]
  try {
    addresses = await dns.promises.lookup(host, { all: true })
  } catch {
    return true
  }
  return addresses.every(({ address }) => isPublicAddress(address))
}
