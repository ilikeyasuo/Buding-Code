// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date, effecttsgo/node-builtin-import -- Raw TCP/TLS proxy handshakes, DNS lookup, and WebRTC egress mux run inside Node stream/Promise callbacks outside the Effect runtime.
import * as NodeDnsPromises from "node:dns/promises";
import * as NodeEvents from "node:events";
import * as NodeNet from "node:net";
import * as NodeStream from "node:stream";
import * as NodeTls from "node:tls";
import {
  OpenBotChannelError,
  type OpenBotAgentBrowserProfile,
  type OpenBotBrowserProfile,
  type OpenBotBrowserProfilesAction,
  type OpenBotBrowserProfilesResult,
  type OpenBotBrowserProfilesSnapshot,
  type OpenBotBrowserProxy,
  type OpenBotBrowserProxyFailure,
  type OpenBotBrowserTabProfileBadge,
} from "@t3tools/contracts";
import {
  BROWSER_PROFILE_HUES,
  BrowserProfileStore,
  BrowserProxyStore,
  browserProxyAddressText,
  nextBrowserProfileHue,
  openBrowserProxyRelay,
  parseBrowserProxyAddress,
  socksExit,
  type BrowserProxyConnection,
  type BrowserProxyRecord,
  type BrowserProxyRelay,
  type OpenBotDatabase,
  type RelayExit,
} from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import {
  registerBrowserProfileProxyResolver,
  type ResolvedBrowserProfileProxy,
} from "../preview/ServerBrowserContexts.ts";
import { runOpenBotMigrations } from "./OpenBotMigrations.ts";
import { routineCipher } from "./routineCipher.ts";

const PROXY_CONNECT_TIMEOUT_MS = 20_000;
const PROXY_HEAD_MAX_BYTES = 64 * 1024;
const SITE_REFUSALS_MAX = 64;

export const BROWSER_EGRESS_CAPABILITY = "browser-egress-v1";
export const BROWSER_EGRESS_CHANNEL = "openbot.browser-egress.v1";
export const BROWSER_EGRESS_MAX_STREAMS = 256;
export const BROWSER_EGRESS_WINDOW_BYTES = 256 * 1024;
export const BROWSER_EGRESS_MAX_DATA_BYTES = 64 * 1024;

const REOPEN_FIRST_DELAY_MS = 1_000;
const REOPEN_MAX_DELAY_MS = 60_000;
const STABLE_CHANNEL_MS = 30_000;

export type BrowserEgressRefusal = "address" | "lookup" | "connect" | "streams";

export type BrowserEgressControl =
  | {
      readonly type: "open";
      readonly streamId: number;
      readonly host: string;
      readonly port: number;
    }
  | { readonly type: "opened"; readonly streamId: number }
  | { readonly type: "refused"; readonly streamId: number; readonly reason: BrowserEgressRefusal }
  | { readonly type: "credit"; readonly streamId: number; readonly bytes: number }
  | { readonly type: "close"; readonly streamId: number };

export type BrowserEgressFrame = string | ArrayBuffer;

const EGRESS_REFUSALS: readonly BrowserEgressRefusal[] = [
  "address",
  "lookup",
  "connect",
  "streams",
];
const EGRESS_TARGET_HOST =
  /^(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62})?(?:\.[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62})?)*\.?|[0-9A-Fa-f:.]+)$/u;
const MAX_STREAM_ID = 0xffff_ffff;

const isValidStreamId = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_STREAM_ID;

export function isBrowserEgressTargetHost(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 253 &&
    EGRESS_TARGET_HOST.test(value)
  );
}

export function encodeBrowserEgressControl(message: BrowserEgressControl): string {
  return JSON.stringify(message);
}

export function decodeBrowserEgressControl(value: string): BrowserEgressControl {
  const parsed: unknown = JSON.parse(value);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Invalid browser egress frame.");
  }
  const message = parsed as Record<string, unknown>;
  if (!isValidStreamId(message.streamId)) {
    throw new Error("Invalid browser egress frame.");
  }
  const id = message.streamId;
  if (
    message.type === "open" &&
    isBrowserEgressTargetHost(message.host) &&
    typeof message.port === "number" &&
    Number.isInteger(message.port) &&
    message.port >= 1 &&
    message.port <= 65_535
  ) {
    return { type: "open", streamId: id, host: message.host, port: message.port };
  }
  if (message.type === "opened") return { type: "opened", streamId: id };
  if (message.type === "refused") {
    const reason = EGRESS_REFUSALS.find((refusal) => refusal === message.reason);
    if (reason) return { type: "refused", streamId: id, reason };
  }
  if (
    message.type === "credit" &&
    typeof message.bytes === "number" &&
    Number.isInteger(message.bytes) &&
    message.bytes >= 1 &&
    message.bytes <= BROWSER_EGRESS_WINDOW_BYTES
  ) {
    return { type: "credit", streamId: id, bytes: message.bytes };
  }
  if (message.type === "close") return { type: "close", streamId: id };
  throw new Error("Invalid browser egress frame.");
}

export function encodeBrowserEgressData(id: number, data: Uint8Array): ArrayBuffer {
  if (
    !isValidStreamId(id) ||
    data.byteLength === 0 ||
    data.byteLength > BROWSER_EGRESS_MAX_DATA_BYTES
  ) {
    throw new Error("Invalid browser egress data.");
  }
  const frame = new Uint8Array(4 + data.byteLength);
  new DataView(frame.buffer).setUint32(0, id);
  frame.set(data, 4);
  return frame.buffer;
}

export function decodeBrowserEgressData(frame: ArrayBuffer): {
  readonly streamId: number;
  readonly bytes: Uint8Array;
} {
  if (frame.byteLength <= 4 || frame.byteLength > 4 + BROWSER_EGRESS_MAX_DATA_BYTES) {
    throw new Error("Invalid browser egress data.");
  }
  const id = new DataView(frame).getUint32(0);
  if (!isValidStreamId(id)) {
    throw new Error("Invalid browser egress data.");
  }
  return { streamId: id, bytes: new Uint8Array(frame, 4) };
}

function isPublicIpv4([a = 0, b = 0]: readonly number[]): boolean {
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  return a < 224;
}

function ipv6Groups(address: string): number[] | null {
  let text = address.split("%")[0] ?? "";
  const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/u.exec(text);
  if (tail) {
    const [a, b, c, d] = tail.slice(1).map(Number);
    text = `${text.slice(0, tail.index)}${(((a ?? 0) << 8) | (b ?? 0)).toString(16)}:${(((c ?? 0) << 8) | (d ?? 0)).toString(16)}`;
  }
  const [head = "", rest] = text.split("::");
  const left = head ? head.split(":") : [];
  const right = rest ? rest.split(":") : [];
  const missing = 8 - left.length - right.length;
  if (rest === undefined ? missing !== 0 : missing < 1) return null;
  const groups = [...left, ...Array<string>(rest === undefined ? 0 : missing).fill("0"), ...right];
  return groups.map((group) => Number.parseInt(group, 16));
}

function isPublicIpv6(address: string): boolean {
  const groups = ipv6Groups(address);
  if (!groups) return false;
  const [first = 0] = groups;
  if (groups.slice(0, 7).every((group) => group === 0) && (groups[7] ?? 0) <= 1) return false;
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const high = groups[6] ?? 0;
    return isPublicIpv4([high >> 8, high & 0xff]);
  }
  if (groups.slice(0, 4).every((group) => group === 0)) return false;
  if (first === 0x64 && groups[1] === 0xff9b) {
    if (groups[2] === 1) return false;
    if (!groups.slice(2, 6).every((group) => group === 0)) return false;
    const high = groups[6] ?? 0;
    return isPublicIpv4([high >> 8, high & 0xff]);
  }
  if (first === 0x2002) {
    const high = groups[1] ?? 0;
    return isPublicIpv4([high >> 8, high & 0xff]);
  }
  if ((first & 0xfe00) === 0xfc00) return false;
  if ((first & 0xffc0) === 0xfe80) return false;
  return (first & 0xff00) !== 0xff00;
}

export function isPublicAddress(address: string): boolean {
  const bare = address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address;
  const version = NodeNet.isIP(bare);
  if (version === 4) return isPublicIpv4(bare.split(".").map(Number));
  if (version === 6) return isPublicIpv6(bare);
  return false;
}

export type AddressLookup = (hostname: string) => Promise<readonly string[]>;

export const systemAddressLookup: AddressLookup = async (hostname: string) => {
  const answers = await NodeDnsPromises.lookup(hostname, { all: true, verbatim: true });
  return answers.map(({ address }) => address);
};

export class ProxySignInRefused extends Schema.TaggedError<ProxySignInRefused>()(
  "ProxySignInRefused",
  { message: Schema.String },
) {}

export class RelayAddressRefused extends Schema.TaggedError<RelayAddressRefused>()(
  "RelayAddressRefused",
  { detail: Schema.optionalKey(Schema.String) },
) {
  override get message(): string {
    return (
      this.detail ?? "Local or private network addresses cannot be opened through a computer proxy."
    );
  }
}

export type RelaySiteRefusal = "lookup" | "connect";

export class RelaySiteRefused extends Schema.TaggedError<RelaySiteRefused>()("RelaySiteRefused", {
  reason: Schema.Literals(["lookup", "connect"]),
}) {
  override get message(): string {
    return "The site did not open on the exit.";
  }
}

export class BrowserEgressRefusedError extends Schema.TaggedError<BrowserEgressRefusedError>()(
  "BrowserEgressRefusedError",
  { reason: Schema.Literals(["address", "lookup", "connect", "streams", "closed"]) },
) {
  override get message(): string {
    return "The computer did not open the connection.";
  }
}

const isProxySignInRefused = Schema.is(ProxySignInRefused);
const isRelayAddressRefused = Schema.is(RelayAddressRefused);
const isRelaySiteRefused = Schema.is(RelaySiteRefused);
const isBrowserEgressRefusedError = Schema.is(BrowserEgressRefusedError);

type BrowserEgressPeerEvent = "egressOpen" | "egressClosed" | "disconnected";
type BrowserEgressPeerListener = (peerId: string) => void;
type BrowserEgressDataListener = (peerId: string, data: BrowserEgressFrame) => void;

export interface BrowserEgressBridge {
  openEgress(peerId: string): Effect.Effect<void, OpenBotChannelError>;
  closeEgress(peerId: string): Effect.Effect<void, OpenBotChannelError>;
  sendEgress(peerId: string, frame: BrowserEgressFrame): Effect.Effect<void, OpenBotChannelError>;
  on(event: BrowserEgressPeerEvent, listener: BrowserEgressPeerListener): void;
  on(event: "egressData", listener: BrowserEgressDataListener): void;
  off(event: BrowserEgressPeerEvent, listener: BrowserEgressPeerListener): void;
  off(event: "egressData", listener: BrowserEgressDataListener): void;
}

export interface BrowserEgressRequest {
  readonly stream: BrowserEgressStream;
  readonly host: string;
  readonly port: number;
}

interface BrowserEgressMuxOptions {
  readonly send: (frame: BrowserEgressFrame) => Promise<void>;
  readonly onRequest?: (request: BrowserEgressRequest) => void;
  readonly onFailure: () => void;
}

export class BrowserEgressStream extends NodeStream.Duplex {
  readonly id: number;
  readonly #mux: BrowserEgressMux;
  #credit = BROWSER_EGRESS_WINDOW_BYTES;
  #window = BROWSER_EGRESS_WINDOW_BYTES;
  #unacknowledged = 0;
  #creditWaiter: (() => void) | null = null;
  #silent = false;
  #closeSent = false;
  #readEnded = false;

  constructor(id: number, mux: BrowserEgressMux) {
    super({ allowHalfOpen: false, readableHighWaterMark: BROWSER_EGRESS_MAX_DATA_BYTES });
    this.id = id;
    this.#mux = mux;
  }

  opened(): Promise<void> {
    return this.#mux.sendControl({ type: "opened", streamId: this.id });
  }

  refuse(reason: BrowserEgressRefusal): void {
    if (this.destroyed) return;
    this.#silent = true;
    void this.#mux
      .sendControl({ type: "refused", streamId: this.id, reason })
      .catch(() => undefined);
    this.destroy();
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.#writeData(chunk).then(() => callback(), callback);
  }

  async #writeData(chunk: Buffer): Promise<void> {
    let offset = 0;
    while (offset < chunk.length) {
      if (this.#silent || this.destroyed) return;
      if (this.#credit === 0) {
        await new Promise<void>((resolve) => {
          this.#creditWaiter = resolve;
        });
        continue;
      }
      const size = Math.min(chunk.length - offset, this.#credit, BROWSER_EGRESS_MAX_DATA_BYTES);
      this.#credit -= size;
      await this.#mux.send(encodeBrowserEgressData(this.id, chunk.subarray(offset, offset + size)));
      offset += size;
    }
  }

  override _read(): void {
    if (this.#unacknowledged === 0 || this.#silent) return;
    const bytes = this.#unacknowledged;
    this.#unacknowledged = 0;
    this.#window += bytes;
    void this.#mux.sendControl({ type: "credit", streamId: this.id, bytes }).catch(() => undefined);
  }

  override _final(callback: (error?: Error | null) => void): void {
    this.#sendClose();
    this.#endRead();
    callback();
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.#sendClose();
    this.#mux.forget(this);
    this.#wake();
    callback(error);
  }

  receiveData(bytes: Uint8Array): boolean {
    if (bytes.byteLength > this.#window) return false;
    if (this.#silent || this.#readEnded) return true;
    this.#window -= bytes.byteLength;
    this.#unacknowledged += bytes.byteLength;
    this.push(Buffer.from(bytes));
    return true;
  }

  receiveCredit(bytes: number): boolean {
    this.#credit += bytes;
    if (this.#credit > BROWSER_EGRESS_WINDOW_BYTES) return false;
    this.#wake();
    return true;
  }

  receiveClose(): void {
    this.#silent = true;
    this.#endRead();
    this.end();
    this.#wake();
  }

  abandon(): void {
    this.#silent = true;
    this.destroy();
  }

  #endRead(): void {
    if (this.#readEnded) return;
    this.#readEnded = true;
    this.push(null);
  }

  #sendClose(): void {
    if (this.#silent || this.#closeSent) return;
    this.#closeSent = true;
    void this.#mux.sendControl({ type: "close", streamId: this.id }).catch(() => undefined);
  }

  #wake(): void {
    const waiter = this.#creditWaiter;
    this.#creditWaiter = null;
    waiter?.();
  }
}

interface PendingOpen {
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

export class BrowserEgressMux {
  readonly #options: BrowserEgressMuxOptions;
  readonly #streams = new Map<number, BrowserEgressStream>();
  readonly #pending = new Map<number, PendingOpen>();
  #sending: Promise<void> = Promise.resolve();
  #nextStreamId = 1;
  #closed = false;

  constructor(options: BrowserEgressMuxOptions) {
    this.#options = options;
  }

  get closed(): boolean {
    return this.#closed;
  }

  send(frame: BrowserEgressFrame): Promise<void> {
    const sent = this.#sending.then(() => {
      if (this.#closed) throw new BrowserEgressRefusedError({ reason: "closed" });
      return this.#options.send(frame);
    });
    this.#sending = sent.catch(() => undefined);
    sent.catch(() => this.#fail());
    return sent;
  }

  sendControl(message: BrowserEgressControl): Promise<void> {
    return this.send(encodeBrowserEgressControl(message));
  }

  open(host: string, port: number, signal: AbortSignal): Promise<BrowserEgressStream> {
    if (this.#closed) return Promise.reject(new BrowserEgressRefusedError({ reason: "closed" }));
    if (this.#streams.size >= BROWSER_EGRESS_MAX_STREAMS) {
      return Promise.reject(new BrowserEgressRefusedError({ reason: "streams" }));
    }
    const stream = new BrowserEgressStream(this.#nextStreamId++, this);
    this.#streams.set(stream.id, stream);
    return new Promise<BrowserEgressStream>((resolve, reject) => {
      const abort = () => {
        this.#pending.delete(stream.id);
        stream.destroy();
        reject(new BrowserEgressRefusedError({ reason: "closed" }));
      };
      signal.addEventListener("abort", abort, { once: true });
      this.#pending.set(stream.id, {
        resolve: () => {
          signal.removeEventListener("abort", abort);
          resolve(stream);
        },
        reject: (error) => {
          signal.removeEventListener("abort", abort);
          reject(error);
        },
      });
      if (signal.aborted) return abort();
      this.sendControl({ type: "open", streamId: stream.id, host, port }).catch(() => undefined);
    });
  }

  receive(frame: BrowserEgressFrame): void {
    if (this.#closed) return;
    if (!this.#receive(frame)) this.#fail();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) {
      pending.reject(new BrowserEgressRefusedError({ reason: "closed" }));
    }
    this.#pending.clear();
    for (const stream of Array.from(this.#streams.values())) stream.abandon();
    this.#streams.clear();
  }

  forget(stream: BrowserEgressStream): void {
    if (this.#streams.get(stream.id) === stream) this.#streams.delete(stream.id);
    const pending = this.#pending.get(stream.id);
    this.#pending.delete(stream.id);
    pending?.reject(new BrowserEgressRefusedError({ reason: "closed" }));
  }

  #receive(frame: BrowserEgressFrame): boolean {
    if (frame instanceof ArrayBuffer) {
      let data: { readonly streamId: number; readonly bytes: Uint8Array };
      try {
        data = decodeBrowserEgressData(frame);
      } catch {
        return false;
      }
      return this.#streams.get(data.streamId)?.receiveData(data.bytes) ?? true;
    }
    let message: BrowserEgressControl;
    try {
      message = decodeBrowserEgressControl(frame);
    } catch {
      return false;
    }
    const stream = this.#streams.get(message.streamId);
    switch (message.type) {
      case "open": {
        if (!this.#options.onRequest || this.#streams.has(message.streamId)) return false;
        const request = new BrowserEgressStream(message.streamId, this);
        if (this.#streams.size >= BROWSER_EGRESS_MAX_STREAMS) {
          request.refuse("streams");
          return true;
        }
        this.#streams.set(request.id, request);
        this.#options.onRequest({ stream: request, host: message.host, port: message.port });
        return true;
      }
      case "opened": {
        if (this.#options.onRequest) return false;
        const pending = this.#pending.get(message.streamId);
        this.#pending.delete(message.streamId);
        pending?.resolve();
        return true;
      }
      case "refused": {
        if (this.#options.onRequest) return false;
        const pending = this.#pending.get(message.streamId);
        this.#pending.delete(message.streamId);
        pending?.reject(new BrowserEgressRefusedError({ reason: message.reason }));
        stream?.abandon();
        return true;
      }
      case "credit":
        return stream?.receiveCredit(message.bytes) ?? true;
      case "close": {
        const pending = this.#pending.get(message.streamId);
        this.#pending.delete(message.streamId);
        pending?.reject(new BrowserEgressRefusedError({ reason: "closed" }));
        stream?.receiveClose();
        return true;
      }
    }
  }

  #fail(): void {
    if (this.#closed) return;
    this.close();
    this.#options.onFailure();
  }
}

interface BrowserEgressHostEvents {
  changed: [];
  connected: [membershipId: string];
}

interface EgressPeer {
  membershipId: string | null;
  channelOpen: boolean;
  mux: BrowserEgressMux | null;
  order: number;
}

function relayRefusal(error: BrowserEgressRefusedError): Error {
  if (error.reason === "address") return new RelayAddressRefused({});
  if (error.reason === "lookup" || error.reason === "connect") {
    return new RelaySiteRefused({ reason: error.reason });
  }
  return error;
}

export class BrowserEgressHost extends NodeEvents.EventEmitter<BrowserEgressHostEvents> {
  readonly #bridge: BrowserEgressBridge;
  readonly #peers = new Map<string, EgressPeer>();
  #order = 0;

  constructor(bridge: BrowserEgressBridge) {
    super();
    this.#bridge = bridge;
    bridge.on("egressOpen", this.#onOpen);
    bridge.on("egressClosed", this.#onClosed);
    bridge.on("egressData", this.#onData);
    bridge.on("disconnected", this.#onDisconnected);
  }

  readonly peerMemberChanged = (peerId: string, membershipId: string | null): void => {
    const peer = this.#peers.get(peerId);
    if (membershipId === null) {
      if (!peer) return;
      peer.membershipId = null;
      this.#update(peerId, peer);
      return;
    }
    if (peer?.membershipId === membershipId) return;
    const next = peer ?? { membershipId: null, channelOpen: false, mux: null, order: 0 };
    if (next.mux) this.#closeMux(next);
    next.membershipId = membershipId;
    this.#peers.set(peerId, next);
    this.#update(peerId, next);
  };

  online(membershipId: string): boolean {
    return this.#current(membershipId) !== null;
  }

  exit(membershipId: string): RelayExit {
    return async (target, signal) => {
      const mux = this.#current(membershipId);
      if (!mux) throw new BrowserEgressRefusedError({ reason: "closed" });
      if (!isBrowserEgressTargetHost(target.host)) throw new RelayAddressRefused({});
      const bare =
        target.host.startsWith("[") && target.host.endsWith("]")
          ? target.host.slice(1, -1)
          : target.host;
      if (NodeNet.isIP(bare) !== 0 && !isPublicAddress(bare)) {
        throw new RelayAddressRefused({});
      }
      const stream = await mux.open(target.host, target.port, signal).catch((error: unknown) => {
        throw isBrowserEgressRefusedError(error) ? relayRefusal(error) : error;
      });
      return { stream, early: Buffer.alloc(0) };
    };
  }

  dispose(): void {
    this.#bridge.off("egressOpen", this.#onOpen);
    this.#bridge.off("egressClosed", this.#onClosed);
    this.#bridge.off("egressData", this.#onData);
    this.#bridge.off("disconnected", this.#onDisconnected);
    for (const peer of this.#peers.values()) if (peer.mux) this.#closeMux(peer);
    this.#peers.clear();
  }

  #current(membershipId: string): BrowserEgressMux | null {
    let best: EgressPeer | null = null;
    for (const peer of this.#peers.values()) {
      if (peer.membershipId === membershipId && peer.mux && (!best || peer.order > best.order)) {
        best = peer;
      }
    }
    return best?.mux ?? null;
  }

  readonly #onOpen = (peerId: string): void => {
    const peer = this.#peers.get(peerId) ?? {
      membershipId: null,
      channelOpen: false,
      mux: null,
      order: 0,
    };
    if (peer.mux) this.#closeMux(peer);
    peer.channelOpen = true;
    this.#peers.set(peerId, peer);
    this.#update(peerId, peer);
  };

  readonly #onClosed = (peerId: string): void => {
    const peer = this.#peers.get(peerId);
    if (!peer) return;
    peer.channelOpen = false;
    this.#update(peerId, peer);
  };

  readonly #onData = (peerId: string, data: BrowserEgressFrame): void => {
    this.#peers.get(peerId)?.mux?.receive(data);
  };

  readonly #onDisconnected = (peerId: string): void => {
    const peer = this.#peers.get(peerId);
    if (!peer) return;
    this.#peers.delete(peerId);
    if (peer.mux) {
      this.#closeMux(peer);
      this.emit("changed");
    }
  };

  #update(peerId: string, peer: EgressPeer): void {
    const usable = peer.membershipId !== null && peer.channelOpen;
    if (usable && !peer.mux) {
      peer.order = ++this.#order;
      const mux: BrowserEgressMux = new BrowserEgressMux({
        send: (frame) => Effect.runPromise(this.#bridge.sendEgress(peerId, frame)),
        onFailure: () => {
          if (peer.mux !== mux) return;
          peer.mux = null;
          void Effect.runPromise(this.#bridge.closeEgress(peerId)).catch(() => undefined);
          this.emit("changed");
        },
      });
      peer.mux = mux;
      if (peer.membershipId !== null) this.emit("connected", peer.membershipId);
      this.emit("changed");
    } else if (!usable && peer.mux) {
      this.#closeMux(peer);
      if (peer.membershipId === null && peer.channelOpen) {
        void Effect.runPromise(this.#bridge.closeEgress(peerId)).catch(() => undefined);
      }
      this.emit("changed");
    }
    if (peer.membershipId === null && !peer.channelOpen) this.#peers.delete(peerId);
  }

  #closeMux(peer: EgressPeer): void {
    const mux = peer.mux;
    peer.mux = null;
    mux?.close();
  }
}

interface ReopenState {
  delayMs: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface BrowserEgressServers {
  serverIds(): readonly string[];
  browserEgressWanted(serverId: string): boolean;
}

class SiteRefused extends Schema.TaggedError<SiteRefused>()("SiteRefused", {
  reason: Schema.Literals(["address", "lookup", "connect", "streams"]),
}) {
  override get message(): string {
    return "The site connection did not open.";
  }
}

const isSiteRefused = Schema.is(SiteRefused);

export async function connectPublicSite(
  host: string,
  port: number,
  signal: AbortSignal,
  lookup: AddressLookup = systemAddressLookup,
): Promise<NodeNet.Socket> {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  let addresses: readonly string[];
  if (NodeNet.isIP(bare)) addresses = [bare];
  else {
    try {
      addresses = await lookup(bare);
    } catch {
      throw new SiteRefused({ reason: "lookup" });
    }
  }
  const address = addresses.find(isPublicAddress);
  if (address === undefined) throw new SiteRefused({ reason: "address" });
  if (signal.aborted) throw new SiteRefused({ reason: "connect" });
  return new Promise<NodeNet.Socket>((resolve, reject) => {
    const socket = NodeNet.connect({ host: address, port });
    const fail = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      socket.destroy();
      reject(new SiteRefused({ reason: "connect" }));
    };
    const timer = setTimeout(fail, PROXY_CONNECT_TIMEOUT_MS);
    signal.addEventListener("abort", fail, { once: true });
    socket.once("error", fail);
    socket.once("connect", () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      socket.off("error", fail);
      resolve(socket);
    });
  });
}

export class BrowserEgressClient {
  readonly #bridge: BrowserEgressBridge;
  readonly #servers: BrowserEgressServers;
  readonly #lookup: AddressLookup;
  readonly #requested = new Set<string>();
  readonly #muxes = new Map<string, BrowserEgressMux>();
  readonly #openedAt = new Map<string, number>();
  readonly #reopens = new Map<string, ReopenState>();
  #disposed = false;

  constructor(
    bridge: BrowserEgressBridge,
    servers: BrowserEgressServers,
    lookup: AddressLookup = systemAddressLookup,
  ) {
    this.#bridge = bridge;
    this.#servers = servers;
    this.#lookup = lookup;
    bridge.on("egressOpen", this.#onOpen);
    bridge.on("egressClosed", this.#onClosed);
    bridge.on("egressData", this.#onData);
    bridge.on("disconnected", this.#onClosed);
  }

  readonly reconcile = (): void => {
    const wanted = new Set(
      this.#servers.serverIds().filter((serverId) => this.#servers.browserEgressWanted(serverId)),
    );
    for (const serverId of wanted) {
      if (this.#requested.has(serverId)) continue;
      this.#requested.add(serverId);
      void Effect.runPromise(this.#bridge.openEgress(serverId)).catch(() => {
        this.#requested.delete(serverId);
        this.#scheduleReopen(serverId);
      });
    }
    for (const serverId of Array.from(this.#requested)) {
      if (wanted.has(serverId)) continue;
      this.#stop(serverId);
      void Effect.runPromise(this.#bridge.closeEgress(serverId)).catch(() => undefined);
    }
    for (const serverId of Array.from(this.#reopens.keys())) {
      if (!wanted.has(serverId)) this.#cancelReopen(serverId);
    }
  };

  dispose(): void {
    this.#bridge.off("egressOpen", this.#onOpen);
    this.#bridge.off("egressClosed", this.#onClosed);
    this.#bridge.off("egressData", this.#onData);
    this.#bridge.off("disconnected", this.#onClosed);
    this.#disposed = true;
    for (const serverId of Array.from(this.#requested)) this.#stop(serverId);
    for (const serverId of Array.from(this.#reopens.keys())) this.#cancelReopen(serverId);
  }

  readonly #onOpen = (peerId: string): void => {
    if (!this.#requested.has(peerId)) return;
    this.#muxes.get(peerId)?.close();
    this.#openedAt.set(peerId, Date.now());
    const mux: BrowserEgressMux = new BrowserEgressMux({
      send: (frame) => Effect.runPromise(this.#bridge.sendEgress(peerId, frame)),
      onRequest: (request) => this.#openSite(request),
      onFailure: () => {
        if (this.#muxes.get(peerId) !== mux) return;
        this.#stop(peerId);
        void Effect.runPromise(this.#bridge.closeEgress(peerId)).catch(() => undefined);
        this.#scheduleReopen(peerId);
      },
    });
    this.#muxes.set(peerId, mux);
  };

  readonly #onClosed = (peerId: string): void => {
    if (!this.#requested.has(peerId)) return;
    this.#stop(peerId);
    this.#scheduleReopen(peerId);
  };

  readonly #onData = (peerId: string, data: BrowserEgressFrame): void => {
    this.#muxes.get(peerId)?.receive(data);
  };

  #openSite({ stream, host, port }: BrowserEgressRequest): void {
    const attempt = new AbortController();
    const stop = () => attempt.abort();
    stream.once("close", stop);
    connectPublicSite(host, port, attempt.signal, this.#lookup).then(
      (site) => {
        stream.off("close", stop);
        if (stream.destroyed) return site.destroy();
        site.once("close", () => stream.destroy());
        stream.once("close", () => site.destroy());
        site.on("error", () => site.destroy());
        stream.on("error", () => site.destroy());
        stream.opened().then(
          () => {
            site.pipe(stream);
            stream.pipe(site);
          },
          () => site.destroy(),
        );
      },
      (error: unknown) => stream.refuse(isSiteRefused(error) ? error.reason : "connect"),
    );
  }

  #stop(serverId: string): void {
    this.#requested.delete(serverId);
    this.#muxes.get(serverId)?.close();
    this.#muxes.delete(serverId);
  }

  #scheduleReopen(serverId: string): void {
    if (this.#disposed) return;
    const openedAt = this.#openedAt.get(serverId);
    this.#openedAt.delete(serverId);
    const previous = this.#reopens.get(serverId);
    if (previous?.timer) return;
    const stable = openedAt !== undefined && Date.now() - openedAt >= STABLE_CHANNEL_MS;
    const delayMs =
      previous === undefined || stable
        ? REOPEN_FIRST_DELAY_MS
        : Math.min(previous.delayMs * 2, REOPEN_MAX_DELAY_MS);
    const reopen: ReopenState = { delayMs, timer: null };
    reopen.timer = setTimeout(() => {
      reopen.timer = null;
      this.reconcile();
    }, delayMs);
    reopen.timer.unref?.();
    this.#reopens.set(serverId, reopen);
  }

  #cancelReopen(serverId: string): void {
    const reopen = this.#reopens.get(serverId);
    if (reopen?.timer) clearTimeout(reopen.timer);
    this.#reopens.delete(serverId);
    this.#openedAt.delete(serverId);
  }
}

const formatProxyHost = (host: string): string => {
  const unbracketed = host.replace(/^\[(.*)\]$/u, "$1");
  return unbracketed.includes(":") ? `[${unbracketed}]` : unbracketed;
};

const siteKey = (host: string): string =>
  host
    .replace(/^\[(.*)\]$/u, "$1")
    .replace(/\.$/u, "")
    .toLowerCase();

const httpProxyExit = (upstream: {
  readonly scheme: "http" | "https";
  readonly host: string;
  readonly port: number;
  readonly username: string | null;
  readonly password: string | null;
}): RelayExit => {
  return async (target, signal) => {
    const rawHost = upstream.host.replace(/^\[(.*)\]$/u, "$1");
    const socket =
      upstream.scheme === "https"
        ? NodeTls.connect({ host: rawHost, port: upstream.port, servername: rawHost })
        : NodeNet.connect({ host: rawHost, port: upstream.port });
    socket.setNoDelay(true);
    const abort = () => socket.destroy(new Error("The proxy connection was stopped."));
    signal.addEventListener("abort", abort, { once: true });
    try {
      if (signal.aborted) abort();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("The HTTP proxy did not answer.")),
          PROXY_CONNECT_TIMEOUT_MS,
        );
        const onConnect = () => {
          clearTimeout(timer);
          socket.off("error", onError);
          resolve();
        };
        const onError = (error: Error) => {
          clearTimeout(timer);
          socket.off(upstream.scheme === "https" ? "secureConnect" : "connect", onConnect);
          reject(error);
        };
        socket.once(upstream.scheme === "https" ? "secureConnect" : "connect", onConnect);
        socket.once("error", onError);
      });
      const authority = `${formatProxyHost(target.host)}:${target.port}`;
      const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`];
      if (upstream.username !== null) {
        const basic = Buffer.from(`${upstream.username}:${upstream.password ?? ""}`).toString(
          "base64",
        );
        lines.push(`Proxy-Authorization: Basic ${basic}`);
      }
      lines.push("Proxy-Connection: Keep-Alive", "", "");
      const early = await new Promise<Buffer>((resolve, reject) => {
        let data = Buffer.alloc(0);
        const done = (error: Error | null, remainder?: Buffer) => {
          socket.off("data", onData);
          socket.off("error", onError);
          socket.off("close", onClose);
          clearTimeout(timer);
          if (error) return reject(error);
          socket.pause();
          resolve(remainder ?? Buffer.alloc(0));
        };
        const onData = (chunk: Buffer) => {
          data = Buffer.concat([data, chunk]);
          const end = data.indexOf("\r\n\r\n");
          if (end < 0) {
            if (data.length > PROXY_HEAD_MAX_BYTES) {
              done(new Error("The HTTP proxy response header was too large."));
            }
            return;
          }
          const statusLine = data.subarray(0, end).toString("latin1").split("\r\n")[0] ?? "";
          if (/^HTTP\/1\.[01]\s+407\b/u.test(statusLine)) {
            done(new ProxySignInRefused({ message: "The HTTP proxy refused the sign-in." }));
            return;
          }
          if (!/^HTTP\/1\.[01]\s+200\b/u.test(statusLine)) {
            done(new Error(`The HTTP proxy refused CONNECT (${statusLine.trim()}).`));
            return;
          }
          done(null, data.subarray(end + 4));
        };
        const onError = (error: Error) => done(error);
        const onClose = () => done(new Error("The HTTP proxy closed the connection."));
        const timer = setTimeout(
          () => done(new Error("The HTTP proxy did not answer.")),
          PROXY_CONNECT_TIMEOUT_MS,
        );
        socket.on("data", onData);
        socket.on("error", onError);
        socket.on("close", onClose);
        socket.write(lines.join("\r\n"), "latin1");
      });
      return { stream: socket, early };
    } catch (error) {
      socket.destroy();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  };
};

const unauthSocks5Exit = (upstream: {
  readonly host: string;
  readonly port: number;
}): RelayExit => {
  return async (target, signal) => {
    const rawHost = upstream.host.replace(/^\[(.*)\]$/u, "$1");
    const socket = NodeNet.connect({ host: rawHost, port: upstream.port });
    socket.setNoDelay(true);
    const abort = () => socket.destroy(new Error("The SOCKS5 connection was stopped."));
    signal.addEventListener("abort", abort, { once: true });
    try {
      if (signal.aborted) abort();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("The SOCKS5 proxy did not answer.")),
          PROXY_CONNECT_TIMEOUT_MS,
        );
        socket.once("connect", () => {
          clearTimeout(timer);
          resolve();
        });
        socket.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });
      const hostBytes = Buffer.from(target.host);
      if (hostBytes.length === 0 || hostBytes.length > 255) {
        throw new Error("Invalid SOCKS5 target host.");
      }
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(target.port);
      const early = await new Promise<Buffer>((resolve, reject) => {
        let data = Buffer.alloc(0);
        let stage = 0;
        const done = (error: Error | null) => {
          socket.off("data", onData);
          socket.off("error", onError);
          socket.off("close", onClose);
          clearTimeout(timer);
          if (error) return reject(error);
          socket.pause();
          resolve(data);
        };
        const onData = (chunk: Buffer) => {
          data = Buffer.concat([data, chunk]);
          for (;;) {
            if (stage === 0) {
              if (data.length < 2) return;
              if (data[0] !== 0x05 || data[1] !== 0x00) {
                done(
                  new ProxySignInRefused({
                    message: "The SOCKS5 proxy refused unauthenticated connection.",
                  }),
                );
                return;
              }
              data = data.subarray(2);
              stage = 1;
              socket.write(
                Buffer.concat([
                  Buffer.from([0x05, 0x01, 0x00, 0x03, hostBytes.length]),
                  hostBytes,
                  portBuf,
                ]),
              );
              continue;
            }
            if (data.length < 5) return;
            if (data[0] !== 0x05 || data[1] !== 0x00) {
              done(new Error("The SOCKS5 proxy refused the request."));
              return;
            }
            const addrLen =
              data[3] === 0x01
                ? 4
                : data[3] === 0x04
                  ? 16
                  : data[3] === 0x03
                    ? 1 + (data[4] ?? 0)
                    : -1;
            if (addrLen < 0) {
              done(new Error("The SOCKS5 proxy returned an unknown address type."));
              return;
            }
            const total = 4 + addrLen + 2;
            if (data.length < total) return;
            data = data.subarray(total);
            done(null);
            return;
          }
        };
        const onError = (error: Error) => done(error);
        const onClose = () => done(new Error("The SOCKS5 proxy closed the connection."));
        const timer = setTimeout(
          () => done(new Error("The SOCKS5 proxy did not answer.")),
          PROXY_CONNECT_TIMEOUT_MS,
        );
        socket.on("data", onData);
        socket.on("error", onError);
        socket.on("close", onClose);
        socket.write(Buffer.from([0x05, 0x01, 0x00]));
      });
      return { stream: socket, early };
    } catch (error) {
      socket.destroy();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  };
};

const BROWSER_PROFILE_LIMIT = 100;
const BROWSER_PROXY_LIMIT = 50;
const SET_AGENT_PROFILES_LIMIT = 100;
const PROFILE_PARTITION_PREFIX = "persist:openbot-browser-profile-";

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

const normalizeProfileNameKey = (name: string): string =>
  name
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase();

const isBrowserProfileHue = (hue: number): hue is (typeof BROWSER_PROFILE_HUES)[number] =>
  (BROWSER_PROFILE_HUES as readonly number[]).includes(hue);

const sameAgentBrowserProfile = (
  left: OpenBotAgentBrowserProfile,
  right: OpenBotAgentBrowserProfile,
): boolean =>
  left.kind === right.kind &&
  (left.kind !== "profile" || (right.kind === "profile" && left.profileId === right.profileId));

export type BotBrowserProfileClearTarget =
  | { readonly kind: "profile"; readonly profileId: string }
  | { readonly kind: "agent"; readonly agentId: string };

export interface BotBrowserProfilesOptions {
  readonly egressHost?: BrowserEgressHost;
  readonly computerExit?: (memberId: string) => RelayExit;
  readonly computerOnline?: (memberId: string) => boolean;
  readonly memberName?: (memberId: string) => string | null;
  readonly agentExists?: (agentId: string) => boolean;
  readonly listTabProfiles?: () => ReadonlyArray<OpenBotBrowserTabProfileBadge>;
  readonly onCloseProfileTabs?: (
    target: BotBrowserProfileClearTarget,
  ) => Effect.Effect<void, OpenBotChannelError> | Promise<void>;
  readonly onClearProfileData?: (
    target: BotBrowserProfileClearTarget,
  ) => Effect.Effect<void, OpenBotChannelError> | Promise<void>;
}

export interface SetAgentProfilesInput {
  readonly agentIds: ReadonlyArray<string>;
  readonly profile: "shared" | "own" | "named";
  readonly name?: string;
  readonly approve?: (summary: {
    readonly targetKind: "shared" | "own" | "named" | "new";
    readonly profileName: string | null;
    readonly movingAgentIds: ReadonlyArray<string>;
  }) => Effect.Effect<"accept" | "decline" | "cancel", OpenBotChannelError>;
}

export type SetAgentProfilesResult =
  | {
      readonly status: "unchanged";
      readonly results: ReadonlyArray<{
        readonly agentId: string;
        readonly ok: true;
        readonly unchanged: true;
      }>;
    }
  | {
      readonly status: "cancelled" | "declined";
      readonly next: string;
    }
  | {
      readonly status: "changed";
      readonly created?: true;
      readonly profileId: string | null;
      readonly profileName: string | null;
      readonly moved: number;
      readonly failed: number;
      readonly results: ReadonlyArray<
        | { readonly agentId: string; readonly ok: true; readonly unchanged?: true }
        | { readonly agentId: string; readonly ok: false; readonly error: string }
      >;
      readonly next: string;
    };

const runHook = (
  hook:
    | ((
        target: BotBrowserProfileClearTarget,
      ) => Effect.Effect<void, OpenBotChannelError> | Promise<void>)
    | undefined,
  target: BotBrowserProfileClearTarget,
): Effect.Effect<void> => {
  if (!hook) return Effect.void;
  return Effect.suspend(() => {
    const result = hook(target);
    return Effect.isEffect(result)
      ? (result as Effect.Effect<void, OpenBotChannelError>).pipe(Effect.ignore)
      : Effect.promise(() => result).pipe(Effect.ignore);
  });
};

export const makeBotBrowserProfiles = Effect.fn("OpenBot.browserProfiles")(function* (
  database: OpenBotDatabase,
  changed: () => void,
  options: BotBrowserProfilesOptions = {},
) {
  const secrets = yield* ServerSecretStore;
  const services = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(services);
  const key = yield* secrets.getOrCreateRandom("openbot-browser-proxy-key", 32);
  const cipher = routineCipher(key);
  const profileStore = new BrowserProfileStore(database);
  const proxyStore = new BrowserProxyStore(database);
  const lock = Semaphore.makeUnsafe(1);
  const db = database.connection;
  runOpenBotMigrations(db);

  const memberName = options.memberName ?? (() => null);
  const computerOnline =
    options.computerOnline ??
    (options.egressHost ? (memberId: string) => options.egressHost!.online(memberId) : () => false);
  const computerExit: (memberId: string) => RelayExit =
    options.computerExit ??
    (options.egressHost
      ? (memberId: string) => options.egressHost!.exit(memberId)
      : () => async () => {
          throw new BrowserEgressRefusedError({ reason: "closed" });
        });
  const listTabProfiles = options.listTabProfiles ?? (() => []);

  const stmtAgentList = db.prepare(
    `SELECT agent_id, kind, profile_id FROM t3_openbot_agent_browser_profiles`,
  );
  const stmtAgentUpsert = db.prepare(
    `INSERT INTO t3_openbot_agent_browser_profiles (agent_id, kind, profile_id, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       kind = excluded.kind,
       profile_id = excluded.profile_id,
       updated_at = excluded.updated_at`,
  );
  const stmtAgentResetProfile = db.prepare(
    `UPDATE t3_openbot_agent_browser_profiles
        SET kind = 'shared', profile_id = NULL, updated_at = ?
      WHERE kind = 'profile' AND profile_id = ?`,
  );

  const activeRelays = new Map<string, BrowserProxyRelay>();
  const proxyFailures = new Map<
    string,
    { readonly failure: OpenBotBrowserProxyFailure; readonly memberId: string | null }
  >();
  let proxyRevision = 0;

  const proxyFailure = (proxyId: string): OpenBotBrowserProxyFailure | null =>
    proxyFailures.get(proxyId)?.failure ?? null;

  const recordProxyFailure = (
    proxyId: string,
    failure: OpenBotBrowserProxyFailure | null,
    memberId: string | null = null,
  ): void => {
    const current = proxyFailures.get(proxyId)?.failure ?? null;
    if (current === failure) return;
    if (failure === null) proxyFailures.delete(proxyId);
    else proxyFailures.set(proxyId, { failure, memberId });
    changed();
  };

  const forgetProxyFailure = (proxyId: string): void => {
    if (proxyFailures.delete(proxyId)) changed();
  };

  const forgetComputerFailures = (memberId: string): void => {
    let removed = false;
    for (const [proxyId, entry] of proxyFailures) {
      if (entry.memberId === memberId) {
        proxyFailures.delete(proxyId);
        removed = true;
      }
    }
    if (removed) changed();
  };

  if (options.egressHost) {
    const host = options.egressHost;
    const onConnected = (memberId: string) => forgetComputerFailures(memberId);
    const onHostChanged = () => changed();
    host.on("connected", onConnected);
    host.on("changed", onHostChanged);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        host.off("connected", onConnected);
        host.off("changed", onHostChanged);
      }),
    );
  }

  const releaseRelay = Effect.fn("OpenBot.browserProxyReleaseRelay")(function* (profileId: string) {
    const existing = activeRelays.get(profileId);
    if (!existing) return;
    activeRelays.delete(profileId);
    yield* existing.close.pipe(Effect.ignore);
  });

  const releaseAllRelays = Effect.fn("OpenBot.browserProxyReleaseAllRelays")(function* () {
    const relays = [...activeRelays.values()];
    activeRelays.clear();
    for (const relay of relays) {
      yield* relay.close.pipe(Effect.ignore);
    }
  });

  const closeProfileTabs = Effect.fn("OpenBot.browserProfilesCloseTabs")(function* (
    profileIds: readonly string[],
  ) {
    for (const profileId of profileIds) {
      yield* runHook(options.onCloseProfileTabs, { kind: "profile", profileId });
      yield* releaseRelay(profileId);
    }
  });

  const profilesOf = (proxyId: string, assignments: ReadonlyMap<string, string>): string[] =>
    [...assignments].filter(([, id]) => id === proxyId).map(([profileId]) => profileId);

  const toProxyView = (
    record: BrowserProxyRecord,
    assignments: ReadonlyMap<string, string>,
    viewerMemberId?: string,
  ): OpenBotBrowserProxy =>
    record.kind === "address"
      ? {
          kind: "address",
          id: record.id,
          scheme: record.scheme,
          host: record.host,
          port: record.port,
          username: record.username,
          hasPassword: record.hasPassword,
          address: browserProxyAddressText(record),
          profileIds: profilesOf(record.id, assignments),
          failure: proxyFailure(record.id),
        }
      : {
          kind: "computer",
          id: record.id,
          memberId: record.memberId,
          name: memberName(record.memberId),
          online: computerOnline(record.memberId),
          mine: viewerMemberId !== undefined ? record.memberId === viewerMemberId : false,
          profileIds: profilesOf(record.id, assignments),
          failure: proxyFailure(record.id),
        };

  const toProfileView = (
    record: { readonly id: string; readonly name: string; readonly hue: number },
    assignments: ReadonlyMap<string, string>,
  ): OpenBotBrowserProfile => ({
    id: record.id,
    name: record.name,
    hue: record.hue,
    partition: `${PROFILE_PARTITION_PREFIX}${record.id}`,
    proxyId: assignments.get(record.id) ?? null,
  });

  const readAgentProfiles = (): Record<string, OpenBotAgentBrowserProfile> => {
    const rows = stmtAgentList.all() as Array<Record<string, unknown>>;
    const out: Record<string, OpenBotAgentBrowserProfile> = {};
    for (const row of rows) {
      const agentId = typeof row.agent_id === "string" ? row.agent_id : "";
      if (!agentId) continue;
      const kind = typeof row.kind === "string" ? row.kind : "";
      if (kind === "profile" && typeof row.profile_id === "string" && row.profile_id.length > 0) {
        out[agentId] = { kind: "profile", profileId: row.profile_id };
      } else if (kind === "agent") {
        out[agentId] = { kind: "agent" };
      } else if (kind === "shared") {
        out[agentId] = { kind: "shared" };
      }
    }
    return out;
  };

  const snapshot = (viewerMemberId?: string): OpenBotBrowserProfilesSnapshot => {
    const assignmentsMap = proxyStore.assignments();
    const assignments: Record<string, string> = {};
    for (const [profileId, proxyId] of assignmentsMap.entries()) {
      assignments[profileId] = proxyId;
    }
    const tabProfiles = listTabProfiles();
    return {
      profiles: profileStore.list().map((entry) => toProfileView(entry, assignmentsMap)),
      proxies: proxyStore.list().map((entry) => toProxyView(entry, assignmentsMap, viewerMemberId)),
      assignments,
      agentProfiles: readAgentProfiles(),
      ...(tabProfiles.length > 0 ? { tabProfiles: [...tabProfiles] } : {}),
    };
  };

  const nonAdminSnapshot = (): OpenBotBrowserProfilesSnapshot => ({
    profiles: [],
    proxies: [],
    assignments: {},
    agentProfiles: {},
    tabProfiles: [...listTabProfiles()],
  });

  const snapshotForViewer = (viewer: {
    readonly id?: string;
    readonly admin: boolean;
  }): OpenBotBrowserProfilesSnapshot => (viewer.admin ? snapshot(viewer.id) : nonAdminSnapshot());

  const connectionForProfile = (profileId: string): BrowserProxyConnection | null => {
    const proxyId = proxyStore.proxyOfProfile(profileId);
    if (!proxyId) return null;
    const record = proxyStore.get(proxyId);
    if (!record) return null;
    if (record.kind === "computer") {
      return { kind: "computer", proxyId: record.id, memberId: record.memberId };
    }
    const encrypted = proxyStore.password(record.id);
    let password: string | null = null;
    if (encrypted && encrypted.byteLength > 0) {
      try {
        password = cipher.decrypt(Buffer.from(encrypted));
      } catch {
        password = null;
      }
    }
    return {
      kind: "address",
      proxyId: record.id,
      scheme: record.scheme,
      host: record.host,
      port: record.port,
      username: record.username,
      password,
    };
  };

  const openRelayForProfile = Effect.fn("OpenBot.browserProxyOpenRelay")(function* (
    profileId: string,
  ): Effect.fn.Return<BrowserProxyRelay | null, OpenBotChannelError> {
    const existing = activeRelays.get(profileId);
    if (existing) return existing;
    const conn = connectionForProfile(profileId);
    if (!conn) return null;

    let trackedExitFailure: OpenBotBrowserProxyFailure | null = null;
    const trackedSiteRefusals = new Map<string, RelaySiteRefusal>();
    const noteSite = (host: string, refusal: RelaySiteRefusal | null) => {
      const keyName = siteKey(host);
      trackedSiteRefusals.delete(keyName);
      if (refusal === null) return;
      trackedSiteRefusals.set(keyName, refusal);
      const oldest = trackedSiteRefusals.keys().next().value;
      if (trackedSiteRefusals.size > SITE_REFUSALS_MAX && oldest !== undefined) {
        trackedSiteRefusals.delete(oldest);
      }
    };

    const rawExit: RelayExit =
      conn.kind === "computer"
        ? computerExit(conn.memberId)
        : conn.scheme === "socks5"
          ? conn.username !== null
            ? socksExit({
                host: conn.host,
                port: conn.port,
                username: conn.username,
                password: conn.password ?? "",
              })
            : unauthSocks5Exit({ host: conn.host, port: conn.port })
          : httpProxyExit({
              scheme: conn.scheme,
              host: conn.host,
              port: conn.port,
              username: conn.username,
              password: conn.password,
            });

    const guardedExit: RelayExit = async (target, signal) => {
      if (conn.kind === "computer") {
        if (!isBrowserEgressTargetHost(target.host)) {
          trackedExitFailure = "address";
          recordProxyFailure(conn.proxyId, "address", conn.memberId);
          throw new RelayAddressRefused({});
        }
        const bare =
          target.host.startsWith("[") && target.host.endsWith("]")
            ? target.host.slice(1, -1)
            : target.host;
        if (NodeNet.isIP(bare) !== 0 && !isPublicAddress(bare)) {
          trackedExitFailure = "address";
          recordProxyFailure(conn.proxyId, "address", conn.memberId);
          throw new RelayAddressRefused({});
        }
      }
      try {
        const opened = await rawExit(target, signal);
        trackedExitFailure = null;
        noteSite(target.host, null);
        recordProxyFailure(conn.proxyId, null, conn.kind === "computer" ? conn.memberId : null);
        return opened;
      } catch (error) {
        if (isRelaySiteRefused(error)) {
          noteSite(target.host, error.reason);
          trackedExitFailure = null;
          throw error;
        }
        if (
          isBrowserEgressRefusedError(error) &&
          (error.reason === "lookup" || error.reason === "connect")
        ) {
          noteSite(target.host, error.reason);
          trackedExitFailure = null;
          throw new RelaySiteRefused({ reason: error.reason });
        }
        noteSite(target.host, null);
        if (!signal.aborted) {
          const failure: OpenBotBrowserProxyFailure = isProxySignInRefused(error)
            ? "signIn"
            : isRelayAddressRefused(error) ||
                (isBrowserEgressRefusedError(error) && error.reason === "address")
              ? "address"
              : conn.kind === "computer" && !computerOnline(conn.memberId)
                ? "offline"
                : "unreachable";
          trackedExitFailure = failure;
          recordProxyFailure(
            conn.proxyId,
            failure,
            conn.kind === "computer" ? conn.memberId : null,
          );
        }
        if (isBrowserEgressRefusedError(error) && error.reason === "address") {
          throw new RelayAddressRefused({});
        }
        throw error;
      }
    };

    const innerRelay = yield* openBrowserProxyRelay(guardedExit).pipe(
      Effect.mapError(() => refused("Could not start local browser proxy relay.")),
    );
    const wrappedRelay: BrowserProxyRelay = {
      host: innerRelay.host,
      port: innerRelay.port,
      username: innerRelay.username,
      password: innerRelay.password,
      exitFailure: () => {
        if (trackedExitFailure !== null) {
          return trackedExitFailure as ReturnType<BrowserProxyRelay["exitFailure"]>;
        }
        return innerRelay.exitFailure();
      },
      siteRefusal: (host) => trackedSiteRefusals.get(siteKey(host)) ?? innerRelay.siteRefusal(host),
      close: innerRelay.close,
    };
    activeRelays.set(profileId, wrappedRelay);
    return wrappedRelay;
  });

  const resolvePlaywrightProxy = Effect.fn("OpenBot.browserProxyResolvePlaywright")(function* (
    profileId: string,
  ): Effect.fn.Return<ResolvedBrowserProfileProxy | null, OpenBotChannelError> {
    const conn = connectionForProfile(profileId);
    if (!conn) return null;
    // Computer proxies and authenticated SOCKS5 proxies route through a local HTTP relay.
    if (conn.kind === "computer" || (conn.scheme === "socks5" && conn.username !== null)) {
      const relay = yield* openRelayForProfile(profileId);
      if (!relay) return null;
      const scopeKey =
        conn.kind === "computer"
          ? `${conn.proxyId}:computer:${conn.memberId}:relay:${relay.port}:v${proxyRevision}`
          : `${conn.proxyId}:relay:${relay.port}:v${proxyRevision}`;
      return {
        key: scopeKey,
        proxy: {
          server: `http://${relay.host}:${relay.port}`,
          username: relay.username,
          password: relay.password,
        },
        release: () => runPromise(releaseRelay(profileId).pipe(Effect.ignore)),
      };
    }
    const server = `${conn.scheme}://${formatProxyHost(conn.host)}:${conn.port}`;
    return {
      key: `${conn.proxyId}:direct:${server}:${conn.username ?? ""}:v${proxyRevision}`,
      proxy: {
        server,
        ...(conn.username !== null
          ? { username: conn.username, password: conn.password ?? "" }
          : {}),
      },
    };
  });

  const unregisterProxyResolver = registerBrowserProfileProxyResolver(async (rawProfileId) => {
    const trimmed = rawProfileId.trim();
    if (!trimmed) return null;
    const normalized = trimmed.startsWith(PROFILE_PARTITION_PREFIX)
      ? trimmed.slice(PROFILE_PARTITION_PREFIX.length)
      : trimmed;
    const matched = findProfileByNameOrId(normalized);
    const targetProfileId =
      matched?.id ??
      (normalized.startsWith("agent-")
        ? resolveForAgent(normalized.slice("agent-".length)).profileId
        : null);
    if (!targetProfileId) return null;
    return await runPromise(
      resolvePlaywrightProxy(targetProfileId).pipe(Effect.orElseSucceed(() => null)),
    );
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(unregisterProxyResolver).pipe(
      Effect.andThen(releaseAllRelays().pipe(Effect.ignore)),
    ),
  );

  const clearTargetLocked = Effect.fn("OpenBot.browserProfilesClearLocked")(function* (input: {
    readonly profileId?: string;
    readonly agentId?: string;
  }): Effect.fn.Return<OpenBotBrowserProfilesSnapshot, OpenBotChannelError> {
    const hasProfile = input.profileId !== undefined;
    const hasAgent = input.agentId !== undefined;
    if (hasProfile === hasAgent) {
      return yield* refused("Specify either profileId or agentId to clear browser data.");
    }
    if (input.profileId !== undefined) {
      const existing = profileStore.get(input.profileId);
      if (!existing) {
        return yield* notFound(`Browser profile "${input.profileId}" not found.`);
      }
      const target: BotBrowserProfileClearTarget = { kind: "profile", profileId: existing.id };
      yield* runHook(options.onCloseProfileTabs, target);
      yield* releaseRelay(existing.id);
      yield* runHook(options.onClearProfileData, target);
      changed();
      return snapshot();
    }
    const agentId = input.agentId!;
    if (options.agentExists && !options.agentExists(agentId)) {
      return yield* notFound(`Agent "${agentId}" not found.`);
    }
    const target: BotBrowserProfileClearTarget = { kind: "agent", agentId };
    yield* runHook(options.onCloseProfileTabs, target);
    yield* runHook(options.onClearProfileData, target);
    changed();
    return snapshot();
  });

  const action = Effect.fn("OpenBot.browserProfilesAction")(function* (
    input: OpenBotBrowserProfilesAction,
  ): Effect.fn.Return<OpenBotBrowserProfilesResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "createProfile": {
            const name = input.name.trim();
            if (!name) return yield* refused("Browser profile name is required.");
            const existing = profileStore.list();
            if (existing.length >= BROWSER_PROFILE_LIMIT) {
              return yield* refused(
                `At most ${BROWSER_PROFILE_LIMIT} browser profiles are allowed.`,
              );
            }
            const keyName = normalizeProfileNameKey(name);
            if (existing.some((entry) => normalizeProfileNameKey(entry.name) === keyName)) {
              return yield* refused(`Browser profile "${name}" already exists.`);
            }
            const hue =
              input.hue !== undefined && isBrowserProfileHue(input.hue)
                ? input.hue
                : nextBrowserProfileHue(existing.map((entry) => entry.hue));
            const created = profileStore.create(name, hue);
            changed();
            const snap = snapshot();
            return {
              _tag: "profile" as const,
              profile: toProfileView(created, proxyStore.assignments()),
              snapshot: snap,
            };
          }
          case "updateProfile": {
            const existing = profileStore.get(input.profileId);
            if (!existing) {
              return yield* notFound(`Browser profile "${input.profileId}" not found.`);
            }
            if (input.name !== undefined) {
              const name = input.name.trim();
              if (!name) return yield* refused("Browser profile name cannot be empty.");
              const keyName = normalizeProfileNameKey(name);
              const clash = profileStore
                .list()
                .some(
                  (entry) =>
                    entry.id !== existing.id && normalizeProfileNameKey(entry.name) === keyName,
                );
              if (clash) {
                return yield* refused(`Browser profile "${name}" already exists.`);
              }
              profileStore.rename(existing.id, name);
            }
            if (input.hue !== undefined) {
              if (!isBrowserProfileHue(input.hue)) {
                return yield* refused("Invalid browser profile color hue.");
              }
              profileStore.setHue(existing.id, input.hue);
            }
            const updated = profileStore.get(existing.id) ?? existing;
            changed();
            const snap = snapshot();
            return {
              _tag: "profile" as const,
              profile: toProfileView(updated, proxyStore.assignments()),
              snapshot: snap,
            };
          }
          case "clear":
          case "clearProfileData": {
            const nextSnap = yield* clearTargetLocked({
              ...(input.profileId !== undefined ? { profileId: input.profileId } : {}),
              ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
            });
            return { _tag: "snapshot" as const, snapshot: nextSnap };
          }
          case "deleteProfile": {
            const existing = profileStore.get(input.profileId);
            if (!existing) {
              return yield* notFound(`Browser profile "${input.profileId}" not found.`);
            }
            stmtAgentResetProfile.run(DateTime.formatIso(yield* DateTime.now), existing.id);
            const target: BotBrowserProfileClearTarget = {
              kind: "profile",
              profileId: existing.id,
            };
            yield* runHook(options.onCloseProfileTabs, target);
            yield* releaseRelay(existing.id);
            yield* runHook(options.onClearProfileData, target);
            proxyRevision += 1;
            profileStore.delete(existing.id);
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "setAgentProfile": {
            if (options.agentExists && !options.agentExists(input.agentId)) {
              return yield* notFound(`Agent "${input.agentId}" not found.`);
            }
            if (input.profile.kind === "profile") {
              if (!profileStore.get(input.profile.profileId)) {
                return yield* notFound(`Browser profile "${input.profile.profileId}" not found.`);
              }
            }
            stmtAgentUpsert.run(
              input.agentId,
              input.profile.kind,
              input.profile.kind === "profile" ? input.profile.profileId : null,
              DateTime.formatIso(yield* DateTime.now),
            );
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "saveProxy": {
            const parsed = parseBrowserProxyAddress(input.address);
            if (!parsed) {
              return yield* refused(
                "Invalid proxy address. Use scheme://user:pass@host:port or host:port:user:pass.",
              );
            }
            const addressProxies = proxyStore.list().filter((entry) => entry.kind === "address");
            if (!input.proxyId && addressProxies.length >= BROWSER_PROXY_LIMIT) {
              return yield* refused(`At most ${BROWSER_PROXY_LIMIT} browser proxies are allowed.`);
            }
            const duplicate = addressProxies.some(
              (entry) =>
                entry.id !== input.proxyId &&
                entry.scheme === parsed.scheme &&
                entry.host.toLowerCase() === parsed.host.toLowerCase() &&
                entry.port === parsed.port &&
                (entry.username ?? "") === (parsed.username ?? ""),
            );
            if (duplicate) {
              return yield* refused(
                "A proxy with this scheme, host, port, and username already exists.",
              );
            }
            let passwordBlob: Uint8Array | null = null;
            if (parsed.password !== null && parsed.password.length > 0) {
              passwordBlob = new Uint8Array(cipher.encrypt(parsed.password));
            } else if (input.proxyId && input.keepPassword === true && parsed.username !== null) {
              passwordBlob = proxyStore.password(input.proxyId);
            }
            let saved: BrowserProxyRecord;
            if (input.proxyId) {
              const existing = proxyStore.get(input.proxyId);
              if (!existing || existing.kind !== "address") {
                return yield* notFound(`Browser proxy "${input.proxyId}" not found.`);
              }
              if (
                input.previousAddress === undefined ||
                browserProxyAddressText(existing) !== input.previousAddress
              ) {
                return yield* refused(
                  "Browser proxy was modified concurrently. Refresh and try again.",
                );
              }
              proxyStore.update(existing.id, {
                scheme: parsed.scheme,
                host: parsed.host,
                port: parsed.port,
                username: parsed.username,
                password: passwordBlob,
              });
              const reloaded = proxyStore.get(existing.id);
              if (!reloaded) {
                return yield* notFound(`Browser proxy "${input.proxyId}" not found.`);
              }
              saved = reloaded;
              proxyFailures.delete(existing.id);
              proxyRevision += 1;
              const assignedProfileIds = profilesOf(existing.id, proxyStore.assignments());
              yield* closeProfileTabs(assignedProfileIds);
            } else {
              const createdId = proxyStore.create({
                scheme: parsed.scheme,
                host: parsed.host,
                port: parsed.port,
                username: parsed.username,
                password: passwordBlob,
              });
              const created = proxyStore.get(createdId);
              if (!created) {
                return yield* refused("Browser proxy could not be loaded after saving.");
              }
              saved = created;
            }
            changed();
            const assignmentsMap = proxyStore.assignments();
            return {
              _tag: "proxy" as const,
              proxy: toProxyView(saved, assignmentsMap),
              snapshot: snapshot(),
            };
          }
          case "deleteProxy": {
            const existing = proxyStore.get(input.proxyId);
            if (!existing) return yield* notFound(`Browser proxy "${input.proxyId}" not found.`);
            const assignedProfileIds = profilesOf(existing.id, proxyStore.assignments());
            if (
              input.profileIds !== undefined &&
              (assignedProfileIds.length !== input.profileIds.length ||
                assignedProfileIds.some((profileId) => !input.profileIds!.includes(profileId)))
            ) {
              return yield* refused(
                "Browser proxy assignments changed concurrently. Refresh and try again.",
              );
            }
            proxyRevision += 1;
            proxyStore.delete(existing.id);
            proxyFailures.delete(existing.id);
            yield* closeProfileTabs(assignedProfileIds);
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "assignProfileProxy": {
            const profile = profileStore.get(input.profileId);
            if (!profile) return yield* notFound(`Browser profile "${input.profileId}" not found.`);
            if (input.proxyId !== null && !proxyStore.get(input.proxyId)) {
              return yield* notFound(`Browser proxy "${input.proxyId}" not found.`);
            }
            if ((proxyStore.proxyOfProfile(profile.id) ?? null) === input.proxyId) {
              return { _tag: "snapshot" as const, snapshot: snapshot() };
            }
            proxyRevision += 1;
            proxyStore.assign(profile.id, input.proxyId);
            yield* closeProfileTabs([profile.id]);
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "ensureComputerProxy": {
            const computers = proxyStore.list().filter((entry) => entry.kind === "computer");
            if (
              !computers.some((entry) => entry.memberId === input.memberId) &&
              computers.length >= BROWSER_PROXY_LIMIT
            ) {
              return yield* refused(`At most ${BROWSER_PROXY_LIMIT} computer proxies are allowed.`);
            }
            const computerProxy = proxyStore.ensureComputer(input.memberId);
            changed();
            const assignmentsMap = proxyStore.assignments();
            return {
              _tag: "proxy" as const,
              proxy: toProxyView(computerProxy, assignmentsMap, input.memberId),
              snapshot: snapshot(input.memberId),
            };
          }
        }
      }),
    );
  });

  const clearProfileData = Effect.fn("OpenBot.browserProfilesClearData")(function* (input: {
    readonly profileId?: string;
    readonly agentId?: string;
  }): Effect.fn.Return<OpenBotBrowserProfilesSnapshot, OpenBotChannelError> {
    return yield* lock.withPermit(clearTargetLocked(input));
  });

  const setAgentProfiles = Effect.fn("OpenBot.browserProfilesSetAgentProfiles")(function* (
    input: SetAgentProfilesInput,
  ): Effect.fn.Return<SetAgentProfilesResult, OpenBotChannelError> {
    const trimmedIds = input.agentIds.map((id) => id.trim()).filter((id) => id.length > 0);
    if (trimmedIds.length === 0 || trimmedIds.length > SET_AGENT_PROFILES_LIMIT) {
      return yield* refused(`Pass between 1 and ${SET_AGENT_PROFILES_LIMIT} agent ids.`);
    }
    if (new Set(trimmedIds).size !== trimmedIds.length) {
      return yield* refused("Pass each agent id once.");
    }
    const trimmedName = input.name?.trim();
    if ((input.profile === "named") !== (trimmedName !== undefined && trimmedName.length > 0)) {
      return yield* refused("Pass name with profile named, and only then.");
    }
    if (options.agentExists) {
      for (const agentId of trimmedIds) {
        if (!options.agentExists(agentId)) {
          return yield* notFound(`Agent "${agentId}" not found.`);
        }
      }
    }

    const existingProfiles = profileStore.list();
    type ResolvedTarget =
      | { readonly kind: "shared" }
      | { readonly kind: "own" }
      | { readonly kind: "named"; readonly profileId: string; readonly name: string }
      | { readonly kind: "new"; readonly name: string };

    const target: ResolvedTarget =
      input.profile === "shared"
        ? { kind: "shared" }
        : input.profile === "own"
          ? { kind: "own" }
          : (() => {
              const keyName = normalizeProfileNameKey(trimmedName!);
              const match = existingProfiles.find(
                (entry) => normalizeProfileNameKey(entry.name) === keyName,
              );
              return match
                ? { kind: "named" as const, profileId: match.id, name: match.name }
                : { kind: "new" as const, name: trimmedName! };
            })();

    if (target.kind === "new" && existingProfiles.length >= BROWSER_PROFILE_LIMIT) {
      return yield* refused(`At most ${BROWSER_PROFILE_LIMIT} browser profiles are allowed.`);
    }

    const currentBindings = readAgentProfiles();
    const desiredExisting: OpenBotAgentBrowserProfile | null =
      target.kind === "new"
        ? null
        : target.kind === "named"
          ? { kind: "profile", profileId: target.profileId }
          : { kind: target.kind === "own" ? "agent" : "shared" };

    const moving: string[] = [];
    const unchanged: Array<{
      readonly agentId: string;
      readonly ok: true;
      readonly unchanged: true;
    }> = [];
    for (const agentId of trimmedIds) {
      const current = currentBindings[agentId] ?? { kind: "shared" as const };
      if (desiredExisting !== null && sameAgentBrowserProfile(current, desiredExisting)) {
        unchanged.push({ agentId, ok: true, unchanged: true });
      } else {
        moving.push(agentId);
      }
    }

    if (moving.length === 0) {
      return { status: "unchanged" as const, results: unchanged };
    }

    if (input.approve) {
      const decision = yield* input.approve({
        targetKind: target.kind,
        profileName: target.kind === "named" || target.kind === "new" ? target.name : null,
        movingAgentIds: moving,
      });
      if (decision === "cancel") {
        return {
          status: "cancelled" as const,
          next: "Nobody answered the card, so no browser profile changed.",
        };
      }
      if (decision !== "accept") {
        return {
          status: "declined" as const,
          next: "The user selected Deny, so no browser profile changed. Do not change it another way, and do not ask again for this request.",
        };
      }
    }

    return yield* lock.withPermit(
      Effect.gen(function* () {
        let profileId: string | null = null;
        let profileName: string | null = null;
        let created = false;
        if (target.kind === "new") {
          const allNow = profileStore.list();
          const keyName = normalizeProfileNameKey(target.name);
          const already = allNow.find((entry) => normalizeProfileNameKey(entry.name) === keyName);
          if (already) {
            profileId = already.id;
            profileName = already.name;
          } else {
            if (allNow.length >= BROWSER_PROFILE_LIMIT) {
              return yield* refused(
                `At most ${BROWSER_PROFILE_LIMIT} browser profiles are allowed.`,
              );
            }
            const createdProfile = profileStore.create(
              target.name,
              nextBrowserProfileHue(allNow.map((entry) => entry.hue)),
            );
            profileId = createdProfile.id;
            profileName = createdProfile.name;
            created = true;
          }
        } else if (target.kind === "named") {
          const existing = profileStore.get(target.profileId);
          if (!existing) {
            return yield* notFound(`Browser profile "${target.profileId}" not found.`);
          }
          profileId = existing.id;
          profileName = existing.name;
        }

        const nextBinding: OpenBotAgentBrowserProfile =
          profileId !== null
            ? { kind: "profile", profileId }
            : { kind: target.kind === "own" ? "agent" : "shared" };
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const results: Array<
          | { readonly agentId: string; readonly ok: true; readonly unchanged?: true }
          | { readonly agentId: string; readonly ok: false; readonly error: string }
        > = [];
        let moved = 0;
        for (const agentId of moving) {
          if (options.agentExists && !options.agentExists(agentId)) {
            results.push({ agentId, ok: false, error: `Agent "${agentId}" not found.` });
            continue;
          }
          stmtAgentUpsert.run(
            agentId,
            nextBinding.kind,
            nextBinding.kind === "profile" ? nextBinding.profileId : null,
            nowIso,
          );
          results.push({ agentId, ok: true });
          moved += 1;
        }
        if (created || moved > 0) changed();
        return {
          status: "changed" as const,
          ...(created ? { created: true as const } : {}),
          profileId,
          profileName,
          moved,
          failed: moving.length - moved,
          results: [...results, ...unchanged],
          next: "The moved agents start with no open tabs. A new profile has no sign-ins. On the sign-in page, check list_logins for a saved account first.",
        };
      }),
    );
  });

  const findProfileByNameOrId = (nameOrId: string): OpenBotBrowserProfile | null => {
    const trimmed = nameOrId.trim();
    if (!trimmed) return null;
    const assignmentsMap = proxyStore.assignments();
    const byId = profileStore.get(trimmed);
    if (byId) return toProfileView(byId, assignmentsMap);
    const keyName = normalizeProfileNameKey(trimmed);
    const byName = profileStore
      .list()
      .find((entry) => normalizeProfileNameKey(entry.name) === keyName);
    return byName ? toProfileView(byName, assignmentsMap) : null;
  };

  const resolveForAgent = (
    agentId: string,
  ): {
    readonly kind: "shared" | "agent" | "profile";
    readonly profileId: string | null;
    readonly profileName: string | null;
    readonly partition: string | null;
    readonly proxy: BrowserProxyConnection | null;
  } => {
    const binding = readAgentProfiles()[agentId];
    if (!binding || binding.kind === "shared") {
      return {
        kind: "shared",
        profileId: null,
        profileName: null,
        partition: null,
        proxy: null,
      };
    }
    if (binding.kind === "agent") {
      const profileId = `agent-${agentId}`;
      return {
        kind: "agent",
        profileId,
        profileName: profileId,
        partition: `persist:openbot-agent-${agentId}`,
        proxy: null,
      };
    }
    const record = profileStore.get(binding.profileId);
    if (!record) {
      return {
        kind: "shared",
        profileId: null,
        profileName: null,
        partition: null,
        proxy: null,
      };
    }
    return {
      kind: "profile",
      profileId: record.id,
      profileName: record.name,
      partition: `${PROFILE_PARTITION_PREFIX}${record.id}`,
      proxy: connectionForProfile(record.id),
    };
  };

  return {
    snapshot,
    nonAdminSnapshot,
    snapshotForViewer,
    action,
    clearProfileData,
    setAgentProfiles,
    findProfileByNameOrId,
    resolveForAgent,
    connectionForProfile,
    openRelayForProfile,
    resolvePlaywrightProxy,
    releaseRelay,
    releaseAllRelays,
    proxyFailure,
    recordProxyFailure,
    forgetProxyFailure,
    forgetComputerFailures,
  };
});

export type BotBrowserProfiles = Effect.Success<ReturnType<typeof makeBotBrowserProfiles>>;
