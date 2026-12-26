import { describe, expect, it } from 'vitest';
import { resolveGroupView } from './groupView';

const everything = { group: { has_protocols: true, scheduling_enabled: true }, isMember: true, newLook: true };

describe('resolveGroupView', () => {
  it.each(['activity', 'animals', 'protocols', 'members', 'documents', 'schedule', 'more'])('opens ?view=%s', (view) => {
    expect(resolveGroupView(view, everything)).toBe(view);
  });

  it('is Home without a view, or with one that does not exist', () => {
    expect(resolveGroupView(null, everything)).toBe('activity');
    expect(resolveGroupView('nonsense', everything)).toBe('activity');
  });

  it('is Home when the group or the person does not have the tab', () => {
    const without = { ...everything, group: { has_protocols: false, scheduling_enabled: false } };
    expect(resolveGroupView('protocols', without)).toBe('activity');
    expect(resolveGroupView('schedule', without)).toBe('activity');
    for (const view of ['members', 'documents', 'schedule']) {
      expect(resolveGroupView(view, { ...everything, isMember: false })).toBe('activity');
    }
    expect(resolveGroupView('more', { ...everything, newLook: false })).toBe('activity');
  });

  it('keeps the tab while the group is still loading', () => {
    expect(resolveGroupView('schedule', { ...everything, group: null })).toBe('schedule');
    expect(resolveGroupView('protocols', { ...everything, group: null })).toBe('protocols');
  });
});
