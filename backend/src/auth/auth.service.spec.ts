import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PlayersRepository } from '../players/players.repository';
import { PlayerRow } from '../players/player.model';
import { AuthService } from './auth.service';
import { PasswordService } from './password.service';

describe('PasswordService', () => {
  const passwords = new PasswordService();

  it('verifies the original password and rejects others', async () => {
    const hash = await passwords.hash('correct horse battery');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(hash).not.toContain('correct horse battery');
    await expect(passwords.verify('correct horse battery', hash)).resolves.toBe(true);
    await expect(passwords.verify('wrong password!!', hash)).resolves.toBe(false);
  });

  it('salts every hash', async () => {
    const [a, b] = await Promise.all([passwords.hash('same-password'), passwords.hash('same-password')]);
    expect(a).not.toEqual(b);
  });

  it('rejects malformed stored hashes instead of throwing', async () => {
    await expect(passwords.verify('anything', 'not-a-hash')).resolves.toBe(false);
    await expect(passwords.verify('anything', 'scrypt$x$y$z$abc$def')).resolves.toBe(false);
  });
});

describe('AuthService', () => {
  const jwt = new JwtService({ secret: 'test-secret-that-is-long-enough-1234567890' });
  const passwords = new PasswordService();
  let players: jest.Mocked<Pick<PlayersRepository, 'create' | 'findByUsername'>>;
  let auth: AuthService;

  const row = (overrides: Partial<PlayerRow> = {}): PlayerRow => ({
    id: '11111111-1111-4111-8111-111111111111',
    username: 'Kai_Moreno',
    password_hash: '',
    cash: '0',
    reputation: 0,
    xp: 0,
    created_at: new Date('2026-12-04T00:00:00Z'),
    ...overrides,
  });

  beforeEach(() => {
    players = { create: jest.fn(), findByUsername: jest.fn() };
    auth = new AuthService(players as unknown as PlayersRepository, passwords, jwt);
  });

  it('registers a player, stores only a hash, and returns a valid token', async () => {
    players.create.mockImplementation(async (username, hash) => row({ username, password_hash: hash }));
    const result = await auth.register('Kai_Moreno', 'supersecret');

    const storedHash = players.create.mock.calls[0][1];
    expect(storedHash).not.toContain('supersecret');
    expect(result.player).toEqual(expect.objectContaining({ username: 'Kai_Moreno', cash: 0, level: 1 }));
    expect(result.player).not.toHaveProperty('password_hash');
    const payload = await jwt.verifyAsync(result.accessToken);
    expect(payload.sub).toBe(row().id);
  });

  it('maps a duplicate username (unique violation) to 409', async () => {
    players.create.mockRejectedValue(Object.assign(new Error('duplicate key'), { code: '23505' }));
    await expect(auth.register('kai_moreno', 'supersecret')).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not swallow unrelated database errors', async () => {
    players.create.mockRejectedValue(new Error('connection refused'));
    await expect(auth.register('someone', 'supersecret')).rejects.toThrow('connection refused');
  });

  it('logs in with the right password', async () => {
    players.findByUsername.mockResolvedValue(row({ password_hash: await passwords.hash('supersecret') }));
    const result = await auth.login('KAI_MORENO', 'supersecret');
    expect(result.accessToken).toEqual(expect.any(String));
  });

  it('rejects a wrong password and an unknown user with the same 401', async () => {
    players.findByUsername.mockResolvedValueOnce(row({ password_hash: await passwords.hash('supersecret') }));
    const wrong = auth.login('Kai_Moreno', 'not-the-password');
    await expect(wrong).rejects.toBeInstanceOf(UnauthorizedException);

    players.findByUsername.mockResolvedValueOnce(null);
    const unknown = auth.login('nobody', 'supersecret');
    await expect(unknown).rejects.toThrow('Invalid username or password');
  });
});
