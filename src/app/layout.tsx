import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "SchoolDesk — School management made simpler",
    template: "%s | SchoolDesk",
  },
  description: "A simple, secure school fees, attendance and results portal for private basic schools in Ghana.",
  applicationName: "SchoolDesk",
  metadataBase: new URL(process.env.AUTH_URL || "http://localhost:3000"),
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en-GH">
      <body>{children}</body>
    </html>
  );
}
