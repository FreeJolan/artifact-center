import type { ArtifactKind, RoutingMode } from '@artifact-center/core';
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { user } from './auth';

export type Visibility = 'private' | 'link';
export type UserRole = 'admin' | 'member' | 'viewer';

const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull();

export type TeamRole = 'admin' | 'member' | 'viewer';

/** Shared spaces. Slugs are never reused, so a deleted team keeps its row. */
/**
 * Buckets of one's own (design "later", section 5): S3-compatible buckets administrators register and assign to teams.
 * The secret is encrypted at rest (AES-256-GCM under a key derived from AUTH_SECRET) and never returned.
 */
export const buckets = pgTable('buckets', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  endpoint: text('endpoint'),
  region: text('region').notNull(),
  bucket: text('bucket').notNull(),
  forcePathStyle: boolean('force_path_style').notNull().default(false),
  accessKeyId: text('access_key_id').notNull(),
  secretEncrypted: text('secret_encrypted').notNull(),
  createdBy: text('created_by'),
  createdAt: createdAt(),
});

export const teams = pgTable('teams', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  createdBy: text('created_by')
    .notNull()
    .references(() => user.id),
  createdAt: createdAt(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  /** Where the team's new content is stored; null for the instance's storage. */
  bucketId: text('bucket_id').references(() => buckets.id),
  /** Whether the viewer draws heading navigation for the team's artifacts (each artifact can still turn it off). */
  toc: boolean('toc').notNull().default(true),
});

export const teamMembers = pgTable(
  'team_members',
  {
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').$type<TeamRole>().notNull(),
    addedBy: text('added_by').references(() => user.id),
    addedAt: timestamp('added_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.userId] }), index('team_members_user_idx').on(t.userId)],
);

/** Invitations for addresses without an account yet; they become memberships when that person signs in. */
export const teamInvites = pgTable(
  'team_invites',
  {
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').$type<TeamRole>().notNull(),
    invitedBy: text('invited_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.email] }), index('team_invites_email_idx').on(t.email)],
);

export const artifacts = pgTable(
  'artifacts',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => user.id),
    /** The team space the artifact belongs to, or null for the owner's personal space. */
    teamId: text('team_id').references(() => teams.id),
    kind: text('kind').$type<ArtifactKind>().notNull(),
    title: text('title').notNull(),
    /** Plain text, at most 500 characters. */
    description: text('description').notNull().default(''),
    /** Lower-case tags, at most 10. */
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    visibility: text('visibility').$type<Visibility>().notNull().default('private'),
    routing: text('routing').$type<RoutingMode>().notNull().default('static'),
    /** Bumped whenever access is narrowed, which invalidates every content cookie issued before. */
    accessEpoch: integer('access_epoch').notNull().default(0),
    latestVersion: integer('latest_version').notNull(),
    versionSeq: integer('version_seq').notNull(),
    /** Bytes of distinct blobs first added by this artifact's versions; an approximation used for quotas. */
    storageBytes: bigint('storage_bytes', { mode: 'number' }).notNull().default(0),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    blockedAt: timestamp('blocked_at', { withTimezone: true }),
    blockedReason: text('blocked_reason'),
    /** The last recorded view, updated at most once an hour. */
    lastViewedAt: timestamp('last_viewed_at', { withTimezone: true }),
    /** Never moved to the trash by a cleanup policy. */
    keep: boolean('keep').notNull().default(false),
    /** The language of the main line of versions, when the publisher said; other languages are in artifact_languages. */
    lang: text('lang'),
    /** The viewer opens the artifact with its bars hidden, until the reader shows them. */
    collapseHeader: boolean('collapse_header').notNull().default(false),
    /** False turns the viewer's heading navigation off for this artifact; true follows the space's setting. */
    toc: boolean('toc').notNull().default(true),
  },
  (t) => [
    index('artifacts_owner_updated_idx').on(t.ownerId, t.updatedAt.desc()),
    index('artifacts_team_updated_idx').on(t.teamId, t.updatedAt.desc()),
    index('artifacts_tags_idx').using('gin', t.tags),
  ],
);

export const artifactShares = pgTable(
  'artifact_shares',
  {
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.artifactId, t.email] }), index('artifact_shares_email_idx').on(t.email)],
);

/**
 * Links that open one private artifact without an account until they expire or are revoked. Only the SHA-256 of the
 * token is stored.
 */
export const tempLinks = pgTable(
  'temp_links',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** A pinned version, or null for whatever version is the latest when the link is opened. */
    version: integer('version'),
    tokenHash: text('token_hash').notNull().unique(),
    label: text('label'),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: text('revoked_by').references(() => user.id),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    uses: integer('uses').notNull().default(0),
  },
  (t) => [index('temp_links_artifact_idx').on(t.artifactId, t.createdAt.desc())],
);

/** Where a comment points: a passage of text, like the W3C TextQuoteSelector. */
export interface CommentAnchor {
  exact: string;
  prefix: string;
  suffix: string;
}

/** Comment threads: a top-level comment (no parent) and its replies. Deletes are soft. */
export const comments = pgTable(
  'comments',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    parentId: text('parent_id'),
    /** The version the thread was started on. */
    version: integer('version').notNull(),
    /** The page within a site, or the file of a single-file artifact. */
    path: text('path').notNull(),
    hash: text('hash'),
    anchor: jsonb('anchor').$type<CommentAnchor>(),
    body: text('body').notNull(),
    authorId: text('author_id')
      .notNull()
      .references(() => user.id),
    via: text('via').$type<'web' | 'agent'>().notNull().default('web'),
    agentName: text('agent_name'),
    createdAt: createdAt(),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: text('resolved_by').references(() => user.id),
  },
  (t) => [
    index('comments_artifact_idx').on(t.artifactId, t.createdAt),
    index('comments_parent_idx').on(t.parentId),
    index('comments_author_idx').on(t.authorId, t.createdAt),
  ],
);

/** Likes: one per person and artifact, whatever the version or language. */
export const likes = pgTable(
  'likes',
  {
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.artifactId, t.userId] }), index('likes_artifact_idx').on(t.artifactId, t.createdAt)],
);

/**
 * Images pasted into comments. The bytes are in the instance's storage under `c/<artifact ID>/<image ID>`, whatever
 * bucket the artifact's content is in. `used_at` is set once a comment refers to the image; unused images are deleted
 * after a day, and an artifact's images go when it is purged.
 */
export const commentImages = pgTable(
  'comment_images',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id').notNull(),
    uploaderId: text('uploader_id')
      .notNull()
      .references(() => user.id),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    createdAt: createdAt(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [
    index('comment_images_artifact_idx').on(t.artifactId),
    index('comment_images_uploader_idx').on(t.uploaderId, t.createdAt),
  ],
);

export type NotificationKind =
  | 'share.added'
  | 'comment.created'
  | 'comment.replied'
  | 'team.invited'
  | 'cleanup.trashed';

/**
 * What people are told about. `user_id` is set for people with an account (the inbox); `email` alone records an email
 * to an address without one (sharing, team invitations), which also limits how many such emails someone can cause.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    email: text('email'),
    kind: text('kind').$type<NotificationKind>().notNull(),
    artifactId: text('artifact_id').references(() => artifacts.id, { onDelete: 'cascade' }),
    commentId: text('comment_id'),
    teamId: text('team_id').references(() => teams.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').references(() => user.id, { onDelete: 'set null' }),
    /** What the message shows, as it was when it happened: titles, names, an excerpt. */
    data: jsonb('data').$type<Record<string, string | number | null>>().notNull(),
    createdAt: createdAt(),
    readAt: timestamp('read_at', { withTimezone: true }),
    /** Set when the recipient wants an email and it has not been sent yet. */
    emailPending: boolean('email_pending').notNull().default(false),
    emailedAt: timestamp('emailed_at', { withTimezone: true }),
  },
  (t) => [
    index('notifications_user_idx').on(t.userId, t.createdAt.desc()),
    index('notifications_actor_idx').on(t.actorId, t.createdAt),
    index('notifications_pending_idx').on(t.emailPending, t.createdAt),
  ],
);

export interface EmailPreferences {
  'share.added': boolean;
  'comment.created': boolean;
  'comment.replied': boolean;
  'team.invited': boolean;
  'cleanup.trashed': boolean;
}

export const notificationSettings = pgTable('notification_settings', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  email: jsonb('email').$type<Partial<EmailPreferences>>().notNull().default({}),
  lastEmailAt: timestamp('last_email_at', { withTimezone: true }),
});

export type WebhookFormat = 'json' | 'slack' | 'feishu';

/** One webhook per person and one per team. */
export const webhooks = pgTable(
  'webhooks',
  {
    id: text('id').primaryKey(),
    ownerKind: text('owner_kind').$type<'user' | 'team'>().notNull(),
    ownerId: text('owner_id').notNull(),
    url: text('url').notNull(),
    format: text('format').$type<WebhookFormat>().notNull().default('json'),
    secret: text('secret'),
    lastStatus: text('last_status'),
    lastAt: timestamp('last_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('webhooks_owner_idx').on(t.ownerKind, t.ownerId)],
);

/** How a viewer was let in: owner, team member, share, temporary link, or the public link. */
export type ViewVia = 'owner' | 'team' | 'share' | 'link' | 'public';

/**
 * Views of artifacts (design phase 3, section 2). One row per viewer, artifact and 30-minute bucket: `viewer_key` is
 * `user:<id>`, `link:<id>` or `anon:<daily hash>`, and the unique index drops repeats across server instances.
 */
export const accessLog = pgTable(
  'access_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    version: integer('version'),
    at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    linkId: text('link_id'),
    via: text('via').$type<ViewVia>().notNull(),
    viewerKey: text('viewer_key').notNull(),
    bucket: integer('bucket').notNull(),
  },
  (t) => [
    uniqueIndex('access_log_dedup_idx').on(t.artifactId, t.viewerKey, t.bucket),
    index('access_log_artifact_at_idx').on(t.artifactId, t.at.desc()),
    index('access_log_at_idx').on(t.at),
  ],
);

export const versions = pgTable(
  'versions',
  {
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    contentHash: text('content_hash').notNull(),
    fileCount: integer('file_count').notNull(),
    totalBytes: bigint('total_bytes', { mode: 'number' }).notNull(),
    routing: text('routing').$type<RoutingMode>().notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    /** The publisher explicitly skipped the credential checks for this version. */
    secretsAllowed: boolean('secrets_allowed').notNull().default(false),
    /** For rollbacks: the version this one copies. */
    restoredFrom: integer('restored_from'),
    /** The language line the version belongs to; null for the main line. */
    lang: text('lang'),
  },
  (t) => [primaryKey({ columns: [t.artifactId, t.number] })],
);

/**
 * Language lines of an artifact (design "later", section 2): each has its own latest version (numbers are shared with
 * the main line) and may have its own title.
 */
export const artifactLanguages = pgTable(
  'artifact_languages',
  {
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    lang: text('lang').notNull(),
    latestVersion: integer('latest_version').notNull(),
    title: text('title'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.artifactId, t.lang] })],
);

export const versionFiles = pgTable(
  'version_files',
  {
    artifactId: text('artifact_id').notNull(),
    version: integer('version').notNull(),
    path: text('path').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    contentType: text('content_type').notNull(),
    /** The bucket holding the bytes (see `blobs`). */
    bucketId: text('bucket_id').notNull().default(''),
  },
  (t) => [primaryKey({ columns: [t.artifactId, t.version, t.path] }), index('version_files_sha256_idx').on(t.sha256)],
);

export const blobs = pgTable(
  'blobs',
  {
    /** The bucket the bytes are in: empty for the instance's storage, else a `buckets.id`. */
    bucketId: text('bucket_id').notNull().default(''),
    sha256: text('sha256').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    /** `b/<sha256>/<upload id>`: every upload writes its own key, so a concurrent upload never overwrites live bytes. */
    storageKey: text('storage_key').notNull(),
    /** The server already ran the credential scan on this content. */
    scanned: boolean('scanned').notNull().default(false),
    createdAt: createdAt(),
    /** An open upload reuses this blob without sending it again: it is kept at least until then. */
    heldUntil: timestamp('held_until', { withTimezone: true }),
    /** When the hourly job found that no version refers to it; it is deleted 24 hours later if that is still true. */
    orphanedAt: timestamp('orphaned_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.bucketId, t.sha256] })],
);

/**
 * Storage objects to delete (design phase 3, section 4): the blob's row is deleted first and its object queued here in
 * the same transaction, so a failed object deletion is retried and never leaves a row without its bytes. Finished
 * rows are kept 30 days for the statistics.
 */
export const storageDeletions = pgTable(
  'storage_deletions',
  {
    storageKey: text('storage_key').primaryKey(),
    bucketId: text('bucket_id').notNull().default(''),
    size: bigint('size', { mode: 'number' }).notNull(),
    createdAt: createdAt(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
  },
  (t) => [index('storage_deletions_deleted_idx').on(t.deletedAt)],
);

export interface UploadRequest {
  kind: ArtifactKind;
  files: { path: string; size: number; sha256: string }[];
  title: string | null;
  explicitTitle: boolean;
  visibility: Visibility | null;
  shares: string[] | null;
  /** Null: keep the artifact's current mode (new artifacts default to static). */
  routing: RoutingMode | null;
  allowSecrets: boolean;
  /** Null: keep the artifact's current description (new artifacts have none). */
  description?: string | null;
  /** Null: keep the artifact's current tags. */
  tags?: string[] | null;
  /** The language the publisher named: on a new artifact, its main language; on an update, the line to add to. */
  lang?: string | null;
  /** For updates: the language line the version goes to (null for the main line). */
  line?: string | null;
  /** For a new artifact: the ID of the team space it is published to. */
  teamId?: string | null;
}

/** sha256 → storage key, for blobs the client still has to upload in this session. */
export type UploadPending = Record<string, { key: string; size: number }>;

export const uploads = pgTable(
  'uploads',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    artifactId: text('artifact_id'),
    /** The team space the upload goes to (its storage is reserved there), or null for the publisher's own space. */
    teamId: text('team_id'),
    /** The bucket the upload writes to (empty for the instance's storage). */
    bucketId: text('bucket_id').notNull().default(''),
    /** latest_version when the session was created; completing fails if someone published in between. */
    baseVersion: integer('base_version'),
    request: jsonb('request').$type<UploadRequest>().notNull(),
    pending: jsonb('pending').$type<UploadPending>().notNull(),
    status: text('status').$type<'open' | 'done'>().notNull().default('open'),
    result: jsonb('result').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('uploads_expires_idx').on(t.expiresAt)],
);

/** Settings administrators change in the web app (design phase 3, section 3); they win over environment variables. */
export const instanceSettings = pgTable('instance_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Cleanup policies (design phase 3, section 5) of a person (their personal artifacts), a team, or the instance
 * (`owner_id` empty; for people and teams without their own). A null rule is off.
 */
export const cleanupPolicies = pgTable(
  'cleanup_policies',
  {
    ownerKind: text('owner_kind').$type<'instance' | 'user' | 'team'>().notNull(),
    ownerId: text('owner_id').notNull(),
    keepVersions: integer('keep_versions'),
    versionDays: integer('version_days'),
    unusedDays: integer('unused_days'),
    updatedBy: text('updated_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerKind, t.ownerId] })],
);

/** A person's own settings for the web app: their color theme (null: the instance default). */
export const userPreferences = pgTable('user_preferences', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  theme: jsonb('theme').$type<{ preset: string } | { accent: string } | null>(),
  /** Whether the viewer draws heading navigation for the person's own artifacts. */
  toc: boolean('toc').notNull().default(true),
  /** The language version the person reads when an artifact has several; null follows the interface language. */
  contentLang: text('content_lang'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Custom domains (design "later", section 4): a domain serves one public artifact once its DNS proves control (a TXT
 * record with `token`) and points at the instance.
 */
export const customDomains = pgTable(
  'custom_domains',
  {
    domain: text('domain').notNull(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    status: text('status').$type<'pending' | 'active'>().notNull().default('pending'),
    lastError: text('last_error'),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    createdBy: text('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    // Anyone may claim a domain for their artifact; only one claim can be active (the one that proved control last).
    primaryKey({ columns: [t.domain, t.artifactId] }),
    uniqueIndex('custom_domains_active_idx').on(t.domain).where(sql`${t.status} = 'active'`),
    index('custom_domains_artifact_idx').on(t.artifactId),
  ],
);

/** A storage limit for one person or one team, set by an administrator. */
export const quotaOverrides = pgTable(
  'quota_overrides',
  {
    ownerKind: text('owner_kind').$type<'user' | 'team'>().notNull(),
    ownerId: text('owner_id').notNull(),
    storageMb: integer('storage_mb').notNull(),
    updatedBy: text('updated_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerKind, t.ownerId] })],
);

/** One-time tokens that let the content gateway set its cookie. Stored as sha256 of the token. */
export const contentBootstraps = pgTable(
  'content_bootstraps',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id').notNull(),
    version: integer('version'),
    userId: text('user_id').notNull(),
    path: text('path').notNull(),
    /** The artifact's access epoch when the token was issued; narrowing access in between invalidates the token. */
    accessEpoch: integer('access_epoch').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('content_bootstraps_expires_idx').on(t.expiresAt)],
);

/** Context for CLI sign-ins, shown on the confirmation page and the signed-in devices list. */
export const cliLogins = pgTable(
  'cli_logins',
  {
    /** sha256 of the device code. */
    id: text('id').primaryKey(),
    hostname: text('hostname').notNull(),
    clientVersion: text('client_version').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    userId: text('user_id'),
    sessionId: text('session_id'),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('cli_logins_session_idx').on(t.sessionId)],
);

export const signupRules = pgTable(
  'signup_rules',
  {
    kind: text('kind').$type<'email' | 'domain'>().notNull(),
    value: text('value').notNull(),
    createdBy: text('created_by'),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.value] })],
);
