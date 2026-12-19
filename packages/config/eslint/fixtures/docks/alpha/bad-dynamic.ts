// Deliberate violation: dynamic import of another dock.
export const load = () => import('../beta/thing');
