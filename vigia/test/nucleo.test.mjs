// Núcleo com relógio congelado: os 10 cenários medidos (com nomes fictícios), as correções
// R1, R2 e R3, os freios da auto-cura e a volta com prova.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import * as nucleo from '../nucleo.mjs';

const { avaliar, registrarReinicio } = nucleo;

const MIN = 60000;
const EXEMPLO = JSON.parse(readFileSync(new URL('../config.exemplo.json', import.meta.url), 'utf8'));
const CONFIG = { ...EXEMPLO, referencia: 'instancia_referencia', grupoJid: '120363000000000000@g.us' };

const seg = (ms) => Math.floor(ms / 1000);
const ok = (corpo) => ({ status: 200, corpo });
const lote = (itens) => ok({ messages: { records: itens, total: itens.length, pages: 1 } });
const msg = (ts, fromMe) => ({ key: { id: `M${ts}`, fromMe }, messageTimestamp: seg(ts) });
const GRUPO_OK = ok({ participants: [{ id: 'a' }, { id: 'b' }] });

function rodar({ agora, estado = {}, alvo, ref, socket = GRUPO_OK, config = {} }) {
  const r = avaliar({
    agora,
    config: { ...CONFIG, ...config },
    estado,
    frescorAlvo: alvo,
    frescorReferencia: ref,
    sondaSocket: socket,
  });
  return { ...r, estado };
}

// Horários em UTC; o fuso da config é -3.
const MADRUGADA_0300 = Date.UTC(2026, 8, 2, 6, 0, 5);
const ATIVO_1139 = Date.UTC(2026, 8, 1, 14, 39, 5);
const ATIVO_1027 = Date.UTC(2026, 8, 1, 13, 27, 5);
const TARDE_1400 = Date.UTC(2026, 8, 2, 17, 0, 0);
const PICO_1650 = Date.UTC(2026, 8, 2, 19, 50, 0);
const MADRUGADA_0330 = Date.UTC(2026, 8, 2, 6, 30, 0);

const CENARIOS = [
  {
    nome: '1. madrugada, alvo 8,5 min sem receber, referência avançou, piso 150: não cura',
    agora: MADRUGADA_0300,
    estado: { falhas: 1, tsAlvo: MADRUGADA_0300 - 8.5 * MIN, tsReferencia: MADRUGADA_0300 - 20 * MIN },
    alvo: lote([msg(MADRUGADA_0300 - 8.5 * MIN, false), msg(MADRUGADA_0300 - 12 * MIN, false)]),
    ref: lote([msg(MADRUGADA_0300 - 2.8 * MIN, false)]),
    espera: { curar: false },
  },
  {
    nome: '2. zumbi: enviando, última recebida há 34 min, referência avançou: cura',
    agora: ATIVO_1139,
    estado: { falhas: 1, desde: ATIVO_1139 - 6 * MIN, tsAlvo: ATIVO_1139 - 34 * MIN, tsReferencia: ATIVO_1139 - 30 * MIN },
    alvo: lote([msg(ATIVO_1139 - MIN, true), msg(ATIVO_1139 - 3 * MIN, true), msg(ATIVO_1139 - 34 * MIN, false)]),
    ref: lote([msg(ATIVO_1139 - 0.5 * MIN, false)]),
    espera: { curar: true },
  },
  {
    nome: '3. falha de DNS do vigia (EAI_AGAIN): não cura',
    agora: ATIVO_1027,
    estado: { falhas: 1 },
    alvo: { erroRede: 'EAI_AGAIN' },
    ref: lote([msg(ATIVO_1027 - MIN, false)]),
    espera: { curar: false, rede: true },
  },
  {
    nome: '4. texto de conversa com "Connection Closed": não cura',
    agora: TARDE_1400,
    estado: {},
    alvo: lote([{ ...msg(TARDE_1400 - MIN, false), message: { conversation: 'olha o erro: Connection Closed no servidor' } }]),
    ref: lote([msg(TARDE_1400 - 2 * MIN, false)]),
    espera: { curar: false, avisar: false },
  },
  {
    nome: '5. lote inteiro de enviadas: cura',
    agora: TARDE_1400,
    estado: { falhas: 1, desde: TARDE_1400 - 40 * MIN },
    alvo: lote([msg(TARDE_1400 - MIN, true), msg(TARDE_1400 - 5 * MIN, true), msg(TARDE_1400 - 9 * MIN, true)]),
    ref: lote([msg(TARDE_1400 - MIN, false)]),
    espera: { curar: true },
  },
  {
    nome: '6. operação normal: não alarma, não cura',
    agora: TARDE_1400,
    estado: { tsAlvo: TARDE_1400 - 5 * MIN },
    alvo: lote([msg(TARDE_1400 - 0.2 * MIN, false), msg(TARDE_1400 - MIN, true)]),
    ref: lote([msg(TARDE_1400 - 3 * MIN, false)]),
    espera: { curar: false, avisar: false },
  },
  {
    nome: '7. grupo 404 "forbidden" (perda de vínculo): não cura',
    agora: TARDE_1400,
    estado: { falhas: 1, tsAlvo: TARDE_1400 - 2 * MIN },
    alvo: lote([msg(TARDE_1400 - MIN, false)]),
    ref: lote([msg(TARDE_1400 - 2 * MIN, false)]),
    socket: { status: 404, corpo: { status: 404, error: 'Not Found', response: { message: ['No participants', 'Error: forbidden'] } } },
    espera: { curar: false, avisar: true },
  },
  {
    nome: '8. as duas paradas em horário de pico: cura',
    agora: PICO_1650,
    estado: { falhas: 1, desde: PICO_1650 - 32 * MIN, tsAlvo: PICO_1650 - 32 * MIN, tsReferencia: PICO_1650 - 76 * MIN },
    alvo: lote([msg(PICO_1650 - 32 * MIN, false)]),
    ref: lote([msg(PICO_1650 - 76 * MIN, false)]),
    espera: { curar: true },
  },
  {
    nome: '9. as duas quietas de madrugada: não cura',
    agora: MADRUGADA_0330,
    estado: { falhas: 1, tsAlvo: MADRUGADA_0330 - 170 * MIN, tsReferencia: MADRUGADA_0330 - 200 * MIN },
    alvo: lote([msg(MADRUGADA_0330 - 170 * MIN, false)]),
    ref: lote([msg(MADRUGADA_0330 - 200 * MIN, false)]),
    espera: { curar: false },
  },
  {
    nome: '10. as duas leituras com ETIMEDOUT: não cura',
    agora: PICO_1650,
    estado: { falhas: 1 },
    alvo: { erroRede: 'ETIMEDOUT' },
    ref: { status: 502, corpo: { message: 'connect ETIMEDOUT evolution.exemplo.com:443' } },
    espera: { curar: false, rede: true },
  },
];

for (const c of CENARIOS) {
  test(c.nome, () => {
    const r = rodar({ ...c, estado: structuredClone(c.estado) });
    assert.equal(r.curar, c.espera.curar);
    if (c.espera.avisar !== undefined) assert.equal(r.avisar, c.espera.avisar);
    if (c.espera.rede) assert.equal(r.diagnostico.falhaDeRede, true);
  });
}

test('texto do alarme: fuso escrito, linha de ação, sem URL', () => {
  const r = rodar({ ...CENARIOS[1], estado: structuredClone(CENARIOS[1].estado) });
  assert.match(r.texto, /\(UTC-3\)/);
  assert.ok(r.texto.includes('Para agir na mão: reinicie o CONTAINER (`docker restart evolution_api`). Reiniciar só a instância pela API não resolveu nos 4 testes.'));
  assert.doesNotMatch(r.texto, /https?:/);
  assert.match(r.textoCura, /Tentativa 1 de 3/);
  assert.match(r.textoCura, /próxima mensagem recebida/);
});

test('soEnvia: sonda com Connection Closed cura e o VOLTOU depende da sonda', () => {
  const socket = { status: 500, corpo: { status: 500, error: 'Internal Server Error', response: { message: ['Connection Closed'] } } };
  const r = rodar({ agora: TARDE_1400, estado: { falhas: 1 }, config: { soEnvia: true }, alvo: null, ref: null, socket });
  assert.equal(r.curar, true);
  assert.match(r.textoCura, /sonda de grupo voltar a responder/);
});

test('11. R1: lote vazio alarma e não cura', () => {
  const r = rodar({ agora: TARDE_1400, estado: { falhas: 1 }, alvo: lote([]), ref: lote([msg(TARDE_1400 - MIN, false)]) });
  assert.equal(r.avisar, true);
  assert.equal(r.curar, false);
  assert.match(r.texto, /sem dado/);
});

test('12. R2: frescor HTTP 401 alarma e não cura', () => {
  const alvo = { status: 401, corpo: { status: 401, error: 'Unauthorized', response: { message: 'Unauthorized' } } };
  const r = rodar({ agora: TARDE_1400, estado: { falhas: 1 }, alvo, ref: lote([msg(TARDE_1400 - MIN, false)]) });
  assert.equal(r.avisar, true);
  assert.equal(r.curar, false);
  assert.match(r.texto, /erro de configuração/);
});

test('13. R3: soEnvia com lote só de enviadas e sonda socket ok não alarma nem cura', () => {
  const r = rodar({
    agora: TARDE_1400,
    estado: { falhas: 1 },
    config: { soEnvia: true },
    alvo: lote([msg(TARDE_1400 - MIN, true), msg(TARDE_1400 - 5 * MIN, true)]),
    ref: null,
  });
  assert.equal(r.avisar, false);
  assert.equal(r.curar, false);
  assert.equal(r.estado.falhas, 0);
});

const SO_ENVIADAS = lote([msg(TARDE_1400 - MIN, true), msg(TARDE_1400 - 5 * MIN, true)]);

test('14. freio: 3 tentativas já gastas não cura e pede gente', () => {
  const estado = { falhas: 1, cura: { tentativas: 3, ultima: TARDE_1400 - 5 * 60 * MIN } };
  const r = rodar({ agora: TARDE_1400, estado, alvo: SO_ENVIADAS, ref: null });
  assert.equal(r.curar, false);
  assert.match(r.texto, /precisa de gente/);
});

test('15. freio: último reinício há 30 min não cura', () => {
  const estado = { falhas: 1, cura: { tentativas: 1, ultima: TARDE_1400 - 30 * MIN } };
  const r = rodar({ agora: TARDE_1400, estado, alvo: SO_ENVIADAS, ref: null });
  assert.equal(r.curar, false);
  assert.match(r.texto, /freio de 1,0 h/);
});

test('16. recusa do Docker há 5 min: não cura e não gasta tentativa', () => {
  const estado = { falhas: 1, cura: { tentativas: 1, ultima: TARDE_1400 - 3 * 60 * MIN } };
  registrarReinicio(estado, { ok: false, agora: TARDE_1400 - 5 * MIN });
  assert.equal(estado.cura.tentativas, 1);
  assert.equal(estado.cura.ultimaRecusa, TARDE_1400 - 5 * MIN);
  const r = rodar({ agora: TARDE_1400, estado, alvo: SO_ENVIADAS, ref: null });
  assert.equal(r.curar, false);
  assert.equal(r.tentativas, 1);
  // Passada a espera de 15 min, volta a curar.
  const depois = rodar({ agora: TARDE_1400 + 11 * MIN, estado, alvo: SO_ENVIADAS, ref: null });
  assert.equal(depois.curar, true);
});

test('registrarReinicio com ok conta a tentativa e marca a hora', () => {
  const estado = registrarReinicio({}, { ok: true, agora: TARDE_1400 });
  assert.deepEqual(estado.cura, { ultima: TARDE_1400, tentativas: 1, ultimaRecusa: 0 });
});

test('17. sem motivo e sem prova preserva o início; com prova emite VOLTOU desde o início real', () => {
  const estado = {
    falhas: 0,
    alarmado: true,
    desde: TARDE_1400 - 40 * MIN,
    ultimoAlarme: TARDE_1400 - 10 * MIN,
    tsAlvo: TARDE_1400 - 5 * MIN,
  };
  const primeiro = rodar({ agora: TARDE_1400, estado, alvo: lote([msg(TARDE_1400 - 5 * MIN, false)]), ref: null });
  assert.equal(primeiro.avisar, false);
  assert.equal(estado.alarmado, true);
  assert.equal(estado.desde, TARDE_1400 - 40 * MIN);

  const segundo = rodar({ agora: TARDE_1400 + 3 * MIN, estado, alvo: lote([msg(TARDE_1400 + 2 * MIN, false)]), ref: null });
  assert.equal(segundo.avisar, true);
  assert.match(segundo.texto, /VOLTOU/);
  assert.match(segundo.texto, /Ficou fora por cerca de 43,0 min/);
  assert.equal(estado.alarmado, false);
  assert.equal(estado.desde, 0);
});

test('núcleo puro: sem import, require, process, fs nem relógio; exporta só as duas funções', () => {
  const fonte = readFileSync(new URL('../nucleo.mjs', import.meta.url), 'utf8');
  for (const padrao of [/\bimport\b/, /\brequire\(/, /\bprocess\./, /\bfs\b/, /Date\.now/]) {
    assert.doesNotMatch(fonte, padrao);
  }
  assert.deepEqual(Object.keys(nucleo).sort(), ['avaliar', 'registrarReinicio']);
});
