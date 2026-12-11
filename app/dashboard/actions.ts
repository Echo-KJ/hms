"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  clearActiveTenantCookies,
  setActiveTenantCookies,
} from "@/lib/auth/cookies";
import { fetchResolvedTenantForUser } from "@/lib/auth/tenant-context";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const switchTenantSchema = z.object({
  orgId: z.uuid(),
  propertyId: z.uuid().optional().or(z.literal("")),
});

export async function switchTenantAction(formData: FormData) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/auth/sign-in");
  }

  const parsed = switchTenantSchema.safeParse({
    orgId: formData.get("orgId"),
    propertyId: formData.get("propertyId") ?? "",
  });

  if (!parsed.success) {
    redirect("/dashboard");
  }

  const tenant = await fetchResolvedTenantForUser(
    user.id,
    parsed.data.orgId,
    parsed.data.propertyId || null
  );

  if (!tenant) {
    await clearActiveTenantCookies();
    redirect("/onboarding");
  }

  await setActiveTenantCookies(
    tenant.activeOrg.id,
    tenant.activeProperty?.id ?? null
  );
  revalidatePath("/dashboard");
}
