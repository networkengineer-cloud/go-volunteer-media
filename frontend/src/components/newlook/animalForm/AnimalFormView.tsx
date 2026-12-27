import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { animalTagsApi, scriptsApi } from '../../../api/client';
import type { Animal, Group } from '../../../api/client';
import { useShellTitle } from '../../../hooks/useShellTitle';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { useToast } from '../../../hooks/useToast';
import { groupViewPath } from '../../../utils/groupView';
import { todayInZone } from '../../../utils/shelterTime';
import type { AnimalPageState } from '../animal/pageState';
import { whyNot } from '../photos/uploads';
import { useGoBack } from '../useGoBack';
import { useIsDesktop } from '../useIsDesktop';
import { useLoad } from '../useLoad';
import AboutSection from './AboutSection';
import BasicsSection from './BasicsSection';
import DeleteAnimal from './DeleteAnimal';
import { CHECKED_FIELDS, draftOf, EMPTY_DRAFT, leavesQuarantine, problemsOf, withStatus } from './draft';
import type { AnimalDraft } from './draft';
import EndQuarantineSheet from './EndQuarantineSheet';
import Notice from './Notice';
import PhotoSection from './PhotoSection';
import ProtocolSection from './ProtocolSection';
import { saveAnimal, whatFailed } from './saveAnimal';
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
  const toast = useToast();
  const navigate = useNavigate();
  const goBack = useGoBack();
  const isDesktop = useIsDesktop();
  const today = todayInZone(useShelterTimeZone());

  // What the server has, to compare with.
  const [saved, setSaved] = useState(() => (animal ? draftOf(animal) : EMPTY_DRAFT));
  const [draft, setDraft] = useState(saved);
  const [noteDue, setNoteDue] = useState<string>();
  const [showProblems, setShowProblems] = useState(false);
  const [ending, setEnding] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ title: string; text: string; endedOn?: string } | null>(null);
  const isSaving = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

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
  const problems = showProblems ? problemsOf(draft, saved, today) : {};
  const sectionProps = { draft, saved, problems, today, change };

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
      state: (others.length < failed.length ? { unsavedScripts: draft.scriptIds } : {}) satisfies AnimalPageState,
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
  };

  const save = async (endedOn?: string) => {
    if (isSaving.current || uploading) return;
    const found = problemsOf(draft, saved, today);
    const first = CHECKED_FIELDS.find((field) => found[field]);
    setShowProblems(true);
    setFailure(null);
    if (first) {
      formRef.current?.querySelector<HTMLElement>(`#${fieldId(first)}`)?.focus();
      return;
    }
    if (leavesQuarantine(draft, saved) && !endedOn) {
      setEnding(true);
      return;
    }
    setEnding(false);
    isSaving.current = true;
    setSaving(true);
    try {
      const result = await saveAnimal(draft, saved, { groupId, animalId: animal?.id, today, endedOn, noteDue });
      if (isNew) added(result);
      else changed(result);
    } catch (error) {
      console.error('Failed to save the animal:', error);
      const text = `${draft.name.trim()} wasn't ${isNew ? 'added' : 'saved'}.`;
      if (isOpen.current) setFailure({ title: text, text: whyNot(error), endedOn });
      else toast.showError(`${text} ${whyNot(error)}`);
    }
    isSaving.current = false;
    setSaving(false);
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
      onUploading={setUploading}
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
      {ending && (
        <EndQuarantineSheet
          draft={draft}
          saved={saved}
          today={today}
          onEnd={save}
          onKeep={() => {
            change(withStatus(draft, saved.status, today));
            setEnding(false);
          }}
          onClose={() => setEnding(false)}
        />
      )}
    </form>
  );
};

export default AnimalFormView;
