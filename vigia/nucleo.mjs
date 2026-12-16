// Núcleo do vigia anti-queda da Evolution API.
//
// Recebe as três leituras feitas pelo executor (frescor do alvo, frescor da referência e sonda
// socket), o estado do ciclo anterior e o relógio, e decide se avisa e se reinicia o container.
// Não faz I/O e não lê o relógio sozinho: quem lê, grava e reinicia é o vigia.mjs. Assim os
// testes congelam o relógio e o mesmo arquivo cabe num nó Code do n8n.
//
// Cada leitura chega como { status, corpo }, { erroRede } ou null (sonda desligada).

const MIN = 60000;
const TOLERANCIA_FUTURO_MIN = 5;

// Padrões calibrados numa instância real; outra instância precisa recalibrar o piso.
const PADRAO = {
  fusoHoras: -3,
  piso: { ativoMin: 30, madrugadaMin: 150, semLeituraMin: 180, madrugada: [1, 4] },
  strikes: 2,
  realarmeMin: 120,
  gracaMin: 15,
  cadenciaMin: 3,
  cura: { intervaloMin: 60, max: 3, recusaCooldownMin: 15 },
};

// Falha de rede do lado do vigia: alarma se insistir, mas nunca reinicia, porque reiniciar o
// container não conserta DNS nem rota.
const FALHA_DE_REDE = /(EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|socket hang up|getaddrinfo|ERR_BAD_RESPONSE|Bad Gateway|Gateway Time|Service Unavailable|timeout of \d+ ?ms)/i;

const AVISO_REDE =
  'Atenção: é falha de rede do lado do vigia (ele não conseguiu falar com a Evolution), ' +
  'não é prova de que o WhatsApp parou. Este motivo nunca reinicia nada.';
const AVISO_PISO =
  'Atenção: silêncio além do piso do horário. Pode ser surdez, número desvinculado ou o WhatsApp ' +
  'sem entregar para este aparelho. Confira o pareamento antes de reiniciar.';

function comPadroes(config) {
  return {
    ...PADRAO,
    ...config,
    piso: { ...PADRAO.piso, ...(config.piso || {}) },
    cura: { ...PADRAO.cura, ...(config.cura || {}) },
  };
}

const umaCasa = (n) => (Math.round(n * 10) / 10).toFixed(1);
const duracao = (min) => (min >= 60 ? `${umaCasa(min / 60)} h` : `${umaCasa(min)} min`).replace('.', ',');
const noFuso = (ms, fuso) => new Date(ms + fuso * 3600 * 1000);

function hora(ms, fuso) {
  const d = noFuso(ms, fuso);
  const p = (n) => String(n).padStart(2, '0');
  const rotulo = fuso < 0 ? `UTC${fuso}` : `UTC+${fuso}`;
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} (${rotulo})`;
}

function naMadrugada(ms, c) {
  const h = noFuso(ms, c.fusoHoras).getUTCHours();
  return h >= c.piso.madrugada[0] && h <= c.piso.madrugada[1];
}

// O piso vale pela hora em que o silêncio começou (a última recebida), não pela hora de agora.
function pisoDaHora(ts, c) {
  if (!ts) return c.piso.semLeituraMin;
  return naMadrugada(ts, c) ? c.piso.madrugadaMin : c.piso.ativoMin;
}

function comandoManual(c) {
  const docker = (c.docker || ['docker']).join(' ');
  const r = c.reinicio || {};
  if (r.modo === 'compose') return `${docker} compose -f ${r.arquivo} restart ${r.servico}`;
  if (r.modo === 'swarm') return `${docker} service update --force ${r.servico}`;
  return `${docker} restart ${r.nome}`;
}

// Só os campos de erro. O texto das conversas mora em messages.records e fica de fora: uma
// mensagem que cite "Connection Closed" não pode virar diagnóstico.
function camposDeErro(corpo) {
  if (typeof corpo === 'string') return corpo.slice(0, 500);
  if (!corpo || typeof corpo !== 'object') return '';
  return JSON.stringify({ m: corpo.message, e: corpo.error, c: corpo.code, s: corpo.status, r: corpo.response });
}

const semConexao = (codigo) => `o vigia não conseguiu falar com a Evolution (${codigo})`;

function falhaComum(s) {
  if (s.erroRede !== undefined) return { rede: true, motivo: semConexao(s.erroRede) };
  const erro = camposDeErro(s.corpo);
  const rede = erro.match(FALHA_DE_REDE);
  if (rede) return { rede: true, motivo: semConexao(rede[1]) };
  if (/Connection Closed/i.test(erro)) return { curavel: true, motivo: 'Connection Closed (sessão zumbi)' };
  return null;
}

function registros(c) {
  if (c && c.messages && Array.isArray(c.messages.records)) return c.messages.records;
  if (c && Array.isArray(c.messages)) return c.messages;
  if (c && Array.isArray(c.records)) return c.records;
  return Array.isArray(c) ? c : null;
}

// Ordem de checagem: rede, Connection Closed, configuração, formato, lote vazio, só enviadas.
// Só mensagem RECEBIDA conta como sinal de vida: o modo de falha procurado é "envia, mas não
// recebe", e contar as enviadas esconderia justamente ele.
function lerFrescor(s, agora) {
  if (!s) return { desligada: true };
  const comum = falhaComum(s);
  if (comum) return comum;
  if ([401, 403, 404].includes(s.status)) {
    return { motivo: `erro de configuração (apikey ou instância): HTTP ${s.status}` };
  }
  const lote = registros(s.corpo);
  if (!lote) return { curavel: true, motivo: `resposta em formato desconhecido (HTTP ${s.status})` };
  if (!lote.length) return { motivo: 'sem dado: a Evolution devolveu zero mensagens' };
  const recebidas = lote.filter((m) => m && m.key && m.key.fromMe === false);
  if (!recebidas.length) {
    return { curavel: true, motivo: `as últimas ${lote.length} mensagens são todas enviadas, nenhuma recebida` };
  }
  // Horário no futuro é descartado: aceito, deixaria a idade negativa e o alvo imune ao alarme.
  const teto = agora + TOLERANCIA_FUTURO_MIN * MIN;
  let ts = 0;
  let futuros = 0;
  for (const m of recebidas) {
    let t = Number(m.messageTimestamp);
    if (!Number.isFinite(t) || t <= 0) continue;
    if (t < 1e12) t *= 1000;
    if (t > teto) futuros++;
    else if (t > ts) ts = t;
  }
  if (ts) return { ok: true, ts };
  return {
    curavel: true,
    motivo: futuros
      ? `todos os ${futuros} horários estão no futuro (relógio do servidor?)`
      : 'nenhum horário válido nas mensagens recebidas',
  };
}

// Perda de vínculo (grupo vazio, 403, 404) alarma sem reiniciar: reinício não devolve a
// instância ao grupo.
function lerSocket(s) {
  if (!s) return { ok: true, desligada: true };
  const comum = falhaComum(s);
  if (comum) return comum;
  const c = s.corpo && typeof s.corpo === 'object' ? s.corpo : {};
  if (Array.isArray(c.participants)) {
    return c.participants.length ? { ok: true } : { motivo: 'o grupo voltou vazio (a instância ainda está nele?)' };
  }
  if (c.error || s.status === 403 || s.status === 404) {
    const detalhe = String(c.error || `HTTP ${s.status}`).slice(0, 90);
    return { motivo: `grupo inacessível: ${detalhe} (a instância saiu do grupo?)` };
  }
  return { curavel: true, motivo: s.status === 500 ? 'HTTP 500 no grupo' : `resposta inesperada do grupo (HTTP ${s.status})` };
}

function retrato(r, agora, fuso) {
  if (r.ok) return { hora: hora(r.ts, fuso), idadeMin: Number(umaCasa((agora - r.ts) / MIN)) };
  return r.desligada ? null : { erro: r.motivo };
}

export function avaliar({ agora, config, estado, frescorAlvo, frescorReferencia, sondaSocket }) {
  const c = comPadroes(config);
  const e = estado;
  e.cura = { ultima: 0, tentativas: 0, ultimaRecusa: 0, ...(e.cura || {}) };
  const cura = e.cura;

  // soEnvia: instância que só envia não tem mensagem recebida para medir; o frescor do alvo
  // deixa de ser sinal (sem piso, sem lote de enviadas, sem diferencial) e sobra a sonda socket.
  const lidoAlvo = lerFrescor(frescorAlvo, agora);
  const alvo = c.soEnvia ? { desligada: true } : lidoAlvo;
  const ref = lerFrescor(frescorReferencia, agora);
  const socket = lerSocket(sondaSocket);

  // Avançar é prova positiva de que está recebendo agora; vale mais que a idade absoluta.
  const alvoAvancou = Boolean(alvo.ok) && alvo.ts > (e.tsAlvo || 0);
  if (alvo.ok) e.tsAlvo = alvo.ts;
  const refAvancou = Boolean(ref.ok) && ref.ts > (e.tsReferencia || 0);
  if (ref.ok) e.tsReferencia = ref.ts;

  const emGraca = cura.ultima > 0 && (agora - cura.ultima) / MIN < c.gracaMin;
  const idade = alvo.ok ? (agora - alvo.ts) / MIN : null;
  const idadeRef = ref.ok ? (agora - ref.ts) / MIN : null;
  const piso = pisoDaHora(alvo.ok ? alvo.ts : null, c);
  const alemDoPiso = idade !== null && idade > piso;

  const motivos = [];
  let curavel = 0;
  let rede = false;
  const anotar = (r, prefixo) => {
    if (r.ok || r.desligada) return;
    motivos.push(prefixo + r.motivo);
    if (r.rede) rede = true;
    else if (r.curavel) curavel++;
  };

  anotar(alvo, 'leitura do alvo: ');
  // Silêncio além do piso sozinho só alarma: pode ser número desvinculado, não container surdo.
  if (alemDoPiso) motivos.push(`sem mensagem recebida há ${duracao(idade)} (piso de ${duracao(piso)})`);
  anotar(socket, 'sonda socket: ');

  // Diferencial: a referência, no mesmo container, recebeu e o alvo não. Exige silêncio de
  // pelo menos um terço do piso, para não reiniciar por uma pausa natural de madrugada.
  const silencioMinimo = piso / 3;
  const difAcusa = Boolean(alvo.ok && ref.ok) && !emGraca && idade >= silencioMinimo && refAvancou && !alvoAvancou;
  if (difAcusa) {
    motivos.push(`a referência recebeu mensagem nova e o alvo não recebe há ${duracao(idade)}: surdez só do alvo`);
    curavel++;
  }

  // Container inteiro surdo: as duas leram, nenhuma avançou, as duas além do piso, fora da
  // graça pós-reinício e fora da madrugada (de madrugada as duas quietas é normal).
  const ambasParadas = Boolean(alvo.ok && ref.ok) && !alvoAvancou && !refAvancou && !emGraca &&
    idade > piso && idadeRef > piso;
  if (ambasParadas && !naMadrugada(agora, c)) {
    motivos.push(`as duas instâncias pararam de receber (alvo há ${duracao(idade)}, referência há ${duracao(idadeRef)}): surdez do container inteiro`);
    curavel++;
  }

  // Máquina de estado. VOLTOU só com prova: sem motivo e sem avanço, zera os strikes e preserva
  // o início da queda, para o "ficou fora" não sair menor que a queda real.
  let caiu = null;
  let voltou = null;
  const prova = alvo.ok ? alvoAvancou : null;
  if (!motivos.length) {
    if (e.alarmado && prova === false) {
      e.falhas = 0;
    } else {
      if (e.alarmado) voltou = { foraMin: e.desde ? (agora - e.desde) / MIN : null };
      Object.assign(e, { falhas: 0, alarmado: false, desde: 0, ultimoAlarme: 0 });
      cura.tentativas = 0;
    }
  } else {
    e.falhas = (e.falhas || 0) + 1;
    if (!e.desde) e.desde = agora;
    if (e.falhas >= c.strikes) {
      const repique = Boolean(e.alarmado) && agora - (e.ultimoAlarme || 0) >= c.realarmeMin * MIN;
      if (!e.alarmado || repique) {
        e.alarmado = true;
        e.ultimoAlarme = agora;
        caiu = { repique, foraMin: (agora - e.desde) / MIN };
      }
    }
  }

  // Freios: só cura instância já alarmada com motivo curável neste ciclo; 1 reinício por
  // intervalo; desiste no máximo; recusa do Docker espera sem gastar tentativa.
  let curar = false;
  let textoCura = '';
  let freio = null;
  const confirmadoFora = e.alarmado === true && curavel > 0;
  const comando = comandoManual(c);
  const ultima = alvo.ok
    ? `Última mensagem recebida pelo alvo: ${hora(alvo.ts, c.fusoHoras)}, há ${duracao(idade)}.`
    : 'Última mensagem recebida pelo alvo: sem leitura.';
  if (confirmadoFora) {
    const desdeUltima = (agora - cura.ultima) / MIN;
    const desdeRecusa = (agora - cura.ultimaRecusa) / MIN;
    if (cura.tentativas >= c.cura.max) {
      freio = `já foram ${c.cura.max} reinícios sem resolver; parei de tentar, precisa de gente`;
    } else if (desdeUltima < c.cura.intervaloMin) {
      freio = `o último reinício foi há ${duracao(desdeUltima)} (freio de ${duracao(c.cura.intervaloMin)})`;
    } else if (desdeRecusa < c.cura.recusaCooldownMin) {
      freio = `o Docker recusou o reinício há ${duracao(desdeRecusa)}; esperando ${duracao(c.cura.recusaCooldownMin)}`;
    } else {
      curar = true;
      textoCura = [
        `AUTO-CURA: reiniciando o container da Evolution (\`${comando}\`).`,
        `Tentativa ${cura.tentativas + 1} de ${c.cura.max}.`,
        `Motivo: ${c.alvo} fora há ${duracao(e.desde ? (agora - e.desde) / MIN : 0)}.`,
        ultima,
        c.soEnvia
          ? 'Se curar, o VOLTOU sai quando a sonda de grupo voltar a responder.'
          : 'Se curar, o VOLTOU sai quando chegar a próxima mensagem recebida.',
      ].join('\n');
    }
  }

  const partes = [];
  if (caiu) {
    const linhas = [
      caiu.repique ? `AINDA FORA: ${c.alvo}` : `ALARME: ${c.alvo} parou de receber`,
      caiu.repique
        ? `Fora há ${duracao(caiu.foraMin)} (${e.falhas} checagens).`
        : `Falhou ${e.falhas} checagens seguidas (~${e.falhas * c.cadenciaMin} min).`,
      `Motivo: ${motivos.join(' | ')}`,
      ultima,
      `Checado em ${hora(agora, c.fusoHoras)}.`,
    ];
    if (rede) linhas.push(AVISO_REDE);
    else if (alemDoPiso) linhas.push(AVISO_PISO);
    linhas.push(`Para agir na mão: reinicie o CONTAINER (\`${comando}\`). Reiniciar só a instância pela API não resolveu nos 4 testes.`);
    partes.push(linhas.join('\n'));
  }
  if (voltou) {
    const fora = voltou.foraMin === null ? '' : `\nFicou fora por cerca de ${duracao(voltou.foraMin)}.`;
    partes.push(`VOLTOU: ${c.alvo} está recebendo de novo.${fora}\n${ultima}`);
  }
  if (partes.length && confirmadoFora) {
    partes.push(curar
      ? `Auto-cura: reiniciando agora (tentativa ${cura.tentativas + 1} de ${c.cura.max}).`
      : `Auto-cura: ${freio} (tentativas ${cura.tentativas} de ${c.cura.max}).`);
  }

  let situacao = 'ok';
  if (e.alarmado) situacao = 'alarme';
  else if (motivos.length) situacao = 'suspeita';

  return {
    curar,
    avisar: partes.length > 0,
    texto: partes.join('\n\n---\n\n'),
    textoCura,
    tentativas: cura.tentativas,
    diagnostico: {
      situacao,
      alarme: Boolean(caiu),
      voltou: Boolean(voltou),
      motivos,
      alvo: retrato(lidoAlvo, agora, c.fusoHoras),
      referencia: retrato(ref, agora, c.fusoHoras),
      sondaSocket: socket.motivo || (socket.desligada ? 'desligada' : 'ok'),
      idadeMin: idade === null ? null : Number(umaCasa(idade)),
      pisoMin: piso,
      silencioMinimoMin: Number(umaCasa(silencioMinimo)),
      alemDoPiso,
      alvoAvancou,
      referenciaAvancou: refAvancou,
      difAcusa,
      ambasParadas,
      emGraca,
      falhaDeRede: rede,
      curavel,
      freio,
    },
  };
}

export function registrarReinicio(estado, { ok, agora }) {
  estado.cura = { ultima: 0, tentativas: 0, ultimaRecusa: 0, ...(estado.cura || {}) };
  if (ok) {
    estado.cura.tentativas += 1;
    estado.cura.ultima = agora;
  } else {
    estado.cura.ultimaRecusa = agora;
  }
  return estado;
}
