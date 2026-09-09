import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "组织与积分管理系统 API",
  description: "Next.js 后端 API",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0 }}>{children}</body>
    </html>
  );
}
