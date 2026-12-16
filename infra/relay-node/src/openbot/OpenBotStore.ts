import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { asJsonRecord, encodeJson, type JsonRecord } from "./OpenBotJson.ts";

export type OpenBotEdition = "personal" | "team" | "enterprise";
export type OpenBotOrgRole = "owner" | "admin" | "member" | "viewer";
export type OpenBotReviewStatus = "pending" | "approved" | "rejected";
export type OpenBotSiteVisibility = "public" | "org" | "private";

export interface OpenBotOrganizationRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly edition: OpenBotEdition;
  readonly seatLimit: number;
  readonly quotas: JsonRecord;
  readonly settings: JsonRecord;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OpenBotOrgMemberRow {
  readonly orgId: string;
  readonly userSub: string;
  readonly email: string | null;
  readonly role: OpenBotOrgRole;
  readonly createdAt: string;
}

export interface OpenBotUserOrganization extends OpenBotOrganizationRow {
  readonly role: OpenBotOrgRole;
  readonly memberCount: number;
}

export interface OpenBotAuthChallengeRow {
  readonly id: string;
  readonly email: string;
  readonly codeHash: string;
  readonly expiresAt: string;
  readonly attempts: number;
  readonly createdAt: string;
}

export interface OpenBotAuthSessionRow {
  readonly tokenHash: string;
  readonly userSub: string;
  readonly email: string | null;
  readonly orgId: string | null;
  readonly expiresAt: string;
  readonly createdAt: string;
}

export interface OpenBotMarketplaceAgentRow {
  readonly id: string;
  readonly ownerSub: string;
  readonly orgId: string | null;
  readonly sourceAgentId: string | null;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly category: string | null;
  readonly creatorName: string;
  readonly creatorAvatarUrl: string | null;
  readonly version: number;
  readonly versionId: string;
  readonly status: OpenBotReviewStatus;
  readonly rejectionNote: string | null;
  readonly installs: number;
  readonly featured: boolean;
  readonly verified: boolean;
  readonly avatarSeed: string;
  readonly avatarHue: number | null;
  readonly avatarBase64: string | null;
  readonly avatarMimeType: string | null;
  readonly profile: JsonRecord;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OpenBotAgentTemplateRow {
  readonly id: string;
  readonly ownerSub: string;
  readonly orgId: string | null;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly avatarSeed: string;
  readonly avatarHue: number | null;
  readonly avatarBase64: string | null;
  readonly avatarMimeType: string | null;
  readonly profile: JsonRecord;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OpenBotMarketplaceSkillRow {
  readonly id: string;
  readonly slug: string;
  readonly ownerSub: string;
  readonly orgId: string | null;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly creatorName: string;
  readonly creatorAvatarUrl: string | null;
  readonly version: number;
  readonly latestVersionId: string;
  readonly status: OpenBotReviewStatus;
  readonly rejectionNote: string | null;
  readonly installs: number;
  readonly featured: boolean;
  readonly verified: boolean;
  readonly iconBase64: string | null;
  readonly iconMimeType: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OpenBotSkillVersionRow {
  readonly id: string;
  readonly skillId: string;
  readonly version: number;
  readonly changelog: string | null;
  readonly contentBase64: string;
  readonly sha256: string;
  readonly createdAt: string;
}

export interface OpenBotPluginRow {
  readonly id: string;
  readonly slug: string;
  readonly ownerSub: string;
  readonly orgId: string | null;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly version: string;
  readonly manifest: JsonRecord;
  readonly packageUrl: string | null;
  readonly installs: number;
  readonly featured: boolean;
  readonly verified: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OpenBotHostedSiteRow {
  readonly id: string;
  readonly slug: string;
  readonly ownerSub: string;
  readonly orgId: string | null;
  readonly botId: string | null;
  readonly title: string;
  readonly description: string;
  readonly visibility: OpenBotSiteVisibility;
  readonly files: JsonRecord;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OpenBotWebhookRouteRow {
  readonly routeToken: string;
  readonly ownerSub: string;
  readonly orgId: string | null;
  readonly environmentId: string;
  readonly provider: string;
  readonly targetUrl: string | null;
  readonly targetPath: string;
  readonly active: boolean;
  readonly deliveryCount: number;
  readonly lastDeliveredAt: string | null;
  readonly lastStatus: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type AddOrgMemberResult =
  | { readonly _tag: "ok"; readonly member: OpenBotOrgMemberRow }
  | { readonly _tag: "org_not_found" }
  | { readonly _tag: "seat_limit_exceeded"; readonly seatLimit: number };

export type RemoveOrgMemberResult =
  | { readonly _tag: "deleted" }
  | { readonly _tag: "not_found" }
  | { readonly _tag: "last_owner" };

export class OpenBotStore extends Context.Service<
  OpenBotStore,
  {
    readonly createAuthChallenge: (row: OpenBotAuthChallengeRow) => Effect.Effect<void>;
    readonly findAuthChallenge: (id: string) => Effect.Effect<OpenBotAuthChallengeRow | null>;
    readonly incrementAuthChallengeAttempts: (id: string) => Effect.Effect<void>;
    readonly deleteAuthChallenge: (id: string) => Effect.Effect<void>;
    readonly createAuthSession: (row: OpenBotAuthSessionRow) => Effect.Effect<void>;
    readonly findAuthSession: (tokenHash: string) => Effect.Effect<OpenBotAuthSessionRow | null>;
    readonly deleteAuthSession: (tokenHash: string) => Effect.Effect<void>;

    readonly listUserOrganizations: (
      userSub: string,
    ) => Effect.Effect<ReadonlyArray<OpenBotUserOrganization>>;
    readonly findOrganization: (orgId: string) => Effect.Effect<OpenBotOrganizationRow | null>;
    readonly findOrganizationBySlug: (slug: string) => Effect.Effect<OpenBotOrganizationRow | null>;
    readonly createOrganization: (input: {
      readonly org: OpenBotOrganizationRow;
      readonly ownerMember: OpenBotOrgMemberRow;
    }) => Effect.Effect<OpenBotOrganizationRow>;
    readonly updateOrganization: (
      orgId: string,
      patch: {
        readonly name: string;
        readonly edition: OpenBotEdition;
        readonly seatLimit: number;
        readonly quotas: JsonRecord;
        readonly settings: JsonRecord;
        readonly updatedAt: string;
      },
    ) => Effect.Effect<OpenBotOrganizationRow | null>;
    readonly findOrgMember: (
      orgId: string,
      userSub: string,
    ) => Effect.Effect<OpenBotOrgMemberRow | null>;
    readonly listOrgMembers: (orgId: string) => Effect.Effect<ReadonlyArray<OpenBotOrgMemberRow>>;
    readonly addOrgMember: (member: OpenBotOrgMemberRow) => Effect.Effect<AddOrgMemberResult>;
    readonly removeOrgMember: (
      orgId: string,
      userSub: string,
    ) => Effect.Effect<RemoveOrgMemberResult>;

    readonly listMarketplaceAgents: () => Effect.Effect<ReadonlyArray<OpenBotMarketplaceAgentRow>>;
    readonly findMarketplaceAgent: (id: string) => Effect.Effect<OpenBotMarketplaceAgentRow | null>;
    readonly findMarketplaceAgentBySource: (
      idOrSource: string,
    ) => Effect.Effect<OpenBotMarketplaceAgentRow | null>;
    readonly upsertMarketplaceAgent: (row: OpenBotMarketplaceAgentRow) => Effect.Effect<void>;
    readonly incrementMarketplaceAgentInstalls: (id: string) => Effect.Effect<boolean>;

    readonly listAgentTemplatesByOwner: (
      ownerSub: string,
    ) => Effect.Effect<ReadonlyArray<OpenBotAgentTemplateRow>>;
    readonly findAgentTemplate: (id: string) => Effect.Effect<OpenBotAgentTemplateRow | null>;
    readonly upsertAgentTemplate: (row: OpenBotAgentTemplateRow) => Effect.Effect<void>;
    readonly deleteAgentTemplate: (id: string) => Effect.Effect<boolean>;

    readonly listMarketplaceSkills: () => Effect.Effect<ReadonlyArray<OpenBotMarketplaceSkillRow>>;
    readonly findMarketplaceSkill: (id: string) => Effect.Effect<OpenBotMarketplaceSkillRow | null>;
    readonly findMarketplaceSkillBySlug: (
      slug: string,
      orgId: string | null,
    ) => Effect.Effect<OpenBotMarketplaceSkillRow | null>;
    readonly upsertMarketplaceSkill: (input: {
      readonly skill: OpenBotMarketplaceSkillRow;
      readonly version: OpenBotSkillVersionRow;
    }) => Effect.Effect<void>;
    readonly findSkillVersion: (
      skillId: string,
      versionId: string,
    ) => Effect.Effect<OpenBotSkillVersionRow | null>;
    readonly incrementMarketplaceSkillInstalls: (id: string) => Effect.Effect<boolean>;

    readonly listPlugins: () => Effect.Effect<ReadonlyArray<OpenBotPluginRow>>;
    readonly findPlugin: (id: string) => Effect.Effect<OpenBotPluginRow | null>;
    readonly upsertPlugin: (row: OpenBotPluginRow) => Effect.Effect<void>;
    readonly incrementPluginInstalls: (id: string) => Effect.Effect<number | null>;
    readonly deletePlugin: (id: string) => Effect.Effect<boolean>;

    readonly listHostedSites: () => Effect.Effect<ReadonlyArray<OpenBotHostedSiteRow>>;
    readonly findHostedSiteBySlug: (slug: string) => Effect.Effect<OpenBotHostedSiteRow | null>;
    readonly upsertHostedSite: (row: OpenBotHostedSiteRow) => Effect.Effect<void>;
    readonly deleteHostedSiteBySlug: (slug: string) => Effect.Effect<boolean>;

    readonly listWebhookRoutes: () => Effect.Effect<ReadonlyArray<OpenBotWebhookRouteRow>>;
    readonly findWebhookRoute: (routeToken: string) => Effect.Effect<OpenBotWebhookRouteRow | null>;
    readonly insertWebhookRoute: (row: OpenBotWebhookRouteRow) => Effect.Effect<void>;
    readonly deleteWebhookRoute: (routeToken: string) => Effect.Effect<boolean>;
    readonly recordWebhookDelivery: (input: {
      readonly routeToken: string;
      readonly deliveredAt: string;
      readonly status: number;
    }) => Effect.Effect<void>;
  }
>()("t3code-relay-node/openbot/OpenBotStore") {}

function toEdition(value: string): OpenBotEdition {
  return value === "team" || value === "enterprise" ? value : "personal";
}

function toRole(value: string): OpenBotOrgRole {
  return value === "owner" || value === "admin" || value === "viewer" ? value : "member";
}

function toStatus(value: string): OpenBotReviewStatus {
  return value === "pending" || value === "rejected" ? value : "approved";
}

function toVisibility(value: string): OpenBotSiteVisibility {
  return value === "org" || value === "private" ? value : "public";
}

interface OrgDbRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly edition: string;
  readonly seat_limit: number;
  readonly quota_json: unknown;
  readonly settings_json: unknown;
  readonly created_by: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface UserOrgDbRow extends OrgDbRow {
  readonly role: string;
  readonly member_count: number | string;
}

interface OrgMemberDbRow {
  readonly org_id: string;
  readonly user_sub: string;
  readonly email: string | null;
  readonly role: string;
  readonly created_at: string;
}

interface AuthChallengeDbRow {
  readonly id: string;
  readonly email: string;
  readonly code_hash: string;
  readonly expires_at: string;
  readonly attempts: number;
  readonly created_at: string;
}

interface AuthSessionDbRow {
  readonly token_hash: string;
  readonly user_sub: string;
  readonly email: string | null;
  readonly org_id: string | null;
  readonly expires_at: string;
  readonly created_at: string;
}

interface AgentDbRow {
  readonly id: string;
  readonly owner_sub: string;
  readonly org_id: string | null;
  readonly source_agent_id: string | null;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly category: string | null;
  readonly creator_name: string;
  readonly creator_avatar_url: string | null;
  readonly version: number;
  readonly version_id: string;
  readonly status: string;
  readonly rejection_note: string | null;
  readonly installs: number;
  readonly featured: boolean;
  readonly verified: boolean;
  readonly avatar_seed: string;
  readonly avatar_hue: number | null;
  readonly avatar_base64: string | null;
  readonly avatar_mime_type: string | null;
  readonly profile_json: unknown;
  readonly created_at: string;
  readonly updated_at: string;
}

interface TemplateDbRow {
  readonly id: string;
  readonly owner_sub: string;
  readonly org_id: string | null;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly avatar_seed: string;
  readonly avatar_hue: number | null;
  readonly avatar_base64: string | null;
  readonly avatar_mime_type: string | null;
  readonly profile_json: unknown;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SkillDbRow {
  readonly id: string;
  readonly slug: string;
  readonly owner_sub: string;
  readonly org_id: string | null;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly creator_name: string;
  readonly creator_avatar_url: string | null;
  readonly version: number;
  readonly latest_version_id: string;
  readonly status: string;
  readonly rejection_note: string | null;
  readonly installs: number;
  readonly featured: boolean;
  readonly verified: boolean;
  readonly icon_base64: string | null;
  readonly icon_mime_type: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SkillVersionDbRow {
  readonly id: string;
  readonly skill_id: string;
  readonly version: number;
  readonly changelog: string | null;
  readonly content_base64: string;
  readonly sha256: string;
  readonly created_at: string;
}

interface PluginDbRow {
  readonly id: string;
  readonly slug: string;
  readonly owner_sub: string;
  readonly org_id: string | null;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly version: string;
  readonly manifest_json: unknown;
  readonly package_url: string | null;
  readonly installs: number;
  readonly featured: boolean;
  readonly verified: boolean;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SiteDbRow {
  readonly id: string;
  readonly slug: string;
  readonly owner_sub: string;
  readonly org_id: string | null;
  readonly bot_id: string | null;
  readonly title: string;
  readonly description: string;
  readonly visibility: string;
  readonly files_json: unknown;
  readonly created_at: string;
  readonly updated_at: string;
}

interface WebhookDbRow {
  readonly route_token: string;
  readonly owner_sub: string;
  readonly org_id: string | null;
  readonly environment_id: string;
  readonly provider: string;
  readonly target_url: string | null;
  readonly target_path: string;
  readonly active: boolean;
  readonly delivery_count: number;
  readonly last_delivered_at: string | null;
  readonly last_status: number | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const mapOrg = (row: OrgDbRow): OpenBotOrganizationRow => ({
  id: row.id,
  slug: row.slug,
  name: row.name,
  edition: toEdition(row.edition),
  seatLimit: Number(row.seat_limit),
  quotas: asJsonRecord(row.quota_json),
  settings: asJsonRecord(row.settings_json),
  createdBy: row.created_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapOrgMember = (row: OrgMemberDbRow): OpenBotOrgMemberRow => ({
  orgId: row.org_id,
  userSub: row.user_sub,
  email: row.email,
  role: toRole(row.role),
  createdAt: row.created_at,
});

const mapChallenge = (row: AuthChallengeDbRow): OpenBotAuthChallengeRow => ({
  id: row.id,
  email: row.email,
  codeHash: row.code_hash,
  expiresAt: row.expires_at,
  attempts: Number(row.attempts),
  createdAt: row.created_at,
});

const mapSession = (row: AuthSessionDbRow): OpenBotAuthSessionRow => ({
  tokenHash: row.token_hash,
  userSub: row.user_sub,
  email: row.email,
  orgId: row.org_id,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
});

const mapAgent = (row: AgentDbRow): OpenBotMarketplaceAgentRow => ({
  id: row.id,
  ownerSub: row.owner_sub,
  orgId: row.org_id,
  sourceAgentId: row.source_agent_id,
  name: row.name,
  title: row.title,
  description: row.description,
  category: row.category,
  creatorName: row.creator_name,
  creatorAvatarUrl: row.creator_avatar_url,
  version: Number(row.version),
  versionId: row.version_id,
  status: toStatus(row.status),
  rejectionNote: row.rejection_note,
  installs: Number(row.installs),
  featured: Boolean(row.featured),
  verified: Boolean(row.verified),
  avatarSeed: row.avatar_seed,
  avatarHue: row.avatar_hue === null ? null : Number(row.avatar_hue),
  avatarBase64: row.avatar_base64,
  avatarMimeType: row.avatar_mime_type,
  profile: asJsonRecord(row.profile_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapTemplate = (row: TemplateDbRow): OpenBotAgentTemplateRow => ({
  id: row.id,
  ownerSub: row.owner_sub,
  orgId: row.org_id,
  name: row.name,
  title: row.title,
  description: row.description,
  avatarSeed: row.avatar_seed,
  avatarHue: row.avatar_hue === null ? null : Number(row.avatar_hue),
  avatarBase64: row.avatar_base64,
  avatarMimeType: row.avatar_mime_type,
  profile: asJsonRecord(row.profile_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapSkill = (row: SkillDbRow): OpenBotMarketplaceSkillRow => ({
  id: row.id,
  slug: row.slug,
  ownerSub: row.owner_sub,
  orgId: row.org_id,
  name: row.name,
  description: row.description,
  category: row.category,
  creatorName: row.creator_name,
  creatorAvatarUrl: row.creator_avatar_url,
  version: Number(row.version),
  latestVersionId: row.latest_version_id,
  status: toStatus(row.status),
  rejectionNote: row.rejection_note,
  installs: Number(row.installs),
  featured: Boolean(row.featured),
  verified: Boolean(row.verified),
  iconBase64: row.icon_base64,
  iconMimeType: row.icon_mime_type,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapSkillVersion = (row: SkillVersionDbRow): OpenBotSkillVersionRow => ({
  id: row.id,
  skillId: row.skill_id,
  version: Number(row.version),
  changelog: row.changelog,
  contentBase64: row.content_base64,
  sha256: row.sha256,
  createdAt: row.created_at,
});

const mapPlugin = (row: PluginDbRow): OpenBotPluginRow => ({
  id: row.id,
  slug: row.slug,
  ownerSub: row.owner_sub,
  orgId: row.org_id,
  name: row.name,
  description: row.description,
  category: row.category,
  version: row.version,
  manifest: asJsonRecord(row.manifest_json),
  packageUrl: row.package_url,
  installs: Number(row.installs),
  featured: Boolean(row.featured),
  verified: Boolean(row.verified),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapSite = (row: SiteDbRow): OpenBotHostedSiteRow => ({
  id: row.id,
  slug: row.slug,
  ownerSub: row.owner_sub,
  orgId: row.org_id,
  botId: row.bot_id,
  title: row.title,
  description: row.description,
  visibility: toVisibility(row.visibility),
  files: asJsonRecord(row.files_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapWebhook = (row: WebhookDbRow): OpenBotWebhookRouteRow => ({
  routeToken: row.route_token,
  ownerSub: row.owner_sub,
  orgId: row.org_id,
  environmentId: row.environment_id,
  provider: row.provider,
  targetUrl: row.target_url,
  targetPath: row.target_path,
  active: Boolean(row.active),
  deliveryCount: Number(row.delivery_count),
  lastDeliveredAt: row.last_delivered_at,
  lastStatus: row.last_status === null ? null : Number(row.last_status),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const layerPg = Layer.effect(
  OpenBotStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    return OpenBotStore.of({
      createAuthChallenge: Effect.fn("OpenBotStore.pg.createAuthChallenge")((row) =>
        sql`INSERT INTO openbot_auth_challenges (id, email, code_hash, expires_at, attempts, created_at)
            VALUES (${row.id}, ${row.email}, ${row.codeHash}, ${row.expiresAt}, ${row.attempts}, ${row.createdAt})`.pipe(
          Effect.asVoid,
          Effect.orDie,
        ),
      ),
      findAuthChallenge: Effect.fn("OpenBotStore.pg.findAuthChallenge")((id) =>
        sql<AuthChallengeDbRow>`SELECT * FROM openbot_auth_challenges WHERE id = ${id} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapChallenge(rows[0]))),
          Effect.orDie,
        ),
      ),
      incrementAuthChallengeAttempts: Effect.fn("OpenBotStore.pg.incrementAuthChallengeAttempts")(
        (id) =>
          sql`UPDATE openbot_auth_challenges SET attempts = attempts + 1 WHERE id = ${id}`.pipe(
            Effect.asVoid,
            Effect.orDie,
          ),
      ),
      deleteAuthChallenge: Effect.fn("OpenBotStore.pg.deleteAuthChallenge")((id) =>
        sql`DELETE FROM openbot_auth_challenges WHERE id = ${id}`.pipe(Effect.asVoid, Effect.orDie),
      ),
      createAuthSession: Effect.fn("OpenBotStore.pg.createAuthSession")((row) =>
        sql`INSERT INTO openbot_auth_sessions (token_hash, user_sub, email, org_id, expires_at, created_at)
            VALUES (${row.tokenHash}, ${row.userSub}, ${row.email}, ${row.orgId}, ${row.expiresAt}, ${row.createdAt})`.pipe(
          Effect.asVoid,
          Effect.orDie,
        ),
      ),
      findAuthSession: Effect.fn("OpenBotStore.pg.findAuthSession")((tokenHash) =>
        sql<AuthSessionDbRow>`SELECT * FROM openbot_auth_sessions WHERE token_hash = ${tokenHash} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapSession(rows[0]))),
          Effect.orDie,
        ),
      ),
      deleteAuthSession: Effect.fn("OpenBotStore.pg.deleteAuthSession")((tokenHash) =>
        sql`DELETE FROM openbot_auth_sessions WHERE token_hash = ${tokenHash}`.pipe(
          Effect.asVoid,
          Effect.orDie,
        ),
      ),

      listUserOrganizations: Effect.fn("OpenBotStore.pg.listUserOrganizations")((userSub) =>
        sql<UserOrgDbRow>`SELECT o.*, m.role,
              (SELECT COUNT(*)::int FROM openbot_org_members mc WHERE mc.org_id = o.id) AS member_count
            FROM openbot_organizations o
            INNER JOIN openbot_org_members m ON m.org_id = o.id
            WHERE m.user_sub = ${userSub}
            ORDER BY o.created_at ASC, o.id ASC`.pipe(
          Effect.map((rows) =>
            rows.map((row) => ({
              ...mapOrg(row),
              role: toRole(row.role),
              memberCount: Number(row.member_count),
            })),
          ),
          Effect.orDie,
        ),
      ),
      findOrganization: Effect.fn("OpenBotStore.pg.findOrganization")((orgId) =>
        sql<OrgDbRow>`SELECT * FROM openbot_organizations WHERE id = ${orgId} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapOrg(rows[0]))),
          Effect.orDie,
        ),
      ),
      findOrganizationBySlug: Effect.fn("OpenBotStore.pg.findOrganizationBySlug")((slug) =>
        sql<OrgDbRow>`SELECT * FROM openbot_organizations WHERE slug = ${slug} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapOrg(rows[0]))),
          Effect.orDie,
        ),
      ),
      createOrganization: Effect.fn("OpenBotStore.pg.createOrganization")((input) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              const { org, ownerMember } = input;
              yield* sql`INSERT INTO openbot_organizations
                (id, slug, name, edition, seat_limit, quota_json, settings_json, created_by, created_at, updated_at)
                VALUES (
                  ${org.id}, ${org.slug}, ${org.name}, ${org.edition}, ${org.seatLimit},
                  ${encodeJson(org.quotas)}::jsonb, ${encodeJson(org.settings)}::jsonb,
                  ${org.createdBy}, ${org.createdAt}, ${org.updatedAt}
                )`;
              yield* sql`INSERT INTO openbot_org_members (org_id, user_sub, email, role, created_at)
                VALUES (${ownerMember.orgId}, ${ownerMember.userSub}, ${ownerMember.email}, ${ownerMember.role}, ${ownerMember.createdAt})`;
              return org;
            }),
          )
          .pipe(Effect.orDie),
      ),
      updateOrganization: Effect.fn("OpenBotStore.pg.updateOrganization")((orgId, patch) =>
        sql<OrgDbRow>`UPDATE openbot_organizations
            SET name = ${patch.name},
                edition = ${patch.edition},
                seat_limit = ${patch.seatLimit},
                quota_json = ${encodeJson(patch.quotas)}::jsonb,
                settings_json = ${encodeJson(patch.settings)}::jsonb,
                updated_at = ${patch.updatedAt}
            WHERE id = ${orgId}
            RETURNING *`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapOrg(rows[0]))),
          Effect.orDie,
        ),
      ),
      findOrgMember: Effect.fn("OpenBotStore.pg.findOrgMember")((orgId, userSub) =>
        sql<OrgMemberDbRow>`SELECT * FROM openbot_org_members WHERE org_id = ${orgId} AND user_sub = ${userSub} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapOrgMember(rows[0]))),
          Effect.orDie,
        ),
      ),
      listOrgMembers: Effect.fn("OpenBotStore.pg.listOrgMembers")((orgId) =>
        sql<OrgMemberDbRow>`SELECT * FROM openbot_org_members WHERE org_id = ${orgId} ORDER BY created_at ASC, user_sub ASC`.pipe(
          Effect.map((rows) => rows.map(mapOrgMember)),
          Effect.orDie,
        ),
      ),
      addOrgMember: Effect.fn("OpenBotStore.pg.addOrgMember")((member) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              const orgRows = yield* sql<{
                readonly seat_limit: number;
              }>`SELECT seat_limit FROM openbot_organizations WHERE id = ${member.orgId} FOR UPDATE`;
              const orgRow = orgRows[0];
              if (orgRow === undefined) return { _tag: "org_not_found" } as const;
              const existing = yield* sql<OrgMemberDbRow>`SELECT * FROM openbot_org_members
                WHERE org_id = ${member.orgId} AND user_sub = ${member.userSub} LIMIT 1`;
              if (existing[0] !== undefined) {
                const updated = yield* sql<OrgMemberDbRow>`UPDATE openbot_org_members
                  SET role = ${member.role}, email = COALESCE(${member.email}, email)
                  WHERE org_id = ${member.orgId} AND user_sub = ${member.userSub}
                  RETURNING *`;
                return {
                  _tag: "ok",
                  member: updated[0] ? mapOrgMember(updated[0]) : member,
                } as const;
              }
              const countRows = yield* sql<{
                readonly count: number | string;
              }>`SELECT COUNT(*)::int AS count FROM openbot_org_members WHERE org_id = ${member.orgId}`;
              const currentCount = Number(countRows[0]?.count ?? 0);
              const seatLimit = Number(orgRow.seat_limit);
              if (currentCount >= seatLimit) {
                return { _tag: "seat_limit_exceeded", seatLimit } as const;
              }
              yield* sql`INSERT INTO openbot_org_members (org_id, user_sub, email, role, created_at)
                VALUES (${member.orgId}, ${member.userSub}, ${member.email}, ${member.role}, ${member.createdAt})`;
              return { _tag: "ok", member } as const;
            }),
          )
          .pipe(Effect.orDie),
      ),
      removeOrgMember: Effect.fn("OpenBotStore.pg.removeOrgMember")((orgId, userSub) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              const rows = yield* sql<OrgMemberDbRow>`SELECT * FROM openbot_org_members
                WHERE org_id = ${orgId} FOR UPDATE`;
              const target = rows.find((row) => row.user_sub === userSub);
              if (target === undefined) return { _tag: "not_found" } as const;
              if (target.role === "owner") {
                const ownerCount = rows.filter((row) => row.role === "owner").length;
                if (ownerCount <= 1) return { _tag: "last_owner" } as const;
              }
              yield* sql`DELETE FROM openbot_org_members WHERE org_id = ${orgId} AND user_sub = ${userSub}`;
              return { _tag: "deleted" } as const;
            }),
          )
          .pipe(Effect.orDie),
      ),

      listMarketplaceAgents: Effect.fn("OpenBotStore.pg.listMarketplaceAgents")(() =>
        sql<AgentDbRow>`SELECT * FROM openbot_marketplace_agents ORDER BY updated_at DESC, id ASC`.pipe(
          Effect.map((rows) => rows.map(mapAgent)),
          Effect.orDie,
        ),
      ),
      findMarketplaceAgent: Effect.fn("OpenBotStore.pg.findMarketplaceAgent")((id) =>
        sql<AgentDbRow>`SELECT * FROM openbot_marketplace_agents WHERE id = ${id} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapAgent(rows[0]))),
          Effect.orDie,
        ),
      ),
      findMarketplaceAgentBySource: Effect.fn("OpenBotStore.pg.findMarketplaceAgentBySource")(
        (idOrSource) =>
          sql<AgentDbRow>`SELECT * FROM openbot_marketplace_agents
            WHERE id = ${idOrSource} OR source_agent_id = ${idOrSource}
            ORDER BY CASE WHEN id = ${idOrSource} THEN 0 ELSE 1 END, updated_at DESC
            LIMIT 1`.pipe(
            Effect.map((rows) => (rows[0] === undefined ? null : mapAgent(rows[0]))),
            Effect.orDie,
          ),
      ),
      upsertMarketplaceAgent: Effect.fn("OpenBotStore.pg.upsertMarketplaceAgent")((row) =>
        sql`INSERT INTO openbot_marketplace_agents (
              id, owner_sub, org_id, source_agent_id, name, title, description, category,
              creator_name, creator_avatar_url, version, version_id, status, rejection_note,
              installs, featured, verified, avatar_seed, avatar_hue, avatar_base64, avatar_mime_type,
              profile_json, created_at, updated_at
            ) VALUES (
              ${row.id}, ${row.ownerSub}, ${row.orgId}, ${row.sourceAgentId}, ${row.name}, ${row.title},
              ${row.description}, ${row.category}, ${row.creatorName}, ${row.creatorAvatarUrl},
              ${row.version}, ${row.versionId}, ${row.status}, ${row.rejectionNote},
              ${row.installs}, ${row.featured}, ${row.verified}, ${row.avatarSeed}, ${row.avatarHue},
              ${row.avatarBase64}, ${row.avatarMimeType}, ${encodeJson(row.profile)}::jsonb,
              ${row.createdAt}, ${row.updatedAt}
            )
            ON CONFLICT (id) DO UPDATE SET
              name = EXCLUDED.name,
              title = EXCLUDED.title,
              description = EXCLUDED.description,
              category = EXCLUDED.category,
              creator_name = EXCLUDED.creator_name,
              creator_avatar_url = EXCLUDED.creator_avatar_url,
              version = EXCLUDED.version,
              version_id = EXCLUDED.version_id,
              status = EXCLUDED.status,
              rejection_note = EXCLUDED.rejection_note,
              avatar_seed = EXCLUDED.avatar_seed,
              avatar_hue = EXCLUDED.avatar_hue,
              avatar_base64 = EXCLUDED.avatar_base64,
              avatar_mime_type = EXCLUDED.avatar_mime_type,
              profile_json = EXCLUDED.profile_json,
              updated_at = EXCLUDED.updated_at`.pipe(Effect.asVoid, Effect.orDie),
      ),
      incrementMarketplaceAgentInstalls: Effect.fn(
        "OpenBotStore.pg.incrementMarketplaceAgentInstalls",
      )((id) =>
        sql<{
          readonly id: string;
        }>`UPDATE openbot_marketplace_agents SET installs = installs + 1 WHERE id = ${id} RETURNING id`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orDie,
        ),
      ),

      listAgentTemplatesByOwner: Effect.fn("OpenBotStore.pg.listAgentTemplatesByOwner")(
        (ownerSub) =>
          sql<TemplateDbRow>`SELECT * FROM openbot_agent_templates WHERE owner_sub = ${ownerSub} ORDER BY updated_at DESC`.pipe(
            Effect.map((rows) => rows.map(mapTemplate)),
            Effect.orDie,
          ),
      ),
      findAgentTemplate: Effect.fn("OpenBotStore.pg.findAgentTemplate")((id) =>
        sql<TemplateDbRow>`SELECT * FROM openbot_agent_templates WHERE id = ${id} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapTemplate(rows[0]))),
          Effect.orDie,
        ),
      ),
      upsertAgentTemplate: Effect.fn("OpenBotStore.pg.upsertAgentTemplate")((row) =>
        sql`INSERT INTO openbot_agent_templates (
              id, owner_sub, org_id, name, title, description, avatar_seed, avatar_hue,
              avatar_base64, avatar_mime_type, profile_json, created_at, updated_at
            ) VALUES (
              ${row.id}, ${row.ownerSub}, ${row.orgId}, ${row.name}, ${row.title}, ${row.description},
              ${row.avatarSeed}, ${row.avatarHue}, ${row.avatarBase64}, ${row.avatarMimeType},
              ${encodeJson(row.profile)}::jsonb, ${row.createdAt}, ${row.updatedAt}
            )
            ON CONFLICT (id) DO UPDATE SET
              name = EXCLUDED.name,
              title = EXCLUDED.title,
              description = EXCLUDED.description,
              avatar_seed = EXCLUDED.avatar_seed,
              avatar_hue = EXCLUDED.avatar_hue,
              avatar_base64 = EXCLUDED.avatar_base64,
              avatar_mime_type = EXCLUDED.avatar_mime_type,
              profile_json = EXCLUDED.profile_json,
              updated_at = EXCLUDED.updated_at`.pipe(Effect.asVoid, Effect.orDie),
      ),
      deleteAgentTemplate: Effect.fn("OpenBotStore.pg.deleteAgentTemplate")((id) =>
        sql<{
          readonly id: string;
        }>`DELETE FROM openbot_agent_templates WHERE id = ${id} RETURNING id`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orDie,
        ),
      ),

      listMarketplaceSkills: Effect.fn("OpenBotStore.pg.listMarketplaceSkills")(() =>
        sql<SkillDbRow>`SELECT * FROM openbot_marketplace_skills ORDER BY updated_at DESC, id ASC`.pipe(
          Effect.map((rows) => rows.map(mapSkill)),
          Effect.orDie,
        ),
      ),
      findMarketplaceSkill: Effect.fn("OpenBotStore.pg.findMarketplaceSkill")((id) =>
        sql<SkillDbRow>`SELECT * FROM openbot_marketplace_skills WHERE id = ${id} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapSkill(rows[0]))),
          Effect.orDie,
        ),
      ),
      findMarketplaceSkillBySlug: Effect.fn("OpenBotStore.pg.findMarketplaceSkillBySlug")(
        (slug, orgId) =>
          (orgId === null
            ? sql<SkillDbRow>`SELECT * FROM openbot_marketplace_skills
                WHERE slug = ${slug} AND org_id IS NULL
                ORDER BY updated_at DESC LIMIT 1`
            : sql<SkillDbRow>`SELECT * FROM openbot_marketplace_skills
                WHERE slug = ${slug} AND (org_id = ${orgId} OR org_id IS NULL)
                ORDER BY CASE WHEN org_id = ${orgId} THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`
          ).pipe(
            Effect.map((rows) => (rows[0] === undefined ? null : mapSkill(rows[0]))),
            Effect.orDie,
          ),
      ),
      upsertMarketplaceSkill: Effect.fn("OpenBotStore.pg.upsertMarketplaceSkill")((input) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              const { skill, version } = input;
              yield* sql`INSERT INTO openbot_marketplace_skills (
                  id, slug, owner_sub, org_id, name, description, category, creator_name,
                  creator_avatar_url, version, latest_version_id, status, rejection_note,
                  installs, featured, verified, icon_base64, icon_mime_type, created_at, updated_at
                ) VALUES (
                  ${skill.id}, ${skill.slug}, ${skill.ownerSub}, ${skill.orgId}, ${skill.name},
                  ${skill.description}, ${skill.category}, ${skill.creatorName}, ${skill.creatorAvatarUrl},
                  ${skill.version}, ${skill.latestVersionId}, ${skill.status}, ${skill.rejectionNote},
                  ${skill.installs}, ${skill.featured}, ${skill.verified}, ${skill.iconBase64},
                  ${skill.iconMimeType}, ${skill.createdAt}, ${skill.updatedAt}
                )
                ON CONFLICT (id) DO UPDATE SET
                  slug = EXCLUDED.slug,
                  name = EXCLUDED.name,
                  description = EXCLUDED.description,
                  category = EXCLUDED.category,
                  creator_name = EXCLUDED.creator_name,
                  creator_avatar_url = EXCLUDED.creator_avatar_url,
                  version = EXCLUDED.version,
                  latest_version_id = EXCLUDED.latest_version_id,
                  status = EXCLUDED.status,
                  rejection_note = EXCLUDED.rejection_note,
                  icon_base64 = EXCLUDED.icon_base64,
                  icon_mime_type = EXCLUDED.icon_mime_type,
                  updated_at = EXCLUDED.updated_at`;
              yield* sql`INSERT INTO openbot_skill_versions (
                  id, skill_id, version, changelog, content_base64, sha256, created_at
                ) VALUES (
                  ${version.id}, ${version.skillId}, ${version.version}, ${version.changelog},
                  ${version.contentBase64}, ${version.sha256}, ${version.createdAt}
                )`;
            }),
          )
          .pipe(Effect.orDie),
      ),
      findSkillVersion: Effect.fn("OpenBotStore.pg.findSkillVersion")((skillId, versionId) =>
        sql<SkillVersionDbRow>`SELECT * FROM openbot_skill_versions
          WHERE skill_id = ${skillId} AND id = ${versionId} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapSkillVersion(rows[0]))),
          Effect.orDie,
        ),
      ),
      incrementMarketplaceSkillInstalls: Effect.fn(
        "OpenBotStore.pg.incrementMarketplaceSkillInstalls",
      )((id) =>
        sql<{
          readonly id: string;
        }>`UPDATE openbot_marketplace_skills SET installs = installs + 1 WHERE id = ${id} RETURNING id`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orDie,
        ),
      ),

      listPlugins: Effect.fn("OpenBotStore.pg.listPlugins")(() =>
        sql<PluginDbRow>`SELECT * FROM openbot_plugins ORDER BY updated_at DESC, id ASC`.pipe(
          Effect.map((rows) => rows.map(mapPlugin)),
          Effect.orDie,
        ),
      ),
      findPlugin: Effect.fn("OpenBotStore.pg.findPlugin")((id) =>
        sql<PluginDbRow>`SELECT * FROM openbot_plugins WHERE id = ${id} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapPlugin(rows[0]))),
          Effect.orDie,
        ),
      ),
      upsertPlugin: Effect.fn("OpenBotStore.pg.upsertPlugin")((row) =>
        sql`INSERT INTO openbot_plugins (
              id, slug, owner_sub, org_id, name, description, category, version,
              manifest_json, package_url, installs, featured, verified, created_at, updated_at
            ) VALUES (
              ${row.id}, ${row.slug}, ${row.ownerSub}, ${row.orgId}, ${row.name}, ${row.description},
              ${row.category}, ${row.version}, ${encodeJson(row.manifest)}::jsonb, ${row.packageUrl},
              ${row.installs}, ${row.featured}, ${row.verified}, ${row.createdAt}, ${row.updatedAt}
            )
            ON CONFLICT (id) DO UPDATE SET
              slug = EXCLUDED.slug,
              name = EXCLUDED.name,
              description = EXCLUDED.description,
              category = EXCLUDED.category,
              version = EXCLUDED.version,
              manifest_json = EXCLUDED.manifest_json,
              package_url = EXCLUDED.package_url,
              featured = EXCLUDED.featured,
              verified = EXCLUDED.verified,
              updated_at = EXCLUDED.updated_at`.pipe(Effect.asVoid, Effect.orDie),
      ),
      incrementPluginInstalls: Effect.fn("OpenBotStore.pg.incrementPluginInstalls")((id) =>
        sql<{
          readonly installs: number;
        }>`UPDATE openbot_plugins SET installs = installs + 1 WHERE id = ${id} RETURNING installs`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : Number(rows[0].installs))),
          Effect.orDie,
        ),
      ),
      deletePlugin: Effect.fn("OpenBotStore.pg.deletePlugin")((id) =>
        sql<{
          readonly id: string;
        }>`DELETE FROM openbot_plugins WHERE id = ${id} RETURNING id`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orDie,
        ),
      ),

      listHostedSites: Effect.fn("OpenBotStore.pg.listHostedSites")(() =>
        sql<SiteDbRow>`SELECT * FROM openbot_hosted_sites ORDER BY updated_at DESC, slug ASC`.pipe(
          Effect.map((rows) => rows.map(mapSite)),
          Effect.orDie,
        ),
      ),
      findHostedSiteBySlug: Effect.fn("OpenBotStore.pg.findHostedSiteBySlug")((slug) =>
        sql<SiteDbRow>`SELECT * FROM openbot_hosted_sites WHERE slug = ${slug} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapSite(rows[0]))),
          Effect.orDie,
        ),
      ),
      upsertHostedSite: Effect.fn("OpenBotStore.pg.upsertHostedSite")((row) =>
        sql`INSERT INTO openbot_hosted_sites (
              id, slug, owner_sub, org_id, bot_id, title, description, visibility,
              files_json, created_at, updated_at
            ) VALUES (
              ${row.id}, ${row.slug}, ${row.ownerSub}, ${row.orgId}, ${row.botId}, ${row.title},
              ${row.description}, ${row.visibility}, ${encodeJson(row.files)}::jsonb,
              ${row.createdAt}, ${row.updatedAt}
            )
            ON CONFLICT (slug) DO UPDATE SET
              org_id = EXCLUDED.org_id,
              bot_id = EXCLUDED.bot_id,
              title = EXCLUDED.title,
              description = EXCLUDED.description,
              visibility = EXCLUDED.visibility,
              files_json = EXCLUDED.files_json,
              updated_at = EXCLUDED.updated_at`.pipe(Effect.asVoid, Effect.orDie),
      ),
      deleteHostedSiteBySlug: Effect.fn("OpenBotStore.pg.deleteHostedSiteBySlug")((slug) =>
        sql<{
          readonly slug: string;
        }>`DELETE FROM openbot_hosted_sites WHERE slug = ${slug} RETURNING slug`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orDie,
        ),
      ),

      listWebhookRoutes: Effect.fn("OpenBotStore.pg.listWebhookRoutes")(() =>
        sql<WebhookDbRow>`SELECT * FROM openbot_webhook_routes ORDER BY created_at DESC`.pipe(
          Effect.map((rows) => rows.map(mapWebhook)),
          Effect.orDie,
        ),
      ),
      findWebhookRoute: Effect.fn("OpenBotStore.pg.findWebhookRoute")((routeToken) =>
        sql<WebhookDbRow>`SELECT * FROM openbot_webhook_routes WHERE route_token = ${routeToken} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapWebhook(rows[0]))),
          Effect.orDie,
        ),
      ),
      insertWebhookRoute: Effect.fn("OpenBotStore.pg.insertWebhookRoute")((row) =>
        sql`INSERT INTO openbot_webhook_routes (
              route_token, owner_sub, org_id, environment_id, provider, target_url, target_path,
              active, delivery_count, last_delivered_at, last_status, created_at, updated_at
            ) VALUES (
              ${row.routeToken}, ${row.ownerSub}, ${row.orgId}, ${row.environmentId}, ${row.provider},
              ${row.targetUrl}, ${row.targetPath}, ${row.active}, ${row.deliveryCount},
              ${row.lastDeliveredAt}, ${row.lastStatus}, ${row.createdAt}, ${row.updatedAt}
            )`.pipe(Effect.asVoid, Effect.orDie),
      ),
      deleteWebhookRoute: Effect.fn("OpenBotStore.pg.deleteWebhookRoute")((routeToken) =>
        sql<{
          readonly route_token: string;
        }>`DELETE FROM openbot_webhook_routes WHERE route_token = ${routeToken} RETURNING route_token`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orDie,
        ),
      ),
      recordWebhookDelivery: Effect.fn("OpenBotStore.pg.recordWebhookDelivery")((input) =>
        sql`UPDATE openbot_webhook_routes
            SET delivery_count = delivery_count + 1,
                last_delivered_at = ${input.deliveredAt},
                last_status = ${input.status},
                updated_at = ${input.deliveredAt}
            WHERE route_token = ${input.routeToken}`.pipe(Effect.asVoid, Effect.orDie),
      ),
    });
  }),
);

/** In-memory store with identical semantics to Postgres, used by hermetic test suites. */
export const layerMemory = Layer.sync(OpenBotStore, () => {
  const challenges = new Map<string, OpenBotAuthChallengeRow>();
  const sessions = new Map<string, OpenBotAuthSessionRow>();
  const organizations = new Map<string, OpenBotOrganizationRow>();
  const orgMembers = new Map<string, OpenBotOrgMemberRow>();
  const agents = new Map<string, OpenBotMarketplaceAgentRow>();
  const templates = new Map<string, OpenBotAgentTemplateRow>();
  const skills = new Map<string, OpenBotMarketplaceSkillRow>();
  const skillVersions = new Map<string, OpenBotSkillVersionRow>();
  const plugins = new Map<string, OpenBotPluginRow>();
  const sites = new Map<string, OpenBotHostedSiteRow>();
  const webhooks = new Map<string, OpenBotWebhookRouteRow>();

  const memberKey = (orgId: string, userSub: string) => `${orgId}\0${userSub}`;

  return OpenBotStore.of({
    createAuthChallenge: Effect.fn("OpenBotStore.memory.createAuthChallenge")((row) =>
      Effect.sync(() => void challenges.set(row.id, row)),
    ),
    findAuthChallenge: Effect.fn("OpenBotStore.memory.findAuthChallenge")((id) =>
      Effect.sync(() => challenges.get(id) ?? null),
    ),
    incrementAuthChallengeAttempts: Effect.fn("OpenBotStore.memory.incrementAuthChallengeAttempts")(
      (id) =>
        Effect.sync(() => {
          const row = challenges.get(id);
          if (row) challenges.set(id, { ...row, attempts: row.attempts + 1 });
        }),
    ),
    deleteAuthChallenge: Effect.fn("OpenBotStore.memory.deleteAuthChallenge")((id) =>
      Effect.sync(() => void challenges.delete(id)),
    ),
    createAuthSession: Effect.fn("OpenBotStore.memory.createAuthSession")((row) =>
      Effect.sync(() => void sessions.set(row.tokenHash, row)),
    ),
    findAuthSession: Effect.fn("OpenBotStore.memory.findAuthSession")((tokenHash) =>
      Effect.sync(() => sessions.get(tokenHash) ?? null),
    ),
    deleteAuthSession: Effect.fn("OpenBotStore.memory.deleteAuthSession")((tokenHash) =>
      Effect.sync(() => void sessions.delete(tokenHash)),
    ),

    listUserOrganizations: Effect.fn("OpenBotStore.memory.listUserOrganizations")((userSub) =>
      Effect.sync(() => {
        const result: Array<OpenBotUserOrganization> = [];
        for (const member of orgMembers.values()) {
          if (member.userSub !== userSub) continue;
          const org = organizations.get(member.orgId);
          if (!org) continue;
          let memberCount = 0;
          for (const candidate of orgMembers.values()) {
            if (candidate.orgId === org.id) memberCount += 1;
          }
          result.push({ ...org, role: member.role, memberCount });
        }
        return result.toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
      }),
    ),
    findOrganization: Effect.fn("OpenBotStore.memory.findOrganization")((orgId) =>
      Effect.sync(() => organizations.get(orgId) ?? null),
    ),
    findOrganizationBySlug: Effect.fn("OpenBotStore.memory.findOrganizationBySlug")((slug) =>
      Effect.sync(
        () => [...organizations.values()].find((candidate) => candidate.slug === slug) ?? null,
      ),
    ),
    createOrganization: Effect.fn("OpenBotStore.memory.createOrganization")(
      ({ org, ownerMember }) =>
        Effect.sync(() => {
          organizations.set(org.id, org);
          orgMembers.set(memberKey(ownerMember.orgId, ownerMember.userSub), ownerMember);
          return org;
        }),
    ),
    updateOrganization: Effect.fn("OpenBotStore.memory.updateOrganization")((orgId, patch) =>
      Effect.sync(() => {
        const current = organizations.get(orgId);
        if (!current) return null;
        const updated: OpenBotOrganizationRow = { ...current, ...patch };
        organizations.set(orgId, updated);
        return updated;
      }),
    ),
    findOrgMember: Effect.fn("OpenBotStore.memory.findOrgMember")((orgId, userSub) =>
      Effect.sync(() => orgMembers.get(memberKey(orgId, userSub)) ?? null),
    ),
    listOrgMembers: Effect.fn("OpenBotStore.memory.listOrgMembers")((orgId) =>
      Effect.sync(() =>
        [...orgMembers.values()]
          .filter((member) => member.orgId === orgId)
          .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt)),
      ),
    ),
    addOrgMember: Effect.fn("OpenBotStore.memory.addOrgMember")((member) =>
      Effect.sync((): AddOrgMemberResult => {
        const org = organizations.get(member.orgId);
        if (!org) return { _tag: "org_not_found" };
        const key = memberKey(member.orgId, member.userSub);
        const existing = orgMembers.get(key);
        if (existing) {
          const updated: OpenBotOrgMemberRow = {
            ...existing,
            role: member.role,
            email: member.email ?? existing.email,
          };
          orgMembers.set(key, updated);
          return { _tag: "ok", member: updated };
        }
        let currentCount = 0;
        for (const candidate of orgMembers.values()) {
          if (candidate.orgId === member.orgId) currentCount += 1;
        }
        if (currentCount >= org.seatLimit) {
          return { _tag: "seat_limit_exceeded", seatLimit: org.seatLimit };
        }
        orgMembers.set(key, member);
        return { _tag: "ok", member };
      }),
    ),
    removeOrgMember: Effect.fn("OpenBotStore.memory.removeOrgMember")((orgId, userSub) =>
      Effect.sync((): RemoveOrgMemberResult => {
        const key = memberKey(orgId, userSub);
        const target = orgMembers.get(key);
        if (!target) return { _tag: "not_found" };
        if (target.role === "owner") {
          let ownerCount = 0;
          for (const candidate of orgMembers.values()) {
            if (candidate.orgId === orgId && candidate.role === "owner") ownerCount += 1;
          }
          if (ownerCount <= 1) return { _tag: "last_owner" };
        }
        orgMembers.delete(key);
        return { _tag: "deleted" };
      }),
    ),

    listMarketplaceAgents: Effect.fn("OpenBotStore.memory.listMarketplaceAgents")(() =>
      Effect.sync(() =>
        [...agents.values()].toSorted((left, right) =>
          right.updatedAt.localeCompare(left.updatedAt),
        ),
      ),
    ),
    findMarketplaceAgent: Effect.fn("OpenBotStore.memory.findMarketplaceAgent")((id) =>
      Effect.sync(() => agents.get(id) ?? null),
    ),
    findMarketplaceAgentBySource: Effect.fn("OpenBotStore.memory.findMarketplaceAgentBySource")(
      (idOrSource) =>
        Effect.sync(() => {
          const direct = agents.get(idOrSource);
          if (direct) return direct;
          return (
            [...agents.values()].find((candidate) => candidate.sourceAgentId === idOrSource) ?? null
          );
        }),
    ),
    upsertMarketplaceAgent: Effect.fn("OpenBotStore.memory.upsertMarketplaceAgent")((row) =>
      Effect.sync(() => void agents.set(row.id, row)),
    ),
    incrementMarketplaceAgentInstalls: Effect.fn(
      "OpenBotStore.memory.incrementMarketplaceAgentInstalls",
    )((id) =>
      Effect.sync(() => {
        const row = agents.get(id);
        if (!row) return false;
        agents.set(id, { ...row, installs: row.installs + 1 });
        return true;
      }),
    ),

    listAgentTemplatesByOwner: Effect.fn("OpenBotStore.memory.listAgentTemplatesByOwner")(
      (ownerSub) =>
        Effect.sync(() =>
          [...templates.values()]
            .filter((row) => row.ownerSub === ownerSub)
            .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
        ),
    ),
    findAgentTemplate: Effect.fn("OpenBotStore.memory.findAgentTemplate")((id) =>
      Effect.sync(() => templates.get(id) ?? null),
    ),
    upsertAgentTemplate: Effect.fn("OpenBotStore.memory.upsertAgentTemplate")((row) =>
      Effect.sync(() => void templates.set(row.id, row)),
    ),
    deleteAgentTemplate: Effect.fn("OpenBotStore.memory.deleteAgentTemplate")((id) =>
      Effect.sync(() => templates.delete(id)),
    ),

    listMarketplaceSkills: Effect.fn("OpenBotStore.memory.listMarketplaceSkills")(() =>
      Effect.sync(() =>
        [...skills.values()].toSorted((left, right) =>
          right.updatedAt.localeCompare(left.updatedAt),
        ),
      ),
    ),
    findMarketplaceSkill: Effect.fn("OpenBotStore.memory.findMarketplaceSkill")((id) =>
      Effect.sync(() => skills.get(id) ?? null),
    ),
    findMarketplaceSkillBySlug: Effect.fn("OpenBotStore.memory.findMarketplaceSkillBySlug")(
      (slug, orgId) =>
        Effect.sync(() => {
          const candidates = [...skills.values()].filter(
            (row) =>
              row.slug === slug && (row.orgId === null || (orgId !== null && row.orgId === orgId)),
          );
          const orgMatch =
            orgId !== null ? candidates.find((row) => row.orgId === orgId) : undefined;
          return orgMatch ?? candidates[0] ?? null;
        }),
    ),
    upsertMarketplaceSkill: Effect.fn("OpenBotStore.memory.upsertMarketplaceSkill")(
      ({ skill, version }) =>
        Effect.sync(() => {
          skills.set(skill.id, skill);
          skillVersions.set(`${version.skillId}\0${version.id}`, version);
        }),
    ),
    findSkillVersion: Effect.fn("OpenBotStore.memory.findSkillVersion")((skillId, versionId) =>
      Effect.sync(() => skillVersions.get(`${skillId}\0${versionId}`) ?? null),
    ),
    incrementMarketplaceSkillInstalls: Effect.fn(
      "OpenBotStore.memory.incrementMarketplaceSkillInstalls",
    )((id) =>
      Effect.sync(() => {
        const row = skills.get(id);
        if (!row) return false;
        skills.set(id, { ...row, installs: row.installs + 1 });
        return true;
      }),
    ),

    listPlugins: Effect.fn("OpenBotStore.memory.listPlugins")(() =>
      Effect.sync(() =>
        [...plugins.values()].toSorted((left, right) =>
          right.updatedAt.localeCompare(left.updatedAt),
        ),
      ),
    ),
    findPlugin: Effect.fn("OpenBotStore.memory.findPlugin")((id) =>
      Effect.sync(() => plugins.get(id) ?? null),
    ),
    upsertPlugin: Effect.fn("OpenBotStore.memory.upsertPlugin")((row) =>
      Effect.sync(() => void plugins.set(row.id, row)),
    ),
    incrementPluginInstalls: Effect.fn("OpenBotStore.memory.incrementPluginInstalls")((id) =>
      Effect.sync(() => {
        const row = plugins.get(id);
        if (!row) return null;
        const installs = row.installs + 1;
        plugins.set(id, { ...row, installs });
        return installs;
      }),
    ),
    deletePlugin: Effect.fn("OpenBotStore.memory.deletePlugin")((id) =>
      Effect.sync(() => plugins.delete(id)),
    ),

    listHostedSites: Effect.fn("OpenBotStore.memory.listHostedSites")(() =>
      Effect.sync(() =>
        [...sites.values()].toSorted((left, right) =>
          right.updatedAt.localeCompare(left.updatedAt),
        ),
      ),
    ),
    findHostedSiteBySlug: Effect.fn("OpenBotStore.memory.findHostedSiteBySlug")((slug) =>
      Effect.sync(() => sites.get(slug) ?? null),
    ),
    upsertHostedSite: Effect.fn("OpenBotStore.memory.upsertHostedSite")((row) =>
      Effect.sync(() => void sites.set(row.slug, row)),
    ),
    deleteHostedSiteBySlug: Effect.fn("OpenBotStore.memory.deleteHostedSiteBySlug")((slug) =>
      Effect.sync(() => sites.delete(slug)),
    ),

    listWebhookRoutes: Effect.fn("OpenBotStore.memory.listWebhookRoutes")(() =>
      Effect.sync(() =>
        [...webhooks.values()].toSorted((left, right) =>
          right.createdAt.localeCompare(left.createdAt),
        ),
      ),
    ),
    findWebhookRoute: Effect.fn("OpenBotStore.memory.findWebhookRoute")((routeToken) =>
      Effect.sync(() => webhooks.get(routeToken) ?? null),
    ),
    insertWebhookRoute: Effect.fn("OpenBotStore.memory.insertWebhookRoute")((row) =>
      Effect.sync(() => void webhooks.set(row.routeToken, row)),
    ),
    deleteWebhookRoute: Effect.fn("OpenBotStore.memory.deleteWebhookRoute")((routeToken) =>
      Effect.sync(() => webhooks.delete(routeToken)),
    ),
    recordWebhookDelivery: Effect.fn("OpenBotStore.memory.recordWebhookDelivery")(
      ({ routeToken, deliveredAt, status }) =>
        Effect.sync(() => {
          const row = webhooks.get(routeToken);
          if (!row) return;
          webhooks.set(routeToken, {
            ...row,
            deliveryCount: row.deliveryCount + 1,
            lastDeliveredAt: deliveredAt,
            lastStatus: status,
            updatedAt: deliveredAt,
          });
        }),
    ),
  });
});
