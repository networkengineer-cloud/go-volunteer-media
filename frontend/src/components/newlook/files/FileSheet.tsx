import React, { useRef, useState } from 'react';
import axios from 'axios';
import { useToast } from '../../../hooks/useToast';
import BottomSheet from '../BottomSheet';
import ConfirmFooter from '../ConfirmFooter';
import Field from '../Field';
import { fileKind, fileProblem, fileSize } from '../fileKind';
import { FileIcon } from '../icons';
import Notice from '../Notice';
import { whyNot } from '../photos/uploads';
import { useIsOpen } from '../useIsOpen';
import type { FileListKind, GroupFile } from './fileLists';

interface FileSheetProps {
  kind: FileListKind;
  groupId: number;
  // The one to change, or none for a new one.
  file?: GroupFile;
  // Those there are, to put a new one after them.
  files: GroupFile[];
  // Also after an answer that got lost, as it may be saved.
  onSaved: () => void;
  onClose: () => void;
}

type FieldName = 'title' | 'file' | 'place';

const MAX_TITLE = 200;
const MAX_DESCRIPTION = 500;

// Adds a script or document, or changes one.
const FileSheet: React.FC<FileSheetProps> = ({ kind, groupId, file, files, onSaved, onClose }) => {
  const toast = useToast();
  const isOpen = useIsOpen();
  const inputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [initial] = useState({
    title: file?.title ?? '',
    description: file?.description ?? '',
    // Several can have the same place, so the last place can be below their number.
    place: String(file?.order_index ?? Math.max(files.length, ...files.map(({ order_index }) => order_index)) + 1),
  });
  const [draft, setDraft] = useState(initial);
  const [picked, setPicked] = useState<File | null>(null);
  const [problem, setProblem] = useState<{ field: FieldName; text: string } | null>(null);
  const [failure, setFailure] = useState<{ title: string; reason: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const isChanged = picked !== null || JSON.stringify(draft) !== JSON.stringify(initial);

  const change = (changes: Partial<typeof draft>) => {
    setDraft({ ...draft, ...changes });
    setProblem(null);
    setFailure(null);
  };
  const problemIn = (field: FieldName) => (problem?.field === field ? problem.text : undefined);
  const showProblem = (field: FieldName, text: string) => {
    setProblem({ field, text });
    formRef.current?.querySelector<HTMLElement>(`#file-${field}`)?.focus();
  };

  const close = () => {
    if (saving) return;
    if (isChanged) setLeaving(true);
    else onClose();
  };

  const pick = (next: File) => {
    const text = fileProblem(next, kind.extensions);
    if (text) return showProblem('file', text);
    setPicked(next);
    setProblem(null);
    setFailure(null);
  };

  const save = async () => {
    // Enter in a field would get here behind the question.
    if (saving || leaving) return;
    setFailure(null);
    const title = draft.title.trim();
    if (title.length < 2) return showProblem('title', 'Give it a title of at least 2 characters.');
    if (!file && !picked) return showProblem('file', 'Choose a file.');
    if (kind.update && !/^\d{1,6}$/.test(draft.place.trim())) return showProblem('place', 'Use a whole number, like 1.');
    setProblem(null);
    setSaving(true);

    const form = new FormData();
    form.append('title', title);
    form.append('description', draft.description.trim());
    if (kind.update) form.append('order_index', draft.place.trim());
    if (picked) form.append('file', picked);
    try {
      if (file && kind.update) await kind.update(groupId, file.id, form);
      else await kind.create(groupId, form);
      toast.showSuccess(file ? 'Your changes are saved' : `${title} is added`);
      onSaved();
      if (isOpen.current) onClose();
    } catch (error) {
      console.error(`Failed to save the ${kind.one}:`, error);
      const isUnknown = axios.isAxiosError(error) && !error.response;
      const what = file ? 'Your changes' : `The ${kind.one}`;
      const title = `${what} ${isUnknown ? 'may not be' : file ? "weren't" : "wasn't"} saved.`;
      const reason = !isUnknown
        ? whyNot(error)
        : `The connection dropped before we heard back. ${
            file ? 'You can save again.' : `Look in the list before you try again, or the ${kind.one} can be there twice.`
          }`;
      if (isUnknown) onSaved();
      if (!isOpen.current) {
        toast.showError(`${title} ${reason}`);
        return;
      }
      setSaving(false);
      setFailure({ title, reason });
    }
  };

  const shownFile = picked
    ? { name: picked.name, size: picked.size }
    : file && { name: file.file_name, size: file.file_size };
  const saveLabel = file ? 'Save changes' : `${kind.verb} ${kind.one}`;

  return (
    <BottomSheet
      isOpen
      onClose={close}
      title={file ? `Edit ${kind.one}` : `${kind.verb} a ${kind.one}`}
      action={<button type="button" className="nl-text-button" disabled={saving} onClick={close}>Cancel</button>}
      footer={
        leaving ? (
          <ConfirmFooter
            question={file ? 'Close without saving your changes?' : `Close without adding this ${kind.one}?`}
            confirmLabel="Close"
            cancelLabel="Keep editing"
            onConfirm={onClose}
            onCancel={() => setLeaving(false)}
          />
        ) : (
          <>
            {failure && <Notice tone="danger" title={failure.title} role="alert"><p>{failure.reason}</p></Notice>}
            <button type="submit" form="nl-file-form" className="nl-button nl-button--main nl-files__save" aria-disabled={saving || undefined}>
              {saving ? (picked ? 'Uploading…' : 'Saving…') : saveLabel}
            </button>
          </>
        )
      }
    >
      <form
        ref={formRef}
        id="nl-file-form"
        className="nl-fields"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Field id="file-title" label="Title" required count={{ now: draft.title.length, max: MAX_TITLE }} problem={problemIn('title')}>
          {(control) => (
            <input {...control} type="text" autoComplete="off" maxLength={MAX_TITLE} value={draft.title} readOnly={saving} onChange={(e) => change({ title: e.target.value })} />
          )}
        </Field>
        <Field id="file-description" label="Description" count={{ now: draft.description.length, max: MAX_DESCRIPTION }}>
          {(control) => (
            <textarea
              {...control}
              rows={3}
              maxLength={MAX_DESCRIPTION}
              placeholder={`What the ${kind.one} covers (optional)`}
              value={draft.description}
              readOnly={saving}
              onChange={(e) => change({ description: e.target.value })}
            />
          )}
        </Field>
        <Field id="file-file" label="File" required={!file} hint={kind.fileHint} problem={problemIn('file')}>
          {(control) => (
            <>
              <input
                ref={inputRef}
                type="file"
                hidden
                accept={kind.extensions.map((extension) => `.${extension}`).join()}
                aria-label="File"
                onChange={(e) => {
                  const next = e.target.files?.[0];
                  e.target.value = ''; // so the same one can be picked again
                  if (next) pick(next);
                }}
              />
              {shownFile ? (
                <div className="nl-files__picked">
                  <span className="nl-files__icon"><FileIcon /></span>
                  <span className="nl-list__what">
                    <strong>{shownFile.name}</strong>
                    <span className="nl-card__meta">{fileKind(shownFile.name)} · {fileSize(shownFile.size)}</span>
                  </span>
                  <button {...control} type="button" className="nl-text-button" aria-label="Change the file" disabled={saving} onClick={() => inputRef.current?.click()}>
                    Change
                  </button>
                </div>
              ) : (
                <button {...control} type="button" className="nl-button" onClick={() => inputRef.current?.click()}>
                  <FileIcon />
                  Choose a {kind.extensions.length === 2 ? 'PDF or Word' : 'PDF, Word or Excel'} file
                </button>
              )}
            </>
          )}
        </Field>
        {kind.update && (
          <Field
            id="file-place"
            label="Place in the list"
            hint={`Lower numbers show first.${file ? '' : ' Leave it as is to add it at the end.'}`}
            problem={problemIn('place')}
          >
            {(control) => (
              <input {...control} type="text" inputMode="numeric" autoComplete="off" value={draft.place} readOnly={saving} onChange={(e) => change({ place: e.target.value })} />
            )}
          </Field>
        )}
      </form>
    </BottomSheet>
  );
};

export default FileSheet;
