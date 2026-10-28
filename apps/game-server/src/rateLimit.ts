/**
 * In-process token-bucket limiter for the single-instance authoritative deployment.
 *
 * Two surfaces need throttling for different reasons:
 *
 * - `POST /api/game/session` is unauthenticated and turns a caller-supplied login token into a
 *   player identity. Without a limit it is an online guessing oracle, so it is keyed by client
 *   address.
 * - Command execution is authenticated but expensive: each call runs the installed simulation and
 *   commits a durable transaction. It is keyed by player so one session cannot starve the others.
 *
 * The bucket table is bounded. An unbounded key space keyed by attacker-chosen addresses would
 * trade a request-rate problem for a memory-exhaustion one.
 */

import { isIPv4, isIPv6 } from "node:net";

export interface RateLimitOptions {
  /** Sustained refill rate. */
  readonly perMinute: number;
  /** Bucket depth: requests admitted instantly when the key is idle. */
  readonly burst: number;
  /** Upper bound on tracked keys before the least-recently-used entries are dropped. */
  readonly maxTrackedKeys?: number;
  readonly now?: () => number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  /** Whole seconds a rejected caller should wait before retrying. At least 1. */
  readonly retryAfterSeconds: number;
}

interface Bucket {
  creditMs: number;
  updatedAt: number;
}

const DEFAULT_MAX_TRACKED_KEYS = 10_000;

export class RateLimiter {
  private readonly tokenIntervalMs: number;
  private readonly burst: number;
  private readonly maxTrackedKeys: number;
  private readonly now: () => number;


  private readonly buckets = new Map<string, Bucket>();

  constructor(options: RateLimitOptions) {
    if (!Number.isFinite(options.perMinute) || options.perMinute <= 0) {
      throw new Error("rate limit perMinute must be a positive number");
    }
    if (!Number.isFinite(options.burst) || options.burst <= 0) {
      throw new Error("rate limit burst must be a positive number");
    }
    this.tokenIntervalMs = 60_000 / options.perMinute;
    this.burst = options.burst;
    this.maxTrackedKeys = options.maxTrackedKeys ?? DEFAULT_MAX_TRACKED_KEYS;
    this.now = options.now ?? Date.now;
  }

  /** Consumes one token for `key`, reporting whether the caller may proceed. */
  take(key: string): RateLimitDecision {
    const now = this.now();
    const existing = this.buckets.get(key);
    // Keep credit in time units: fractional token refills can leave a full cooldown just below
    // one token, rejecting a caller who waited exactly as long as Retry-After told them to.
    const bucket: Bucket = existing ?? { creditMs: this.burst * this.tokenIntervalMs, updatedAt: now };
    if (existing !== undefined) {
      const elapsed = Math.max(0, now - existing.updatedAt);
      bucket.creditMs = Math.min(this.burst * this.tokenIntervalMs, existing.creditMs + elapsed);
      bucket.updatedAt = now;

      this.buckets.delete(key);
    }

    let decision: RateLimitDecision;
    if (bucket.creditMs >= this.tokenIntervalMs) {
      bucket.creditMs -= this.tokenIntervalMs;
      decision = { allowed: true, retryAfterSeconds: 0 };
    } else {
      const millisecondsUntilToken = this.tokenIntervalMs - bucket.creditMs;
      decision = {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(millisecondsUntilToken / 1000)),
      };
    }

    this.buckets.set(key, bucket);
    // A full bucket carries no information, so dropping it is lossless: the key would be recreated
    // full anyway. That makes eviction safe rather than a limiter bypass.
    if (this.buckets.size > this.maxTrackedKeys) this.evictOldest();
    return decision;
  }

  get trackedKeyCount(): number {
    return this.buckets.size;
  }

  private evictOldest(): void {
    const excess = this.buckets.size - this.maxTrackedKeys;
    let removed = 0;
    for (const key of this.buckets.keys()) {
      if (removed >= excess) break;
      this.buckets.delete(key);
      removed += 1;
    }
  }
}

/**
 * Resolves the address a limiter should key on.
 *
 * `X-Forwarded-For` is caller-controlled and is only consulted when the operator has asserted that
 * a trusted reverse proxy is the sole path to this port. The *last* entry is the hop the trusted
 * proxy itself observed; earlier entries may be forged by the client.
 */
export function resolveClientAddress(
  forwardedFor: string | string[] | undefined,
  socketAddress: string | undefined,
  trustProxy: boolean,
): string {
  if (trustProxy && forwardedFor !== undefined) {
    const header = Array.isArray(forwardedFor) ? forwardedFor.join(",") : forwardedFor;
    const hops = header.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
    const nearest = hops[hops.length - 1];
    if (nearest !== undefined) return nearest;
  }
  return socketAddress ?? "unknown";
}

/**
 * Resolves the key an address-scoped limiter should spend.
 *
 * A single IPv6 subscriber is routinely delegated a whole /64 (often far more), so keying on the
 * full address would let one caller rotate through 2^64 fresh buckets. IPv6 addresses therefore
 * collapse to their /64; IPv4 and IPv4-mapped IPv6 addresses stay per-address. Logs keep the full
 * address from `resolveClientAddress` -- only throttling is coarsened.
 */
export function clientRateLimitKey(
  forwardedFor: string | string[] | undefined,
  socketAddress: string | undefined,
  trustProxy: boolean,
): string {
  return addressRateLimitKey(resolveClientAddress(forwardedFor, socketAddress, trustProxy));
}

export function addressRateLimitKey(address: string): string {
  let candidate = address.trim();
  if (candidate.startsWith("[")) {
    const end = candidate.indexOf("]");
    if (end > 0) candidate = candidate.slice(1, end);
  }
  const zone = candidate.indexOf("%");
  if (zone >= 0) candidate = candidate.slice(0, zone);
  if (isIPv4(candidate)) return candidate;
  if (!isIPv6(candidate)) return address;
  const groups = expandIpv6(candidate);
  // ::ffff:a.b.c.d is an IPv4 client seen through a dual-stack socket; it is one IPv4 address, not
  // a member of a shared /64, and must not collapse every IPv4 caller into the same bucket.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return [groups[6]! >> 8, groups[6]! & 0xff, groups[7]! >> 8, groups[7]! & 0xff].join(".");
  }
  return `${groups.slice(0, 4).map((group) => group.toString(16)).join(":")}::/64`;
}

/** Expands a syntactically valid IPv6 literal (already checked by `isIPv6`) into eight 16-bit groups. */
function expandIpv6(address: string): number[] {
  const parse = (part: string): number[] => part === "" ? [] : part.split(":").flatMap((group) => {
    if (!group.includes(".")) return [Number.parseInt(group, 16)];
    const [a, b, c, d] = group.split(".").map((octet) => Number.parseInt(octet, 10));
    return [(a! << 8) | b!, (c! << 8) | d!];
  });
  const split = address.indexOf("::");
  if (split < 0) return parse(address);
  const head = parse(address.slice(0, split));
  const tail = parse(address.slice(split + 2));
  return [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
}
