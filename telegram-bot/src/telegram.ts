import { config } from "./config.js";
import { Agent } from "undici";

type TelegramUpdate = {
  message?: {
    message_id: number;
    text?: string;
    chat: {
      id: number;
    };
  };
};

export function extractMessage(update: TelegramUpdate) {
  return update.message;
}

export function buildAutoReply(text?: string): string {
  const trimmed = text?.trim();

  if (!trimmed) {
    return config.defaultReplyTemplate;
  }

  return `Вы написали: "${trimmed}". ${config.defaultReplyTemplate}`;
}

const ipv4Dispatcher = new Agent({
  connect: {
    family: 4
  }
});

export async function sendTelegramMessage(chatId: number, text: string): Promise<void> {
  const url = `https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`;
  const response = await fetch(url, {
    method: "POST",
    dispatcher: ipv4Dispatcher,
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      chat_id: chatId,
      text
    })
  } as RequestInit & { dispatcher: Agent });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Telegram send failed: ${response.status} ${errorText}`);
  }
}
