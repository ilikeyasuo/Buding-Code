// T3-SHIM: OpenBot FollowUps service cut (type-only import in delivery-content.ts).
export interface FollowUps {
  chatGuidance(
    agentId: string,
    threadId: string | null,
    senderId: string | undefined,
    text: string,
    replyTo?: string | null,
  ): string | null;
}
