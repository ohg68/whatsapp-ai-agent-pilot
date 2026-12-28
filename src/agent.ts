import { buildSystemPrompt, type BusinessConfig } from "./business.js";
import { AGENT_TOOLS, type CalComService } from "./calcom.js";
import type { LlmProvider, LlmTurnMessage } from "./llm.js";
import type { ConversationStore } from "./memory.js";

export interface ToolEvent {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
}

export interface AgentReply {
  reply: string;
  toolEvents: ToolEvent[];
  provider: string;
  calendarMode: "calcom" | "mock";
  memoryBackend: string;
}

export class AgentOrchestrator {
  private readonly business: BusinessConfig;
  private readonly store: ConversationStore;
  private readonly llm: LlmProvider;
  private readonly calcom: CalComService;
  private readonly maxHistory: number;
  private readonly whatsappConfigured: boolean;

  constructor(params: {
    business: BusinessConfig;
    store: ConversationStore;
    llm: LlmProvider;
    calcom: CalComService;
    maxHistory: number;
    whatsappConfigured: boolean;
  }) {
    this.business = params.business;
    this.store = params.store;
    this.llm = params.llm;
    this.calcom = params.calcom;
    this.maxHistory = params.maxHistory;
    this.whatsappConfigured = params.whatsappConfigured;
  }

  getStatus() {
    return {
      businessName: this.business.name,
      provider: this.llm.name,
      memoryBackend: this.store.getBackendName(),
      calendarMode: this.calcom.getMode(),
      whatsappConfigured: this.whatsappConfigured,
    };
  }

  async clearSession(sessionId: string): Promise<void> {
    await this.store.clearHistory(sessionId);
  }

  async handleMessage(params: {
    sessionId: string;
    text: string;
    phone?: string;
  }): Promise<AgentReply> {
    const cleanText = params.text.trim();
    if (!cleanText) {
      return {
        reply: "¿En qué te puedo ayudar hoy?",
        toolEvents: [],
        provider: this.llm.name,
        calendarMode: this.calcom.getMode(),
        memoryBackend: this.store.getBackendName(),
      };
    }

    const history = await this.store.getHistory(params.sessionId, this.maxHistory);
    const turnMessages: LlmTurnMessage[] = [
      ...history.map((m) => ({ role: m.role, content: m.content })),
      { role: "user", content: cleanText },
    ];

    const systemPrompt = buildSystemPrompt(this.business, new Date());
    const toolEvents: ToolEvent[] = [];
    let finalReply = "";

    for (let step = 0; step < 4; step += 1) {
      const response = await this.llm.chat({
        systemPrompt,
        messages: turnMessages,
        tools: AGENT_TOOLS,
      });

      if (response.toolCalls.length === 0) {
        finalReply = response.text || "Lo siento, no pude generar una respuesta en este momento.";
        break;
      }

      turnMessages.push({
        role: "assistant",
        content: response.text,
        toolCalls: response.toolCalls,
      });

      for (const call of response.toolCalls) {
        const enrichedArgs =
          call.name === "book_appointment" && params.phone && !call.arguments.phone
            ? { ...call.arguments, phone: params.phone }
            : call.arguments;
        const result = await this.calcom.executeTool(call.name, enrichedArgs);
        toolEvents.push({ name: call.name, args: enrichedArgs, result });
        turnMessages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: JSON.stringify(result),
        });
      }
    }

    if (!finalReply) {
      finalReply = "Procesé tu solicitud, pero necesito un dato más para continuar. ¿Cómo deseas proceder?";
    }

    const nowIso = new Date().toISOString();
    await this.store.appendMessages(params.sessionId, [
      { role: "user", content: cleanText, timestamp: nowIso },
      { role: "assistant", content: finalReply, timestamp: new Date().toISOString() },
    ]);

    return {
      reply: finalReply,
      toolEvents,
      provider: this.llm.name,
      calendarMode: this.calcom.getMode(),
      memoryBackend: this.store.getBackendName(),
    };
  }
}
