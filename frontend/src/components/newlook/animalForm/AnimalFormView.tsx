import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { animalsApi, animalTagsApi, scriptsApi } from '../../../api/client';
import type { Animal, Group } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import { useShellTitle } from '../../../hooks/useShellTitle';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { useToast } from '../../../hooks/useToast';
import { groupViewPath } from '../../../utils/groupView';
import { todayInZone } from '../../../utils/shelterTime';
import type { AnimalPageState } from '../animal/pageState';
import EditPhotoSheet from '../photos/EditPhotoSheet';
import { NO_EDITS } from '../photos/picture';
import type { Edits } from '../photos/picture';
import { whyNot } from '../photos/uploads';
import { usePictureUpload } from '../photos/usePictureUpload';
import { useGoBack } from '../useGoBack';
import { useIsDesktop } from '../useIsDesktop';
import { useIsOpen } from '../useIsOpen';
import { useLoad } from '../useLoad';
import AboutSection from './AboutSection';
import BasicsSection from './BasicsSection';
import DeleteAnimal from './DeleteAnimal';
import { CHECKED_FIELDS, draftOf, EMPTY_DRAFT, leavesQuarantine, problemsOf, withStatus } from './draft';
import type { AnimalDraft } from './draft';
import EndQuarantineSheet from './EndQuarantineSheet';
import Notice from '../Notice';
import PhotoSection from './PhotoSection';
import ProtocolSection from './ProtocolSection';
import { findOut, NameTaken, saveAnimal, Unanswered, whatFailed } from './saveAnimal';
import type { SaveResult } from './saveAnimal';
import ScriptsSection from './ScriptsSection';
import { fieldId } from './sectionProps';
import StatusSection from './StatusSection';
import TagsSection from './TagsSection';

interface AnimalFormViewProps {
  groupId: number;
  group: Group;
  // Undefined to add one.
  animal?: Animal;
}

const AnimalFormView: React.FC<AnimalFormViewProps> = ({ groupId, group, animal }) => {
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const goBack = useGoBack();
  const isDesktop = useIsDesktop();
  const today = todayInZone(useShelterTimeZone());

  // What the server has, to compare with.
  const [saved, setSaved] = useState(() => (animal ? draftOf(animal) : EMPTY_DRAFT));
  const [draft, setDraft] = useState(saved);
  const [noteDue, setNoteDue] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const [ending, setEnding] = useState(false);
  const [uploading, setUploading] = useState(false);
  // The photo that was added here, with its original, so that editing it again
  // doesn't start from a cropped one. Not in PhotoSection, which starts over when
  // a tablet is turned.
  const [addedPhoto, setAddedPhoto] = useState<{ file: File; edits: Edits; url: string } | null>(null);
  const [editingPhoto, setEditingPhoto] = useState(false);
  const sendPicture = usePictureUpload(animalsApi.uploadImage);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ title: string; text: string; endedOn?: string } | null>(null);
  const isSaving = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const isOpen = useIsOpen();
  // Of a new animal that turned out to be added, though the answer was lost.
  const addedId = useRef<number>(undefined);
  const unanswered = useRef<Unanswered>(null);

  // Tags and scripts can be added in another tab meanwhile.
  const [listsVersion, setListsVersion] = useState(0);
  const reloadLists = useCallback(() => setListsVersion((version) => version + 1), []);
  useEffect(() => {
    window.addEventListener('focus', reloadLists);
    return () => window.removeEventListener('focus', reloadLists);
  }, [reloadLists]);
  const tags = useLoad(useCallback(async () => (await animalTagsApi.getAll(groupId)).data, [groupId]), listsVersion);
  const hasScripts = group.has_protocols;
  const scripts = useLoad(
    useCallback(async () => (hasScripts ? (await scriptsApi.getAll(groupId)).data : []), [groupId, hasScripts]),
    listsVersion,
  );

  const isNew = !animal;
  const title = isNew ? 'Add animal' : `Edit ${saved.name}`;
  const saveLabel = isNew ? 'Add animal' : 'Save changes';
  useShellTitle(title);

  const change = (changes: Partial<AnimalDraft>) => setDraft((now) => ({ ...now, ...changes }));
  const addPhoto = async (file: File, edits: Edits = NO_EDITS) => {
    setUploading(true);
    const url = await sendPicture(file, edits);
    if (url) {
      setAddedPhoto({ file, edits, url });
      change({ imageUrl: url });
    }
    setUploading(false);
    return url !== undefined;
  };
  const problems = showProblems ? problemsOf(draft, saved, today) : {};
  const sectionProps = { draft, saved, problems, today, change };

  // Only when staying on the page, or a double click could save again on the way out.
  const letGo = () => {
    isSaving.current = false;
    setSaving(false);
  };

  const added = ({ animalId, failed }: SaveResult) => {
    const name = draft.name.trim();
    if (failed.length === 0) {
      toast.showSuccess(`${name} is added`);
      if (isOpen.current) goBack(groupViewPath(groupId, 'animals'));
      return;
    }
    // Its page says so about the scripts, and can try them again.
    const others = isOpen.current ? failed.filter(({ part }) => part !== 'scripts') : failed;
    if (others.length > 0) toast.showWarning(`${name} is added. ${whatFailed(others)}`);
    if (!isOpen.current) return;
    navigate(`/groups/${groupId}/animals/${animalId}/view`, {
      replace: true,
      state: (others.length < failed.length ? { unsavedScripts: { by: user?.public_id, ids: draft.scriptIds } } : {}) satisfies AnimalPageState,
    });
  };

  const changed = ({ saved: now, failed, noteDue: due }: SaveResult) => {
    if (failed.length === 0) {
      toast.showSuccess('Changes saved');
      if (isOpen.current) goBack(`/groups/${groupId}/animals/${animal!.id}/view`);
      return;
    }
    const text = whatFailed(failed);
    if (!isOpen.current) {
      toast.showWarning(`${now.name}: ${text}`);
      return;
    }
    setSaved(now);
    setNoteDue(due);
    // What failed stays as it was picked, for the next try.
    const { tagIds, scriptIds, protocol } = draft;
    const protocolFailed = failed.some(({ part }) => part === 'protocol document');
    setDraft({ ...now, tagIds, scriptIds, protocol: protocolFailed ? protocol : now.protocol });
    setFailure({ title: text, text: 'Your other changes are saved.' });
    letGo();
  };

  // `endedOn` is the day the quarantine ended, once that was asked.
  const save = async (endedOn?: string) => {
    if (isSaving.current || uploading) return;
    const found = problemsOf(draft, saved, today);
    const first = CHECKED_FIELDS.find((field) => found[field]);
    setShowProblems(true);
    setFailure(null);
    if (first) {
      setEnding(false);
      formRef.current?.querySelector<HTMLElement>(`#${fieldId(first)}`)?.focus();
      return;
    }
    isSaving.current = true;
    setSaving(true);
    const name = draft.name.trim();
    try {
      let from = saved;
      let due = noteDue;
      if (unanswered.current) {
        const now = await findOut(unanswered.current, saved, groupId, animal?.id ?? addedId.current);
        unanswered.current = null;
        addedId.current = now.animalId;
        from = now.saved;
        due = due || now.noteDue;
        setSaved(from);
        setNoteDue(due);
      }
      if (leavesQuarantine(draft, from) && !endedOn) {
        if (isOpen.current) setEnding(true);
        else toast.showWarning(`${name} wasn't saved. The bite quarantine still needs the day it ended.`);
        letGo();
        return;
      }
      setEnding(false);
      const result = await saveAnimal(draft, from, { groupId, animalId: animal?.id ?? addedId.current, today, endedOn, noteDue: due });
      if (isNew) added(result);
      else changed(result);
    } catch (error) {
      console.error('Failed to save the animal:', error);
      setEnding(false);
      const verb = isNew ? 'added' : 'saved';
      let title = `${name} wasn't ${verb}.`;
      let text = whyNot(error);
      if (error instanceof Unanswered) unanswered.current = error;
      if (error instanceof NameTaken) {
        title = `Another animal called ${error.animal} was added meanwhile.`;
        text = 'Look at the animals list first. If this is a different one, try again to add it too.';
      } else if (unanswered.current) {
        title = `It isn't clear whether ${name} was ${verb}.`;
        text = `${whyNot(error instanceof Unanswered ? error.cause : error)}${isOpen.current ? ' Try again to check and finish.' : ''}`;
      }
      if (isOpen.current) setFailure({ title, text, endedOn });
      else toast.showError(`${title} ${text}`);
      letGo();
    }
  };

  const cancel = () => goBack(animal ? `/groups/${groupId}/animals/${animal.id}/view` : groupViewPath(groupId, 'animals'));

  const failureNotice = failure && (
    <Notice tone="danger" title={failure.title} role="alert">
      <p>{failure.text}</p>
      <button type="button" className="nl-button" onClick={() => save(failure.endedOn)}>Try again</button>
    </Notice>
  );
  const cancelButton = <button type="button" className="nl-button" disabled={saving} onClick={cancel}>Cancel</button>;
  const saveButton = (
    <button type="submit" className="nl-button nl-button--main" disabled={saving || uploading}>
      {saving ? 'Saving…' : saveLabel}
    </button>
  );

  const basics = <BasicsSection {...sectionProps} groupId={groupId} animalId={animal?.id} />;
  const status = <StatusSection {...sectionProps} />;
  const photo = (
    <PhotoSection
      groupId={groupId}
      animalId={animal?.id}
      name={saved.name}
      imageUrl={draft.imageUrl}
      uploading={uploading}
      onAdd={addPhoto}
      onEdit={addedPhoto && addedPhoto.url === draft.imageUrl ? () => setEditingPhoto(true) : undefined}
      onChange={(imageUrl) => change({ imageUrl })}
    />
  );
  const about = <AboutSection draft={draft} change={change} />;
  const files = (
    <>
      <TagsSection
        tags={tags.data}
        failed={tags.failed}
        chosen={draft.tagIds}
        onRetry={reloadLists}
        onChange={(tagIds) => change({ tagIds })}
      />
      {hasScripts && (
        <ScriptsSection
          groupName={group.name}
          name={draft.name.trim()}
          scripts={scripts.data}
          failed={scripts.failed}
          chosen={draft.scriptIds}
          saveLabel={saveLabel}
          onRetry={reloadLists}
          onChange={(scriptIds) => change({ scriptIds })}
        />
      )}
      <ProtocolSection protocol={draft.protocol} saved={saved.protocol} onChange={(protocol) => change({ protocol })} />
    </>
  );
  const deletion = animal && (
    <DeleteAnimal
      groupId={groupId}
      animal={{ ...animal, name: saved.name, status: saved.status }}
      onDeleted={() => navigate(groupViewPath(groupId, 'animals'), { replace: true })}
    />
  );

  return (
    <form
      ref={formRef}
      className="nl-page nl-animal-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="nl-animal-form__top">
        <div>
          <h1 className="nl-animal-form__heading">{title}</h1>
          <span className="nl-animal-form__intro">
            {isNew ? 'Volunteers see the animal as soon as you add it.' : 'Changes show to volunteers as soon as you save.'}
          </span>
        </div>
        {isDesktop && <>{cancelButton}{saveButton}</>}
      </div>
      {isDesktop && failureNotice}
      {/* So that nothing changes while it is being saved. */}
      <fieldset className="nl-animal-form__all" disabled={saving}>
        {isDesktop ? (
          <div className="nl-animal-form__columns">
            <div>{basics}{status}{about}{deletion}</div>
            <div>{photo}{files}</div>
          </div>
        ) : <>{basics}{status}{photo}{about}{files}</>}
      </fieldset>
      {!isDesktop && (
        <>
          {failureNotice}
          <div className="nl-animal-form__save">{saveButton}{cancelButton}</div>
          <fieldset className="nl-animal-form__all" disabled={saving}>{deletion}</fieldset>
        </>
      )}
      {editingPhoto && addedPhoto && (
        <EditPhotoSheet
          file={addedPhoto.file}
          edits={addedPhoto.edits}
          onDone={(edits) => addPhoto(addedPhoto.file, edits)}
          onClose={() => setEditingPhoto(false)}
        />
      )}
      {ending && (
        <EndQuarantineSheet
          draft={draft}
          saved={saved}
          today={today}
          onEnd={save}
          onKeep={() => {
            change(withStatus(draft, saved.status, saved, today));
            setEnding(false);
          }}
          onClose={() => setEnding(false)}
        />
      )}
    </form>
  );
};

export default AnimalFormView;
