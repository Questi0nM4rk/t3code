import type { EnvironmentId } from "@t3tools/contracts";

/** Leaves the Dot's hidden project out of a project list; its thread still opens by link. */
export function withoutDotProjects<
  P extends { environmentId: EnvironmentId; workspaceRoot: string },
>(
  projects: ReadonlyArray<P>,
  serverConfigs: ReadonlyMap<EnvironmentId, { readonly dotWorkspaceRoot?: string | undefined }>,
): ReadonlyArray<P> {
  return projects.filter(
    (project) =>
      serverConfigs.get(project.environmentId)?.dotWorkspaceRoot !== project.workspaceRoot,
  );
}
