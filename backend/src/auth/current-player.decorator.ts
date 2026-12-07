import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { AuthenticatedPlayer } from './jwt-auth.guard';

/** Injects the player set by JwtAuthGuard. Only valid on routes guarded by it. */
export const CurrentPlayer = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedPlayer => ctx.switchToHttp().getRequest().user,
);
