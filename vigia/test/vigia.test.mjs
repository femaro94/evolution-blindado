// Executor contra uma Evolution falsa em 127.0.0.1 (porta 0) e o docker-falso.mjs, que grava os
// argumentos recebidos. Nenhuma rede real.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { argumentos, redigir, validarConfig } from '../vigia.mjs';

const VIGIA = fileURLToPath(new URL('../vigia.mjs', import.meta.url));
const DOCKER_FALSO = fileURLToPath(new URL('./docker-falso.mjs', import.meta.url));
const CHAVE = 'chave-falsa-do-teste';
const GRUPO = '120363000000000000@g.us';
const MIN = 60000;
const WINDOWS = process.platform === 'win32';

const seg = (ms) => Math.floor(ms / 1000);
const lote = (itens) => ({ status: 200, corpo: { messages: { records: itens, total: itens.length, pages: 1 } } });
const msg = (ts, fromMe) => ({ key: { id: `M${ts}`, fromMe }, messageTimestamp: seg(ts) });
const SO_ENVIADAS = () => lote([msg(Date.now() - MIN, true), msg(Date.now() - 2 * MIN, true)]);
const GRUPO_OK = { status: 200, corpo: { participants: [{ id: 'a' }] } };
const FRESCOR = '/chat/findMessages/minha_instancia';
const SOCKET = '/group/participants/minha_instancia';

function servidor(rotas) {
  const pedidos = [];
  const srv = createServer((req, res) => {
    let corpo = '';
    req.on('data', (d) => { corpo += d; });
    req.on('end', () => {
      pedidos.push({ metodo: req.method, url: req.url, apikey: req.headers.apikey, corpo });
      const rota = rotas[req.url.split('?')[0]] || { status: 404, corpo: { error: 'Not Found' } };
      res.writeHead(rota.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(rota.corpo));
    });
  });
  return new Promise((pronto) => srv.listen(0, '127.0.0.1', () => pronto({
    base: `http://127.0.0.1:${srv.address().port}`,
    pedidos,
    fechar: () => {
      if (srv.closeAllConnections) srv.closeAllConnections();
      srv.close();
    },
  })));
}

function pasta() {
  return mkdtempSync(join(tmpdir(), 'vigia-teste-'));
}

function configurar(dir, extra = {}) {
  const cfg = {
    alvo: 'minha_instancia',
    referencia: null,
    grupoJid: GRUPO,
    reinicio: { modo: 'container', nome: 'evolution_api' },
    docker: [process.execPath, DOCKER_FALSO],
    captura: { janelaMin: 60, tetoSeg: 10 },
    dados: join(dir, 'dados'),
    avisos: [],
    heartbeat: null,
    ...extra,
  };
  const caminho = join(dir, 'config.json');
  writeFileSync(caminho, JSON.stringify(cfg));
  return caminho;
}

// Um strike já contado: o próximo ciclo curável confirma a queda e libera a cura.
function semear(dir, estado = { falhas: 1 }) {
  mkdirSync(join(dir, 'dados'), { recursive: true });
  writeFileSync(join(dir, 'dados', 'estado.json'), JSON.stringify(estado));
}

function vigia(args, env) {
  return new Promise((pronto) => {
    const filho = spawn(process.execPath, [VIGIA, ...args], { env: { ...process.env, ...env } });
    let saida = '';
    let erro = '';
    filho.stdout.on('data', (d) => { saida += d; });
    filho.stderr.on('data', (d) => { erro += d; });
    filho.on('close', (codigo) => pronto({ codigo, saida, erro }));
  });
}

const lerJson = (arquivo) => JSON.parse(readFileSync(arquivo, 'utf8'));
const registro = (arquivo) => (existsSync(arquivo)
  ? readFileSync(arquivo, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  : []);
const modo = (arquivo) => statSync(arquivo).mode & 0o777;

test('ciclo que cura: captura antes do reinício, tentativa contada, avisos por fora, heartbeat', async () => {
  const evo = await servidor({
    [FRESCOR]: SO_ENVIADAS(),
    [SOCKET]: GRUPO_OK,
    '/aviso': { status: 500, corpo: {} },
    '/heartbeat': { status: 200, corpo: {} },
  });
  const outro = await servidor({ '/message/sendText/instancia_aviso': { status: 201, corpo: {} } });
  try {
    const dir = pasta();
    semear(dir);
    const reg = join(dir, 'registro.txt');
    const config = configurar(dir, {
      avisos: [
        { tipo: 'webhook', url: `${evo.base}/aviso` },
        { tipo: 'whatsapp', baseUrl: outro.base, instancia: 'instancia_aviso', apiKeyEnv: 'AVISO_API_KEY', numero: '5500900000000' },
      ],
      heartbeat: { url: `${evo.base}/heartbeat` },
    });
    const r = await vigia(['--config', config], {
      EVOLUTION_BASE_URL: evo.base,
      EVOLUTION_API_KEY: CHAVE,
      AVISO_API_KEY: 'chave-do-aviso',
      DOCKER_FALSO_REGISTRO: reg,
    });

    assert.equal(r.codigo, 0, r.erro);
    assert.deepEqual(registro(reg), [['logs', '--since', '60m', 'evolution_api'], ['restart', 'evolution_api']]);

    const estado = lerJson(join(dir, 'dados', 'estado.json'));
    assert.equal(estado.cura.tentativas, 1);
    assert.equal(estado.alarmado, true);

    const incidentes = join(dir, 'dados', 'incidentes');
    const logs = readdirSync(incidentes);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /^log-\d{8}-\d{6}\.log$/);
    const log = readFileSync(join(incidentes, logs[0]), 'utf8');
    assert.match(log, /\*\*\*1234/);
    assert.match(log, /\*\*\*5678/);
    assert.match(log, /apikey=\*\*\*/);
    assert.match(log, /token: \*\*\*/);
    assert.doesNotMatch(log, /5500900001234|5500912345678|valor-falso|x{401}/);
    if (!WINDOWS) {
      assert.equal(modo(join(dir, 'dados', 'estado.json')), 0o600);
      assert.equal(modo(join(incidentes, logs[0])), 0o600);
    }

    // Aviso: webhook com 500 três vezes não derruba o ciclo; WhatsApp sai por outro servidor.
    const webhook = evo.pedidos.filter((p) => p.url === '/aviso');
    assert.equal(webhook.length, 3);
    assert.equal(JSON.parse(webhook[0].corpo).nivel, 'cura');
    assert.equal(outro.pedidos.length, 1);
    assert.equal(outro.pedidos[0].apikey, 'chave-do-aviso');
    const enviado = JSON.parse(outro.pedidos[0].corpo);
    assert.equal(enviado.number, '5500900000000');
    assert.match(enviado.text, /AUTO-CURA/);
    assert.match(enviado.text, /\(UTC-3\)/);
    assert.match(enviado.text, /Para agir na mão: reinicie o CONTAINER/);
    assert.doesNotMatch(enviado.text, /https?:/);
    assert.ok(!evo.pedidos.some((p) => p.url.startsWith('/message/')));

    // Sondas: só as duas leituras previstas, com a apikey da Evolution vigiada.
    const leituras = evo.pedidos.filter((p) => !['/aviso', '/heartbeat'].includes(p.url));
    assert.ok(leituras.length >= 2);
    for (const p of leituras) {
      assert.equal(p.apikey, CHAVE);
      if (p.metodo === 'POST') {
        assert.equal(p.url, FRESCOR);
        assert.deepEqual(JSON.parse(p.corpo), { where: {}, page: 1, offset: 50 });
      } else {
        assert.equal(p.metodo, 'GET');
        assert.equal(p.url, `${SOCKET}?groupJid=${encodeURIComponent(GRUPO)}`);
      }
    }
    assert.equal(evo.pedidos.filter((p) => p.url === '/heartbeat' && p.metodo === 'GET').length, 1);

    // Saída: 1 linha no formato da arquitetura, sem chave.
    assert.match(r.saida, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ alarme idade=-min piso=180 curavel=1 curar=true reinicio=ok\n$/);
    assert.ok(!r.saida.includes(CHAVE) && !r.erro.includes(CHAVE) && !r.erro.includes('chave-do-aviso'));
  } finally {
    evo.fechar();
    outro.fechar();
  }
});

test('compose: argumentos exatos, recusa do Docker sem gastar tentativa, heartbeat que falha', async () => {
  const evo = await servidor({ [FRESCOR]: SO_ENVIADAS(), [SOCKET]: GRUPO_OK, '/heartbeat': { status: 500, corpo: {} } });
  try {
    const dir = pasta();
    semear(dir);
    const reg = join(dir, 'registro.txt');
    const arquivo = '/opt/minha pasta/docker-compose.yml';
    const config = configurar(dir, {
      reinicio: { modo: 'compose', arquivo, servico: 'evolution-api' },
      heartbeat: { url: `${evo.base}/heartbeat` },
    });
    const r = await vigia(['--config', config], {
      EVOLUTION_BASE_URL: evo.base, EVOLUTION_API_KEY: CHAVE, DOCKER_FALSO_REGISTRO: reg, DOCKER_FALSO_EXIT: '1',
    });
    assert.equal(r.codigo, 0, r.erro);
    assert.deepEqual(registro(reg), [
      ['compose', '-f', arquivo, 'logs', '--no-color', '--since', '60m', 'evolution-api'],
      ['compose', '-f', arquivo, 'restart', 'evolution-api'],
    ]);
    const estado = lerJson(join(dir, 'dados', 'estado.json'));
    assert.equal(estado.cura.tentativas, 0);
    assert.ok(estado.cura.ultimaRecusa > 0);
    assert.match(r.saida, /curar=true reinicio=recusado/);
    assert.match(r.erro, /alerta: sem canal de aviso, só log local/);
    assert.match(r.erro, /heartbeat falhou \(HTTP 500\)/);
  } finally {
    evo.fechar();
  }
});

test('swarm: argumentos exatos; captura que estoura o teto segue para o reinício', async () => {
  const evo = await servidor({ [FRESCOR]: SO_ENVIADAS(), [SOCKET]: GRUPO_OK });
  try {
    const dir = pasta();
    semear(dir);
    const reg = join(dir, 'registro.txt');
    const config = configurar(dir, {
      reinicio: { modo: 'swarm', servico: 'pilha_evolution' },
      captura: { janelaMin: 30, tetoSeg: 1 },
    });
    const r = await vigia(['--config', config], {
      EVOLUTION_BASE_URL: evo.base, EVOLUTION_API_KEY: CHAVE, DOCKER_FALSO_REGISTRO: reg, DOCKER_FALSO_DORME_LOG_MS: '8000',
    });
    assert.equal(r.codigo, 0, r.erro);
    assert.deepEqual(registro(reg), [
      ['service', 'logs', '--since', '30m', 'pilha_evolution'],
      ['service', 'update', '--force', 'pilha_evolution'],
    ]);
    assert.match(r.erro, /captura: estourou 1 s/);
    assert.equal(lerJson(join(dir, 'dados', 'estado.json')).cura.tentativas, 1);
  } finally {
    evo.fechar();
  }
});

test('--simular decide sem chamar Docker nem aviso e não grava estado', async () => {
  const evo = await servidor({ [FRESCOR]: SO_ENVIADAS(), [SOCKET]: GRUPO_OK, '/aviso': { status: 200, corpo: {} } });
  try {
    const dir = pasta();
    semear(dir);
    const reg = join(dir, 'registro.txt');
    const config = configurar(dir, { avisos: [{ tipo: 'webhook', url: `${evo.base}/aviso` }] });
    const r = await vigia(['--config', config, '--simular'], {
      EVOLUTION_BASE_URL: evo.base, EVOLUTION_API_KEY: CHAVE, DOCKER_FALSO_REGISTRO: reg,
    });
    assert.equal(r.codigo, 0, r.erro);
    assert.match(r.saida, /curar=true simulado/);
    assert.match(r.saida, /AUTO-CURA/);
    assert.equal(existsSync(reg), false);
    assert.equal(evo.pedidos.filter((p) => p.url === '/aviso').length, 0);
    assert.deepEqual(lerJson(join(dir, 'dados', 'estado.json')), { falhas: 1 });
  } finally {
    evo.fechar();
  }
});

test('--testar-aviso sai com 0 só se todos os canais responderem 2xx', async () => {
  const evo = await servidor({ '/ok': { status: 204, corpo: {} }, '/falha': { status: 500, corpo: {} } });
  try {
    const dir = pasta();
    const env = { EVOLUTION_BASE_URL: 'http://127.0.0.1:9', EVOLUTION_API_KEY: CHAVE };
    const bom = await vigia(['--testar-aviso', '--config', configurar(dir, { avisos: [{ tipo: 'webhook', url: `${evo.base}/ok` }] })], env);
    assert.equal(bom.codigo, 0, bom.erro);
    assert.equal(JSON.parse(evo.pedidos[0].corpo).nivel, 'teste');

    const misto = await vigia(['--testar-aviso', '--config', configurar(dir, {
      avisos: [{ tipo: 'webhook', url: `${evo.base}/ok`, formato: 'texto' }, { tipo: 'webhook', url: `${evo.base}/falha` }],
    })], env);
    assert.equal(misto.codigo, 1);
    assert.match(misto.saida, /aviso 0 \(webhook\): ok/);
    assert.match(misto.saida, /aviso 1 \(webhook\): falhou/);
    assert.equal(evo.pedidos.filter((p) => p.url === '/falha').length, 3);
  } finally {
    evo.fechar();
  }
});

test('--capturar imprime o retrato e grava o log redigido; --rapido só imprime', async () => {
  const agora = Date.now();
  const evo = await servidor({
    [FRESCOR]: lote([msg(agora - 0.5 * MIN, true), msg(agora - 2 * MIN, false)]),
    '/chat/findMessages/instancia_referencia': lote([msg(agora - MIN, false)]),
    [SOCKET]: GRUPO_OK,
  });
  try {
    const dir = pasta();
    const reg = join(dir, 'registro.txt');
    const config = configurar(dir, { referencia: 'instancia_referencia' });
    const env = { EVOLUTION_BASE_URL: evo.base, EVOLUTION_API_KEY: CHAVE, DOCKER_FALSO_REGISTRO: reg };

    const rapido = await vigia(['--config', config, '--capturar', '--rapido'], env);
    assert.equal(rapido.codigo, 0, rapido.erro);
    assert.match(rapido.saida, /alvo minha_instancia: última recebida .+ \(UTC-3\), há 2(\.\d)? min; piso \d+ min/);
    assert.match(rapido.saida, /referência instancia_referencia: última recebida .+, há 1(\.\d)? min/);
    assert.match(rapido.saida, /sonda socket: ok/);
    assert.equal(existsSync(reg), false);
    assert.equal(existsSync(join(dir, 'dados', 'incidentes')), false);

    const completo = await vigia(['--config', config, '--capturar'], env);
    assert.equal(completo.codigo, 0, completo.erro);
    assert.deepEqual(registro(reg), [['logs', '--since', '60m', 'evolution_api']]);
    assert.match(completo.saida, /log redigido: .+ \(3 linhas\)/);
    assert.equal(readdirSync(join(dir, 'dados', 'incidentes')).length, 1);
    assert.equal(existsSync(join(dir, 'dados', 'estado.json')), false);
  } finally {
    evo.fechar();
  }
});

const BASE = 'https://evolution.exemplo.com';
const valida = (extra) => validarConfig({
  alvo: 'minha_instancia',
  reinicio: { modo: 'container', nome: 'evolution_api' },
  docker: ['docker'],
  captura: { janelaMin: 60, tetoSeg: 60 },
  dados: '/var/lib/evolution-vigia',
  avisos: [{ tipo: 'webhook', url: 'https://ntfy.exemplo.com/topico' }],
  ...extra,
}, `${BASE}/`);

test('config: recusa nome com shell, compose sem caminho absoluto, soEnvia sem grupo e aviso pela vigiada', () => {
  assert.deepEqual(valida({}), { erros: [], alertas: [] });
  assert.match(valida({ reinicio: { modo: 'container', nome: 'evo;rm -rf /' } }).erros[0], /reinicio\.nome inválido/);
  assert.match(valida({ reinicio: { modo: 'compose', arquivo: 'docker-compose.yml', servico: 'evolution-api' } }).erros[0], /caminho absoluto/);
  assert.match(valida({ soEnvia: true }).erros[0], /soEnvia: true exige grupoJid/);
  const pelaVigiada = valida({ avisos: [{ tipo: 'whatsapp', baseUrl: BASE, instancia: 'minha_instancia', apiKeyEnv: 'AVISO_API_KEY', numero: '5500900000000' }] });
  assert.match(pelaVigiada.erros[0], /própria instância vigiada/);
});

test('config: aceita com alerta aviso no mesmo servidor e config sem canal', () => {
  const mesmoServidor = valida({ avisos: [{ tipo: 'whatsapp', baseUrl: BASE, instancia: 'outra_instancia', apiKeyEnv: 'AVISO_API_KEY', numero: '5500900000000' }] });
  assert.deepEqual(mesmoServidor, { erros: [], alertas: ['aviso no mesmo servidor não cobre a morte do container'] });
  assert.deepEqual(valida({ avisos: [] }), { erros: [], alertas: ['sem canal de aviso, só log local'] });
});

test('config inválida sai com exit 2 antes de qualquer leitura ou Docker', async () => {
  const dir = pasta();
  const reg = join(dir, 'registro.txt');
  const config = configurar(dir, { reinicio: { modo: 'container', nome: 'evo;rm -rf /' } });
  const r = await vigia(['--config', config], { EVOLUTION_BASE_URL: 'http://127.0.0.1:9', EVOLUTION_API_KEY: CHAVE, DOCKER_FALSO_REGISTRO: reg });
  assert.equal(r.codigo, 2);
  assert.match(r.erro, /reinicio\.nome inválido/);
  assert.equal(existsSync(reg), false);
});

test('flag desconhecida e combinação inválida saem com exit 2', async () => {
  const env = { EVOLUTION_BASE_URL: 'http://127.0.0.1:9', EVOLUTION_API_KEY: CHAVE };
  const desconhecida = await vigia(['--config', 'x.json', '--forcar'], env);
  assert.equal(desconhecida.codigo, 2);
  assert.match(desconhecida.erro, /argumento desconhecido: --forcar/);
  assert.equal((await vigia(['--config', 'x.json', '--rapido'], env)).codigo, 2);
  assert.equal((await vigia(['--config', 'x.json', '--simular', '--capturar'], env)).codigo, 2);
});

test('argumentos dos 3 modos', () => {
  const captura = { janelaMin: 60 };
  assert.deepEqual(argumentos({ captura, reinicio: { modo: 'container', nome: 'evolution_api' } }), {
    reinicio: ['restart', 'evolution_api'], log: ['logs', '--since', '60m', 'evolution_api'],
  });
  assert.deepEqual(argumentos({ captura, reinicio: { modo: 'compose', arquivo: '/opt/evo/compose.yml', servico: 'api' } }), {
    reinicio: ['compose', '-f', '/opt/evo/compose.yml', 'restart', 'api'],
    log: ['compose', '-f', '/opt/evo/compose.yml', 'logs', '--no-color', '--since', '60m', 'api'],
  });
  assert.deepEqual(argumentos({ captura, reinicio: { modo: 'swarm', servico: 'pilha_api' } }), {
    reinicio: ['service', 'update', '--force', 'pilha_api'], log: ['service', 'logs', '--since', '60m', 'pilha_api'],
  });
});

test('redigir: JID, 10 ou mais dígitos, pares de segredo e linha longa', () => {
  assert.equal(redigir('de 5500900001234@s.whatsapp.net'), 'de ***1234');
  assert.equal(redigir('grupo 120363000000000321@g.us e 100000000000001@lid'), 'grupo ***0321 e ***0001');
  assert.equal(redigir('número 5500912345678'), 'número ***5678');
  assert.equal(redigir('apikey=abc123 token: xyz'), 'apikey=*** token: ***');
  assert.equal(redigir('{"api_key":"abc","password":"p"}'), '{"api_key":"***","password":"***"}');
  assert.equal(redigir('Authorization: Bearer abc.def secret=s1'), 'Authorization: *** secret=***');
  assert.equal(redigir('curto 123456789'), 'curto 123456789');
  assert.equal(redigir('y'.repeat(400)), 'y'.repeat(400));
  assert.equal(redigir('y'.repeat(401)), null);
});
