import { Component, type ErrorInfo, type ReactNode } from 'react';
import { isModuleLoadError } from '../utils/moduleLoadError';
import Modal from './Modal';
import './ProtocolViewerErrorBoundary.css';

interface Props {
  children: ReactNode;
  /** Must unmount the boundary, so that opening the viewer again starts afresh. */
  onClose: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

class ProtocolViewerErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
    };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      error,
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error('Protocol Viewer Error Boundary caught error:', error, errorInfo);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      // Reloading is left to the user: it would discard a report being written.
      const needsReload = isModuleLoadError(this.state.error);
      return (
        <Modal isOpen onClose={this.props.onClose} title="Unable to Display Protocol Document" size="small">
          <div role="alert">
            <p>
              {needsReload
                ? 'The document viewer could not be loaded. The app may have been updated since you opened this page.'
                : 'An unexpected error occurred while loading the document viewer.'}
            </p>
            <p>
              {needsReload
                ? 'Save anything you are writing, then reload the page.'
                : 'Please close this message and try again.'}
            </p>
          </div>
          {import.meta.env.MODE === 'development' && this.state.error && (
            <details style={{ marginTop: '1rem', textAlign: 'left', width: '100%' }}>
              <summary style={{ cursor: 'pointer', color: 'var(--text-secondary)' }}>
                Error Details (Development Only)
              </summary>
              <pre style={{
                marginTop: '0.5rem',
                padding: '1rem',
                backgroundColor: 'var(--background-secondary)',
                borderRadius: '4px',
                overflow: 'auto',
                fontSize: '0.75rem',
                textAlign: 'left',
              }}>
                {this.state.error.toString()}
                {'\n\n'}
                {this.state.error.stack}
              </pre>
            </details>
          )}
          <div className="modal__actions">
            <button type="button" className="protocol-viewer-error__close" onClick={this.props.onClose}>
              Close
            </button>
            {needsReload && (
              <button
                type="button"
                className="protocol-viewer-error__reload"
                onClick={() => window.location.reload()}
              >
                Reload page
              </button>
            )}
          </div>
        </Modal>
      );
    }

    return this.props.children;
  }
}

export default ProtocolViewerErrorBoundary;
