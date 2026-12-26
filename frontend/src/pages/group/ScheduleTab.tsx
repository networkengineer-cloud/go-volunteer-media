import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { scheduleApi, groupsApi } from '../../api/client';
import type { GroupMember, PendingScheduleChange, ScheduleSlot, ScheduleCadence } from '../../api/client';
import { useToast } from '../../hooks/useToast';
import { useShelterTimeZone } from '../../hooks/useShelterTimeZone';
import { todayInZone } from '../../utils/shelterTime';
import SkeletonLoader from '../../components/SkeletonLoader';
import ErrorState from '../../components/ErrorState';
import ScheduleOverview from './ScheduleOverview';
import NeedsCoverageList from './NeedsCoverageList';
import Modal from '../../components/Modal';
import RequestCoverageRangeForm from './RequestCoverageRangeForm';
import CadenceLegend from './CadenceLegend';
import UpcomingScheduleChanges from './UpcomingScheduleChanges';
import { DAYS, HOURS, slotKey, formatDateLabel, formatSlotRangeLabel, maxHourFor, nextCadence, rowHeaderFor } from './scheduleGrid';
import './ScheduleTab.css';

export interface ScheduleTabProps {
  groupId: number;
  canManageMembers: boolean;
  currentUserId: number;
  // Leaves out the switch to the other views and the coverage request, which the
  // new look's schedule has itself.
  regularHoursOnly?: boolean;
}

const ScheduleTab: React.FC<ScheduleTabProps> = ({ groupId, canManageMembers, currentUserId, regularHoursOnly = false }) => {
  const toast = useToast();
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [selectedSlots, setSelectedSlots] = useState<Map<string, ScheduleCadence>>(new Map());
  const [savedSlots, setSavedSlots] = useState<ScheduleSlot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // A reload of the same volunteer's grid (for a new effective date, or
  // after cancelling a change) keeps the grid on screen, so the date input
  // keeps focus; Save waits for it.
  const [refreshing, setRefreshing] = useState(false);
  const [viewMode, setViewMode] = useState<'individual' | 'overview' | 'needs-coverage'>('individual');
  const [showRequestRangeModal, setShowRequestRangeModal] = useState(false);
  // Blank means "apply now"; a future date stores the save as a pending change.
  const [effectiveDate, setEffectiveDate] = useState('');
  const [pendingChanges, setPendingChanges] = useState<PendingScheduleChange[]>([]);
  const [cancellingChangeId, setCancellingChangeId] = useState<number | null>(null);
  // Today at the shelter: the earliest date the "Effective from" picker allows.
  const today = todayInZone(useShelterTimeZone());
  // A future effective date: the grid then shows (and a save starts from)
  // the schedule in force on that date, earlier pending changes included.
  const futureDate = effectiveDate && effectiveDate > today ? effectiveDate : undefined;

  // Whose schedule is on screen now. A save or cancel that resolves after
  // the admin picked someone else must not write its result into the new
  // volunteer's view.
  const selectedUserIdRef = useRef(selectedUserId);
  selectedUserIdRef.current = selectedUserId;

  // Cancels any in-flight request before starting a new one - matching
  // GroupPage.tsx's loadAnimals/loadActivityFeed AbortController pattern -
  // so switching the volunteer picker (or a group/prop change) in quick
  // succession can't let a slower, older response land after a newer one
  // and overwrite it with the wrong volunteer's schedule.
  const loadAbortControllerRef = useRef<AbortController | null>(null);
  const loadedViewRef = useRef<string | null>(null);
  const loadSchedule = useCallback(() => {
    loadAbortControllerRef.current?.abort();
    const controller = new AbortController();
    loadAbortControllerRef.current = controller;

    const view = `${groupId}:${selectedUserId}`;
    const sameView = loadedViewRef.current === view;
    loadedViewRef.current = view;
    if (sameView) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    const options = { signal: controller.signal, date: futureDate };
    const request = selectedUserId === null
      ? scheduleApi.getMine(groupId, options)
      : scheduleApi.getForMember(groupId, selectedUserId, options);
    request
      .then(res => {
        // Legacy slots saved before the weekend hour cap was introduced may
        // exceed maxHourFor(day) (e.g. a Saturday 5pm slot from before
        // weekends capped at 3pm). Such a slot renders as a disabled,
        // non-interactive cell, so the user has no way to remove it via the
        // grid - if it stayed in the Map it would be silently resubmitted
        // (and rejected by the backend's own maxHourFor validation) on every
        // save. Drop it here instead, which self-heals the schedule back to
        // the new valid shape the next time it's loaded and saved.
        setSelectedSlots(new Map(
          res.data.slots
            .filter(s => s.hour <= maxHourFor(s.day_of_week))
            .map(s => [slotKey(s.day_of_week, s.hour), s.cadence ?? 'weekly'])
        ));
        // savedSlots is the schedule in force now (the coverage-range form
        // uses it), so a future date's grid doesn't replace it.
        if (futureDate === undefined) setSavedSlots(res.data.slots);
      })
      .catch(err => {
        if (axios.isCancel(err)) return;
        setError('Unable to load schedule.');
      })
      .finally(() => {
        // A superseded (now-aborted) request's `finally` must not flip
        // loading back off after a newer request already set it - only the
        // request that's still current should clear it.
        if (loadAbortControllerRef.current === controller) {
          setLoading(false);
          setRefreshing(false);
        }
      });
  }, [groupId, selectedUserId, futureDate]);

  useEffect(() => {
    loadSchedule();
  }, [loadSchedule]);

  // Upcoming (future-dated) changes for whoever's schedule is shown. A
  // failure just leaves the list empty; the grid still works.
  const pendingAbortControllerRef = useRef<AbortController | null>(null);
  const loadPending = useCallback(() => {
    pendingAbortControllerRef.current?.abort();
    const controller = new AbortController();
    pendingAbortControllerRef.current = controller;
    const request = selectedUserId === null
      ? scheduleApi.getMyPending(groupId, { signal: controller.signal })
      : scheduleApi.getMemberPending(groupId, selectedUserId, { signal: controller.signal });
    Promise.resolve(request)
      .then(res => {
        if (pendingAbortControllerRef.current === controller) {
          setPendingChanges(res?.data?.changes ?? []);
        }
      })
      .catch(() => {
        if (pendingAbortControllerRef.current === controller) setPendingChanges([]);
      });
  }, [groupId, selectedUserId]);

  useEffect(() => {
    setPendingChanges([]);
    setEffectiveDate('');
    loadPending();
    return () => pendingAbortControllerRef.current?.abort();
  }, [loadPending]);

  const handleCancelPending = (change: PendingScheduleChange) => {
    const forUserId = selectedUserId;
    setCancellingChangeId(change.id);
    const request = forUserId === null
      ? scheduleApi.cancelMyPending(groupId, change.id)
      : scheduleApi.cancelMemberPending(groupId, forUserId, change.id);
    request
      .then(() => {
        toast.showSuccess('Scheduled change cancelled.');
        if (selectedUserIdRef.current !== forUserId) return;
        setPendingChanges(prev => prev.filter(c => c.id !== change.id));
        // Later changes are summarised relative to the ones before them, so
        // refetch to get their "Adds"/"Drops" right without this one. The
        // grid may be showing a date this change affected, so reload it too.
        loadPending();
        loadSchedule();
      })
      .catch(() => toast.showError('Failed to cancel scheduled change.'))
      .finally(() => setCancellingChangeId(null));
  };

  // Cancel any in-flight schedule request on unmount so it can't set state
  // on an unmounted component.
  useEffect(() => {
    return () => {
      loadAbortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    groupsApi.getMembers(groupId)
      .then(res => setMembers(res.data))
      .catch(() => { /* picker/overview member count just won't populate; own-schedule view still works */ });
  }, [groupId]);

  const toggleSlot = (dayOfWeek: number, hour: number) => {
    if (hour > maxHourFor(dayOfWeek)) return;
    setSelectedSlots(prev => {
      const next = new Map(prev);
      const key = slotKey(dayOfWeek, hour);
      const advanced = nextCadence(next.get(key));
      if (advanced === undefined) {
        next.delete(key);
      } else {
        next.set(key, advanced);
      }
      return next;
    });
  };

  const handleSave = () => {
    const slots = Array.from(selectedSlots.entries()).map(([key, cadence]) => {
      const [dayOfWeek, hour] = key.split('-').map(Number);
      return { day_of_week: dayOfWeek, hour, cadence };
    });
    // Today (or blank) applies now, so only a future date is sent.
    const forUserId = selectedUserId;
    setSaving(true);
    const request = futureDate === undefined
      ? (forUserId === null
        ? scheduleApi.updateMine(groupId, slots)
        : scheduleApi.updateForMember(groupId, forUserId, slots))
      : (forUserId === null
        ? scheduleApi.updateMine(groupId, slots, futureDate)
        : scheduleApi.updateForMember(groupId, forUserId, slots, futureDate));
    request
      .then(res => {
        // The admin switched volunteers while this was in flight: the grid
        // and the upcoming list now belong to someone else.
        if (selectedUserIdRef.current !== forUserId) {
          toast.showSuccess('Schedule saved.');
          return;
        }
        // Upcoming changes are listed relative to the current schedule, so
        // refresh them after any save.
        loadPending();
        if (futureDate !== undefined) {
          // The server echoes the current schedule. It is unchanged unless
          // the date turned out to be today at the shelter, so sync the
          // grid to it.
          const current = res?.data?.slots ?? savedSlots;
          setSelectedSlots(new Map(
            current
              .filter(s => s.hour <= maxHourFor(s.day_of_week))
              .map(s => [slotKey(s.day_of_week, s.hour), s.cadence ?? 'weekly'])
          ));
          setSavedSlots(current);
          setEffectiveDate('');
          const pending = res?.data?.pending_change;
          if (pending) {
            toast.showSuccess(`Schedule change saved. It takes effect ${formatDateLabel(pending.effective_date)}.`);
          } else if (res?.data?.unchanged) {
            toast.showInfo(`No change saved: this is already the schedule for ${formatDateLabel(futureDate)}.`);
          } else {
            toast.showSuccess('Schedule saved.');
          }
          return;
        }
        toast.showSuccess('Schedule saved.');
        setSavedSlots(slots.map(s => ({ day_of_week: s.day_of_week, hour: s.hour, cadence: s.cadence })));
      })
      .catch(() => toast.showError('Failed to save schedule.'))
      .finally(() => setSaving(false));
  };

  if (loading) {
    return <SkeletonLoader variant="card" count={1} />;
  }

  if (error) {
    return <ErrorState message={error} onRetry={loadSchedule} />;
  }

  return (
    <div className="schedule-tab">
      {!regularHoursOnly && (
        <div className="schedule-tab__view-toggle" role="group" aria-label="Schedule view">
          <button
            type="button"
            className={`schedule-tab__view-toggle-btn ${viewMode === 'individual' ? 'schedule-tab__view-toggle-btn--active' : ''}`}
            onClick={() => setViewMode('individual')}
          >
            Individual
          </button>
          <button
            type="button"
            className={`schedule-tab__view-toggle-btn ${viewMode === 'overview' ? 'schedule-tab__view-toggle-btn--active' : ''}`}
            onClick={() => setViewMode('overview')}
          >
            Overview
          </button>
          <button
            type="button"
            className={`schedule-tab__view-toggle-btn ${viewMode === 'needs-coverage' ? 'schedule-tab__view-toggle-btn--active' : ''}`}
            onClick={() => setViewMode('needs-coverage')}
          >
            Needs Coverage
          </button>
        </div>
      )}

      {viewMode === 'overview' && (
        <ScheduleOverview
          groupId={groupId}
          totalMembers={members.length}
          currentUserId={currentUserId}
          canManageMembers={canManageMembers}
          groupMembers={members}
        />
      )}

      {viewMode === 'needs-coverage' && (
        <NeedsCoverageList groupId={groupId} currentUserId={currentUserId} canManageMembers={canManageMembers} />
      )}

      {viewMode === 'individual' && (
        <>
          {selectedUserId === null && !regularHoursOnly && (
            <button
              type="button"
              className="btn-secondary schedule-tab__request-range"
              onClick={() => setShowRequestRangeModal(true)}
            >
              Request Coverage for a Date Range
            </button>
          )}

          {canManageMembers && (
            <div className="schedule-tab__picker">
              <label htmlFor="schedule-member-select">Viewing schedule for</label>
              <select
                id="schedule-member-select"
                value={selectedUserId ?? ''}
                onChange={e => setSelectedUserId(e.target.value === '' ? null : Number(e.target.value))}
              >
                <option value="">My Schedule</option>
                {members.map(m => (
                  <option key={m.user_id} value={m.user_id}>
                    {[m.first_name, m.last_name].filter(Boolean).join(' ') || m.username}
                  </option>
                ))}
              </select>
            </div>
          )}

          <CadenceLegend />

          <div className="schedule-grid" role="table" aria-label="Weekly shift schedule">
            <div className="schedule-grid__row schedule-grid__row--header" role="row">
              <div className="schedule-grid__cell schedule-grid__cell--corner" role="columnheader" />
              {DAYS.map(day => (
                <div key={day} className="schedule-grid__cell schedule-grid__cell--header" role="columnheader">
                  {day}
                </div>
              ))}
            </div>
            {HOURS.map(hour => {
              const { label: rowLabel, note: rowNote } = rowHeaderFor(hour);
              return (
              <div key={hour} className="schedule-grid__row" role="row">
                <div
                  className="schedule-grid__cell schedule-grid__cell--header schedule-grid__cell--rowheader"
                  role="rowheader"
                >
                  {rowLabel}
                  {rowNote && <span className="schedule-grid__rowhead-note">{rowNote}</span>}
                </div>
                {DAYS.map((_, dayOfWeek) => {
                  const key = slotKey(dayOfWeek, hour);
                  const disabled = hour > maxHourFor(dayOfWeek);
                  if (disabled) {
                    return (
                      <div
                        key={key}
                        role="cell"
                        aria-disabled="true"
                        className="schedule-grid__slot schedule-grid__slot--disabled"
                      />
                    );
                  }
                  const cadence = selectedSlots.get(key);
                  const cadenceSuffix = cadence === 'biweekly_a' ? ' (Week A)' : cadence === 'biweekly_b' ? ' (Week B)' : '';
                  const label = `${DAYS[dayOfWeek]} ${formatSlotRangeLabel(dayOfWeek, hour)}${cadenceSuffix}`;
                  const cadenceClass = cadence ? ` schedule-grid__slot--${cadence.replace('_', '-')}` : '';
                  return (
                    <button
                      key={key}
                      type="button"
                      role="cell"
                      className={`schedule-grid__slot${cadenceClass}`}
                      aria-pressed={!!cadence}
                      aria-label={label}
                      onClick={() => toggleSlot(dayOfWeek, hour)}
                    >
                      {cadence === 'biweekly_a' && <span className="schedule-grid__cadence-tag">A</span>}
                      {cadence === 'biweekly_b' && <span className="schedule-grid__cadence-tag">B</span>}
                    </button>
                  );
                })}
              </div>
              );
            })}
          </div>

          <p className="schedule-tab__hours-caption">
            Weekdays: 8am–6:30pm · Weekends: 8am–4:30pm (last shift 90 min).
          </p>

          <div className="schedule-tab__save-row">
            <label className="schedule-tab__effective" htmlFor="schedule-effective-date">
              Effective from
              <input
                id="schedule-effective-date"
                type="date"
                className="schedule-tab__effective-input"
                min={today}
                value={effectiveDate}
                onChange={e => setEffectiveDate(e.target.value)}
                aria-describedby="schedule-effective-hint"
              />
            </label>
            <button type="button" className="schedule-tab__save" onClick={handleSave} disabled={saving || refreshing}>
              {saving ? 'Saving…' : 'Save Schedule'}
            </button>
          </div>
          <p id="schedule-effective-hint" className="schedule-tab__hours-caption">
            Changes apply right away unless you pick a future date. With a future date picked, the grid shows the schedule as it will be that day.
          </p>

          <UpcomingScheduleChanges
            changes={pendingChanges}
            onCancel={handleCancelPending}
            cancellingId={cancellingChangeId}
          />
        </>
      )}

      <Modal
        isOpen={showRequestRangeModal}
        onClose={() => setShowRequestRangeModal(false)}
        title="Request Coverage for a Date Range"
      >
        <RequestCoverageRangeForm
          groupId={groupId}
          slots={savedSlots}
          onCancel={() => setShowRequestRangeModal(false)}
        />
      </Modal>
    </div>
  );
};

export default ScheduleTab;
