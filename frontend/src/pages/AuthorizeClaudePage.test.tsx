import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AxiosError, type AxiosResponse } from 'axios';
import AuthorizeClaudePage from './AuthorizeClaudePage';
import { claudeAuthorizationApi } from '../api/client';

vi.mock('../api/client', () => ({
  claudeAuthorizationApi: { get: vi.fn(), decide: vi.fn() },
}));

const params = { client_id: 'myhaws-claude', state: 'a b&c' };

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={[`/oauth/authorize?${new URLSearchParams(params)}`]}>
      <AuthorizeClaudePage />
    </MemoryRouter>
  );

const failure = (status: number, error: string) =>
  new AxiosError('failed', undefined, undefined, undefined, { status, data: { error } } as AxiosResponse);

describe('AuthorizeClaudePage', () => {
  const assign = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('location', { ...window.location, assign });
    vi.mocked(claudeAuthorizationApi.get).mockResolvedValue({
      data: { username: 'pat', redirect_host: 'claude.ai', is_local: false },
    } as AxiosResponse);
    vi.mocked(claudeAuthorizationApi.decide).mockResolvedValue({
      data: { redirect_url: 'https://claude.ai/done' },
    } as AxiosResponse);
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['Allow', true],
    ['Cancel', false],
  ])('%s sends the decision with the original request and goes where the server says', async (name, approve) => {
    renderPage();
    expect(await screen.findByText('pat')).toBeInTheDocument();
    expect(screen.getByText('claude.ai')).toBeInTheDocument();
    expect(claudeAuthorizationApi.get).toHaveBeenCalledWith(params);

    await userEvent.click(screen.getByRole('button', { name }));

    expect(claudeAuthorizationApi.decide).toHaveBeenCalledWith(params, approve);
    expect(assign).toHaveBeenCalledWith('https://claude.ai/done');
  });

  it('warns when the request comes from an app on this computer', async () => {
    vi.mocked(claudeAuthorizationApi.get).mockResolvedValue({
      data: { username: 'pat', redirect_host: 'localhost:3118', is_local: true },
    } as AxiosResponse);
    renderPage();
    expect(await screen.findByText(/an app on this computer/i)).toBeInTheDocument();
  });

  it.each([
    [404, 'Not found', /not available for your account/i],
    [400, 'Unknown client ID.', /unknown client id/i],
  ])('shows only an error for a %i', async (status, error, shown) => {
    vi.mocked(claudeAuthorizationApi.get).mockRejectedValue(failure(status, error));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(shown);
    expect(screen.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument();
  });

  it('lets you try again when approving fails', async () => {
    vi.mocked(claudeAuthorizationApi.decide).mockRejectedValue(failure(500, 'Failed to approve the connection'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to approve the connection');
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(assign).not.toHaveBeenCalled();
  });
});
