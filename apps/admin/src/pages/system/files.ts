// Reading files the person picks, and handing them one to save.
export async function readAll(files: FileList | null): Promise<{ name: string; text: string }[]> {
  return Promise.all(
    [...(files ?? [])].map(async (file) => ({ name: file.name, text: await file.text() })),
  );
}

export function saveFile(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  URL.revokeObjectURL(url);
}

/** One line of a CSV that opens safely in a spreadsheet: nothing runs as a formula. */
export const csvLine = (cells: readonly (string | number)[]): string =>
  cells
    .map(String)
    .map((c) => (/^[=+\-@\t]/.test(c) ? `'${c}` : c))
    .map((c) => `"${c.replace(/"/g, '""')}"`)
    .join(',');

export const problemOf = (err: unknown): string =>
  err instanceof Error && err.message ? err.message : 'This did not work. Try again.';
