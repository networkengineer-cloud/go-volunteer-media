import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { animalCommentsApi, animalsApi, groupsApi } from '../api/client';
import { ToastProvider } from '../contexts/ToastContext';
import PhotoGallery from './PhotoGallery';

const look = vi.hoisted(() => ({ isNew: false }));
vi.mock('../hooks/useNewLook', () => ({ useNewLook: () => look.isNew }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 1, public_id: 'me' }, isAdmin: false }) }));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return {
    ...actual,
    animalsApi: { ...actual.animalsApi, getById: vi.fn(), getMedia: vi.fn() },
    groupsApi: { ...actual.groupsApi, getById: vi.fn(), getMembership: vi.fn() },
    animalCommentsApi: { ...actual.animalCommentsApi, getAll: vi.fn() },
  };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/groups/7/animals/5/photos']}>
      <ToastProvider>
        <Routes>
          <Route path="/groups/:groupId/animals/:id/photos" element={<PhotoGallery />} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.mocked(animalsApi.getById).mockImplementation(() => answer({ id: 5, group_id: 7, name: 'Juniper', status: 'available' }));
  vi.mocked(animalsApi.getMedia).mockImplementation(() => answer({ images: [], videos: [] }));
  vi.mocked(groupsApi.getById).mockImplementation(() => answer({ id: 7, name: 'Dogs' }));
  vi.mocked(groupsApi.getMembership).mockImplementation(() => answer({ is_group_admin: false }));
  vi.mocked(animalCommentsApi.getAll).mockImplementation(() => answer({ comments: [], total: 0, hasMore: false }));
});

describe('PhotoGallery', () => {
  it("is today's gallery without the new look", async () => {
    look.isNew = false;
    renderPage();
    expect(await screen.findByRole('heading', { name: "Juniper's Photos" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ Upload Media' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add photos' })).not.toBeInTheDocument();
  });

  it("is the animal's photos page in the new look", async () => {
    look.isNew = true;
    renderPage();
    expect(await screen.findByRole('button', { name: 'Add photos' })).toBeInTheDocument();
    expect(await screen.findByText('No photos of Juniper yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Upload Media' })).not.toBeInTheDocument();
  });
});
