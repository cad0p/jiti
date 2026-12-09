// The micro fixtures: one shared dependency, N importers, one entry.
//
// `esm` puts a .js file in a "type": "module" package, which jiti hands to
// Node's native ESM loader in async mode: the regression. `cjs` is the same
// shape with a CommonJS dependency: the control, where the memo cannot apply.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DEPS = {
  esm: { name: "esm-dep", type: "module", file: "index.js", index: "export const value = 'esm-dep';" },
  cjs: { name: "cjs-dep", type: undefined, file: "index.js", index: "exports.value = 'cjs-dep';" },
};

/**
 * Write the fixture under `root` and return { dir, entry, dep, importers }.
 * The dependency bumps a global counter on evaluation, so a case can prove
 * Node still evaluates it once whatever jiti does.
 */
export function installFx(root, { kind = "esm", importers }) {
  const dep = DEPS[kind];
  if (!dep) throw new Error(`unknown fixture kind: ${kind}`);
  const depDir = join(root, "node_modules", dep.name);
  mkdirSync(depDir, { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: `jiti-bench-fx-${kind}`, private: true }, null, 2) + "\n",
  );
  writeFileSync(
    join(depDir, "package.json"),
    JSON.stringify(
      { name: dep.name, version: "1.0.0", ...(dep.type ? { type: dep.type } : {}), main: dep.file },
      null,
      2,
    ) + "\n",
  );
  writeFileSync(
    join(depDir, dep.file),
    [`globalThis.__jitiBenchDepEvals = (globalThis.__jitiBenchDepEvals || 0) + 1;`, dep.index, ""].join("\n"),
  );

  const entryLines = [];
  for (let i = 0; i < importers; i++) {
    writeFileSync(
      join(root, `imp-${i}.ts`),
      `import { value } from "${dep.name}";\nexport default value;\n`,
    );
    entryLines.push(`import v${i} from "./imp-${i}";`);
  }
  entryLines.push(`export const all = [${Array.from({ length: importers }, (_, i) => `v${i}`).join(", ")}];`);
  const entry = join(root, "entry.ts");
  writeFileSync(entry, entryLines.join("\n") + "\n");

  return { dir: root, entry, depFile: join(depDir, dep.file), depPkg: join(depDir, "package.json"), importers };
}
