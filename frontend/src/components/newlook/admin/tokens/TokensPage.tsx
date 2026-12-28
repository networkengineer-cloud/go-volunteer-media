import React, { useRef, useState } from 'react';
import { apiTokensApi } from '../../../../api/client';
import type { ApiToken, CreatedApiToken } from '../../../../api/client';
import { useShelterTimeZone } from '../../../../hooks/useShelterTimeZone';
import { todayInZone } from '../../../../utils/shelterTime';
import SkeletonLoader from '../../../SkeletonLoader';
import Chip from '../../Chip';
import Field from '../../Field';
import HeaderAction from '../../HeaderAction';
import { CheckIcon, KeyIcon, PlusIcon } from '../../icons';
import Notice from '../../Notice';
import { dayWritten, shortDate } from '../../noteTime';
import { useLoad } from '../../useLoad';
import ChangeSheet from '../ChangeSheet';
import { useChange } from '../useChange';
import { useKeptFocus } from '../useKeptFocus';
import '../../controls.css';
import '../../ListPage.css';
import '../Admin.css';
import './Tokens.css';

const NAME_MAX = 100;
const LIFETIMES: [number, string][] = [[30, '30 days'], [90, '90 days'], [365, '1 year']];
const HOUR = 60 * 60 * 1000;

// An hour short, as the server allows no more than a year and its clock may be behind.
const endAfter = (days: number) => new Date(Date.now() + days * 24 * HOUR - HOUR);

const loadTokens = async () => (await apiTokensApi.list()).data ?? [];

// The viewer's own tokens, with which a script can use the API as them.
const TokensPage: React.FC = () => {
  const timeZone = useShelterTimeZone();
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);
  const { data, failed, missed } = useLoad(loadTokens, version);
  const headingRef = useKeptFocus<HTMLHeadingElement>(data);
  const [making, setMaking] = useState(false);
  // Those that can still be copied, as nothing else has their value.
  const [made, setMade] = useState<CreatedApiToken[]>([]);
  const [revoking, setRevoking] = useState<ApiToken | null>(null);

  const forget = ({ id }: { id: number }) => setMade((others) => others.filter((token) => token.id !== id));
  const day = (time: string) =>
    (todayInZone(timeZone, new Date(time)) === todayInZone(timeZone) ? 'today' : dayWritten(time, timeZone));
  const hasEnded = ({ expires_at }: ApiToken) => new Date(expires_at) <= new Date();
  const about = (token: ApiToken) => [
    `${token.token_prefix}…`,
    `made ${day(token.created_at)}`,
    `${hasEnded(token) ? 'ended' : 'ends'} ${day(token.expires_at)}`,
    token.last_used_at ? `used ${day(token.last_used_at)}` : 'never used',
  ].join(' · ');

  const list = (title: string, tokens: ApiToken[]) => (
    <section className="nl-admin__section" aria-label={title}>
      <h2 className="nl-card__label">{title}</h2>
      <ul className="nl-admin__rows">
        {tokens.map((token) => (
          <li key={token.id} className="nl-tokens__row">
            <KeyIcon />
            <span className="nl-admin__what">
              <strong>{token.name}</strong>
              <span className="nl-card__meta">{about(token)}</span>
            </span>
            <button
              type="button"
              className="nl-text-button nl-text-button--danger"
              aria-haspopup="dialog"
              aria-label={`Revoke ${token.name}`}
              onClick={() => setRevoking(token)}
            >
              Revoke
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
  const active = data?.filter((token) => !hasEnded(token)) ?? [];
  const ended = data?.filter(hasEnded) ?? [];

  return (
    <div className="nl-page nl-admin nl-tokens">
      <div className="nl-list__heading">
        <h1 ref={headingRef} tabIndex={-1} className="nl-admin__heading">API tokens</h1>
        <HeaderAction label="New token" shortLabel="New" icon={<PlusIcon />} onClick={() => setMaking(true)} />
      </div>

      {made.map((token) => (
        <NewToken
          key={token.id}
          token={token}
          onDone={() => {
            forget(token);
            // The button that had it goes with the token.
            headingRef.current?.focus({ preventScroll: true });
          }}
        />
      ))}
      {missed && (
        <Notice tone="okay">
          <p>Couldn't refresh this page, so it may be out of date.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </Notice>
      )}
      {failed ? (
        <div className="nl-card nl-tokens__message" role="alert">
          <p>Couldn't load your tokens. Check your connection.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </div>
      ) : !data ? (
        <div aria-busy="true"><SkeletonLoader variant="comment" count={2} /></div>
      ) : (
        <>
          {data.length === 0 && <div className="nl-card nl-tokens__message"><p>You have no tokens.</p></div>}
          {active.length > 0 && list('Active tokens', active)}
          {ended.length > 0 && list('Ended tokens', ended)}
        </>
      )}
      <p className="nl-card__meta nl-tokens__about">
        A token lets a script or another app use this site as you. Revoke one you no longer use.
      </p>

      {making && (
        <NewTokenSheet
          timeZone={timeZone}
          onChanged={reload}
          onMade={(token) => {
            setMade((others) => [token, ...others]);
            window.scrollTo(0, 0);
          }}
          onClose={() => setMaking(false)}
        />
      )}
      {revoking && (
        <RevokeSheet
          token={revoking}
          onChanged={reload}
          onRevoked={() => forget(revoking)}
          onClose={() => setRevoking(null)}
        />
      )}
    </div>
  );
};

const NewToken: React.FC<{ token: CreatedApiToken; onDone: () => void }> = ({ token, onDone }) => {
  const [copy, setCopy] = useState<'copied' | 'failed' | null>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  const copyToken = async () => {
    try {
      await navigator.clipboard.writeText(token.token);
      setCopy('copied');
    } catch {
      // Browsers can refuse it. Then they can copy it themselves.
      valueRef.current?.select();
      setCopy('failed');
    }
  };
  return (
    <section className="nl-card nl-tokens__new" aria-label="Your new token">
      <Notice tone="okay" title="Your new token" role="alert"><p>Copy it now. Once you leave this page it can't be shown again.</p></Notice>
      <input
        ref={valueRef}
        type="text"
        className="nl-field__input nl-tokens__value"
        aria-label={`The token ${token.name}`}
        readOnly
        value={token.token}
        onFocus={(e) => e.target.select()}
      />
      <div className="nl-tokens__buttons">
        <button type="button" className="nl-button nl-button--main" onClick={copyToken}>
          {copy === 'copied' && <CheckIcon />}
          {copy === 'copied' ? 'Copied' : 'Copy token'}
        </button>
        <button type="button" className="nl-button" onClick={onDone}>Done</button>
      </div>
      <span role="status" className={copy === 'failed' ? 'nl-field__problem' : 'nl-visually-hidden'}>
        {copy === 'failed' ? "Your browser didn't let us copy it. It is selected, so you can copy it yourself." : copy === 'copied' && 'The token is copied'}
      </span>
    </section>
  );
};

interface NewTokenSheetProps {
  timeZone: string;
  onChanged: () => void;
  onMade: (token: CreatedApiToken) => void;
  onClose: () => void;
}

const NewTokenSheet: React.FC<NewTokenSheetProps> = ({ timeZone, onChanged, onMade, onClose }) => {
  const change = useChange(onChanged);
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [days, setDays] = useState(90);
  const [problem, setProblem] = useState<string>();

  const make = async () => {
    if (!name.trim()) {
      setProblem('Give the token a name.');
      nameRef.current?.focus();
      return;
    }
    let token: CreatedApiToken | undefined;
    const isMade = await change.run(
      async () => {
        ({ data: token } = await apiTokensApi.create({ name: name.trim(), expires_at: endAfter(days).toISOString() }));
      },
      { failed: "The token wasn't made." },
    );
    if (!isMade || !token) return;
    onMade(token);
    onClose();
  };

  return (
    <ChangeSheet title="New API token" save={['Make token', 'Making…']} change={change} onSave={make} onClose={onClose}>
      <Field id="token-name" label="Name" required hint="So you know later what it is for." problem={problem}>
        {(control) => (
          <input
            {...control}
            ref={nameRef}
            type="text"
            autoComplete="off"
            maxLength={NAME_MAX}
            value={name}
            readOnly={change.busy}
            onChange={(e) => {
              setName(e.target.value);
              setProblem(undefined);
              change.clear();
            }}
          />
        )}
      </Field>
      <fieldset className="nl-field">
        <legend className="nl-field__label">Ends after</legend>
        <div className="nl-chips">
          {LIFETIMES.map(([value, label]) => (
            <Chip key={value} type="radio" name="days" checked={days === value} onChange={() => !change.busy && setDays(value)}>{label}</Chip>
          ))}
        </div>
        <span className="nl-field__hint">Ends {shortDate(todayInZone(timeZone, endAfter(days)), 'with the year')}.</span>
      </fieldset>
    </ChangeSheet>
  );
};

interface RevokeSheetProps {
  token: ApiToken;
  onChanged: () => void;
  onRevoked: () => void;
  onClose: () => void;
}

const RevokeSheet: React.FC<RevokeSheetProps> = ({ token, onChanged, onRevoked, onClose }) => {
  const change = useChange(onChanged);
  const revoke = async () => {
    const isRevoked = await change.run(
      () => apiTokensApi.revoke(token.id),
      { done: `${token.name} is revoked`, failed: `${token.name} wasn't revoked.` },
    );
    if (!isRevoked) return;
    onRevoked();
    onClose();
  };
  return (
    <ChangeSheet title={`Revoke ${token.name}?`} save={['Revoke token', 'Revoking…']} danger change={change} onSave={revoke} onClose={onClose}>
      <p className="nl-sheet-text">Whatever uses this token can't reach the site from then on. You can't undo it, but you can make a new token.</p>
    </ChangeSheet>
  );
};

export default TokensPage;
