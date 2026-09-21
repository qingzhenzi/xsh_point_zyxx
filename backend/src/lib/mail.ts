import nodemailer from "nodemailer";
import { getSettingsMap } from "@/lib/settings";

type MailResult = { dev: boolean; previewUrl?: string };

export interface MailAttachment {
  filename: string;
  /** base64 编码的文件内容 */
  base64: string;
}

/**
 * 发送邮件。SMTP 配置优先读系统设置（Config 表），回退环境变量；
 * 两者都未配置 SMTP_HOST 时进入开发模式：内容打印到控制台。
 */
export async function sendMail(
  to: string,
  subject: string,
  text: string,
  html?: string,
  attachments?: MailAttachment[]
): Promise<MailResult> {
  const s = await getSettingsMap();
  const host = s.smtp_host;
  // 发件人：支持「邮箱」/「显示名 <邮箱>」/仅显示名（自动补发信账号地址）
  const smtpUser = s.smtp_user || "";
  let from = (s.mail_from || "").trim();
  if (from && !from.includes("@")) {
    if (smtpUser) from = `${from} <${smtpUser}>`;
  }
  if (!from.includes("@")) from = smtpUser || "no-reply@example.com";

  if (!host) {
    console.log(
      `\n========== [DEV MAIL] ==========\n` +
        `收件人: ${to}\n主题: ${subject}\n附件: ${attachments?.length ? attachments.map((a) => a.filename).join(", ") : "无"}\n\n${text}\n` +
        `================================\n`
    );
    return { dev: true };
  }

  const port = Number(s.smtp_port) || 587;
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: s.smtp_user && s.smtp_pass ? { user: s.smtp_user, pass: s.smtp_pass } : undefined,
  });

  await transporter.sendMail({
    from,
    to,
    subject,
    text,
    html,
    attachments: attachments?.length
      ? attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.base64, "base64") }))
      : undefined,
  });
  return { dev: false };
}
