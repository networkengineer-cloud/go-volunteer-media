import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSessionDraft, removeOwnerlessSessionDrafts, saveSessionDraft, sessionDraftKey } from './sessionDraft';

const draft = {
  sessionGoal: '', sessionOutcome: '', behaviorNotes: '', medicalNotes: 'limping', sessionRating: 0,
  otherNotes: '', sessionDate: '', sessionStartTime: '', sessionEndTime: '', savedAt: '',
};

describe('session drafts', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('saves nothing when the owner is unknown', () => {
    for (const owner of [undefined, null, '']) {
      expect(saveSessionDraft(sessionDraftKey(owner, 5), draft)).toBe(false);
    }
    expect(localStorage.length).toBe(0);
  });

  it('removes only drafts saved without an owner', () => {
    const key = sessionDraftKey('ann', 5);
    saveSessionDraft(key, draft);
    localStorage.setItem('session_draft_5', '{}');
    localStorage.setItem('session_draft_12', '{}');
    localStorage.setItem('token', 'abc');

    removeOwnerlessSessionDrafts();

    expect(localStorage.length).toBe(2);
    expect(localStorage.getItem('token')).toBe('abc');
    expect(loadSessionDraft(key)).toEqual(draft);
  });

  it('copes with a damaged draft and with storage that is full', () => {
    const key = sessionDraftKey('ann', 5)!;
    localStorage.setItem(key, '{oops');
    expect(loadSessionDraft(key)).toBeNull();
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full'); });
    expect(saveSessionDraft(key, draft)).toBe(false);
  });
});
