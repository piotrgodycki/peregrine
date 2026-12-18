// Writes JSON Schema files for the configuration format, used by editors for
// completion and validation (see the yaml-language-server comments in examples/config),
// and for the reading agents send, for authors of agents in other languages.
// Run after `tsc`, since it imports the compiled schemas.
import { mkdir, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import {
  mcpFile,
  peopleFile,
  peregrineFile,
  projectFile,
  readingV1,
  rulesFile,
} from '../dist/index.js';

const BASE =
  'https://raw.githubusercontent.com/piotrgodycki/peregrine/main/packages/schema/json-schema';
const files = {
  peregrine: peregrineFile,
  people: peopleFile,
  project: projectFile,
  rules: rulesFile,
  mcp: mcpFile,
  'reading-v1': readingV1,
};

const outDir = new URL('../json-schema/', import.meta.url);
await mkdir(outDir, { recursive: true });

for (const [name, schema] of Object.entries(files)) {
  const jsonSchema = {
    $id: `${BASE}/${name}.schema.json`,
    ...z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }),
  };
  await writeFile(
    new URL(`${name}.schema.json`, outDir),
    `${JSON.stringify(jsonSchema, null, 2)}\n`,
  );
}
