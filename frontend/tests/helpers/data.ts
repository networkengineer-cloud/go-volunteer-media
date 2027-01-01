import { test as base, expect, type Page } from '@playwright/test';
import { testUsers } from './auth';

/**
 * People and animals of a test's own, made through the real API and deleted again
 * afterwards. The specs run side by side on one database, so a test that changes
 * something, or that counts on what is there, shouldn't do it to the seeded ones.
 */

interface Credentials { username: string; password: string }
interface Person extends Credentials { id: number }
interface Animal { id: number; name: string }
interface Named { id: number; name: string }
type Call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, options?: { data?: unknown; multipart?: Record<string, string | { name: string; mimeType: string; buffer: Buffer }> }) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Data {
  /** The group everyone made here is in. */
  modsquad: number;
  /** Calls the API as a site admin and returns what it answered. */
  asAdmin: Call;
  /** Calls the API as anyone, such as a volunteer that `person` made. */
  as: (who: Credentials) => Promise<Call>;
  /** A volunteer in the given groups, by default only ModSquad. */
  person: (groups?: number[]) => Promise<Person>;
  animal: (fields?: Record<string, unknown>) => Promise<Animal>;
  /** A group with nobody and nothing in it. */
  group: () => Promise<Named>;
  note: (animal: Animal, content: string, tagIds?: number[], by?: Call) => Promise<void>;
  /** A name that no other test uses. */
  unique: (what: string) => string;
  /**
   * Does something when the test is over, also if it failed: for what a test makes in
   * another way. The last one goes first.
   */
  afterwards: (cleanUp: () => Promise<unknown>) => void;
}

export const test = base.extend<{ data: Data }>({
  data: async ({ request }, provide) => {
    const as = async ({ username, password }: Credentials): Promise<Call> => {
      const login = await request.post('/api/login', { data: { username, password } });
      expect(login.ok(), `${username} can sign in`).toBe(true);
      const headers = { Authorization: `Bearer ${(await login.json()).token}` };
      return async (method, path, options) => {
        const response = await request.fetch(`/api${path}`, { method, headers, ...options });
        expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
        return response.json().catch(() => undefined);
      };
    };
    const asAdmin = await as(testUsers.admin);
    const groups: Named[] = await asAdmin('GET', '/groups');
    const modsquad = groups.find(({ name }) => name === 'modsquad')!.id;
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    let made = 0;
    const cleanUps: (() => Promise<unknown>)[] = [];
    const afterwards = (cleanUp: () => Promise<unknown>) => { cleanUps.unshift(cleanUp); };
    const unique = (what: string) => `${what}${++made}${run}`;

    await provide({
      modsquad,
      asAdmin,
      as,
      unique,
      afterwards,
      async person(groupIds = [modsquad]) {
        const username = unique('e2e');
        const password = `Walks-${run}-dogs`;
        const { id } = (({ user, ...rest }) => user ?? rest)(await asAdmin('POST', '/admin/users', {
          data: { username, password, email: `${username}@example.com`, group_ids: groupIds },
        }));
        afterwards(() => asAdmin('DELETE', `/admin/users/${id}`));
        return { id, username, password };
      },
      async group() {
        const group: Named = await asAdmin('POST', '/admin/groups', { data: { name: unique('Zz Group '), description: 'Made by a test.' } });
        afterwards(() => asAdmin('DELETE', `/admin/groups/${group.id}`));
        return group;
      },
      async animal(fields = {}) {
        // Sorts after the seeded animals, which other specs pick from the top.
        const name = unique('Zz Rex ');
        const animal: Animal = await asAdmin('POST', `/groups/${modsquad}/animals`, {
          data: { name, species: 'Dog', breed: 'Mixed', age: 3, description: 'Made by a test.', status: 'available', ...fields },
        });
        const path = `/groups/${modsquad}/animals/${animal.id}`;
        afterwards(async () => {
          // The notes first, or they stay in the group's feed.
          const { comments } = await asAdmin('GET', `${path}/comments?limit=100`);
          for (const comment of comments ?? []) await asAdmin('DELETE', `${path}/comments/${comment.id}`);
          await asAdmin('DELETE', path);
        });
        return animal;
      },
      async note({ id }, content, tagIds = [], by = asAdmin) {
        await by('POST', `/groups/${modsquad}/animals/${id}/comments`, { data: { content, tag_ids: tagIds } });
      },
    });

    // One that fails doesn't keep the others from cleaning up, but is still reported.
    const problems: unknown[] = [];
    for (const cleanUp of cleanUps) await cleanUp().catch((problem) => problems.push(problem));
    if (problems.length) throw problems[0];
  },
});

/** Opens the app signed in as someone, without going through the login page. */
export async function openAs(page: Page, who: Credentials, path: string) {
  const login = await page.request.post('/api/login', { data: { username: who.username, password: who.password } });
  expect(login.ok(), `${who.username} can sign in`).toBe(true);
  const { token } = await login.json();
  await page.goto('/login');
  await page.evaluate((value) => localStorage.setItem('token', value), token);
  await page.goto(path);
}

export { expect };
