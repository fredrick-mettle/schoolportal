import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { MessagesView } from "@/components/messages/messages-view";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { getMessagesWorkspace, MESSAGE_ROLES } from "@/server/services/messages";

export const metadata: Metadata = { title: "Messages" };

type MessagesSearchParams = Promise<{ page?: string | string[] }>;

function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function MessagesPage({ searchParams }: { searchParams: MessagesSearchParams }) {
  // Leadership only, and the service checks it again: a message names pupils and
  // reaches people who did not ask to be contacted, so the gate is not a menu
  // decision.
  const context = await requireActiveSchoolContext(MESSAGE_ROLES);
  const session = await auth();
  const params = await searchParams;
  const data = await getMessagesWorkspace({
    schoolId: context.schoolId,
    roles: context.roles,
    page: Number(firstValue(params.page) ?? 1),
  });

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      <MessagesView data={data} basePath="/dashboard/messages" />
    </AppShell>
  );
}
