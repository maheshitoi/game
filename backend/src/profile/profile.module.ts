import { Module } from '@nestjs/common';
import { PlayersModule } from '../players/players.module';
import { ProfileController } from './profile.controller';

@Module({
  imports: [PlayersModule],
  controllers: [ProfileController],
})
export class ProfileModule {}
