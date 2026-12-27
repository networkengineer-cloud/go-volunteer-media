import React, { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useToast } from '../../../hooks/useToast';
import { markTold, removeUploads, restoreUploads, useUploads } from './uploads';

// Tells how the uploads went to people who are on another page by then. The
// animal's photos page tells it itself.
const UploadNotices: React.FC<{ publicId: string }> = ({ publicId }) => {
  const toast = useToast();
  const { pathname } = useLocation();
  const uploads = useUploads(publicId);

  useEffect(() => {
    restoreUploads(publicId);
  }, [publicId]);

  useEffect(() => {
    const isHere = ({ groupId, animalId }: { groupId: number; animalId: number }) =>
      pathname === `/groups/${groupId}/animals/${animalId}/photos`;
    const ended = uploads.filter(({ status }) => status === 'done' || status === 'failed');
    const untold = ended.filter(({ told }) => !told);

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
    const over = ended.filter((upload) => upload.status === 'done' && !isHere(upload));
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
