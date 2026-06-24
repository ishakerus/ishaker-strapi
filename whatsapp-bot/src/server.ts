import express from "express";
import { config } from "./config.js";
import { buildAutoReply, extractIncomingMessages, sendTextMessage } from "./whatsapp.js";

const app = express();

app.use(express.json({ limit: "1mb" }));

app.get("/health", (_request, response) => {
  response.json({
    ok: true,
    appId: config.appId,
    businessId: config.businessId
  });
});

app.get(config.webhookPath, (request, response) => {
  const mode = request.query["hub.mode"];
  const verifyToken = request.query["hub.verify_token"];
  const challenge = request.query["hub.challenge"];

  if (mode === "subscribe" && verifyToken === config.webhookVerifyToken) {
    response.status(200).send(challenge);
    return;
  }

  response.status(403).json({ error: "Verification failed" });
});

app.post(config.webhookPath, async (request, response) => {
  console.log("Incoming webhook payload:", JSON.stringify(request.body, null, 2));

  const messages = extractIncomingMessages(request.body);

  for (const message of messages) {
    if (message.type && message.type !== "text") {
      console.log(`Skipping unsupported message type: ${message.type}`);
      continue;
    }

    try {
      await sendTextMessage(message.from, buildAutoReply(message));
    } catch (error) {
      console.error("Failed to send auto-reply:", error);
    }
  }

  response.sendStatus(200);
});

app.listen(config.port, () => {
  console.log(`WhatsApp bot is listening on http://localhost:${config.port}${config.webhookPath}`);
});
