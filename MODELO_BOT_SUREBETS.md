# Blueprint de Negocio y Lógica Técnica: Bot de Arbitraje Deportivo (*Surebets*)

Este documento define el **modelo de negocio**, la **matemática exacta**, las **reglas de protección** y la **arquitectura técnica** para construir un bot automatizado en **TypeScript + Telegram + Supabase** capaz de detectar oportunidades de arbitraje deportivo (*surebets*) en tiempo real.

---

## 1. Modelo de Negocio (Doble Fuente de Ingresos)

Este proyecto combina **flujo diario propio** con un **modelo SaaS escalable** que no depende de la volatilidad del mercado cripto:

### Vía 1: Operación Propia (Flujo Diario Constante)
* **Objetivo:** Generar ganancias pequeñas y recurrentes (`+1.5%` a `+5.0%` por evento) cubriendo todos los resultados posibles de un partido cuando dos casas de apuestas tienen cuotas desfasadas.
* **Proyección conservadora (capital rotativo):**
  * Con **`$200 USD`** haciendo 2 a 3 *surebets* al día (~`2.5%` promedio): **`$10 – $15 USD/día`** (`~$40,000 – $60,000 COP/día`).
  * Con **`$500 USD`**: **`$20 – $35 USD/día`**.
* **Liquidez rápida:** Los partidos de fútbol o NBA duran ~2 horas; el capital regresa liberado el mismo día para rotarse nuevamente.

### Vía 2: Canal VIP de Alertas en Telegram (Ingresos Recurrentes sin Riesgo)
* **Objetivo:** Monetizar el mismo escáner vendiendo acceso a un canal privado de Telegram donde el bot publica las *surebets* listas con los montos calculados.
* **Estructura de precios sugerida:**
  * Plan Mensual: **`$10 – $20 USD/mes`** (`$40,000 – $80,000 COP/mes`).
  * Con **30 suscriptores** a `$15 USD/mes`: **`$450 USD/mes`** (`$15 USD/día` pasivos con **0% de riesgo de capital**).
  * Con **100 suscriptores**: **`$1,500 USD/mes`**.

---

## 2. Fundamento Matemático del Bot

### A. Detección de Arbitraje
Para un mercado con $n$ resultados mutuamente excluyentes (ej. **2 vías:** *Más de 2.5 goles* vs. *Menos de 2.5 goles*; o **3 vías:** *Local / Empate / Visitante*), con las mejores cuotas disponibles $C_1, C_2, \dots, C_n$ entre distintas casas:

$$S = \sum_{i=1}^{n} \frac{1}{C_i}$$

* Si **$S < 1$**, **EXISTE ARBITRAJE**.
* El porcentaje de ganancia garantizada (**ROI**) es:

$$\text{ROI (\%)} = \left(\frac{1}{S} - 1\right) \times 100$$

### B. Cálculo de Montos (*Stakes*) y Redondeo Anti-Detección
Dado un capital total $B$ destinado a la operación (ej. `$100 USD`):

$$\text{Stake}_i = B \times \frac{1 / C_i}{S}$$

**Regla de Redondeo Seguro (Anti-Limitación):**
Nunca se deben apostar decimales sospechosos (`$48.81` y `$51.19`). El bot redondea cada *stake* al entero (o múltiplo de `$5.000 COP`) más cercano y **verifica automáticamente** que:

$$\min_{i} \left(\text{StakeRedondeado}_i \times C_i\right) - \sum \text{StakeRedondeado}_i > 0$$

Si tras redondear todos los escenarios siguen dejando ganancia neta positiva, la alerta se aprueba.

---

## 3. Arquitectura del Sistema

```mermaid
flowchart LR
    A["Scheduler Inteligente"] --> B["The Odds API / Feed de Cuotas"]
    B --> C["Motor Matemático Surebets"]
    C --> D["Filtros de Seguridad y Reglas"]
    D --> E["Control Anti-Duplicados (Supabase)"]
    E --> F["Bot de Telegram (Alerta + Calculadora)"]
    F --> G["Operador / Canal VIP"]
```

### Stack Tecnológico Recomendado
* **Backend / Motor:** Node.js + TypeScript (misma base del proyecto actual).
* **Fuente de Cuotas:** **The Odds API** (plan gratuito de 500 peticiones/mes para MVP; planes pagos desde `$30 USD/mes` para escaneo continuo).
* **Base de Datos:** **Supabase** (guardar historial de *surebets*, registro de ganancias reales, configuración de banca y gestión de suscriptores VIP).
* **Interfaz:** **Telegram Bot** (`grammY` o API nativa) con botones interactivos.

---

## 4. Lógica Exacta que Debe Llevar el Bot

### Paso 1: Configuración Base (`.env` / Supabase)
* `DEFAULT_BANKROLL_USD`: Banca por operación (ej. `100`).
* `ALLOWED_BOOKMAKERS`: Lista exacta de casas donde tienes cuenta activa y sin impuestos ocultos (ej. `pinnacle`, `bet365`, `stake`, `1xbet`, `betsson`, `codere`, `wplay`).
* `MIN_PROFIT_PCT`: **`1.5%`** (evita gastar tiempo por centavos).
* `MAX_PROFIT_PCT`: **`12.0%`** (descarta errores evidentes de cuota o *palps* que las casas suelen anular después).
* `MIN_MINUTES_TO_START`: **`15`** (evita partidos a punto de iniciar donde las cuotas cambian cada segundo).

### Paso 2: Selección de Mercados Seguros (Pre-Partido)
Para evitar discrepancias de reglamento entre casas, el bot inicia únicamente con mercados estandarizados:
1. **Fútbol (90 minutos reglamentarios):**
   * `totals` (Más / Menos 2.5 goles, 1.5 goles, 3.5 goles).
   * `btts` (Ambos equipos anotan: Sí / No).
   * `h2h` (Ganador 1X2 — arbitraje de 3 vías).
2. **Baloncesto (NBA / Euroliga):**
   * `h2h` (Ganador incluyendo prórroga — verificar que ambas casas incluyan prórroga).
   * `totals` (Más / Menos puntos totales).
3. **Bloqueado en MVP:** Tenis *(por riesgo de reglas distintas ante retiro por lesión)* y apuestas *En Vivo* *(requieren ejecución en < 5 segundos)*.

### Paso 3: Motor de Detección (`findSurebets`)
Por cada partido y cada mercado:
1. Agrupa todas las cuotas de las casas en `ALLOWED_BOOKMAKERS`.
2. Para cada resultado posible (ej. *Over 2.5* y *Under 2.5*), selecciona la **cuota más alta** y guarda el nombre de la casa que la ofrece.
3. Descarta el par si ambas cuotas más altas pertenecen a la **misma casa**.
4. Calcula $S = \sum (1 / C_i)$.
5. Verifica que $S < 1$ y que el ROI esté entre `MIN_PROFIT_PCT` (`1.5%`) y `MAX_PROFIT_PCT` (`12.0%`).
6. Calcula los *stakes* redondeados y valida que **todos los escenarios terminen en verde**.
7. Identifica cuál es la **casa prioritaria** (la de cuota más desfasada/blanda respecto al promedio del mercado) para indicarte **en cuál apostar primero**.

### Paso 4: Filtro Anti-Spam (Deduplicación)
* Genera una huella única: `hash = eventId + market + bookmakerA + bookmakerB + Math.round(roi * 10)`.
* Si ese mismo `hash` ya se notificó en los últimos **20 minutos**, no vuelve a enviar alerta (salvo que el ROI haya mejorado al menos `+0.5%`).

### Paso 5: Formato de la Alerta en Telegram
```text
🔥 SUREBET DETECTADA: +3.42% GARANTIZADO

⚽ Fútbol | Premier League
🆚 Arsenal vs. Chelsea
🕒 Inicia en: 42 min (14:30 COT)
📊 Mercado: Más / Menos 2.5 Goles

1️⃣ APOSTAR PRIMERO (cuota desfasada):
   • Casa: Betsson
   • Selección: Más de 2.5 goles @ 2.15
   • Monto: $48 USD (≈ $192.000 COP)

2️⃣ CUBRIR ENSEGUIDA:
   • Casa: Pinnacle
   • Selección: Menos de 2.5 goles @ 2.02
   • Monto: $52 USD (≈ $208.000 COP)

💰 Inversión total: $100 USD
✅ Retorno asegurado: $103.20 – $105.04 USD (+$3.20 a +$5.04 USD)

[ ✅ Ya la operé ]  [ 🧮 Cambiar monto ]  [ ❌ Ignorar ]
```

---

## 5. Protocolo Operativo y Control de Riesgos

| Riesgo | Cómo lo previene el sistema y el operador |
| :--- | :--- |
| **Cambio de cuota antes de cubrir la pata 2** | Tener ambas casas abiertas con saldo previo y **apostar siempre primero en la casa lenta/desfasada** que marca el bot. |
| **Limitación de cuenta por la casa** | Redondeo automático a números enteros, operar solo **ligas principales** y evitar cuotas absurdas (`> 12%` ROI). |
| **Impuestos o comisiones locales** | Incluir en `ALLOWED_BOOKMAKERS` solo casas cuyas condiciones de depósito/retiro no absorban el margen (ej. casas en USDT + locales verificadas). |
| **Consumo excesivo de créditos API** | Escaneo inteligente por franja horaria: cada 2–3 min en horas pico deportivas (fines de semana y tardes) y cada 15–30 min en madrugada. |

---

## 6. Hoja de Ruta de Construcción (MVP)

* **Fase 1 — Prototipo Funcional (1 a 2 días):**
  * Crear servicio `surebet-scanner.ts` conectado a **The Odds API** (plan gratuito).
  * Motor matemático + redondeo seguro + envío de alertas a tu Telegram personal.
* **Fase 2 — Control y Métricas (Semana 1):**
  * Botones en Telegram (`✅ Ya la operé`, `🧮 Recalcular con $50 / $100 / $200`).
  * Guardado en **Supabase** para llevar contabilidad diaria de ganancias reales en USD y COP.
* **Fase 3 — Escalado a Canal VIP (Semana 2–4):**
  * Reenvío automático al canal privado de suscriptores + gestión de membresías mensuales.
