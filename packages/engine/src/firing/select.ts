/** Select: chooses units by index, keeping their combine order. */
import { type Select, SelectProgramOutput, type Unit } from "@pelagus/spec";
import { runStageProgram } from "./stage-program.js";
import { type StageContext, StageError } from "./types.js";

export async function select(spec: Select, units: Unit[], context: StageContext): Promise<number[]> {
  const indices = units.map((_, i) => i);
  switch (spec.kind) {
    case "all":
      return indices;
    case "first":
      return indices.slice(0, 1);
    case "top-k":
      return indices.slice(0, spec.k);
    case "program": {
      const { selected } = (await runStageProgram("select", spec, { units }, SelectProgramOutput, context)) as { selected: number[] };
      const wrong = selected.find((i, at) => i >= units.length || selected.indexOf(i) !== at);
      if (wrong !== undefined) throw new StageError(`select program chose unit ${wrong}, which does not exist or is chosen twice`);
      return selected;
    }
  }
}
