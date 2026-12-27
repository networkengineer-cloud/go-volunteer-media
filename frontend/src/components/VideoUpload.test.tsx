import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import VideoUpload from './VideoUpload';
import { animalsApi } from '../api/client';

vi.mock('../api/client', () => ({
  animalsApi: {
    uploadVideo: vi.fn(),
  },
}));

const originalCreateElement = document.createElement.bind(document);
let simulateExtractionFailure = false;

// The element handlers VideoUpload assigns, which the mocks below call
// without an event, the way the browser fires them after load() or a seek.
type MockVideoHandlers = {
  onloadedmetadata: (() => void) | null;
  onseeked: (() => void) | null;
  onerror: (() => void) | null;
  load: () => void;
};
const handlers = (el: HTMLElement) => el as unknown as MockVideoHandlers;

function makeMockVideo() {
  const el = originalCreateElement('div') as unknown as HTMLVideoElement;
  Object.defineProperty(el, 'videoWidth', { value: 640, writable: true });
  Object.defineProperty(el, 'videoHeight', { value: 480, writable: true });
  Object.defineProperty(el, 'duration', { value: 5, writable: true });
  el.muted = false;
  el.playsInline = false;
  el.preload = '';
  el.src = '';
  handlers(el).onloadedmetadata = null;
  handlers(el).onseeked = null;
  handlers(el).onerror = null;
  handlers(el).load = function () {
    Promise.resolve().then(() => handlers(el).onloadedmetadata?.());
  };
  Object.defineProperty(el, 'currentTime', {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    set(_val: number) {
      Promise.resolve().then(() => handlers(el).onseeked?.());
    },
    get() { return 0; },
    configurable: true,
  });
  return el;
}

function makeMockCanvas() {
  const el = originalCreateElement('div') as unknown as HTMLCanvasElement;
  el.width = 0;
  el.height = 0;
  (el as unknown as { getContext: () => unknown }).getContext = () => ({ drawImage: vi.fn() });
  el.toBlob = (cb: (blob: Blob | null) => void) => {
    cb(new Blob(['fake-jpeg'], { type: 'image/jpeg' }));
  };
  return el;
}

const defaultProps = {
  groupId: 1,
  animalId: 2,
  onSuccess: vi.fn(),
  onCancel: vi.fn(),
};

beforeEach(() => {
  simulateExtractionFailure = false;
  defaultProps.onSuccess.mockReset();
  defaultProps.onCancel.mockReset();
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-thumbnail');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
    if (tag === 'video') {
      const el = makeMockVideo();
      if (simulateExtractionFailure) {
        handlers(el).load = function () {
          Promise.resolve().then(() => handlers(el).onerror?.());
        };
      }
      return el;
    }
    if (tag === 'canvas') return makeMockCanvas();
    return originalCreateElement(tag);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('VideoUpload', () => {
  describe('initial state (no file selected)', () => {
    it('renders the drop zone', () => {
      render(<VideoUpload {...defaultProps} />);
      expect(screen.getByRole('button', { name: 'Choose a video file' })).toBeInTheDocument();
    });

    it('does not render the thumbnail banner', () => {
      render(<VideoUpload {...defaultProps} />);
      expect(screen.queryByRole('button', { name: 'Change video' })).not.toBeInTheDocument();
    });

    it('disables the caption field', () => {
      render(<VideoUpload {...defaultProps} />);
      expect(screen.getByPlaceholderText('Caption (optional)')).toBeDisabled();
    });

    it('disables the upload button', () => {
      render(<VideoUpload {...defaultProps} />);
      expect(screen.getByRole('button', { name: 'Upload Video' })).toBeDisabled();
    });

    it('enables the cancel button', () => {
      render(<VideoUpload {...defaultProps} />);
      expect(screen.getByRole('button', { name: 'Cancel' })).not.toBeDisabled();
    });
  });

  async function selectFile(container: HTMLElement, filename = 'clip.mp4', type = 'video/mp4') {
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['video-data'], filename, { type });
    await userEvent.upload(input, file);
  }

  describe('file selected state', () => {
    it('shows the thumbnail banner after a valid file is selected', async () => {
      const { container } = render(<VideoUpload {...defaultProps} />);
      await selectFile(container);
      expect(screen.getByRole('button', { name: 'Change video' })).toBeInTheDocument();
    });

    it('hides the drop zone after a file is selected', async () => {
      const { container } = render(<VideoUpload {...defaultProps} />);
      await selectFile(container);
      expect(screen.queryByRole('button', { name: 'Choose a video file' })).not.toBeInTheDocument();
    });

    it('displays the filename in the thumbnail meta', async () => {
      const { container } = render(<VideoUpload {...defaultProps} />);
      await selectFile(container, 'my-clip.mp4');
      expect(screen.getByText(/my-clip\.mp4/)).toBeInTheDocument();
    });

    it('enables the caption field', async () => {
      const { container } = render(<VideoUpload {...defaultProps} />);
      await selectFile(container);
      expect(screen.getByPlaceholderText('Caption (optional)')).not.toBeDisabled();
    });

    it('enables the upload button', async () => {
      const { container } = render(<VideoUpload {...defaultProps} />);
      await selectFile(container);
      expect(screen.getByRole('button', { name: 'Upload Video' })).not.toBeDisabled();
    });

    it('sets the thumbnail background image once the extraction promise resolves', async () => {
      const { container } = render(<VideoUpload {...defaultProps} />);
      await selectFile(container);
      await waitFor(() => {
        const bg = container.querySelector('.video-upload__thumbnail-bg') as HTMLElement;
        expect(bg.style.backgroundImage).toBe('url("blob:mock-thumbnail")');
      });
    });

    it('clears the selection and returns to drop zone when ✕ is clicked', async () => {
      const user = userEvent.setup();
      const { container } = render(<VideoUpload {...defaultProps} />);
      await selectFile(container);
      await user.click(screen.getByRole('button', { name: 'Remove selected video' }));
      expect(screen.getByRole('button', { name: 'Choose a video file' })).toBeInTheDocument();
    });

    it('resets the caption when the selection is cleared', async () => {
      const user = userEvent.setup();
      const { container } = render(<VideoUpload {...defaultProps} />);
      await selectFile(container);
      await user.type(screen.getByPlaceholderText('Caption (optional)'), 'My caption');
      await user.click(screen.getByRole('button', { name: 'Remove selected video' }));
      await selectFile(container);
      expect(screen.getByPlaceholderText('Caption (optional)')).toHaveValue('');
    });

    it('clears an existing error when a new valid file is selected', async () => {
      const { container } = render(<VideoUpload {...defaultProps} />);
      const input = container.querySelector('input[type="file"]') as HTMLInputElement;
      // Select invalid file to trigger an error
      const invalidFile = new File(['data'], 'clip.avi', { type: 'video/avi' });
      Object.defineProperty(input, 'files', {
        value: [invalidFile],
        writable: false,
        configurable: true,
      });
      input.dispatchEvent(new Event('change', { bubbles: true }));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeInTheDocument();
      });

      // Select a valid file — error should clear
      const validFile = new File(['video'], 'clip.mp4', { type: 'video/mp4' });
      Object.defineProperty(input, 'files', {
        value: [validFile],
        writable: false,
        configurable: true,
      });
      input.dispatchEvent(new Event('change', { bubbles: true }));

      await waitFor(() => {
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      });
    });
  });

  describe('validation errors', () => {
    it('shows error for unsupported file type', async () => {
      const { container } = render(<VideoUpload {...defaultProps} />);
      const input = container.querySelector('input[type="file"]') as HTMLInputElement;
      // Try bypassing the input's accept attribute by directly triggering the change event
      const file = new File(['data'], 'clip.avi', { type: 'video/avi' });
      // Manually set the files property and trigger change
      Object.defineProperty(input, 'files', {
        value: [file],
        writable: false,
        configurable: true,
      });
      const event = new Event('change', { bubbles: true });
      input.dispatchEvent(event);
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Only MP4 and MOV videos are supported.');
      });
    });

    it('shows error for oversized file', async () => {
      const { container } = render(<VideoUpload {...defaultProps} />);
      const input = container.querySelector('input[type="file"]') as HTMLInputElement;
      const bigFile = new File(['x'.repeat(1)], 'huge.mp4', { type: 'video/mp4' });
      Object.defineProperty(bigFile, 'size', { value: 201 * 1024 * 1024 });
      await userEvent.upload(input, bigFile);
      expect(screen.getByRole('alert')).toHaveTextContent('This video is too large.');
    });
  });

  describe('preselectedFile prop', () => {
    it('shows thumbnail banner immediately when a valid preselectedFile is provided', async () => {
      const file = new File(['video-data'], 'preselected.mp4', { type: 'video/mp4' });
      render(<VideoUpload {...defaultProps} preselectedFile={file} />);
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Change video' })).toBeInTheDocument();
      });
      expect(screen.queryByRole('button', { name: 'Choose a video file' })).not.toBeInTheDocument();
    });

    it('shows filename in thumbnail meta for a preselected file', async () => {
      const file = new File(['video-data'], 'preselected.mp4', { type: 'video/mp4' });
      render(<VideoUpload {...defaultProps} preselectedFile={file} />);
      await waitFor(() => {
        expect(screen.getByText(/preselected\.mp4/)).toBeInTheDocument();
      });
    });

    it('shows error and drop zone for an invalid preselected file type', async () => {
      const file = new File(['data'], 'clip.avi', { type: 'video/avi' });
      render(<VideoUpload {...defaultProps} preselectedFile={file} />);
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Only MP4 and MOV videos are supported.');
      });
      expect(screen.getByRole('button', { name: 'Choose a video file' })).toBeInTheDocument();
    });

    it('shows error and drop zone for an oversized preselected file', async () => {
      const file = new File(['x'], 'huge.mp4', { type: 'video/mp4' });
      Object.defineProperty(file, 'size', { value: 201 * 1024 * 1024 });
      render(<VideoUpload {...defaultProps} preselectedFile={file} />);
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('This video is too large.');
      });
      expect(screen.getByRole('button', { name: 'Choose a video file' })).toBeInTheDocument();
    });
  });

  describe('thumbnail failure state', () => {
    it('shows preview unavailable when extraction fails', async () => {
      simulateExtractionFailure = true;
      const { container } = render(<VideoUpload {...defaultProps} />);
      await selectFile(container);
      await waitFor(() => {
        expect(screen.getByText('Preview unavailable')).toBeInTheDocument();
      });
    });

    it('clears preview unavailable when selection is cleared and re-picked with working extraction', async () => {
      simulateExtractionFailure = true;
      const user = userEvent.setup();
      const { container } = render(<VideoUpload {...defaultProps} />);
      await selectFile(container);
      await waitFor(() => expect(screen.getByText('Preview unavailable')).toBeInTheDocument());

      await user.click(screen.getByRole('button', { name: 'Remove selected video' }));

      simulateExtractionFailure = false;
      await selectFile(container, 'new-clip.mp4');
      await waitFor(() => {
        expect(screen.queryByText('Preview unavailable')).not.toBeInTheDocument();
        expect(screen.getByText(/new-clip\.mp4/)).toBeInTheDocument();
      });
    });
  });

  describe('uploading state', () => {
    it('disables both buttons while uploading', async () => {
      vi.mocked(animalsApi.uploadVideo).mockImplementation(() => new Promise(() => {}));
      const user = userEvent.setup();
      const { container } = render(<VideoUpload {...defaultProps} />);

      const input = container.querySelector('input[type="file"]') as HTMLInputElement;
      await userEvent.upload(input, new File(['video'], 'clip.mp4', { type: 'video/mp4' }));

      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Upload Video' })).not.toBeDisabled()
      );

      await user.click(screen.getByRole('button', { name: 'Upload Video' }));

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
        expect(container.querySelector('.button--loading')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Uploading…' })).toBeDisabled();
      });
    });
  });
});
