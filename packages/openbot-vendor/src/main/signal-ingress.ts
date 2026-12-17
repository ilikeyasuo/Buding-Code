import type {
  WebhookBodyType,
  WebhookSignatureFormat,
} from "@openbot/contracts/signal-protocol/webhook-route";

export interface WebhookIngressDelivery {
  routeId: string;
  deliveryId: string;
  timestamp: string;
  signature: string;
  body: Uint8Array;
  format?: WebhookSignatureFormat;
  bodyType?: WebhookBodyType;
}
