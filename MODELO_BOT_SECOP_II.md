# Blueprint de Negocio y Lógica Técnica: Bot SaaS de Licitaciones SECOP II con IA

Este documento detalla el **modelo de negocio B2B**, la **arquitectura técnica**, la **fuente oficial verificada de datos** y la **lógica exacta** para construir una plataforma SaaS de alertas inteligentes de contratación estatal (**SECOP II Colombia**) usando **Node.js/NestJS, TypeScript, Supabase, Gemini IA y Telegram/WhatsApp**.

---

## 1. Propuesta de Valor (El Dolor que Resolvemos)

Todos los días, alcaldías, hospitales, colegios, gobernaciones y entidades nacionales publican cientos de procesos en **SECOP II** por miles de millones de pesos (software, computadores, mantenimiento, obras civiles, dotaciones, insumos médicos, transporte, papelería, etc.).

* **El problema del empresario:** Buscar manualmente en SECOP II es lento y complejo. Muchos procesos de *Mínima Cuantía* (`$10M – $80M COP`) **cierran en 24 a 48 horas**, por lo que las pymes pierden contratos simplemente por no enterarse a tiempo.
* **Nuestra solución:** Un **Agente de IA** que lee SECOP II todo el día, filtra exactamente lo que encaja con cada empresa (eliminando basura y falsos positivos), resume el contrato en 4 líneas claras y lo envía al instante por **WhatsApp o Telegram** con el link directo para ofertar.

---

## 2. Modelo de Negocio y Proyección Financiera

### Planes de Suscripción (Mensual Recurrente — B2B)

| Plan | Precio Mensual | Qué Incluye | Cliente Objetivo |
| :--- | :---: | :--- | :--- |
| **Trial Gratis** | `$0` *(7 días)* | Alertas reales durante 1 semana para demostrar valor. | Cualquier pyme o contratista. |
| **Plan Pyme** | **`$99.000 COP/mes`** *(~$25 USD)* | 1 sector/perfil, alertas diarias en Telegram/WhatsApp, filtro por departamento y presupuesto. | Independientes y microempresas. |
| **Plan Empresa Pro** | **`$199.000 COP/mes`** *(~$50 USD)* | Múltiples sectores y códigos UNSPSC, **análisis y resumen con IA**, alertas en tiempo real, botón de favoritos y seguimiento de cierres. | Pymes licitadoras activas. |
| **Plan Agencia / Consultor** | **`$350.000 COP/mes`** *(~$88 USD)* | Hasta 5 perfiles de clientes distintos + reportes semanales en PDF/Excel. | Consultores y abogados de contratación pública. |

### Economía del Negocio (Margen > 90%)
* **Costos fijos mensuales:** Servidor (`$5 – $10 USD`) + Supabase (Plan Free/Pro) + API oficial `datos.gov.co` (**`$0` gratis**) + Gemini Flash (`~$2 – $5 USD` para miles de resúmenes).
* **Proyección realista:**
  * **10 clientes** (promedio `$150.000 COP`): **`$1.500.000 COP/mes`** (`~$375 USD/mes`).
  * **25 clientes** (promedio `$150.000 COP`): **`$3.750.000 COP/mes`** (`~$940 USD/mes`).
  * **Cero riesgo de capital propio** y flujo de caja predecible todos los meses.

### Estrategia de Ventas (Conversión Rápida)
1. Contactar pymes por LinkedIn, Instagram, directorio de Cámaras de Comercio o conocidos que ya venden a empresas/Estado.
2. **Oferta sin fricción:** *"Dime qué vende tu empresa y en qué ciudades trabajas; mi bot te manda gratis durante 7 días por WhatsApp/Telegram las licitaciones del Estado que salgan para ti."*
3. Cuando el dueño recibe un proceso real de `$45 millones COP` en su ciudad que no había visto, suscribirse por `$99k – $199k COP/mes` se vende solo.

---

## 3. Fuente Oficial de Datos Verificada (Gratis y Legal)

El portal de **Datos Abiertos de Colombia (`datos.gov.co`)** expone el dataset oficial **SECOP II — Procesos de Contratación** vía API REST (Socrata SoQL):

* **Endpoint verificado:**
  `https://www.datos.gov.co/resource/p6dx-8zbt.json`
* **Autenticación:** Pública y gratuita *(se recomienda registrar un `X-App-Token` gratuito en `datos.gov.co` para evitar límites de tasa en producción)*.
* **Campos clave del JSON oficial:**
  * `id_del_proceso`: Identificador único del proceso (ej. `CO1.REQ.6690779`).
  * `entidad` / `departamento_entidad` / `ciudad_entidad`: Quién contrata y dónde.
  * `nombre_del_procedimiento` y `descripci_n_del_procedimiento`: Objeto completo del contrato.
  * `precio_base`: Presupuesto oficial en COP.
  * `modalidad_de_contratacion`: Mínima cuantía, Selección abreviada, Licitación pública, Concurso de méritos, etc.
  * `fase`: Filtrar únicamente procesos activos (ej. `Presentación de oferta`).
  * `fecha_de_publicacion_del` y `fecha_de_recepcion_de`: Fecha de publicación y fecha límite de cierre.
  * `codigo_principal_de_categoria`: Código estándar **UNSPSC**.
  * `urlproceso`: Enlace directo al proceso en SECOP II.

---

## 4. Arquitectura del Sistema

```mermaid
flowchart LR
    A["Cron Scheduler (Cada 30-60 min)"] --> B["API Oficial datos.gov.co (SECOP II)"]
    B --> C["Motor de Pre-Filtro (Reglas Duras)"]
    C --> D["Agente Gemini IA (Score + Resumen)"]
    D --> E["Control Anti-Duplicados (Supabase)"]
    E --> F["Despachador Telegram / WhatsApp"]
    F --> G["Empresas Suscritas"]
    H["Webhook Wompi / MercadoPago"] --> E
```

---

## 5. Lógica de Negocio Paso a Paso

### Fase 1: Ingesta Incremental de Procesos
Cada **30 a 60 minutos** (en horario laboral 6:00 AM – 8:00 PM COT), el bot ejecuta una consulta SoQL contra `datos.gov.co`:
* Trae únicamente procesos con `fecha_de_publicacion_del >= ultimo_timestamp_guardado`.
* Filtra `fase = 'Presentación de oferta'` (ignora procesos ya cerrados, adjudicados o borrador).
* Excluye por defecto `Contratación directa` (donde no hay competencia abierta), salvo que el cliente la solicite explícitamente.
* Guarda los procesos nuevos en la tabla `secop_processes` de Supabase.

### Fase 2: Pre-Filtro Rápido por Cliente (Costo `$0` en IA)
Antes de gastar tokens de IA, cruza cada proceso nuevo contra todos los perfiles activos en `client_profiles`:
1. **Ubicación:** Verifica que `departamento_entidad` esté en la lista del cliente (o que tenga activado *"Todo Colombia"*).
2. **Presupuesto:** Verifica `precio_base >= min_budget_cop` y `precio_base <= max_budget_cop`.
3. **Modalidad:** Verifica que coincida con las modalidades de interés del cliente (ej. *Mínima Cuantía*, *Selección Abreviada*, *Licitación Pública*).
4. **Coincidencia de Objeto:**
   * Coincide el prefijo del código **UNSPSC** (`codigo_principal_de_categoria`), **O**
   * Contiene al menos una de las `keywords_include` del cliente y **ninguna** de las `keywords_exclude`.

### Fase 3: Validación Semántica y Resumen con Gemini IA
Solo los procesos que pasan el Pre-Filtro van a **Gemini 2.5 Flash** con un *prompt* estructurado (respuesta JSON):
* **Entrada a la IA:** Descripción del negocio del cliente + texto completo de `nombre_del_procedimiento` y `descripci_n_del_procedimiento` + presupuesto + entidad.
* **Salida JSON de la IA:**
  ```json
  {
    "compatible": true,
    "score": 92,
    "resumen": "La Alcaldía requiere mantenimiento preventivo y correctivo de 40 computadores y red LAN durante 6 meses.",
    "razon": "Coincide directamente con servicios de soporte TI e infraestructura.",
    "alerta_urgencia": "Cierra en menos de 48 horas"
  }
  ```
* **Regla de disparo:** Solo se notifica al cliente si `compatible === true` y `score >= 75`. Esto elimina el 90% del ruido que sufren las plataformas tradicionales.

### Fase 4: Deduplicación y Envío Interactivo (Telegram / WhatsApp)
1. Verifica en la tabla `sent_alerts` que el par `(client_id, id_del_proceso)` no haya sido enviado antes.
2. Envía la alerta limpia al chat del cliente:

```text
🏛️ LICITACIÓN COMPATIBLE (92%)

🏢 Entidad: Alcaldía de Envigado (Antioquia)
💰 Presupuesto: $68.500.000 COP
📋 Modalidad: Mínima Cuantía
⏳ Cierre: 06/12/2026 - 5:00 PM

🧠 Resumen IA:
Mantenimiento preventivo y correctivo de 40 equipos de cómputo
y red local durante 6 meses.

🔗 Ver en SECOP II: https://community.secop.gov.co/...

[ ⭐ Guardar Favorita ]  [ 👎 No aplica a mi negocio ]
```

3. **Aprendizaje continuo:** Si el cliente presiona **`👎 No aplica a mi negocio`**, el bot guarda ese feedback en Supabase y lo incluye en futuras evaluaciones de Gemini para afinar cada vez más la precisión de ese cliente.

### Fase 5: Gestión Automática de Pagos y Suscripciones
* **Onboarding por Bot:** El nuevo usuario entra a Telegram, responde 4 preguntas guiadas (nombre de empresa, qué vende, departamentos, presupuesto) y **se activa automáticamente su Trial de 7 días**.
* **Cobro recurrente:** Integración con **Wompi / MercadoPago** mediante link de pago automático al día 6 del trial.
* **Control de vigencia:** Un *cron* diario revisa `expires_at` en Supabase:
  * 3 días antes: envía recordatorio con link de renovación.
  * Al vencer sin pago: cambia `status = 'paused'` automáticamente hasta que renueve.

---

## 6. Esquema de Base de Datos (Supabase / PostgreSQL)

1. **`clients`**: `id`, `company_name`, `contact_name`, `telegram_chat_id`, `whatsapp_phone`, `plan` (`trial` | `pyme` | `pro` | `agency`), `status` (`active` | `paused`), `expires_at`, `created_at`.
2. **`client_profiles`**: `id`, `client_id`, `business_description`, `keywords_include[]`, `keywords_exclude[]`, `unspsc_prefixes[]`, `departments[]`, `min_budget_cop`, `max_budget_cop`, `modalities[]`.
3. **`secop_processes`**: `id_del_proceso` (PK), `entidad`, `departamento`, `ciudad`, `objeto`, `precio_base`, `modalidad`, `fase`, `fecha_publicacion`, `fecha_cierre`, `url_proceso`, `raw_json`.
4. **`sent_alerts`**: `id`, `client_id`, `id_del_proceso`, `ai_score`, `ai_summary`, `user_feedback` (`saved` | `irrelevant` | `null`), `sent_at`.
5. **`payments`**: `id`, `client_id`, `provider` (`wompi` | `mercadopago`), `amount_cop`, `status`, `period_days`, `created_at`.

---

## 7. Hoja de Ruta para Lanzar el MVP (7 Días)

* **Días 1–2 (Motor Core):** Script en TypeScript que consulta `datos.gov.co/resource/p6dx-8zbt.json`, aplica el pre-filtro y evalúa compatibilidad con Gemini 2.5 Flash.
* **Días 3–4 (Bot de Telegram + Supabase):** Registro guiado (`/start`) para crear el perfil de empresa, guardar en Supabase y recibir alertas en vivo con botones interactivos.
* **Días 5–6 (Prueba con 5 Empresas Reales):** Ofrecer el trial gratis de 7 días a 5 conocidos/pymes locales de distintos sectores (TI, construcción, suministros) para pulir el *prompt* de IA.
* **Día 7 (Cobros):** Conectar links de pago de **Wompi / MercadoPago** y automatizar renovaciones.
