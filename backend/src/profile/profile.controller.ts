import { Controller, Get, UnauthorizedException, UseGuards } from '@nestjs/common';
import { CurrentPlayer } from '../auth/current-player.decorator';
import { AuthenticatedPlayer, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PlayersRepository } from '../players/players.repository';
import { PlayerDto, toPlayerDto } from '../players/player.model';

@Controller('profile')
@UseGuards(JwtAuthGuard)
export class ProfileController {
  constructor(private readonly players: PlayersRepository) {}

  @Get('me')
  async me(@CurrentPlayer() current: AuthenticatedPlayer): Promise<PlayerDto> {
    const row = await this.players.findById(current.id);
    // A valid token for a deleted account is treated as unauthenticated.
    if (!row) throw new UnauthorizedException('Player no longer exists');
    return toPlayerDto(row);
  }
}
