import type { EnvironmentId } from "@t3tools/contracts";

/** Leaves every Dot's hidden project out of a project list; a Dot's thread still opens by link. */
export function withoutDotProjects<
  P extends { environmentId: EnvironmentId; workspaceRoot: string },
>(
  projects: ReadonlyArray<P>,
  dotWorkspaceRoots: ReadonlyMap<EnvironmentId, ReadonlySet<string>>,
): ReadonlyArray<P> {
  return projects.filter(
    (project) => dotWorkspaceRoots.get(project.environmentId)?.has(project.workspaceRoot) !== true,
  );
}
