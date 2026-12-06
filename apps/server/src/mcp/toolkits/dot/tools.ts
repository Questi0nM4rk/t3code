import { DotId, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as DotService from "../../../dot/DotService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const DotListTool = Tool.make("t3_dot_list", {
  description:
    "List the Dots, the user's voice assistants, to pick one for `t3_dot_call`: each with its id, name, the first line of its personality, and `inCall` if the user is on a call with it.",
  // No `parameters`: an explicit empty Schema.Struct({}) is not a valid MCP input schema.
  success: Schema.Struct({
    dots: Schema.Array(
      Schema.Struct({
        id: DotId,
        name: Schema.String,
        personality: Schema.String,
        inCall: Schema.Boolean,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, DotService.DotService],
})
  .annotate(Tool.Title, "List the Dots")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DotCallTool = Tool.make("t3_dot_call", {
  description:
    "Ring the user through the Dot, their voice assistant, when you finished work they wait for or need their decision; not for progress. Pick the Dot with `t3_dot_list`. Returns at once: `ringing`, or `in-call` if they are on a call with that Dot. Their answer arrives as a new message in this thread, so end your turn. A newer call to the same Dot replaces the older.",
  parameters: Schema.Struct({
    dotId: DotId.annotate({ description: "The Dot's id from `t3_dot_list`." }),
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

const DotHangUpTool = Tool.make("t3_dot_hang_up", {
  description:
    'End your live voice call. Only when the owner explicitly ends it ("bye", "that\'s all", "to je vše"); never on your own, never on silence. The call ends after the voice says your answer.',
  // No `parameters`: an explicit empty Schema.Struct({}) is not a valid MCP input schema.
  success: Schema.Struct({
    status: Schema.Literals(["hanging-up", "already-ending", "not-asked", "no-call"]),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    DotService.DotService,
  ],
})
  .annotate(Tool.Title, "Hang up the call")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlyDotThreads);

export const DotToolkit = Toolkit.make(DotListTool, DotCallTool, DotHangUpTool);
