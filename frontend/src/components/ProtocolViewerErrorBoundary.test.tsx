import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import ProtocolViewerErrorBoundary from './ProtocolViewerErrorBoundary';

function renderFailing(message: string) {
  const Failing = () => {
    throw new TypeError(message);
  };
  render(
    <ProtocolViewerErrorBoundary onClose={() => {}}>
      <Failing />
    </ProtocolViewerErrorBoundary>,
  );
}

describe('ProtocolViewerErrorBoundary', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['Safari', 'Importing a module script failed.'],
    ['Chrome', 'Failed to fetch dynamically imported module: https://example.org/assets/ProtocolViewer-abc.js'],
    ['Firefox', 'error loading dynamically imported module: https://example.org/assets/ProtocolViewer-abc.js'],
  ])('offers a reload when the viewer cannot be fetched (%s)', (_browser, message) => {
    renderFailing(message);
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
  });

  it('suggests trying again after any other error', () => {
    renderFailing('Invalid PDF');
    expect(screen.queryByRole('button', { name: 'Reload page' })).not.toBeInTheDocument();
    expect(screen.getByText(/try again/)).toBeInTheDocument();
  });
});
