/**
 * Assertions over the generated plan's pure logic — `GoalDetail/plan.ts`.
 * No database, no model, no framework: this project verifies pure logic with tsx
 * scripts rather than a test runner. Run via `npm run check`.
 *
 * What is actually being defended here is a trust boundary. `coercePlan` runs twice
 * — once over whatever the model returned, once over the plan the browser sends
 * back after a human has edited it — and on the second pass it is the only thing
 * standing between a crafted request and the milestone table. So the cases below
 * lean on the malformed and the hostile rather than the happy path.
 */

import assert from 'node:assert/strict';

import {
  coercePlan,
  countSelected,
  isEmptyPlan,
  normaliseNote,
  PLAN_LIMITS,
  selectedPlan,
  toReview,
  type ReviewMilestone,
} from '../src/app/career/_components/GoalDetail/plan';

/* ------------------------------------------------------------------- helpers */

let counter = 0;
const ids = () => `id-${counter++}`;

const titles = (review: readonly ReviewMilestone[]) => review.map((m) => m.title);

/* ------------------------------------------------------------ coercion: shape */

{
  // The ordinary case, and the shape the prompt asks for.
  const plan = coercePlan({
    milestones: [
      { title: 'Ship the API to staging', tasks: [{ title: 'Wire the data layer', effort: 'L' }] },
      { title: 'Get it reviewed', tasks: [] },
    ],
  });

  assert.equal(plan.milestones.length, 2);
  assert.equal(plan.milestones[0].title, 'Ship the API to staging');
  assert.equal(plan.milestones[0].tasks[0].effort, 'L');
  assert.deepEqual(plan.milestones[1].tasks, []);
  assert.equal(isEmptyPlan(plan), false);
}

{
  // A bare array is accepted, because a model asked for a list of milestones
  // sometimes returns a list rather than an object wrapping one.
  const plan = coercePlan([{ title: 'Read the spec', tasks: [] }]);
  assert.equal(plan.milestones.length, 1);
  assert.equal(plan.milestones[0].title, 'Read the spec');
}

{
  // A bare string task is accepted and defaults to M.
  const plan = coercePlan({ milestones: [{ title: 'A', tasks: ['Do the thing'] }] });
  assert.deepEqual(plan.milestones[0].tasks, [{ title: 'Do the thing', effort: 'M' }]);
}

/* -------------------------------------------------------- coercion: rubbish in */

{
  // Every one of these is an empty plan rather than a throw. The panel knows how
  // to show an empty plan; it does not know how to show an exception.
  for (const rubbish of [null, undefined, 42, 'milestones', true, {}, [], { milestones: 'no' }]) {
    const plan = coercePlan(rubbish);
    assert.deepEqual(plan.milestones, [], `expected empty plan for ${JSON.stringify(rubbish)}`);
    assert.equal(isEmptyPlan(plan), true);
  }
}

{
  // A milestone with no usable title is dropped, and its tasks go with it —
  // they were written to belong under a checkpoint that is not being created.
  const plan = coercePlan({
    milestones: [
      { title: '   ', tasks: [{ title: 'Orphan' }] },
      { title: 'Real one', tasks: [{ title: 'Kept' }] },
      { tasks: [{ title: 'Also orphaned' }] },
      'not an object',
      null,
    ],
  });
  assert.deepEqual(titles(toReview(plan, ids)), ['Real one']);
  assert.equal(plan.milestones[0].tasks.length, 1);
}

{
  // Untitled tasks are dropped; the milestone survives them.
  const plan = coercePlan({
    milestones: [{ title: 'Kept', tasks: [{ title: '' }, { effort: 'S' }, { title: 'Good' }] }],
  });
  assert.deepEqual(plan.milestones[0].tasks, [{ title: 'Good', effort: 'M' }]);
}

{
  // An invalid effort falls back to M rather than reaching the DB's CHECK.
  const plan = coercePlan({
    milestones: [{ title: 'A', tasks: [{ title: 'T', effort: 'XL' }, { title: 'U', effort: 7 }] }],
  });
  assert.deepEqual(
    plan.milestones[0].tasks.map((t) => t.effort),
    ['M', 'M'],
  );
}

/* --------------------------------------------------------- coercion: cleaning */

{
  // List numbering and bullets are stripped: the tree carries order in
  // `sort_order`, so a number in the text duplicates what the row already knows.
  const plan = coercePlan({
    milestones: [
      { title: '1. First thing', tasks: [{ title: '- A task' }, { title: '2) Another' }] },
      { title: '• Second thing', tasks: [] },
    ],
  });
  assert.deepEqual(titles(toReview(plan, ids)), ['First thing', 'Second thing']);
  assert.deepEqual(
    plan.milestones[0].tasks.map((t) => t.title),
    ['A task', 'Another'],
  );
}

{
  // Whitespace collapses: a title wrapped over two lines is one title.
  const plan = coercePlan({ milestones: [{ title: '  Ship\n  the   thing  ', tasks: [] }] });
  assert.equal(plan.milestones[0].title, 'Ship the thing');
}

{
  // Case-insensitive de-duplication. Two identical rows in the panel would be two
  // checkboxes with no way to tell which is which.
  const plan = coercePlan({
    milestones: [{ title: 'Ship it' }, { title: 'SHIP IT' }, { title: 'ship it' }],
  });
  assert.equal(plan.milestones.length, 1);
}

/* ----------------------------------------------------------- coercion: limits */

{
  // The caps hold, whatever arrives. This is the case that matters on the commit
  // path: without it, one crafted request is one unbounded INSERT.
  const plan = coercePlan({
    milestones: Array.from({ length: 50 }, (_, i) => ({
      title: `Milestone ${i}`,
      tasks: Array.from({ length: 50 }, (_, j) => ({ title: `Task ${i}-${j}` })),
    })),
  });

  assert.equal(plan.milestones.length, PLAN_LIMITS.milestones);
  for (const milestone of plan.milestones) {
    assert.equal(milestone.tasks.length, PLAN_LIMITS.tasksPerMilestone);
  }
}

{
  // Titles are cut to what the milestone and task routes accept, so a plan this
  // module passes cannot fail those routes' own length check.
  const long = 'x'.repeat(5000);
  const plan = coercePlan({ milestones: [{ title: long, tasks: [{ title: long }] }] });
  assert.equal(plan.milestones[0].title.length, PLAN_LIMITS.titleMax);
  assert.equal(plan.milestones[0].tasks[0].title.length, PLAN_LIMITS.titleMax);
}

/* -------------------------------------------------------------- review state */

{
  const plan = coercePlan({
    milestones: [
      { title: 'One', tasks: [{ title: 'A' }, { title: 'B' }] },
      { title: 'Two', tasks: [{ title: 'C' }] },
    ],
  });
  const review = toReview(plan, ids);

  // Everything arrives ticked: the common case is keeping most of a plan.
  assert.equal(review.every((m) => m.included && m.tasks.every((t) => t.included)), true);
  assert.deepEqual(countSelected(review), { milestones: 2, tasks: 3 });

  // Ids are unique, which is what the panel keys rows and labels checkboxes on.
  const all = review.flatMap((m) => [m.id, ...m.tasks.map((t) => t.id)]);
  assert.equal(new Set(all).size, all.length);
}

{
  const review = toReview(
    coercePlan({
      milestones: [
        { title: 'One', tasks: [{ title: 'A' }, { title: 'B' }] },
        { title: 'Two', tasks: [{ title: 'C' }] },
      ],
    }),
    ids,
  );

  // Unticking a milestone takes its tasks with it, whatever their own boxes say.
  // The panel greys them to promise exactly this.
  const off = review.map((m) => (m.title === 'One' ? { ...m, included: false } : m));
  assert.deepEqual(countSelected(off), { milestones: 1, tasks: 1 });
  assert.deepEqual(selectedPlan(off).milestones.map((m) => m.title), ['Two']);

  // Unticking one task leaves its milestone alone.
  const oneTaskOff = review.map((m) =>
    m.title === 'One'
      ? { ...m, tasks: m.tasks.map((t, i) => (i === 0 ? { ...t, included: false } : t)) }
      : m,
  );
  assert.deepEqual(countSelected(oneTaskOff), { milestones: 2, tasks: 2 });
}

{
  // A title edited down to nothing drops the row rather than writing a blank one.
  const review = toReview(coercePlan({ milestones: [{ title: 'One', tasks: [{ title: 'A' }] }] }), ids);
  const blanked = review.map((m) => ({ ...m, title: '   ' }));
  assert.deepEqual(selectedPlan(blanked).milestones, []);
  assert.deepEqual(countSelected(blanked), { milestones: 0, tasks: 0 });

  const blankTask = review.map((m) => ({
    ...m,
    tasks: m.tasks.map((t) => ({ ...t, title: '' })),
  }));
  assert.deepEqual(countSelected(blankTask), { milestones: 1, tasks: 0 });
}

{
  // Nothing ticked is a plan the route refuses, and the panel's button is
  // disabled on the same count.
  const review = toReview(coercePlan({ milestones: [{ title: 'One', tasks: [] }] }), ids);
  const none = review.map((m) => ({ ...m, included: false }));
  assert.equal(isEmptyPlan(selectedPlan(none)), true);
}

{
  // The round trip: whatever the panel selects must survive the commit path's
  // second coercion unchanged, or what you approved is not what gets written.
  const review = toReview(
    coercePlan({
      milestones: [
        { title: 'Ship the API', tasks: [{ title: 'Wire it up', effort: 'L' }] },
        { title: 'Get it reviewed', tasks: [{ title: 'Book a session', effort: 'S' }] },
      ],
    }),
    ids,
  );
  const selected = selectedPlan(review);
  assert.deepEqual(coercePlan(selected), selected);
}

/* ------------------------------------------------------------------ the note */

{
  // The steer note has no length cap. This is the assertion that says so: the
  // field used to stop at 400 characters and the route used to cut there too,
  // which quietly removed the half of the instruction saying what to leave out.
  const long = 'x'.repeat(5000);
  assert.equal(normaliseNote(long).length, 5000);
}

{
  // Line breaks survive, because a long steer is usually a list.
  const note = 'Focus on:\n  - the migration\n  - the rollback\n\nLeave out hiring.';
  assert.equal(normaliseNote(note), note);
}

{
  // Tidying, all of it lossless: CRLF, trailing spaces, runs of blank lines, ends.
  assert.equal(normaliseNote('  one\r\n\r\n\r\n\r\ntwo   \n  '), 'one\n\ntwo');
  assert.equal(normaliseNote('   '), '');
  // A single line is left exactly as it was, spaces between words included.
  assert.equal(normaliseNote('keep  the  double  spaces'), 'keep  the  double  spaces');
}

console.log('check-career-plan: ok');
