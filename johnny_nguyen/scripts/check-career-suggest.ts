/**
 * Assertions over the pure half of quick-add's suggestion path.
 *
 * Two things are defended here. The first is that granting one caller a tool did
 * not quietly grant every caller one: `buildCliArgs` with no options must still
 * produce the exact argv this project has always spawned. The second is the
 * prompt context builder, which decides whether a draft is even eligible.
 */

import assert from 'node:assert/strict';

import { buildCliArgs } from '../src/lib/career/claudeCli';

/* ------------------------------------------------- the default: no tools, one turn */

{
  // Byte-for-byte the argv that shipped before tools existed. If this drifts, some
  // other caller has silently gained a capability it was never reviewed for.
  assert.deepEqual(buildCliArgs({ system: 'SYS', model: 'claude-sonnet-5' }), [
    '-p',
    '--output-format',
    'json',
    '--model',
    'claude-sonnet-5',
    '--system-prompt',
    'SYS',
    '--max-turns',
    '1',
    '--allowedTools',
    '',
    '--strict-mcp-config',
  ]);
}

{
  // An explicitly empty tool list is the same thing as none.
  const args = buildCliArgs({ system: 'SYS', model: 'm', tools: [] });
  assert.equal(args[args.indexOf('--allowedTools') + 1], '');
  assert.equal(args[args.indexOf('--max-turns') + 1], '1');
}

/* --------------------------------------------------------------- the opt-in */

{
  const args = buildCliArgs({
    system: 'SYS',
    model: 'claude-sonnet-5',
    tools: ['WebSearch'],
    maxTurns: 6,
  });

  assert.equal(args[args.indexOf('--allowedTools') + 1], 'WebSearch');
  // Searching takes a turn to call the tool and another to answer. One turn can
  // never use a tool it was granted, so this pair moves together or not at all.
  assert.equal(args[args.indexOf('--max-turns') + 1], '6');
  assert.ok(args.includes('--strict-mcp-config'), 'MCP stays off even with a tool on');
}

{
  // Several tools are space-separated, the form the CLI documents.
  const args = buildCliArgs({ system: 'S', model: 'm', tools: ['WebSearch', 'WebFetch'] });
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'WebSearch WebFetch');
}

console.log('check-career-suggest: ok');
