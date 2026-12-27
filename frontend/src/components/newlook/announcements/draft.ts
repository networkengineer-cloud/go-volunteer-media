export interface AnnouncementDraft {
  title: string;
  message: string;
  imageUrl: string;
  email: boolean;
  groupMe: boolean;
}

export const EMPTY_DRAFT: AnnouncementDraft = { title: '', message: '', imageUrl: '', email: true, groupMe: false };

export const isEmpty = ({ title, message, imageUrl }: AnnouncementDraft) => !title.trim() && !message.trim() && !imageUrl;

// What someone was writing, for as long as the tab is open: Back or a reload
// doesn't lose it. By person, as people share devices.
const keyOf = (publicId: string, groupId: number) => `announcementDraft:${publicId}:${groupId}`;

export function readDraft(publicId: string, groupId: number): AnnouncementDraft {
  try {
    return { ...EMPTY_DRAFT, ...JSON.parse(sessionStorage.getItem(keyOf(publicId, groupId)) ?? '{}') };
  } catch {
    return EMPTY_DRAFT;
  }
}

export function storeDraft(publicId: string, groupId: number, draft: AnnouncementDraft) {
  try {
    if (isEmpty(draft)) sessionStorage.removeItem(keyOf(publicId, groupId));
    else sessionStorage.setItem(keyOf(publicId, groupId), JSON.stringify(draft));
  } catch (error) {
    // The browser has no room for it. It is still on the page.
    console.error('Failed to keep the draft:', error);
  }
}
