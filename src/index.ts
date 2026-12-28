import { pathToFileURL } from "node:url";
import Fastify from "fastify";
import { AgentOrchestrator } from "./agent.js";
import { loadBusinessConfig } from "./business.js";
import { CalComService } from "./calcom.js";
import {
  env,
  resolveLlmProvider,
  resolveMemoryBackend,
  type AppEnv,
} from "./config.js";
import { createLlmProvider } from "./llm.js";
import { createConversationStore } from "./memory.js";
import { registerSimulatorRoutes } from "./simulator.js";
import { registerWhatsAppRoutes } from "./whatsapp.js";

export async function buildServer(overrides?: Partial<AppEnv>) {
  const cfg: AppEnv = { ...env, ...overrides };
  const app = Fastify({ logger: cfg.NODE_ENV !== "test" });

  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (req, body, done) => {
      const raw = typeof body === "string" ? body : body.toString("utf8");
      (req as { rawBody?: string }).rawBody = raw;
      try {
        done(null, raw ? JSON.parse(raw) : {});
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );

  const business = loadBusinessConfig(cfg.BUSINESS_CONFIG_PATH);
  const store = await createConversationStore(resolveMemoryBackend(cfg), {
    sqlitePath: cfg.SQLITE_PATH,
    firestoreCollection: cfg.FIRESTORE_COLLECTION,
  });

  const calcom = new CalComService(business, {
    apiKey: cfg.CALCOM_API_KEY,
    eventTypeId: cfg.CALCOM_EVENT_TYPE_ID,
    baseUrl: cfg.CALCOM_API_BASE_URL,
  });

  const llm = createLlmProvider({
    provider: resolveLlmProvider(cfg),
    geminiApiKey: cfg.GEMINI_API_KEY,
    geminiModel: cfg.GEMINI_MODEL,
    openrouterApiKey: cfg.OPENROUTER_API_KEY,
    openrouterModel: cfg.OPENROUTER_MODEL,
    business,
  });

  const orchestrator = new AgentOrchestrator({
    business,
    store,
    llm,
    calcom,
    maxHistory: cfg.MEMORY_MAX_MESSAGES,
    whatsappConfigured: Boolean(cfg.WHATSAPP_ACCESS_TOKEN && cfg.WHATSAPP_PHONE_NUMBER_ID),
  });

  registerSimulatorRoutes(app, orchestrator, business);
  registerWhatsAppRoutes(app, orchestrator, {
    verifyToken: cfg.WHATSAPP_VERIFY_TOKEN,
    accessToken: cfg.WHATSAPP_ACCESS_TOKEN,
    phoneNumberId: cfg.WHATSAPP_PHONE_NUMBER_ID,
    appSecret: cfg.WHATSAPP_APP_SECRET,
    graphVersion: cfg.WHATSAPP_GRAPH_VERSION,
  });

  return { app, orchestrator, business };
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  const { app, orchestrator } = await buildServer();
  await app.listen({ host: "0.0.0.0", port: env.PORT });
  app.log.info(
    { port: env.PORT, ...orchestrator.getStatus() },
    "WhatsApp AI Agent Pilot iniciado",
  );
}
