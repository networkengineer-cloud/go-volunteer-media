import type { User } from '../../../api/client';
import { isPhoneNumber } from '../../../utils/phoneNumber';
import { usernameProblem } from '../accountFields';

export interface SettingsDraft {
  username: string; // only site admins can change it
  first_name: string;
  last_name: string;
  email: string;
  phone_number: string;
  hide_email: boolean;
  hide_phone_number: boolean;
  email_notifications_enabled: boolean;
  show_length_of_stay: boolean;
}

// What the API saves in one request each.
export const PROFILE = ['username', 'first_name', 'last_name', 'email', 'phone_number', 'hide_email', 'hide_phone_number'] as const;
export const PREFERENCES = ['email_notifications_enabled', 'show_length_of_stay'] as const;

export const draftOf = (user: User): SettingsDraft => ({
  username: user.username,
  first_name: user.first_name ?? '',
  last_name: user.last_name ?? '',
  email: user.email,
  phone_number: user.phone_number ?? '',
  hide_email: user.hide_email ?? false,
  hide_phone_number: user.hide_phone_number ?? false,
  email_notifications_enabled: user.email_notifications_enabled ?? false,
  show_length_of_stay: user.show_length_of_stay ?? false,
});

export const hasChanged = (draft: SettingsDraft, saved: SettingsDraft, fields: readonly (keyof SettingsDraft)[]) =>
  fields.some((field) => draft[field] !== saved[field]);

export type Problems = Partial<Record<'username' | 'email' | 'phone_number', string>>;

export function problemsOf(draft: SettingsDraft, saved: SettingsDraft): Problems {
  const problems: Problems = {};
  // One from before today's rules doesn't keep you from changing the rest.
  const username = draft.username !== saved.username && usernameProblem(draft.username);
  if (username) problems.username = username;
  if (!draft.email.trim()) problems.email = 'Enter your email address.';
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim())) problems.email = "This doesn't look like an email address.";
  // One that an admin saved in another form doesn't keep you from changing the rest.
  const phone = draft.phone_number.trim();
  if (phone && phone !== saved.phone_number) {
    if (!isPhoneNumber(phone)) problems.phone_number = 'Enter all 10 digits, like (123) 456-7890.';
    else if (phone.length > 20) problems.phone_number = 'Leave out some spaces or dashes. It can have 20 characters.';
  }
  return problems;
}
