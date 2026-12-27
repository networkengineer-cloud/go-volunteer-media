import React, { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useToast } from '../../../hooks/useToast';
import { removeOldUnsentNotes, tellUnsentNotes } from '../../../utils/unsentNote';
import { markTold, removeUploads, restoreUploads, useUploads } from './uploads';
import type { Upload } from './uploads';

// Tells how the uploads went to people who are on another page by then. The
// animal's photos page tells it itself. Also tells about quick notes that were
// stopped because their author signed out.
const UploadNotices: React.FC<{ publicId: string }> = ({ publicId }) => {
  const toast = useToast();
  const { pathname } = useLocation();
  const uploads = useUploads(publicId);

  useEffect(() => {
    restoreUploads(publicId);
    removeOldUnsentNotes(publicId);
    for (const name of tellUnsentNotes(publicId)) {
      toast.showError(`Your note for ${name} wasn't saved. Write a quick note for ${name} to get its text back.`);
    }
  }, [publicId, toast]);

  useEffect(() => {
    const isHere = ({ groupId, animalId }: Upload) => pathname === `/groups/${groupId}/animals/${animalId}/photos`;
    const ended = uploads.filter(({ status }) => status === 'done' || status === 'failed');
    // Elsewhere, once all of that animal's are through: one message, not one each.
    const busyWith = new Set(uploads.filter((upload) => !ended.includes(upload)).map(({ animalId }) => animalId));
    const untold = ended.filter((upload) => !upload.told && (isHere(upload) || !busyWith.has(upload.animalId)));

    for (const status of ['done', 'failed'] as const) {
      const elsewhere = untold.filter((upload) => upload.status === status && !isHere(upload));
      for (const name of new Set(elsewhere.map(({ animalName }) => animalName))) {
        const count = elsewhere.filter(({ animalName }) => animalName === name).length;
        if (status === 'done') toast.showSuccess(count === 1 ? `Photo added to ${name}` : `${count} photos added to ${name}`);
        else {
          toast.showError(
            `${count === 1 ? 'A photo' : `${count} photos`} of ${name} didn't upload. Try again on ${name}'s photos page.`);
        }
      }
    }
    if (untold.length > 0) markTold(untold.map(({ id }) => id));
    // Nobody needs these any more once their page is left.
    const over = ended.filter((upload) => upload.status === 'done' && !isHere(upload) && (upload.told || untold.includes(upload)));
    if (over.length > 0) removeUploads(over.map(({ id }) => id));
  }, [uploads, pathname, toast]);

  // Closing the app now would lose these.
  const isAtRisk = uploads.some(({ status, kept }) => status !== 'done' && !kept);
  useEffect(() => {
    if (!isAtRisk) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isAtRisk]);

  return null;
};

export default UploadNotices;
