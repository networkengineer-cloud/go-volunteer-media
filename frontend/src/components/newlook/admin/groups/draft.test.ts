import { describe, expect, it } from 'vitest';
import type { Group } from '../../../../api/client';
import { changedIn, draftOf, formOf, isTheirs, rebase, wantedIn } from './draft';
import type { GroupDraft, GroupFormState } from './draft';

const server = (changes: Partial<GroupDraft> = {}): GroupDraft => ({ ...draftOf(), name: 'Cats', description: 'Old', ...changes });
const form = (draft: Partial<GroupDraft>, more: Partial<GroupFormState> = {}): GroupFormState =>
  ({ ...formOf(server() as Group), draft: server(draft), ...more });

describe('rebase', () => {
  it('takes over what changed elsewhere and keeps what was typed', () => {
    const next = rebase(form({ description: 'Mine' }), server({ scheduling_enabled: true }));
    expect(next.draft).toEqual(server({ description: 'Mine', scheduling_enabled: true }));
    expect(changedIn(next)).toEqual(['description']);
    expect(isTheirs(next, next.latest, 'description')).toBe(false);
  });

  it('remembers that someone else changed the same field, also when it is typed back', () => {
    const next = rebase(form({ description: 'Mine' }), server({ description: 'Theirs' }));
    expect(next.draft.description).toBe('Mine');
    expect(isTheirs(next, next.latest, 'description')).toBe(true);
    expect(isTheirs(rebase(next, server({ description: 'Theirs' })), next.latest, 'description')).toBe(true);
    const typedBack = { ...next, draft: server() };
    expect(changedIn(typedBack)).toEqual(['description']);
    expect(isTheirs(typedBack, typedBack.latest, 'description')).toBe(true);
  });

  it('settles an answer that got lost', () => {
    const lost = form({ description: 'Sent' }, { expected: { description: ['Old', 'Sent'] } });
    expect(changedIn(rebase(lost, server({ description: 'Sent' })))).toEqual([]);
    expect(changedIn(rebase(lost, server()))).toEqual(['description']);
    expect(rebase(lost, server()).expected).toEqual({});
    const theirs = rebase(lost, server({ description: 'Theirs' }));
    expect(isTheirs(theirs, theirs.latest, 'description')).toBe(true);
  });
});

it('leaves out what a switch hides, also when its answer got lost', () => {
  const hidden = wantedIn(form(
    { weekly_coverage_reminder_enabled: true, groupme_bot_id: 'typed' },
    { expected: { weekly_coverage_reminder_enabled: [true, false], groupme_bot_id: ['', 'typed'] } },
  ));
  expect(changedIn(hidden)).toEqual([]);
});
