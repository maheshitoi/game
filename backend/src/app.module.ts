import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';
import { LeaderboardsModule } from './leaderboards/leaderboards.module';
import { MissionsModule } from './missions/missions.module';
import { ProfileModule } from './profile/profile.module';
import { ProgressModule } from './progress/progress.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true }),
    // Default write limit: 30/min per player. Auth routes override to 10/min per IP.
    // Applied per route via PlayerThrottlerGuard, not globally, so reads are not limited.
    ThrottlerModule.forRoot({ throttlers: [{ name: 'default', ttl: 60_000, limit: 30 }] }),
    DatabaseModule,
    AuthModule,
    ProfileModule,
    MissionsModule,
    ProgressModule,
    LeaderboardsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
