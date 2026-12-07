/** The story campaign in play order. Finishing one mission unlocks and offers the next. */
import type { MissionDef } from '../MissionTypes';
import { MIDNIGHT_ESCAPE } from './midnightEscape';
import { HEAT_SIGNATURE, SAINTS_TOLL, STATIC_LINE } from './chapterTwo';

export const STORY: readonly MissionDef[] = [MIDNIGHT_ESCAPE, HEAT_SIGNATURE, SAINTS_TOLL, STATIC_LINE];

export function missionById(id: string): MissionDef | undefined {
  return STORY.find((m) => m.id === id);
}

/** Index of the first story mission not yet completed, or STORY.length when the story is done. */
export function nextStoryIndex(completed: (id: string) => boolean): number {
  const i = STORY.findIndex((m) => !completed(m.id));
  return i < 0 ? STORY.length : i;
}

/** A mission is playable when every mission before it has been completed. */
export function isUnlocked(index: number, completed: (id: string) => boolean): boolean {
  return STORY.slice(0, index).every((m) => completed(m.id));
}
