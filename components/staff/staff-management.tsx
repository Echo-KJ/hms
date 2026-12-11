"use client";

import { useActionState, useState } from "react";
import {
  createInvitationAction,
  revokeInvitationAction,
  toggleMemberActiveAction,
  updateMemberRoleAction,
  type StaffActionState,
} from "@/app/staff/actions";
import type { StaffRole } from "@/lib/auth/membership";
import {
  isOrgWideRole,
  STAFF_ROLE_LABELS,
} from "@/lib/staff/permissions";
import { toFieldErrors, type FieldErrors } from "@/lib/validation/auth";
import { createInvitationSchema } from "@/lib/validation/staff";

export interface AssignablePropertyOption {
  id: string;
  name: string;
  code: string;
}

export interface StaffMemberRowView {
  membershipId: string;
  userId: string;
  fullName: string;
  email: string;
  role: StaffRole;
  propertyLabel: string;
  isActive: boolean;
  isSelf: boolean;
  editableRoles: StaffRole[];
  canToggleActive: boolean;
  createdAtDisplay: string;
}

export interface PendingInviteRowView {
  id: string;
  email: string;
  role: StaffRole;
  propertyLabel: string;
  invitedByLabel: string;
  expiresAtDisplay: string;
  createdAtDisplay: string;
  isExpired: boolean;
  canRevoke: boolean;
}

interface StaffManagementProps {
  orgName: string;
  actorRole: StaffRole;
  displayTimezone: string;
  invitableRoles: StaffRole[];
  assignableProperties: AssignablePropertyOption[];
  members: StaffMemberRowView[];
  invitations: PendingInviteRowView[];
}

const initialActionState: StaffActionState = { status: "idle" };

function RoleBadge({ role }: { role: StaffRole }) {
  return (
    <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 font-mono text-xs font-medium text-slate-800">
      {STAFF_ROLE_LABELS[role]}
    </span>
  );
}

function CopyLinkButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="shrink-0 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800"
    >
      {copied ? "Copied!" : "Copy link"}
    </button>
  );
}

function MemberRoleControl({ member }: { member: StaffMemberRowView }) {
  const [state, formAction, isPending] = useActionState(
    updateMemberRoleAction,
    initialActionState
  );
  const [selectedRole, setSelectedRole] = useState<StaffRole>(member.role);

  if (member.isSelf || member.editableRoles.length === 0) {
    return (
      <div className="space-y-1">
        <RoleBadge role={member.role} />
        <p className="text-[11px] text-slate-500">
          {member.isSelf
            ? "Cannot demote or change your own role"
            : member.role === "owner"
              ? "Only an owner can manage owners"
              : "Role locked for your access"}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <form action={formAction} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="membershipId" value={member.membershipId} />
        <label className="sr-only" htmlFor={`role-${member.membershipId}`}>
          Role for {member.email}
        </label>
        <select
          id={`role-${member.membershipId}`}
          name="role"
          value={selectedRole}
          onChange={(e) => setSelectedRole(e.target.value as StaffRole)}
          disabled={isPending}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none disabled:opacity-60"
        >
          {member.editableRoles.map((role) => (
            <option key={role} value={role}>
              {STAFF_ROLE_LABELS[role]}
            </option>
          ))}
        </select>
        <button
          type="submit"
          disabled={isPending || selectedRole === member.role}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isPending ? "Saving..." : "Update"}
        </button>
      </form>
      {state.status === "error" && state.message ? (
        <p role="alert" className="text-xs text-red-600">
          {state.message}
        </p>
      ) : null}
      {state.status === "success" && state.message ? (
        <p role="status" className="text-xs text-emerald-700">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}

function MemberStatusControl({ member }: { member: StaffMemberRowView }) {
  const [state, formAction, isPending] = useActionState(
    toggleMemberActiveAction,
    initialActionState
  );

  return (
    <div className="space-y-1.5">
      <form action={formAction}>
        <input type="hidden" name="membershipId" value={member.membershipId} />
        <input
          type="hidden"
          name="nextIsActive"
          value={member.isActive ? "false" : "true"}
        />
        <button
          type="submit"
          disabled={isPending || member.isSelf || !member.canToggleActive}
          title={
            member.isSelf
              ? "You cannot deactivate your own membership"
              : !member.canToggleActive
                ? "Insufficient permission"
                : undefined
          }
          className={
            member.isActive
              ? "rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400"
              : "rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400"
          }
        >
          {isPending
            ? "Updating..."
            : member.isActive
              ? "Deactivate"
              : "Reactivate"}
        </button>
      </form>
      {member.isSelf ? (
        <p className="text-[11px] text-slate-500">Cannot deactivate yourself</p>
      ) : null}
      {state.status === "error" && state.message ? (
        <p role="alert" className="text-xs text-red-600">
          {state.message}
        </p>
      ) : null}
      {state.status === "success" && state.message ? (
        <p role="status" className="text-xs text-emerald-700">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}

function RevokeInviteButton({ invite }: { invite: PendingInviteRowView }) {
  const [state, formAction, isPending] = useActionState(
    revokeInvitationAction,
    initialActionState
  );

  return (
    <div className="space-y-1">
      <form action={formAction}>
        <input type="hidden" name="invitationId" value={invite.id} />
        <button
          type="submit"
          disabled={isPending || !invite.canRevoke}
          title={
            invite.canRevoke
              ? "Revoke invitation"
              : "Only an owner can revoke an owner invitation"
          }
          className="rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400"
        >
          {isPending ? "Revoking..." : "Revoke"}
        </button>
      </form>
      {state.status === "error" && state.message ? (
        <p role="alert" className="text-xs text-red-600">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}

export function StaffManagement({
  orgName,
  actorRole,
  displayTimezone,
  invitableRoles,
  assignableProperties,
  members,
  invitations,
}: StaffManagementProps) {
  const defaultRole: StaffRole = invitableRoles.includes("front_desk")
    ? "front_desk"
    : invitableRoles[0] ?? "front_desk";

  const [inviteState, inviteAction, isInviting] = useActionState(
    createInvitationAction,
    initialActionState
  );
  const [selectedRole, setSelectedRole] = useState<StaffRole>(defaultRole);
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>(
    assignableProperties[0]?.id ?? ""
  );
  const [clientErrors, setClientErrors] = useState<FieldErrors>({});

  const requiresProperty = !isOrgWideRole(selectedRole);
  const fieldErrors =
    Object.keys(clientErrors).length > 0
      ? clientErrors
      : inviteState.fieldErrors ?? {};

  function handleInviteSubmit(e: React.FormEvent<HTMLFormElement>) {
    const fd = new FormData(e.currentTarget);
    const parsed = createInvitationSchema.safeParse({
      email: fd.get("email"),
      role: fd.get("role"),
      propertyId: requiresProperty ? fd.get("propertyId") ?? "" : "",
    });
    if (!parsed.success) {
      e.preventDefault();
      setClientErrors(toFieldErrors(parsed.error));
      return;
    }
    setClientErrors({});
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Invite staff member
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Generate a single-use invite link valid for 7 days for{" "}
              <span className="font-medium text-slate-900">{orgName}</span>.
            </p>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
            Your role: {STAFF_ROLE_LABELS[actorRole]}
          </span>
        </div>

        <form
          action={inviteAction}
          onSubmit={handleInviteSubmit}
          className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
          noValidate
        >
          <div className="sm:col-span-2 lg:col-span-1">
            <label
              htmlFor="invite-email"
              className="block text-xs font-medium text-slate-700"
            >
              Staff email
            </label>
            <input
              id="invite-email"
              name="email"
              type="email"
              placeholder="teammate@hotel.in"
              required
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
            />
            {fieldErrors.email?.[0] ? (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.email[0]}</p>
            ) : null}
          </div>

          <div>
            <label
              htmlFor="invite-role"
              className="block text-xs font-medium text-slate-700"
            >
              Role
            </label>
            <select
              id="invite-role"
              name="role"
              value={selectedRole}
              onChange={(e) => {
                setSelectedRole(e.target.value as StaffRole);
                setClientErrors({});
              }}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
            >
              {invitableRoles.map((role) => (
                <option key={role} value={role}>
                  {STAFF_ROLE_LABELS[role]}
                </option>
              ))}
            </select>
            {fieldErrors.role?.[0] ? (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.role[0]}</p>
            ) : null}
          </div>

          <div>
            <label
              htmlFor="invite-property"
              className="block text-xs font-medium text-slate-700"
            >
              Property scope
            </label>
            {requiresProperty ? (
              <>
                <select
                  id="invite-property"
                  name="propertyId"
                  value={selectedPropertyId}
                  onChange={(e) => setSelectedPropertyId(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
                >
                  {assignableProperties.length === 0 ? (
                    <option value="">No assignable property</option>
                  ) : null}
                  {assignableProperties.map((prop) => (
                    <option key={prop.id} value={prop.id}>
                      {prop.name} ({prop.code})
                    </option>
                  ))}
                </select>
                {fieldErrors.propertyId?.[0] ? (
                  <p className="mt-1 text-xs text-red-600">
                    {fieldErrors.propertyId[0]}
                  </p>
                ) : null}
              </>
            ) : (
              <>
                <input type="hidden" name="propertyId" value="" />
                <div
                  id="invite-property"
                  className="mt-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600"
                >
                  Organization-wide (all properties)
                </div>
              </>
            )}
          </div>

          <div className="flex items-end">
            <button
              type="submit"
              disabled={isInviting || invitableRoles.length === 0}
              className="w-full rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isInviting ? "Creating link..." : "Create invite link"}
            </button>
          </div>
        </form>

        {inviteState.status === "error" && inviteState.message ? (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
          >
            {inviteState.message}
          </div>
        ) : null}

        {inviteState.status === "success" && inviteState.inviteLink ? (
          <div
            role="status"
            className="mt-4 space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4"
          >
            <p className="text-sm font-medium text-emerald-900">
              {inviteState.message}
            </p>
            <p className="text-xs text-emerald-800">
              For <span className="font-medium">{inviteState.invitedEmail}</span> (
              {inviteState.invitedRole
                ? STAFF_ROLE_LABELS[inviteState.invitedRole]
                : ""}
              ) &middot; Expires in 7 days
            </p>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                type="text"
                readOnly
                value={inviteState.inviteLink}
                aria-label="One-time invitation URL"
                onFocus={(e) => e.currentTarget.select()}
                className="w-full rounded-lg border border-emerald-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:outline-none"
              />
              <CopyLinkButton text={inviteState.inviteLink} />
            </div>
          </div>
        ) : null}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Team members ({members.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Only staff within your role and property scope are visible. Dates shown in{" "}
              <span className="font-mono">{displayTimezone}</span>.
            </p>
          </div>
        </div>

        {members.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-200 p-6 text-center text-sm text-slate-500">
            No staff members found in your scope yet.
          </div>
        ) : (
          <>
            <div className="mt-4 hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-medium uppercase tracking-wider text-slate-500">
                    <th className="py-3 pr-4">Member</th>
                    <th className="py-3 pr-4">Scope</th>
                    <th className="py-3 pr-4">Role</th>
                    <th className="py-3 pr-4">Status</th>
                    <th className="py-3 pr-4">Added</th>
                    <th className="py-3 text-right">Access</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {members.map((member) => (
                    <tr key={member.membershipId} className="align-top">
                      <td className="py-3.5 pr-4">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-slate-900">
                            {member.fullName}
                          </span>
                          {member.isSelf ? (
                            <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-white">
                              You
                            </span>
                          ) : null}
                        </div>
                        <p className="text-xs text-slate-500">{member.email}</p>
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-700">
                        {member.propertyLabel}
                      </td>
                      <td className="py-3.5 pr-4">
                        <MemberRoleControl
                          key={`${member.membershipId}-${member.role}`}
                          member={member}
                        />
                      </td>
                      <td className="py-3.5 pr-4">
                        <span
                          className={
                            member.isActive
                              ? "inline-flex rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700"
                              : "inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600"
                          }
                        >
                          {member.isActive ? "Active" : "Inactive"}
                        </span>
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-600">
                        {member.createdAtDisplay}
                      </td>
                      <td className="py-3.5 text-right">
                        <MemberStatusControl member={member} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-4 space-y-3 md:hidden">
              {members.map((member) => (
                <div
                  key={member.membershipId}
                  className="space-y-3 rounded-xl border border-slate-200 p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-slate-900">
                          {member.fullName}
                        </span>
                        {member.isSelf ? (
                          <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-white">
                            You
                          </span>
                        ) : null}
                      </div>
                      <p className="text-xs text-slate-500">{member.email}</p>
                    </div>
                    <span
                      className={
                        member.isActive
                          ? "inline-flex rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700"
                          : "inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600"
                      }
                    >
                      {member.isActive ? "Active" : "Inactive"}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">
                    Scope: <span className="font-medium">{member.propertyLabel}</span>
                    {" "}&middot; Added {member.createdAtDisplay}
                  </p>
                  <div className="flex flex-wrap items-start justify-between gap-3 pt-1">
                    <MemberRoleControl
                      key={`${member.membershipId}-${member.role}`}
                      member={member}
                    />
                    <MemberStatusControl member={member} />
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Pending invitations ({invitations.length})
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Invitation tokens are stored only as hashes and cannot be recovered. Revoke
            or re-invite to generate a fresh link.
          </p>
        </div>

        {invitations.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-200 p-6 text-center text-sm text-slate-500">
            No pending invitations. Use the form above to create an invite link.
          </div>
        ) : (
          <>
            <div className="mt-4 hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-medium uppercase tracking-wider text-slate-500">
                    <th className="py-3 pr-4">Invited email</th>
                    <th className="py-3 pr-4">Role</th>
                    <th className="py-3 pr-4">Scope</th>
                    <th className="py-3 pr-4">Invited by</th>
                    <th className="py-3 pr-4">Expires</th>
                    <th className="py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {invitations.map((invite) => (
                    <tr key={invite.id} className="align-top">
                      <td className="py-3.5 pr-4 font-medium text-slate-900">
                        {invite.email}
                      </td>
                      <td className="py-3.5 pr-4">
                        <RoleBadge role={invite.role} />
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-700">
                        {invite.propertyLabel}
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-600">
                        {invite.invitedByLabel}
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-600">
                        <div className="flex items-center gap-2">
                          <span>{invite.expiresAtDisplay}</span>
                          {invite.isExpired ? (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                              Expired
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="py-3.5 text-right">
                        <RevokeInviteButton invite={invite} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-4 space-y-3 md:hidden">
              {invitations.map((invite) => (
                <div
                  key={invite.id}
                  className="space-y-2 rounded-xl border border-slate-200 p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-medium text-slate-900">{invite.email}</p>
                      <p className="text-xs text-slate-600">
                        {invite.propertyLabel} &middot; By {invite.invitedByLabel}
                      </p>
                    </div>
                    <RoleBadge role={invite.role} />
                  </div>
                  <div className="flex items-center justify-between gap-3 pt-1">
                    <p className="text-xs text-slate-600">
                      Expires: {invite.expiresAtDisplay}
                      {invite.isExpired ? " (Expired)" : ""}
                    </p>
                    <RevokeInviteButton invite={invite} />
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
