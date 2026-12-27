const KINDS: Record<string, string> = { pdf: 'PDF', docx: 'Word', xlsx: 'Excel' };

const MAX_MB = 20; // the server's

export const extensionOf = (fileName: string) => fileName.match(/\.(\w+)$/)?.[1].toLowerCase() ?? '';

// "Word", for people
export const fileKind = (fileName: string) => {
  const extension = extensionOf(fileName);
  return KINDS[extension] ?? extension.toUpperCase();
};

export const fileSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

// Why the server would refuse a file someone picked, if it would.
export function fileProblem(file: File, extensions: string[]): string | undefined {
  if (!extensions.includes(extensionOf(file.name))) {
    const kinds = extensions.map((extension) => (extension === 'pdf' ? 'PDF' : `${KINDS[extension]} (${extension.toUpperCase()})`));
    return `That file type is not supported. Pick a ${new Intl.ListFormat('en-US', { type: 'disjunction' }).format(kinds)} file.`;
  }
  if (file.size > MAX_MB * 1024 * 1024) return `That file is too big. It can be ${MAX_MB} MB at most.`;
}
