import type { OrchestrationV2ThreadShellSnapshot, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/**
 * The projects of every Dot, deleted Dots included. `DotService.layer` provides it. A reference,
 * so the thread lists and searches that read it need no Dot service in their own context.
 */
export const HiddenDotProjects = Context.Reference<Effect.Effect<ReadonlySet<ProjectId>>>(
  "t3/dot/HiddenDotProjects",
  { defaultValue: () => Effect.succeed(new Set<ProjectId>()) },
);

/**
 * Every live Dot's own thread. `DotService.layer` provides it; `/mcp` shows the Dot-only tools to
 * these threads alone, not to the threads a Dot starts in its project.
 */
export const DotThreadIds = Context.Reference<Effect.Effect<ReadonlySet<ThreadId>>>(
  "t3/dot/DotThreadIds",
  { defaultValue: () => Effect.succeed(new Set<ThreadId>()) },
);

/**
 * Dot threads are not part of the owner's thread lists or of what agents list and search: a Dot
 * is reached through its own tools, so every list drops the rows of the Dots' projects.
 */
export function withoutDotThreads<Row extends { readonly projectId: ProjectId }>(
  rows: ReadonlyArray<Row>,
  hidden: ReadonlySet<ProjectId>,
): ReadonlyArray<Row> {
  return hidden.size === 0 ? rows : rows.filter((row) => !hidden.has(row.projectId));
}

/** A shell snapshot read, without the Dots' threads in either list. */
export function readingWithoutDotThreads<E1, E2>(
  hidden: ReadonlySet<ProjectId>,
  read: Effect.Effect<Effect.Effect<OrchestrationV2ThreadShellSnapshot, E2>, E1>,
): Effect.Effect<Effect.Effect<OrchestrationV2ThreadShellSnapshot, E2>, E1> {
  return read.pipe(
    Effect.map(
      Effect.map((snapshot) => ({
        ...snapshot,
        threads: withoutDotThreads(snapshot.threads, hidden),
        archivedThreads: withoutDotThreads(snapshot.archivedThreads, hidden),
      })),
    ),
  );
}
