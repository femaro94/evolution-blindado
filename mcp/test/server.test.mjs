// Suite de testes do MCP.
// Estrategia: sobe o dist/server.mjs REAL (o bundle que o host roda) via stdio (SDK Client) e poe um servidor HTTP
// mock no lugar da Evolution API (EVOLUTION_BASE_URL -> mock). Testa o caminho
// completo (JSON-RPC -> validacao ajv -> handler -> fetch -> redacao) sem tocar a
// Evolution real nem disparar WhatsApp. Mock captura method/path/body/query.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

let mock, port, client, transport;
let calls = [];                 // requisicoes que o server fez ao "Evolution"
let nextResponse = { status: 200, body: { ok: true } };

// extrai o JSON de texto do primeiro content de um resultado de callTool
function payload(res) {
  const t = res.content?.[0]?.text ?? "";
  try { return JSON.parse(t); } catch { return t; }
}
const lastCall = () => calls.at(-1);

// Gera os args MINIMOS validos de um inputSchema (so os required), honrando
// type/enum/minItems/uniqueItems: usado pelo smoke test das 127 tools.
function sample(schema) {
  if (!schema || typeof schema !== "object") return "x";
  if (schema.enum) return schema.enum[0];
  const t = schema.type;
  if (t === "string") return "x";
  if (t === "number" || t === "integer") return schema.minimum ?? 1;
  if (t === "boolean") return true;
  if (t === "array") {
    const n = schema.minItems || 1;
    const items = schema.items || { type: "string" };
    return Array.from({ length: n }, (_, i) => {
      const v = sample(items);
      return schema.uniqueItems && typeof v === "string" ? v + i : v;
    });
  }
  if (t === "object" || schema.properties) {
    const o = {};
    for (const k of (schema.required || [])) o[k] = sample((schema.properties || {})[k]);
    return o;
  }
  return "x";
}

before(async () => {
  // 1. servidor HTTP que finge ser a Evolution API
  mock = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString();
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
      calls.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(nextResponse.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(nextResponse.body));
    });
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  port = mock.address().port;

  // 2. sobe o bundle dist/server.mjs apontando para o mock
  transport = new StdioClientTransport({
    command: "node",
    args: [join(ROOT, "dist", "server.mjs")],
    cwd: ROOT,
    env: { ...process.env, EVOLUTION_BASE_URL: `http://127.0.0.1:${port}`, EVOLUTION_API_KEY: "testkey" },
    stderr: "ignore",
  });
  client = new Client({ name: "evolution-mcp-test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(transport);
});

after(async () => {
  await client?.close();
  await new Promise((r) => mock.close(r));
});

beforeEach(() => {
  calls = [];
  nextResponse = { status: 200, body: { ok: true } };
});

test("tools/list expoe 127 tools, todas com name/description/inputSchema", async () => {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 127);
  for (const t of tools) {
    assert.ok(t.name && typeof t.name === "string", `tool sem name`);
    assert.ok(t.description && t.description.length > 10, `${t.name} sem description`);
    assert.equal(t.inputSchema?.type, "object", `${t.name} inputSchema invalido`);
  }
  // nomes unicos
  assert.equal(new Set(tools.map((t) => t.name)).size, 127);
});

test("send_text: monta POST /message/sendText/<inst> com body {number,text} e header apikey", async () => {
  const res = await client.callTool({ name: "send_text", arguments: { instance: "minha_instancia", number: "5500900000000", text: "oi" } });
  assert.ok(!res.isError, "nao deveria ser erro");
  const c = lastCall();
  assert.equal(c.method, "POST");
  assert.equal(c.url, "/message/sendText/minha_instancia");
  assert.deepEqual(c.body, { number: "5500900000000", text: "oi" });
  assert.equal(c.headers.apikey, "testkey");      // auth correta
});

test("send_text: propaga campos novos da base Metadata (quoted/delay)", async () => {
  await client.callTool({ name: "send_text", arguments: { instance: "i", number: "5", text: "oi", delay: 0, quoted: { key: { id: "X" } } } });
  const c = lastCall();
  assert.equal(c.body.delay, 0);                  // delay=0 preservado, nao virou default
  assert.deepEqual(c.body.quoted, { key: { id: "X" } });
});

test("send_text: input invalido (sem text) -> isError e NAO chama a Evolution", async () => {
  const res = await client.callTool({ name: "send_text", arguments: { instance: "i", number: "5" } });
  assert.ok(res.isError, "deveria ser erro de validacao");
  assert.equal(calls.length, 0, "nao deveria ter feito request");
});

test("send_text: campo extra rejeitado (additionalProperties:false)", async () => {
  const res = await client.callTool({ name: "send_text", arguments: { instance: "i", number: "5", text: "oi", foo: "bar" } });
  assert.ok(res.isError);
  assert.equal(calls.length, 0);
});

test("instance_status: GET /instance/connectionState/<inst>", async () => {
  await client.callTool({ name: "instance_status", arguments: { instance: "minha_instancia" } });
  const c = lastCall();
  assert.equal(c.method, "GET");
  assert.equal(c.url, "/instance/connectionState/minha_instancia");
});

test("grupo: update_group_subject manda groupJid na QUERY (convencao confirmada)", async () => {
  await client.callTool({ name: "update_group_subject", arguments: { instance: "i", groupJid: "120@g.us", subject: "Novo" } });
  const c = lastCall();
  assert.equal(c.method, "POST");
  assert.ok(c.url.startsWith("/group/updateGroupSubject/i?"), `url: ${c.url}`);
  assert.match(c.url, /groupJid=120%40g\.us/);    // groupJid vai na querystring
  assert.deepEqual(c.body, { subject: "Novo" });  // body so com subject
});

test("grupo: list_groups passa getParticipants na query", async () => {
  await client.callTool({ name: "list_groups", arguments: { instance: "i", getParticipants: true } });
  const c = lastCall();
  assert.equal(c.method, "GET");
  assert.match(c.url, /getParticipants=true/);
});

test("send_poll: selectableCount=0 preservado (?? em vez de ||)", async () => {
  await client.callTool({ name: "send_poll", arguments: { instance: "i", number: "5", name: "P?", selectableCount: 0, values: ["a", "b"] } });
  assert.equal(lastCall().body.selectableCount, 0);
});

test("send_poll: menos de 2 opcoes rejeitado localmente (minItems:2)", async () => {
  const res = await client.callTool({ name: "send_poll", arguments: { instance: "i", number: "5", name: "P?", values: ["so-uma"] } });
  assert.ok(res.isError);
  assert.equal(calls.length, 0);
});

test("raw_request: bloqueia bypass do freio (updateBlockStatus) sem chamar a API", async () => {
  const res = await client.callTool({ name: "raw_request", arguments: { method: "POST", path: "/chat/updateBlockStatus/i", body: { number: "5", status: "block" } } });
  assert.ok(res.isError, "deveria bloquear");
  assert.equal(calls.length, 0);
});

test("raw_request: bloqueia updateParticipant action=remove (destrutividade no body)", async () => {
  const res = await client.callTool({ name: "raw_request", arguments: { method: "POST", path: "/group/updateParticipant/i", query: { groupJid: "120@g.us" }, body: { action: "remove", participants: ["5"] } } });
  assert.ok(res.isError);
  assert.equal(calls.length, 0);
});

test("raw_request: permite endpoint seguro (sendText)", async () => {
  const res = await client.callTool({ name: "raw_request", arguments: { method: "POST", path: "/message/sendText/i", body: { number: "5", text: "oi" } } });
  assert.ok(!res.isError);
  assert.equal(lastCall().url, "/message/sendText/i");
});

test("redacao: find_chatwoot mascara o token na resposta", async () => {
  nextResponse = { status: 200, body: { enabled: true, accountId: "7", token: "abc123SUPERSECRET7890", url: "https://cw" } };
  const res = await client.callTool({ name: "find_chatwoot", arguments: { instance: "i" } });
  const out = payload(res);
  assert.equal(out.token, "***7890", "token deveria estar mascarado");
  assert.equal(out.accountId, "7");               // nao-secreto intacto
  assert.equal(out.url, "https://cw");
});

test("erro HTTP da Evolution vira isError com status (sem vazar apikey)", async () => {
  nextResponse = { status: 400, body: { message: "Bad Request" } };
  const res = await client.callTool({ name: "find_settings", arguments: { instance: "i" } });
  assert.ok(res.isError);
  assert.match(res.content[0].text, /400/);
  assert.ok(!res.content[0].text.includes("testkey"), "nao pode vazar a apikey");
});

test("smoke: TODAS as 127 tools montam 1 request valido sem crash (args minimos do schema)", async () => {
  const { tools } = await client.listTools();
  // raw_request precisa de path absoluto seguro (o gerador nao adivinha isso)
  const overrides = { raw_request: { method: "GET", path: "/instance/fetchInstances" } };
  const fails = [];
  let ok = 0;
  for (const t of tools) {
    calls = [];
    nextResponse = { status: 200, body: { ok: true } };
    const args = overrides[t.name] || sample(t.inputSchema);
    let res;
    try { res = await client.callTool({ name: t.name, arguments: args }); }
    catch (e) { fails.push(`${t.name}: throw ${e.message}`); continue; }
    if (res.isError) { fails.push(`${t.name}: isError -> ${(res.content?.[0]?.text || "").slice(0, 90)}`); continue; }
    if (calls.length !== 1) { fails.push(`${t.name}: fez ${calls.length} requests (esperado 1)`); continue; }
    if (!calls[0].url.startsWith("/")) { fails.push(`${t.name}: path invalido ${calls[0].url}`); continue; }
    ok++;
  }
  assert.deepEqual(fails, [], `\n${fails.length} tool(s) falharam:\n${fails.join("\n")}`);
  assert.equal(ok, tools.length, `cobertura de handler: ${ok}/${tools.length}`);
});

test("erro HTTP com segredo no corpo chega redigido", async () => {
  nextResponse = { status: 401, body: { message: "Unauthorized", apikey: "xxxxxxxxxxxxxxxx1234", token: "yyyyyyyyyyyyyyyy5678" } };
  const res = await client.callTool({ name: "find_settings", arguments: { instance: "i" } });
  assert.ok(res.isError);
  const texto = res.content[0].text;
  assert.match(texto, /401/);
  assert.ok(!texto.includes("xxxxxxxxxxxxxxxx"), "apikey do corpo do erro vazou");
  assert.ok(!texto.includes("yyyyyyyyyyyyyyyy"), "token do corpo do erro vazou");
  assert.match(texto, /\*\*\*1234/);
  assert.match(texto, /Unauthorized/);            // o resto do corpo continua legível
});

test("AÇÃO DESTRUTIVA nas descrições = destrutivas.json (15)", async () => {
  const { tools } = await client.listTools();
  const marcadas = tools.filter((t) => t.description.includes("AÇÃO DESTRUTIVA")).map((t) => t.name).sort();
  const lista = JSON.parse(readFileSync(join(ROOT, "destrutivas.json"), "utf8")).sort();
  assert.equal(lista.length, 15);
  assert.deepEqual(marcadas, lista);
});
