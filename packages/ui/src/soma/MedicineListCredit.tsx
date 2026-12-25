/**
 * The credit line that the licence of the Common Drug Codes for India asks for (T-140). The words
 * come from the licence text inside the download; change them only with that text at hand.
 */
export function MedicineListCredit({ release }: { release: string }) {
  // A list loaded with tools/drug-import may carry a name instead of a date.
  const day = /^\d{4}-\d{2}-\d{2}$/.test(release)
    ? new Intl.DateTimeFormat('en-IN', {
        timeZone: 'UTC',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(new Date(`${release}T00:00:00Z`))
    : release;
  return (
    <p lang="en" data-testid="medicine-list-credit" className="text-soma-sm text-soma-muted">
      Medicine names: Common Drug Codes for India, release of {day}, © C-DAC, Pune (National
      Resource Centre for EHR Standards), licensed under{' '}
      <a
        href="https://creativecommons.org/licenses/by/4.0/"
        target="_blank"
        rel="noreferrer"
        className="font-semibold text-soma-pen underline-offset-4 hover:text-soma-deep hover:underline"
      >
        CC BY 4.0
      </a>
      . Changed by Soma. C-DAC does not warrant that it is accurate. This material includes SNOMED
      CT®, originally created by the College of American Pathologists. “SNOMED” and “SNOMED CT” are
      registered trademarks of SNOMED International.
    </p>
  );
}
