/**
 * Opens the browser's print window for a PDF, in a hidden frame of its own: never the page itself.
 * Resolves when the window was asked for; rejects when this browser could not do it.
 */
export function printPdf(blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob);
  const frame = document.createElement('iframe');
  frame.title = 'Prescription to print';
  Object.assign(frame.style, {
    position: 'fixed',
    width: '0',
    height: '0',
    border: '0',
    visibility: 'hidden',
  });
  const remove = () => {
    frame.remove();
    URL.revokeObjectURL(url);
  };
  return new Promise((resolve, reject) => {
    const fail = () => {
      window.clearTimeout(tooLong);
      remove();
      reject(new Error('This browser could not open the print window, so nothing was printed.'));
    };
    const tooLong = window.setTimeout(fail, 15_000);
    frame.addEventListener('load', () => {
      const target = frame.contentWindow;
      if (!target) return fail();
      try {
        target.focus();
        target.print();
      } catch {
        return fail();
      }
      window.clearTimeout(tooLong);
      // The print window reads the file while it is open.
      window.setTimeout(remove, 60_000);
      resolve();
    });
    frame.src = url;
    document.body.appendChild(frame);
  });
}
