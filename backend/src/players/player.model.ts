/** Row shape of the `players` table as returned by pg (bigint arrives as string). */
export interface PlayerRow {
  id: string;
  username: string;
  password_hash: string;
  cash: string | number;
  reputation: number;
  xp: number;
  created_at: Date;
}

/** Public player shape returned by the API (docs/API.md). Never includes the password hash. */
export interface PlayerDto {
  id: string;
  username: string;
  cash: number;
  reputation: number;
  xp: number;
  level: number;
  createdAt: string;
}

/** level = floor(sqrt(xp / 100)) + 1 */
export function levelForXp(xp: number): number {
  return Math.floor(Math.sqrt(Math.max(0, xp) / 100)) + 1;
}

export function toPlayerDto(row: PlayerRow): PlayerDto {
  return {
    id: row.id,
    username: row.username,
    cash: Number(row.cash),
    reputation: row.reputation,
    xp: row.xp,
    level: levelForXp(row.xp),
    createdAt: new Date(row.created_at).toISOString(),
  };
}
