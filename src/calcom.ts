import crypto from "node:crypto";
import type { BusinessConfig } from "./business.js";

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<
      string,
      {
        type: "string" | "number" | "boolean";
        description: string;
      }
    >;
    required: string[];
  };
}

export const AGENT_TOOLS: ToolDefinition[] = [
  {
    name: "check_availability",
    description:
      "Consulta los horarios disponibles en la agenda para una fecha específica (formato YYYY-MM-DD).",
    parameters: {
      type: "object",
      properties: {
        date: {
          type: "string",
          description: "Fecha a consultar en formato YYYY-MM-DD (ejemplo: 2026-05-15).",
        },
        serviceName: {
          type: "string",
          description: "Nombre opcional del servicio solicitado por el cliente.",
        },
      },
      required: ["date"],
    },
  },
  {
    name: "book_appointment",
    description:
      "Crea una reserva real en la agenda una vez confirmado el horario disponible y recolectados nombre y correo electrónico del cliente.",
    parameters: {
      type: "object",
      properties: {
        startTime: {
          type: "string",
          description: "Fecha y hora de inicio en formato ISO 8601 (ejemplo: 2026-05-15T10:00:00Z).",
        },
        name: {
          type: "string",
          description: "Nombre completo del cliente.",
        },
        email: {
          type: "string",
          description: "Correo electrónico válido del cliente para enviar confirmación.",
        },
        phone: {
          type: "string",
          description: "Número de teléfono/WhatsApp del cliente.",
        },
        serviceName: {
          type: "string",
          description: "Servicio reservado.",
        },
        notes: {
          type: "string",
          description: "Notas adicionales relevantes para la cita.",
        },
      },
      required: ["startTime", "name", "email"],
    },
  },
];

export interface ToolExecutionResult {
  ok: boolean;
  mode: "calcom" | "mock";
  data?: Record<string, unknown>;
  error?: string;
}

const WEEKDAY_KEYS: Array<keyof BusinessConfig["hours"]> = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

function parseHour(hhmm: string): number {
  const [h] = hhmm.split(":").map(Number);
  return Number.isFinite(h) ? h : 9;
}

export class CalComService {
  private readonly business: BusinessConfig;
  private readonly apiKey: string;
  private readonly eventTypeId: string;
  private readonly baseUrl: string;
  private readonly mockBookings = new Map<
    string,
    { id: string; startTime: string; name: string; email: string; serviceName: string }
  >();

  constructor(
    business: BusinessConfig,
    opts?: { apiKey?: string; eventTypeId?: string; baseUrl?: string },
  ) {
    this.business = business;
    this.apiKey = (opts?.apiKey ?? "").trim();
    this.eventTypeId = (opts?.eventTypeId ?? "").trim();
    this.baseUrl = (opts?.baseUrl ?? "https://api.cal.com/v2").replace(/\/+$/, "");
  }

  isMockMode(): boolean {
    return !this.apiKey || !this.eventTypeId;
  }

  getMode(): "calcom" | "mock" {
    return this.isMockMode() ? "mock" : "calcom";
  }

  async checkAvailability(date: string, serviceName?: string): Promise<ToolExecutionResult> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return {
        ok: false,
        mode: this.getMode(),
        error: "Formato de fecha inválido. Usa YYYY-MM-DD (ejemplo: 2026-05-15).",
      };
    }

    if (!this.isMockMode()) {
      return this.checkAvailabilityCalCom(date, serviceName);
    }

    const parsedDate = new Date(`${date}T12:00:00Z`);
    if (Number.isNaN(parsedDate.getTime())) {
      return { ok: false, mode: "mock", error: "La fecha proporcionada no es válida." };
    }

    const todayStr = new Date().toISOString().slice(0, 10);
    if (date < todayStr) {
      return {
        ok: false,
        mode: "mock",
        error: `No es posible agendar en una fecha pasada (${date}). Elige hoy o una fecha futura.`,
      };
    }

    const dayKey = WEEKDAY_KEYS[parsedDate.getUTCDay()];
    const schedule = this.business.hours[dayKey];
    if (!schedule.open || !schedule.close) {
      return {
        ok: true,
        mode: "mock",
        data: {
          date,
          closed: true,
          slots: [],
          message: `El negocio permanece cerrado ese día (${dayKey}).`,
        },
      };
    }

    const startHour = parseHour(schedule.open);
    const endHour = parseHour(schedule.close);
    const slots: string[] = [];

    for (let h = startHour; h < endHour; h += 1) {
      const hh = String(h).padStart(2, "0");
      const iso = `${date}T${hh}:00:00Z`;
      if (!this.mockBookings.has(iso)) {
        slots.push(iso);
      }
    }

    return {
      ok: true,
      mode: "mock",
      data: {
        date,
        serviceName: serviceName ?? this.business.services[0]?.name ?? "Consulta",
        timezone: this.business.timezone,
        closed: false,
        slots,
      },
    };
  }

  private async checkAvailabilityCalCom(
    date: string,
    serviceName?: string,
  ): Promise<ToolExecutionResult> {
    try {
      const url = new URL(`${this.baseUrl}/slots/available`);
      url.searchParams.set("startTime", `${date}T00:00:00Z`);
      url.searchParams.set("endTime", `${date}T23:59:59Z`);
      url.searchParams.set("eventTypeId", this.eventTypeId);

      const res = await fetch(url.toString(), {
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "cal-api-version": "2024-08-13",
        },
      });

      const body = (await res.json()) as {
        status?: string;
        data?: { slots?: Record<string, Array<{ time: string }>> };
        error?: { message?: string };
      };

      if (!res.ok) {
        return {
          ok: false,
          mode: "calcom",
          error: body.error?.message ?? `Error consultando Cal.com (${res.status})`,
        };
      }

      const rawSlots = body.data?.slots ?? {};
      const flatSlots = Object.values(rawSlots)
        .flat()
        .map((s) => s.time);

      return {
        ok: true,
        mode: "calcom",
        data: {
          date,
          serviceName: serviceName ?? this.business.services[0]?.name ?? "Consulta",
          timezone: this.business.timezone,
          slots: flatSlots,
        },
      };
    } catch (error) {
      return {
        ok: false,
        mode: "calcom",
        error: `No se pudo conectar a Cal.com: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  async bookAppointment(input: {
    startTime: string;
    name: string;
    email: string;
    phone?: string;
    serviceName?: string;
    notes?: string;
  }): Promise<ToolExecutionResult> {
    if (!input.name?.trim() || !input.email?.includes("@")) {
      return {
        ok: false,
        mode: this.getMode(),
        error: "Se requiere nombre completo y correo electrónico válido para confirmar la cita.",
      };
    }

    const startDate = new Date(input.startTime);
    if (Number.isNaN(startDate.getTime())) {
      return {
        ok: false,
        mode: this.getMode(),
        error: "El formato de startTime debe ser ISO 8601 válido.",
      };
    }

    if (!this.isMockMode()) {
      return this.bookAppointmentCalCom(input, startDate.toISOString());
    }

    const isoDate = startDate.toISOString().slice(0, 10);
    const availability = await this.checkAvailability(isoDate, input.serviceName);
    if (!availability.ok) {
      return availability;
    }

    const normalizedStart = `${isoDate}T${String(startDate.getUTCHours()).padStart(2, "0")}:00:00Z`;
    const availableSlots = (availability.data?.slots as string[] | undefined) ?? [];

    if (!availableSlots.includes(normalizedStart)) {
      return {
        ok: false,
        mode: "mock",
        error: `El horario ${normalizedStart} no está disponible (puede estar fuera de horario laboral, cerrado o ya reservado).`,
      };
    }

    const bookingId = `MOCK-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const booking = {
      id: bookingId,
      startTime: normalizedStart,
      name: input.name.trim(),
      email: input.email.trim(),
      serviceName: input.serviceName ?? this.business.services[0]?.name ?? "Consulta",
    };

    this.mockBookings.set(normalizedStart, booking);
    return {
      ok: true,
      mode: "mock",
      data: {
        bookingId: booking.id,
        status: "CONFIRMED",
        startTime: booking.startTime,
        attendee: { name: booking.name, email: booking.email },
        serviceName: booking.serviceName,
        note: "Reserva creada en modo simulador (configura CALCOM_API_KEY para reservas reales).",
      },
    };
  }

  private async bookAppointmentCalCom(
    input: {
      startTime: string;
      name: string;
      email: string;
      phone?: string;
      serviceName?: string;
      notes?: string;
    },
    isoStart: string,
  ): Promise<ToolExecutionResult> {
    try {
      const res = await fetch(`${this.baseUrl}/bookings`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          "cal-api-version": "2024-08-13",
        },
        body: JSON.stringify({
          start: isoStart,
          eventTypeId: Number(this.eventTypeId),
          attendee: {
            name: input.name.trim(),
            email: input.email.trim(),
            timeZone: this.business.timezone,
            ...(input.phone ? { phoneNumber: input.phone } : {}),
          },
          metadata: {
            serviceName: input.serviceName ?? this.business.services[0]?.name ?? "Consulta",
            notes: input.notes ?? "",
            source: "whatsapp-ai-agent-pilot",
          },
        }),
      });

      const body = (await res.json()) as {
        data?: { uid?: string; id?: number; start?: string; status?: string };
        error?: { message?: string };
      };

      if (!res.ok) {
        return {
          ok: false,
          mode: "calcom",
          error: body.error?.message ?? `Error creando reserva en Cal.com (${res.status})`,
        };
      }

      return {
        ok: true,
        mode: "calcom",
        data: {
          bookingId: body.data?.uid ?? String(body.data?.id ?? "confirmed"),
          status: body.data?.status ?? "CONFIRMED",
          startTime: body.data?.start ?? isoStart,
          attendee: { name: input.name.trim(), email: input.email.trim() },
        },
      };
    } catch (error) {
      return {
        ok: false,
        mode: "calcom",
        error: `Error de red al reservar en Cal.com: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  async executeTool(name: string, args: Record<string, unknown>): Promise<ToolExecutionResult> {
    if (name === "check_availability") {
      return this.checkAvailability(
        String(args.date ?? ""),
        args.serviceName ? String(args.serviceName) : undefined,
      );
    }
    if (name === "book_appointment") {
      return this.bookAppointment({
        startTime: String(args.startTime ?? ""),
        name: String(args.name ?? ""),
        email: String(args.email ?? ""),
        phone: args.phone ? String(args.phone) : undefined,
        serviceName: args.serviceName ? String(args.serviceName) : undefined,
        notes: args.notes ? String(args.notes) : undefined,
      });
    }
    return { ok: false, mode: this.getMode(), error: `Herramienta desconocida: ${name}` };
  }
}
