import { Controller, Get } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { version } = require('../../package.json') as { version: string };

@Controller('health')
export class HealthController {
  constructor(private readonly db: DatabaseService) {}

  /** Always 200 so load balancers can tell "process up, DB down" apart from "process down". */
  @Get()
  async check() {
    return { status: 'ok', db: (await this.db.isHealthy()) ? 'up' : 'down', version };
  }
}
