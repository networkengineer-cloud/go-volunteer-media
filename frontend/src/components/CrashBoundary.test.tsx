import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import CrashBoundary from './CrashBoundary';

const Broken = ({ error = new RangeError('Invalid time value') }: { error?: Error }) => {
  throw error;
};

describe('CrashBoundary', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the page when nothing is wrong', () => {
    render(<CrashBoundary><p>The page</p></CrashBoundary>);
    expect(screen.getByText('The page')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says so instead of a blank page, with ways out', () => {
    render(<CrashBoundary><Broken /></CrashBoundary>);
    expect(screen.getByRole('alert')).toHaveTextContent('Somebody chewed through this page');
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go home' })).toHaveAttribute('href', '/');
  });

  it('says when the app was updated meanwhile', () => {
    render(<CrashBoundary><Broken error={new TypeError('Failed to fetch dynamically imported module: /a.js')} /></CrashBoundary>);
    expect(screen.getByRole('alert')).toHaveTextContent('The app was updated while you had it open.');
  });

  it('shows the next page after going there', () => {
    const { rerender } = render(<CrashBoundary resetKey="/a"><Broken /></CrashBoundary>);
    rerender(<CrashBoundary resetKey="/a"><p>The page</p></CrashBoundary>);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    rerender(<CrashBoundary resetKey="/b"><p>Another page</p></CrashBoundary>);
    expect(screen.getByText('Another page')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('stays when the next page is broken too', () => {
    const { rerender } = render(<CrashBoundary resetKey="/a"><Broken /></CrashBoundary>);
    rerender(<CrashBoundary resetKey="/b"><Broken /></CrashBoundary>);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
