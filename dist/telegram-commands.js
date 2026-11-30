import fs from "fs";
/**
 * Escucha mensajes de Telegram (long polling) y responde comandos.
 * SOLO responde al TELEGRAM_CHAT_ID configurado; ignora a cualquier otra persona.
 */
export class TelegramCommands {
    handler;
    token = process.env.TELEGRAM_BOT_TOKEN || "";
    chatId = process.env.TELEGRAM_CHAT_ID || "";
    offset = 0;
    constructor(handler) {
        this.handler = handler;
    }
    api(m) {
        return `https://api.telegram.org/bot${this.token}/${m}`;
    }
    async start() {
        if (!this.token || !this.chatId)
            return;
        try {
            // Registrar menú limpio y oficial de comandos en Telegram
            const commands = [
                // 🧠 Agente IA & Toma de Decisiones
                { command: "ai", description: "🧠 Consultar al Agente IA (ej: /ai ¿qué opinas?)" },
                { command: "decision", description: "🧭 Auditoría IA de decisiones en tiempo real" },
                { command: "recomendacion", description: "🎯 Recomendación de compra con ranking IA" },
                { command: "benchmark", description: "🤖 Auditoría IA: Caída vs Cierre del Viernes" },
                { command: "estrategia", description: "🏛️ Régimen de calendario y plan de liquidez" },
                // 📊 Estados y Balance
                { command: "posiciones", description: "📦 Posiciones vivas y progreso de Trailing TP" },
                { command: "estado", description: "📊 Diagnóstico general de salud del bot" },
                { command: "balance", description: "💼 Saldos en Binance Spot (USDT y monedas)" },
                { command: "reporte", description: "📈 Ganancias netas cerradas y Win Rate" },
                { command: "radar", description: "📡 Escáner de precios, suelos y RSI en vivo" },
                // 🎯 Operaciones y Control
                { command: "comprar", description: "🛒 Compra manual Spot (ej: /comprar sui 35)" },
                { command: "vender", description: "💰 Vender posición a mercado (ej: /vender eth)" },
                { command: "piso", description: "🔒 Fijar piso de ganancia (ej: /piso eth 1.5)" },
                { command: "pausa", description: "⏸️ Pausar compras automáticas" },
                { command: "reanudar", description: "▶️ Reanudar compras automáticas" },
                { command: "menu", description: "📋 Ver este menú de comandos disponibles" }
            ];
            await fetch(this.api("setMyCommands"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ commands })
            });
            // Descartar mensajes viejos pendientes
            const old = await (await fetch(this.api("getUpdates?offset=-1"))).json();
            if (old.result?.length)
                this.offset = old.result[0].update_id + 1;
            this.loop();
        }
        catch (e) {
            console.error("Error iniciando TelegramCommands:", e.message);
        }
    }
    async sendMessageChunk(text) {
        if (!text || !text.trim())
            return;
        try {
            const res = await fetch(this.api("sendMessage"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ chat_id: this.chatId, text, parse_mode: "HTML" }),
            });
            const data = await res.json();
            if (!data.ok) {
                // Si falló el parseo HTML, reenviar texto plano
                const plain = text.replace(/<[^>]*>/g, "");
                await fetch(this.api("sendMessage"), {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ chat_id: this.chatId, text: plain }),
                });
            }
        }
        catch (err) {
            console.error("Error enviando mensaje a Telegram:", err.message);
        }
    }
    async loop() {
        while (true) {
            try {
                const res = await fetch(this.api(`getUpdates?timeout=25&offset=${this.offset}`));
                const data = await res.json();
                for (const u of data.result ?? []) {
                    this.offset = u.update_id + 1;
                    // 1. Manejo de botones interactivos (Inline Keyboard Callback Queries)
                    if (u.callback_query) {
                        const cb = u.callback_query;
                        const fromChatId = String(cb.message?.chat?.id || cb.from?.id);
                        if (fromChatId !== this.chatId)
                            continue;
                        const callbackData = (cb.data || "").trim();
                        if (callbackData) {
                            console.log(`📱 Telegram BOTÓN pulsado: ${callbackData}`);
                            // Confirmar recepción al cliente de Telegram para apagar el relojito
                            try {
                                await fetch(this.api("answerCallbackQuery"), {
                                    method: "POST",
                                    headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify({ callback_query_id: cb.id })
                                });
                            }
                            catch { }
                            let reply = "";
                            try {
                                reply = await this.handler(callbackData);
                            }
                            catch (handlerErr) {
                                console.error("Error en handler de botón Telegram:", handlerErr.message);
                                reply = `⚠️ Error procesando botón: ${handlerErr.message}`;
                            }
                            if (!reply || !reply.trim()) {
                                reply = "👍 Acción ejecutada.";
                            }
                            await this.sendMessageChunk(reply);
                        }
                        continue;
                    }
                    // 2. Manejo de mensajes de texto normales
                    const msg = u.message;
                    if (!msg?.text || String(msg.chat.id) !== this.chatId)
                        continue;
                    // Limpiar mención al bot SOLO en el comando inicial (ej: "/comprar@MiBot eth" -> "/comprar eth")
                    const rawText = msg.text.trim();
                    const cleanedText = rawText.replace(/^(\/[a-zA-Z0-9_]+)@[a-zA-Z0-9_]+/i, "$1");
                    console.log(`📱 Telegram comando recibido: ${cleanedText}`);
                    let reply = "";
                    try {
                        const logLine = `[${new Date().toISOString()}] RECV: "${cleanedText}"\n`;
                        try {
                            fs.appendFileSync('.telegram-debug.log', logLine);
                        }
                        catch { }
                        reply = await this.handler(cleanedText);
                        try {
                            fs.appendFileSync('.telegram-debug.log', `[${new Date().toISOString()}] REPLY: "${reply.slice(0, 100)}"\n`);
                        }
                        catch { }
                    }
                    catch (handlerErr) {
                        console.error("Error en handler de Telegram:", handlerErr.message);
                        reply = `⚠️ Error procesando comando: ${handlerErr.message}`;
                    }
                    if (!reply || !reply.trim()) {
                        reply = "👍 Orden procesada.";
                    }
                    // Dividir mensajes si exceden el límite de 4000 caracteres de Telegram
                    if (reply.length > 4000) {
                        const chunks = [];
                        let rem = reply;
                        while (rem.length > 0) {
                            chunks.push(rem.slice(0, 4000));
                            rem = rem.slice(4000);
                        }
                        for (const chunk of chunks) {
                            await this.sendMessageChunk(chunk);
                        }
                    }
                    else {
                        await this.sendMessageChunk(reply);
                    }
                }
            }
            catch (loopErr) {
                console.error("Error en loop de TelegramCommands:", loopErr.message);
                await new Promise((r) => setTimeout(r, 4000));
            }
        }
    }
}
