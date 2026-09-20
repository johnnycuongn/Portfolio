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
import { emptyDraft } from '../src/app/career/_components/QuickAdd/draft';
import {
  coerceSources,
  suggestContext,
  suggestUserPrompt,
  SUGGEST_LIMITS,
} from '../src/app/career/_components/QuickAdd/suggest';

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

/* ------------------------------------------------------------ the draft context */

const goalDraft = () => ({
  ...emptyDraft('2026-09-20'),
  kind: 'goal' as const,
  title: 'Pass the AWS solutions architect exam',
  why: 'The team keeps waiting on me for infrastructure calls.',
  horizonType: 'quarterly' as const,
  horizonValue: '2026-Q4',
});

{
  const context = suggestContext(goalDraft());
  assert.ok(context, 'a titled goal is eligible');
  assert.equal(context.title, 'Pass the AWS solutions architect exam');
  assert.equal(context.horizon, 'Q4 2026', 'the horizon arrives as a label, not raw fields');
}

{
  // Only goals. A milestone already belongs to a goal that has a plan, and a task
  // is one line with nothing under it.
  for (const kind of ['win', 'milestone', 'task'] as const) {
    assert.equal(suggestContext({ ...goalDraft(), kind }), null, `${kind} is not eligible`);
  }
  assert.equal(suggestContext({ ...goalDraft(), title: '   ' }), null, 'an untitled goal is not');
}

{
  const prompt = suggestUserPrompt(suggestContext(goalDraft())!, 'avoid paid courses');
  assert.ok(prompt.includes('Pass the AWS solutions architect exam'));
  assert.ok(prompt.includes('The team keeps waiting'));
  assert.ok(prompt.includes('Q4 2026'));
  assert.ok(prompt.includes('avoid paid courses'), 'the steer note reaches the model');
}

/* ------------------------------------------------------------------- sources */

{
  const sources = coerceSources({
    sources: [
      { title: 'AWS exam guide', url: 'https://aws.amazon.com/certification/' },
      { title: 'A duplicate', url: 'https://aws.amazon.com/certification/' },
      // Everything below is dropped: a model that cites its own memory, or a
      // relative path, or a non-object, has not cited anything checkable.
      { title: 'From my training data', url: 'internal' },
      { title: 'No scheme', url: '/certification' },
      'https://example.com',
      null,
    ],
  });

  assert.equal(sources.length, 1, 'only real, de-duplicated http(s) urls survive');
  assert.deepEqual(sources[0], {
    title: 'AWS exam guide',
    url: 'https://aws.amazon.com/certification/',
  });
}

{
  assert.deepEqual(coerceSources(null), []);
  assert.deepEqual(coerceSources({ milestones: [] }), []);

  const many = coerceSources({
    sources: Array.from({ length: 40 }, (_, i) => ({ title: `S${i}`, url: `https://x.test/${i}` })),
  });
  assert.equal(many.length, SUGGEST_LIMITS.sources);

  // A source with no usable title falls back to its url rather than rendering blank.
  const untitled = coerceSources({ sources: [{ url: 'https://x.test/a' }] });
  assert.equal(untitled[0].title, 'https://x.test/a');
}

console.log('check-career-suggest: ok');
