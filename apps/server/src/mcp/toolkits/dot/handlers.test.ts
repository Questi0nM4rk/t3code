import { expect, it } from "@effect/vitest";
import { DotError, DotId, EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as DotService from "../../../dot/DotService.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as DotHandlers from "./handlers.ts";
import { DotToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:dot");
const threadId = ThreadId.make("thread:dot");
const jeff = DotId.make("dot-jeff");

it.effect("rings the Dot it names for the calling thread, and refuses an unknown Dot", () =>
  Effect.gen(function* () {
    const rung: Array<{ readonly dotId: DotId; readonly threadId: ThreadId }> = [];
    const layerDependencies = Layer.mergeAll(
      ThreadCommandExecutor.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId,
        requestNamespace: "provider:dot",
        thread: {
          threadId,
          providerSessionId: "provider:dot",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
      }),
      // The service's own refusal of a Dot it does not know.
      Layer.mock(DotService.DotService)({
        ring: (input) =>
          input.dotId === jeff
            ? Effect.sync(() => {
                rung.push({ dotId: input.dotId, threadId: input.threadId });
                return "ringing" as const;
              })
            : Effect.fail(new DotError({ reason: "not-found" })),
      }),
    );
    yield* Effect.gen(function* () {
      const toolkit = yield* DotToolkit;
      const call = (dotId: string) =>
        toolkit.handle("t3_dot_call", { dotId: DotId.make(dotId), message: "Done." }).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((parts) => parts.at(-1)?.result),
        );

      expect(yield* call("dot-jeff")).toEqual({ status: "ringing" });
      expect(yield* call("no-such-dot")).toEqual(
        expect.objectContaining({ code: "invalid_request", message: "This Dot does not exist." }),
      );
      expect(rung).toEqual([{ dotId: jeff, threadId }]);
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(DotHandlers.layer).pipe(
          Layer.provideMerge(layerDependencies),
        ),
      ),
    );
  }),
);
