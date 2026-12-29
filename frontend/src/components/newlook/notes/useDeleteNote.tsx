import { animalCommentsApi } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import { useConfirmDialog } from '../../../hooks/useConfirmDialog';
import { useToast } from '../../../hooks/useToast';
import ConfirmDialog from '../../ConfirmDialog';
import { forgetDeleted } from './justSaved';

// Deletes a note from its card, after asking. The dialog goes on the page.
export function useDeleteNote(groupId: number, onDeleted: (noteId: number) => void) {
  const { user } = useAuth();
  const toast = useToast();
  const { confirmDialog, openConfirmDialog, closeConfirmDialog } = useConfirmDialog();

  const askToDelete = (animalId: number, noteId: number) =>
    openConfirmDialog('Delete note', 'Are you sure you want to delete this note?', async () => {
      try {
        await animalCommentsApi.delete(groupId, animalId, noteId);
        if (user) forgetDeleted(user.public_id, noteId);
        onDeleted(noteId);
      } catch (err) {
        console.error('Failed to delete the note:', err);
        toast.showError("Couldn't delete the note. Please try again.");
      }
    });

  const deleteDialog = (
    <ConfirmDialog
      isOpen={confirmDialog.isOpen}
      title={confirmDialog.title}
      message={confirmDialog.message}
      variant="danger"
      confirmLabel="Delete"
      onConfirm={confirmDialog.onConfirm}
      onCancel={closeConfirmDialog}
    />
  );

  return { askToDelete, deleteDialog };
}
