import React, { useRef, useState } from 'react';
import { announcementsApi, groupsApi, usersApi } from '../../../../api/client';
import type { Announcement } from '../../../../api/client';
import { useShelterTimeZone } from '../../../../hooks/useShelterTimeZone';
import { formatDisplayName } from '../../../../utils/formatName';
import SkeletonLoader from '../../../SkeletonLoader';
import BottomSheet from '../../BottomSheet';
import Field from '../../Field';
import Notice from '../../Notice';
import { dayWritten } from '../../noteTime';
import Switch from '../../Switch';
import { useLoad } from '../../useLoad';
import ChangeSheet from '../ChangeSheet';
import { allPages } from '../people/people';
import { useChange } from '../useChange';
import { useKeptFocus } from '../useKeptFocus';

// The API's limits.
const MAX_TITLE = 200;
const MIN_TITLE = 2;
const MIN_MESSAGE = 10;
const LATEST = 10;

const EMPTY = { title: '', message: '', email: false, groupMe: false };
const names = new Intl.ListFormat('en-US');

async function loadSent() {
  const [{ data: sent }, { data: groups }, people] = await Promise.all([
    announcementsApi.getAll(),
    groupsApi.getAll(),
    // Only to say how many get it.
    allPages((page) => usersApi.getPage(page)).catch(() => null),
  ]);
  return {
    sent: sent ?? [],
    groups: groups ?? [],
    withEmail: people?.filter(({ email_notifications_enabled }) => email_notifications_enabled).length,
  };
}

// Writes to everyone, and shows what was sent.
const SiteAnnouncements: React.FC = () => {
  const timeZone = useShelterTimeZone();
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);
  const { data, failed, missed } = useLoad(loadSent, version);
  const headingRef = useKeptFocus<HTMLHeadingElement>(data);
  const [sending, setSending] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState(EMPTY);
  const [problems, setProblems] = useState<{ title?: string; message?: string; way?: string }>({});
  const [reading, setReading] = useState<Announcement | null>(null);
  const [deleting, setDeleting] = useState<Announcement | null>(null);

  const posting = data?.groups.filter(({ groupme_enabled, groupme_bot_id }) => groupme_enabled && groupme_bot_id) ?? [];
  const withGroupMe = draft.groupMe && posting.length > 0;
  const withEmail = draft.email && data?.withEmail !== 0;
  const set = (changes: Partial<typeof EMPTY>) => {
    setDraft({ ...draft, ...changes });
    setProblems({});
  };

  const check = () => {
    const found = {
      title: draft.title.trim().length < MIN_TITLE ? 'Add a title.' : undefined,
      message: draft.message.trim().length < MIN_MESSAGE ? `Write a message of at least ${MIN_MESSAGE} characters.` : undefined,
      way: withEmail || withGroupMe ? undefined : 'Choose email, GroupMe or both.',
    };
    setProblems(found);
    const first = found.title ? 'title' : found.message ? 'message' : undefined;
    if (first) formRef.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
    if (!first && !found.way) setSending(true);
  };
  const emailTo = data?.withEmail === undefined ? 'everyone with email turned on'
    : `the ${data.withEmail} ${data.withEmail === 1 ? 'person' : 'people'} with email turned on`;
  const postIn = `${posting.length} ${posting.length === 1 ? 'group' : 'groups'}: ${names.format(posting.map(({ name }) => name))}`;

  const about = ({ created_at, send_email, send_groupme, group_id }: Announcement) => {
    const ways = names.format([...(send_email ? ['email'] : []), ...(send_groupme ? ['GroupMe'] : [])]);
    const only = group_id && `only ${data?.groups.find(({ id }) => id === group_id)?.name ?? 'one group'}`;
    return [dayWritten(created_at, timeZone), ways, only].filter(Boolean).join(' · ');
  };

  return (
    <>
      <form
        ref={formRef}
        className="nl-admin-form__form"
        aria-label="New announcement"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          check();
        }}
      >
        <section className="nl-card nl-admin-form__section">
          <h2 className="nl-admin-form__title">New announcement</h2>
          <Field id="site-title" label="Title" problem={problems.title}>
            {(control) => (
              <input
                {...control}
                type="text"
                name="title"
                autoComplete="off"
                maxLength={MAX_TITLE}
                value={draft.title}
                onChange={(e) => set({ title: e.target.value })}
              />
            )}
          </Field>
          <Field id="site-message" label="Message" problem={problems.message}>
            {(control) => (
              <textarea
                {...control}
                name="message"
                rows={5}
                value={draft.message}
                onChange={(e) => set({ message: e.target.value })}
              />
            )}
          </Field>
          <fieldset className="nl-field" aria-describedby={problems.way ? 'site-way-problem' : undefined}>
            <legend className="nl-card__label">Send it by</legend>
            <Switch
              label="Email"
              hint={data?.withEmail === 0 ? 'Nobody has email turned on.' : `To ${emailTo}`}
              checked={withEmail}
              disabled={data?.withEmail === 0}
              onChange={(email) => set({ email })}
            />
            <Switch
              label="GroupMe"
              hint={!data ? undefined : posting.length === 0 ? 'No group posts to GroupMe. You can turn it on under Groups.'
                : `Posts in ${postIn}`}
              checked={withGroupMe}
              disabled={posting.length === 0}
              onChange={(groupMe) => set({ groupMe })}
            />
            {problems.way && <span id="site-way-problem" className="nl-field__problem" role="alert">{problems.way}</span>}
          </fieldset>
          {(withEmail || withGroupMe) && (
            <Notice tone="okay">
              <p>
                {withEmail && withGroupMe ? "Emails and posts can't be unsent." : withEmail ? "Emails can't be unsent." : "Posts can't be unsent."}
                {withEmail ? ' It goes to every group.' : ' It goes to every group with GroupMe.'}
              </p>
            </Notice>
          )}
          <div className="nl-admin-form__buttons">
            <button type="submit" className="nl-button nl-button--main">Send to every group</button>
          </div>
        </section>
      </form>

      <section className="nl-admin__section" aria-label="Sent">
        {/* The API has no more than that, also counting those to one group. */}
        <h2 ref={headingRef} tabIndex={-1} className="nl-card__label">{data?.sent.length === LATEST ? `Last ${LATEST} sent` : 'Sent'}</h2>
        {missed && (
          <Notice tone="okay">
            <p>Couldn't refresh this list, so it may be out of date.</p>
            <button type="button" className="nl-button" onClick={reload}>Try again</button>
          </Notice>
        )}
        {failed ? (
          <div className="nl-card nl-site__message" role="alert">
            <p>Couldn't load what was sent. Check your connection.</p>
            <button type="button" className="nl-button" onClick={reload}>Try again</button>
          </div>
        ) : !data ? (
          <div aria-busy="true"><SkeletonLoader variant="comment" count={2} /></div>
        ) : data.sent.length === 0 ? (
          <div className="nl-card nl-site__message"><p>Nothing yet.</p></div>
        ) : (
          <ul className="nl-admin__rows">
            {data.sent.map((announcement) => (
              <li key={announcement.id} className="nl-site__row">
                <span className="nl-admin__what">
                  <button type="button" className="nl-site__title" aria-haspopup="dialog" onClick={() => setReading(announcement)}>
                    {announcement.title}
                  </button>
                  <span className="nl-card__meta">{about(announcement)}</span>
                </span>
                <button
                  type="button"
                  className="nl-text-button nl-text-button--danger"
                  aria-haspopup="dialog"
                  aria-label={`Delete ${announcement.title}`}
                  onClick={() => setDeleting(announcement)}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {sending && (
        <SendAnnouncement
          title={draft.title.trim()}
          message={draft.message.trim()}
          emailTo={withEmail ? emailTo : undefined}
          postIn={withGroupMe ? postIn : undefined}
          onChanged={reload}
          onSent={() => setDraft(EMPTY)}
          onClose={() => setSending(false)}
        />
      )}
      {reading && (
        <BottomSheet
          isOpen
          onClose={() => setReading(null)}
          title={reading.title}
          subtitle={[about(reading), reading.user && `by ${formatDisplayName(reading.user)}`].filter(Boolean).join(' · ')}
        >
          <p className="nl-sheet-text">{reading.content}</p>
        </BottomSheet>
      )}
      {deleting && <DeleteAnnouncement announcement={deleting} onChanged={reload} onClose={() => setDeleting(null)} />}
    </>
  );
};

interface SendAnnouncementProps {
  title: string;
  message: string;
  // Undefined when it isn't sent that way.
  emailTo?: string;
  postIn?: string;
  onChanged: () => void;
  onSent: () => void;
  onClose: () => void;
}

// Asks first, as it can't be unsent.
const SendAnnouncement: React.FC<SendAnnouncementProps> = ({ title, message, emailTo, postIn, onChanged, onSent, onClose }) => {
  const change = useChange(onChanged);
  const send = async () => {
    let sent: Announcement | undefined;
    const isSent = await change.run(
      async () => {
        ({ data: sent } = await announcementsApi.create(title, message, Boolean(emailTo), Boolean(postIn)));
      },
      {
        // The server leaves email out when it isn't set up there. Only email is refused.
        done: () => (!emailTo || sent?.send_email ? 'The announcement is on its way'
          : "The GroupMe posts are on their way. Email isn't set up on this site, so nobody gets one."),
        failed: "The announcement wasn't sent.",
      },
    );
    if (!isSent) return;
    onSent();
    onClose();
  };
  return (
    <ChangeSheet title={`Send ${title}?`} save={['Send now', 'Sending…']} change={change} onSave={send} onClose={onClose}>
      {emailTo && <p className="nl-sheet-text">By email to {emailTo}.</p>}
      {postIn && <p className="nl-sheet-text">In GroupMe in {postIn}.</p>}
      <p className="nl-sheet-text">You can't unsend it.</p>
    </ChangeSheet>
  );
};

const DeleteAnnouncement: React.FC<{ announcement: Announcement; onChanged: () => void; onClose: () => void }> = ({ announcement, onChanged, onClose }) => {
  const change = useChange(onChanged);
  const remove = async () => {
    const isDeleted = await change.run(
      () => announcementsApi.delete(announcement.id),
      { done: 'The announcement is deleted', failed: "The announcement wasn't deleted." },
    );
    if (isDeleted) onClose();
  };
  return (
    <ChangeSheet title={`Delete ${announcement.title}?`} save={['Delete announcement', 'Deleting…']} danger change={change} onSave={remove} onClose={onClose}>
      <p className="nl-sheet-text">This takes it off this list. Emails and GroupMe posts that went out stay where they are. You can't undo it.</p>
    </ChangeSheet>
  );
};

export default SiteAnnouncements;
