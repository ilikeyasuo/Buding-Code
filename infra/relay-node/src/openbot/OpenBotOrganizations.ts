import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { OpenBotAuth, type OpenBotPrincipal } from "./OpenBotAuth.ts";
import {
  errorResponse,
  JsonRecordSchema,
  jsonResponse,
  readJsonBody,
  slugifyValue,
} from "./OpenBotJson.ts";
import {
  type OpenBotEdition,
  type OpenBotOrganizationRow,
  type OpenBotOrgRole,
  OpenBotStore,
} from "./OpenBotStore.ts";

const EditionSchema = Schema.Literals(["personal", "team", "enterprise"]);
const RoleSchema = Schema.Literals(["owner", "admin", "member", "viewer"]);

const CreateOrgBody = Schema.Struct({
  name: Schema.NonEmptyString,
  slug: Schema.optional(Schema.String),
  edition: Schema.optional(EditionSchema),
  seatLimit: Schema.optional(Schema.Number),
  quotas: Schema.optional(JsonRecordSchema),
  settings: Schema.optional(JsonRecordSchema),
});
const decodeCreateOrgBody = Schema.decodeUnknownEffect(CreateOrgBody);

const UpdateOrgBody = Schema.Struct({
  name: Schema.optional(Schema.NonEmptyString),
  edition: Schema.optional(EditionSchema),
  seatLimit: Schema.optional(Schema.Number),
  quotas: Schema.optional(JsonRecordSchema),
  settings: Schema.optional(JsonRecordSchema),
});
const decodeUpdateOrgBody = Schema.decodeUnknownEffect(UpdateOrgBody);

const AddMemberBody = Schema.Struct({
  userSub: Schema.NonEmptyString,
  email: Schema.optional(Schema.NullOr(Schema.String)),
  role: Schema.optional(RoleSchema),
});
const decodeAddMemberBody = Schema.decodeUnknownEffect(AddMemberBody);

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u;

function defaultSeatLimit(edition: OpenBotEdition): number {
  switch (edition) {
    case "personal":
      return 1;
    case "team":
      return 10;
    case "enterprise":
      return 100;
  }
}

function serializeOrg(
  org: OpenBotOrganizationRow,
  extra?: { readonly role?: OpenBotOrgRole; readonly memberCount?: number },
) {
  return {
    id: org.id,
    slug: org.slug,
    name: org.name,
    edition: org.edition,
    seatLimit: org.seatLimit,
    quotas: org.quotas,
    settings: org.settings,
    createdBy: org.createdBy,
    createdAt: org.createdAt,
    updatedAt: org.updatedAt,
    ...(extra?.role !== undefined ? { role: extra.role } : {}),
    ...(extra?.memberCount !== undefined ? { memberCount: extra.memberCount } : {}),
  };
}

export class OpenBotOrganizations extends Context.Service<
  OpenBotOrganizations,
  {
    readonly list: (
      principal: OpenBotPrincipal,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly create: (
      principal: OpenBotPrincipal,
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly update: (
      principal: OpenBotPrincipal,
      orgId: string,
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly listMembers: (
      principal: OpenBotPrincipal,
      orgId: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly addMember: (
      principal: OpenBotPrincipal,
      orgId: string,
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly removeMember: (
      principal: OpenBotPrincipal,
      orgId: string,
      targetUserSub: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
  }
>()("t3code-relay-node/openbot/OpenBotOrganizations") {}

export const make = Effect.gen(function* () {
  const store = yield* OpenBotStore;
  const random = yield* SecureRandom.SecureRandom;
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const requireRole = Effect.fn("OpenBotOrganizations.requireRole")(function* (
    orgId: string,
    userSub: string,
    allowedRoles: ReadonlyArray<OpenBotOrgRole>,
  ) {
    const org = yield* store.findOrganization(orgId);
    if (org === null) {
      return yield* Effect.fail(errorResponse(404, "org_not_found", "Organization not found."));
    }
    const member = yield* store.findOrgMember(orgId, userSub);
    if (member === null || !allowedRoles.includes(member.role)) {
      return yield* Effect.fail(
        errorResponse(403, "forbidden", "Insufficient organization permissions."),
      );
    }
    return { org, member };
  });

  const list = Effect.fn("OpenBotOrganizations.list")(function* (principal: OpenBotPrincipal) {
    const orgs = yield* store.listUserOrganizations(principal.userSub);
    return jsonResponse({
      organizations: orgs.map((org) =>
        serializeOrg(org, { role: org.role, memberCount: org.memberCount }),
      ),
    });
  });

  const create = Effect.fn("OpenBotOrganizations.create")(function* (
    principal: OpenBotPrincipal,
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const rawBody = yield* readJsonBody(request, 64 * 1024).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected JSON body.");
    }
    const parsed = yield* decodeCreateOrgBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_request", "Valid organization name is required.");
    }
    const name = parsed.value.name.trim();
    if (!name || name.length > 191) {
      return errorResponse(400, "invalid_name", "Organization name must be 1-191 characters.");
    }
    const edition: OpenBotEdition = parsed.value.edition ?? "personal";
    const slug = parsed.value.slug
      ? parsed.value.slug.trim().toLowerCase()
      : slugifyValue(name, "org");
    if (!SLUG_PATTERN.test(slug)) {
      return errorResponse(400, "invalid_slug", "Slug must be lowercase alphanumeric and hyphens.");
    }
    const seatLimit = parsed.value.seatLimit ?? defaultSeatLimit(edition);
    if (!Number.isInteger(seatLimit) || seatLimit < 1 || seatLimit > 100_000) {
      return errorResponse(400, "invalid_seat_limit", "seatLimit must be a positive integer.");
    }

    const existingSlug = yield* store.findOrganizationBySlug(slug);
    if (existingSlug !== null) {
      return errorResponse(409, "slug_taken", "An organization with this slug already exists.");
    }

    const now = yield* nowIso;
    const id = yield* random.uuidV4();
    const created = yield* store.createOrganization({
      org: {
        id,
        slug,
        name,
        edition,
        seatLimit,
        quotas: parsed.value.quotas ?? {},
        settings: parsed.value.settings ?? {},
        createdBy: principal.userSub,
        createdAt: now,
        updatedAt: now,
      },
      ownerMember: {
        orgId: id,
        userSub: principal.userSub,
        email: principal.email,
        role: "owner",
        createdAt: now,
      },
    });
    return jsonResponse(serializeOrg(created, { role: "owner", memberCount: 1 }), 201);
  });

  const update = Effect.fn("OpenBotOrganizations.update")(function* (
    principal: OpenBotPrincipal,
    orgId: string,
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const access = yield* requireRole(orgId, principal.userSub, ["owner", "admin"]).pipe(
      Effect.result,
    );
    if (access._tag === "Failure") return access.failure;

    const rawBody = yield* readJsonBody(request, 64 * 1024).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected JSON body.");
    }
    const parsed = yield* decodeUpdateOrgBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_request", "Invalid organization patch.");
    }

    const { org } = access.success;
    const nextName = parsed.value.name !== undefined ? parsed.value.name.trim() : org.name;
    if (!nextName || nextName.length > 191) {
      return errorResponse(400, "invalid_name", "Organization name must be 1-191 characters.");
    }
    const nextSeatLimit = parsed.value.seatLimit ?? org.seatLimit;
    if (!Number.isInteger(nextSeatLimit) || nextSeatLimit < 1 || nextSeatLimit > 100_000) {
      return errorResponse(400, "invalid_seat_limit", "seatLimit must be a positive integer.");
    }

    const now = yield* nowIso;
    const updated = yield* store.updateOrganization(orgId, {
      name: nextName,
      edition: parsed.value.edition ?? org.edition,
      seatLimit: nextSeatLimit,
      quotas: parsed.value.quotas ?? org.quotas,
      settings: parsed.value.settings ?? org.settings,
      updatedAt: now,
    });
    if (updated === null) {
      return errorResponse(404, "org_not_found", "Organization not found.");
    }
    return jsonResponse(serializeOrg(updated, { role: access.success.member.role }));
  });

  const listMembers = Effect.fn("OpenBotOrganizations.listMembers")(function* (
    principal: OpenBotPrincipal,
    orgId: string,
  ) {
    const access = yield* requireRole(orgId, principal.userSub, [
      "owner",
      "admin",
      "member",
      "viewer",
    ]).pipe(Effect.result);
    if (access._tag === "Failure") return access.failure;

    const members = yield* store.listOrgMembers(orgId);
    return jsonResponse({
      orgId,
      seatLimit: access.success.org.seatLimit,
      members,
    });
  });

  const addMember = Effect.fn("OpenBotOrganizations.addMember")(function* (
    principal: OpenBotPrincipal,
    orgId: string,
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const access = yield* requireRole(orgId, principal.userSub, ["owner", "admin"]).pipe(
      Effect.result,
    );
    if (access._tag === "Failure") return access.failure;

    const rawBody = yield* readJsonBody(request, 32 * 1024).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected JSON body.");
    }
    const parsed = yield* decodeAddMemberBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_request", "userSub is required.");
    }

    const role: OpenBotOrgRole = parsed.value.role ?? "member";
    if (role === "owner" && access.success.member.role !== "owner") {
      return errorResponse(403, "forbidden", "Only organization owners can assign owner role.");
    }
    const targetSub = parsed.value.userSub.trim();
    const existingTarget = yield* store.findOrgMember(orgId, targetSub);
    if (existingTarget?.role === "owner" && access.success.member.role !== "owner") {
      return errorResponse(403, "forbidden", "Admins cannot modify an organization owner.");
    }

    const now = yield* nowIso;
    const outcome = yield* store.addOrgMember({
      orgId,
      userSub: targetSub,
      email: parsed.value.email?.trim() ? parsed.value.email.trim().toLowerCase() : null,
      role,
      createdAt: now,
    });
    if (outcome._tag === "org_not_found") {
      return errorResponse(404, "org_not_found", "Organization not found.");
    }
    if (outcome._tag === "seat_limit_exceeded") {
      return errorResponse(
        409,
        "seat_limit_exceeded",
        `Organization seat limit (${outcome.seatLimit}) has been reached.`,
      );
    }
    return jsonResponse(outcome.member, existingTarget === null ? 201 : 200);
  });

  const removeMember = Effect.fn("OpenBotOrganizations.removeMember")(function* (
    principal: OpenBotPrincipal,
    orgId: string,
    targetUserSub: string,
  ) {
    const access = yield* requireRole(orgId, principal.userSub, ["owner", "admin"]).pipe(
      Effect.result,
    );
    if (access._tag === "Failure") return access.failure;

    const decodedTarget = decodeURIComponent(targetUserSub);
    const targetMember = yield* store.findOrgMember(orgId, decodedTarget);
    if (targetMember === null) {
      return errorResponse(404, "member_not_found", "Member not found.");
    }
    if (targetMember.role === "owner" && access.success.member.role !== "owner") {
      return errorResponse(403, "forbidden", "Admins cannot remove an organization owner.");
    }

    const outcome = yield* store.removeOrgMember(orgId, decodedTarget);
    if (outcome._tag === "not_found") {
      return errorResponse(404, "member_not_found", "Member not found.");
    }
    if (outcome._tag === "last_owner") {
      return errorResponse(
        409,
        "cannot_remove_last_owner",
        "Cannot remove the last owner of an organization.",
      );
    }
    return jsonResponse({ deleted: true });
  });

  return OpenBotOrganizations.of({
    list,
    create,
    update,
    listMembers,
    addMember,
    removeMember,
  });
});

export const layer = Layer.effect(OpenBotOrganizations, make);

export const layerRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* OpenBotAuth;
    const orgs = yield* OpenBotOrganizations;
    yield* router.add(
      "GET",
      "/v1/openbot/orgs",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) => orgs.list(principal)),
          Effect.catch(Effect.succeed),
        );
      }),
    );
    yield* router.add(
      "POST",
      "/v1/openbot/orgs",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) => orgs.create(principal, request)),
          Effect.catch(Effect.succeed),
        );
      }),
    );
    yield* router.add(
      "PATCH",
      "/v1/openbot/orgs/:orgId",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const params = yield* HttpRouter.params;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) => orgs.update(principal, params.orgId ?? "", request)),
          Effect.catch(Effect.succeed),
        );
      }),
    );
    yield* router.add(
      "GET",
      "/v1/openbot/orgs/:orgId/members",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const params = yield* HttpRouter.params;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) => orgs.listMembers(principal, params.orgId ?? "")),
          Effect.catch(Effect.succeed),
        );
      }),
    );
    yield* router.add(
      "POST",
      "/v1/openbot/orgs/:orgId/members",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const params = yield* HttpRouter.params;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) => orgs.addMember(principal, params.orgId ?? "", request)),
          Effect.catch(Effect.succeed),
        );
      }),
    );
    yield* router.add(
      "DELETE",
      "/v1/openbot/orgs/:orgId/members/:userSub",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const params = yield* HttpRouter.params;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) =>
            orgs.removeMember(principal, params.orgId ?? "", params.userSub ?? ""),
          ),
          Effect.catch(Effect.succeed),
        );
      }),
    );
  }),
);
