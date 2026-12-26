import type { RxDraftDrug } from '@clinic-os/schemas';
import { useEffect, useState } from 'react';
import { enterPick, formatBrandWithStrength, newMedicine } from '../../consult/medicines';
import { searchDrugs, type DrugSearchMatchDto } from '../../lib/consult-api';
import { SuggestField, type Suggestion } from './SuggestField';

type Search = { query: string; matches: DrugSearchMatchDto[]; failed: boolean };

/** Finds a medicine in the drug list, or adds what was typed. A new medicine has no dose yet. */
export function AddMedicine({ onAdd }: { onAdd: (med: RxDraftDrug) => void }) {
  const [text, setText] = useState('');
  const [search, setSearch] = useState<Search | null>(null);
  const query = text.trim();

  useEffect(() => {
    if (query.length < 2) return;
    let late = false;
    const timer = window.setTimeout(() => {
      searchDrugs(query).then(
        (matches) => !late && setSearch({ query, matches, failed: false }),
        () => !late && setSearch({ query, matches: [], failed: true }),
      );
    }, 180);
    return () => {
      late = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  // Matches of an earlier query are never offered: Enter would add the wrong medicine.
  const current = search?.query === query ? search : null;
  const add = (hit: DrugSearchMatchDto | string) => {
    onAdd(newMedicine(hit));
    setText('');
    setSearch(null);
  };

  const suggestions: Suggestion[] =
    query.length < 2
      ? []
      : [
          ...(current?.matches ?? []).map((hit) => ({
            key: hit.drug_id,
            content: (
              <>
                <span className="font-semibold">
                  {formatBrandWithStrength(hit.brand_name, hit.strength)}
                </span>
                <span>{hit.generic_salt ?? 'Salt not known'}</span>
                {(hit.schedule === 'H1' || hit.schedule === 'X') && (
                  <span className="text-soma-amber">{`Schedule ${hit.schedule}`}</span>
                )}
              </>
            ),
            onPick: () => add(hit),
          })),
          { key: 'typed', content: `Add “${query}” manually`, onPick: () => add(query) },
        ];
  const status =
    query.length < 2
      ? ''
      : !current
        ? 'Searching'
        : current.failed
          ? 'The medicine list did not load. You can add it by name.'
          : enterPick(query, current.matches) === null
            ? 'Choose one: click it, or use the arrow keys and Enter.'
            : '';

  return (
    <SuggestField
      label="Add medicine"
      value={text}
      onChange={setText}
      placeholder="Type a name"
      listLabel="Medicine suggestions"
      suggestions={suggestions}
      status={status}
      onEnter={() => {
        // While the list is still loading, Enter waits: the medicine may be in it.
        const pick = current ? enterPick(query, current.matches) : query.length < 2 ? query : null;
        if (pick) add(pick);
      }}
    />
  );
}
