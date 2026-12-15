#!/usr/bin/env node
// Executor do vigia anti-queda: roda UM ciclo e sai; quem repete é o systemd timer (ou o cron).
// Ciclo: lê o estado, faz as leituras HTTP na Evolution, pede a decisão ao núcleo, captura o
// log e reinicia o container quando é para curar, avisa por fora e grava o estado.
//
// Uso: node vigia.mjs --config /etc/evolution-vigia.json [--simular | --testar-aviso | --capturar [--rapido]]
// Ambiente: EVOLUTION_BASE_URL e EVOLUTION_API_KEY (a Evolution vigiada).

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { avaliar, registrarReinicio } from './nucleo.mjs';

const TETO_HTTP_MS = 20000;
const TETO_REINICIO_MS = 120000;
const LINHA_MAX = 400;
const NOME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const MODOS = ['--simular', '--testar-aviso', '--capturar'];
const USO = 'uso: node vigia.mjs --config <arquivo.json> [--simular | --testar-aviso | --capturar [--rapido]]';

const semBarra = (url) => String(url || '').trim().replace(/\/+$/, '');
const deuCerto = (r) => r.status >= 200 && r.status < 300;
const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

export function validarConfig(cfg, baseUrl) {
  const erros = [];
  const alertas = [];
  const nome = (campo, valor) => {
    if (typeof valor !== 'string' || !NOME.test(valor)) {
      erros.push(`${campo} inválido: use só letras, números, "_", "." e "-" (até 128), começando por letra ou número`);
    }
  };
  if (typeof cfg.alvo !== 'string' || !cfg.alvo) erros.push('alvo ausente: informe o nome da instância vigiada');
  const r = cfg.reinicio || {};
  if (r.modo === 'container') {
    nome('reinicio.nome', r.nome);
  } else if (r.modo === 'compose') {
    if (typeof r.arquivo !== 'string' || !isAbsolute(r.arquivo)) erros.push('reinicio.arquivo precisa ser um caminho absoluto no modo compose');
    nome('reinicio.servico', r.servico);
  } else if (r.modo === 'swarm') {
    nome('reinicio.servico', r.servico);
  } else {
    erros.push('reinicio.modo deve ser "container", "compose" ou "swarm"');
  }
  if (cfg.soEnvia === true && !cfg.grupoJid) erros.push('soEnvia: true exige grupoJid (a detecção fica só com a sonda socket)');
  if (!Array.isArray(cfg.docker) || !cfg.docker.length || !cfg.docker.every((p) => typeof p === 'string' && p)) {
    erros.push('docker deve ser uma lista de textos, por exemplo ["docker"] ou ["sudo", "docker"]');
  }
  for (const campo of ['janelaMin', 'tetoSeg']) {
    const v = cfg.captura[campo];
    if (!Number.isInteger(v) || v <= 0) erros.push(`captura.${campo} deve ser um inteiro maior que zero`);
  }
  if (typeof cfg.dados !== 'string' || !cfg.dados) erros.push('dados ausente: informe a pasta do estado e dos incidentes');
  if (!Array.isArray(cfg.avisos)) {
    erros.push('avisos deve ser uma lista');
    return { erros, alertas };
  }
  if (!cfg.avisos.length) alertas.push('sem canal de aviso, só log local');
  const base = semBarra(baseUrl).toLowerCase();
  cfg.avisos.forEach((a, i) => {
    if (a && a.tipo === 'webhook') {
      if (typeof a.url !== 'string' || !a.url) erros.push(`avisos[${i}]: webhook sem url`);
    } else if (a && a.tipo === 'whatsapp') {
      for (const k of ['baseUrl', 'instancia', 'apiKeyEnv', 'numero']) {
        if (typeof a[k] !== 'string' || !a[k]) erros.push(`avisos[${i}]: whatsapp sem ${k}`);
      }
      if (semBarra(a.baseUrl).toLowerCase() !== base) return;
      if (a.instancia === cfg.alvo) {
        erros.push(`avisos[${i}]: aviso pela própria instância vigiada não chega quando ela cai; use outra instância em outro servidor`);
      } else {
        alertas.push('aviso no mesmo servidor não cobre a morte do container');
      }
    } else {
      erros.push(`avisos[${i}]: tipo deve ser "webhook" ou "whatsapp"`);
    }
  });
  return { erros, alertas };
}

// Argumentos depois do executável do Docker, em lista, sem shell.
export function argumentos(cfg) {
  const r = cfg.reinicio;
  const janela = `${cfg.captura.janelaMin}m`;
  if (r.modo === 'compose') {
    return {
      reinicio: ['compose', '-f', r.arquivo, 'restart', r.servico],
      log: ['compose', '-f', r.arquivo, 'logs', '--no-color', '--since', janela, r.servico],
    };
  }
  if (r.modo === 'swarm') {
    return {
      reinicio: ['service', 'update', '--force', r.servico],
      log: ['service', 'logs', '--since', janela, r.servico],
    };
  }
  return { reinicio: ['restart', r.nome], log: ['logs', '--since', janela, r.nome] };
}

// Reduz o dano, não garante que texto de conversa some: o log nunca vai para issue pública.
const PARES = /(apikey|api_key|token|authorization|password|secret)(["']?\s*[:=]\s*["']?)(?:bearer\s+)?[^\s"',;&}]+/gi;
export function redigir(linha) {
  if (linha.length > LINHA_MAX) return null;
  return linha
    .replace(PARES, '$1$2***')
    .replace(/\d+@(?:s\.whatsapp\.net|lid|g\.us)/g, (jid) => `***${jid.split('@')[0].slice(-4)}`)
    .replace(/\d{10,}/g, (n) => `***${n.slice(-4)}`);
}

async function pedir(url, opcoes = {}) {
  try {
    const r = await fetch(url, { ...opcoes, signal: AbortSignal.timeout(TETO_HTTP_MS) });
    const texto = await r.text();
    try {
      return { status: r.status, corpo: JSON.parse(texto) };
    } catch {
      return { status: r.status, corpo: texto };
    }
  } catch (err) {
    return { erroRede: (err.cause && err.cause.code) || err.name };
  }
}

function lerSondas(cfg, env) {
  const base = semBarra(env.EVOLUTION_BASE_URL);
  const headers = { apikey: env.EVOLUTION_API_KEY, 'content-type': 'application/json' };
  const frescor = (instancia) => (instancia
    ? pedir(`${base}/chat/findMessages/${encodeURIComponent(instancia)}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ where: {}, page: 1, offset: 50 }),
    })
    : null);
  const socket = cfg.grupoJid
    ? pedir(`${base}/group/participants/${encodeURIComponent(cfg.alvo)}?groupJid=${encodeURIComponent(cfg.grupoJid)}`, { headers })
    : null;
  return Promise.all([frescor(cfg.alvo), frescor(cfg.referencia), socket])
    .then(([frescorAlvo, frescorReferencia, sondaSocket]) => ({ frescorAlvo, frescorReferencia, sondaSocket }));
}

// Roda um comando sem shell. aoLinha recebe stdout e stderr linha a linha; sem ela, a saída é
// descartada. Resolve com { codigo, estourou, erro } e nunca rejeita.
function rodar(lista, tetoMs, aoLinha) {
  return new Promise((resolve) => {
    const saida = aoLinha ? 'pipe' : 'ignore';
    const filho = spawn(lista[0], lista.slice(1), { shell: false, windowsHide: true, stdio: ['ignore', saida, saida] });
    const timer = setTimeout(() => {
      filho.kill('SIGKILL');
      if (aoLinha) {
        filho.stdout.destroy();
        filho.stderr.destroy();
      }
      resolve({ codigo: null, estourou: true });
    }, tetoMs);
    if (aoLinha) {
      for (const fluxo of [filho.stdout, filho.stderr]) {
        let resto = '';
        fluxo.setEncoding('utf8');
        fluxo.on('data', (pedaco) => {
          const linhas = (resto + pedaco).split(/\r?\n/);
          resto = linhas.pop();
          linhas.forEach(aoLinha);
        });
        fluxo.on('end', () => resto && aoLinha(resto));
      }
    }
    filho.on('error', (err) => {
      clearTimeout(timer);
      resolve({ codigo: null, erro: err.code || err.message });
    });
    filho.on('close', (codigo) => {
      clearTimeout(timer);
      resolve({ codigo });
    });
  });
}

const carimbo = (ms) => new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

async function capturar(cfg, agora) {
  const pasta = join(cfg.dados, 'incidentes');
  mkdirSync(pasta, { recursive: true, mode: 0o700 });
  const arquivo = join(pasta, `log-${carimbo(agora)}.log`);
  const linhas = [];
  const r = await rodar([...cfg.docker, ...argumentos(cfg).log], cfg.captura.tetoSeg * 1000, (linha) => {
    const limpa = redigir(linha);
    if (limpa !== null) linhas.push(limpa);
  });
  writeFileSync(arquivo, linhas.length ? `${linhas.join('\n')}\n` : '', { mode: 0o600 });
  if (r.estourou) console.error(`captura: estourou ${cfg.captura.tetoSeg} s; segue com o que leu`);
  else if (r.codigo !== 0) console.error(`captura: comando de log falhou (${r.erro || `exit ${r.codigo}`})`);
  return { arquivo, linhas: linhas.length };
}

function enviar(canal, env, texto, nivel) {
  if (canal.tipo === 'webhook') {
    const json = (canal.formato || 'json') === 'json';
    return pedir(canal.url, {
      method: 'POST',
      headers: { 'content-type': json ? 'application/json' : 'text/plain; charset=utf-8' },
      body: json ? JSON.stringify({ origem: 'evolution-vigia', nivel, texto }) : texto,
    });
  }
  return pedir(`${semBarra(canal.baseUrl)}/message/sendText/${encodeURIComponent(canal.instancia)}`, {
    method: 'POST',
    headers: { apikey: env[canal.apiKeyEnv] || '', 'content-type': 'application/json' },
    body: JSON.stringify({ number: canal.numero, text: texto }),
  });
}

// 3 tentativas por canal (esperas de 2 s e 4 s). Falha vira linha no log, nunca exceção.
async function avisar(cfg, env, texto, nivel) {
  const resultados = [];
  for (const [i, canal] of cfg.avisos.entries()) {
    let ok = false;
    for (let tentativa = 1; tentativa <= 3 && !ok; tentativa++) {
      if (tentativa > 1) await esperar(2000 * (tentativa - 1));
      const r = await enviar(canal, env, texto, nivel);
      ok = deuCerto(r);
      if (!ok) console.error(`aviso ${i} (${canal.tipo}): tentativa ${tentativa} de 3 falhou (${r.erroRede || `HTTP ${r.status}`})`);
    }
    resultados.push(ok);
  }
  return resultados;
}

function lerEstado(dados) {
  try {
    return JSON.parse(readFileSync(join(dados, 'estado.json'), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`alerta: estado.json ilegível, começando do zero (${err.message})`);
    return {};
  }
}

function gravarEstado(dados, estado) {
  mkdirSync(dados, { recursive: true, mode: 0o700 });
  const temporario = join(dados, `estado.json.${process.pid}.tmp`);
  writeFileSync(temporario, JSON.stringify(estado), { mode: 0o600 });
  renameSync(temporario, join(dados, 'estado.json'));
}

function nivelDoAviso(r, reinicio) {
  if (reinicio) return 'cura';
  return r.diagnostico.alarme ? 'alarme' : 'voltou';
}

async function ciclo(cfg, env, simular) {
  const agora = Date.now();
  const estado = lerEstado(cfg.dados);
  const r = avaliar({ agora, config: cfg, estado, ...(await lerSondas(cfg, env)) });
  let reinicio = null;
  if (r.curar && !simular) {
    // A prova vem antes: reiniciar apaga o log da queda.
    try {
      const c = await capturar(cfg, agora);
      console.error(`captura: ${c.linhas} linhas redigidas em ${c.arquivo}`);
    } catch (err) {
      console.error(`captura falhou (${err.message}); segue para o reinício`);
    }
    const res = await rodar([...cfg.docker, ...argumentos(cfg).reinicio], TETO_REINICIO_MS);
    reinicio = res.codigo === 0 ? 'ok' : 'recusado';
    registrarReinicio(estado, { ok: reinicio === 'ok', agora });
    if (reinicio === 'recusado') {
      console.error(`reinício não confirmado (${res.erro || (res.estourou ? 'estourou 120 s' : `exit ${res.codigo}`)})`);
    }
  }
  if (!simular) {
    const resultado = reinicio === 'ok'
      ? 'Reinício confirmado (exit 0). A cura só vale quando chegar o VOLTOU.'
      : 'O Docker não confirmou o reinício; a tentativa não foi contada.';
    const texto = [r.avisar ? r.texto : '', reinicio ? `${r.textoCura}\n${resultado}` : '']
      .filter(Boolean).join('\n\n---\n\n');
    if (texto && cfg.avisos.length) await avisar(cfg, env, texto, nivelDoAviso(r, reinicio));
    else if (texto) console.error(texto);
    if (cfg.heartbeat && cfg.heartbeat.url) {
      const h = await pedir(cfg.heartbeat.url);
      if (!deuCerto(h)) console.error(`heartbeat falhou (${h.erroRede || `HTTP ${h.status}`})`);
    }
    gravarEstado(cfg.dados, estado);
  }
  const d = r.diagnostico;
  const linha = [
    new Date(agora).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    d.situacao,
    `idade=${d.idadeMin === null ? '-' : d.idadeMin}min`,
    `piso=${d.pisoMin}`,
    `curavel=${d.curavel}`,
    `curar=${r.curar}`,
  ];
  if (reinicio) linha.push(`reinicio=${reinicio}`);
  if (simular) linha.push('simulado');
  console.log(linha.join(' '));
  if (simular) [r.texto, r.textoCura].filter(Boolean).forEach((t) => console.log(t));
}

async function testarAviso(cfg, env) {
  if (!cfg.avisos.length) return sair(1, 'nenhum canal de aviso configurado');
  const texto = 'Teste do evolution-vigia: se esta mensagem chegou, o canal de aviso funciona.';
  const resultados = await avisar(cfg, env, texto, 'teste');
  resultados.forEach((ok, i) => console.log(`aviso ${i} (${cfg.avisos[i].tipo}): ${ok ? 'ok' : 'falhou'}`));
  process.exitCode = resultados.every(Boolean) ? 0 : 1;
}

async function retratar(cfg, env, rapido) {
  const agora = Date.now();
  const d = avaliar({ agora, config: cfg, estado: {}, ...(await lerSondas(cfg, env)) }).diagnostico;
  const descrever = (x) => (x.erro ? `sem leitura (${x.erro})` : `última recebida ${x.hora}, há ${x.idadeMin} min`);
  console.log(`alvo ${cfg.alvo}: ${descrever(d.alvo)}; piso ${d.pisoMin} min`);
  if (cfg.referencia) console.log(`referência ${cfg.referencia}: ${descrever(d.referencia)}`);
  console.log(`sonda socket: ${d.sondaSocket}`);
  if (rapido) return;
  const c = await capturar(cfg, agora);
  console.log(`log redigido: ${c.arquivo} (${c.linhas} linhas)`);
}

function sair(codigo, mensagem) {
  console.error(`erro: ${mensagem}`);
  process.exitCode = codigo;
}

async function main(argv, env) {
  let caminho = null;
  const flags = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config' && argv[i + 1] && !caminho) caminho = argv[++i];
    else if ([...MODOS, '--rapido'].includes(a) && !flags.has(a)) flags.add(a);
    else return sair(2, `argumento desconhecido: ${a}\n${USO}`);
  }
  if (MODOS.filter((m) => flags.has(m)).length > 1) return sair(2, `use um modo só\n${USO}`);
  if (flags.has('--rapido') && !flags.has('--capturar')) return sair(2, `--rapido só vale com --capturar\n${USO}`);
  if (!caminho) return sair(2, USO);
  if (!env.EVOLUTION_BASE_URL || !env.EVOLUTION_API_KEY) return sair(2, 'defina EVOLUTION_BASE_URL e EVOLUTION_API_KEY no ambiente');
  let lido;
  try {
    lido = JSON.parse(readFileSync(caminho, 'utf8'));
  } catch (err) {
    return sair(2, `config ilegível: ${err.message}`);
  }
  const cfg = { docker: ['docker'], avisos: [], heartbeat: null, ...lido };
  cfg.captura = { janelaMin: 60, tetoSeg: 60, ...(cfg.captura || {}) };
  const { erros, alertas } = validarConfig(cfg, env.EVOLUTION_BASE_URL);
  if (erros.length) return sair(2, `config inválida:\n- ${erros.join('\n- ')}`);
  alertas.forEach((a) => console.error(`alerta: ${a}`));
  if (flags.has('--testar-aviso')) return testarAviso(cfg, env);
  if (flags.has('--capturar')) return retratar(cfg, env, flags.has('--rapido'));
  return ciclo(cfg, env, flags.has('--simular'));
}

// Roda só quando chamado como programa; importado pelos testes, só exporta. O realpath cobre
// instalação por link simbólico, que o Node resolve no módulo principal.
function chamadoDireto() {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (chamadoDireto()) main(process.argv.slice(2), process.env).catch((err) => sair(1, err.message));
