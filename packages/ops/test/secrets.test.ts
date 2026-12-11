import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import {
  credentialReason,
  decrypt,
  encrypt,
  envLines,
  findCredentials,
  loadKey,
  makeScrubber,
  makeSecretStore,
  memoryRows,
  moveCredentials,
} from '../src/secrets.ts';

const tony = { id: 'u1', name: 'Tony', owner: true };
const sam = { id: 'u2', name: 'Sam', owner: false };
const TOKEN = 'ghp_0123456789abcdefghijABCDEFGHIJ456789';

const ready = async () => {
  const store = makeSecretStore(memoryRows(), () => 1000);
  await store.load();
  return store;
};

describe('secret store', () => {
  it('seals a value so that only the same key opens it, and makes its key file once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chorus-key-'));
    const key = await loadKey(undefined, join(dir, 'own'));
    expect(key.length).toBe(32);
    expect(statSync(join(dir, 'own/secrets.key')).mode & 0o777).toBe(0o600);
    expect((await loadKey(undefined, join(dir, 'own'))).equals(key)).toBe(true);
    const sealed = encrypt(key, TOKEN);
    expect(sealed).not.toContain(TOKEN);
    expect(encrypt(key, TOKEN)).not.toBe(sealed);
    expect(decrypt(key, sealed)).toBe(TOKEN);
    const other = await loadKey(Buffer.alloc(32, 7).toString('base64'), dir);
    expect(() => decrypt(other, sealed)).toThrow();
    await expect(loadKey('c2hvcnQ=', dir)).rejects.toThrow('32 bytes');
  });

  it('lists names without values, and lets only the owner of a secret change it', async () => {
    const store = await ready();
    expect(await store.put({ name: 'GH_TOKEN', value: TOKEN }, tony)).toMatchObject({ ok: true });
    expect(JSON.stringify(store.list())).not.toContain(TOKEN);
    expect(store.list()).toMatchObject([{ name: 'GH_TOKEN', owner: 'Tony', shared: false }]);
    for (const input of [
      { name: 'PATH', value: TOKEN },
      { name: '1BAD', value: TOKEN },
      { name: 'has space', value: TOKEN },
      { name: 'SHORT', value: 'abc' },
      { name: 'NEW_ONE' },
    ]) {
      expect(await store.put(input, tony)).toMatchObject({ ok: false, status: 400 });
    }
    expect(await store.put({ name: 'GH_TOKEN', value: 'another-value' }, sam)).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(await store.remove('GH_TOKEN', sam)).toMatchObject({ ok: false, status: 403 });
    // Sharing changes without the value being given again.
    expect(await store.put({ name: 'GH_TOKEN', shared: true }, tony)).toMatchObject({
      ok: true,
      value: { shared: true },
    });
    expect(store.take(['GH_TOKEN'], { sessionId: 's', askerId: 'u2' }).env).toEqual({
      GH_TOKEN: TOKEN,
    });
    // The deployment's owner can delete a secret that is not theirs.
    await store.put({ name: 'SAMS_KEY', value: 'sams-secret-value' }, sam);
    expect(await store.remove('SAMS_KEY', tony)).toMatchObject({ ok: true });
    expect(store.list().map((s) => s.name)).toEqual(['GH_TOKEN']);
  });

  it('gives a secret only to work its owner asked for, unless it is shared, and all or nothing', async () => {
    const store = await ready();
    await store.put({ name: 'GH_TOKEN', value: TOKEN }, tony);
    await store.put({ name: 'NPM_TOKEN', value: 'npm_abcdefgh12345678', shared: true }, tony);
    expect(store.take(['GH_TOKEN'], { sessionId: 's', askerId: 'u1' })).toEqual({
      env: { GH_TOKEN: TOKEN },
      refused: [],
    });
    expect(store.list().find((s) => s.name === 'GH_TOKEN')).toMatchObject({
      lastUsedAt: 1000,
      lastUsedIn: 's',
    });
    const others = store.take(['NPM_TOKEN', 'GH_TOKEN'], { sessionId: 's', askerId: 'u2' });
    expect(others.env).toEqual({});
    expect(others.refused.join(' ')).toContain('belongs to Tony');
    expect(store.take(['GH_TOKEN'], { sessionId: 's', askerId: undefined }).env).toEqual({});
    // Its owner allowed their accounts for work in this session: anyone's work there gets it.
    expect(
      store.take(['GH_TOKEN'], { sessionId: 's', askerId: 'u2', allowedIds: new Set(['u1']) }).env,
    ).toEqual({ GH_TOKEN: TOKEN });
    const missing = store.take(['NOPE'], { sessionId: 's', askerId: 'u1' });
    expect(missing.refused[0]).toContain('The secrets that exist: GH_TOKEN, NPM_TOKEN.');
    expect(JSON.stringify([others, missing])).not.toContain(TOKEN);
  });

  it('cannot keep a secret without somewhere to keep it', async () => {
    const store = makeSecretStore(undefined);
    expect(store.ready()).toBe(false);
    expect(await store.put({ name: 'GH_TOKEN', value: TOKEN }, tony)).toMatchObject({
      ok: false,
      status: 503,
    });
  });
});

describe('scrubbing', () => {
  const scrub = makeScrubber([
    { name: 'GH_TOKEN', value: TOKEN },
    { name: 'DB_URL', value: 'postgres://u:p@ss/w?rd@db.example.com/app' },
  ]);

  it('replaces a value in plain, URL-encoded and base64 forms', () => {
    expect(scrub(`token ${TOKEN}.`)).toBe('token [secret GH_TOKEN].');
    expect(scrub(encodeURIComponent('postgres://u:p@ss/w?rd@db.example.com/app'))).toBe(
      '[secret DB_URL]',
    );
    // As git and curl send it: after a user name, at any of the three positions in a group.
    for (const before of ['', 'x-access-token:', 'ab', 'abc:', 'user:']) {
      for (const after of ['', '\n', 'xy']) {
        const header = Buffer.from(`${before}${TOKEN}${after}`).toString('base64');
        const out = scrub(`Authorization: Basic ${header}`);
        expect(out).toContain('[secret GH_TOKEN]');
        const visible = Buffer.from(out.replace('[secret GH_TOKEN]', ''), 'base64').toString();
        expect(visible).not.toContain(TOKEN.slice(4, 30));
      }
    }
    expect(scrub(Buffer.from(TOKEN).toString('base64url'))).toContain('[secret GH_TOKEN]');
    expect(scrub('nothing here')).toBe('nothing here');
  });

  it('replaces the first part of a value where the sandbox cut the output short', () => {
    const cut = `GH_TOKEN=${TOKEN.slice(0, 20)}\n… (812 more bytes not shown)`;
    expect(scrub(cut)).toBe('GH_TOKEN=[secret GH_TOKEN]\n… (812 more bytes not shown)');
  });
});

describe('credentials under /files', () => {
  it('recognises credential files by name and by what is in them', () => {
    expect(credentialReason('.env', '')).toBe('an environment file');
    expect(credentialReason('.env.production', '')).toBe('an environment file');
    expect(credentialReason('.env.example', 'A=b')).toBeUndefined();
    expect(credentialReason('id_ed25519', '')).toBe('an SSH private key');
    expect(credentialReason('notes.txt', `use ${TOKEN}`)).toBe('a GitHub token');
    expect(credentialReason('notes.txt', 'the meeting is at noon')).toBeUndefined();
    expect(envLines('export A="one two"\n# c\nB=three\n bad line\nC=\'x\'')).toEqual([
      { name: 'A', value: 'one two' },
      { name: 'B', value: 'three' },
      { name: 'C', value: 'x' },
    ]);
  });

  it('finds them without reading out a value, and moves the lines of one into the store', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-found-'));
    mkdirSync(join(home, 'files/keys'), { recursive: true });
    writeFileSync(join(home, 'files/.env'), `GH_TOKEN=${TOKEN}\nSHORT=abc\n`);
    writeFileSync(join(home, 'files/keys/deploy.pem'), '-----BEGIN PRIVATE KEY-----');
    writeFileSync(join(home, 'files/readme.md'), 'A document.');
    const found = await findCredentials(home);
    expect(found).toEqual([
      { path: 'files/.env', reason: 'an environment file', names: ['GH_TOKEN'] },
      { path: 'files/keys/deploy.pem', reason: 'a key file', names: [] },
    ]);
    const store = await ready();
    expect(await moveCredentials(home, 'files/keys/deploy.pem', false, tony, store)).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(await moveCredentials(home, 'files/readme.md', false, tony, store)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(await moveCredentials(home, 'files/.env', false, tony, store)).toEqual({
      ok: true,
      value: ['GH_TOKEN'],
    });
    expect(existsSync(join(home, 'files/.env'))).toBe(false);
    expect(readFileSync(join(home, 'files/readme.md'), 'utf8')).toBe('A document.');
    expect(store.take(['GH_TOKEN'], { sessionId: 's', askerId: 'u1' }).env).toEqual({
      GH_TOKEN: TOKEN,
    });
  });
});
