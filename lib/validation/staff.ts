import { z } from "zod";
import { INVITE_TOKEN_REGEX } from "@/lib/staff/tokens";
import { ALL_STAFF_ROLES, isOrgWideRole } from "@/lib/staff/permissions";

export const staffRoleSchema = z.enum(ALL_STAFF_ROLES, {
  error: "Please select a valid staff role.",
});

const optionalPropertyIdSchema = z
  .union([z.uuid({ error: "Please select a valid property." }), z.literal(""), z.null(), z.undefined()])
  .transform((val) => (!val ? null : val));

export const createInvitationSchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.email({ error: "Please enter a valid email address." })),
    role: staffRoleSchema,
    propertyId: optionalPropertyIdSchema,
  })
  .superRefine((data, ctx) => {
    if (isOrgWideRole(data.role) && data.propertyId !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["propertyId"],
        message: "Organization-wide roles must not be bound to a property.",
      });
    }
    if (!isOrgWideRole(data.role) && data.propertyId === null) {
      ctx.addIssue({
        code: "custom",
        path: ["propertyId"],
        message: "Please select a property for this role.",
      });
    }
  });

export const updateMembershipRoleSchema = z.object({
  membershipId: z.uuid({ error: "Invalid staff membership identifier." }),
  role: staffRoleSchema,
});

export const toggleMembershipActiveSchema = z.object({
  membershipId: z.uuid({ error: "Invalid staff membership identifier." }),
  nextIsActive: z.enum(["true", "false"]).transform((v) => v === "true"),
});

export const revokeInvitationSchema = z.object({
  invitationId: z.uuid({ error: "Invalid invitation identifier." }),
});

export const acceptInvitationSchema = z.object({
  token: z
    .string()
    .trim()
    .regex(INVITE_TOKEN_REGEX, { error: "Invalid invitation link." }),
});
