/**
 * Write an approved plan under a goal: milestones, then their tasks.
 *
 * Lifted out of the plan route so quick-add can write the same rows the same way.
 * Two code paths inserting into these two tables with their own sort-order rules
 * is the bug this prevents — the second one always drifts.
 *
 * The driver is neon-http, which has no interactive transactions, so ids are
 * minted here and both inserts go as one `db.batch`. Nothing is read back.
 */

import { desc, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { v4 as uuid } from 'uuid';

import { db } from '@/lib/db';
import { milestones, tasks } from '@/lib/db/schema';
import type { GeneratedPlan } from '@/app/career/_components/GoalDetail/plan';

export async function writePlan(
  goalId: string,
  competencyId: string,
  plan: GeneratedPlan,
): Promise<{ milestones: number; tasks: number }> {
  const [last] = await db
    .select({ sortOrder: milestones.sortOrder })
    .from(milestones)
    .where(eq(milestones.goalId, goalId))
    .orderBy(desc(milestones.sortOrder))
    .limit(1);

  let sortOrder = (last?.sortOrder ?? -1) + 1;

  const milestoneRows: (typeof milestones.$inferInsert)[] = [];
  const taskRows: (typeof tasks.$inferInsert)[] = [];

  for (const milestone of plan.milestones) {
    const milestoneId = uuid();
    milestoneRows.push({
      id: milestoneId,
      goalId,
      title: milestone.title,
      sortOrder: sortOrder++,
      status: 'todo',
      // Inherited from the goal, exactly as the hand-written add form does it.
      competencyId,
      evidenceUrl: null,
      evidenceNote: null,
      targetDate: null,
    });

    for (const task of milestone.tasks) {
      taskRows.push({
        id: uuid(),
        goalId,
        milestoneId,
        title: task.title,
        status: 'todo',
        effort: task.effort,
        startedOn: null,
        completedAt: null,
      });
    }
  }

  if (milestoneRows.length === 0) return { milestones: 0, tasks: 0 };

  if (taskRows.length > 0) {
    await db.batch([
      db.insert(milestones).values(milestoneRows),
      db.insert(tasks).values(taskRows),
    ]);
  } else {
    // Every milestone came back with no tasks. One statement is already atomic.
    await db.insert(milestones).values(milestoneRows);
  }

  revalidatePath('/career', 'layout');
  return { milestones: milestoneRows.length, tasks: taskRows.length };
}
