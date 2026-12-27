import { expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { CommentHistory } from '../api/client';
import CommentHistoryModal from './CommentHistoryModal';

const version = (id: number, more: Partial<CommentHistory>): CommentHistory =>
  ({ id, created_at: '2026-12-20T18:00:00Z', comment_id: 1, content: 'A walk', image_url: '', edited_by: 1, ...more });

it('shows every photo of each version', () => {
  render(
    <CommentHistoryModal
      history={[version(3, { image_url: '/a', image_urls: ['/a', '/b'] }), version(2, { image_url: '/c' }), version(1, {})]}
      onClose={() => {}}
    />,
  );
  expect(screen.getAllByRole('img').map((img) => img.getAttribute('src'))).toEqual(['/a', '/b', '/c']);
});
