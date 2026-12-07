import { IsInt, IsString, IsUUID, Length, Min } from 'class-validator';

/**
 * A mission run reported by the client. It deliberately carries no reward amounts:
 * the server reads them from its own `missions` table.
 */
export class CompleteMissionDto {
  @IsString()
  @Length(1, 64)
  missionId: string;

  /** Client-generated UUID v4 identifying one playthrough; makes the call idempotent. */
  @IsUUID('4')
  runId: string;

  /** Range is checked against the mission in the service (422 when implausible). */
  @IsInt()
  @Min(0)
  durationMs: number;
}
