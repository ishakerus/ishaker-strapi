import express from "express";
import { config } from "./config.js";
import { buildAutoReply, extractMessage, sendTelegramMessage } from "./telegram.js";

const app = express();

app.use(express.json({ limit: "1mb" }));

app.get("/health", (_request, response) => {
  response.json({ ok: true });
});

app.post(config.telegramWebhookPath, async (request, response) => {
  const secret = request.header("x-telegram-bot-api-secret-token") ?? "";

  if (config.telegramWebhookSecret && secret !== config.telegramWebhookSecret) {
    response.status(403).json({ error: "Invalid Telegram webhook secret" });
    return;
  }

  console.log("Incoming Telegram update:", JSON.stringify(request.body, null, 2));

  const message = extractMessage(request.body);

  if (!message?.chat?.id) {
    response.sendStatus(200);
    return;
  }

  try {
    await sendTelegramMessage(message.chat.id, buildAutoReply(message.text));
  } catch (error) {
    console.error("Failed to send Telegram auto-reply:", error);
  }

  response.sendStatus(200);
});

app.listen(config.port, () => {
  console.log(`Telegram bot is listening on http://localhost:${config.port}${config.telegramWebhookPath}`);
});
