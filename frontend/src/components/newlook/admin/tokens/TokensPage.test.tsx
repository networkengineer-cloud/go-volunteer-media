import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { apiTokensApi } from '../../../../api/client';
import { ToastProvider } from '../../../../contexts/ToastContext';
import TokensPage from './TokensPage';

vi.mock('../../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../api/client')>()),
  apiTokensApi: { list: vi.fn(), create: vi.fn(), revoke: vi.fn() },
}));

const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const weekly = { id: 1, name: 'Weekly report', token_prefix: 'vt_8c41', created_at: at(0), expires_at: at(90), last_used_at: null };
const old = { id: 2, name: 'Zapier', token_prefix: 'vt_31d0', created_at: at(-100), expires_at: at(-10), last_used_at: at(0) };
let tokens = [weekly, old];

const renderPage = () => render(<MemoryRouter><ToastProvider><TokensPage /></ToastProvider></MemoryRouter>);
const user = userEvent.setup();
const make = async (name: string) => {
  await user.click(await screen.findByRole('button', { name: 'New token' }));
  if (name) await user.type(screen.getByLabelText(/^Name/), name);
  await user.click(screen.getByRole('button', { name: 'Make token' }));
};

beforeEach(() => {
  vi.clearAllMocks();
  tokens = [weekly, old];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.scrollTo = vi.fn();
  vi.mocked(apiTokensApi.list).mockImplementation(() => answer(tokens));
  vi.mocked(apiTokensApi.revoke).mockImplementation(() => answer({}));
  vi.mocked(apiTokensApi.create).mockImplementation(({ name, expires_at }) => {
    const token = { ...weekly, id: 10 + tokens.length, name, expires_at };
    tokens = [token, ...tokens];
    return answer({ ...token, token: `vt_secret ${name}` });
  });
});

describe('TokensPage', () => {
  it('lists the tokens, and those that ended apart', async () => {
    renderPage();
    const active = await screen.findByRole('region', { name: 'Active tokens' });
    expect(active).toHaveTextContent(/vt_8c41… · made today · ends .* · never used/);
    expect(active).not.toHaveTextContent('Zapier');
    expect(screen.getByRole('region', { name: 'Ended tokens' })).toHaveTextContent(/Zapier.*ended .* · used today/);
  });

  it('makes a token for 90 days, and shows it once to copy', async () => {
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    renderPage();
    await make('Backup');
    const shown = within(await screen.findByRole('region', { name: 'Your new token' }));
    expect(shown.getByLabelText('The token Backup')).toHaveValue('vt_secret Backup');
    const [{ name, expires_at }] = vi.mocked(apiTokensApi.create).mock.calls[0];
    expect(name).toBe('Backup');
    expect(Math.ceil((new Date(expires_at).getTime() - Date.now()) / DAY)).toBe(90);

    await user.click(shown.getByRole('button', { name: 'Copy token' }));
    expect(copy).toHaveBeenCalledWith('vt_secret Backup');
    await user.click(shown.getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('heading', { name: 'API tokens' })).toHaveFocus();
    expect(screen.queryByDisplayValue('vt_secret Backup')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke Backup' })).toBeInTheDocument();
  });

  it('keeps a token that was not copied when another is made', async () => {
    renderPage();
    await make('Backup');
    await screen.findByDisplayValue('vt_secret Backup');
    await make('Report');
    expect(await screen.findByDisplayValue('vt_secret Report')).toBeInTheDocument();
    expect(screen.getByDisplayValue('vt_secret Backup')).toBeInTheDocument();
  });

  it('asks for less than the year that the server allows', async () => {
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'New token' }));
    await user.type(screen.getByLabelText(/^Name/), 'Long');
    await user.click(screen.getByRole('radio', { name: '1 year' }));
    await user.click(screen.getByRole('button', { name: 'Make token' }));
    await waitFor(() => expect(apiTokensApi.create).toHaveBeenCalled());
    const left = new Date(vi.mocked(apiTokensApi.create).mock.calls[0][0].expires_at).getTime() - Date.now();
    expect(left).toBeLessThan(365 * DAY);
    expect(left).toBeGreaterThan(364 * DAY);
  });

  it('says so when the browser does not let it copy', async () => {
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no'));
    renderPage();
    await make('Backup');
    await user.click(await screen.findByRole('button', { name: 'Copy token' }));
    expect(await screen.findByText(/didn't let us copy it/)).toBeInTheDocument();
  });

  it('needs a name, and says why a token was not made', async () => {
    vi.mocked(apiTokensApi.create).mockImplementation(() =>
      Promise.reject(new AxiosError('no', undefined, undefined, undefined, { status: 400, data: { error: 'You have reached the maximum' } } as never)) as never);
    renderPage();
    await make('');
    expect(screen.getByRole('alert')).toHaveTextContent('Give the token a name.');
    expect(apiTokensApi.create).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText(/^Name/), 'Backup');
    await user.click(screen.getByRole('button', { name: 'Make token' }));
    expect(await screen.findByText('You have reached the maximum.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Your new token' })).not.toBeInTheDocument();
  });

  it('asks before it revokes a token, and then hides a new one', async () => {
    renderPage();
    await make('Backup');
    await user.click(await screen.findByRole('button', { name: 'Revoke Backup' }));
    expect(apiTokensApi.revoke).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Revoke token' }));
    await waitFor(() => expect(apiTokensApi.revoke).toHaveBeenCalledWith(12));
    await waitFor(() => expect(screen.queryByDisplayValue('vt_secret Backup')).not.toBeInTheDocument());
  });

  it('keeps the place of a keyboard when the row that had it is gone', async () => {
    renderPage();
    vi.mocked(apiTokensApi.revoke).mockImplementation(() => {
      tokens = [weekly];
      return answer({});
    });
    await user.click(await screen.findByRole('button', { name: 'Revoke Zapier' }));
    await user.click(screen.getByRole('button', { name: 'Revoke token' }));
    await waitFor(() => expect(screen.queryByText('Zapier')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'API tokens' })).toHaveFocus();
  });
});
