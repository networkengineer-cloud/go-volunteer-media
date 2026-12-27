const KINDS: Record<string, string> = { pdf: 'PDF', docx: 'Word', xlsx: 'Excel' };

export const extensionOf = (fileName: string) => fileName.match(/\.(\w+)$/)?.[1].toLowerCase() ?? '';

// "Word", for people
export const fileKind = (fileName: string) => {
  const extension = extensionOf(fileName);
  return KINDS[extension] ?? extension.toUpperCase();
};

export const fileSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
