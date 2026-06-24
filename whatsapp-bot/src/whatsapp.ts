import { config, hasWhatsappSendConfig } from "./config.js";

type WhatsAppTextMessage = {
  from: string;
  id?: string;
  timestamp?: string;
  text?: {
    body?: string;
  };
  type?: string;
};

type WhatsAppWebhookPayload = {
  object?: string;
  entry?: Array<{
    changes?: Array<{
      value?: {
        contacts?: Array<{
          profile?: {
            name?: string;
          };
          wa_id?: string;
        }>;
        messages?: WhatsAppTextMessage[];
      };
    }>;
  }>;
};

export function extractIncomingMessages(payload: WhatsAppWebhookPayload): WhatsAppTextMessage[] {
  return (payload.entry ?? []).flatMap((entry) =>
    (entry.changes ?? []).flatMap((change) => change.value?.messages ?? [])
  );
}

export async function sendTextMessage(to: string, body: string): Promise<void> {
  if (!hasWhatsappSendConfig()) {
    console.warn("Skipping reply: WHATSAPP_PHONE_NUMBER_ID or WHATSAPP_ACCESS_TOKEN is not configured.");
    return;
  }

  const url = `https://graph.facebook.com/${config.whatsappApiVersion}/${config.whatsappPhoneNumberId}/messages`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.whatsappAccessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: {
        preview_url: false,
        body
      }
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`WhatsApp send failed: ${response.status} ${errorText}`);
  }
}

export function buildAutoReply(message: WhatsAppTextMessage): string {
  const incomingText = message.text?.body?.trim();

  if (!incomingText) {
    return config.defaultReplyTemplate;
  }

  return `Вы написали: "${incomingText}". ${config.defaultReplyTemplate}`;
}
