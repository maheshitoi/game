import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import WebSocket from 'ws';
import { parseClientMsg, type ServerMsg } from '../shared/net/protocol';
import { startServer, type RunningServer } from '../netserver/server';

describe('protocol validation', () => {
  it('accepts and clamps valid inputs', () => {
    expect(parseClientMsg(JSON.stringify({ t: 'input', seq: 3, th: 5, br: -1, st: 9, hb: true, ni: 'yes' }))).toEqual({
      t: 'input', seq: 3, th: 1, br: 0, st: 1, hb: true, ni: false,
    });
  });
  it('rejects malformed, oversized and unknown messages', () => {
    expect(parseClientMsg('not json')).toBeNull();
    expect(parseClientMsg('[]')).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'teleport', x: 1 }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'input', seq: 1, th: 'NaN', br: 0, st: 0 }))).toBeNull();
    expect(parseClientMsg('x'.repeat(600))).toBeNull();
    expect(parseClientMsg(42)).toBeNull();
  });
  it('sanitises hello names and tokens', () => {
    expect(parseClientMsg(JSON.stringify({ t: 'hello', name: '<script>alert(1)</script>Rio', token: '../../etc' }))).toEqual({ t: 'hello', name: 'scriptalert1scriptRio'.slice(0, 16), token: undefined });
  });
});

type Client = { ws: WebSocket; msgs: ServerMsg[]; next: (pred: (m: ServerMsg) => boolean, ms?: number) => Promise<ServerMsg> };

function client(port: number): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const msgs: ServerMsg[] = [];
    const waiters: { pred: (m: ServerMsg) => boolean; res: (m: ServerMsg) => void }[] = [];
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as ServerMsg;
      msgs.push(m);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(m)) {
          waiters[i].res(m);
          waiters.splice(i, 1);
        }
      }
    });
    ws.on('open', () =>
      resolve({
        ws, msgs,
        next: (pred, ms = 4000) =>
          new Promise((res, rej) => {
            const found = msgs.find(pred);
            if (found) return res(found);
            waiters.push({ pred, res });
            setTimeout(() => rej(new Error('timeout waiting for message')), ms);
          }),
      }),
    );
    ws.on('error', reject);
  });
}

describe('authoritative netserver (2-player test)', () => {
  let server: RunningServer;
  beforeAll(async () => {
    server = await startServer(0);
  });
  afterAll(async () => {
    await server.close();
  });

  it('runs a two-player session: join, drive, third player rejected, reconnect', async () => {
    const a = await client(server.port);
    a.ws.send(JSON.stringify({ t: 'hello', name: 'Alpha' }));
    const wa = (await a.next((m) => m.t === 'welcome')) as Extract<ServerMsg, { t: 'welcome' }>;
    const b = await client(server.port);
    b.ws.send(JSON.stringify({ t: 'hello', name: 'Bravo' }));
    await b.next((m) => m.t === 'welcome');

    // third player is rejected
    const c = await client(server.port);
    c.ws.send(JSON.stringify({ t: 'hello', name: 'Charlie' }));
    expect((await c.next((m) => m.t === 'full')).t).toBe('full');

    // player A drives forward for ~1.5 s; server moves A's car, not B's
    const startA = server.slots().find((s) => s.id === wa.id)!.pos;
    const startB = server.slots().find((s) => s.id !== wa.id)!.pos;
    for (let i = 0; i < 90; i++) {
      a.ws.send(JSON.stringify({ t: 'input', seq: i, th: 1, br: 0, st: 0, hb: false, ni: false }));
      await new Promise((r) => setTimeout(r, 16));
    }
    const endA = server.slots().find((s) => s.id === wa.id)!.pos;
    const endB = server.slots().find((s) => s.id !== wa.id)!.pos;
    expect(endA.z - startA.z).toBeGreaterThan(5);
    expect(Math.hypot(endB.x - startB.x, endB.z - startB.z)).toBeLessThan(0.5);

    // snapshots include both cars
    const snap = (await a.next((m) => m.t === 'snap' && m.cars.length === 2)) as Extract<ServerMsg, { t: 'snap' }>;
    expect(snap.cars.map((x) => x.name).sort()).toEqual(['Alpha', 'Bravo']);

    // A disconnects and reclaims the same car with its token
    a.ws.close();
    await new Promise((r) => setTimeout(r, 200));
    expect(server.slots().find((s) => s.id === wa.id)!.connected).toBe(false);
    const a2 = await client(server.port);
    a2.ws.send(JSON.stringify({ t: 'hello', name: 'Alpha', token: wa.token }));
    const re = (await a2.next((m) => m.t === 'welcome')) as Extract<ServerMsg, { t: 'welcome' }>;
    expect(re.reconnected).toBe(true);
    expect(re.id).toBe(wa.id);

    for (const x of [a2, b, c]) x.ws.close();
  }, 20000);

  it('ignores out-of-order (replayed) inputs', async () => {
    const fresh = await startServer(0);
    const srv = fresh;
    const a = await client(srv.port);
    a.ws.send(JSON.stringify({ t: 'hello', name: 'Replay' }));
    const w = (await a.next((m) => m.t === 'welcome')) as Extract<ServerMsg, { t: 'welcome' }>;
    a.ws.send(JSON.stringify({ t: 'input', seq: 100, th: 0, br: 0, st: 0, hb: false, ni: false }));
    await new Promise((r) => setTimeout(r, 50));
    const start = srv.slots().find((s) => s.id === w.id)!.pos;
    for (let i = 0; i < 40; i++) {
      a.ws.send(JSON.stringify({ t: 'input', seq: 50 + i, th: 1, br: 0, st: 0, hb: false, ni: false })); // old seq -> dropped
      await new Promise((r) => setTimeout(r, 16));
    }
    const end = srv.slots().find((s) => s.id === w.id)!.pos;
    expect(Math.hypot(end.x - start.x, end.z - start.z)).toBeLessThan(0.5);
    a.ws.close();
    await fresh.close();
  }, 10000);
});
