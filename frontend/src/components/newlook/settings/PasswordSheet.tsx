import React, { useRef, useState } from 'react';
import axios from 'axios';
import { authApi } from '../../../api/client';
import type { User } from '../../../api/client';
import { useToast } from '../../../hooks/useToast';
import { getPasswordStrength } from '../../../utils/passwordStrength';
import BottomSheet from '../BottomSheet';
import Field from '../Field';
import Notice from '../Notice';
import { whyNot } from '../photos/uploads';
import { useIsOpen } from '../useIsOpen';

type PasswordName = 'current' | 'next' | 'again';

interface PasswordInputProps {
  id: string;
  label: string;
  autoComplete: 'current-password' | 'new-password';
  hint?: string;
  problem?: string;
  value: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}

const PasswordInput: React.FC<PasswordInputProps> = ({ id, label, autoComplete, hint, problem, value, readOnly, onChange }) => {
  const [isShown, setIsShown] = useState(false);
  return (
    <Field id={id} label={label} hint={hint} problem={problem}>
      {(control) => (
        <span className="nl-field__clearable nl-settings__password">
          <input
            {...control}
            type={isShown ? 'text' : 'password'}
            autoComplete={autoComplete}
            autoCapitalize="none"
            spellCheck={false}
            value={value}
            readOnly={readOnly}
            onChange={(e) => onChange(e.target.value)}
          />
          <button
            type="button"
            className="nl-field__clear"
            aria-label={`${isShown ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
            onClick={() => setIsShown(!isShown)}
          >
            {isShown ? 'Hide' : 'Show'}
          </button>
        </span>
      )}
    </Field>
  );
};

const IDS: Record<PasswordName, string> = { current: 'current-password', next: 'new-password', again: 'confirm-password' };
const DIFFERENT = "This doesn't match the first one.";

const PasswordSheet: React.FC<{ user: User; onClose: () => void }> = ({ user, onClose }) => {
  const toast = useToast();
  const isOpen = useIsOpen();
  const formRef = useRef<HTMLFormElement>(null);
  const [passwords, setPasswords] = useState<Record<PasswordName, string>>({ current: '', next: '', again: '' });
  const [problems, setProblems] = useState<Partial<Record<PasswordName, string>>>({});
  const [failure, setFailure] = useState<{ title: string; reason: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const { current, next, again } = passwords;

  const field = (name: PasswordName) => ({
    id: IDS[name],
    value: passwords[name],
    problem: problems[name],
    readOnly: saving,
    onChange: (value: string) => {
      setPasswords({ ...passwords, [name]: value });
      setProblems({ ...problems, [name]: undefined });
      // It takes up much of a small phone.
      setFailure(null);
    },
  });

  const showProblem = (name: PasswordName, problem: string) => {
    setProblems({ [name]: problem });
    formRef.current?.querySelector<HTMLElement>(`#${IDS[name]}`)?.focus();
  };

  const save = async () => {
    if (saving) return;
    setFailure(null);
    if (!current) return showProblem('current', 'Enter your current password.');
    // The server counts characters for the least, and bytes for the most.
    if ([...next].length < 8) return showProblem('next', 'Use at least 8 characters.');
    if (new TextEncoder().encode(next).length > 72) {
      return showProblem('next', 'This is too long. Use at most 72 characters, or fewer with accents or emoji.');
    }
    if (next === current) return showProblem('next', 'This is your current password. Choose another one.');
    if (next !== again) return showProblem('again', DIFFERENT);
    setProblems({});
    setSaving(true);
    try {
      await authApi.changePassword(user.id, current, next);
      toast.showSuccess('Your password is changed');
      if (isOpen.current) onClose();
    } catch (error) {
      console.error('Failed to change the password:', error);
      const isUnknown = axios.isAxiosError(error) && !error.response;
      const title = isUnknown ? 'Your password may have changed.' : "Your password wasn't changed.";
      const reason = isUnknown
        ? 'The connection dropped before we heard back. If you have to log in, try the new password first.'
        : whyNot(error);
      if (!isOpen.current) {
        toast.showError(`${title} ${reason}`);
        return;
      }
      setSaving(false);
      if (/current password/i.test(reason)) showProblem('current', reason);
      else setFailure({ title, reason });
    }
  };

  const strength = next && getPasswordStrength(next).label.toLowerCase();
  // Said while typing once it is as long as the first.
  const isDifferent = again !== '' && again.length >= next.length && again !== next;

  return (
    <BottomSheet
      isOpen
      onClose={onClose}
      title="Change password"
      footer={
        <>
          {/* Here it is in view on small phones too. */}
          {failure && <Notice tone="danger" title={failure.title} role="alert"><p>{failure.reason}</p></Notice>}
          <button type="submit" form="nl-password-form" className="nl-button nl-button--main nl-settings__save-password" aria-disabled={saving || undefined}>
            {saving ? 'Saving…' : 'Save password'}
          </button>
        </>
      }
    >
      <form
        ref={formRef}
        id="nl-password-form"
        className="nl-fields"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <p className="nl-field__hint">You stay signed in here. Your other devices are signed out.</p>
        {/* Tells password managers whose password it is. */}
        <input type="text" autoComplete="username" value={user.username} readOnly hidden />
        <PasswordInput {...field('current')} label="Current password" autoComplete="current-password" />
        <PasswordInput
          {...field('next')}
          label="New password"
          autoComplete="new-password"
          hint={`At least 8 characters.${strength ? ` Strength: ${strength}.` : ''}`}
        />
        <PasswordInput
          {...field('again')}
          problem={problems.again ?? (isDifferent ? DIFFERENT : undefined)}
          label="Type it again"
          autoComplete="new-password"
        />
      </form>
    </BottomSheet>
  );
};

export default PasswordSheet;
