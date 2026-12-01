import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as DotService from "../../../dot/DotService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const DotCallTool = Tool.make("t3_dot_call", {
  description:
    "Ring the user through the Dot, their voice assistant, when you finished work they wait for or need their decision; not for progress. Returns at once: `ringing`, or `in-call` if they are on a call. Their answer arrives as a new message in this thread, so end your turn. A newer call replaces the older.",
  parameters: Schema.Struct({
    message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(400)).annotate({
      description: "One or two sentences: what you finished, or the decision with its options.",
    }),
  }),
  success: Schema.Struct({ status: Schema.Literals(["ringing", "in-call"]) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    DotService.DotService,
  ],
})
  .annotate(Tool.Title, "Call the user")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const DotToolkit = Toolkit.make(DotCallTool);
