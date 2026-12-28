import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { AgentOrchestrator } from "./agent.js";

export interface IncomingWhatsAppMessage {
  id: string;
  from: string;
  text: string;
  isUnsupportedMedia?: boolean;
}

export function verifyMetaSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!appSecret) return true;
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return false;

  const expected = `sha256=${crypto
    .createHmac("sha256", appSecret)
    .update(rawBody, "utf8")
    .digest("hex")}`;

  const a = Buffer.from(signatureHeader, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function extractIncomingMessages(payload: unknown): IncomingWhatsAppMessage[] {
  const root = payload as {
    entry?: Array<{
      changes?: Array<{
        value?: {
          messages?: Array<{
            id?: string;
            from?: string;
            type?: string;
            text?: { body?: string };
          }>;
        };
      }>;
    }>;
  };

  const results: IncomingWhatsAppMessage[] = [];
  for (const entry of root?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      for (const msg of change?.value?.messages ?? []) {
        if (!msg.id || !msg.from) continue;
        if (msg.type === "text" && msg.text?.body) {
          results.push({ id: msg.id, from: msg.from, text: msg.text.body });
        } else {
          results.push({
            id: msg.id,
            from: msg.from,
            text: "",
            isUnsupportedMedia: true,
          });
        }
      }
    }
  }
  return results;
}

export async function sendWhatsAppText(params: {
  to: string;
  text: string;
  accessToken: string;
  phoneNumberId: string;
  graphVersion: string;
}): Promise<void> {
  if (!params.accessToken || !params.phoneNumberId) {
    console.warn("[whatsapp] Credenciales de envío no configuradas; omitiendo envío real.");
    return;
  }

  const url = `https://graph.facebook.com/${params.graphVersion}/${params.phoneNumberId}/messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: params.to,
      type: "text",
      text: { body: params.text },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`WhatsApp Cloud API error (${res.status}): ${errText}`);
  }
}

export function registerWhatsAppRoutes(
  app: FastifyInstance,
  orchestrator: AgentOrchestrator,
  cfg: {
    verifyToken: string;
    accessToken: string;
    phoneNumberId: string;
    appSecret: string;
    graphVersion: string;
  },
): void {
  const seenMessageIds = new Set<string>();

  app.get("/webhook", async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    const mode = query["hub.mode"];
    const token = query["hub.verify_token"];
    const challenge = query["hub.challenge"];

    if (mode === "subscribe" && token && token === cfg.verifyToken) {
      return reply.status(200).type("text/plain").send(challenge ?? "");
    }
    return reply.status(403).send({ error: "Webhook verification failed" });
  });

  app.post("/webhook", async (request, reply) => {
    const rawBody = (request as { rawBody?: string }).rawBody ?? JSON.stringify(request.body ?? {});
    const sig = request.headers["x-hub-signature-256"] as string | undefined;

    if (!verifyMetaSignature(rawBody, sig, cfg.appSecret)) {
      return reply.status(401).send({ error: "Invalid Meta webhook signature" });
    }

    const incoming = extractIncomingMessages(request.body);

    for (const msg of incoming) {
      if (seenMessageIds.has(msg.id)) continue;
      seenMessageIds.add(msg.id);
      if (seenMessageIds.size > 1000) {
        const oldest = seenMessageIds.values().next().value;
        if (oldest) seenMessageIds.delete(oldest);
      }

      const replyText = msg.isUnsupportedMedia
        ? "Por ahora solo puedo leer mensajes de texto. ¿Me lo puedes escribir por favor?"
        : (
            await orchestrator.handleMessage({
              sessionId: `wa:${msg.from}`,
              text: msg.text,
              phone: msg.from,
            })
          ).reply;

      try {
        await sendWhatsAppText({
          to: msg.from,
          text: replyText,
          accessToken: cfg.accessToken,
          phoneNumberId: cfg.phoneNumberId,
          graphVersion: cfg.graphVersion,
        });
      } catch (error) {
        app.log.error(error, "Error enviando respuesta a WhatsApp");
      }
    }

    return reply.status(200).send({ status: "received", processed: incoming.length });
  });
}
