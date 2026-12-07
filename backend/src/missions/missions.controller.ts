import { Controller, Get } from '@nestjs/common';
import { MissionDto, MissionsRepository, toMissionDto } from './missions.repository';

@Controller('missions')
export class MissionsController {
  constructor(private readonly missions: MissionsRepository) {}

  @Get()
  async list(): Promise<MissionDto[]> {
    return (await this.missions.findAll()).map(toMissionDto);
  }
}
