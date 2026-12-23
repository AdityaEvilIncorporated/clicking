// Drug master search. The query and page stay when the tab changes; loaded on first open.
import { useEffect, useState } from 'react';
import {
  getAdminSystemDrugs,
  type AdminDrugScheduleFilter,
  type AdminDrugsResponse,
} from '../../lib/admin-api';

export function useDrugMaster(active: boolean, initialDrugs?: AdminDrugsResponse) {
  const [drugs, setDrugs] = useState<AdminDrugsResponse | null>(initialDrugs ?? null);
  const [drugsLoading, setDrugsLoading] = useState(false);
  const [drugsError, setDrugsError] = useState<string | null>(null);
  const [drugsAttempted, setDrugsAttempted] = useState(Boolean(initialDrugs));
  const [drugQuery, setDrugQuery] = useState('');
  const [drugSchedule, setDrugSchedule] = useState<AdminDrugScheduleFilter>('all');
  const [drugPage, setDrugPage] = useState(1);

  async function loadDrugs(q: string, schedule: AdminDrugScheduleFilter, page: number) {
    setDrugsLoading(true);
    setDrugsError(null);
    setDrugsAttempted(true);
    try {
      const res = await getAdminSystemDrugs({ q, schedule, page, pageSize: 20 });
      setDrugs(res);
    } catch (err) {
      setDrugsError(err instanceof Error ? err.message : 'Unable to load drug master');
    } finally {
      setDrugsLoading(false);
    }
  }

  useEffect(() => {
    if (active && !drugsAttempted && !drugsLoading) {
      void loadDrugs(drugQuery, drugSchedule, drugPage);
    }
  }, [active, drugsAttempted, drugsLoading, drugQuery, drugSchedule, drugPage]);

  return {
    drugs,
    drugsLoading,
    drugsError,
    drugQuery,
    setDrugQuery,
    drugSchedule,
    setDrugSchedule,
    setDrugPage,
    loadDrugs,
  };
}

export type DrugMasterState = ReturnType<typeof useDrugMaster>;
