# WhatsApp AI Agent Pilot

Piloto completo y listo para la nube de un **Agente Autónomo de IA para WhatsApp**, siguiendo la metodología de 8 pasos:

1. **Plan y arquitectura:** Definición editable de negocio, clientes, objetivos y límites estrictos (`config/business.json`).
2. **WhatsApp (Meta Cloud API):** Webhook en tiempo real (`GET/POST /webhook`) con validación HMAC SHA-256, deduplicación de mensajes y envío de respuestas.
3. **Modelo de IA intercambiable:** Soporta **Gemini API** (ideal para usar tus créditos de Google AI Ultra) y **OpenRouter** (cualquier LLM con una sola API), además de un modo simulador sin API keys para pruebas iniciales.
4. **Memoria conversacional:** Historial reciente por cliente/teléfono con 3 backends intercambiables (`firestore` para Google Cloud Run, `sqlite` para VPS/Docker, `memory` para pruebas rápidas).
5. **Contexto real del negocio:** Servicios, precios, horarios, dirección, preguntas frecuentes y reglas anti-alucinación en `config/business.json`.
6. **Herramientas de acción (Cal.com):** Consulta disponibilidad real (`check_availability`) y agenda citas (`book_appointment`) vía Cal.com API v2, con modo simulador automático si aún no configuraste `CALCOM_API_KEY`.
7. **Pruebas de estrés:** Interfaz web integrada estilo WhatsApp en `/simulator` + suite automatizada (`npm test`) para probar memoria, reservas, horarios imposibles y límites del agente.
8. **Despliegue 24/7 en la nube:** Listo para **Google Cloud Run** (HTTPS automático en minutos) o **Google Compute Engine / VPS** con `Dockerfile`, `docker-compose.yml` y `Caddyfile`.

---

## Arquitectura

```text
Cliente WhatsApp (o /simulator)
        │
        ▼
  Fastify Server (src/index.ts)
  ├── GET/POST /webhook      ──► Meta WhatsApp Cloud API
  ├── GET /simulator         ──► Chat web de pruebas en la nube
  └── Agent Orchestrator (src/agent.ts)
        ├── Memoria (Firestore / SQLite / Memory)
        ├── Contexto del negocio (config/business.json)
        ├── LLM (Gemini API / OpenRouter / Demo Mock)
        └── Tools (Cal.com API v2 / Mock Calendar)
```

---

## Despliegue rápido en Google Cloud Run (sin usar tu Mac)

1. Activa tus créditos de Google Cloud (cuenta Google AI Ultra -> [Google AI Studio](https://aistudio.google.com/) -> **Claim monthly credits**).
2. Abre [Google Cloud Run](https://console.cloud.google.com/run) y haz clic en **Deploy container -> Service**.
3. Elige **Continuously deploy from a repository (Source repository)** y conecta este repositorio (`ohg68/whatsapp-ai-agent-pilot`, rama `main`).
4. En **Build type**, selecciona **Dockerfile** (lo detecta automáticamente).
5. En **Authentication**, selecciona **Allow unauthenticated invocations** (necesario para que Meta pueda llamar a `/webhook` y para abrir `/simulator`).
6. En **Variables & Secrets**, agrega al menos:
   - `LLM_PROVIDER=gemini` (o `openrouter`, o `auto` para modo simulador sin API key)
   - `GEMINI_API_KEY=...` (o `OPENROUTER_API_KEY=...`)
   - `MEMORY_BACKEND=memory` *(o `firestore` si activaste Firestore en tu proyecto de GCP)*
   - *(Opcional al principio)* `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `CALCOM_API_KEY`, `CALCOM_EVENT_TYPE_ID`.
7. Haz clic en **Create**. Al terminar, Google Cloud te dará una URL HTTPS tipo `https://whatsapp-ai-agent-pilot-xxxxx.run.app`.
8. Abre `https://TU-URL.run.app/simulator` en el navegador para probar el agente de inmediato.

> **Alternativa en 1 comando desde Google Cloud Shell** (https://shell.cloud.google.com):
>
> ```bash
> git clone https://github.com/ohg68/whatsapp-ai-agent-pilot.git
> cd whatsapp-ai-agent-pilot
> gcloud run deploy whatsapp-ai-agent-pilot \
>   --source . \
>   --region us-central1 \
>   --allow-unauthenticated \
>   --set-env-vars "LLM_PROVIDER=auto,MEMORY_BACKEND=memory"
> ```

---

## Personalizar tu negocio (Paso 1 y Paso 5)

Edita directamente en GitHub el archivo [`config/business.json`](config/business.json):
- `name`, `tagline`, `description`, `address`, `timezone`
- `hours`: horarios de atención por día
- `services`: lista de servicios con precio, duración y descripción
- `faqs`: preguntas frecuentes y respuestas oficiales
- `rules.canDo` y `rules.cannotDo`: límites estrictos del agente

---

## Conectar WhatsApp real (Paso 2 — Meta Developers)

1. Crea una app en https://developers.facebook.com/ y añade el producto **WhatsApp**.
2. En **API Setup**, copia tu `Phone Number ID` y genera un `Access Token`.
3. En **Configuration -> Webhook**:
   - **Callback URL:** `https://TU-URL.run.app/webhook`
   - **Verify token:** el mismo valor que pusiste en `WHATSAPP_VERIFY_TOKEN`
   - Suscríbete al campo **`messages`**.
4. Agrega `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` y (recomendado) `WHATSAPP_APP_SECRET` a las variables de Cloud Run.

---

## Conectar Cal.com real (Paso 6)

1. Crea una cuenta gratuita en https://cal.com y define un tipo de evento (p. ej. "Consulta inicial - 30 min").
2. En **Settings -> Developer -> API Keys**, genera una API Key (`cal_live_...`).
3. Copia el ID numérico de tu Event Type (`CALCOM_EVENT_TYPE_ID`) y configura `CALCOM_API_KEY` + `CALCOM_EVENT_TYPE_ID` en las variables de entorno.
4. Mientras no estén configuradas, el agente usa automáticamente un **calendario simulado** en memoria para que puedas probar reservas completas desde `/simulator`.

---

## Despliegue alternativo en VPS / Google Compute Engine (Paso 8)

```bash
cp .env.example .env
# Edita .env y actualiza tu dominio en Caddyfile
docker compose up -d --build
```
