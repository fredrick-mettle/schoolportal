import type { Metadata } from "next";
import { LoginForm } from "@/components/auth/login-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ school?: string; "password-updated"?: string }> }) {
  const params = await searchParams;
  return <LoginForm initialSchoolCode={params.school ?? ""} passwordUpdated={params["password-updated"] === "1"} />;
}
