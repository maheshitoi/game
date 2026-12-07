import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { CurrentPlayer } from '../auth/current-player.decorator';
import { AuthenticatedPlayer, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PlayerThrottlerGuard } from '../common/player-throttler.guard';
import { CompleteMissionDto } from './progress.dto';
import { CompleteMissionResult, ProgressService } from './progress.service';

@Controller('progress')
@UseGuards(JwtAuthGuard, PlayerThrottlerGuard)
export class ProgressController {
  constructor(private readonly progress: ProgressService) {}

  @Post('missions/complete')
  @HttpCode(200)
  complete(@CurrentPlayer() player: AuthenticatedPlayer, @Body() dto: CompleteMissionDto): Promise<CompleteMissionResult> {
    return this.progress.completeMission(player.id, dto.missionId, dto.runId, dto.durationMs);
  }
}
