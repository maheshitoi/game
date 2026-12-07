import { Module } from '@nestjs/common';
import { MissionsController } from './missions.controller';
import { MissionsRepository } from './missions.repository';

@Module({
  controllers: [MissionsController],
  providers: [MissionsRepository],
  exports: [MissionsRepository],
})
export class MissionsModule {}
