import type {Effect} from "effect";

export interface CentralAuthManager {
  requestAuthorized<T>(path:string,init: RequestInit,decode:(value:unknown)=>T,timeoutMs?:number):Effect.Effect<T,{readonly _tag:"CentralAuthOperationError";readonly cause:unknown}>;
  downloadAuthorized(path:string,timeoutMs?:number):Effect.Effect<Uint8Array,{readonly _tag:"CentralAuthOperationError";readonly cause:unknown}>;
  resolveApiUrl(path:string):string;
}
