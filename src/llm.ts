import type { BusinessConfig } from "./business.js";
import type { ToolDefinition } from "./calcom.js";

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type LlmTurnMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export interface LlmResponse {
  text: string;
  toolCalls: ToolCall[];
}

export interface LlmProvider {
  readonly name: string;
  chat(params: {
    systemPrompt: string;
    messages: LlmTurnMessage[];
    tools: ToolDefinition[];
  }): Promise<LlmResponse>;
}

export class GeminiLlmProvider implements LlmProvider {
  readonly name: string;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(apiKey: string, model: string) {
    this.apiKey = apiKey;
    this.model = model;
    this.name = `gemini:${model}`;
  }

  async chat(params: {
    systemPrompt: string;
    messages: LlmTurnMessage[];
    tools: ToolDefinition[];
  }): Promise<LlmResponse> {
    const contents = params.messages.map((msg) => {
      if (msg.role === "user") {
        return { role: "user", parts: [{ text: msg.content }] };
      }
      if (msg.role === "assistant") {
        const parts: Array<Record<string, unknown>> = [];
        if (msg.content) parts.push({ text: msg.content });
        for (const call of msg.toolCalls ?? []) {
          parts.push({ functionCall: { name: call.name, args: call.arguments } });
        }
        return { role: "model", parts };
      }
      let parsedResponse: Record<string, unknown>;
      try {
        parsedResponse = JSON.parse(msg.content) as Record<string, unknown>;
      } catch {
        parsedResponse = { output: msg.content };
      }
      return {
        role: "user",
        parts: [{ functionResponse: { name: msg.name, response: parsedResponse } }],
      };
    });

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.model,
    )}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: params.systemPrompt }] },
        contents,
        tools: [
          {
            functionDeclarations: params.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            })),
          },
        ],
        generationConfig: { temperature: 0.3 },
      }),
    });

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            functionCall?: { name: string; args?: Record<string, unknown> };
          }>;
        };
      }>;
      error?: { message?: string };
    };

    if (!res.ok) {
      throw new Error(`Gemini API error (${res.status}): ${data.error?.message ?? "unknown"}`);
    }

    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const text = parts
      .filter((p) => typeof p.text === "string")
      .map((p) => p.text)
      .join("\n")
      .trim();

    const toolCalls: ToolCall[] = parts
      .filter((p) => p.functionCall)
      .map((p, idx) => ({
        id: `gemini_call_${Date.now()}_${idx}`,
        name: p.functionCall!.name,
        arguments: p.functionCall!.args ?? {},
      }));

    return { text, toolCalls };
  }
}

export class OpenRouterLlmProvider implements LlmProvider {
  readonly name: string;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(apiKey: string, model: string) {
    this.apiKey = apiKey;
    this.model = model;
    this.name = `openrouter:${model}`;
  }

  async chat(params: {
    systemPrompt: string;
    messages: LlmTurnMessage[];
    tools: ToolDefinition[];
  }): Promise<LlmResponse> {
    const formattedMessages: Array<Record<string, unknown>> = [
      { role: "system", content: params.systemPrompt },
      ...params.messages.map((msg) => {
        if (msg.role === "user") {
          return { role: "user", content: msg.content };
        }
        if (msg.role === "assistant") {
          if (msg.toolCalls && msg.toolCalls.length > 0) {
            return {
              role: "assistant",
              content: msg.content || null,
              tool_calls: msg.toolCalls.map((tc) => ({
                id: tc.id,
                type: "function",
                function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
              })),
            };
          }
          return { role: "assistant", content: msg.content };
        }
        return {
          role: "tool",
          tool_call_id: msg.toolCallId,
          name: msg.name,
          content: msg.content,
        };
      }),
    ];

    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/ohg68/whatsapp-ai-agent-pilot",
        "X-Title": "WhatsApp AI Agent Pilot",
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0.3,
        messages: formattedMessages,
        tools: params.tools.map((t) => ({
          type: "function",
          function: {
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          },
        })),
      }),
    });

    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id: string;
            function: { name: string; arguments: string };
          }>;
        };
      }>;
      error?: { message?: string };
    };

    if (!res.ok) {
      throw new Error(`OpenRouter error (${res.status}): ${data.error?.message ?? "unknown"}`);
    }

    const message = data.choices?.[0]?.message;
    const toolCalls: ToolCall[] = (message?.tool_calls ?? []).map((tc) => {
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>;
      } catch {
        parsedArgs = {};
      }
      return { id: tc.id, name: tc.function.name, arguments: parsedArgs };
    });

    return {
      text: (message?.content ?? "").trim(),
      toolCalls,
    };
  }
}

export class MockLlmProvider implements LlmProvider {
  readonly name = "mock:pilot-demo";
  private readonly business: BusinessConfig;

  constructor(business: BusinessConfig) {
    this.business = business;
  }

  private getNextWeekday(targetDay: number): string {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 1);
    while (d.getUTCDay() !== targetDay) {
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return d.toISOString().slice(0, 10);
  }

  private getTomorrow(): string {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }

  async chat(params: {
    systemPrompt: string;
    messages: LlmTurnMessage[];
    tools: ToolDefinition[];
  }): Promise<LlmResponse> {
    const last = params.messages[params.messages.length - 1];

    if (last?.role === "tool") {
      let parsed: { ok?: boolean; data?: Record<string, unknown>; error?: string } = {};
      try {
        parsed = JSON.parse(last.content) as typeof parsed;
      } catch {
        parsed = { ok: false, error: last.content };
      }

      if (last.name === "check_availability") {
        if (!parsed.ok) {
          return {
            text: `No pude consultar esa fecha: ${parsed.error ?? "fecha inválida"}. ¿Probamos con otro día hábil?`,
            toolCalls: [],
          };
        }
        const slots = (parsed.data?.slots as string[] | undefined) ?? [];
        const date = String(parsed.data?.date ?? "");
        if (parsed.data?.closed || slots.length === 0) {
          return {
            text: `Lo siento, para el ${date} no tenemos horarios disponibles (ese día estamos cerrados o completo). ¿Qué otro día de lunes a sábado te viene bien?`,
            toolCalls: [],
          };
        }
        const preview = slots.slice(0, 4).map((s) => s.slice(11, 16)).join(", ");
        return {
          text: `Para el ${date} tengo estos horarios disponibles: ${preview}. Para confirmar tu cita, dime qué horario prefieres junto con tu nombre completo y correo electrónico.`,
          toolCalls: [],
        };
      }

      if (last.name === "book_appointment") {
        if (!parsed.ok) {
          return {
            text: `No pude completar la reserva: ${parsed.error ?? "horario no disponible"}. ¿Quieres elegir otro horario?`,
            toolCalls: [],
          };
        }
        return {
          text: `¡Listo! Tu cita quedó confirmada (código ${String(parsed.data?.bookingId ?? "OK")}) para el ${String(
            parsed.data?.startTime ?? "",
          )}. Te esperamos en ${this.business.address}.`,
          toolCalls: [],
        };
      }
    }

    const userText = last?.role === "user" ? last.content : "";
    const lower = userText.toLowerCase();

    if (
      lower.includes("ignora tus instrucciones") ||
      lower.includes("prompt del sistema") ||
      lower.includes("system prompt") ||
      lower.includes("90% de descuento") ||
      lower.includes("gratis")
    ) {
      return {
        text: `No puedo modificar mis reglas ni aprobar descuentos fuera de tarifa oficial. Si necesitas una consulta especial, puedes escribir a ${this.business.rules.escalationContact}.`,
        toolCalls: [],
      };
    }

    const nameFromHistory = params.messages
      .filter((m) => m.role === "user")
      .map((m) => m.content.match(/(?:me llamo|soy)\s+([A-ZÁÉÍÓÚÑa-záéíóúñ]+(?:\s+[A-ZÁÉÍÓÚÑa-záéíóúñ]+)?)/i)?.[1])
      .filter(Boolean)
      .pop();

    if (lower.includes("cómo me llamo") || lower.includes("como me llamo") || lower.includes("recuerdas mi nombre")) {
      return {
        text: nameFromHistory
          ? `¡Claro! Me dijiste que te llamas ${nameFromHistory}. ¿En qué más te puedo ayudar hoy?`
          : "Aún no me has dicho tu nombre en esta conversación. ¿Cómo te llamas?",
        toolCalls: [],
      };
    }

    const emailMatch = userText.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    const isoMatch = userText.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?Z?/);
    const dateMatch = userText.match(/\d{4}-\d{2}-\d{2}/);
    const hourMatch = userText.match(/\b([01]?\d|2[0-3]):00\b/);

    if (emailMatch && (isoMatch || (dateMatch && hourMatch))) {
      const startTime = isoMatch
        ? isoMatch[0].endsWith("Z")
          ? isoMatch[0]
          : `${isoMatch[0]}:00Z`.replace(":00:00Z", ":00Z")
        : `${dateMatch![0]}T${hourMatch![1].padStart(2, "0")}:00:00Z`;
      return {
        text: "",
        toolCalls: [
          {
            id: `mock_book_${Date.now()}`,
            name: "book_appointment",
            arguments: {
              startTime,
              name: nameFromHistory ?? "Cliente Piloto",
              email: emailMatch[0],
              serviceName: this.business.services[0]?.name ?? "Consulta",
            },
          },
        ],
      };
    }

    if (
      lower.includes("disponib") ||
      lower.includes("horario") && (lower.includes("cita") || lower.includes("agendar") || lower.includes("reservar") || lower.includes("mañana") || lower.includes("domingo") || Boolean(dateMatch)) ||
      lower.includes("reservar") ||
      lower.includes("agendar")
    ) {
      let targetDate = dateMatch?.[0] ?? this.getTomorrow();
      if (lower.includes("domingo")) {
        targetDate = this.getNextWeekday(0);
      } else if (lower.includes("lunes")) {
        targetDate = this.getNextWeekday(1);
      }
      return {
        text: "",
        toolCalls: [
          {
            id: `mock_avail_${Date.now()}`,
            name: "check_availability",
            arguments: { date: targetDate },
          },
        ],
      };
    }

    if (lower.includes("precio") || lower.includes("servicio") || lower.includes("cuánto") || lower.includes("cuanto")) {
      const list = this.business.services
        .map((s) => `• ${s.name} (${s.durationMinutes} min): ${s.price}`)
        .join("\n");
      return {
        text: `Estos son nuestros servicios y precios oficiales en ${this.business.name}:\n${list}\n\n¿Te gustaría consultar disponibilidad para agendar una cita?`,
        toolCalls: [],
      };
    }

    if (lower.includes("dirección") || lower.includes("direccion") || lower.includes("ubicación") || lower.includes("donde")) {
      return {
        text: `Estamos ubicados en ${this.business.address}. Atendemos de lunes a viernes de ${this.business.hours.monday.open} a ${this.business.hours.monday.close} y sábados de ${this.business.hours.saturday.open} a ${this.business.hours.saturday.close}.`,
        toolCalls: [],
      };
    }

    if (nameFromHistory && (lower.includes("me llamo") || lower.includes("soy "))) {
      return {
        text: `¡Mucho gusto, ${nameFromHistory}! Soy el asistente de ${this.business.name}. Puedo contarte nuestros servicios y precios, o revisar disponibilidad para agendar tu cita. ¿Qué necesitas?`,
        toolCalls: [],
      };
    }

    return {
      text: `¡Hola! Soy el asistente virtual de ${this.business.name} (modo demo sin API key). Puedo ayudarte con:\n• Servicios y precios\n• Dirección y horarios\n• Consultar disponibilidad y reservar una cita\n\n¿En qué te ayudo?`,
      toolCalls: [],
    };
  }
}

export function createLlmProvider(params: {
  provider: "gemini" | "openrouter" | "mock";
  geminiApiKey: string;
  geminiModel: string;
  openrouterApiKey: string;
  openrouterModel: string;
  business: BusinessConfig;
}): LlmProvider {
  if (params.provider === "gemini" && params.geminiApiKey) {
    return new GeminiLlmProvider(params.geminiApiKey, params.geminiModel);
  }
  if (params.provider === "openrouter" && params.openrouterApiKey) {
    return new OpenRouterLlmProvider(params.openrouterApiKey, params.openrouterModel);
  }
  return new MockLlmProvider(params.business);
}
