import { redirect } from "next/navigation";
import { FirstLoginPasswordForm } from "@/components/auth/first-login-password-form";
import { auth } from "@/lib/auth";

export const metadata = { title: "Set your password" };

export default async function FirstLoginPasswordPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  if (!session.user.mustChangePassword) redirect(session.user.isPlatformAdmin ? "/platform" : "/dashboard");
  return <FirstLoginPasswordForm />;
}
