// @clinic-os/schemas: Zod contracts shared by apps and docks (T-004).
// Locked once merged: changes need their own PR (AGENTS A3).
export const schemasVersion = '1.0.0';

export * from './common';
export * from './clinic';
export * from './user';
export * from './patient';
export * from './consent';
export * from './encounter';
export * from './vitals';
export * from './checks-off';
export * from './rx';
export * from './prescription';
export * from './events';
export * from './dock';
export * from './errors';
export * from './brand';
