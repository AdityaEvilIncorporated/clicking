/** The line under the chosen word. It slides there from the word chosen before. */
export function Mark() {
  return (
    <span
      data-mark
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-soma-pen"
    />
  );
}
