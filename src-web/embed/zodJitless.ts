// Runs zod without its code generation. By default zod probes `new Function("")` when it builds a schema, and compiles
// object parsers with it; a page whose policy has no `'unsafe-eval'` reports that probe as a violation. zod reads this
// setting as each schema is built, which is at import, so this module must evaluate before any module that builds a
// schema: the component imports it first. The setting is the bundled copy's own, never the host's.
import { z } from 'zod/v4';

/** True once zod runs without code generation. The component reads it, so its import is a value import. */
export const ZOD_JITLESS: boolean = z.config({ jitless: true }).jitless === true;
