// Run with bun: prints the official node-type set as JSON (the registry seed shape) to stdout.
import { builtinNodeDefs } from '@/core/registry/builtins';
import { exportOfficialNodeDefs } from '@/core/registry/exportOfficial';

process.stdout.write(`${JSON.stringify(exportOfficialNodeDefs(builtinNodeDefs), null, 2)}\n`);
