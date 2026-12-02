export function normalizeGhanaPhone(input: string): string {
  const compact = input.trim().replace(/[\s()-]/g, "");
  const digits = compact.replace(/\D/g, "");

  if (compact.startsWith("+233") && digits.length === 12) return `+${digits}`;
  if (digits.startsWith("233") && digits.length === 12) return `+${digits}`;
  if (digits.startsWith("0") && digits.length === 10) return `+233${digits.slice(1)}`;
  throw new Error("Enter a valid Ghana phone number, for example 024 123 4567.");
}
