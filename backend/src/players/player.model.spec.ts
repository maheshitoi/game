import { levelForXp, toPlayerDto } from './player.model';

describe('player model', () => {
  it.each([
    [0, 1],
    [99, 1],
    [100, 2],
    [399, 2],
    [400, 3],
    [900, 4],
  ])('xp %i -> level %i', (xp, level) => {
    expect(levelForXp(xp)).toBe(level);
  });

  it('converts bigint cash strings to numbers and hides the password hash', () => {
    const dto = toPlayerDto({
      id: 'id',
      username: 'kai',
      password_hash: 'secret',
      cash: '2500',
      reputation: 150,
      xp: 400,
      created_at: new Date('2026-12-04T00:00:00Z'),
    });
    expect(dto).toEqual({ id: 'id', username: 'kai', cash: 2500, reputation: 150, xp: 400, level: 3, createdAt: '2026-12-04T00:00:00.000Z' });
    expect(dto).not.toHaveProperty('password_hash');
  });
});
