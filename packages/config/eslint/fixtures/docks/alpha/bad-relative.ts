// Deliberate violation: dock alpha imports dock beta by relative path.
import { betaThing } from '../beta/thing';

export const x = betaThing;
