import React, { useState } from 'react';
import axios from 'axios';
import { scheduleApi } from '../../../api/client';
import { useToast } from '../../../hooks/useToast';
import BottomSheet from '../BottomSheet';

interface ReminderSheetProps {
  groupId: number;
  onClose: () => void;
}

// For group admins. It asks first, as a message to the whole group can't be
// taken back.
const ReminderSheet: React.FC<ReminderSheetProps> = ({ groupId, onClose }) => {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    try {
      const { data } = await scheduleApi.sendCoverageReminder(groupId);
      if (data.email_queued || data.groupme_queued) toast.showSuccess(data.message);
      else toast.showError(data.message);
    } catch (error) {
      console.error('Failed to send the reminder:', error);
      toast.showError((axios.isAxiosError(error) && error.response?.data?.error) || "Couldn't send the reminder. Please try again.");
    }
    onClose();
  };

  return (
    <BottomSheet
      isOpen
      onClose={() => !busy && onClose()}
      title="Send a reminder?"
      footer={
        <div className="nl-confirm__stack">
          <button type="button" className="nl-button nl-button--main" disabled={busy} onClick={send}>Send reminder</button>
          <button type="button" className="nl-button nl-button--plain" disabled={busy} onClick={onClose}>Not now</button>
        </div>
      }
    >
      <p className="nl-sheet-text">
        This messages the whole group about every shift that still needs cover: by email to those who have notifications on,
        and in GroupMe if the group uses it. You can't take it back.
      </p>
    </BottomSheet>
  );
};

export default ReminderSheet;
