import type { EnvironmentId } from "@t3tools/contracts";

/** Whether a folder is a Dot's: the first Dot's root, or a sibling `<root>-<id>` of another Dot. */
function isDotWorkspaceRoot(workspaceRoot: string, dotWorkspaceRoot: string | undefined) {
  return (
    dotWorkspaceRoot !== undefined &&
    (workspaceRoot === dotWorkspaceRoot || workspaceRoot.startsWith(`${dotWorkspaceRoot}-`))
  );
}

/** Leaves every Dot's hidden project out of a project list; a Dot's thread still opens by link. */
export function withoutDotProjects<
  P extends { environmentId: EnvironmentId; workspaceRoot: string },
>(
  projects: ReadonlyArray<P>,
  serverConfigs: ReadonlyMap<EnvironmentId, { readonly dotWorkspaceRoot?: string | undefined }>,
): ReadonlyArray<P> {
  return projects.filter(
    (project) =>
      !isDotWorkspaceRoot(
        project.workspaceRoot,
        serverConfigs.get(project.environmentId)?.dotWorkspaceRoot,
      ),
  );
}
