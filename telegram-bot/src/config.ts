import dotenv from "dotenv";

dotenv.config();

function required(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  telegramBotToken: required("TELEGRAM_BOT_TOKEN"),
  telegramWebhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET ?? "",
  telegramWebhookPath: process.env.TELEGRAM_WEBHOOK_PATH ?? "/webhook/telegram",
  defaultReplyTemplate:
    process.env.DEFAULT_REPLY_TEMPLATE ??
    "Спасибо за сообщение. Мы получили ваш запрос и скоро ответим."
};
