export type CampaignStatus =
  | 'draft'
  | 'approved'
  | 'sending'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type CampaignRecipientStatus =
  | 'pending'
  | 'claimed'
  | 'accepted'
  | 'delivered'
  | 'rejected'
  | 'uncertain'
  | 'suppressed'
  | 'bounced'
  | 'complained'
  | 'cancelled';

export type CampaignEventType =
  | 'created'
  | 'previewed'
  | 'approved'
  | 'started'
  | 'batch_dispatched'
  | 'stale_claims_recovered'
  | 'reconciled'
  | 'rejected_requeued'
  | 'cancelled'
  | 'completed'
  | 'failed';

export type CampaignContentBlock =
  | { type: 'heading'; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'bullet_list'; title?: string; items: string[] }
  | { type: 'callout'; title?: string; text: string }
  | { type: 'button'; label: string; url: string }
  | { type: 'divider' };

export interface CampaignDraftInput {
  idempotencyKey?: string;
  name: string;
  subject: string;
  preheader?: string;
  blocks: CampaignContentBlock[];
  batchSize?: number;
}

export interface CampaignRecord {
  id: string;
  idempotencyKey?: string;
  name: string;
  subject: string;
  preheader?: string;
  contentBlocks: CampaignContentBlock[];
  contentSha256: string;
  htmlBody: string;
  textBody: string;
  status: CampaignStatus;
  batchSize: number;
  recipientCount: number;
  acceptedCount: number;
  deliveredCount: number;
  rejectedCount: number;
  uncertainCount: number;
  suppressedCount: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
  approvedAt?: string;
  approvedBy?: string;
  startedAt?: string;
  completedAt?: string;
  cancelledAt?: string;
  failedAt?: string;
}

export interface CampaignRecipientRecord {
  id: string;
  campaignId: string;
  subscriberId: string;
  emailHash: string;
  status: CampaignRecipientStatus;
  attemptCount: number;
  brevoTag: string;
  messageId?: string;
  claimedAt?: string;
  acceptedAt?: string;
  deliveredAt?: string;
  lastAttemptAt?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignEventRecord {
  id: string;
  campaignId: string;
  eventType: CampaignEventType;
  actor: string;
  detail?: string;
  occurredAt: string;
}

export interface CampaignStore {
  createCampaign(record: CampaignRecord): Promise<CampaignRecord>;
  getCampaignById(campaignId: string): Promise<CampaignRecord | null>;
  getCampaignByIdempotencyKey(key: string): Promise<CampaignRecord | null>;
  listCampaigns(limit?: number): Promise<CampaignRecord[]>;
  updateCampaignStatus(
    campaignId: string,
    updates: {
      status: CampaignStatus;
      expectedStatuses?: CampaignStatus[];
      startedAt?: string;
      completedAt?: string;
      failedAt?: string;
      lastError?: string;
    }
  ): Promise<CampaignRecord | null>;
  approveCampaign(
    campaignId: string,
    approvedBy: string,
    expectedContentSha256: string
  ): Promise<CampaignRecord | null>;
  completeCampaign(
    campaignId: string,
    actor: string
  ): Promise<CampaignRecord | null>;
  cancelCampaign(
    campaignId: string,
    actor: string,
    reason?: string
  ): Promise<CampaignRecord | null>;
  insertRecipientsIgnoreDuplicates(
    recipients: CampaignRecipientRecord[]
  ): Promise<number>;
  listCampaignRecipients(
    campaignId: string,
    status?: CampaignRecipientStatus
  ): Promise<CampaignRecipientRecord[]>;
  reconcileStaleClaims(campaignId: string, staleSeconds: number): Promise<number>;
  claimRecipientsBatch(
    campaignId: string,
    limit: number
  ): Promise<CampaignRecipientRecord[]>;
  getRecipientById(recipientId: string): Promise<CampaignRecipientRecord | null>;
  updateRecipient(
    recipientId: string,
    updates: {
      status: CampaignRecipientStatus;
      expectedStatus?: CampaignRecipientStatus;
      expectedAttemptCount?: number;
      messageId?: string;
      acceptedAt?: string;
      deliveredAt?: string;
      lastError?: string;
    }
  ): Promise<CampaignRecipientRecord | null>;
  reconcileRecipientEvent(params: {
    messageId?: string;
    brevoTag?: string;
    emailHash: string;
    targetStatus: 'accepted' | 'delivered' | 'bounced' | 'complained';
    occurredAt: string;
    error?: string;
  }): Promise<{ recipient: CampaignRecipientRecord | null; changed: boolean }>;
  requeueRejectedRecipients(campaignId: string, actor: string): Promise<number>;
  findRecipientByMessageIdOrTag(params: {
    messageId?: string;
    brevoTag?: string;
    emailHash?: string;
  }): Promise<CampaignRecipientRecord | null>;
  refreshCampaignCounters(campaignId: string): Promise<CampaignRecord | null>;
  appendCampaignEvent(event: CampaignEventRecord): Promise<void>;
  listCampaignEvents(campaignId: string, limit?: number): Promise<CampaignEventRecord[]>;
}

export interface CampaignBatchSummary {
  campaignId: string;
  status: CampaignStatus;
  staleClaimsRecovered: number;
  claimed: number;
  accepted: number;
  rejected: number;
  uncertain: number;
  suppressed: number;
  skippedCancelled: number;
  skippedStale: number;
  remainingPending: number;
  remainingClaimed: number;
  remainingUncertain: number;
  dryRun: boolean;
}
