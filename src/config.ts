import "dotenv/config";
import { z } from "zod";

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(8080),
  NODE_ENV: z.string().default("development"),

  LLM_PROVIDER: z.enum(["auto", "gemini", "openrouter", "mock"]).default("auto"),
  GEMINI_API_KEY: z.string().default(""),
  GEMINI_MODEL: z.string().default("gemini-2.5-flash"),
  OPENROUTER_API_KEY: z.string().default(""),
  OPENROUTER_MODEL: z.string().default("google/gemini-2.5-flash"),

  MEMORY_BACKEND: z.enum(["auto", "firestore", "sqlite", "memory"]).default("auto"),
  MEMORY_MAX_MESSAGES: z.coerce.number().int().min(2).max(100).default(20),
  SQLITE_PATH: z.string().default("./data/memory.db"),
  FIRESTORE_COLLECTION: z.string().default("whatsapp_conversations"),

  BUSINESS_CONFIG_PATH: z.string().default("./config/business.json"),

  CALCOM_API_KEY: z.string().default(""),
  CALCOM_EVENT_TYPE_ID: z.string().default(""),
  CALCOM_API_BASE_URL: z.string().default("https://api.cal.com/v2"),

  WHATSAPP_VERIFY_TOKEN: z.string().default("pilot_verify_token_change_me"),
  WHATSAPP_ACCESS_TOKEN: z.string().default(""),
  WHATSAPP_PHONE_NUMBER_ID: z.string().default(""),
  WHATSAPP_APP_SECRET: z.string().default(""),
  WHATSAPP_GRAPH_VERSION: z.string().default("v21.0"),
});

export type AppEnv = z.infer<typeof EnvSchema>;
export const env: AppEnv = EnvSchema.parse(process.env);

export function resolveLlmProvider(cfg: AppEnv): "gemini" | "openrouter" | "mock" {
  if (cfg.LLM_PROVIDER === "gemini") return cfg.GEMINI_API_KEY ? "gemini" : "mock";
  if (cfg.LLM_PROVIDER === "openrouter") return cfg.OPENROUTER_API_KEY ? "openrouter" : "mock";
  if (cfg.LLM_PROVIDER === "mock") return "mock";

  if (cfg.GEMINI_API_KEY) return "gemini";
  if (cfg.OPENROUTER_API_KEY) return "openrouter";
  return "mock";
}

export function resolveMemoryBackend(cfg: AppEnv): "firestore" | "sqlite" | "memory" {
  if (cfg.MEMORY_BACKEND !== "auto") {
    return cfg.MEMORY_BACKEND;
  }
  return cfg.NODE_ENV === "test" ? "memory" : "sqlite";
}
