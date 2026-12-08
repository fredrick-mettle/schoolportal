import type { Metadata } from "next";
import { AppShell } from "@/components/dashboard/app-shell";
import { StudentImport } from "@/components/students/student-import";
import { auth } from "@/lib/auth";
import { requireActiveSchoolContext } from "@/lib/auth/context";
import { getImportWorkspace, IMPORT_ROLES } from "@/server/services/imports";

export const metadata: Metadata = { title: "Import pupils" };

export default async function StudentImportPage() {
  // Leadership only, and the route behind this screen checks it again: an import writes
  // pupils, guardian accounts and enrolments in one go, so the gate is not a menu
  // decision.
  const context = await requireActiveSchoolContext(IMPORT_ROLES);
  const session = await auth();
  const data = await getImportWorkspace(context.schoolId);

  return (
    <AppShell schoolName={context.schoolName} isDemo={context.isDemo} userName={session?.user?.name || "School user"} roles={context.roles}>
      <StudentImport data={data} />
    </AppShell>
  );
}
