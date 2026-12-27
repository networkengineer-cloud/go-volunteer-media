import React, { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AnimalComment, SessionMetadata } from '../../api/client';
import { useShelterTimeZone } from '../../hooks/useShelterTimeZone';
import { formatDisplayName } from '../../utils/formatName';
import { noteImages } from './notes/notePhotos';
import { noteTime } from './noteTime';
import PhotoViewer from './photos/PhotoViewer';
import { RATINGS } from './ratings';
import './NoteCard.css';

interface NoteCardProps {
  // A comment, or a comment from the activity feed.
  note: Pick<AnimalComment, 'content' | 'created_at' | 'metadata' | 'user' | 'tags' | 'image_urls'> & { image_url?: string; is_edited?: boolean };
  // In the feed, whose note it is: the card is headed by the animal, and a long
  // note is cut. Left out on the animal's own page, where the author heads it.
  animal?: { name: string; image_url?: string; href: string };
  // Written by the person looking at it.
  isOwn?: boolean;
  onEdit?: () => void;
  // To scroll to.
  id?: string;
  // Stands out: just written, or looked for.
  highlight?: 'new' | 'found';
  // The author's profile, when they head the card.
  authorHref?: string;
  // For those who may see earlier versions, or delete other people's notes.
  onHistory?: () => void;
  onDelete?: () => void;
}

// The feed's "sessions" filter goes by the same fields: isSessionSQL in
// internal/handlers/activity_feed.go.
const hasSessionFields = (m: SessionMetadata) =>
  Boolean(
    m.session_goal || m.session_outcome || m.behavior_notes || m.medical_notes ||
    m.session_rating || m.other_notes || m.session_start_time || m.session_end_time,
  );

const Labelled: React.FC<{ label: string; children: string }> = ({ label, children }) => (
  <p className="nl-note__text">
    <span className="nl-note__label">{label}</span>
    {children}
  </p>
);

const CUT_TO_LINES = 4;
const WORTH_CUTTING = 3; // lines hidden

// "How it went" in the feed: cut to four lines, but only when that hides at
// least three. How many lines there are depends on the width, so it is measured.
const LongText: React.FC<{ label: string; children: string }> = ({ label, children }) => {
  const textRef = useRef<HTMLParagraphElement>(null);
  const [isLong, setIsLong] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const measure = () => {
      const wasCut = el.classList.contains('nl-note__text--cut');
      el.classList.add('nl-note__text--cut');
      const hidden = el.scrollHeight - el.clientHeight;
      const line = el.clientHeight / CUT_TO_LINES;
      if (!wasCut) el.classList.remove('nl-note__text--cut');
      setIsLong(line > 0 && Math.round(hidden / line) >= WORTH_CUTTING);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [children]);

  return (
    <>
      <p ref={textRef} className={`nl-note__text ${isLong && !expanded ? 'nl-note__text--cut' : ''}`}>
        <span className="nl-note__label">{label}</span>
        {children}
      </p>
      {isLong && (
        <button type="button" className="nl-note__more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
};

// One note, whether a session report or a plain comment, in the feed or on the
// animal's page.
const NoteCard: React.FC<NoteCardProps> = ({
  note, animal, isOwn = false, onEdit, id, highlight, authorHref, onHistory, onDelete,
}) => {
  const timeZone = useShelterTimeZone();
  const [missing, setMissing] = useState<string[]>([]);
  const [openImage, setOpenImage] = useState<string | null>(null);
  const images = noteImages(note).filter((url) => !missing.includes(url));
  const session = note.metadata && hasSessionFields(note.metadata) ? note.metadata : null;
  const rating = session?.session_rating ? RATINGS[session.session_rating] : undefined;
  const author = isOwn ? 'You' : note.user ? formatDisplayName(note.user) : 'Unknown';
  const time = [
    noteTime(note.created_at, session, timeZone), highlight === 'new' && 'just now', !animal && note.is_edited && 'edited',
  ].filter(Boolean).join(' · ');
  const Outcome = animal ? LongText : Labelled;
  const actions = [
    { label: 'History', run: onHistory },
    { label: 'Delete', run: onDelete },
    { label: 'Edit', run: isOwn ? onEdit : undefined },
  ].filter(({ run }) => run);
  const heading = animal ? { name: animal.name, href: animal.href } : { name: author, href: authorHref };
  // The form adds these two by itself to a note with that escalation, which says it already.
  const shownAsEscalation = [session?.behavior_notes && 'behavior', session?.medical_notes && 'medical'];
  const tags = (note.tags ?? []).filter((tag) => !shownAsEscalation.includes(tag.name.toLowerCase()));

  return (
    <article id={id} className={`nl-note ${highlight ? `nl-note--${highlight}` : ''}`}>
      <div className="nl-note__header">
        {animal && (
          animal.image_url
            ? <img className="nl-note__photo" src={animal.image_url} alt="" />
            : <span className="nl-note__photo" aria-hidden="true">{animal.name.charAt(0)}</span>
        )}
        <div className="nl-note__heading">
          <h3 className={`nl-note__name ${!animal && isOwn ? 'nl-note__name--own' : ''}`}>
            {heading.href ? <Link to={heading.href} className="nl-note__link">{heading.name}</Link> : heading.name}
          </h3>
          <span className="nl-note__meta">{animal ? `${author} · ${time}` : time}</span>
        </div>
        {rating && <span className={`nl-note__rating nl-note__rating--${rating.tone}`}>{rating.label}</span>}
      </div>

      {session ? (
        <>
          {session.session_goal && <Labelled label="Goal">{session.session_goal}</Labelled>}
          {session.session_outcome && <Outcome label="How it went">{session.session_outcome}</Outcome>}
          {session.other_notes && <Labelled label="Other notes">{session.other_notes}</Labelled>}
        </>
      ) : (
        note.content && <p className="nl-note__text">{note.content}</p>
      )}
      {images.length > 0 && (
        <div className={`nl-note__images ${images.length > 1 ? 'nl-note__images--several' : ''}`}>
          {images.map((url, i) => (
            <button key={url} type="button" className="nl-note__open-image" onClick={() => setOpenImage(url)}>
              {/* One that was deleted from the animal's photos is gone here too. */}
              <img
                className="nl-note__image"
                src={url}
                alt={images.length > 1 ? `Photo ${i + 1} of this note` : 'Photo of this note'}
                loading="lazy"
                onError={() => setMissing((urls) => [...urls, url])}
              />
            </button>
          ))}
        </div>
      )}
      {openImage && (
        <PhotoViewer
          items={images.map((url, i) => ({
            key: url, url, alt: `Photo ${i + 1} of this note`, meta: [animal?.name, author, time].filter(Boolean).join(' · '),
          }))}
          current={openImage}
          onShow={setOpenImage}
          onClose={() => setOpenImage(null)}
        />
      )}
      {tags.length > 0 && (
        <ul className="nl-note__tags" aria-label="Tags">
          {tags.map((tag) => <li key={tag.id}>{tag.name}</li>)}
        </ul>
      )}

      {(session?.behavior_notes || session?.medical_notes || actions.length > 0) && (
        <div className="nl-note__footer">
          <div className="nl-note__escalations">
            {session?.behavior_notes && <Labelled label="Behavior escalation">{session.behavior_notes}</Labelled>}
            {session?.medical_notes && <Labelled label="Medical escalation">{session.medical_notes}</Labelled>}
          </div>
          {actions.map(({ label, run }) => (
            <button key={label} type="button" className="nl-note__edit" onClick={run}>
              {label}
            </button>
          ))}
        </div>
      )}
    </article>
  );
};

export default NoteCard;
