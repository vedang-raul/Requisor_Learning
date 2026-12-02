import {
  ASSET_TRANSITIONS,
  type AssetTrigger,
  INITIAL_ASSET_STATUS,
  INITIAL_RENDER_STATUS,
  isAssetStatus,
  isRenderStatus,
  type JobEventKind,
  nextAssetStatus,
  nextRenderStatus,
  RENDER_TRANSITIONS,
  TERMINAL_ASSET_STATUSES,
  TERMINAL_RENDER_STATUSES,
  type Transition,
} from "@/lib/media/state";
import type { AssetStatus, RenderStatus } from "@/lib/media/types";
import { loose, refusesNaming, thrownBy } from "./fixtures/errors";
import {
  ASSET_DIAGRAM,
  ASSET_TRIGGER_OF,
  type Edge,
  edgesOf,
  endsOf,
  labelsOf,
  RENDER_DIAGRAM,
  RENDER_EVENT_OF,
  startsOf,
  statusesOf,
} from "./fixtures/state-diagrams";

// The state machines must match ARCHITECTURE.md 7.2 and 7.3 edge for edge. The diagrams are
// copied into fixtures/state-diagrams.ts; these tests compare the tables with that copy.

// Records, so the compiler insists that every member of each union is listed.
const ASSET_STATUS_SET: Readonly<Record<AssetStatus, true>> = {
  awaiting_upload: true,
  uploading: true,
  uploaded: true,
  processing: true,
  ready: true,
  failed: true,
  rejected: true,
  quarantined: true,
  deleting: true,
  deleted: true,
};
const RENDER_STATUS_SET: Readonly<Record<RenderStatus, true>> = {
  queued: true,
  submitted: true,
  complete: true,
  error: true,
  canceled: true,
};
const ASSET_STATUSES = Object.keys(ASSET_STATUS_SET) as readonly AssetStatus[];
const RENDER_STATUSES = Object.keys(RENDER_STATUS_SET) as readonly RenderStatus[];
const ASSET_TRIGGERS: readonly AssetTrigger[] = [...new Set(Object.values(ASSET_TRIGGER_OF))];
const RENDER_EVENTS: readonly JobEventKind[] = [...new Set(Object.values(RENDER_EVENT_OF))];
const ASSET_EDGES = edgesOf<AssetStatus, AssetTrigger>(ASSET_DIAGRAM, ASSET_TRIGGER_OF);
const RENDER_EDGES = edgesOf<RenderStatus, JobEventKind>(RENDER_DIAGRAM, RENDER_EVENT_OF);

function tableEdges<S extends string, T extends string>(table: Readonly<Record<T, Transition<S>>>): readonly Edge<S, T>[] {
  return (Object.keys(table) as T[]).flatMap((via) => table[via].from.map((from) => ({ from, via, to: table[via].to })));
}

const shown = (edge: Edge<string, string>): string => `${edge.from} --${edge.via}--> ${edge.to}`;
const sortedNames = (edges: readonly Edge<string, string>[]): readonly string[] => edges.map(shown).toSorted();
const sortedCopy = (values: readonly string[]): readonly string[] => [...values].toSorted();

// Every pair of a status and a trigger that is not an edge of the diagram.
function undrawnPairs<S extends string, T extends string>(
  statuses: readonly S[], triggers: readonly T[], edges: readonly Edge<S, T>[],
): readonly (readonly [S, T])[] {
  const drawn = new Set(edges.map((edge) => `${edge.from} ${edge.via}`));
  return statuses.flatMap((status) => triggers
    .filter((trigger) => !drawn.has(`${status} ${trigger}`))
    .map((trigger) => [status, trigger] as const));
}

// The statuses reachable from `start` by following the table's edges.
function reachable<S extends string, T extends string>(start: S, table: Readonly<Record<T, Transition<S>>>): readonly S[] {
  const edges = tableEdges(table);
  const visit = (seen: readonly S[]): readonly S[] => {
    const next = [...new Set(edges.filter((edge) => seen.includes(edge.from)).map((edge) => edge.to))]
      .filter((status) => !seen.includes(status));
    return next.length === 0 ? seen : visit([...seen, ...next]);
  };
  return visit([start]);
}

const DISTINCTIVE = "zz-distinctive-name-7f3a";
const NOT_STRINGS: readonly (readonly [string, unknown])[] = [
  ["undefined", undefined],
  ["null", null],
  ["a number", 7],
  ["a boolean", true],
  ["an object", {}],
  ["an array holding a valid name", ["ready"]],
  ["a symbol", Symbol("ready")],
];
const PROTOTYPE_NAMES: readonly string[] = ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"];

// True when the call throws a TypeError naming the field, and its message leaves out DISTINCTIVE.
const refusesQuietly = (call: () => unknown, field: string): boolean =>
  refusesNaming(call, field) && !(thrownBy(call) as Error).message.includes(DISTINCTIVE);

describe("the copied diagrams", () => {
  it("draw 19 asset edges between exactly the statuses of AssetStatus", () => {
    expect(ASSET_EDGES).toHaveLength(19);
    expect(sortedCopy(statusesOf(ASSET_DIAGRAM))).toEqual(sortedCopy(ASSET_STATUSES));
  });

  it("draw 5 render edges between exactly the statuses of RenderStatus", () => {
    expect(RENDER_EDGES).toHaveLength(5);
    expect(sortedCopy(statusesOf(RENDER_DIAGRAM))).toEqual(sortedCopy(RENDER_STATUSES));
  });

  it("have one name for each label, and a label for each name", () => {
    expect(sortedCopy(labelsOf(ASSET_DIAGRAM))).toEqual(sortedCopy(Object.keys(ASSET_TRIGGER_OF)));
    expect(sortedCopy(labelsOf(RENDER_DIAGRAM))).toEqual(sortedCopy(Object.keys(RENDER_EVENT_OF)));
    expect(ASSET_TRIGGERS).toHaveLength(16);
    expect(RENDER_EVENTS).toHaveLength(5);
  });
});

describe("nextAssetStatus (ARCHITECTURE.md 7.2)", () => {
  it.each(ASSET_EDGES.map((edge) => [shown(edge), edge] as const))("follows %s", (_name, edge) => {
    expect(nextAssetStatus(edge.from, edge.via)).toBe(edge.to);
  });

  it("returns null for every status and trigger pair that is not an edge", () => {
    const pairs = undrawnPairs(ASSET_STATUSES, ASSET_TRIGGERS, ASSET_EDGES);
    expect(pairs).toHaveLength(10 * 16 - 19);
    const moved = pairs.filter(([status, trigger]) => nextAssetStatus(status, trigger) !== null);
    expect(moved).toEqual([]);
  });

  it.each(["rejected", "deleted"] as const)("refuses every trigger in the terminal status %s", (status) => {
    expect(ASSET_TRIGGERS.map((trigger) => nextAssetStatus(status, trigger))).toEqual(ASSET_TRIGGERS.map(() => null));
  });

  // ListParts can show an oversized or extra part before the browser reports part 1 (K4a). The
  // complete route records the last part report before its checks, so passing needs no new edge.
  it("rejects an asset still awaiting its first part report, but completes only one that is uploading", () => {
    expect(nextAssetStatus("awaiting_upload", "cap_violated_or_wrong_file_type")).toBe("rejected");
    expect(nextAssetStatus("awaiting_upload", "complete_checks_pass")).toBeNull();
    expect(ASSET_TRANSITIONS.cap_violated_or_wrong_file_type.from).toEqual(["awaiting_upload", "uploading"]);
    expect(ASSET_TRANSITIONS.complete_checks_pass.from).toEqual(["uploading"]);
  });

  it("keeps a ready asset ready when an edit render completes", () => {
    expect(nextAssetStatus("ready", "edit_render_completes")).toBe("ready");
  });

  it("leaves a ready asset alone when an edit render fails or a first completion repeats", () => {
    expect(nextAssetStatus("ready", "job_error_or_canceled")).toBeNull();
    expect(nextAssetStatus("ready", "first_render_complete")).toBeNull();
  });

  it("makes no render current while the asset is quarantined", () => {
    expect(nextAssetStatus("quarantined", "edit_render_completes")).toBeNull();
    expect(nextAssetStatus("quarantined", "first_render_complete")).toBeNull();
  });

  it.each([...PROTOTYPE_NAMES, "", "READY", " ready", "queued", DISTINCTIVE])(
    "refuses the unknown status %j, naming the field and not the value",
    (status) => {
      expect(refusesQuietly(() => nextAssetStatus(loose<AssetStatus>(status), "delete_requested"), "current")).toBe(true);
    },
  );

  it.each([...PROTOTYPE_NAMES, "", "DELETE_REQUESTED", "delete requested", "job_error", DISTINCTIVE])(
    "refuses the unknown trigger %j, naming the field and not the value",
    (trigger) => {
      expect(refusesQuietly(() => nextAssetStatus("ready", loose<AssetTrigger>(trigger)), "trigger")).toBe(true);
    },
  );

  it.each(NOT_STRINGS)("refuses %s as a status or a trigger", (_label, value) => {
    expect(refusesNaming(() => nextAssetStatus(loose<AssetStatus>(value), "delete_requested"), "current")).toBe(true);
    expect(refusesNaming(() => nextAssetStatus("ready", loose<AssetTrigger>(value)), "trigger")).toBe(true);
  });

  it("checks the status before the trigger", () => {
    expect(refusesNaming(() => nextAssetStatus(loose<AssetStatus>("x"), loose<AssetTrigger>("y")), "current")).toBe(true);
  });
});

describe("ASSET_TRANSITIONS", () => {
  it("holds exactly the diagram's edges", () => {
    expect(sortedNames(tableEdges(ASSET_TRANSITIONS))).toEqual(sortedNames(ASSET_EDGES));
  });

  it("gives each trigger one target and distinct statuses to leave, for WHERE status = ANY($from)", () => {
    const entries = Object.values<Transition<AssetStatus>>(ASSET_TRANSITIONS);
    expect(entries).toHaveLength(16);
    for (const { from, to } of entries) {
      expect(from.length).toBeGreaterThan(0);
      expect(new Set(from).size).toBe(from.length);
      expect([...from, to].every(isAssetStatus)).toBe(true);
    }
  });

  it("is frozen all the way down", () => {
    expect(Object.isFrozen(ASSET_TRANSITIONS)).toBe(true);
    for (const transition of Object.values<Transition<AssetStatus>>(ASSET_TRANSITIONS)) {
      expect(Object.isFrozen(transition)).toBe(true);
      expect(Object.isFrozen(transition.from)).toBe(true);
    }
    expect(() => (loose<AssetStatus[]>(ASSET_TRANSITIONS.delete_requested.from)).push("uploaded")).toThrow(TypeError);
  });
});

describe("where assets start and end", () => {
  it("starts a new asset where the diagram starts", () => {
    expect(startsOf(ASSET_DIAGRAM)).toEqual([INITIAL_ASSET_STATUS]);
    expect(INITIAL_ASSET_STATUS).toBe("awaiting_upload");
  });

  it("lists the diagram's end states, and only those, as terminal", () => {
    expect(sortedCopy(TERMINAL_ASSET_STATUSES)).toEqual(sortedCopy(endsOf(ASSET_DIAGRAM)));
    expect(Object.isFrozen(TERMINAL_ASSET_STATUSES)).toBe(true);
  });

  it("has no edge out of a terminal status, and one out of every other status", () => {
    const leaving = new Set(tableEdges(ASSET_TRANSITIONS).map((edge) => edge.from));
    const stuck = ASSET_STATUSES.filter((status) => !leaving.has(status));
    expect(sortedCopy(stuck)).toEqual(sortedCopy(TERMINAL_ASSET_STATUSES));
  });

  it("reaches every status from the initial one", () => {
    expect(sortedCopy(reachable(INITIAL_ASSET_STATUS, ASSET_TRANSITIONS))).toEqual(sortedCopy(ASSET_STATUSES));
  });
});

describe("nextRenderStatus (ARCHITECTURE.md 7.3)", () => {
  it.each(RENDER_EDGES.map((edge) => [shown(edge), edge] as const))("follows %s", (_name, edge) => {
    expect(nextRenderStatus(edge.from, edge.via)).toBe(edge.to);
  });

  it("returns null for every status and event pair that is not an edge", () => {
    const pairs = undrawnPairs(RENDER_STATUSES, RENDER_EVENTS, RENDER_EDGES);
    expect(pairs).toHaveLength(5 * 5 - 5);
    const moved = pairs.filter(([status, event]) => nextRenderStatus(status, event) !== null);
    expect(moved).toEqual([]);
  });

  it.each(["complete", "error", "canceled"] as const)("refuses every event in the terminal status %s", (status) => {
    expect(RENDER_EVENTS.map((event) => nextRenderStatus(status, event))).toEqual(RENDER_EVENTS.map(() => null));
  });

  it("only moves forward", () => {
    const rank: Readonly<Record<RenderStatus, number>> = { queued: 0, submitted: 1, complete: 2, error: 2, canceled: 2 };
    const backward = tableEdges(RENDER_TRANSITIONS).filter((edge) => rank[edge.to] <= rank[edge.from]);
    expect(backward).toEqual([]);
  });

  it.each([...PROTOTYPE_NAMES, "", "QUEUED", "ready", DISTINCTIVE])(
    "refuses the unknown status %j, naming the field and not the value",
    (status) => {
      expect(refusesQuietly(() => nextRenderStatus(loose<RenderStatus>(status), "job_error"), "current")).toBe(true);
    },
  );

  it.each([...PROTOTYPE_NAMES, "", "COMPLETE", "ERROR", "CANCELED", "delete_requested", DISTINCTIVE])(
    "refuses the unknown event %j, naming the field and not the value",
    (event) => {
      expect(refusesQuietly(() => nextRenderStatus("submitted", loose<JobEventKind>(event)), "event")).toBe(true);
    },
  );

  it.each(NOT_STRINGS)("refuses %s as a status or an event", (_label, value) => {
    expect(refusesNaming(() => nextRenderStatus(loose<RenderStatus>(value), "job_error"), "current")).toBe(true);
    expect(refusesNaming(() => nextRenderStatus("submitted", loose<JobEventKind>(value)), "event")).toBe(true);
  });
});

describe("RENDER_TRANSITIONS", () => {
  it("holds exactly the diagram's edges", () => {
    expect(sortedNames(tableEdges(RENDER_TRANSITIONS))).toEqual(sortedNames(RENDER_EDGES));
  });

  it("gives each event one target and distinct statuses to leave", () => {
    const entries = Object.values<Transition<RenderStatus>>(RENDER_TRANSITIONS);
    expect(entries).toHaveLength(5);
    for (const { from, to } of entries) {
      expect(from.length).toBeGreaterThan(0);
      expect(new Set(from).size).toBe(from.length);
      expect([...from, to].every(isRenderStatus)).toBe(true);
    }
  });

  it("is frozen all the way down", () => {
    expect(Object.isFrozen(RENDER_TRANSITIONS)).toBe(true);
    for (const transition of Object.values<Transition<RenderStatus>>(RENDER_TRANSITIONS)) {
      expect(Object.isFrozen(transition)).toBe(true);
      expect(Object.isFrozen(transition.from)).toBe(true);
    }
  });
});

describe("where renders start and end", () => {
  it("starts a new render where the diagram starts", () => {
    expect(startsOf(RENDER_DIAGRAM)).toEqual([INITIAL_RENDER_STATUS]);
    expect(INITIAL_RENDER_STATUS).toBe("queued");
  });

  it("lists the diagram's end states, and only those, as terminal", () => {
    expect(sortedCopy(TERMINAL_RENDER_STATUSES)).toEqual(sortedCopy(endsOf(RENDER_DIAGRAM)));
    expect(Object.isFrozen(TERMINAL_RENDER_STATUSES)).toBe(true);
  });

  it("has no edge out of a terminal status, and one out of every other status", () => {
    const leaving = new Set(tableEdges(RENDER_TRANSITIONS).map((edge) => edge.from));
    const stuck = RENDER_STATUSES.filter((status) => !leaving.has(status));
    expect(sortedCopy(stuck)).toEqual(sortedCopy(TERMINAL_RENDER_STATUSES));
  });

  it("reaches every status from the initial one", () => {
    expect(sortedCopy(reachable(INITIAL_RENDER_STATUS, RENDER_TRANSITIONS))).toEqual(sortedCopy(RENDER_STATUSES));
  });
});

describe("isAssetStatus and isRenderStatus", () => {
  it.each(ASSET_STATUSES)("knows %s as an asset status only", (status) => {
    expect(isAssetStatus(status)).toBe(true);
    expect(isRenderStatus(status)).toBe(false);
  });

  it.each(RENDER_STATUSES)("knows %s as a render status only", (status) => {
    expect(isRenderStatus(status)).toBe(true);
    expect(isAssetStatus(status)).toBe(false);
  });

  it.each([...PROTOTYPE_NAMES, "", "READY", "Queued", "ready ", ...NOT_STRINGS.map(([, value]) => value)])(
    "answers false for %p, without throwing",
    (value) => {
      expect(isAssetStatus(value)).toBe(false);
      expect(isRenderStatus(value)).toBe(false);
    },
  );
});
