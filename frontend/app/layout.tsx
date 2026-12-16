import "@/styles/globals.css";
import { Toaster } from "@/components/Toaster";

export const metadata = { title: "RadSysX" };

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning className="antialiased">
      <body className="min-h-screen bg-white text-foreground dark:bg-[#0a0d13]">
        <main>{children}</main>
        <Toaster />
      </body>
    </html>
  );
}
