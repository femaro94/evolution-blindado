#!/usr/bin/env node
// MCP completo para a Evolution API (WhatsApp).
// SDK oficial @modelcontextprotocol/sdk. Auth via header `apikey` em cada requisicao.
// Env obrigatorias: EVOLUTION_BASE_URL, EVOLUTION_API_KEY.
// Cobre instancias, mensagens, chat, grupos, webhook/settings + curinga raw_request.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import AjvModule from "ajv";

// Interop CJS->ESM: ajv v8 pode vir como default wrapper ou direto.
const Ajv = AjvModule.default || AjvModule;
// coerceTypes: tolera number/boolean enviados como string (tool-callers de LLM
// frequentemente mandam "50"/"true"): coage e valida, sem regressão.
const ajv = new Ajv({ allErrors: true, strict: false, coerceTypes: true });

const BASE = (process.env.EVOLUTION_BASE_URL || "").replace(/\/+$/, "");
const KEY = process.env.EVOLUTION_API_KEY || "";

if (!BASE || !KEY) {
  console.error("[evolution-mcp] ERRO: defina EVOLUTION_BASE_URL e EVOLUTION_API_KEY.");
  process.exit(1);
}

// Chamada REST autenticada. Suporta querystring opcional. Timeout de 30s.
async function ev(method, path, { body, query } = {}) {
  let url = BASE + path;
  if (query) {
    const pairs = Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== "");
    if (pairs.length) url += (path.includes("?") ? "&" : "?") + new URLSearchParams(pairs).toString();
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { apikey: KEY, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw new Error(`Timeout (30s) em ${method} ${path}`);
    throw new Error(`Falha de rede em ${method} ${path}: ${e.message}`);
  } finally {
    clearTimeout(timer);
  }
  const raw = await res.text();
  let data; try { data = JSON.parse(raw); } catch { data = raw; }
  if (!res.ok) {
    // O corpo do erro passa pela mesma redacao das respostas (a API pode ecoar segredo).
    const safe = redactSecrets(data);
    const detail = (typeof safe === "string" ? safe : JSON.stringify(safe)).slice(0, 500);
    throw new Error(`HTTP ${res.status} em ${method} ${path}: ${detail}`);
  }
  return data;
}

// Helpers de schema
const S = (props = {}, required = []) => ({ type: "object", properties: props, required, additionalProperties: false });
const str = (description) => ({ type: "string", description });
const num = (description) => ({ type: "number", description });
const bool = (description) => ({ type: "boolean", description });
const arr = (items, description) => ({ type: "array", items, description });
const inst = str("Nome da instância, ex.: minha_instancia");

// Props reutilizaveis de gatilho (integracoes de chatbot)
const triggerProps = {
  triggerType: { type: "string", enum: ["all", "keyword", "advanced", "none"], description: "Quando o bot dispara" },
  triggerOperator: { type: "string", enum: ["contains", "equals", "startsWith", "endsWith", "regex"], description: "Operador (triggerType keyword/advanced)" },
  triggerValue: str("Valor do gatilho"),
  enabled: bool("Ativa o bot"),
  expire: num("Expiração da sessão (min)"),
  ignoreJids: arr(str(), "JIDs ignorados"),
};
const settingsCommon = {
  expire: num("Expiração da sessão (min)"), keywordFinish: str("Palavra para encerrar"),
  delayMessage: num("Espera entre mensagens (ms)"), unknownMessage: str("Mensagem para entrada não reconhecida"),
  listeningFromMe: bool("Ouvir as mensagens enviadas pela própria instância"), stopBotFromMe: bool("Parar o bot quando o dono envia"),
  keepOpen: bool("Manter a sessão aberta"), debounceTime: num("Tempo para juntar mensagens seguidas antes de responder (debounce)"), ignoreJids: arr(str(), "JIDs ignorados"),
};
// Campos comuns de create dos chatbots (BaseChatbotDto)
const baseChatbotProps = {
  keywordFinish: str("Palavra para encerrar"), delayMessage: num("Espera entre mensagens (ms)"),
  unknownMessage: str("Mensagem para entrada não reconhecida"), listeningFromMe: bool("Ouvir as mensagens enviadas pela própria instância"),
  stopBotFromMe: bool("Parar o bot quando o dono envia"), keepOpen: bool("Manter a sessão aberta"), debounceTime: num("Tempo para juntar mensagens seguidas antes de responder (debounce)"),
};

// Fabrica as ~9 tools CRUD padrao de uma integracao de chatbot da Evolution
// (typebot/dify/flowise/evolutionBot). seg=segmento do path, pre=prefixo do nome,
// label=nome amigavel, idP=nome do param de id, create/createReq/settings.
function chatbot(seg, pre, label, idP, create, createReq, settings) {
  const enc = encodeURIComponent;
  const idS = {}; idS[idP] = str(`ID do bot ${label}`);
  return [
    { name: `create_${pre}`, group: "integracao", description: `Cria ou configura um bot ${label} (a Evolution chama o ${label} ao receber mensagem). Pode conter apiKey (segredo).`,
      inputSchema: S({ instance: inst, ...create }, ["instance", ...createReq]),
      handler: ({ instance, ...b }) => ev("POST", `/${seg}/create/${enc(instance)}`, { body: b }) },
    { name: `find_${pre}`, group: "integracao", description: `Lista os bots ${label} da instância. Só leitura.`,
      inputSchema: S({ instance: inst }, ["instance"]), handler: ({ instance }) => ev("GET", `/${seg}/find/${enc(instance)}`) },
    { name: `fetch_${pre}`, group: "integracao", description: `Detalha um bot ${label} por id. Só leitura.`,
      inputSchema: S({ instance: inst, ...idS }, ["instance", idP]), handler: (a) => ev("GET", `/${seg}/fetch/${enc(a[idP])}/${enc(a.instance)}`) },
    { name: `update_${pre}`, group: "integracao", description: `Atualiza um bot ${label} por id.`,
      inputSchema: S({ instance: inst, ...idS, ...create }, ["instance", idP]),
      handler: (a) => { const b = { ...a }; delete b.instance; delete b[idP]; return ev("PUT", `/${seg}/update/${enc(a[idP])}/${enc(a.instance)}`, { body: b }); } },
    { name: `delete_${pre}`, group: "integracao", description: `APAGA um bot ${label} por id. AÇÃO DESTRUTIVA: confirme antes.`,
      inputSchema: S({ instance: inst, ...idS }, ["instance", idP]), handler: (a) => ev("DELETE", `/${seg}/delete/${enc(a[idP])}/${enc(a.instance)}`) },
    { name: `set_${pre}_settings`, group: "integracao", description: `Define as configurações gerais da integração ${label}.`,
      inputSchema: S({ instance: inst, ...settings }, ["instance"]), handler: ({ instance, ...b }) => ev("POST", `/${seg}/settings/${enc(instance)}`, { body: b }) },
    { name: `fetch_${pre}_settings`, group: "integracao", description: `Mostra as configurações da integração ${label}. Só leitura.`,
      inputSchema: S({ instance: inst }, ["instance"]), handler: ({ instance }) => ev("GET", `/${seg}/fetchSettings/${enc(instance)}`) },
    { name: `change_${pre}_status`, group: "integracao", description: `Muda o status da sessão ${label} de um contato.`,
      inputSchema: S({ instance: inst, remoteJid: str("JID do contato"), status: { type: "string", enum: ["opened", "paused", "closed", "delete"], description: "delete encerra/apaga a sessão do contato" } }, ["instance", "remoteJid", "status"]),
      handler: ({ instance, remoteJid, status }) => ev("POST", `/${seg}/changeStatus/${enc(instance)}`, { body: { remoteJid, status } }) },
    { name: `fetch_${pre}_sessions`, group: "integracao", description: `Lista as sessões de um bot ${label}. Só leitura.`,
      inputSchema: S({ instance: inst, ...idS }, ["instance", idP]), handler: (a) => ev("GET", `/${seg}/fetchSessions/${enc(a[idP])}/${enc(a.instance)}`) },
  ];
}

const tools = [
  // ───────────────────────── INSTÂNCIAS ─────────────────────────
  { name: "list_instances", group: "instancia",
    description: "Lista todas as instâncias de WhatsApp e o status de conexão de cada uma (open/close/connecting). Só leitura.",
    inputSchema: S(),
    handler: () => ev("GET", "/instance/fetchInstances") },

  { name: "instance_status", group: "instancia",
    description: "Estado de conexão de UMA instância (open/connecting/close). Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]),
    handler: ({ instance }) => ev("GET", `/instance/connectionState/${encodeURIComponent(instance)}`) },

  { name: "create_instance", group: "instancia",
    description: "Cria uma nova instância de WhatsApp. EFEITO: provisiona recurso no servidor.",
    inputSchema: S({
      instanceName: str("Nome único da nova instância"),
      integration: { type: "string", enum: ["WHATSAPP-BAILEYS", "WHATSAPP-BUSINESS"], description: "Padrão WHATSAPP-BAILEYS" },
      qrcode: bool("Gerar QR code já na criação (padrão true)"),
      number: str("Número do dono (opcional, para pairing code)"),
    }, ["instanceName"]),
    handler: ({ instanceName, integration, qrcode, number }) =>
      ev("POST", "/instance/create", { body: { instanceName, integration: integration || "WHATSAPP-BAILEYS", qrcode: qrcode !== false, number } }) },

  { name: "get_qrcode", group: "instancia",
    description: "QR code para conectar uma instância ao WhatsApp. Com a instância open, só devolve o estado.",
    inputSchema: S({ instance: inst }, ["instance"]),
    handler: ({ instance }) => ev("GET", `/instance/connect/${encodeURIComponent(instance)}`) },

  { name: "restart_instance", group: "instancia",
    description: "Reinicia a conexão de uma instância. EFEITO: derruba e reconecta a sessão. AÇÃO DESTRUTIVA: confirme antes.",
    inputSchema: S({ instance: inst }, ["instance"]),
    handler: ({ instance }) => ev("POST", `/instance/restart/${encodeURIComponent(instance)}`) },

  { name: "logout_instance", group: "instancia",
    description: "Desconecta (logout) a instância do WhatsApp sem apagar. EFEITO: encerra a sessão do aparelho (exige QR novo). AÇÃO DESTRUTIVA: confirme antes.",
    inputSchema: S({ instance: inst }, ["instance"]),
    handler: ({ instance }) => ev("DELETE", `/instance/logout/${encodeURIComponent(instance)}`) },

  { name: "delete_instance", group: "instancia",
    description: "APAGA uma instância permanentemente. AÇÃO DESTRUTIVA: confirme antes.",
    inputSchema: S({ instance: inst }, ["instance"]),
    handler: ({ instance }) => ev("DELETE", `/instance/delete/${encodeURIComponent(instance)}`) },

  { name: "set_presence", group: "instancia",
    description: "Define a presença global da instância (available/unavailable).",
    inputSchema: S({ instance: inst, presence: { type: "string", enum: ["available", "unavailable"] } }, ["instance", "presence"]),
    handler: ({ instance, presence }) => ev("POST", `/instance/setPresence/${encodeURIComponent(instance)}`, { body: { presence } }) },

  // ───────────────────────── MENSAGENS (envio) ─────────────────────────
  { name: "send_text", group: "mensagem",
    description: "ENVIA mensagem de texto REAL no WhatsApp. EFEITO EXTERNO: confirme destinatário e conteúdo antes.",
    inputSchema: S({ instance: inst, number: str("Número de destino DDI+DDD, ex.: 5500900000000"), text: str("Texto da mensagem"), delay: num("Atraso de digitação antes de enviar (ms)"), linkPreview: bool("Gerar prévia do link (padrão true)"), mentionsEveryOne: bool("Mencionar todos (em grupo)"), mentioned: arr(str(), "JIDs a mencionar, ex.: 5500900000000@s.whatsapp.net"), quoted: { type: "object", description: "Responder ou citar uma mensagem: { key: { id, remoteJid, fromMe }, message: {...} }" } }, ["instance", "number", "text"]),
    handler: ({ instance, ...b }) => ev("POST", `/message/sendText/${encodeURIComponent(instance)}`, { body: b }) },

  { name: "send_media", group: "mensagem",
    description: "ENVIA mídia (imagem, vídeo, documento ou áudio) por URL pública ou base64. EFEITO EXTERNO: confirme antes.",
    inputSchema: S({
      instance: inst, number: str("Número de destino"),
      mediatype: { type: "string", enum: ["image", "video", "document", "audio"] },
      media: str("URL pública ou base64 da mídia"),
      caption: str("Legenda (opcional)"), fileName: str("Nome do arquivo (documentos)"), mimetype: str("Tipo MIME (opcional)"),
      delay: num("Atraso de digitação antes de enviar (ms)"), mentionsEveryOne: bool("Mencionar todos (em grupo)"), mentioned: arr(str(), "JIDs a mencionar"), quoted: { type: "object", description: "Responder ou citar uma mensagem: { key: { id, remoteJid, fromMe }, message: {...} }" },
    }, ["instance", "number", "mediatype", "media"]),
    handler: ({ instance, ...b }) =>
      ev("POST", `/message/sendMedia/${encodeURIComponent(instance)}`, { body: b }) },

  { name: "send_audio", group: "mensagem",
    description: "ENVIA áudio como mensagem de voz no WhatsApp. EFEITO EXTERNO: confirme antes.",
    inputSchema: S({ instance: inst, number: str("Número de destino"), audio: str("URL pública ou base64 do áudio") }, ["instance", "number", "audio"]),
    handler: ({ instance, number, audio }) => ev("POST", `/message/sendWhatsAppAudio/${encodeURIComponent(instance)}`, { body: { number, audio } }) },

  { name: "send_location", group: "mensagem",
    description: "ENVIA uma localização no WhatsApp. EFEITO EXTERNO: confirme antes.",
    inputSchema: S({ instance: inst, number: str("Número de destino"), name: str("Nome do local"), address: str("Endereço"), latitude: num("Latitude"), longitude: num("Longitude") }, ["instance", "number", "latitude", "longitude", "name", "address"]),
    handler: ({ instance, number, name, address, latitude, longitude }) => ev("POST", `/message/sendLocation/${encodeURIComponent(instance)}`, { body: { number, name, address, latitude, longitude } }) },

  { name: "send_contact", group: "mensagem",
    description: "ENVIA um ou mais contatos (vCard) no WhatsApp. EFEITO EXTERNO: confirme antes.",
    inputSchema: S({
      instance: inst, number: str("Número de destino"),
      contact: arr(S({ fullName: str("Nome"), wuid: str("WhatsApp ID, ex.: 5500900000000"), phoneNumber: str("Telefone exibido") }, ["fullName", "phoneNumber"]), "Lista de contatos"),
    }, ["instance", "number", "contact"]),
    handler: ({ instance, number, contact }) => ev("POST", `/message/sendContact/${encodeURIComponent(instance)}`, { body: { number, contact } }) },

  { name: "send_reaction", group: "mensagem",
    description: "Reage a uma mensagem com emoji. EFEITO EXTERNO. Precisa da key da mensagem alvo (remoteJid, fromMe, id).",
    inputSchema: S({
      instance: inst,
      key: S({ remoteJid: str("JID do chat"), fromMe: bool("A mensagem alvo é sua?"), id: str("ID da mensagem") }, ["remoteJid", "fromMe", "id"]),
      reaction: str("Emoji, ex.: 👍"),
    }, ["instance", "key", "reaction"]),
    handler: ({ instance, key, reaction }) => ev("POST", `/message/sendReaction/${encodeURIComponent(instance)}`, { body: { key, reaction } }) },

  { name: "send_poll", group: "mensagem",
    description: "ENVIA uma enquete no WhatsApp. EFEITO EXTERNO: confirme antes.",
    inputSchema: S({ instance: inst, number: str("Número de destino"), name: str("Pergunta da enquete"), selectableCount: { type: "number", minimum: 0, maximum: 10, description: "Quantidade de opções que podem ser marcadas (padrão 1; 0 = livre)" }, values: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 10, uniqueItems: true, description: "Opções da enquete (2 a 10, sem repetir)" } }, ["instance", "number", "name", "values"]),
    handler: ({ instance, number, name, selectableCount, values }) => ev("POST", `/message/sendPoll/${encodeURIComponent(instance)}`, { body: { number, name, selectableCount: selectableCount ?? 1, values } }) },

  { name: "send_sticker", group: "mensagem",
    description: "ENVIA um sticker (URL ou base64 de imagem webp). EFEITO EXTERNO: confirme antes.",
    inputSchema: S({ instance: inst, number: str("Número de destino"), sticker: str("URL pública ou base64 do sticker") }, ["instance", "number", "sticker"]),
    handler: ({ instance, number, sticker }) => ev("POST", `/message/sendSticker/${encodeURIComponent(instance)}`, { body: { number, sticker } }) },

  // ───────────────────────── CHAT ─────────────────────────
  { name: "check_whatsapp_number", group: "chat",
    description: "Verifica se um ou mais números têm conta de WhatsApp. Só leitura.",
    inputSchema: S({ instance: inst, numbers: arr(str(), "Números DDI+DDD, ex.: 5500900000000") }, ["instance", "numbers"]),
    handler: ({ instance, numbers }) => ev("POST", `/chat/whatsappNumbers/${encodeURIComponent(instance)}`, { body: { numbers } }) },

  { name: "mark_as_read", group: "chat",
    description: "Marca mensagens como lidas. EFEITO: muda o status de leitura no chat.",
    inputSchema: S({
      instance: inst,
      readMessages: arr(S({ remoteJid: str("JID do chat"), fromMe: bool(), id: str("ID da mensagem") }, ["remoteJid", "fromMe", "id"]), "Mensagens a marcar"),
    }, ["instance", "readMessages"]),
    handler: ({ instance, readMessages }) => ev("POST", `/chat/markMessageAsRead/${encodeURIComponent(instance)}`, { body: { readMessages } }) },

  { name: "send_typing", group: "chat",
    description: "Mostra o status 'digitando' ou 'gravando' para um contato. EFEITO EXTERNO leve.",
    inputSchema: S({ instance: inst, number: str("Número de destino"), presence: { type: "string", enum: ["composing", "recording", "paused"] }, delay: num("Duração em ms (ex.: 3000)") }, ["instance", "number", "presence"]),
    handler: ({ instance, number, presence, delay }) => ev("POST", `/chat/sendPresence/${encodeURIComponent(instance)}`, { body: { number, presence, delay: delay ?? 1200 } }) },

  { name: "get_profile_picture", group: "chat",
    description: "Obtém a URL da foto de perfil de um número. Só leitura.",
    inputSchema: S({ instance: inst, number: str("Número alvo") }, ["instance", "number"]),
    handler: ({ instance, number }) => ev("POST", `/chat/fetchProfilePictureUrl/${encodeURIComponent(instance)}`, { body: { number } }) },

  { name: "find_contacts", group: "chat",
    description: "Lista ou busca contatos da instância. Só leitura. Sem filtro, retorna todos.",
    inputSchema: S({ instance: inst, where: { type: "object", description: "Filtro opcional, ex.: { id: '5500900000000@s.whatsapp.net' }" } }, ["instance"]),
    handler: ({ instance, where }) => ev("POST", `/chat/findContacts/${encodeURIComponent(instance)}`, { body: { where: where || {} } }) },

  { name: "find_messages", group: "chat",
    description: "Busca mensagens de um chat. Só leitura.",
    inputSchema: S({ instance: inst, remoteJid: str("JID do chat, ex.: 5500900000000@s.whatsapp.net"), limit: num("Ignorado pela Evolution 2.3.7: a página volta com até 50 mensagens (quem define o tamanho é o campo offset da API, que esta tool não envia).") }, ["instance", "remoteJid"]),
    handler: ({ instance, remoteJid, limit }) => ev("POST", `/chat/findMessages/${encodeURIComponent(instance)}`, { body: { where: { key: { remoteJid } }, limit } }) },

  { name: "find_chats", group: "chat",
    description: "Lista todos os chats/conversas da instância. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]),
    handler: ({ instance }) => ev("POST", `/chat/findChats/${encodeURIComponent(instance)}`, { body: {} }) },

  { name: "delete_message", group: "chat",
    description: "Apaga uma mensagem para todos. AÇÃO DESTRUTIVA: confirme antes.",
    inputSchema: S({ instance: inst, id: str("ID da mensagem"), remoteJid: str("JID do chat"), fromMe: bool("A mensagem é sua?"), participant: str("Participante (grupos, opcional)") }, ["instance", "id", "remoteJid", "fromMe"]),
    handler: ({ instance, id, remoteJid, fromMe, participant }) => ev("DELETE", `/chat/deleteMessageForEveryone/${encodeURIComponent(instance)}`, { body: { id, remoteJid, fromMe, participant } }) },

  // ───────────────────────── GRUPOS ─────────────────────────
  { name: "create_group", group: "grupo",
    description: "Cria um grupo de WhatsApp. EFEITO EXTERNO: cria grupo real e adiciona participantes.",
    inputSchema: S({ instance: inst, subject: str("Nome do grupo"), description: str("Descrição (opcional)"), participants: arr(str(), "Números DDI+DDD") }, ["instance", "subject", "participants"]),
    handler: ({ instance, subject, description, participants }) => ev("POST", `/group/create/${encodeURIComponent(instance)}`, { body: { subject, description, participants } }) },

  { name: "list_groups", group: "grupo",
    description: "Lista todos os grupos da instância. Só leitura.",
    inputSchema: S({ instance: inst, getParticipants: bool("Incluir participantes (padrão false)") }, ["instance"]),
    handler: ({ instance, getParticipants }) => ev("GET", `/group/fetchAllGroups/${encodeURIComponent(instance)}`, { query: { getParticipants: getParticipants ? "true" : "false" } }) },

  { name: "group_participants", group: "grupo",
    description: "Lista os participantes de um grupo. Só leitura.",
    inputSchema: S({ instance: inst, groupJid: str("JID do grupo, ex.: 120363000000000000@g.us") }, ["instance", "groupJid"]),
    handler: ({ instance, groupJid }) => ev("GET", `/group/participants/${encodeURIComponent(instance)}`, { query: { groupJid } }) },

  { name: "update_participant", group: "grupo",
    description: "Adiciona, remove, promove ou rebaixa participantes de um grupo. AÇÃO DESTRUTIVA (efeito externo): confirme antes.",
    inputSchema: S({ instance: inst, groupJid: str("JID do grupo"), action: { type: "string", enum: ["add", "remove", "promote", "demote"] }, participants: arr(str(), "Números DDI+DDD") }, ["instance", "groupJid", "action", "participants"]),
    handler: ({ instance, groupJid, action, participants }) => ev("POST", `/group/updateParticipant/${encodeURIComponent(instance)}`, { query: { groupJid }, body: { action, participants } }) },

  { name: "group_invite_code", group: "grupo",
    description: "Obtém o link ou código de convite de um grupo. Só leitura.",
    inputSchema: S({ instance: inst, groupJid: str("JID do grupo") }, ["instance", "groupJid"]),
    handler: ({ instance, groupJid }) => ev("GET", `/group/inviteCode/${encodeURIComponent(instance)}`, { query: { groupJid } }) },

  // ───────────────────────── WEBHOOK / SETTINGS ─────────────────────────
  { name: "set_webhook", group: "config",
    description: "Configura o webhook da instância (URL + eventos). EFEITO: altera a integração (ex.: com n8n).",
    inputSchema: S({
      instance: inst, url: str("URL do webhook (ex.: endpoint do n8n)"), enabled: bool("Ativar (padrão true)"),
      events: arr(str(), "Eventos, ex.: MESSAGES_UPSERT, CONNECTION_UPDATE"), webhookByEvents: bool("Separar por evento na URL"), base64: bool("Enviar mídia em base64"),
    }, ["instance", "url"]),
    handler: ({ instance, url, enabled, events, webhookByEvents, base64 }) =>
      ev("POST", `/webhook/set/${encodeURIComponent(instance)}`, { body: { webhook: { enabled: enabled !== false, url, events: events || [], webhookByEvents: !!webhookByEvents, webhookBase64: !!base64 } } }) },

  { name: "find_webhook", group: "config",
    description: "Mostra a configuração de webhook atual da instância. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]),
    handler: ({ instance }) => ev("GET", `/webhook/find/${encodeURIComponent(instance)}`) },

  { name: "set_settings", group: "config",
    description: "Ajusta configurações da instância (rejeitar chamadas, sempre online, ler mensagens, etc.). EFEITO: muda comportamento.",
    inputSchema: S({
      instance: inst, rejectCall: bool(), msgCall: str("Mensagem ao rejeitar chamada"), groupsIgnore: bool("Ignorar grupos"),
      alwaysOnline: bool(), readMessages: bool(), readStatus: bool(), syncFullHistory: bool(),
    }, ["instance"]),
    handler: ({ instance, ...rest }) => ev("POST", `/settings/set/${encodeURIComponent(instance)}`, { body: rest }) },

  { name: "find_settings", group: "config",
    description: "Mostra as configurações atuais da instância. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]),
    handler: ({ instance }) => ev("GET", `/settings/find/${encodeURIComponent(instance)}`) },

  // ═══════════════ MENSAGENS INTERATIVAS / EXTRAS ═══════════════
  { name: "send_list", group: "mensagem",
    description: "ENVIA lista interativa (menu de opções). EFEITO EXTERNO: confirme antes.",
    inputSchema: S({ instance: inst, number: str("Número de destino"), title: str("Título da lista"), buttonText: str("Texto do botão que abre a lista"), sections: arr({ type: "object" }, "Seções: [{title, rows:[{title, description, rowId}]}]"), description: str("Corpo/descrição"), footerText: str("Rodapé"), delay: num("Atraso (ms)") }, ["instance", "number", "title", "buttonText", "sections", "footerText"]),
    handler: ({ instance, ...b }) => ev("POST", `/message/sendList/${encodeURIComponent(instance)}`, { body: b }) },

  { name: "send_buttons", group: "mensagem",
    description: "ENVIA mensagem com botões (reply/url/call/copy). EFEITO EXTERNO: confirme antes.",
    inputSchema: S({ instance: inst, number: str("Número de destino"), title: str("Título"), buttons: arr({ type: "object" }, "Botões: [{type, displayText, id/url/phoneNumber/copyCode...}]"), description: str("Corpo"), footer: str("Rodapé"), thumbnailUrl: str("Imagem de cabeçalho"), delay: num("Atraso (ms)") }, ["instance", "number", "title", "buttons"]),
    handler: ({ instance, ...b }) => ev("POST", `/message/sendButtons/${encodeURIComponent(instance)}`, { body: b }) },

  { name: "send_status", group: "mensagem",
    description: "Posta um STATUS/story no WhatsApp. EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, type: { type: "string", enum: ["text", "image", "video", "audio"] }, content: str("Texto OU URL/base64 da mídia"), caption: str("Legenda"), backgroundColor: str("Cor de fundo, ex.: #008000"), font: num("Índice da fonte"), allContacts: bool("Enviar a todos"), statusJidList: arr(str(), "JIDs que verão") }, ["instance", "type", "content"]),
    handler: ({ instance, ...b }) => ev("POST", `/message/sendStatus/${encodeURIComponent(instance)}`, { body: b }) },

  { name: "send_template", group: "mensagem",
    description: "ENVIA template aprovado (WhatsApp Business/Cloud API). EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, number: str("Número de destino"), name: str("Nome do template aprovado"), language: str("Idioma, ex.: pt_BR"), components: { type: "array", items: { type: "object" }, description: "Parâmetros header/body/buttons" }, delay: num("Atraso (ms)") }, ["instance", "number", "name", "language", "components"]),
    handler: ({ instance, ...b }) => ev("POST", `/message/sendTemplate/${encodeURIComponent(instance)}`, { body: b }) },

  { name: "send_ptv", group: "mensagem",
    description: "ENVIA vídeo-nota redondo (PTV). EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, number: str("Número de destino"), video: str("URL ou base64 do vídeo"), delay: num("Atraso (ms)") }, ["instance", "number", "video"]),
    handler: ({ instance, ...b }) => ev("POST", `/message/sendPtv/${encodeURIComponent(instance)}`, { body: b }) },

  // ═══════════════ CHAT & PERFIL (extras) ═══════════════
  { name: "get_base64_from_media_message", group: "chat",
    description: "Baixa a mídia (áudio, imagem ou vídeo) de uma mensagem recebida como base64. Só leitura. Passe o objeto da mensagem (de find_messages).",
    inputSchema: S({ instance: inst, message: { type: "object", description: "Objeto da mensagem (com key e message), vindo de find_messages" }, convertToMp4: bool("Converter áudio e vídeo para mp4") }, ["instance", "message"]),
    handler: ({ instance, message, convertToMp4 }) => ev("POST", `/chat/getBase64FromMediaMessage/${encodeURIComponent(instance)}`, { body: { message, convertToMp4 } }) },

  { name: "update_block_status", group: "chat",
    description: "Bloqueia ou desbloqueia um contato. AÇÃO DESTRUTIVA (efeito externo): confirme antes.",
    inputSchema: S({ instance: inst, number: str("Número/JID do contato"), status: { type: "string", enum: ["block", "unblock"] } }, ["instance", "number", "status"]),
    handler: ({ instance, number, status }) => ev("POST", `/chat/updateBlockStatus/${encodeURIComponent(instance)}`, { body: { number, status } }) },

  { name: "archive_chat", group: "chat",
    description: "Arquiva ou desarquiva um chat.",
    inputSchema: S({ instance: inst, archive: bool("true arquiva, false desarquiva"), chat: str("JID do chat"), lastMessage: { type: "object", description: "Última mensagem (com key) como referência" } }, ["instance", "archive"]),
    handler: ({ instance, ...b }) => ev("POST", `/chat/archiveChat/${encodeURIComponent(instance)}`, { body: b }) },

  { name: "mark_chat_unread", group: "chat",
    description: "Marca um chat como não lido.",
    inputSchema: S({ instance: inst, chat: str("JID do chat"), lastMessage: { type: "object", description: "Última mensagem (com key.{id,remoteJid,fromMe}); o servidor deriva o chat dela" } }, ["instance", "lastMessage"]),
    handler: ({ instance, ...b }) => ev("POST", `/chat/markChatUnread/${encodeURIComponent(instance)}`, { body: b }) },

  { name: "update_message", group: "chat",
    description: "Edita o texto de uma mensagem já enviada. EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, number: str("Número/JID do chat"), key: { type: "object", description: "Key da mensagem (id, remoteJid, fromMe)" }, text: str("Novo texto") }, ["instance", "number", "key", "text"]),
    handler: ({ instance, number, key, text }) => ev("POST", `/chat/updateMessage/${encodeURIComponent(instance)}`, { body: { number, key, text } }) },

  { name: "fetch_profile", group: "chat",
    description: "Consulta o perfil de um contato (nome, status, foto). Só leitura.",
    inputSchema: S({ instance: inst, number: str("Número/JID do contato") }, ["instance", "number"]),
    handler: ({ instance, number }) => ev("POST", `/chat/fetchProfile/${encodeURIComponent(instance)}`, { body: { number } }) },

  { name: "fetch_business_profile", group: "chat",
    description: "Consulta o perfil COMERCIAL (business) de um número. Só leitura.",
    inputSchema: S({ instance: inst, number: str("Número/JID business") }, ["instance", "number"]),
    handler: ({ instance, number }) => ev("POST", `/chat/fetchBusinessProfile/${encodeURIComponent(instance)}`, { body: { number } }) },

  { name: "update_profile_name", group: "chat",
    description: "Altera o NOME de exibição do perfil da instância. EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, name: str("Novo nome do perfil") }, ["instance", "name"]),
    handler: ({ instance, name }) => ev("POST", `/chat/updateProfileName/${encodeURIComponent(instance)}`, { body: { name } }) },

  { name: "update_profile_status", group: "chat",
    description: "Altera o STATUS/recado do perfil da instância. EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, status: str("Novo recado/status") }, ["instance", "status"]),
    handler: ({ instance, status }) => ev("POST", `/chat/updateProfileStatus/${encodeURIComponent(instance)}`, { body: { status } }) },

  { name: "update_profile_picture", group: "chat",
    description: "Altera a FOTO de perfil da instância. EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, picture: str("URL ou base64 da nova foto"), number: str("JID alvo (opcional)") }, ["instance", "picture"]),
    handler: ({ instance, picture, number }) => ev("POST", `/chat/updateProfilePicture/${encodeURIComponent(instance)}`, { body: { picture, number } }) },

  { name: "remove_profile_picture", group: "chat",
    description: "Remove a foto de perfil. AÇÃO DESTRUTIVA: confirme antes.",
    inputSchema: S({ instance: inst, number: str("JID alvo (opcional; padrão: a própria instância)") }, ["instance"]),
    handler: ({ instance, number }) => ev("DELETE", `/chat/removeProfilePicture/${encodeURIComponent(instance)}`, { body: { number } }) },

  { name: "fetch_privacy_settings", group: "chat",
    description: "Mostra as configurações de privacidade da instância. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]),
    handler: ({ instance }) => ev("GET", `/chat/fetchPrivacySettings/${encodeURIComponent(instance)}`) },

  { name: "update_privacy_settings", group: "chat",
    description: "Ajusta a privacidade da instância (visto por último, foto, status, online, etc.). EFEITO: muda a privacidade da instância.",
    inputSchema: S({
      instance: inst,
      readreceipts: { type: "string", enum: ["all", "none"] },
      profile: { type: "string", enum: ["all", "contacts", "contact_blacklist", "none"] },
      status: { type: "string", enum: ["all", "contacts", "contact_blacklist", "none"] },
      online: { type: "string", enum: ["all", "match_last_seen"] },
      last: { type: "string", enum: ["all", "contacts", "contact_blacklist", "none"] },
      groupadd: { type: "string", enum: ["all", "contacts", "contact_blacklist"] },
    }, ["instance", "readreceipts", "profile", "status", "online", "last", "groupadd"]),
    handler: ({ instance, ...b }) => ev("POST", `/chat/updatePrivacySettings/${encodeURIComponent(instance)}`, { body: b }) },

  { name: "find_status_message", group: "chat",
    description: "Busca atualizações/status de mensagens. Só leitura.",
    inputSchema: S({ instance: inst, where: { type: "object", description: "Filtro opcional" }, limit: num("Limite") }, ["instance"]),
    handler: ({ instance, where, limit }) => ev("POST", `/chat/findStatusMessage/${encodeURIComponent(instance)}`, { body: { where: where || {}, limit } }) },

  // ═══════════════ GRUPOS (gestao completa) ═══════════════
  { name: "update_group_subject", group: "grupo",
    description: "Altera o nome/assunto de um grupo. EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, groupJid: str("JID do grupo, ex.: 120363000000000000@g.us"), subject: str("Novo nome") }, ["instance", "groupJid", "subject"]),
    handler: ({ instance, groupJid, subject }) => ev("POST", `/group/updateGroupSubject/${encodeURIComponent(instance)}`, { query: { groupJid }, body: { subject } }) },

  { name: "update_group_description", group: "grupo",
    description: "Altera a descrição de um grupo. EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, groupJid: str("JID do grupo"), description: str("Nova descrição") }, ["instance", "groupJid", "description"]),
    handler: ({ instance, groupJid, description }) => ev("POST", `/group/updateGroupDescription/${encodeURIComponent(instance)}`, { query: { groupJid }, body: { description } }) },

  { name: "update_group_picture", group: "grupo",
    description: "Altera a foto de um grupo. EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, groupJid: str("JID do grupo"), image: str("URL ou base64 da imagem") }, ["instance", "groupJid", "image"]),
    handler: ({ instance, groupJid, image }) => ev("POST", `/group/updateGroupPicture/${encodeURIComponent(instance)}`, { query: { groupJid }, body: { image } }) },

  { name: "update_group_setting", group: "grupo",
    description: "Define quem pode enviar ou editar no grupo. EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, groupJid: str("JID do grupo"), action: { type: "string", enum: ["announcement", "not_announcement", "locked", "unlocked"] } }, ["instance", "groupJid", "action"]),
    handler: ({ instance, groupJid, action }) => ev("POST", `/group/updateSetting/${encodeURIComponent(instance)}`, { query: { groupJid }, body: { action } }) },

  { name: "toggle_ephemeral", group: "grupo",
    description: "Liga ou desliga mensagens temporárias do grupo. EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, groupJid: str("JID do grupo"), expiration: { type: "number", enum: [0, 86400, 604800, 7776000], description: "Segundos: 0 desliga, 86400 = 24 h, 604800 = 7 dias, 7776000 = 90 dias" } }, ["instance", "groupJid", "expiration"]),
    handler: ({ instance, groupJid, expiration }) => ev("POST", `/group/toggleEphemeral/${encodeURIComponent(instance)}`, { query: { groupJid }, body: { expiration } }) },

  { name: "send_group_invite", group: "grupo",
    description: "Envia o convite de um grupo para uma lista de números. EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, groupJid: str("JID do grupo"), description: str("Texto do convite"), numbers: arr(str(), "Números DDI+DDD") }, ["instance", "groupJid", "description", "numbers"]),
    handler: ({ instance, groupJid, description, numbers }) => ev("POST", `/group/sendInvite/${encodeURIComponent(instance)}`, { body: { groupJid, description, numbers } }) },

  { name: "revoke_invite_code", group: "grupo",
    description: "Invalida o link de convite atual e gera um novo. AÇÃO DESTRUTIVA: confirme antes.",
    inputSchema: S({ instance: inst, groupJid: str("JID do grupo") }, ["instance", "groupJid"]),
    handler: ({ instance, groupJid }) => ev("POST", `/group/revokeInviteCode/${encodeURIComponent(instance)}`, { query: { groupJid } }) },

  { name: "accept_invite_code", group: "grupo",
    description: "Entra em um grupo usando o código de convite. EFEITO EXTERNO.",
    inputSchema: S({ instance: inst, inviteCode: str("Código de convite (22 caracteres)") }, ["instance", "inviteCode"]),
    handler: ({ instance, inviteCode }) => ev("GET", `/group/acceptInviteCode/${encodeURIComponent(instance)}`, { query: { inviteCode } }) },

  { name: "get_invite_info", group: "grupo",
    description: "Mostra os dados de um grupo a partir do código de convite, sem entrar. Só leitura.",
    inputSchema: S({ instance: inst, inviteCode: str("Código de convite (22 caracteres)") }, ["instance", "inviteCode"]),
    handler: ({ instance, inviteCode }) => ev("GET", `/group/inviteInfo/${encodeURIComponent(instance)}`, { query: { inviteCode } }) },

  { name: "find_group_infos", group: "grupo",
    description: "Retorna os metadados completos de um grupo. Só leitura.",
    inputSchema: S({ instance: inst, groupJid: str("JID do grupo") }, ["instance", "groupJid"]),
    handler: ({ instance, groupJid }) => ev("GET", `/group/findGroupInfos/${encodeURIComponent(instance)}`, { query: { groupJid } }) },

  { name: "leave_group", group: "grupo",
    description: "A instância SAI do grupo. AÇÃO DESTRUTIVA: confirme antes.",
    inputSchema: S({ instance: inst, groupJid: str("JID do grupo") }, ["instance", "groupJid"]),
    handler: ({ instance, groupJid }) => ev("DELETE", `/group/leaveGroup/${encodeURIComponent(instance)}`, { query: { groupJid } }) },

  // ═══════════════ CALL / LABEL / PROXY ═══════════════
  { name: "send_fake_call", group: "avancado",
    description: "Dispara uma chamada FALSA (toca e cai) para um número. EFEITO EXTERNO: confirme antes.",
    inputSchema: S({ instance: inst, number: str("Número de destino"), isVideo: bool("Chamada de vídeo"), callDuration: num("Duração em segundos") }, ["instance", "number"]),
    handler: ({ instance, ...b }) => ev("POST", `/call/offer/${encodeURIComponent(instance)}`, { body: b }) },

  { name: "find_labels", group: "chat",
    description: "Lista as etiquetas (labels) da instância. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]),
    handler: ({ instance }) => ev("GET", `/label/findLabels/${encodeURIComponent(instance)}`) },

  { name: "handle_label", group: "chat",
    description: "Adiciona ou remove uma etiqueta de um chat. EFEITO: muda as etiquetas do chat.",
    inputSchema: S({ instance: inst, number: str("Número/JID do chat"), labelId: str("ID da etiqueta"), action: { type: "string", enum: ["add", "remove"] } }, ["instance", "number", "labelId", "action"]),
    handler: ({ instance, number, labelId, action }) => ev("POST", `/label/handleLabel/${encodeURIComponent(instance)}`, { body: { number, labelId, action } }) },

  { name: "set_proxy", group: "config",
    description: "Configura um proxy para a instância. EFEITO: muda a saída de rede da sessão.",
    inputSchema: S({ instance: inst, host: str("Host do proxy"), port: str("Porta"), protocol: str("http/https/socks"), enabled: bool("Ativar"), username: str("Usuário"), password: str("Senha") }, ["instance", "host", "port", "protocol"]),
    handler: ({ instance, ...b }) => ev("POST", `/proxy/set/${encodeURIComponent(instance)}`, { body: b }) },

  { name: "find_proxy", group: "config",
    description: "Mostra o proxy configurado da instância. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]),
    handler: ({ instance }) => ev("GET", `/proxy/find/${encodeURIComponent(instance)}`) },

  // ═══════════════ INTEGRACOES: CHATBOTS (typebot/dify/flowise/evolutionBot) ═══════════════
  ...chatbot("typebot", "typebot", "Typebot", "typebotId",
    { url: str("URL do servidor Typebot"), typebot: str("Nome/ID do fluxo"), ...triggerProps, description: str("Descrição"), keywordFinish: str("Palavra para encerrar"), delayMessage: num("Espera entre mensagens (ms)"), unknownMessage: str("Mensagem para entrada não reconhecida"), listeningFromMe: bool("Ouvir as mensagens enviadas pela própria instância"), stopBotFromMe: bool("Parar o bot quando o dono envia"), keepOpen: bool("Manter a sessão aberta"), debounceTime: num("Tempo para juntar mensagens seguidas antes de responder (debounce)") },
    ["url", "typebot", "triggerType", "enabled"],
    { ...settingsCommon, typebotIdFallback: str("ID do typebot fallback") }),
  { name: "start_typebot", group: "integracao", description: "Inicia um fluxo Typebot para um contato específico. EFEITO: inicia o fluxo para o contato.",
    inputSchema: S({ instance: inst, url: str("URL do Typebot"), typebot: str("Nome do fluxo"), remoteJid: str("JID do contato"), startSession: bool("Iniciar sessão"), variables: arr({ type: "object" }, "Variáveis pré-preenchidas") }, ["instance", "url", "typebot", "remoteJid"]),
    handler: ({ instance, ...b }) => ev("POST", `/typebot/start/${encodeURIComponent(instance)}`, { body: b }) },

  ...chatbot("dify", "dify", "Dify", "difyId",
    { botType: { type: "string", enum: ["chatBot", "textGenerator", "agent", "workflow"] }, apiUrl: str("URL da API Dify"), apiKey: str("Chave da API Dify"), agentUrl: str("URL do agent (botType=agent)"), instructions: str("Instruções (textGenerator/agent)"), ...triggerProps, ...baseChatbotProps },
    ["botType", "triggerType", "enabled"],
    { ...settingsCommon, difyIdFallback: str("ID do dify fallback") }),

  ...chatbot("flowise", "flowise", "Flowise", "flowiseId",
    { apiUrl: str("URL da API Flowise"), apiKey: str("Chave da API Flowise"), ...triggerProps, ...baseChatbotProps },
    ["apiUrl", "triggerType", "enabled"],
    { ...settingsCommon, flowiseIdFallback: str("ID do flowise fallback") }),

  ...chatbot("evolutionBot", "evolution_bot", "EvolutionBot", "evolutionBotId",
    { apiUrl: str("URL da API do bot"), apiKey: str("Chave da API"), ...triggerProps, ...baseChatbotProps },
    ["apiUrl", "triggerType", "enabled"],
    { ...settingsCommon, botIdFallback: str("ID do bot fallback") }),

  // ═══════════════ INTEGRACAO: OPENAI (creds + bots + models) ═══════════════
  { name: "set_openai_creds", group: "integracao", description: "Cadastra uma credencial OpenAI (apiKey, segredo) na instância.",
    inputSchema: S({ instance: inst, name: str("Nome da credencial"), apiKey: str("Chave da API OpenAI") }, ["instance", "name", "apiKey"]),
    handler: ({ instance, name, apiKey }) => ev("POST", `/openai/creds/${encodeURIComponent(instance)}`, { body: { name, apiKey } }) },
  { name: "find_openai_creds", group: "integracao", description: "Lista as credenciais OpenAI da instância. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]), handler: ({ instance }) => ev("GET", `/openai/creds/${encodeURIComponent(instance)}`) },
  { name: "delete_openai_creds", group: "integracao", description: "APAGA uma credencial OpenAI por id. AÇÃO DESTRUTIVA: confirme antes.",
    inputSchema: S({ instance: inst, openaiCredsId: str("ID da credencial") }, ["instance", "openaiCredsId"]),
    handler: ({ instance, openaiCredsId }) => ev("DELETE", `/openai/creds/${encodeURIComponent(openaiCredsId)}/${encodeURIComponent(instance)}`) },
  { name: "create_openai_bot", group: "integracao", description: "Cria um bot OpenAI (assistant/chatCompletion) na instância.",
    inputSchema: S({ instance: inst, openaiCredsId: str("ID da credencial OpenAI"), botType: { type: "string", enum: ["assistant", "chatCompletion"] }, ...triggerProps, assistantId: str("ID do assistant"), functionUrl: str("URL de function calling"), model: str("Modelo (chatCompletion)"), systemMessages: arr(str(), "Mensagens de sistema"), assistantMessages: arr(str(), "Mensagens do assistente"), userMessages: arr(str(), "Mensagens do usuário"), maxTokens: num("Máximo de tokens") }, ["instance", "openaiCredsId", "botType", "triggerType", "enabled"]),
    handler: ({ instance, ...b }) => ev("POST", `/openai/create/${encodeURIComponent(instance)}`, { body: b }) },
  { name: "find_openai_bot", group: "integracao", description: "Lista os bots OpenAI da instância. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]), handler: ({ instance }) => ev("GET", `/openai/find/${encodeURIComponent(instance)}`) },
  { name: "fetch_openai_bot", group: "integracao", description: "Detalha um bot OpenAI por id. Só leitura.",
    inputSchema: S({ instance: inst, openaiBotId: str("ID do bot") }, ["instance", "openaiBotId"]),
    handler: ({ instance, openaiBotId }) => ev("GET", `/openai/fetch/${encodeURIComponent(openaiBotId)}/${encodeURIComponent(instance)}`) },
  { name: "update_openai_bot", group: "integracao", description: "Atualiza um bot OpenAI por id.",
    inputSchema: S({ instance: inst, openaiBotId: str("ID do bot"), openaiCredsId: str("Credencial"), botType: { type: "string", enum: ["assistant", "chatCompletion"] }, ...triggerProps, assistantId: str("ID do assistant"), functionUrl: str("URL function"), model: str("Modelo"), maxTokens: num("Máximo de tokens") }, ["instance", "openaiBotId"]),
    handler: ({ instance, openaiBotId, ...b }) => ev("PUT", `/openai/update/${encodeURIComponent(openaiBotId)}/${encodeURIComponent(instance)}`, { body: b }) },
  { name: "delete_openai_bot", group: "integracao", description: "APAGA um bot OpenAI por id. AÇÃO DESTRUTIVA: confirme antes.",
    inputSchema: S({ instance: inst, openaiBotId: str("ID do bot") }, ["instance", "openaiBotId"]),
    handler: ({ instance, openaiBotId }) => ev("DELETE", `/openai/delete/${encodeURIComponent(openaiBotId)}/${encodeURIComponent(instance)}`) },
  { name: "set_openai_settings", group: "integracao", description: "Define as configurações gerais da OpenAI (transcrição de áudio, fallback etc.).",
    inputSchema: S({ instance: inst, openaiCredsId: str("Credencial padrão"), openaiIdFallback: str("Bot fallback"), speechToText: bool("Transcrever áudio via OpenAI"), expire: num("Expiração"), delayMessage: num("Espera entre mensagens (ms)") }, ["instance"]),
    handler: ({ instance, ...b }) => ev("POST", `/openai/settings/${encodeURIComponent(instance)}`, { body: b }) },
  { name: "fetch_openai_settings", group: "integracao", description: "Mostra as configurações da OpenAI. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]), handler: ({ instance }) => ev("GET", `/openai/fetchSettings/${encodeURIComponent(instance)}`) },
  { name: "change_openai_status", group: "integracao", description: "Muda o status da sessão OpenAI de um contato.",
    inputSchema: S({ instance: inst, remoteJid: str("JID do contato"), status: { type: "string", enum: ["opened", "paused", "closed"] } }, ["instance", "remoteJid", "status"]),
    handler: ({ instance, remoteJid, status }) => ev("POST", `/openai/changeStatus/${encodeURIComponent(instance)}`, { body: { remoteJid, status } }) },
  { name: "fetch_openai_sessions", group: "integracao", description: "Lista as sessões de um bot OpenAI. Só leitura.",
    inputSchema: S({ instance: inst, openaiBotId: str("ID do bot") }, ["instance", "openaiBotId"]),
    handler: ({ instance, openaiBotId }) => ev("GET", `/openai/fetchSessions/${encodeURIComponent(openaiBotId)}/${encodeURIComponent(instance)}`) },
  { name: "get_openai_models", group: "integracao", description: "Lista os modelos OpenAI disponíveis. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]), handler: ({ instance }) => ev("GET", `/openai/getModels/${encodeURIComponent(instance)}`) },

  // ═══════════════ INTEGRACAO: CHATWOOT (inbox/atendimento) ═══════════════
  { name: "set_chatwoot", group: "integracao", description: "Configura a integração Chatwoot (inbox de atendimento). Contém token (segredo).",
    inputSchema: S({ instance: inst, enabled: bool("Ativar"), accountId: str("ID da conta"), token: str("Token de acesso"), url: str("URL do Chatwoot"), nameInbox: str("Nome do inbox"), signMsg: bool("Assinar mensagens"), signDelimiter: str("Delimitador"), number: str("Número da instância"), reopenConversation: bool("Reabrir conversas"), conversationPending: bool("Iniciar como pendente"), mergeBrazilContacts: bool("Mesclar contatos BR"), importContacts: bool("Importar contatos"), importMessages: bool("Importar mensagens"), daysLimitImportMessages: num("Limite de dias"), autoCreate: bool("Auto-criar inbox"), organization: str("Nome do bot"), logo: str("URL do logo"), ignoreJids: arr(str(), "JIDs ignorados") }, ["instance", "enabled", "accountId", "token", "url", "signMsg", "reopenConversation", "conversationPending"]),
    handler: ({ instance, ...b }) => ev("POST", `/chatwoot/set/${encodeURIComponent(instance)}`, { body: b }) },
  { name: "find_chatwoot", group: "integracao", description: "Mostra a configuração Chatwoot da instância. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]), handler: ({ instance }) => ev("GET", `/chatwoot/find/${encodeURIComponent(instance)}`) },

  // ═══════════════ INTEGRACAO: EVENTOS (websocket/rabbitmq/sqs) ═══════════════
  { name: "set_websocket", group: "integracao", description: "Configura a emissão de eventos via WebSocket. ATENÇÃO LGPD: exporta eventos COM o conteúdo das mensagens, que são dados pessoais (PII), para sistema externo.",
    inputSchema: S({ instance: inst, enabled: bool("Ativar"), events: arr(str(), "Eventos, ex.: MESSAGES_UPSERT") }, ["instance", "enabled"]),
    handler: ({ instance, enabled, events }) => ev("POST", `/websocket/set/${encodeURIComponent(instance)}`, { body: { websocket: { enabled, events: events || [] } } }) },
  { name: "find_websocket", group: "integracao", description: "Mostra a configuração de WebSocket. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]), handler: ({ instance }) => ev("GET", `/websocket/find/${encodeURIComponent(instance)}`) },
  { name: "set_rabbitmq", group: "integracao", description: "Configura a emissão de eventos via RabbitMQ. ATENÇÃO LGPD: exporta eventos COM o conteúdo das mensagens, que são dados pessoais (PII), para sistema externo.",
    inputSchema: S({ instance: inst, enabled: bool("Ativar"), events: arr(str(), "Eventos") }, ["instance", "enabled"]),
    handler: ({ instance, enabled, events }) => ev("POST", `/rabbitmq/set/${encodeURIComponent(instance)}`, { body: { rabbitmq: { enabled, events: events || [] } } }) },
  { name: "find_rabbitmq", group: "integracao", description: "Mostra a configuração de RabbitMQ. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]), handler: ({ instance }) => ev("GET", `/rabbitmq/find/${encodeURIComponent(instance)}`) },
  { name: "set_sqs", group: "integracao", description: "Configura a emissão de eventos via AWS SQS. ATENÇÃO LGPD: exporta eventos COM o conteúdo das mensagens, que são dados pessoais (PII), para sistema externo.",
    inputSchema: S({ instance: inst, enabled: bool("Ativar"), events: arr(str(), "Eventos") }, ["instance", "enabled"]),
    handler: ({ instance, enabled, events }) => ev("POST", `/sqs/set/${encodeURIComponent(instance)}`, { body: { sqs: { enabled, events: events || [] } } }) },
  { name: "find_sqs", group: "integracao", description: "Mostra a configuração de SQS. Só leitura.",
    inputSchema: S({ instance: inst }, ["instance"]), handler: ({ instance }) => ev("GET", `/sqs/find/${encodeURIComponent(instance)}`) },

  // ───────────────────────── CURINGA ─────────────────────────
  { name: "raw_request", group: "avancado",
    description: "AVANÇADO: chama endpoints da Evolution API não cobertos pelas outras tools. GUARDA: bloqueia ações destrutivas conhecidas: caminhos com delete/logout/leave/revoke/block/offer, mesmo codificados na URL, e updateParticipant com action=remove ou demote no corpo. Assim força o uso das tools dedicadas, que o plugin marca para pedir confirmação. No Claude Code, a send_fake_call (do caminho offer) fica fora dessa marca. Sem o plugin, esse freio não existe. NÃO é lista de permissão (allowlist): outros endpoints de escrita continuam acessíveis; confirme antes de operações com efeito externo.",
    inputSchema: S({
      method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH"] },
      path: str("Caminho iniciando com /, ex.: /message/sendList/minha_instancia"),
      body: { type: "object", description: "Corpo JSON (opcional)" },
      query: { type: "object", description: "Querystring (opcional), ex.: { groupJid: '...' }" },
    }, ["method", "path"]),
    handler: ({ method, path, body, query }) => {
      // Normaliza para a checagem: decodifica percent-encoding (pega /%64elete e
      // double-encoding) e descarta a querystring antes de testar.
      let dec = String(path);
      for (let i = 0; i < 3 && /%[0-9a-f]{2}/i.test(dec); i++) {
        try { dec = decodeURIComponent(dec); } catch { break; }
      }
      const pathname = dec.split("?")[0];
      // SSRF: exige caminho relativo ao host (comeca com / e nao com //).
      if (!pathname.startsWith("/") || pathname.startsWith("//")) {
        throw new Error("raw_request: 'path' deve ser relativo, começar com / e não com //.");
      }
      const low = pathname.toLowerCase();
      // Denylist de acoes destrutivas no PATH. Verbo em QUALQUER posicao (nao so
      // inicio de segmento): pega updateBlockStatus ("block" no meio), revokeInviteCode,
      // leaveGroup, deleteMessageForEveryone e call/offer (chamada falsa). Nenhum
      // endpoint de LEITURA da Evolution contem essas substrings -> sem falso-positivo.
      if (/(delete|logout|leave|revoke|block|offer)/i.test(low)) {
        throw new Error("raw_request bloqueado: ação destrutiva ou externa no caminho (delete/logout/leave/revoke/block/offer). Use a tool dedicada (com o plugin, as destrutivas pedem confirmação; no Claude Code a send_fake_call não) ou avise antes.");
      }
      // Destrutividade carregada no BODY (nao no path): expulsar/rebaixar membro de
      // grupo. A denylist de path e cega para isso, entao inspeciona o body tambem.
      if (/\/group\/updateparticipant/i.test(low) && /"action"\s*:\s*"(remove|demote)"/i.test(JSON.stringify(body || {}))) {
        throw new Error("raw_request bloqueado: updateParticipant com action=remove ou demote expulsa ou rebaixa membros. Use a tool update_participant (com o plugin, ela pede confirmação).");
      }
      return ev(method, path, { body, query });
    } },
];

// Pre-compila um validador ajv por tool. O SDK low-level NAO valida o input
// contra o inputSchema; sem isto, args ausentes/errados chegavam ao handler.
for (const t of tools) {
  try {
    t._validate = ajv.compile(t.inputSchema);
  } catch (e) {
    console.error(`[evolution-mcp] inputSchema inválido em ${t.name}: ${e.message}`);
    process.exit(1);
  }
}

// Redacao de segredos: mascara token/apiKey/senha em QUALQUER resposta antes de
// devolver ao chat/LLM. Secrets nao devem vazar no transcript (find_chatwoot,
// find_openai_creds, find_proxy, find/fetch dos chatbots etc. retornam segredos).
// Mantem os ultimos 4 chars para o usuario confirmar a identidade do segredo.
const SECRET_KEY = /^(api[_-]?key|token|password|passwd|secret|client[_-]?secret|access[_-]?token)$/i;
function redactSecrets(v) {
  if (Array.isArray(v)) return v.map(redactSecrets);
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] = (SECRET_KEY.test(k) && typeof val === "string" && val)
        ? (val.length > 4 ? "***" + val.slice(-4) : "***")
        : redactSecrets(val);
    }
    return out;
  }
  return v;
}

const server = new Server({ name: "evolution-api", version: "2.2.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const tool = tools.find((t) => t.name === req.params.name);
  if (!tool) return { content: [{ type: "text", text: `Tool desconhecida: ${req.params.name}` }], isError: true };
  const args = req.params.arguments || {};
  if (!tool._validate(args)) {
    return { content: [{ type: "text", text: `Erro de validação em ${tool.name}: ${ajv.errorsText(tool._validate.errors)}` }], isError: true };
  }
  try {
    const result = await tool.handler(args);
    const safe = redactSecrets(result);
    return { content: [{ type: "text", text: typeof safe === "string" ? safe : JSON.stringify(safe, null, 2) }] };
  } catch (e) {
    return { content: [{ type: "text", text: `Erro: ${e.message}` }], isError: true };
  }
});

// Graceful shutdown (item do checklist mcp-development).
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => { console.error(`[evolution-mcp] ${sig} recebido, encerrando.`); process.exit(0); });
}

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[evolution-mcp] rodando via stdio. ${tools.length} tools. BASE=${BASE}`);
