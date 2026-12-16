import { Context, type Effect, Layer, Schema } from "effect";
import { causeHelpers } from "../backend/effect-boundary";
import type { RemoteRequestInit, ResponseDecoder } from "./relayed-messaging-installs";

export class RemoteWorkflowError extends Schema.TaggedError<RemoteWorkflowError>()("RemoteWorkflowError", {
  cause: Schema.Defect(),
}) {}

export interface RemoteFileProgress {
  size: number;
  onProgress: (received: number, total: number) => void;
}

export const { io: remoteCall, sync: remoteDecode, rewrap: toRemoteWorkflowError } = causeHelpers(RemoteWorkflowError);

export type RemoteRequestFn = <T>(
  serverId: string,
  path: string,
  decoder: ResponseDecoder<T>,
  init?: RemoteRequestInit,
) => Effect.Effect<T, RemoteWorkflowError>;

export class RemoteRequest extends Context.Service<
  RemoteRequest,
  {
    request: RemoteRequestFn;
  }
>()("openbot/main/RemoteRequest") {
  static layer(request: RemoteRequestFn) {
    return Layer.succeed(
      RemoteRequest,
      RemoteRequest.of({
        request,
      }),
    );
  }
}
