# Informe Ejecutivo: Funcionamiento y Estrategias del Bot de Trading Spot

Este documento explica de forma clara y estructurada cómo opera el **Bot de Trading Algorítmico en Binance Spot**, cuáles son sus reglas de protección de capital, qué patrones horarios y semanales aprovecha, y cómo se ejecuta cada operación de principio a fin.

---

## 1. ¿Qué es el Bot y cuál es su filosofía?

Es un sistema automatizado conectado a la cuenta de **Binance Spot** que opera 24/7 con respaldo en la nube (**Supabase**) y supervisión en vivo mediante un **Dashboard Web** y alertas en **Telegram**.

Su filosofía se basa en tres principios fundamentales:

1. **Solo Mercado Spot (Cero Liquidaciones):** El bot compra criptomonedas reales (BTC, ETH, SOL, AVAX, BNB, XRP, NEAR, SUI, entre otras) sin apalancamiento. Los activos siempre pertenecen a la cuenta.
2. **Blindaje Spot Absoluto (Cero Ventas en Pérdida):** El sistema tiene una prohibición estricta en su núcleo: **nunca vende automáticamente en rojo**. Antes de ejecutar cualquier venta, verifica el costo real directamente contra el historial oficial de Binance; si la operación no genera ganancia neta real (descontando comisiones), la venta se bloquea.
3. **Equilibrio entre Automatización y Control Manual:** El bot analiza, filtra y ejecuta de forma autónoma, pero el operador puede ajustar objetivos en vivo desde el Dashboard o aceptar sugerencias dinámicas con un solo clic.

---

## 2. Ciclo de Vida de una Operación

```mermaid
flowchart LR
    A["1. Escaneo de Mercado"] --> B["2. Armado Trailing Buy"]
    B --> C["3. Semáforo de 5 Filtros"]
    C --> D["4. Compra en Binance Spot"]
    D --> E["5. Monitoreo y Smart DCA"]
    E --> F["6. Trailing Take Profit"]
    F --> G["7. Venta en Ganancia Neta"]
```

### Fase 1: Compra Quirúrgica (`Trailing Buy` + Semáforo de 5 Filtros)
El bot **no compra en medio de una caída libre** ("cuchillos cayendo"). Cuando detecta una moneda en zona de descuento:
1. **Rastreo del piso:** Arma una vigilancia y acompaña la caída registrando el precio más bajo alcanzado.
2. **Gatillo por rebote:** Solo considera comprar cuando el precio rebota desde ese mínimo (`+0.25%` a `+0.38%`).
3. **Semáforo de 5 Requisitos:** Para ejecutar la compra, valida simultáneamente:
   * **Rebote confirmado** desde el suelo rastreado.
   * **Vela de 5 minutos** verde o con mecha clara de absorción compradora.
   * **Flujo de órdenes (CVD):** Mayoría de volumen comprador real entrando al mercado.
   * **Libro de órdenes (OBI):** Presión favorable de compradores en la profundidad del libro.
   * **Ancla Bitcoin (BTC):** Bitcoin estable o girando al alza (evita comprar altcoins si BTC está desplomándose).

### Fase 2: Protección y Lotes Independientes
* Cada compra se registra como un **lote 100% aislado**.
* Si el mercado retrocede después de comprar, el bot **no entra en pánico ni vende en pérdida**. Espera el rebote o, si la caída es profunda y confirmada, despliega un refuerzo (**Smart DCA**) en un lote independiente que puede venderse en ganancia por separado sin quedar bloqueado por el lote anterior.

### Fase 3: Venta Inteligente (`Trailing Take Profit`)
El bot no vende a un precio fijo que corte las subidas fuertes; **persigue el punto más alto**:
1. **Activación por Rebote Mínimo:** El sistema espera a superar una ganancia mínima (desde `+0.68%` hasta `+1.50%` o más, según la moneda o la configuración manual del operador).
2. **Persecución de pico y Candados Cero Devolución:** Mientras el precio siga subiendo, el bot no vende; actualiza el pico máximo y va asegurando pisos escalonados para no devolver las ganancias acumuladas.
3. **Ejecución por Callback (Retroceso):** La venta se dispara automáticamente cuando el precio retrocede un pequeño porcentaje desde la cima (ej. `0.16% – 0.35%`).
4. **Escudo Anti-Venta Temprana:** Si el precio tiene un pequeño respiro pero los compradores institucionales siguen empujando fuerte (CVD alto sobre la media de 5m), el bot tolera un poco más de retroceso para no cerrar prematuramente una ola alcista.

---

## 3. Estrategias (Motores del Sistema)

| Motor | Objetivo | Cuándo se activa |
| :--- | :--- | :--- |
| **Cazador Trailing** (`trailing_rebound`) | Motor principal. Caza pisos confirmados y cobra en la cima con Trailing Take Profit. | Activo de forma continua (respetando ventanas horarias y calendario). |
| **Smart DCA** (`smart_dca`) | Refuerza una posición con un lote independiente cuando hay una caída profunda y confirmada. | Cuando una posición abierta sufre un descuento significativo en zona de piso. |
| **Cazador Weekend** (`cazador_weekend`) | Aprovecha la caída estructural de fin de semana para cosechar el rebote del domingo/inicio de semana. | Se auto-activa los fines de semana (sábado madrugada/mañana) y devuelve su presupuesto entre semana. |
| **Micro-Grid** (`micro_grid`) | Captura rebotes cortos y repetitivos dentro de canales laterales estrechos. | Opcional (manual desde el Dashboard cuando el mercado está plano). |

---

## 4. Comportamiento Dinámico Según Días y Horarios (Hora Colombia — COT)

El bot adapta automáticamente su presupuesto disponible, sus filtros de compra y su margen de salida según los patrones históricos detectados en el mercado cripto y los horarios de las bolsas internacionales (**Asia, Londres, Wall Street y futuros CME**).

### A. Patrón Semanal (Cuándo Cae, Hasta Cuándo Cae y Cuándo Sube)

| Ciclo Semanal | Inicio de Caída | Hasta Cuándo Cae (Fin del Drenaje) | Profundidad Típica | Cuándo Despierta el Alza | Comportamiento del Bot |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Fin de Semana** | **Viernes 12:00 – 2:00 PM** *(fondos cierran riesgo)* | **Sábado 12:30 AM – 12:00 PM** *(gran piso semanal, 82% prob.)* | `-3.5%` a `-6.0%` | **Domingo 5:30 – 11:30 PM** *(reapertura futuros CME)* | **Veda** desde viernes 2:00 PM. **Compra fuerte** sábado madrugada/mañana. **Cosecha** domingo noche. |
| **Lunes → Martes** | **Lunes 9:00 AM** *(barrido de apertura NY)* | **Lunes 1:30 PM** *(base final hasta 9:45 PM)* | `-2.5%` a `-4.3%` | **Martes desde 6:00 AM** *(**#1 día alcista**)* | Espera barrido AM; desde **lunes 6:15 PM** abre caja al 100% y relaja filtros para llegar comprado al martes. |
| **Miércoles → Jueves** | **Miércoles 12:30 AM** *(toma de ganancias + macro EE.UU.)* | **Miércoles 1:30 PM** *(mecha profunda; base hasta 9:45 PM)* | `-3.6%` a `-5.0%` | **Jueves desde 6:00 AM** *(**#2 día alcista**)* | Caza suelo en madrugada/mediodía y desde **miércoles 6:15 PM** acumula para cobrar en el alza del jueves. |
| **Ciclo Mensual** | **Día 26 del mes** *(cierre de mes / opciones)* | **Día 30 / 31** | Drenaje sostenido | **Días 1 al 5 del mes** *(inyección de liquidez)* | Más defensivo a fin de mes; en inicio de mes habilita pullbacks moderados incluso en martes y jueves. |

### B. Reloj Diario de 24 Horas (COT)

| Horario (COT) | Dinámica del Mercado | Acción del Bot |
| :--- | :--- | :--- |
| **12:30 AM – 4:00 AM** *(Pre-Londres)* | Cae por bajo volumen nocturno hasta las 3–4 AM. | 🟢 **Piso #1:** Libera **100% de caja** para cazar suelos nocturnos. |
| **6:00 AM – 9:00 AM** *(Londres / Pre-NY)* | Impulso europeo antes de Wall Street. | 🏆 **Techo #1:** Prioriza cosechar ganancias antes de las 9:00 AM. |
| **9:00 AM – 11:30 AM** *(Apertura NY)* | Apertura de Wall Street (9:30 AM); alta volatilidad y barridos falsos. | ⏸️ **Pausa Matutina:** Detiene compras estándar *(solo entra en desplomes extremos)*. |
| **11:30 AM – 1:30 PM** *(Mediodía NY)* | Termina la sacudida matutina y se forma el suelo del día. | 🟢 **Piso #2:** Libera **100% de caja** para entrar en descuento. |
| **3:15 PM – 4:15 PM** *(Pre-Cierre NY)* | Último empuje antes del cierre bursátil en EE.UU. | 🏆 **Techo #2:** Ajusta Trailing para asegurar ganancias y reserva liquidez. |
| **4:15 PM – 6:15 PM** *(Cierre NY)* | Drenaje institucional de las 5:00 PM. | ⏸️ **Pausa de Cierre:** Compras estándar detenidas. |
| **6:15 PM – 9:45 PM** *(Pre-Asia)* | Enfriamiento post-NY antes de Tokio/Hong Kong. | 🟢 **Piso #3:** Caza pisos *(Lunes y Miércoles noche activa acumulación Pre-Expansión)*. |
| **10:30 PM – 12:30 AM** *(Apertura Asia)* | Impulso inicial asiático. | 🏆 **Techo #3:** Cosecha antes del barrido de medianoche. |

---

## 5. Anatomía del Mercado: Probabilidades Históricas (5.5 Años), Engaños y Por Qué Cae

Las reglas del bot no son intuiciones: nacen del análisis estadístico de **5.5 años de historial real en Binance (2021–2026 | 2,148 días y 150 fines de semana)** que se repitió en mercados alcistas, bajistas y laterales.

### A. Mapa de Probabilidades Detectadas

| Patrón / Ventana (COT) | Probabilidad Histórica | Movimiento Típico | Qué Significa en la Práctica |
| :--- | :---: | :---: | :--- |
| **Piso de Sábado (12:30 AM – 12:00 PM)** | **82%** de probabilidad de marcar el suelo del fin de semana | `-3.5%` a `-6.0%` | Es la ventana más confiable de toda la semana para comprar barato tras el drenaje del viernes. |
| **Rebote Dominical CME (Dom 5:30 – 11:30 PM)** | **72%** de probabilidad de rebote alcista | `+1.5%` a `+3.5%` | Al reabrir futuros institucionales en Chicago, el capital regresa y levanta el precio desde el piso del sábado. |
| **Barrido de Lunes Mañana (Lun 9:00 AM – 1:30 PM)** | **85%** de los lunes barren hacia abajo | `-2.72%` BTC / `-4.28%` SOL | Casi siempre liquida a los compradores apresurados del domingo/lunes temprano antes del alza real del martes. |
| **Expansión de Martes (#1 Día Alcista)** | **#1** en rendimiento semanal en 5.5 años | Hasta `+5.87%` en altcoins líderes | El mejor día de la semana para **vender en la cima**, no para perseguir compras arriba. |
| **Sacudón de Miércoles** | **59.6%** de probabilidad de día rojo *(solo 40.4% verdes)* | `-3.61%` BTC / `-4.61%` altcoins | Deja la mecha bajista más profunda de la semana; limpia el mercado para el rebote del jueves. |
| **Expansión de Jueves (#2 Día Alcista)** | **#2** en rendimiento semanal en 5.5 años | Hasta `+5.51%` en altcoins líderes | Segundo gran día de cosecha en cima antes de la veda del viernes. |
| **Rebote de Londres (3:00 – 9:00 AM)** | **64% – 71%** de tasa de acierto tras el piso de madrugada | `+1.0%` a `+2.5%` | Comprar el barrido nocturno (12:30–4:00 AM) y cobrar con la apertura europea tiene la mayor tasa de acierto intradía. |
| **Fin de Mes (Días 26 al 31)** | **~60%** de días rojos *(solo 40.1%–45.5% verdes)* | Drenaje sostenido | Vencimiento mensual de opciones (Deribit/CME) y cierre contable de fondos. |
| **Inicio de Mes (Días 1 al 5)** | **53.0% – 54.6%** de días verdes *(mechas iniciales `-2.98%`)* | Inyección alcista | Entrada de liquidez fresca por nóminas, aportes a fondos y nuevos presupuestos mensuales. |

---

### B. Los Grandes Engaños Institucionales (Por Qué Cae el Mercado en Esas Horas)

Entender **por qué** ocurren estas caídas evita caer en las trampas donde la mayoría de los operadores pierden dinero:

#### 1. El Engaño del Domingo Noche / Lunes Mañana ("Falso Alza para Liquidar Apresurados" — 85% prob.)
* **Cómo funciona la trampa:** El domingo a las **5:00 PM COT** reabren los futuros de Bitcoin en el CME (Chicago) y el precio suele arrancar con una subida llamativa (72% de las veces). Muchos operadores minoristas ven velas verdes el domingo noche o lunes temprano y compran con prisa creyendo que "ya se escapó el tren".
* **El golpe:** Al abrir Wall Street el **lunes entre las 9:00 AM y 1:30 PM COT**, las instituciones empujan el precio hacia abajo (`-2.7%` a `-4.3%`) para **cerrar el hueco (*gap*) del CME y liquidar a los compradores apalancados** que entraron arriba.
* **Cómo nos protege el bot:** Bloquea compras en la apertura del lunes, espera a que termine el barrido y **desde las 6:15 PM del lunes** acumula en descuento para cobrar en el alza real del **Martes**.

#### 2. La Trampa de Apertura de Wall Street (9:00 AM – 11:30 AM COT)
* **Por qué ocurre:** La bolsa de EE.UU. abre a las **9:30 AM COT**. En los primeros 90 minutos confluyen noticias económicas, órdenes pendientes de fondos y algoritmos de alta frecuencia que generan **falsos rompimientos (*wick hunts*)** para barrer *stop losses* arriba y abajo.
* **Cómo nos protege el bot:** Activa la **Pausa Matutina (9:00 – 11:30 AM)**; no persigue velas en ese caos y espera a que el precio forme su piso real del mediodía (**11:30 AM – 1:30 PM COT**).

#### 3. El Drenaje del Cierre de Wall Street (4:15 PM – 6:15 PM COT)
* **Por qué ocurre:** Entre las 4:00 PM y 5:00 PM COT, los escritorios institucionales en Nueva York cierran posiciones intradía y ajustan márgenes, generando ventas técnicas en bloque antes de pasar la batuta a Asia.
* **Cómo nos protege el bot:** Primero **cosecha ganancias** antes del cierre (**3:15 – 4:15 PM**) y luego entra en **Pausa de Cierre (4:15 – 6:15 PM)** para no comprar en medio de esa liquidación.

#### 4. La Caída de Fin de Semana (Viernes 12:00 PM → Sábado 12:00 PM — 82% prob.)
* **Por qué ocurre:** Los bancos y fondos tradicionales no operan sábados ni domingos; desde el **viernes al mediodía** reducen exposición para no asumir riesgo sin cobertura durante 48 horas. Al retirarse la liquidez institucional, el mercado queda liviano y cede hasta marcar su piso en la **madrugada/mañana del sábado (12:30 AM – 12:00 PM)**.
* **Cómo nos protege el bot:** Activa la **Veda de Viernes (2:00 PM)** para no quedar atrapado en toda la caída, y despliega `Cazador Weekend` recién el sábado en la madrugada cuando la presión vendedora se agota.

#### 5. El Sacudón del Miércoles (Solo 40.4% días verdes)
* **Por qué ocurre:** Tras el rally del martes, los grandes fondos toman utilidades el miércoles, día que además concentra decisiones clave de EE.UU. (Reserva Federal / FOMC, actas, datos de inflación y empleo). El resultado suele ser una caída brusca de `-3.6%` a `-4.6%` que asusta al mercado justo antes de que el **Jueves** dispare el segundo mayor rebote semanal.
* **Cómo nos protege el bot:** Aprovecha el suelo del miércoles (madrugada, mediodía y **acumulación nocturna desde 6:15 PM**) para amanecer comprado y cosechar el jueves.

#### 6. El Barrido Nocturno Pre-Londres (12:30 AM – 4:00 AM COT)
* **Por qué ocurre:** Es la franja de menor liquidez global (EE.UU. dormido y Europa aún cerrada). Con poco capital, los grandes jugadores empujan el precio brevemente hacia abajo para barrer órdenes de protección y llenar sus propias compras antes de que Londres abra a las **3:00 AM COT**.
* **Cómo nos protege el bot:** Libera el 100% de la caja en esta ventana para comprar junto con la absorción de Londres (**64% – 71% de acierto** en el rebote matutino de 6:00 – 9:00 AM).

---

## 6. Control Híbrido: Dashboard Web y Telegram

Cada operación abierta se visualiza en una **tarjeta interactiva (Card)** dentro del Dashboard Web, sincronizada en tiempo real con el servidor:

* **Rebote Mínimo (Objetivo de Ganancia):** Muestra la sugerencia calculada por el bot según la moneda (ej. `+1.0%` en BTC, `+1.25%` en ETH, `+1.5%` en altcoins, `+2.5%` en memecoins) con botón **`⚡ Usar Sugerido`** y botones manuales rápidos (`+0.8%`, `+1.2%`, `+1.5%`, `+2.0%`, `+2.8%`).
* **Respiro Trailing (Callback):** Permite aceptar el margen sugerido o elegir manualmente cuánto retroceso tolerar desde el pico (`0.25%`, `0.35%`, `0.45%`, `0.55%`).
* **Asegurar Pico:** Permite fijar manualmente un piso de ganancia garantizada si la moneda ya está en verde.
* **Alertas y Comandos en Telegram:** Notifica en tiempo real cada vigilancia armada, compra ejecutada, pico alcanzado y venta cerrada en USDT y COP.

---

## 7. Glosario Rápido para Lectores No Técnicos

* **Spot:** Compra directa de criptomonedas con saldo propio (sin préstamos ni riesgo de perder la cuenta por liquidación).
* **Trailing Buy:** Herramienta que espera a que una caída termine y compra solo cuando el precio empieza a rebotar.
* **Trailing Take Profit:** Herramienta que acompaña una subida sin techo fijo y vende automáticamente solo cuando el precio empieza a devolverse desde su punto más alto.
* **Callback:** Porcentaje de retroceso desde el pico máximo necesario para disparar la venta en ganancia.
* **Smart DCA:** Compra adicional planificada a un precio más bajo para aprovechar caídas fuertes con un lote separado.
* **RSI:** Indicador que mide si una moneda está barata (*sobrevendida*) o cara (*sobrecomprada*).
* **CVD (Flujo de Órdenes):** Mide si en los últimos minutos predomina el dinero comprador o el vendedor real en Binance.
* **CME:** Mercado regulado de futuros de Bitcoin en Chicago; su reapertura los domingos a las 5:00 PM COT suele activar movimientos fuertes.
