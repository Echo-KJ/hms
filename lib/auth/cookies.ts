import { cookies } from "next/headers";

export const ACTIVE_ORG_COOKIE = "hms_active_org_id";
export const ACTIVE_PROPERTY_COOKIE = "hms_active_property_id";

const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: COOKIE_MAX_AGE_SECONDS,
  };
}

export async function readActiveTenantCookies(): Promise<{
  orgId: string | null;
  propertyId: string | null;
}> {
  const cookieStore = await cookies();
  return {
    orgId: cookieStore.get(ACTIVE_ORG_COOKIE)?.value ?? null,
    propertyId: cookieStore.get(ACTIVE_PROPERTY_COOKIE)?.value ?? null,
  };
}

export async function setActiveTenantCookies(
  orgId: string,
  propertyId: string | null
) {
  const cookieStore = await cookies();
  const opts = cookieOptions();
  cookieStore.set(ACTIVE_ORG_COOKIE, orgId, opts);
  if (propertyId) {
    cookieStore.set(ACTIVE_PROPERTY_COOKIE, propertyId, opts);
  } else {
    cookieStore.delete(ACTIVE_PROPERTY_COOKIE);
  }
}

export async function clearActiveTenantCookies() {
  const cookieStore = await cookies();
  cookieStore.delete(ACTIVE_ORG_COOKIE);
  cookieStore.delete(ACTIVE_PROPERTY_COOKIE);
}
