export type SubscriberStatus =
  | 'pending'
  | 'confirmed'
  | 'unsubscribed'
  | 'bounced'
  | 'complained';

export type SuppressionStatus =
  | 'none'
  | 'unsubscribed'
  | 'soft_bounced'
  | 'hard_bounced'
  | 'complained';

export type DeliveryEventType =
  | 'queued'
  | 'sent'
  | 'delivered'
  | 'delivery_delayed'
  | 'bounced'
  | 'complained'
  | 'unsubscribed';

export interface ConsentRecord {
  consented: boolean;
  consentedAt: string;
  confirmedAt?: string;
  policyVersion: string;
  sourcePath: string;
  ipHash: string;
  userAgent: string;
}

export interface DeliveryStatusRecord {
  lastEvent: DeliveryEventType;
  lastEventAt: string;
  lastMessageId?: string;
  bounceType?: string;
  bounceCount: number;
  complainedAt?: string;
}

export interface SubscriberRecord {
  id: string;
  email: string;
  emailHash: string;
  status: SubscriberStatus;
  suppressionStatus: SuppressionStatus;
  createdAt: string;
  updatedAt: string;
  consent: ConsentRecord;
  confirmTokenHash?: string;
  confirmTokenExpiresAt?: string;
  confirmTokenUsedAt?: string;
  unsubscribeTokenHash: string;
  unsubscribedAt?: string;
  unsubscribeReason?: string;
  delivery: DeliveryStatusRecord;
}

export interface DeliveryLogEntry {
  id: string;
  campaignId?: string;
  emailHash: string;
  event: DeliveryEventType;
  messageId?: string;
  occurredAt: string;
  detail?: string;
}

export interface EmailDispatchInput {
  senderName: string;
  senderEmail: string;
  replyToEmail: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  tags?: string[];
}

export interface EmailDispatchResult {
  provider: 'brevo' | 'test-sink';
  messageId: string;
  accepted: boolean;
}

export type EmailProviderFailureKind =
  | 'definite_rejection'
  | 'rate_limited'
  | 'timeout'
  | 'network'
  | 'provider_5xx'
  | 'invalid_response';

export class EmailProviderError extends Error {
  readonly kind: EmailProviderFailureKind;
  readonly statusCode?: number;

  constructor(kind: EmailProviderFailureKind, message: string, statusCode?: number) {
    super(message);
    this.name = 'EmailProviderError';
    this.kind = kind;
    this.statusCode = statusCode;
  }

  get isUncertain(): boolean {
    return (
      this.kind === 'timeout' ||
      this.kind === 'network' ||
      this.kind === 'provider_5xx' ||
      this.kind === 'invalid_response'
    );
  }
}

export type WelcomeLookupResult =
  | {
      found: true;
      status: 'accepted' | 'delivered' | 'bounced' | 'complained';
      messageId?: string;
      occurredAt?: string;
    }
  | {
      found: false;
      indeterminate?: boolean;
    };

export type WelcomeClaimResult =
  | { claimed: true; record: SubscriberRecord }
  | { claimed: false; reason: 'conflict'; existing: SubscriberRecord | null };

export type WelcomeDeliveryState =
  | { state: 'none' }
  | {
      state: 'accepted';
      event: 'sent' | 'delivered';
      messageId?: string;
      occurredAt: string;
      detail?: string;
    }
  | { state: 'uncertain'; occurredAt: string; detail?: string }
  | { state: 'rejected'; occurredAt: string; detail?: string };

export interface EmailProvider {
  readonly name: 'brevo' | 'test-sink';
  send(input: EmailDispatchInput): Promise<EmailDispatchResult>;
  lookupWelcomeEvent?(input: {
    email: string;
    tag: string;
    sinceIso?: string;
  }): Promise<WelcomeLookupResult>;
  lookupEmailEventByTag?(input: {
    email: string;
    tag: string;
    sinceIso?: string;
  }): Promise<WelcomeLookupResult>;
}

export interface NewsletterStore {
  getSubscriberByEmailHash(emailHash: string): Promise<SubscriberRecord | null>;
  getSubscriberByConfirmTokenHash(tokenHash: string): Promise<SubscriberRecord | null>;
  getSubscriberByUnsubscribeTokenHash(tokenHash: string): Promise<SubscriberRecord | null>;
  listDeliverableSubscribers(): Promise<SubscriberRecord[]>;
  saveSubscriber(record: SubscriberRecord): Promise<void>;
  claimWelcomeAttempt(
    record: SubscriberRecord,
    expectedExisting?: SubscriberRecord | null
  ): Promise<WelcomeClaimResult>;
  getWelcomeDeliveryState(emailHash: string): Promise<WelcomeDeliveryState>;
  incrementRateLimit(key: string, windowSeconds: number): Promise<number>;
  hasDeliveryLog(emailHash: string, event: DeliveryEventType, messageId: string): Promise<boolean>;
  appendDeliveryLog(entry: DeliveryLogEntry): Promise<void>;
}

export interface ApiRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}

export interface ApiResponse {
  status(code: number): ApiResponse;
  setHeader(name: string, value: string): ApiResponse | void;
  json?(body: unknown): void;
  send?(body: string): void;
  end(chunk?: string): void;
}

export class NewsletterConfigError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 503) {
    super(message);
    this.name = 'NewsletterConfigError';
    this.code = code;
    this.statusCode = statusCode;
  }
}
