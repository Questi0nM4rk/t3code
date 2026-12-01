import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as DotService from "../../../dot/DotService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { DotToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(DotToolkit, {
  // The caller is the thread whose MCP session this is, so a thread can only ring for itself.
  t3_dot_call: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "t3_dot_call");
      const dot = yield* DotService.DotService;
      const status = yield* dot.ring({ threadId: thread.threadId, message: input.message }).pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: error.reason === "dot-rings-itself" ? "invalid_request" : "orchestration_error",
              message: error.message,
            }),
        ),
      );
      return { status };
    }),
  ),
});
