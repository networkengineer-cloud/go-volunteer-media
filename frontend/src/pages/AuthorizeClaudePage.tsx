import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { claudeAuthorizationApi, type ClaudeAuthorization } from '../api/client';
import Button from '../components/Button';
import LoadingSpinner from '../components/LoadingSpinner';
import './AuthorizeClaudePage.css';

const errorMessage = (err: unknown): string => {
  if (axios.isAxiosError(err)) {
    if (err.response?.status === 404) return 'This page is not available for your account.';
    if (err.response?.data?.error) return err.response.data.error;
  }
  return 'Something went wrong. Go back to Claude and try connecting again.';
};

/**
 * Where Claude sends the browser to ask for access (OAuth). The server decides
 * whether the request is valid and where to go next.
 */
const AuthorizeClaudePage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const params = useMemo(() => Object.fromEntries(searchParams), [searchParams]);
  const [request, setRequest] = useState<ClaudeAuthorization | null>(null);
  const [error, setError] = useState('');
  const [deciding, setDeciding] = useState<'approve' | 'deny' | null>(null);

  useEffect(() => {
    let current = true;
    claudeAuthorizationApi
      .get(params)
      .then((res) => current && setRequest(res.data))
      .catch((err) => current && setError(errorMessage(err)));
    return () => {
      current = false;
    };
  }, [params]);

  const decide = async (approve: boolean) => {
    setDeciding(approve ? 'approve' : 'deny');
    setError('');
    try {
      const res = await claudeAuthorizationApi.decide(params, approve);
      window.location.assign(res.data.redirect_url);
    } catch (err) {
      setError(errorMessage(err));
      setDeciding(null);
    }
  };

  if (!request && !error) return <LoadingSpinner label="Loading" />;

  return (
    <div className="authorize-claude">
      <div className="authorize-claude__card">
        <h1 className="authorize-claude__title">Connect Claude</h1>
        {request && (
          <>
            <p>
              Claude is asking to read the portal as <strong>{request.username}</strong>.
            </p>
            <ul className="authorize-claude__list">
              <li>It can read animals, notes, photos, updates and shifts in the groups you can see.</li>
              <li>It can’t change anything, or see volunteers’ contact details.</li>
            </ul>
            <p>
              After you choose, you go to <strong>{request.redirect_host}</strong>.
            </p>
            {request.is_local && (
              <p className="authorize-claude__warning">
                That is an app on this computer. Only allow it if you just started connecting from Claude Code.
              </p>
            )}
          </>
        )}
        {error && (
          <p className="authorize-claude__error" role="alert">
            {error}
          </p>
        )}
        {request && (
          <div className="authorize-claude__actions">
            <Button variant="secondary" onClick={() => decide(false)} disabled={!!deciding} loading={deciding === 'deny'}>
              Cancel
            </Button>
            <Button onClick={() => decide(true)} disabled={!!deciding} loading={deciding === 'approve'}>
              Allow
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};

export default AuthorizeClaudePage;
