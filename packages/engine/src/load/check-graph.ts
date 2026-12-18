/** Checks on the hypergraph of a team: unique ids, endpoints, deliveries per head, cycles, and the schedule. */
import type { CanonicalEndpoint, Schedule } from "@pelagus/spec";
import { BOUNDARY } from "../model.js";
import { pointer } from "../json-pointer.js";
import type { Findings } from "./problems.js";

/** The endpoints of one hyperedge, as written, for the graph checks. */
export interface GraphEdge {
  id: string;
  at: string;
  from: CanonicalEndpoint[];
  to: CanonicalEndpoint[];
}

export interface TeamGraph {
  file: string;
  instances: string[];
  edges: GraphEdge[];
  schedule: Schedule;
}

const INPUT = BOUNDARY.input;
const OUTPUT = BOUNDARY.output;

/**
 * Every check of the hypergraph. Two belong to a scheduler of ours, which
 * invokes every delivery: one hyperedge per head, and no cycle. A team with
 * no scheduler of ours (`schedule: none`) is driven from outside, where the
 * same rule holds as it runs (each invocation takes at most one delivery,
 * each delivery is taken at most once), so for it those two are information.
 */
export function checkGraph(graph: TeamGraph, findings: Findings): void {
  const relaxed = graph.schedule.kind === "none";
  checkUniqueIds(graph, findings);
  for (const edge of graph.edges) checkEndpoints(edge, graph, findings);
  checkOneDeliveryPerHead(graph, findings, relaxed);
  checkAcyclic(graph, findings, relaxed);
  if (graph.schedule.kind === "sequence") checkSequence(graph, graph.schedule.order, findings);
}

/** A definition path names one definition: an instance and a hyperedge of one team never share an id. */
function checkUniqueIds(graph: TeamGraph, findings: Findings): void {
  const instances = new Set(graph.instances);
  for (const edge of graph.edges.filter((e) => instances.has(e.id))) {
    findings.problem(graph.file, edge.at, `'${edge.id}' names both a node instance and a hyperedge; ids in one team are unique`, "rename one");
  }
}

function checkEndpoints(edge: GraphEdge, graph: TeamGraph, findings: Findings): void {
  const known = new Set(graph.instances);
  const report = (side: "from" | "to", i: number, message: string, fix: string) =>
    findings.problem(graph.file, pointer(edge.at, side, i), message, fix);
  const seen = new Set<string>();
  edge.from.forEach((e, i) => {
    if (e.instance === OUTPUT) report("from", i, "'output' cannot be a tail", "use 'output' only in 'to'");
    else if (e.instance !== INPUT && !known.has(e.instance)) report("from", i, `unknown endpoint '${e.instance}'`, `use input or one of: ${graph.instances.join(", ")}`);
    const name = e.field ? `${e.instance}.${e.field}` : e.instance;
    if (seen.has(name)) report("from", i, `tail '${name}' is listed twice`, "list each tail once");
    seen.add(name);
  });
  edge.to.forEach((e, i) => {
    if (e.instance === INPUT) report("to", i, "'input' cannot be a head", "use 'input' only in 'from'");
    else if (e.instance !== OUTPUT && !known.has(e.instance)) report("to", i, `unknown endpoint '${e.instance}'`, `use output or one of: ${graph.instances.join(", ")}`);
    if (e.field || e.role || e.optional) report("to", i, "a head takes no field, role or optional", "remove them from the head");
  });
}

/**
 * Static form of "one invocation is caused by one delivery" for a
 * team without loops or routes: every node instance and the team `output` is
 * the head of exactly one hyperedge. When loops arrive this check is relaxed
 * here, and only here; the dynamic rule stays. `relaxed`: information only.
 */
function checkOneDeliveryPerHead(graph: TeamGraph, findings: Findings, relaxed: boolean): void {
  const incoming = new Map<string, string[]>();
  for (const edge of graph.edges) {
    for (const head of new Set(edge.to.map((e) => e.instance))) incoming.set(head, [...(incoming.get(head) ?? []), edge.id]);
  }
  for (const head of [...graph.instances, OUTPUT]) {
    const edges = incoming.get(head) ?? [];
    if (edges.length === 1) continue;
    const at = head === OUTPUT ? "/driver/hyperedges" : pointer("/driver/nodes", head);
    if (relaxed) findings.inform(graph.file, at, headInformation(head, edges));
    else if (edges.length === 0) findings.problem(graph.file, at, `'${head}' is the head of no hyperedge, so it would never be invoked`, `add a hyperedge to '${head}', or remove it`);
    else findings.problem(graph.file, at, `'${head}' is the head of ${edges.length} hyperedges (${edges.join(", ")}); in a team without loops each head has exactly one`, "merge them into one hyperedge with several tails");
  }
}

/** What a head of no hyperedge, or of several, means in a team driven from outside. */
function headInformation(head: string, edges: string[]): string {
  if (edges.length > 0) return `'${head}' is the head of ${edges.length} hyperedges (${edges.join(", ")}): a scheduled team would need a loop to use them all`;
  if (head === OUTPUT) return "'output' is the head of no hyperedge: nothing can be handed to the team's output, so a run of it can only end failed";
  return `'${head}' is the head of no hyperedge: it takes an input supplied from outside`;
}

function checkAcyclic(graph: TeamGraph, findings: Findings, relaxed: boolean): void {
  const next = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    for (const tail of edge.from) {
      const targets = next.get(tail.instance) ?? new Set<string>();
      for (const head of edge.to) targets.add(head.instance);
      next.set(tail.instance, targets);
    }
  }
  const cycle = findCycle(graph.instances, next);
  if (!cycle) return;
  if (relaxed) findings.inform(graph.file, "/driver/hyperedges", `the hyperedges form a cycle: ${cycle.join(" -> ")}: a scheduled team would need a loop to follow it`);
  else findings.problem(graph.file, "/driver/hyperedges", `the hyperedges form a cycle: ${cycle.join(" -> ")}`, "remove one hand-off of the cycle; loops are not supported yet");
}

/** Depth-first search; returns one cycle as a path whose first and last element are equal. */
function findCycle(nodes: string[], next: Map<string, Set<string>>): string[] | undefined {
  const state = new Map<string, "open" | "done">();
  const path: string[] = [];
  const visit = (n: string): string[] | undefined => {
    if (state.get(n) === "done") return undefined;
    if (state.get(n) === "open") return [...path.slice(path.indexOf(n)), n];
    state.set(n, "open");
    path.push(n);
    for (const m of next.get(n) ?? []) {
      const found = visit(m);
      if (found) return found;
    }
    path.pop();
    state.set(n, "done");
    return undefined;
  };
  for (const n of nodes) {
    const found = visit(n);
    if (found) return found;
  }
  return undefined;
}

/** A sequence lists every hyperedge once, and each only after the hyperedges that deliver to its tails. */
function checkSequence(graph: TeamGraph, order: string[], findings: Findings): void {
  const byId = new Map(graph.edges.map((e) => [e.id, e]));
  const done = new Set<string>([INPUT]);
  order.forEach((id, i) => {
    const at = pointer("/driver/schedule/order", i);
    const edge = byId.get(id);
    if (!edge) return findings.problem(graph.file, at, `unknown hyperedge '${id}'`, `use one of: ${[...byId.keys()].join(", ")}`);
    if (order.indexOf(id) !== i) return findings.problem(graph.file, at, `hyperedge '${id}' is listed twice`, "list each hyperedge once");
    const waiting = edge.from.filter((t) => !done.has(t.instance)).map((t) => t.instance);
    if (waiting.length > 0) {
      findings.problem(graph.file, at, `'${id}' is not ready at its turn: ${waiting.join(", ")} not yet invoked`, "move it after the hyperedges that deliver to its tails");
    }
    for (const head of edge.to) done.add(head.instance);
  });
  for (const id of byId.keys()) {
    if (!order.includes(id)) findings.problem(graph.file, "/driver/schedule/order", `hyperedge '${id}' is not in the sequence, so it would never fire`, `add '${id}' to the order`);
  }
}
