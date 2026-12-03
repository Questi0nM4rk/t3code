import { type DotError, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as DotService from "../../../dot/DotService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { DotToolkit } from "./tools.ts";

const toFailure = (error: DotError) =>
  new OrchestratorMcpFailure({
    code:
      error.reason === "dot-rings-itself" || error.reason === "not-found"
        ? "invalid_request"
        : "orchestration_error",
    message: error.message,
  });

export const layer = McpToolAccess.toLayer(DotToolkit, {
  t3_dot_list: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const dot = yield* DotService.DotService;
      return { dots: yield* dot.listForAgent.pipe(Effect.mapError(toFailure)) };
    }),
  ),
  // The caller is the thread whose MCP session this is, so a thread can only ring for itself.
  t3_dot_call: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "t3_dot_call");
      const dot = yield* DotService.DotService;
      const status = yield* dot
        .ring({ dotId: input.dotId, threadId: thread.threadId, message: input.message })
        .pipe(Effect.mapError(toFailure));
      return { status };
    }),
  ),
});
