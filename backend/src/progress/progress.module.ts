import { Module } from '@nestjs/common';
import { MissionsModule } from '../missions/missions.module';
import { PlayersModule } from '../players/players.module';
import { ProgressController } from './progress.controller';
import { ProgressService } from './progress.service';

@Module({
  imports: [MissionsModule, PlayersModule],
  controllers: [ProgressController],
  providers: [ProgressService],
})
export class ProgressModule {}
