import { cn } from '@clinic-os/ui';
import { Search } from 'lucide-react';
import type { AdminDrugScheduleFilter } from '../../lib/admin-api';
import type { DrugMasterState } from './use-drug-master';

export interface DrugMasterTabProps {
  drugMaster: DrugMasterState;
}

export function DrugMasterTab({ drugMaster }: DrugMasterTabProps) {
  const {
    drugs,
    drugsLoading,
    drugsError,
    drugQuery,
    setDrugQuery,
    drugSchedule,
    setDrugSchedule,
    setDrugPage,
    loadDrugs,
  } = drugMaster;

  return (
    <section className="flex flex-col gap-gutter-lg">
      {drugs && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-md tabular-nums">
          <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Global Brands
            </span>
            <p className="font-headline text-headline-md text-light-on-surface mt-gutter-xs">
              {drugs.stats.total_drugs.toLocaleString('en-IN')}
            </p>
          </div>
          <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Unique Salts
            </span>
            <p className="font-headline text-headline-md text-light-on-surface mt-gutter-xs">
              {drugs.stats.total_salts.toLocaleString('en-IN')}
            </p>
          </div>
          <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Scheduled (H / H1 / X)
            </span>
            <p className="font-title text-title-md text-light-on-surface mt-gutter-xs font-mono">
              {drugs.stats.schedule_counts.H} / {drugs.stats.schedule_counts.H1} /{' '}
              {drugs.stats.schedule_counts.X}
            </p>
          </div>
          <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Phonetic Aliases
            </span>
            <p className="font-headline text-headline-md text-light-on-surface mt-gutter-xs">
              {drugs.stats.total_aliases.toLocaleString('en-IN')}
            </p>
          </div>
        </div>
      )}

      <div
        data-testid="drug-master-panel"
        className="bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden shadow-card"
      >
        <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant flex flex-wrap items-center justify-between gap-gutter-md">
          <div>
            <h2 className="font-title text-title-md text-light-on-surface">
              Indian Drug Master (NRCeS CDCI / SNOMED CT India)
            </h2>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Deterministic safety rules (`@clinic-os/safety`). Zero 1mg/PharmEasy scraping.
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setDrugPage(1);
              void loadDrugs(drugQuery, drugSchedule, 1);
            }}
            className="flex flex-wrap items-center gap-gutter-xs"
          >
            <div className="relative">
              <Search
                className="w-4 h-4 text-light-outline absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search drugs"
                value={drugQuery}
                onChange={(e) => setDrugQuery(e.target.value)}
                placeholder="Brand, salt, or alias…"
                className="min-h-[36px] pl-8 pr-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface"
              />
            </div>
            <select
              aria-label="Filter by schedule"
              value={drugSchedule}
              onChange={(e) => {
                const next = e.target.value as AdminDrugScheduleFilter;
                setDrugSchedule(next);
                setDrugPage(1);
                void loadDrugs(drugQuery, next, 1);
              }}
              className="min-h-[36px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface"
            >
              <option value="all">All Schedules</option>
              <option value="H">Schedule H</option>
              <option value="H1">Schedule H1</option>
              <option value="X">Schedule X</option>
              <option value="otc">OTC / Unscheduled</option>
            </select>
            <button
              type="submit"
              disabled={drugsLoading}
              className="min-h-[36px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary font-label text-label-sm hover:bg-clinical-teal-hover disabled:opacity-50"
            >
              Search
            </button>
          </form>
        </div>

        {drugsError ? (
          <p className="p-gutter-lg font-body text-body-sm text-safety-red">{drugsError}</p>
        ) : drugsLoading && !drugs ? (
          <p className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
            Loading drug master…
          </p>
        ) : !drugs || drugs.items.length === 0 ? (
          <p className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
            No matching drugs found in the global reference catalog.
          </p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
                    <th className="py-gutter-sm px-gutter-lg">Brand &amp; Salt</th>
                    <th className="py-gutter-sm px-gutter-md">Strength / Form</th>
                    <th className="py-gutter-sm px-gutter-md">Schedule</th>
                    <th className="py-gutter-sm px-gutter-md">Hinglish Alias Phonetics</th>
                    <th className="py-gutter-sm px-gutter-lg text-right">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-light-outline-variant font-body text-body-sm">
                  {drugs.items.map((drug) => (
                    <tr key={drug.id}>
                      <td className="py-gutter-md px-gutter-lg">
                        <p className="font-label text-label-lg text-light-on-surface">
                          {drug.brand_name}
                        </p>
                        <p className="text-light-on-surface-variant">{drug.generic_salt}</p>
                      </td>
                      <td className="py-gutter-md px-gutter-md text-light-on-surface-variant">
                        {[drug.strength, drug.dosage_form].filter(Boolean).join(' · ') || '—'}
                      </td>
                      <td className="py-gutter-md px-gutter-md">
                        <span
                          className={cn(
                            'px-gutter-sm py-0.5 rounded font-mono text-mono-sm',
                            drug.schedule === 'X'
                              ? 'bg-safety-red-bg text-on-safety-red-bg'
                              : drug.schedule === 'H1'
                                ? 'bg-safety-amber-bg text-on-safety-amber-bg'
                                : drug.schedule === 'H'
                                  ? 'bg-ai-indigo-soft text-ai-indigo'
                                  : 'bg-light-surface-container text-light-on-surface-variant',
                          )}
                        >
                          {drug.schedule ?? 'OTC'}
                        </span>
                      </td>
                      <td className="py-gutter-md px-gutter-md font-mono text-mono-sm text-light-on-surface-variant">
                        {drug.aliases.length > 0 ? drug.aliases.join(', ') : '—'}
                      </td>
                      <td className="py-gutter-md px-gutter-lg text-right font-mono text-mono-sm text-light-on-surface-variant">
                        {drug.source}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="px-gutter-lg py-gutter-sm border-t border-light-outline-variant flex items-center justify-between font-body text-body-sm text-light-on-surface-variant tabular-nums">
              <span>
                Page {drugs.page} of {drugs.total_pages} · {drugs.total.toLocaleString('en-IN')}{' '}
                matching
              </span>
              <div className="flex items-center gap-gutter-xs">
                <button
                  type="button"
                  disabled={drugsLoading || drugs.page <= 1}
                  onClick={() => {
                    const prevPage = Math.max(1, drugs.page - 1);
                    setDrugPage(prevPage);
                    void loadDrugs(drugQuery, drugSchedule, prevPage);
                  }}
                  className="min-h-[32px] px-gutter-sm rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={drugsLoading || drugs.page >= drugs.total_pages}
                  onClick={() => {
                    const nextPage = Math.min(drugs.total_pages, drugs.page + 1);
                    setDrugPage(nextPage);
                    void loadDrugs(drugQuery, drugSchedule, nextPage);
                  }}
                  className="min-h-[32px] px-gutter-sm rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
