import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Rate-limits per authenticated player when `req.user` is set (put it after JwtAuthGuard),
 * and per client IP otherwise (auth routes).
 */
@Injectable()
export class PlayerThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return req.user?.id ? `player:${req.user.id}` : `ip:${req.ip}`;
  }
}
