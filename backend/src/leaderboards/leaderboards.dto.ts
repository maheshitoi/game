import { IsInt, IsUUID, Min } from 'class-validator';

export class SubmitEntryDto {
  /** Client-generated UUID v4; one leaderboard entry per (player, runId). */
  @IsUUID('4')
  runId: string;

  /** Range is checked against the board in the service (422 when implausible). */
  @IsInt()
  @Min(0)
  timeMs: number;
}

export interface LeaderboardRowDto {
  rank: number;
  username: string;
  timeMs: number;
  createdAt: string;
}

export interface SubmitEntryResult {
  rank: number;
  personalBest: number;
}
