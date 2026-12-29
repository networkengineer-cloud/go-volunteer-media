import { Component, type ReactNode } from 'react';
import { isModuleLoadError } from '../utils/moduleLoadError';
import './CrashBoundary.css';

// A dog with a cable it chewed through, and a cat that saw nothing.
const Culprits = () => (
  <svg className="crash__picture" viewBox="0 0 320 190" aria-hidden="true">
    <ellipse className="crash__shadow" cx="160" cy="178" rx="146" ry="8" />

    <g className="crash__cat">
      <path className="crash__cat-tail" d="M272 170c30 0 36-28 20-44" />
      <path d="M212 176c-4-44 8-68 32-68s36 24 32 68z" />
      <path d="M216 74l2-30 20 14h12l20-14 2 30c4 26-10 42-28 42s-32-16-28-42z" />
    </g>
    {/* Eyes shut, looking innocent. */}
    <path className="crash__cat-face" d="M225 82q6 6 12 0M251 82q6 6 12 0M240 92h8l-4 4zM244 96v4M236 102q4 3 8-2q4 5 8 2M222 94l-16-3M222 99l-15 3M266 94l16-3M266 99l15 3" />

    <g className="crash__dog">
      <path className="crash__dog-tail" d="M58 150c-24-2-34-18-30-36" />
      <path d="M52 176c-4-46 12-70 44-70s48 24 44 70z" />
      <path d="M56 62c0-28 16-42 40-42s40 14 40 42v18c0 24-16 38-40 38S56 104 56 80z" />
    </g>
    <path className="crash__dog-ear" d="M64 32C44 26 34 44 36 66c1 14 12 20 20 12 4-14 2-32 8-46zM128 32c20-6 30 12 28 34-1 14-12 20-20 12-4-14-2-32-8-46z" />
    <path className="crash__collar" d="M66 112q30 16 60 0v9q-30 16-60 0z" />
    <ellipse className="crash__muzzle" cx="96" cy="88" rx="25" ry="19" />
    {/* Looks away from the cable. */}
    <g className="crash__eyes">
      <circle cx="80" cy="60" r="8" />
      <circle cx="112" cy="60" r="8" />
    </g>
    <g className="crash__pupils">
      <circle cx="76" cy="56" r="4" />
      <circle cx="108" cy="56" r="4" />
      <path d="M87 78q9-6 18 0q-2 9-9 9t-9-9z" />
    </g>

    <path className="crash__cable" d="M12 176c20-20 24-66 58-78 16-5 38-5 52 0 18 7 20 24 30 32" />
    <path className="crash__cable" d="M308 176c-40 4-90 6-122-14" />
    <path className="crash__wires" d="M152 130l9 1M152 130l6 8M152 130l1 10M186 162l-10-1M186 162l-8-6M186 162l-9 5" />
    <path className="crash__spark" d="M168 134l4 8 8 1-6 6 2 8-8-4-7 4 1-8-6-6 8-1z" />
  </svg>
);

interface Props {
  children: ReactNode;
  // Tries again when this changes, like the address: the next page may be fine.
  resetKey?: string;
}

interface State {
  error: unknown;
  crashed: boolean;
}

// Without one, an error while rendering leaves nothing but a blank page. It may
// use no contexts, as it is also around their providers.
class CrashBoundary extends Component<Props, State> {
  state: State = { error: undefined, crashed: false };

  static getDerivedStateFromError(error: unknown): State {
    return { error, crashed: true };
  }

  componentDidUpdate(prevProps: Props, prevState: State): void {
    if (prevState.crashed && this.state.crashed && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: undefined, crashed: false });
    }
  }

  render(): ReactNode {
    if (!this.state.crashed) return this.props.children;
    const isOutdated = isModuleLoadError(this.state.error);
    return (
      <div className="crash" role="alert">
        <Culprits />
        <h1 className="crash__title">{isOutdated ? 'This page learned a new trick' : 'Somebody chewed through this page'}</h1>
        <p className="crash__joke">
          {isOutdated ? 'The dog is very proud. The cat is not impressed.' : "The cat says it was the dog. The dog isn't making eye contact."}
        </p>
        <p className="crash__help">
          {isOutdated
            ? 'The app was updated while you had it open. Reload to get the new version.'
            : "It's nothing you did, and what you saved is safe. Reloading usually fixes it. If it keeps happening, tell an admin what you were doing."}
        </p>
        <div className="crash__buttons">
          <button type="button" className="crash__button crash__button--main" onClick={() => window.location.reload()}>Reload the page</button>
          {/* Loads the app afresh, unlike a Link. */}
          <a className="crash__button" href="/">Go home</a>
        </div>
      </div>
    );
  }
}

export default CrashBoundary;
