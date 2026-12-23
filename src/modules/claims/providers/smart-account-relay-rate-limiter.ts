import { Injectable } from '@nestjs/common';

export const SMART_ACCOUNT_RELAY_CLAIM_LIMIT = 3;
export const SMART_ACCOUNT_RELAY_CLAIM_WINDOW_MS = 60_000;

interface WindowEntry {
  windowStart: number;
  count: number;
}

@Injectable()
export class SmartAccountRelayRateLimiter {
  private readonly windows = new Map<string, WindowEntry>();

  consume(
    claimKey: string,
    now = Date.now(),
    limit = SMART_ACCOUNT_RELAY_CLAIM_LIMIT,
    windowMs = SMART_ACCOUNT_RELAY_CLAIM_WINDOW_MS,
  ): boolean {
    const current = this.windows.get(claimKey);
    if (!current || now - current.windowStart >= windowMs) {
      this.windows.set(claimKey, { windowStart: now, count: 1 });
      this.prune(now, windowMs);
      return true;
    }

    if (current.count >= limit) {
      return false;
    }

    current.count += 1;
    return true;
  }

  reset(): void {
    this.windows.clear();
  }

  private prune(now: number, windowMs: number): void {
    if (this.windows.size < 1000) return;
    for (const [key, entry] of this.windows) {
      if (now - entry.windowStart >= windowMs) {
        this.windows.delete(key);
      }
    }
  }
}
