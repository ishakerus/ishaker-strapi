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
  appId: required("APP_ID"),
  businessId: required("BUSINESS_ID"),
  webhookPath: process.env.WEBHOOK_PATH ?? "/webhook",
  webhookVerifyToken: required("WEBHOOK_VERIFY_TOKEN"),
  whatsappPhoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID ?? "",
  whatsappAccessToken: process.env.WHATSAPP_ACCESS_TOKEN ?? "",
  whatsappApiVersion: process.env.WHATSAPP_API_VERSION ?? "v22.0",
  defaultReplyTemplate:
    process.env.DEFAULT_REPLY_TEMPLATE ??
    "Спасибо за сообщение. Мы получили ваш запрос и скоро ответим."
};

export function hasWhatsappSendConfig(): boolean {
  return Boolean(config.whatsappPhoneNumberId && config.whatsappAccessToken);
}
