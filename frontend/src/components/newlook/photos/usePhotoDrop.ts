import { useEffect, useRef, useState } from 'react';

// Files dropped or pasted anywhere on the page. Returns whether some are held
// over it. A page has to take them itself: the browser would open a dropped
// photo in its place.
export function usePhotoDrop(enabled: boolean, onFiles: (files: File[]) => void): boolean {
  const [isOver, setIsOver] = useState(false);
  const onFilesRef = useRef(onFiles);
  useEffect(() => {
    onFilesRef.current = onFiles;
  }, [onFiles]);

  useEffect(() => {
    // Enters and leaves count the elements it moves over.
    let depth = 0;
    const holdsFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    const show = (e: DragEvent, change: number) => {
      if (!holdsFiles(e)) return;
      depth = Math.max(0, depth + change);
      setIsOver(enabled && depth > 0);
    };
    const enter = (e: DragEvent) => show(e, 1);
    const leave = (e: DragEvent) => show(e, -1);
    const over = (e: DragEvent) => {
      if (holdsFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!holdsFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setIsOver(false);
      if (enabled) onFilesRef.current([...(e.dataTransfer?.files ?? [])]);
    };
    const paste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (!enabled || files.length === 0) return;
      e.preventDefault();
      onFilesRef.current(files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
      window.removeEventListener('paste', paste);
      setIsOver(false);
    };
  }, [enabled]);

  return isOver;
}
