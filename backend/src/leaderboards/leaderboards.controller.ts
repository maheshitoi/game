import { BadRequestException, Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentPlayer } from '../auth/current-player.decorator';
import { AuthenticatedPlayer, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PlayerThrottlerGuard } from '../common/player-throttler.guard';
import { LeaderboardRowDto, SubmitEntryDto, SubmitEntryResult } from './leaderboards.dto';
import { LeaderboardsService } from './leaderboards.service';

const BOARD_ID_RE = /^[a-z0-9_]{1,64}$/;

function checkBoardId(boardId: string) {
  if (!BOARD_ID_RE.test(boardId)) throw new BadRequestException('Invalid leaderboard id');
}

@Controller('leaderboards')
export class LeaderboardsController {
  constructor(private readonly boards: LeaderboardsService) {}

  @Get(':boardId')
  top(@Param('boardId') boardId: string, @Query('limit') limitRaw?: string): Promise<LeaderboardRowDto[]> {
    checkBoardId(boardId);
    // Parsed by hand: DefaultValuePipe would silently map a non-numeric value (NaN) to the default.
    const limit = limitRaw === undefined ? 10 : /^\d{1,3}$/.test(limitRaw) ? Number(limitRaw) : NaN;
    if (!(limit >= 1 && limit <= 100)) throw new BadRequestException('limit must be an integer between 1 and 100');
    return this.boards.top(boardId, limit);
  }

  @Post(':boardId/entries')
  @UseGuards(JwtAuthGuard, PlayerThrottlerGuard)
  submit(
    @CurrentPlayer() player: AuthenticatedPlayer,
    @Param('boardId') boardId: string,
    @Body() dto: SubmitEntryDto,
  ): Promise<SubmitEntryResult> {
    checkBoardId(boardId);
    return this.boards.submit(player.id, boardId, dto.runId, dto.timeMs);
  }
}
