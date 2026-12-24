import type { OwnerDocksPlanDto } from '../lib/owner-api';
import { SettingsPage } from './SettingsPage';

export interface DocksPlanPageProps {
  onNavigate?: (path: string) => void;
  /** Optional preloaded state for isolated SSR / unit tests. */
  initialState?: OwnerDocksPlanDto;
}

/** Features and plan is a section of Settings; /docks opens straight on it. */
export function DocksPlanPage({ onNavigate, initialState }: DocksPlanPageProps) {
  return <SettingsPage initialTab="features" onNavigate={onNavigate} initialPlan={initialState} />;
}
