// Users API (admin)
// TODO: Implement proper pagination in admin UI; limit=100 is a temporary workaround
export const usersApi = {
  getAll: () => api.get<PaginatedResponse<User>>('/admin/users?limit=100'),
  getPage: (page: { limit: number; offset: number }, signal?: AbortSignal) =>
    api.get<PaginatedResponse<User>>('/admin/users', { params: page, signal }),
  create: (data: { username: string; first_name?: string; last_name?: string; email: string; password?: string; is_admin?: boolean; group_ids?: number[]; send_setup_email?: boolean }) =>
    api.post<CreateUserResponse>('/admin/users', data),
  update: (userId: number, data: { username?: string; first_name?: string; last_name?: string; email: string; phone_number?: string }) =>
    api.put<User>(`/admin/users/${userId}`, data),
  promote: (userId: number) => api.post(`/admin/users/${userId}/promote`),
  demote: (userId: number) => api.post(`/admin/users/${userId}/demote`),
  delete: (userId: number) => api.delete(`/admin/users/${userId}`),
  assignGroup: (userId: number, groupId: number) => api.post(`/admin/users/${userId}/groups/${groupId}`),
  removeGroup: (userId: number, groupId: number) => api.delete(`/admin/users/${userId}/groups/${groupId}`),
  getDeleted: () => api.get<User[]>('/admin/users/deleted'),
  restore: (userId: number) => api.post(`/admin/users/${userId}/restore`),
  resetPassword: (userId: number, newPassword: string) => api.post(`/users/${userId}/reset-password`, { new_password: newPassword }),
  resendInvitation: (userId: number) => api.post(`/users/${userId}/resend-invitation`),
  unlock: (userId: number) => api.post<{ message: string; user: User }>(`/users/${userId}/unlock`),
};

// Connecting Claude (MCP pilot). params is the OAuth request Claude sent the
// browser here with, passed on unchanged.
export interface ClaudeAuthorization {
  username: string;
  redirect_host: string; // where approving sends the user
  is_local: boolean; // true for an app on this computer (Claude Code)
}

export const claudeAuthorizationApi = {
  get: (params: Record<string, string>) => api.get<ClaudeAuthorization>('/oauth/authorize', { params }),
  decide: (params: Record<string, string>, approve: boolean) =>
    api.post<{ redirect_url: string }>('/oauth/authorize', { ...params, approve }),
};

// API Tokens (admin, self-service — each admin manages only their own)
export const apiTokensApi = {
  list: () => api.get<ApiToken[]>('/admin/api-tokens'),
  create: (data: { name: string; expires_at: string }) =>
    api.post<CreatedApiToken>('/admin/api-tokens', data),
  revoke: (tokenId: number) => api.delete(`/admin/api-tokens/${tokenId}`),
};

// Group Admin API (accessible by site admins and group admins)
export const groupAdminApi = {
  // Promote a user to group admin (site admins and group admins can do this for their groups)
  promoteToGroupAdmin: (groupId: number, userId: number) => api.post(`/groups/${groupId}/admins/${userId}`),
  // Demote a user from group admin (site admins and group admins can do this for their groups)
  demoteFromGroupAdmin: (groupId: number, userId: number) => api.delete(`/groups/${groupId}/admins/${userId}`),
  // Add a user to a group (site admins and group admins can do this for their groups)
  addMemberToGroup: (groupId: number, userId: number) => api.post(`/groups/${groupId}/members/${userId}`),
  // Remove a user from a group (site admins and group admins can do this for their groups)
  removeMemberFromGroup: (groupId: number, userId: number) => api.delete(`/groups/${groupId}/members/${userId}`),
  // Create a new user (group admins can create users and assign them to groups they admin)
  createUser: (data: { username: string; first_name?: string; last_name?: string; email: string; password?: string; send_setup_email?: boolean; group_ids: number[] }) =>
    api.post<CreateUserResponse>('/users', data),
  // Update a user (group admins can update users in groups they admin)
  updateUser: (userId: number, data: { username?: string; first_name?: string; last_name?: string; email: string; phone_number?: string }) =>
    api.put<User>(`/users/${userId}`, data),
  // Delete a user (group admins can delete non-admin users in groups they admin)
  deleteUser: (userId: number) => api.delete(`/users/${userId}`),
};
import axios from 'axios';
import { clearPreviewRoleState } from '../utils/previewRole';
import { markSessionExpired } from '../utils/sessionToken';

const api = axios.create({
  baseURL: '/api',
});

// Add token to requests if available
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) {
    config.headers.Authorization = 'Bearer ' + token;
  }
  return config;
});

// Handle 401 responses (expired/invalid token)
api.interceptors.response.use(
  (response) => response,
  (error) => {
    // From /login it means a wrong password, not that a session has ended.
    if (error.response?.status === 401 && error.config?.url !== '/login') {
      // The refused token may have been replaced while this request was pending
      // (another tab logged in, or the password changed). Keep the new one.
      const stored = localStorage.getItem('token');
      const sent = error.config?.headers?.Authorization;
      if (stored && sent && sent !== 'Bearer ' + stored) return Promise.reject(error);

      // Clear invalid token. Other tabs act as soon as it goes, so say why first.
      markSessionExpired(true);
      localStorage.removeItem('token');
      clearPreviewRoleState();

      // Redirect to login if not already there
      if (window.location.pathname !== '/login') {
        // Store the current path to redirect back after login
        const currentPath = window.location.pathname + window.location.search;
        if (currentPath !== '/' && currentPath !== '/login') {
          sessionStorage.setItem('redirectAfterLogin', currentPath);
        }
        window.location.href = '/login?expired=true';
      }
    }
    return Promise.reject(error);
  }
);

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

// Who wrote, uploaded, requested or claimed something. Contact details are only
// on the members list and profiles, never here.
export interface Author {
  id: number;
  public_id?: string; // As on User; missing if the user was deleted
  username: string;
  first_name: string;
  last_name: string;
}

// A user's whole account: your own, or one you manage
export interface User {
  id: number;
  public_id: string; // Random UUID; use instead of the numeric id outside the app
  username: string;
  first_name?: string;
  last_name?: string;
  email: string;
  phone_number?: string;
  hide_email?: boolean;
  hide_phone_number?: boolean;
  is_admin: boolean;
  is_group_admin?: boolean; // True if user is group admin of at least one group
  default_group_id?: number;
  groups?: Group[];
  created_at?: string; // Only in admin-scoped responses and on GET /me
  deleted_at?: string | null;
  requires_password_setup?: boolean; // True if user hasn't completed initial password setup
  last_login?: string;
  email_notifications_enabled?: boolean;
  show_length_of_stay?: boolean;
  // Only on GET /me: whether to offer the "Try the new look" switch (see utils/newLook)
  new_look_available?: boolean;
  // Lockout fields — only present in admin-scoped responses
  locked_until?: string | null;
  failed_login_attempts?: number;
}

export interface ApiToken {
  id: number;
  name: string;
  token_prefix: string;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
}

export interface CreatedApiToken extends ApiToken {
  token: string; // one-time plaintext value — only present on the create response
}

// User creation response - backend returns different formats depending on setup email
// Using discriminated union for type safety:
// - When send_setup_email=false: returns User directly
// - When send_setup_email=true: returns wrapped response with optional message/warning
export type CreateUserResponse = 
  | User  // Direct user object when password provided
  | { user: User; message?: string; warning?: string };  // Wrapped response with setup email

// GroupMember represents a user's membership in a group with admin status
export interface GroupMember {
  user_id: number;
  public_id: string | null; // Random UUID, as on User; null if the user was deleted
  username: string;
  first_name?: string;
  last_name?: string;
  email: string;
  phone_number?: string;
  is_group_admin: boolean;
  is_site_admin: boolean;
  skill_tags: UserSkillTag[];
  last_login?: string;
  requires_password_setup?: boolean;
}

export interface UserSkillTag {
  id: number;
  group_id: number;
  name: string;
  color: string;
  created_at: string;
}

export interface Group {
  id: number;
  name: string;
  description: string;
  image_url: string;
  hero_image_url: string;
  has_protocols: boolean;
  scheduling_enabled: boolean;
  weekly_coverage_reminder_enabled?: boolean;
  groupme_bot_id?: string; // Only present in admin responses; hidden from regular group members
  groupme_enabled: boolean;
}

// GroupMembership represents the current user's membership status in a group
export interface GroupMembership {
  user_id: number;
  group_id: number;
  is_member: boolean;
  is_group_admin: boolean;
  is_site_admin: boolean;
}

export interface Protocol {
  id: number;
  group_id: number;
  title: string;
  content: string;
  image_url: string;
  order_index: number;
  created_at: string;
  updated_at: string;
}

export interface Script {
  id: number;
  group_id: number;
  title: string;
  description: string;
  order_index: number;
  file_url: string;
  file_name: string;
  file_type: string;
  file_size: number;
  file_uploaded_by_user_id?: number;
  created_at: string;
  updated_at: string;
}

export interface AnimalNameHistory {
  id: number;
  created_at: string;
  animal_id: number;
  old_name: string;
  new_name: string;
  changed_by: number;
}

export interface AnimalBQIncident {
  id: number;
  animal_id: number;
  incident_details: string;
  start_date: string;
  end_date: string | null;
  created_at: string;
}

export interface Animal {
  id: number;
  group_id: number;
  name: string;
  species: string;
  breed: string;
  age: number;
  estimated_birth_date?: string;
  description: string;
  trainer_notes?: string;
  image_url: string;
  status: string;
  arrival_date?: string;
  foster_start_date?: string;
  quarantine_start_date?: string;
  quarantine_end_date?: string;
  quarantine_approval_status?: '' | 'requested' | 'granted';
  quarantine_incident_details?: string;
  quarantine_approval_date?: string;
  archived_date?: string;
  last_status_change?: string;
  is_returned: boolean;
  image_count?: number;
  video_count?: number;
  protocol_document_url?: string;
  protocol_document_name?: string;
  protocol_document_type?: string;
  protocol_document_size?: number;
  protocol_document_user_id?: number;
  tags?: AnimalTag[];
  name_history?: AnimalNameHistory[];
  bq_incidents?: AnimalBQIncident[];
  scripts?: Script[];
}

export interface Update {
  id: number;
  group_id: number;
  user_id: number;
  title: string;
  content: string;
  image_url: string;
  send_email: boolean;
  send_groupme: boolean;
  created_at: string;
  user?: Author;
}

export interface Announcement {
  id: number;
  user_id: number;
  group_id?: number; // only for that group; without it for the whole site
  title: string;
  content: string;
  send_email: boolean;
  send_groupme: boolean;
  created_at: string;
  user?: Author;
}

export interface AnimalImage {
  id: number;
  animal_id: number;
  user_id: number;
  image_url: string;
  caption: string;
  is_profile_picture: boolean;
  width: number;
  height: number;
  file_size: number;
  created_at: string;
  deleted_at?: string | null;
  user?: Author;
}

export interface AnimalVideo {
  id: number;
  animal_id: number;
  user_id: number;
  video_url: string;
  thumbnail_url: string;
  mime_type: string;
  caption: string;
  duration_seconds: number;
  file_size: number;
  created_at: string;
  user?: Author;
}

export interface AnimalMedia {
  images: AnimalImage[];
  videos: AnimalVideo[];
}

export interface AnimalComment {
  id: number;
  animal_id: number;
  user_id: number;
  content: string;
  image_url: string; // The first one
  image_urls?: string[]; // All of them, when there are several
  is_edited: boolean;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
  metadata?: SessionMetadata;
  tags?: CommentTag[];
  user?: Author;
}

export interface SessionMetadata {
  session_goal?: string;
  session_outcome?: string;
  behavior_notes?: string;
  medical_notes?: string;
  session_rating?: number; // 1-5 (Poor, Fair, Okay, Good, Great)
  other_notes?: string;
  session_date?: string;       // "YYYY-MM-DD" format
  session_start_time?: string; // "HH:MM" 24-hour format
  session_end_time?: string;   // "HH:MM" 24-hour format
}

export interface CommentHistory {
  id: number;
  created_at: string;
  comment_id: number;
  content: string;
  image_url: string;
  image_urls?: string[];
  metadata?: SessionMetadata;
  edited_by: number;
  user?: Author;
}

export interface PaginatedCommentsResponse {
  comments: AnimalComment[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export type CommentPositionResponse =
  | { found: true; offset: number }
  | { found: false };

export interface CommentWithAnimal extends AnimalComment {
  animal: Animal;
}

export interface CommentTag {
  id: number;
  name: string;
  color: string;
  is_system: boolean;
  created_at: string;
}

export interface AnimalTag {
  id: number;
  name: string;
  category: string; // 'behavior' or 'walker_status'
  color: string;
  icon: string; // Unicode emoji
  created_at: string;
}

export interface DuplicateNameInfo {
  name: string;
  count: number;
  animals: Animal[];
  has_duplicates: boolean;
}

export interface CoverageRequestShift {
  id: number;
  date: string;
  hour: number;
  status: string;
  priority: string;
  claimed_by_user?: Author;
}

export interface ActivityItem {
  id: number;
  type: 'comment' | 'announcement' | 'coverage_request';
  created_at: string;
  updated_at?: string;
  user_id: number;
  user?: Author;
  content: string;
  title?: string;
  image_url?: string;
  image_urls?: string[]; // As on AnimalComment
  animal_id?: number;
  animal?: Animal;
  tags?: CommentTag[];
  metadata?: SessionMetadata;
  // For coverage_request items - one or more shifts requested together
  // (a single request, or a batch submitted at the same time).
  coverage_shifts?: CoverageRequestShift[];
}

export interface ActivityFeedResponse {
  items: ActivityItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  // Whether this server puts coverage requests in the feed at all.
  includes_coverage_requests?: boolean;
  summary?: {
    behavior_concerns_count: number;
    medical_concerns_count: number;
    poor_sessions_count: number;
  };
}

export interface GroupStatistics {
  group_id: number;
  user_count: number;
  animal_count: number;
  last_activity?: string;
}

export interface UserStatistics {
  user_id: number;
  comment_count: number;
  last_active?: string;
  animals_interacted_with: number;
}

export interface CommentTagStatistics {
  tag_id: number;
  usage_count: number;
  last_used?: string;
  most_tagged_animal_id?: number;
  most_tagged_animal_name?: string;
}

// User Profile interfaces
export interface UserProfileStatistics {
  total_comments: number;
  total_announcements: number;
  animals_interacted: number;
  most_active_group?: {
    group_id: number;
    group_name: string;
    comment_count: number;
  };
  last_active_date?: string;
}

export interface UserCommentActivity {
  id: number;
  animal_id: number;
  animal_name: string;
  group_id: number;
  group_name: string;
  content: string;
  image_url: string; // The first one
  image_urls?: string[]; // All of them, when there are several
  metadata?: SessionMetadata;
  created_at: string;
}

export interface UserAnnouncementActivity {
  id: number;
  group_id: number;
  group_name: string;
  title: string;
  content: string;
  created_at: string;
}

export interface AnimalInteraction {
  animal_id: number;
  animal_name: string;
  group_id: number;
  group_name: string;
  image_url: string;
  comment_count: number;
  last_comment_at: string;
}

export interface ProfileSkillTag {
  group_id: number;
  group_name: string;
  id: number;
  name: string;
  color: string;
}

export interface UserProfile {
  id: number;
  public_id: string; // Random UUID; use instead of the numeric id outside the app
  username: string;
  first_name?: string;
  last_name?: string;
  email?: string;  // Optional for limited profiles
  phone_number?: string;  // Optional for limited profiles
  is_admin?: boolean;  // Optional for limited/group admin profiles
  created_at?: string;  // Optional for limited profiles
  default_group_id?: number;
  groups?: Group[];  // Optional for limited profiles
  statistics?: UserProfileStatistics;  // Optional for limited/group admin profiles
  recent_comments?: UserCommentActivity[];  // Optional for limited/group admin profiles
  recent_announcements?: UserAnnouncementActivity[];  // Optional for limited/group admin profiles
  animals_interacted_with?: AnimalInteraction[];  // Optional for limited/group admin profiles
  skill_tags?: ProfileSkillTag[];
}


// Auth API
export const authApi = {
  login: (username: string, password: string) =>
    api.post<{ token: string; user: User }>('/login', { username, password }),
  
  register: (username: string, email: string, password: string) =>
    api.post<{ token: string; user: User }>('/register', { username, email, password }),
  
  getCurrentUser: () => api.get<User>('/me'),
  
  updateCurrentUserProfile: (profile: {
    username?: string;
    first_name?: string;
    last_name?: string;
    email: string;
    phone_number?: string;
    hide_email?: boolean;
    hide_phone_number?: boolean;
  }) =>
    api.put<{
      message: string;
      id: number;
      public_id: string;
      first_name?: string;
      last_name?: string;
      email: string;
      phone_number?: string;
      hide_email?: boolean;
      hide_phone_number?: boolean;
    }>('/me/profile', profile),
  
  // Shares the same endpoint as usersApi.resetPassword. When changing your own
  // password, current_password is verified server-side; admin resets omit it.
  // The change ends every session, so the response carries a new token for this
  // one, unless they logged out here or someone else logged in meanwhile.
  changePassword: async (userId: number, currentPassword: string, newPassword: string) => {
    const token = localStorage.getItem('token');
    const response = await api.post<{ message: string; token?: string }>(`/users/${userId}/reset-password`, {
      current_password: currentPassword,
      new_password: newPassword,
    });
    if (response.data.token && localStorage.getItem('token') === token) {
      localStorage.setItem('token', response.data.token);
    }
    return response;
  },

  setDefaultGroup: (groupId: number) => api.put('/default-group', { group_id: groupId }),
  
  getDefaultGroup: () => api.get<Group>('/default-group'),
  
  getEmailPreferences: () => api.get<{ email_notifications_enabled: boolean; show_length_of_stay: boolean }>('/email-preferences'),
  
  updateEmailPreferences: (emailNotificationsEnabled: boolean, showLengthOfStay: boolean) =>
    api.put<{ message: string; email_notifications_enabled: boolean; show_length_of_stay: boolean }>('/email-preferences', {
      email_notifications_enabled: emailNotificationsEnabled,
      show_length_of_stay: showLengthOfStay,
    }),
};

// Groups API
export const groupsApi = {
  getAll: () => api.get<Group[]>('/groups'),
  getById: (id: number) => api.get<Group>('/groups/' + id),
  getMembership: (id: number) => api.get<GroupMembership>('/groups/' + id + '/membership'),
  updateScheduling: (id: number, enabled: boolean) =>
    api.patch<{ scheduling_enabled: boolean }>(`/groups/${id}/scheduling`, { enabled }),
  updateWeeklyCoverageReminder: (id: number, enabled: boolean) =>
    api.patch<{ weekly_coverage_reminder_enabled: boolean }>(`/groups/${id}/weekly-coverage-reminder`, { enabled }),
  getLatestComments: (id: number, limit?: number) => {
    const params = limit ? { limit } : {};
    return api.get<CommentWithAnimal[]>('/groups/' + id + '/latest-comments', { params });
  },
  getActivityFeed: (id: number, options?: {
    limit?: number;
    offset?: number;
    // Sessions and quick notes are the two kinds of comments.
    type?: 'all' | 'comments' | 'sessions' | 'quick_notes' | 'announcements' | 'coverage_requests';
    animal?: number;
    tags?: string;
    rating?: string;
    // An instant, or a YYYY-MM-DD for that whole day at the shelter.
    from?: string;
    to?: string;
    signal?: AbortSignal;
  }) => {
    const params: Record<string, unknown> = {};
    if (options?.limit) params.limit = options.limit;
    if (options?.offset) params.offset = options.offset;
    if (options?.type && options.type !== 'all') params.type = options.type;
    if (options?.animal) params.animal = options.animal;
    if (options?.tags) params.tags = options.tags;
    if (options?.rating) params.rating = options.rating;
    if (options?.from) params.from = options.from;
    if (options?.to) params.to = options.to;
    return api.get<ActivityFeedResponse>('/groups/' + id + '/activity-feed', { params, signal: options?.signal });
  },
  create: (name: string, description: string, image_url?: string, hero_image_url?: string, has_protocols?: boolean, groupme_bot_id?: string, groupme_enabled?: boolean) =>
    api.post<Group>('/admin/groups', { name, description, image_url, hero_image_url, has_protocols, groupme_bot_id, groupme_enabled }),
  update: (id: number, name: string, description: string, image_url?: string, hero_image_url?: string, has_protocols?: boolean, groupme_bot_id?: string, groupme_enabled?: boolean) =>
    api.put<Group>('/admin/groups/' + id, { name, description, image_url, hero_image_url, has_protocols, groupme_bot_id, groupme_enabled }),
  // Requires group membership (not admin). Server filters contact info based on privacy settings.
  getMembers: (groupId: number) => api.get<GroupMember[]>(`/groups/${groupId}/members`),
  getUserSkillTags: (groupId: number) => api.get<UserSkillTag[]>(`/groups/${groupId}/user-skill-tags`),
  createUserSkillTag: (groupId: number, name: string, color: string) =>
    api.post<UserSkillTag>(`/groups/${groupId}/user-skill-tags`, { name, color }),
  updateUserSkillTag: (groupId: number, tagId: number, name: string, color: string) =>
    api.put<UserSkillTag>(`/groups/${groupId}/user-skill-tags/${tagId}`, { name, color }),
  deleteUserSkillTag: (groupId: number, tagId: number) =>
    api.delete(`/groups/${groupId}/user-skill-tags/${tagId}`),
  assignUserSkillTags: (groupId: number, userId: number, tagIds: number[]) =>
    api.put(`/groups/${groupId}/members/${userId}/skill-tags`, { tag_ids: tagIds }),
  delete: (id: number) => api.delete('/admin/groups/' + id),
  uploadImage: (file: File, options?: { timeout?: number }) => {
    const formData = new FormData();
    formData.append('image', file);
    return api.post<{ url: string }>('/admin/groups/upload-image', formData, { timeout: options?.timeout });
  },
};

// Weekly volunteer shift schedule (per group). day_of_week is 0=Sunday..6=Saturday;
// hour is the slot's start hour — valid range and duration depend on day_of_week
// (see scheduleGrid.ts's maxHourFor/slotDurationMinutes). cadence is optional on
// requests (server defaults to "weekly") and always present on responses.
export type ScheduleCadence = 'weekly' | 'biweekly_a' | 'biweekly_b';

export interface ScheduleSlot {
  day_of_week: number;
  hour: number;
  cadence?: ScheduleCadence;
}

export interface ScheduleResponse {
  slots: ScheduleSlot[];
  // Set when the save had a future effective_date: slots is then the
  // unchanged current schedule and the new one is stored as this change.
  pending_change?: { id: number; effective_date: string };
  // Set on a future-dated save that matched the schedule already planned
  // before its date, so nothing was stored.
  unchanged?: boolean;
}

// A whole-schedule change saved with a future effective date (YYYY-MM-DD).
// added/removed are relative to the schedule in force just before it.
export interface PendingScheduleChange {
  id: number;
  effective_date: string;
  slots: ScheduleSlot[];
  added: ScheduleSlot[];
  removed: ScheduleSlot[];
  created_by_user_id: number;
}

export interface PendingScheduleChangesResponse {
  changes: PendingScheduleChange[];
}

// effective_date is only sent when set: blank means "apply now".
const scheduleUpdateBody = (slots: ScheduleSlot[], effectiveDate?: string) =>
  effectiveDate ? { slots, effective_date: effectiveDate } : { slots };

export interface ScheduleOverviewMember {
  user_id: number;
  username: string;
  first_name?: string;
  last_name?: string;
  cadence?: ScheduleCadence;
  status: 'normal' | 'needs_coverage' | 'covering';
  priority?: CoverageRequestPriority;
  coverage_request_id?: number;
  claimable?: boolean;
  conflict?: boolean;
  // Whose shift it was, when status is 'covering'.
  covering_for?: Author;
}

export interface ScheduleOverviewSlot {
  date: string;
  day_of_week: number;
  hour: number;
  members: ScheduleOverviewMember[];
}

export interface ScheduleOverviewResponse {
  week_start: string;
  slots: ScheduleOverviewSlot[];
}

// One dated hour of your own. 'covered' is one that someone else has taken,
// without covered_by if that account is gone.
export interface UpcomingShift {
  date: string;
  hour: number;
  cadence?: ScheduleCadence;
  status: ScheduleOverviewMember['status'] | 'covered';
  priority?: CoverageRequestPriority;
  coverage_request_id?: number;
  covering_for?: Author;
  covered_by?: Author;
}

export interface UpcomingShiftsResponse {
  through: string;
  shifts: UpcomingShift[];
}

export type CoverageRequestPriority = 'normal' | 'optional';

export interface CoverageRequest {
  id: number;
  group_id: number;
  requested_by_user_id: number;
  date: string;
  hour: number;
  status: 'open' | 'claimed' | 'cancelled';
  priority: CoverageRequestPriority;
  claimed_by_user_id: number | null;
}

export interface CoverageRequestBatchItem {
  date: string;
  hour: number;
  priority?: CoverageRequestPriority;
}

export interface CoverageRequestBatchSkipped {
  date: string;
  hour: number;
  reason: string;
}

export interface CoverageRequestBatchResult {
  created: CoverageRequest[];
  skipped: CoverageRequestBatchSkipped[];
}

export interface CoverageRequestListItem {
  id: number;
  group_id: number;
  requested_by_user_id: number;
  requested_by_name: string;
  date: string;
  hour: number;
  priority: CoverageRequestPriority;
  claimable: boolean;
}

export interface CoverageRequestCancelBatchSkipped {
  id: number;
  reason: string;
}

export interface CoverageRequestCancelBatchResult {
  cancelled: CoverageRequest[];
  skipped: CoverageRequestCancelBatchSkipped[];
}

export interface CoverageRequestClaimBatchSkipped {
  id: number;
  reason: string;
}

export interface CoverageRequestClaimBatchResult {
  claimed: CoverageRequest[];
  skipped: CoverageRequestClaimBatchSkipped[];
}

export interface ReassignShiftsBatchSkipped {
  hour: number;
  reason: string;
}

export interface ReassignShiftsBatchResult {
  created: CoverageRequest[];
  skipped: ReassignShiftsBatchSkipped[];
}

export interface SendCoverageReminderResult {
  request_count: number;
  email_queued: boolean;
  groupme_queued: boolean;
  message: string;
}

export const scheduleApi = {
  // date (YYYY-MM-DD) returns the schedule in force on that day, pending
  // changes due by then included; omitted means today.
  getMine: (groupId: number, options?: { signal?: AbortSignal; date?: string }) =>
    api.get<ScheduleResponse>(`/groups/${groupId}/schedule/me`, {
      params: options?.date ? { date: options.date } : undefined,
      signal: options?.signal,
    }),
  updateMine: (groupId: number, slots: ScheduleSlot[], effectiveDate?: string) =>
    api.put<ScheduleResponse>(`/groups/${groupId}/schedule/me`, scheduleUpdateBody(slots, effectiveDate)),
  // Your own dated hours from today, that many weeks ahead (4 if omitted, 53 at most).
  getMyUpcoming: (groupId: number, options?: { signal?: AbortSignal; weeks?: number }) =>
    api.get<UpcomingShiftsResponse>(`/groups/${groupId}/schedule/me/upcoming`, {
      params: options?.weeks ? { weeks: options.weeks } : undefined,
      signal: options?.signal,
    }),
  getForMember: (groupId: number, userId: number, options?: { signal?: AbortSignal; date?: string }) =>
    api.get<ScheduleResponse>(`/groups/${groupId}/schedule/${userId}`, {
      params: options?.date ? { date: options.date } : undefined,
      signal: options?.signal,
    }),
  updateForMember: (groupId: number, userId: number, slots: ScheduleSlot[], effectiveDate?: string) =>
    api.put<ScheduleResponse>(`/groups/${groupId}/schedule/${userId}`, scheduleUpdateBody(slots, effectiveDate)),
  getMyPending: (groupId: number, options?: { signal?: AbortSignal }) =>
    api.get<PendingScheduleChangesResponse>(`/groups/${groupId}/schedule/me/pending`, { signal: options?.signal }),
  cancelMyPending: (groupId: number, changeId: number) =>
    api.delete<{ message: string }>(`/groups/${groupId}/schedule/me/pending/${changeId}`),
  getMemberPending: (groupId: number, userId: number, options?: { signal?: AbortSignal }) =>
    api.get<PendingScheduleChangesResponse>(`/groups/${groupId}/schedule/${userId}/pending`, { signal: options?.signal }),
  cancelMemberPending: (groupId: number, userId: number, changeId: number) =>
    api.delete<{ message: string }>(`/groups/${groupId}/schedule/${userId}/pending/${changeId}`),
  getOverview: (groupId: number, options?: { weekStart?: string; signal?: AbortSignal }) =>
    api.get<ScheduleOverviewResponse>(`/groups/${groupId}/schedule/overview`, {
      params: options?.weekStart ? { week_start: options.weekStart } : undefined,
      signal: options?.signal,
    }),
  createCoverageRequest: (groupId: number, payload: { date: string; hour: number; userId?: number }) =>
    api.post<CoverageRequest>(`/groups/${groupId}/schedule/coverage-requests`, {
      date: payload.date,
      hour: payload.hour,
      user_id: payload.userId,
    }),
  claimCoverageRequest: (groupId: number, requestId: number) =>
    api.post<CoverageRequest>(`/groups/${groupId}/schedule/coverage-requests/${requestId}/claim`),
  reassignShiftsBatch: (groupId: number, payload: { fromUserId: number; toUserId: number; date: string; hours: number[]; notify?: boolean }) =>
    api.post<ReassignShiftsBatchResult>(`/groups/${groupId}/schedule/reassign`, {
      from_user_id: payload.fromUserId,
      to_user_id: payload.toUserId,
      date: payload.date,
      hours: payload.hours,
      notify: payload.notify,
    }),
  cancelCoverageRequest: (groupId: number, requestId: number) =>
    api.delete<CoverageRequest>(`/groups/${groupId}/schedule/coverage-requests/${requestId}`),
  reopenCoverageRequest: (groupId: number, requestId: number) =>
    api.post<CoverageRequest>(`/groups/${groupId}/schedule/coverage-requests/${requestId}/reopen`),
  createCoverageRequestsBatch: (groupId: number, requests: CoverageRequestBatchItem[], priority?: CoverageRequestPriority) =>
    api.post<CoverageRequestBatchResult>(`/groups/${groupId}/schedule/coverage-requests/batch`, { requests, priority }),
  updateCoverageRequestPriority: (groupId: number, requestId: number, priority: CoverageRequestPriority) =>
    api.patch<CoverageRequest>(`/groups/${groupId}/schedule/coverage-requests/${requestId}/priority`, { priority }),
  cancelCoverageRequestsBatch: (groupId: number, requestIds: number[]) =>
    api.post<CoverageRequestCancelBatchResult>(`/groups/${groupId}/schedule/coverage-requests/cancel-batch`, { request_ids: requestIds }),
  claimCoverageRequestsBatch: (groupId: number, requestIds: number[]) =>
    api.post<CoverageRequestClaimBatchResult>(`/groups/${groupId}/schedule/coverage-requests/claim-batch`, { request_ids: requestIds }),
  listCoverageRequests: (groupId: number, options?: { signal?: AbortSignal }) =>
    api.get<CoverageRequestListItem[]>(`/groups/${groupId}/schedule/coverage-requests`, { signal: options?.signal }),
  sendCoverageReminder: (groupId: number) =>
    api.post<SendCoverageReminderResult>(`/groups/${groupId}/schedule/coverage-requests/remind`),
};

// Counts about a group's animals that aren't archived. Dates are YYYY-MM-DD at the shelter.
export interface AnimalNumbers {
  as_of: string;
  animals: {
    total: number;
    by_status: { status: string; count: number }[];
    in_quarantine: { id: number; name: string; quarantine_end_date: string | null; quarantine_approval_status: string }[];
    arrived_this_month: number;
  };
  sessions: {
    this_month: number; // Also the ones without a rating
    by_week: { start: string; count: number }[]; // Only the days in this month
    by_rating: { rating: number; count: number }[];
    rough_week: { id: number; name: string; status: string; fair_or_poor: number; rated: number }[];
    last_logged: { id: number; name: string; date: string | null; none_lately: boolean }[];
  };
  // Left out unless the person has show_length_of_stay on.
  length_of_stay?: {
    average_days: number | null;
    longest: { id: number; name: string; days: number }[];
  };
}

// Animals API
export const animalsApi = {
  getAll: (groupId: number, status?: string, name?: string, options?: { signal?: AbortSignal }) => {
    const params: Record<string, unknown> = {};
    if (status !== undefined) params.status = status;
    if (name) params.name = name;
    return api.get<Animal[]>('/groups/' + groupId + '/animals', { params, signal: options?.signal });
  },
  getNumbers: (groupId: number, options?: { signal?: AbortSignal }) =>
    api.get<AnimalNumbers>('/groups/' + groupId + '/animals/numbers', { signal: options?.signal }),
  getById: (groupId: number, id: number) =>
    api.get<Animal>('/groups/' + groupId + '/animals/' + id),
  checkDuplicates: (groupId: number, name: string) =>
    api.get<DuplicateNameInfo>('/groups/' + groupId + '/animals/check-duplicates', { params: { name } }),
  create: (groupId: number, data: Partial<Animal>) =>
    api.post<Animal>('/groups/' + groupId + '/animals', data),
  update: (groupId: number, id: number, data: Partial<Animal>) =>
    api.put<Animal>('/groups/' + groupId + '/animals/' + id, data),
  delete: (groupId: number, id: number) =>
    api.delete('/groups/' + groupId + '/animals/' + id),
  // An upload that is tried again with the same uploadKey isn't added twice.
  uploadImage: (file: File, options?: { timeout?: number; uploadKey?: string }) => {
    const formData = new FormData();
    formData.append('image', file);
    if (options?.uploadKey) formData.append('upload_key', options.uploadKey);
    return api.post<{ url: string }>('/animals/upload-image', formData, { timeout: options?.timeout });
  },
  // Image gallery API
  getImages: (groupId: number, animalId: number) =>
    api.get<AnimalImage[]>('/groups/' + groupId + '/animals/' + animalId + '/images'),
  uploadImageToGallery: (
    groupId: number,
    animalId: number,
    file: File,
    caption?: string,
    options?: { timeout?: number; uploadKey?: string; onProgress?: (fraction: number) => void },
  ) => {
    const formData = new FormData();
    formData.append('image', file);
    if (options?.uploadKey) formData.append('upload_key', options.uploadKey);
    if (caption) formData.append('caption', caption);
    return api.post<AnimalImage>('/groups/' + groupId + '/animals/' + animalId + '/images', formData, {
      timeout: options?.timeout,
      onUploadProgress: options?.onProgress && (({ loaded, total }) => total && options.onProgress!(loaded / total)),
    });
  },
  deleteImage: (groupId: number, animalId: number, imageId: number) =>
    api.delete('/groups/' + groupId + '/animals/' + animalId + '/images/' + imageId),
  getMedia: (groupId: number, animalId: number) =>
    api.get<AnimalMedia>('/groups/' + groupId + '/animals/' + animalId + '/media'),
  uploadVideo: (
    groupId: number,
    animalId: number,
    videoFile: File,
    thumbnailBlob: Blob,
    caption?: string,
    durationSeconds?: number,
  ) => {
    const formData = new FormData();
    formData.append('video', videoFile);
    formData.append('thumbnail', new File([thumbnailBlob], 'thumbnail.jpg', { type: 'image/jpeg' }));
    if (caption) formData.append('caption', caption);
    formData.append('duration_seconds', String(durationSeconds ?? 0));
    return api.post<AnimalVideo>(
      '/groups/' + groupId + '/animals/' + animalId + '/videos',
      formData,
    );
  },
  deleteVideo: (groupId: number, animalId: number, videoId: number) =>
    api.delete('/groups/' + groupId + '/animals/' + animalId + '/videos/' + videoId),
  getDeletedImages: (groupId: number) =>
    api.get<{ data: AnimalImage[] }>('/admin/groups/' + groupId + '/deleted-images'),
  setProfilePicture: (groupId: number, animalId: number, imageId: number) =>
    api.put<{ message: string; image: AnimalImage }>(`/groups/${groupId}/animals/${animalId}/images/${imageId}/set-profile`),
  // Protocol document API
  uploadProtocolDocument: (groupId: number, animalId: number, file: File) => {
    const formData = new FormData();
    formData.append('document', file);
    return api.post<{
      url: string;
      name: string;
      size: number;
      type: string;
      uploaded_by: number;
    }>(`/groups/${groupId}/animals/${animalId}/protocol-document`, formData);
  },
  deleteProtocolDocument: (groupId: number, animalId: number) =>
    api.delete(`/groups/${groupId}/animals/${animalId}/protocol-document`),
  getProtocolDocument: (uuid: string) =>
    api.get(`/documents/${uuid}`, { responseType: 'blob' }),
  // Admin and group admin bulk operations
  getAllForAdmin: (status?: string, groupId?: number, name?: string) => {
    const params: Record<string, unknown> = {};
    if (status !== undefined) params.status = status;
    if (groupId !== undefined) params.group_id = groupId;
    if (name) params.name = name;
    return api.get<Animal[]>('/bulk-animals', { params });
  },
  bulkUpdate: (animalIds: number[], groupId?: number, status?: string) => {
    const data: Record<string, unknown> = { animal_ids: animalIds };
    if (groupId !== undefined) data.group_id = groupId;
    if (status !== undefined) data.status = status;
    return api.post<{ message: string; count: number }>('/bulk-animals/bulk-update', data);
  },
  importCSV: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post<{ message: string; count: number; warnings?: string[] }>('/admin/animals/import-csv', formData);
  },
  exportCSV: (groupId?: number) => {
    const params = groupId ? { group_id: groupId } : {};
    return api.get('/admin/animals/export-csv', { 
      params,
      responseType: 'blob' 
    });
  },
  exportCommentsCSV: (groupId?: number, animalId?: number, tags?: string) => {
    const params: Record<string, unknown> = {};
    if (groupId) params.group_id = groupId;
    if (animalId) params.animal_id = animalId;
    if (tags) params.tags = tags;
    return api.get('/admin/animals/export-comments-csv', {
      params,
      responseType: 'blob'
    });
  },
};

// Animal Comments API
export const animalCommentsApi = {
  getAll: (groupId: number, animalId: number, options?: {
    tagFilter?: string;
    search?: string; // words that are all in the note's text
    limit?: number;
    offset?: number;
    order?: 'asc' | 'desc';
    signal?: AbortSignal;
  }) => {
    const params: Record<string, string | number> = {};
    if (options?.tagFilter) params.tags = options.tagFilter;
    if (options?.search) params.q = options.search;
    if (options?.limit) params.limit = options.limit;
    if (options?.offset) params.offset = options.offset;
    if (options?.order) params.order = options.order;
    return api.get<PaginatedCommentsResponse>('/groups/' + groupId + '/animals/' + animalId + '/comments', { params, signal: options?.signal });
  },
  create: (groupId: number, animalId: number, content: string, image_url?: string, tag_ids?: number[], metadata?: SessionMetadata, image_urls?: string[]) =>
    api.post<AnimalComment>('/groups/' + groupId + '/animals/' + animalId + '/comments', {
      content,
      image_url,
      image_urls, // all of them, for a note with more than one
      tag_ids,
      metadata,
    }),
  update: (groupId: number, animalId: number, commentId: number, content: string, image_url?: string, tag_ids?: number[], metadata?: SessionMetadata, image_urls?: string[]) =>
    api.put<AnimalComment>('/groups/' + groupId + '/animals/' + animalId + '/comments/' + commentId, {
      content,
      image_url,
      image_urls,
      tag_ids,
      metadata,
    }),
  delete: (groupId: number, animalId: number, commentId: number) =>
    api.delete('/groups/' + groupId + '/animals/' + animalId + '/comments/' + commentId),
  getDeleted: (groupId: number) =>
    api.get<AnimalComment[]>('/admin/groups/' + groupId + '/deleted-comments'),
  getHistory: (groupId: number, animalId: number, commentId: number) =>
    api.get<CommentHistory[]>('/groups/' + groupId + '/animals/' + animalId + '/comments/' + commentId + '/history'),
  // Looks up which page a comment falls on under a given tagFilter/order, so
  // a deep link to a specific comment can jump straight to its page in one
  // request instead of paging through every prior page to find it.
  getPosition: (groupId: number, animalId: number, commentId: number, options?: {
    tagFilter?: string;
    order?: 'asc' | 'desc';
    signal?: AbortSignal;
  }) => {
    const params: Record<string, string> = {};
    if (options?.tagFilter) params.tags = options.tagFilter;
    if (options?.order) params.order = options.order;
    return api.get<CommentPositionResponse>('/groups/' + groupId + '/animals/' + animalId + '/comments/' + commentId + '/position', { params, signal: options?.signal });
  },
};

// Comment Tags API - Group-specific tags
export const commentTagsApi = {
  getAll: (groupId: number) => api.get<CommentTag[]>('/groups/' + groupId + '/comment-tags'),
  create: (groupId: number, name: string, color: string) =>
    api.post<CommentTag>('/groups/' + groupId + '/comment-tags', { name, color }),
  delete: (groupId: number, tagId: number) => api.delete('/groups/' + groupId + '/comment-tags/' + tagId),
};

// Animal Tags API - Group-specific tags
export const animalTagsApi = {
  getAll: (groupId: number) => api.get<AnimalTag[]>('/groups/' + groupId + '/animal-tags'),
  create: (groupId: number, data: { name: string; category: string; color: string }) =>
    api.post<AnimalTag>('/groups/' + groupId + '/animal-tags', data),
  update: (groupId: number, tagId: number, data: { name: string; category: string; color: string }) =>
    api.put<AnimalTag>('/groups/' + groupId + '/animal-tags/' + tagId, data),
  delete: (groupId: number, tagId: number) => api.delete('/groups/' + groupId + '/animal-tags/' + tagId),
  assignToAnimal: (groupId: number, animalId: number, tagIds: number[]) =>
    api.post<Animal>('/groups/' + groupId + '/animals/' + animalId + '/tags', { tag_ids: tagIds }),
};

// Protocols API
export const protocolsApi = {
  getAll: (groupId: number) => api.get<Protocol[]>('/groups/' + groupId + '/protocols'),
  getById: (groupId: number, protocolId: number) => api.get<Protocol>('/groups/' + groupId + '/protocols/' + protocolId),
  create: (groupId: number, data: { title: string; content: string; image_url?: string; order_index?: number }) =>
    api.post<Protocol>('/groups/' + groupId + '/protocols', data),
  update: (groupId: number, protocolId: number, data: { title: string; content: string; image_url?: string; order_index?: number }) =>
    api.put<Protocol>('/groups/' + groupId + '/protocols/' + protocolId, data),
  delete: (groupId: number, protocolId: number) => api.delete('/groups/' + groupId + '/protocols/' + protocolId),
  uploadImage: (groupId: number, file: File) => {
    const formData = new FormData();
    formData.append('image', file);
    return api.post<{ url: string }>('/groups/' + groupId + '/protocols/upload-image', formData);
  },
};

export const scriptsApi = {
  getAll: (groupId: number) => api.get<Script[]>('/groups/' + groupId + '/scripts'),
  getById: (groupId: number, scriptId: number) => api.get<Script>('/groups/' + groupId + '/scripts/' + scriptId),
  create: (groupId: number, formData: FormData) =>
    api.post<Script>('/groups/' + groupId + '/scripts', formData),
  update: (groupId: number, scriptId: number, formData: FormData) =>
    api.put<Script>('/groups/' + groupId + '/scripts/' + scriptId, formData),
  delete: (groupId: number, scriptId: number) =>
    api.delete('/groups/' + groupId + '/scripts/' + scriptId),
  setAnimalScripts: (groupId: number, animalId: number, scriptIds: number[]) =>
    api.put('/groups/' + groupId + '/animals/' + animalId + '/scripts', { script_ids: scriptIds }),
};

// Updates API
export const updatesApi = {
  getAll: (groupId: number) => api.get<Update[]>('/groups/' + groupId + '/updates'),
  getById: (groupId: number, updateId: number, options?: { signal?: AbortSignal }) =>
    api.get<Update>('/groups/' + groupId + '/updates/' + updateId, options),
  create: (groupId: number, title: string, content: string, send_email: boolean, send_groupme: boolean, image_url?: string) =>
    api.post<Update>('/groups/' + groupId + '/updates', { title, content, image_url, send_email, send_groupme }),
  delete: (groupId: number, updateId: number) => api.delete('/groups/' + groupId + '/updates/' + updateId),
};

// Announcements API
export const announcementsApi = {
  getAll: () => api.get<Announcement[]>('/announcements'),
  create: (title: string, content: string, send_email: boolean, send_groupme: boolean) =>
    api.post<Announcement>('/admin/announcements', { title, content, send_email, send_groupme }),
  delete: (id: number) => api.delete('/admin/announcements/' + id),
};

// Site Settings API
export const settingsApi = {
  getAll: () => api.get<Record<string, string>>('/settings'),
  update: (key: string, value: string) => api.put('/admin/settings/' + key, { value }),
  uploadHeroImage: (file: File, options?: { timeout?: number }) => {
    const formData = new FormData();
    formData.append('image', file);
    return api.post<{ url: string }>('/admin/settings/upload-hero-image', formData, {
      timeout: options?.timeout,
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
};

// Statistics API
// TODO: Implement proper pagination in admin UI; limit=100 is a temporary workaround
export const statisticsApi = {
  getGroupStatistics: () => api.get<PaginatedResponse<GroupStatistics>>('/admin/statistics/groups?limit=100'),
  getUserStatistics: () => api.get<PaginatedResponse<UserStatistics>>('/admin/statistics/users?limit=100'),
  getUserStatisticsPage: (page: { limit: number; offset: number }, signal?: AbortSignal) =>
    api.get<PaginatedResponse<UserStatistics>>('/admin/statistics/users', { params: page, signal }),
  getCommentTagStatistics: (groupId?: number) => {
    const params = groupId ? `?group_id=${groupId}&limit=100` : '?limit=100';
    return api.get<PaginatedResponse<CommentTagStatistics>>(`/statistics/comment-tags${params}`);
  },
};

// User Profile API
export const userProfileApi = {
  getProfile: (userId: number) => api.get<UserProfile>(`/users/${userId}/profile`),
  // With every animal, where the other has the first 20.
  getWithAllAnimals: (userId: string, signal: AbortSignal) =>
    api.get<UserProfile>(`/users/${encodeURIComponent(userId)}/profile`, { params: { animals: 'all' }, signal }),
};

// Admin Dashboard interfaces
export interface AdminDashboardStats {
  total_users: number;
  total_groups: number;
  total_animals: number;
  total_comments: number;
  recent_users: RecentUser[];
  most_active_groups: ActiveGroupInfo[];
  animals_needing_attention: AnimalAlert[];
  system_health: SystemHealthInfo;
}

export interface RecentUser {
  id: number;
  username: string;
  email: string;
  is_admin: boolean;
  created_at: string;
}

export interface ActiveGroupInfo {
  group_id: number;
  group_name: string;
  user_count: number;
  animal_count: number;
  comment_count: number;
  last_activity: string;
}

export interface AnimalAlert {
  animal_id: number;
  animal_name: string;
  group_id: number;
  group_name: string;
  image_url: string;
  alert_tags: string[];
  last_comment: string;
}

export interface SystemHealthInfo {
  active_users_last_24h: number;
  comments_last_24h: number;
  new_users_last_7_days: number;
  average_comments_per_day: number;
}

// Admin Dashboard API
export const adminDashboardApi = {
  getStats: () => api.get<AdminDashboardStats>('/admin/dashboard/stats'),
};

export interface GroupDocument {
  id: number;
  created_at: string;
  updated_at: string;
  group_id: number;
  title: string;
  description: string;
  order_index: number;
  file_url: string;
  file_name: string;
  file_type: string;
  file_size: number;
  file_uploaded_by_user_id?: number;
}

// A script's or document's file, which needs the login that api adds.
export const getFile = (fileUrl: string, options?: { signal?: AbortSignal }) =>
  api.get<Blob>(fileUrl.replace(/^\/api(?=\/)/, ''), { responseType: 'blob', signal: options?.signal });

export const groupDocumentsApi = {
  getAll: (groupId: number) =>
    api.get<GroupDocument[]>(`/groups/${groupId}/documents`),
  upload: (groupId: number, formData: FormData) =>
    api.post<GroupDocument>(`/groups/${groupId}/documents`, formData),
  delete: (groupId: number, docId: number) =>
    api.delete(`/groups/${groupId}/documents/${docId}`),
  serve: (fileUrl: string) => getFile(fileUrl),
};

// Keyword/phrase search over a group's animals, comments, and updates
// (Postgres full-text search on the backend — see GET /groups/:id/search).
export interface SearchAnimalResult extends Animal {
  rank: number;
}

export interface SearchCommentResult extends AnimalComment {
  animal_name: string;
  rank: number;
}

export interface SearchUpdateResult extends Update {
  rank: number;
}

export interface SearchResponse {
  // Omitted entirely (not just empty) by the backend when `type` narrows
  // the search to a different resource — always read via `?? []` / `?? 0`.
  animals?: SearchAnimalResult[];
  total_animals?: number;
  comments?: SearchCommentResult[];
  total_comments?: number;
  updates?: SearchUpdateResult[];
  total_updates?: number;
}

export const searchApi = {
  search: (
    groupId: number,
    params: { q: string; type?: 'all' | 'animals' | 'comments' | 'updates'; limit?: number; offset?: number },
    options?: { signal?: AbortSignal }
  ) => api.get<SearchResponse>(`/groups/${groupId}/search`, { params, signal: options?.signal }),
};

export default api;
