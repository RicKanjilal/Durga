// Engines the UI may start. Executables come only from the person launching the
// server (flags, engines.json, or the built-in default paths): the browser can
// pick an id but can never name a program to run.

import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const studioDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootDir = path.resolve(studioDir, '..');

const DEFAULTS = [
  { name: 'Durga', candidates: ['engine/durga', 'engine/bin/durga', 'engine/build/durga'] },
  { name: 'Monstrosity VX++ (baseline)', candidates: ['baseline/cpp/monstrosity'] },
];

function isExecutable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'engine';

/**
 * @param extra   [{name, path, args?}] from --engine flags
 * @param config  path of a JSON file holding the same shape
 */
export function createRegistry({ extra = [], config = path.join(studioDir, 'engines.json'), defaults = true } = {}) {
  const entries = new Map();
  const problems = [];
  const add = (name, file, args = []) => {
    if (!isExecutable(file)) {
      problems.push(`${name}: not an executable file: ${file}`);
      return;
    }
    let id = slug(name);
    for (let n = 2; entries.has(id); n++) id = `${slug(name)}-${n}`;
    entries.set(id, { id, name, path: file, args });
  };

  for (const { name, path: file, args } of extra) add(name, path.resolve(file), args);

  if (config && existsSync(config)) {
    try {
      for (const { name, path: file, args } of JSON.parse(readFileSync(config, 'utf8'))) {
        add(name, path.resolve(path.dirname(config), file), args);
      }
    } catch (error) {
      problems.push(`${config}: ${error.message}`);
    }
  }

  if (defaults) {
    for (const { name, candidates } of DEFAULTS) {
      const file = candidates.map((c) => path.join(rootDir, c)).find(isExecutable);
      if (file) add(name, file);
    }
  }

  return {
    owners: new Map(), // engine id -> the session currently running it
    problems,
    get: (id) => entries.get(id) ?? null,
    list: () => [...entries.values()].map(({ id, name }) => ({ id, name })),
  };
}
