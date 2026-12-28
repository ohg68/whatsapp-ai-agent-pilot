import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AgentOrchestrator } from "./agent.js";
import type { BusinessConfig } from "./business.js";

const ChatBodySchema = z.object({
  sessionId: z.string().min(1).default("sim:+5491100000000"),
  message: z.string().min(1),
});

export function registerSimulatorRoutes(
  app: FastifyInstance,
  orchestrator: AgentOrchestrator,
  business: BusinessConfig,
): void {
  app.get("/", async (_request, reply) => {
    return reply.redirect("/simulator");
  });

  app.get("/health", async () => {
    return { status: "ok", ...orchestrator.getStatus() };
  });

  app.get("/api/business", async () => {
    return business;
  });

  app.get("/simulator", async (_request, reply) => {
    const htmlPath = path.resolve(process.cwd(), "public/simulator.html");
    const html = fs.readFileSync(htmlPath, "utf-8");
    return reply.type("text/html; charset=utf-8").send(html);
  });

  app.post("/api/chat", async (request, reply) => {
    const parsed = ChatBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Debes enviar { sessionId, message }" });
    }

    try {
      const result = await orchestrator.handleMessage({
        sessionId: parsed.data.sessionId,
        text: parsed.data.message,
        phone: parsed.data.sessionId.replace(/^sim:/, ""),
      });
      return reply.status(200).send(result);
    } catch (error) {
      app.log.error(error, "Error en /api/chat");
      return reply.status(500).send({
        error: error instanceof Error ? error.message : "Error interno del agente",
      });
    }
  });

  app.delete("/api/chat/:sessionId", async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    await orchestrator.clearSession(decodeURIComponent(sessionId));
    return reply.status(200).send({ cleared: true, sessionId });
  });
}
