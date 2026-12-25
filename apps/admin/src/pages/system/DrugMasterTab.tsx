import { Field, FilledButton, SelectField, SkeletonRows, Table, WordAction } from '@clinic-os/ui';
import { Facts, Heading, Problem } from '../../components/bits';
import type { AdminDrugScheduleFilter } from '../../lib/admin-api';
import { MedicineLists } from './MedicineLists';
import { PharmacistReview } from './PharmacistReview';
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

  const go = (page: number) => {
    setDrugPage(page);
    void loadDrugs(drugQuery, drugSchedule, page);
  };

  return (
    <section data-testid="drug-master-panel" className="flex flex-col gap-4">
      <div>
        <Heading>Medicines</Heading>
        <p className="text-soma-muted">
          The safety checks use this list. It does not use 1mg or PharmEasy data.
        </p>
      </div>
      <MedicineLists onLiveListChanged={() => go(1)} />
      <PharmacistReview onSaved={() => go(1)} />
      <Heading>Search the live list</Heading>
      {drugs && (
        <Facts
          label="Medicine totals"
          items={[
            ['Brands', drugs.stats.total_drugs.toLocaleString('en-IN')],
            ['Salts', drugs.stats.total_salts.toLocaleString('en-IN')],
            [
              'Schedule H / H1 / X',
              `${drugs.stats.schedule_counts.H} / ${drugs.stats.schedule_counts.H1} / ${drugs.stats.schedule_counts.X}`,
            ],
            ['Sound-alike names', drugs.stats.total_aliases.toLocaleString('en-IN')],
          ]}
        />
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          go(1);
        }}
        className="flex flex-wrap items-end gap-6 bg-soma-wash p-4"
      >
        <Field
          label="Search drugs"
          type="search"
          value={drugQuery}
          onChange={(e) => setDrugQuery(e.target.value)}
        />
        <SelectField
          label="Filter by schedule"
          value={drugSchedule}
          onChange={(e) => {
            const next = e.target.value as AdminDrugScheduleFilter;
            setDrugSchedule(next);
            setDrugPage(1);
            void loadDrugs(drugQuery, next, 1);
          }}
        >
          <option value="all">All schedules</option>
          <option value="H">Schedule H</option>
          <option value="H1">Schedule H1</option>
          <option value="X">Schedule X</option>
          <option value="otc">OTC or not confirmed</option>
        </SelectField>
        <FilledButton type="submit" disabled={drugsLoading}>
          Search
        </FilledButton>
      </form>

      {drugsError ? (
        <Problem text={drugsError} onRetry={() => go(1)} />
      ) : drugsLoading && !drugs ? (
        <SkeletonRows label="Loading medicines" rows={6} />
      ) : !drugs || drugs.items.length === 0 ? (
        <p className="text-soma-muted">No medicines match.</p>
      ) : (
        <>
          <Table
            caption="Medicines"
            minWidth={680}
            rows={drugs.items}
            rowKey={(d) => d.id}
            columns={[
              {
                id: 'brand',
                header: 'Brand and salt',
                cell: (d) => (
                  <>
                    <strong className="font-semibold">{d.brand_name}</strong>
                    <span className="block text-soma-muted">{d.generic_salt}</span>
                  </>
                ),
              },
              {
                id: 'form',
                header: 'Strength and form',
                cell: (d) => [d.strength, d.dosage_form].filter(Boolean).join(', ') || 'Not given',
              },
              {
                id: 'schedule',
                header: 'Schedule',
                cell: (d) => d.schedule ?? (d.schedule_confirmed ? 'OTC' : 'Not confirmed'),
              },
              { id: 'alias', header: 'Sounds like', cell: (d) => d.aliases.join(', ') },
              { id: 'source', header: 'Source', cell: (d) => d.source },
            ]}
          />
          <div className="flex flex-wrap items-center gap-6 tabular-nums">
            <span className="mr-auto text-soma-muted">
              Page {drugs.page} of {drugs.total_pages}, {drugs.total.toLocaleString('en-IN')}{' '}
              matching
            </span>
            <WordAction
              disabled={drugsLoading || drugs.page <= 1}
              onClick={() => go(drugs.page - 1)}
            >
              Previous
            </WordAction>
            <WordAction
              disabled={drugsLoading || drugs.page >= drugs.total_pages}
              onClick={() => go(drugs.page + 1)}
            >
              Next
            </WordAction>
          </div>
        </>
      )}
    </section>
  );
}
