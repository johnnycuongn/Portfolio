/**
 * Assertions over the desktop shell's pure configuration surface — `desktop/config.ts`.
 * No Electron, no filesystem, no child process: this project verifies pure logic with
 * tsx scripts rather than a test runner. Run via `npm run check`.
 *
 * Why this file exists at all. Everything `config.ts` decides happens before a single
 * pixel is drawn — which `.env.local` the packaged app believes in, what the child
 * server's environment looks like, what URL the window is pointed at. Get any of it
 * wrong and there is no stack trace and no error page: there is a window, and it is
 * blank, and the app has no idea anything went wrong. That is the worst outcome
 * available to a desktop app, and it is the one these assertions exist to prevent.
 *
 * The rest of the shell — spawning, health-polling, tray icons — is process and
 * network I/O against Electron, and this repo has no test runner and no mocking
 * library to fake either. So the design deliberately pushes every decision that can
 * be decided without I/O down into `config.ts`, and this script covers all of it.
 * What is left over is verified by launching the app.
 */

import assert from 'node:assert/strict';

import {
  buildServerArgs,
  buildServerEnv,
  parseEnvFile,
  resolveEnvFile,
  serverUrl,
} from '../desktop/config';

/* ------------------------------------------------------------- parseEnvFile */

{
  const parsed = parseEnvFile(
    [
      '# a comment',
      '',
      'PLAIN=value',
      'QUOTED="double quoted"',
      "SINGLE='single quoted'",
      'export EXPORTED=exported-value',
      'WITH_EQUALS=postgres://u:p@host/db?sslmode=require&channel_binding=require',
      'TRAILING=value # not a comment because it is quoted below',
      'HASHED=value  # trailing comment',
      'EMPTY=',
      'NO_NEWLINE_AT_EOF=last',
    ].join('\n'),
  );

  assert.equal(parsed.PLAIN, 'value');
  assert.equal(parsed.QUOTED, 'double quoted');
  assert.equal(parsed.SINGLE, 'single quoted');
  assert.equal(parsed.EXPORTED, 'exported-value');
  // The real .env.local has both `=` and `&` in DATABASE_URL. Splitting on every
  // `=` or treating `&` specially corrupts the connection string silently.
  assert.equal(
    parsed.WITH_EQUALS,
    'postgres://u:p@host/db?sslmode=require&channel_binding=require',
  );
  assert.equal(parsed.HASHED, 'value');
  assert.equal(parsed.EMPTY, '');
  assert.equal(parsed.NO_NEWLINE_AT_EOF, 'last');
  assert.equal('# a comment' in parsed, false);
}

{
  // CRLF must not leave a \r glued to every value.
  const parsed = parseEnvFile('A=one\r\nB=two\r\n');
  assert.equal(parsed.A, 'one');
  assert.equal(parsed.B, 'two');
}

{
  // Never throws, whatever it is handed.
  for (const junk of ['', '\n\n\n', 'no equals sign here', '=novalue', '   ']) {
    assert.doesNotThrow(() => parseEnvFile(junk));
  }
}

{
  // A `#` inside quotes is part of the value, not the start of a comment. Passwords
  // and generated secrets contain `#` often enough that getting this wrong produces
  // a truncated credential and an authentication failure three layers away.
  const parsed = parseEnvFile('PASSWORD="p#ssw0rd"\nURL=postgres://u:a#b@host/db\n');
  assert.equal(parsed.PASSWORD, 'p#ssw0rd');
  assert.equal(parsed.URL, 'postgres://u:a#b@host/db');
}

{
  // A `#` with no whitespace before it is not a comment marker either — the rule is
  // "whitespace then #", so that a value may legitimately contain a hash.
  const parsed = parseEnvFile('FRAGMENT=https://example.com/page#section\n');
  assert.equal(parsed.FRAGMENT, 'https://example.com/page#section');
}

{
  // Malformed lines are dropped rather than throwing or inventing a key. A dotenv
  // file edited by hand picks these up, and refusing to boot over one would be a
  // worse outcome than ignoring it.
  const parsed = parseEnvFile('no equals sign here\n=novalue\n   \nGOOD=kept\n');
  assert.deepEqual(Object.keys(parsed), ['GOOD']);
  assert.equal(parsed.GOOD, 'kept');
}

{
  // Whitespace around the key and outside an unquoted value is surplus formatting.
  const parsed = parseEnvFile('  SPACED  =   value   \n');
  assert.equal(parsed.SPACED, 'value');
}

/* ----------------------------------------------------------- resolveEnvFile */

const DB = 'DATABASE_URL=postgres://u:p@host/db\n';

{
  // Precedence: override wins outright.
  const result = resolveEnvFile(
    { override: '/o/.env', appSupport: '/a/.env', repo: '/r/.env' },
    (p) => (p === '/o/.env' || p === '/a/.env' ? DB : null),
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.path, '/o/.env');
}

{
  // A file that exists but has no DATABASE_URL is skipped, not accepted.
  const result = resolveEnvFile(
    { appSupport: '/a/.env', repo: '/r/.env' },
    (p) => (p === '/a/.env' ? 'GEMINI_AI_API_KEY=x\n' : DB),
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.path, '/r/.env');
}

{
  // An empty DATABASE_URL does not qualify either.
  const result = resolveEnvFile(
    { appSupport: '/a/.env', repo: '/r/.env' },
    (p) => (p === '/a/.env' ? 'DATABASE_URL=\n' : DB),
  );
  assert.equal(result.ok && result.path, '/r/.env');
}

{
  // Total failure lists every path tried, in order, for the dialog.
  const result = resolveEnvFile(
    { override: '/o/.env', appSupport: '/a/.env', repo: '/r/.env' },
    () => null,
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.ok === false && result.tried, ['/o/.env', '/a/.env', '/r/.env']);
}

{
  // Undefined candidates never appear in `tried`.
  const result = resolveEnvFile({ appSupport: '/a/.env' }, () => null);
  assert.deepEqual(result.ok === false && result.tried, ['/a/.env']);
}

{
  // The whole file comes back, not just DATABASE_URL — the child server needs the
  // API keys sitting beside it too.
  const result = resolveEnvFile(
    { appSupport: '/a/.env' },
    () => 'DATABASE_URL=postgres://u:p@host/db\nGEMINI_AI_API_KEY=abc\n',
  );
  assert.equal(result.ok && result.values.GEMINI_AI_API_KEY, 'abc');
}

{
  // `read` is the only I/O this module does, and it is injected. If it throws —
  // a permissions error on a path outside the sandbox, say — that is one dead
  // candidate, not a dead app: keep going down the list.
  const result = resolveEnvFile({ appSupport: '/a/.env', repo: '/r/.env' }, (p) => {
    if (p === '/a/.env') throw new Error('EACCES');
    return DB;
  });
  assert.equal(result.ok && result.path, '/r/.env');
}

/* --------------------------------------------------------------- serverUrl */

assert.equal(serverUrl(3210), 'http://127.0.0.1:3210');
assert.equal(serverUrl(3210, '/career/admin'), 'http://127.0.0.1:3210/career/admin');
assert.equal(serverUrl(3210, 'career/admin'), 'http://127.0.0.1:3210/career/admin');

/* --------------------------------------------------------- buildServerArgs */

assert.deepEqual(buildServerArgs('/app/.next/standalone/server.js'), [
  '/app/.next/standalone/server.js',
]);

/* ---------------------------------------------------------- buildServerEnv */

{
  // `NODE_ENV` is here only to satisfy the type. Next augments `NodeJS.ProcessEnv`
  // with a required `NODE_ENV`, so a literal of that type will not compile without
  // one — this script is typechecked by the root `tsc`, which sees that augmentation
  // even though `desktop/` itself is excluded from it.
  const base: NodeJS.ProcessEnv = {
    NODE_ENV: 'development',
    PATH: '/usr/bin',
    PORT: '3000',
    EXISTING: 'keep',
  };
  const secrets = { DATABASE_URL: 'postgres://x', EXISTING: 'overridden' };
  const env = buildServerEnv(base, secrets, 4321);

  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.DATABASE_URL, 'postgres://x');
  assert.equal(env.EXISTING, 'overridden', 'secrets win over inherited env');
  assert.equal(env.PORT, '4321', 'the chosen port wins over an inherited PORT');
  assert.equal(env.HOSTNAME, '127.0.0.1');
  assert.equal(env.ELECTRON_RUN_AS_NODE, '1');

  // Inputs are not mutated — main reuses process.env afterwards.
  assert.equal(base.PORT, '3000');
  assert.equal(base.EXISTING, 'keep');
  assert.equal(secrets.EXISTING, 'overridden');
}

{
  // A secrets file that names PORT, HOSTNAME or ELECTRON_RUN_AS_NODE does not get to
  // move the server out from under the window we are about to point at it.
  const env = buildServerEnv(
    { NODE_ENV: 'development' },
    { PORT: '3000', HOSTNAME: '0.0.0.0', ELECTRON_RUN_AS_NODE: '0' },
    4321,
  );
  assert.equal(env.PORT, '4321');
  assert.equal(env.HOSTNAME, '127.0.0.1');
  assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
}

console.log('check-desktop: ok');
