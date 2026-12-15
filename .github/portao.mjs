#!/usr/bin/env node
// Portão do evolution-blindado: procura segredo, dado pessoal e arquivo fora do lugar.
//
//   node .github/portao.mjs                        arquivos do repositório (git ls-files)
//   node .github/portao.mjs --historico            também o histórico (git log -p --all) e os commits
//   node .github/portao.mjs --denylist <arquivo>   também uma lista privada de expressões regulares
//   node .github/portao.mjs --autoteste            amostras positivas e negativas de cada checagem
//
// Achado sai com exit 1 e mostra arquivo, linha (ou commit) e checagem, nunca o trecho que casou
// nem o termo da lista privada: o log do CI deste repositório é público.
// Lista privada: uma expressão por linha, sem diferenciar caixa; prefixo (?c) diferencia caixa;
// linha vazia ou iniciada por # é ignorada. Sem dependência, Node 18 ou mais novo.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const NOREPLY = '@users.noreply.github.com';
const MERGE_DO_GITHUB = 'noreply@github.com';

// Árvore permitida do repositório. Arquivo fora dela é achado (checagem 9).
const PERMITIDOS = new Set([
  '.claude-plugin/marketplace.json',
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  '.agents/plugins/marketplace.json',
  'codex.mcp.json',
  'mcp/server.mjs',
  'mcp/build.mjs',
  'mcp/destrutivas.json',
  'mcp/package.json',
  'mcp/package-lock.json',
  'mcp/dist/server.mjs',
  'mcp/dist/LICENCAS-TERCEIROS.txt',
  'mcp/test/server.test.mjs',
  'skills/whatsapp-enviar-texto/SKILL.md',
  'skills/whatsapp-enviar-texto/REFERENCIA.md',
  'skills/whatsapp-enviar-texto/scripts/wa-send.ps1',
  'skills/whatsapp-enviar-texto/scripts/wa-send.selftest.ps1',
  'skills/whatsapp-enviar-pdf/SKILL.md',
  'skills/whatsapp-enviar-audio/SKILL.md',
  'skills/whatsapp-ler-conversas/SKILL.md',
  'skills/whatsapp-ler-conversas/contatos.exemplo.json',
  'skills/whatsapp-ler-conversas/scripts/wa-read.ps1',
  'skills/whatsapp-ler-conversas/scripts/wa-lib.ps1',
  'skills/whatsapp-ler-conversas/scripts/wa-read.selftest.ps1',
  'vigia/nucleo.mjs',
  'vigia/vigia.mjs',
  'vigia/config.exemplo.json',
  'vigia/evolution-vigia.service',
  'vigia/evolution-vigia.timer',
  'vigia/test/nucleo.test.mjs',
  'vigia/test/vigia.test.mjs',
  'vigia/test/docker-falso.mjs',
  'docs/guia-anti-queda.md',
  'assets/banner.jpg',
  'assets/queda-silenciosa.gif',
  'assets/auto-cura.gif',
  'assets/instalacao.gif',
  '.github/workflows/ci.yml',
  '.github/portao.mjs',
  '.env.example',
  '.gitignore',
  'LICENSE',
  'README.md',
]);

// Faixas de documentação e endereços locais: as únicas exceções da checagem 3.
const IP_LIVRE = /^(?:127\.0\.0\.1|0\.0\.0\.0|192\.0\.2\.\d+|198\.51\.100\.\d+|203\.0\.113\.\d+)$/;

// Checagens 1 a 6, aplicadas linha a linha. `livre` diz quando o trecho é exceção.
const CHECAGENS = [
  { n: 1, nome: 'telefone com DDD real', re: /(?<!\d)(?:\+?55[\s-]?)?\(?(?!00)[1-9]\d\)?[\s-]?9\d{4}[\s.-]?\d{4}(?!\d)/g },
  { n: 2, nome: 'LID ou JID de grupo', re: /\d{6,}@lid|\d{10,}(?:-\d+)?@g\.us/g, livre: (s) => /0{9,}/.test(s) },
  { n: 3, nome: 'IPv4', re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, livre: (s) => IP_LIVRE.test(s) },
  { n: 4, nome: 'caminho de máquina', re: /[A-Za-z]:[\\/]+Users[\\/]|\/Users\/|\/home\/|\/root\//g },
  { n: 5, nome: 'host de painel', re: /easypanel\.host/g },
  { n: 6, nome: 'travessão', re: /\u2014/g },
];

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 });
}

function lerLista(texto) {
  const regras = [];
  texto.split('\n').forEach((bruta, i) => {
    let linha = bruta.trim();
    if (!linha || linha.startsWith('#')) return;
    let flags = 'i';
    if (linha.startsWith('(?c)')) { flags = ''; linha = linha.slice(4); }
    try {
      regras.push({ re: new RegExp(linha, flags), linha: i + 1 });
    } catch {
      throw new Error(`lista privada: expressão inválida na linha ${i + 1}`);
    }
  });
  return regras;
}

function verLinha(linha, regras) {
  const achados = [];
  for (const c of CHECAGENS) {
    for (const m of linha.matchAll(c.re)) {
      if (c.livre && c.livre(m[0])) continue;
      achados.push(`checagem ${c.n} (${c.nome})`);
      break;
    }
  }
  for (const r of regras) {
    if (r.re.test(linha)) achados.push(`lista privada (linha ${r.linha} da lista)`);
  }
  return achados;
}

// Checagem 7: nome de arquivo que nunca pode ser rastreado.
function nomeProibido(caminho) {
  const partes = caminho.toLowerCase().split('/');
  const base = partes.pop();
  return base === '.env' || (base.startsWith('.env.') && base !== '.env.example')
    || base === 'contatos.json' || base === 'estado.json'
    || partes.includes('incidentes') || partes.includes('cache')
    || base.endsWith('.jsonl') || base.endsWith('.log')
    || base.startsWith('denylist');
}

// Checagem 8. Exceção única: committer exatamente noreply@github.com com exatamente 2 pais
// (merge feito pelo GitHub) dispensa só o e-mail de quem commitou.
function checarCommit({ ae, ce, pais, msg }) {
  const achados = [];
  if (!ae.endsWith(NOREPLY)) achados.push('e-mail do autor');
  if (!ce.endsWith(NOREPLY) && !(ce === MERGE_DO_GITHUB && pais === 2)) achados.push('e-mail de quem commitou');
  if (/co-authored-by/i.test(msg)) achados.push('Co-Authored-By na mensagem');
  return achados;
}

function arvore(regras) {
  const achados = [];
  // Rastreados e ainda não rastreados (fora do .gitignore): o portão roda também antes do commit.
  for (const arq of git(['ls-files', '-co', '--exclude-standard', '-z']).split('\0').filter(Boolean)) {
    if (!PERMITIDOS.has(arq)) achados.push(`${arq} checagem 9 (fora da árvore permitida)`);
    if (nomeProibido(arq)) achados.push(`${arq} checagem 7 (nome de arquivo proibido)`);
    let buf;
    try { buf = readFileSync(arq); } catch { continue; }
    if (buf.includes(0)) continue; // binário: só o nome é conferido
    buf.toString('utf8').split('\n').forEach((linha, i) => {
      for (const a of verLinha(linha, regras)) achados.push(`${arq}:${i + 1} ${a}`);
    });
  }
  return achados;
}

function historico(regras) {
  const achados = [];
  const log = git(['log', '--all', '--format=%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%P%x1f%B%x1e']);
  for (const registro of log.split('\x1e')) {
    if (!registro.trim()) continue;
    const [h, an, ae, cn, ce, p, msg] = registro.replace(/^\n/, '').split('\x1f');
    const pais = p.split(' ').filter(Boolean).length;
    for (const a of checarCommit({ ae, ce, pais, msg })) achados.push(`commit ${h.slice(0, 12)} checagem 8 (${a})`);
    const meta = [an, ae, cn, ce, msg].join('\n');
    for (const r of regras) {
      if (r.re.test(meta)) achados.push(`commit ${h.slice(0, 12)} metadados lista privada (linha ${r.linha} da lista)`);
    }
  }
  // Arquivo proibido que entrou e saiu continua no histórico.
  const nomes = new Set(git(['-c', 'core.quotePath=false', 'log', '--all', '--format=', '--name-only']).split('\n').filter(Boolean));
  for (const nome of nomes) if (nomeProibido(nome)) achados.push(`histórico ${nome} checagem 7 (nome de arquivo proibido)`);
  // --cc mostra também o que um merge resolveu à mão.
  let commit = '';
  let arquivo = '';
  for (const linha of git(['log', '--all', '--cc', '--no-color', '--no-ext-diff', '--format=%x00%H']).split('\n')) {
    if (linha.startsWith('\0')) { commit = linha.slice(1, 13); continue; }
    if (linha.startsWith('diff --git ')) { arquivo = linha.slice(linha.lastIndexOf(' b/') + 3); continue; }
    if (linha.startsWith('diff --cc ')) { arquivo = linha.slice(10); continue; }
    for (const a of verLinha(linha, regras)) achados.push(`commit ${commit} ${arquivo} ${a}`);
  }
  return achados;
}

function autoteste() {
  const MERGE = MERGE_DO_GITHUB;
  const OK = 'fulano' + NOREPLY;
  const ponto = (...p) => p.join('.');
  const casa = (n, s, regras = []) => verLinha(s, regras).some((a) => a.startsWith(`checagem ${n} `));
  const lista = lerLista('# comentário\n\n' + 'foo' + 'bar\n' + '(?c)' + 'Ba' + 'z\n');
  const amostras = [
    ['1 positivo', casa(1, 'ligue ' + '+55 11 9' + '1234-5678')],
    ['1 negativo (DDD 00)', !casa(1, 'ligue ' + '+55 00 9' + '1234-5678')],
    ['2 positivo LID', casa(2, '12345' + '6789@lid')],
    ['2 positivo LID com 8 zeros', casa(2, '1' + '0'.repeat(8) + '1@lid')],
    ['2 negativo LID sintético', !casa(2, '1' + '0'.repeat(13) + '1@lid')],
    ['2 positivo grupo', casa(2, '1203631234' + '56789012@g.us')],
    ['2 negativo grupo sintético', !casa(2, '120363' + '0'.repeat(12) + '@g.us')],
    ['3 positivo', casa(3, 'host ' + ponto(10, 1, 2, 3))],
    ['3 positivo perto da exceção', casa(3, ponto(192, 0, 20, 1))],
    ['3 negativo', ![ponto(127, 0, 0, 1), ponto(0, 0, 0, 0), ponto(192, 0, 2, 10), ponto(198, 51, 100, 7), ponto(203, 0, 113, 9)].some((ip) => casa(3, ip))],
    ['4 positivo', ['C' + ':\\' + 'Users\\fulano', 'c:/' + 'Users/fulano', '/' + 'Users/fulano', '/' + 'home/fulano', '/' + 'root/x'].every((s) => casa(4, s))],
    ['4 negativo', !['~/.config/evolution-blindado/.env', '/opt/evolution-vigia', '/etc/evolution-vigia.env', '/var/lib/evolution-vigia'].some((s) => casa(4, s))],
    ['5 positivo', casa(5, 'https://evolution.' + 'easy' + 'panel.host')],
    ['5 negativo', !casa(5, 'https://evolution.exemplo.com')],
    ['6 positivo', casa(6, 'a ' + String.fromCharCode(0x2014) + ' b')],
    ['6 negativo', !casa(6, 'a - b')],
    ['7 positivo', ['.env', 'mcp/.env.local', 'contatos.json', 'vigia/estado.json', 'x/incidentes/a.txt', 'cache/a.json', 'a.jsonl', 'vigia.log', 'DENYLIST.txt'].every(nomeProibido)],
    ['7 negativo', !['.env.example', 'skills/whatsapp-ler-conversas/contatos.exemplo.json', 'vigia/config.exemplo.json'].some(nomeProibido)],
    ['8 positivo autor fora do noreply', checarCommit({ ae: 'fulano@exemplo.com', ce: OK, pais: 1, msg: 'x' }).length === 1],
    ['8 positivo quem commitou fora do noreply', checarCommit({ ae: OK, ce: 'fulano@exemplo.com', pais: 1, msg: 'x' }).length === 1],
    ['8 positivo Co-Authored-By', checarCommit({ ae: OK, ce: OK, pais: 1, msg: 'x\n\nCo-Authored-By: fulano <fulano@exemplo.com>' }).length === 1],
    ['8 negativo commit comum', checarCommit({ ae: OK, ce: OK, pais: 1, msg: 'feat: x' }).length === 0],
    ['8 negativo merge do GitHub, 2 pais, autor noreply', checarCommit({ ae: OK, ce: MERGE, pais: 2, msg: 'Merge pull request' }).length === 0],
    ['8 positivo merge do GitHub com 1 pai', checarCommit({ ae: OK, ce: MERGE, pais: 1, msg: 'x' }).length === 1],
    ['8 positivo merge do GitHub com 3 pais', checarCommit({ ae: OK, ce: MERGE, pais: 3, msg: 'x' }).length === 1],
    ['8 positivo merge do GitHub, 2 pais, autor fora do noreply', checarCommit({ ae: 'fulano@exemplo.com', ce: MERGE, pais: 2, msg: 'x' }).length === 1],
    ['9 positivo', !PERMITIDOS.has('notas.txt')],
    ['9 negativo', PERMITIDOS.has('README.md') && PERMITIDOS.has('vigia/test/docker-falso.mjs')],
    ['lista privada sem caixa', verLinha('x' + 'FOO' + 'BAR' + 'x', lista).length === 1],
    ['lista privada (?c) com caixa', verLinha('Ba' + 'z', lista).length === 1 && verLinha('ba' + 'z', lista).length === 0],
  ];
  const falhas = amostras.filter(([, ok]) => !ok);
  for (const [nome] of falhas) console.log(`FALHOU ${nome}`);
  console.log(`autoteste: ${amostras.length - falhas.length}/${amostras.length}`);
  return falhas.length ? 1 : 0;
}

const args = process.argv.slice(2);
const i = args.indexOf('--denylist');
const desconhecidos = args.filter((a, k) => !['--historico', '--denylist', '--autoteste'].includes(a) && !(i >= 0 && k === i + 1));
if (desconhecidos.length || (i >= 0 && !args[i + 1])) {
  console.error('uso: node .github/portao.mjs [--historico] [--denylist <arquivo>] | --autoteste');
  process.exit(2);
}
if (args.includes('--autoteste')) process.exit(autoteste());

const regras = i >= 0 ? lerLista(readFileSync(args[i + 1], 'utf8')) : [];
process.chdir(git(['rev-parse', '--show-toplevel']).trim());
const achados = [...arvore(regras), ...(args.includes('--historico') ? historico(regras) : [])];
for (const a of achados) console.log(`ACHADO ${a}`);
console.log(`portão: ${achados.length} achado(s)`);
process.exit(achados.length ? 1 : 0);
