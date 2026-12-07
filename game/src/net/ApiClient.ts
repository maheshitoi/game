/**
 * Client for the PROJECT OVERDRIVE backend (docs/API.md). Every call is optional:
 * if the server is unreachable the game keeps working offline and queued mission
 * completions are retried later. The client never sends currency amounts.
 */
export interface OnlinePlayer {
  id: string;
  username: string;
  cash: number;
  reputation: number;
  xp: number;
  level: number;
  createdAt: string;
}

export interface CompletionResult {
  player: OnlinePlayer;
  reward: { cash: number; reputation: number; xp: number };
  alreadyRecorded: boolean;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const DEFAULT_URL = 'http://localhost:3000/api';

export class ApiClient {
  token: string | null = null;

  constructor(readonly baseUrl: string = (import.meta.env?.VITE_API_URL as string | undefined) ?? DEFAULT_URL) {}

  private async req<T>(method: string, path: string, body?: unknown, timeoutMs = 6000): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      if (!res.ok) {
        const msg = Array.isArray(data?.message) ? data.message.join(', ') : data?.message ?? res.statusText;
        throw new ApiError(String(msg), res.status);
      }
      return data as T;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError('Server unreachable – playing offline', 0);
    } finally {
      clearTimeout(timer);
    }
  }

  async health(): Promise<boolean> {
    try {
      const h = await this.req<{ status: string }>('GET', '/health', undefined, 2500);
      return h.status === 'ok';
    } catch {
      return false;
    }
  }

  async register(username: string, password: string): Promise<OnlinePlayer> {
    const r = await this.req<{ accessToken: string; player: OnlinePlayer }>('POST', '/auth/register', { username, password });
    this.token = r.accessToken;
    return r.player;
  }

  async login(username: string, password: string): Promise<OnlinePlayer> {
    const r = await this.req<{ accessToken: string; player: OnlinePlayer }>('POST', '/auth/login', { username, password });
    this.token = r.accessToken;
    return r.player;
  }

  me(): Promise<OnlinePlayer> {
    return this.req('GET', '/profile/me');
  }

  completeMission(missionId: string, runId: string, durationMs: number): Promise<CompletionResult> {
    return this.req('POST', '/progress/missions/complete', { missionId, runId, durationMs });
  }

  leaderboard(boardId: string, limit = 10): Promise<{ rank: number; username: string; timeMs: number; createdAt: string }[]> {
    return this.req('GET', `/leaderboards/${encodeURIComponent(boardId)}?limit=${limit}`);
  }

  submitTime(boardId: string, runId: string, timeMs: number): Promise<{ rank: number; personalBest: number }> {
    return this.req('POST', `/leaderboards/${encodeURIComponent(boardId)}/entries`, { runId, timeMs });
  }
}

/** RFC 4122 v4 UUID (crypto.randomUUID where available). */
export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
