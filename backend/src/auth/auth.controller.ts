import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { PlayerThrottlerGuard } from '../common/player-throttler.guard';
import { CredentialsDto } from './auth.dto';
import { AuthService } from './auth.service';

/** Auth routes: 10 requests per minute per IP. */
@Controller('auth')
@UseGuards(PlayerThrottlerGuard)
@Throttle({ default: { limit: 10, ttl: 60_000 } })
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  register(@Body() dto: CredentialsDto) {
    return this.auth.register(dto.username, dto.password);
  }

  @Post('login')
  @HttpCode(200)
  login(@Body() dto: CredentialsDto) {
    return this.auth.login(dto.username, dto.password);
  }
}
