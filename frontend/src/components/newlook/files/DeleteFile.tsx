import React, { useState } from 'react';
import axios from 'axios';
import { useToast } from '../../../hooks/useToast';
import BottomSheet from '../BottomSheet';
import { problemOf } from '../problemOf';
import { useIsOpen } from '../useIsOpen';
import type { FileListKind, GroupFile } from './fileLists';

interface DeleteFileProps {
  kind: FileListKind;
  groupId: number;
  file: GroupFile;
  onDeleted: () => void;
  // The answer got lost, so it may be deleted.
  onUnknown: () => void;
}

const DeleteFile: React.FC<DeleteFileProps> = ({ kind, groupId, file, onDeleted, onUnknown }) => {
  const toast = useToast();
  const isOpen = useIsOpen();
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const remove = async () => {
    setDeleting(true);
    try {
      await kind.remove(groupId, file.id).catch((error) => {
        // Someone else did, or it was us and the answer got lost.
        if (!axios.isAxiosError(error) || error.response?.status !== 404) throw error;
      });
      toast.showSuccess(`${file.title} is deleted`);
      if (isOpen.current) onDeleted();
    } catch (error) {
      console.error(`Failed to delete the ${kind.one}:`, error);
      setDeleting(false);
      if (axios.isAxiosError(error) && !error.response) {
        toast.showError(`The connection dropped, so ${file.title} may be deleted or not.`);
        onUnknown();
      } else {
        toast.showError(problemOf(error, `Couldn't delete ${file.title}. Please try again.`));
      }
    }
  };

  return (
    <>
      <button type="button" className="nl-button nl-button--danger" onClick={() => setAsking(true)}>Delete</button>
      <BottomSheet
        isOpen={asking}
        onClose={() => !deleting && setAsking(false)}
        title={`Delete this ${kind.one}?`}
        footer={
          <div className="nl-confirm__buttons">
            <button type="button" className="nl-button" disabled={deleting} onClick={() => setAsking(false)}>Keep it</button>
            <button type="button" className="nl-button nl-button--danger" disabled={deleting} onClick={remove}>
              {deleting ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        }
      >
        <p className="nl-sheet-text">
          This deletes {file.title} for everyone{kind.view === 'protocols' && ', and takes it off every animal that uses it'}. You can't undo it.
        </p>
      </BottomSheet>
    </>
  );
};

export default DeleteFile;
