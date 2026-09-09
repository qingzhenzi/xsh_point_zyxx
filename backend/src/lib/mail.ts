import nodemailer from "nodemailer";

type MailResult = { dev: boolean; previewUrl?: string };

/**
 * 发送邮件。未配置 SMTP_HOST 时进入开发模式：内容打印到控制台。
 */
export async function sendMail(
  to: string,
  subject: string,
  text: string,
  html?: string
): Promise<MailResult> {
  const host = process.env.SMTP_HOST;
  const from = process.env.SMTP_FROM || "no-reply@example.com";

  if (!host) {
    console.log(
      `\n========== [DEV MAIL] ==========\n` +
        `收件人: ${to}\n主题: ${subject}\n\n${text}\n` +
        `================================\n`
    );
    return { dev: true };
  }

  const port = Number(process.env.SMTP_PORT) || 587;
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth:
      process.env.SMTP_USER && process.env.SMTP_PASS
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
        : undefined,
  });

  await transporter.sendMail({ from, to, subject, text, html });
  return { dev: false };
}
