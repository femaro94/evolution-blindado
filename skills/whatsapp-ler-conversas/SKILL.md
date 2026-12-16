---
name: whatsapp-ler-conversas
description: 'Lê conversas do WhatsApp pela Evolution API, por script e sem MCP, em texto compacto. Use quando quiserem saber o que foi dito no WhatsApp ou no zap, ou quando outra tarefa precisar do estado real de uma conversa. Exemplos: "o fulano respondeu?", "lê o zap do fulano", "tem mensagem nova de X", "quem me mandou mensagem hoje", "procura no zap do X onde falou de Y", "o que falaram no grupo X". Acha a pessoa certa pela agenda ou pelo nome do WhatsApp e pergunta o número quando houver dúvida. Só leitura; para enviar, use whatsapp-enviar-texto, whatsapp-enviar-pdf ou whatsapp-enviar-audio.'
---

# Ler conversas do WhatsApp (Evolution, sem MCP)

> É uma tarefa mecânica: um modelo mais leve dá conta. A interpretação do conteúdo fica com quem pediu.
> Leia por este motor, não pelas tools de leitura do MCP: `find_messages` ignora o limite e traz 50
> mensagens brutas, e `find_chats` traz todas as conversas (ver o gasto medido abaixo).
> Só leitura: não envia e não marca como lida (o outro lado não vê a confirmação azul).
> Se `${CLAUDE_SKILL_DIR}` aparecer sem ser trocado por um caminho (Codex), use a pasta onde está este SKILL.md.

## Comandos

```
pwsh -NoProfile -File "${CLAUDE_SKILL_DIR}/scripts/wa-read.ps1" -Who fulano                       # últimas 30 mensagens
pwsh -NoProfile -File "${CLAUDE_SKILL_DIR}/scripts/wa-read.ps1" -Who fulano -Since 14/09          # desde: hoje | ontem | dd/MM | dd/MM/aaaa | "dd/MM HH:mm"
pwsh -NoProfile -File "${CLAUDE_SKILL_DIR}/scripts/wa-read.ps1" -To "5500900000000" -Days 2       # número em qualquer formato, ou JID (ver abaixo)
pwsh -NoProfile -File "${CLAUDE_SKILL_DIR}/scripts/wa-read.ps1" -Who fulano -Search manutencao    # busca sem acento, 30 dias por padrão, até 15 ocorrências
pwsh -NoProfile -File "${CLAUDE_SKILL_DIR}/scripts/wa-read.ps1" -Inbox -Since hoje                # quem falou comigo (-Preview mostra 60 caracteres, -Groups inclui grupos)
pwsh -NoProfile -File "${CLAUDE_SKILL_DIR}/scripts/wa-read.ps1" -To "<NUMERO_COM_DDD>" -Remember "<apelido>"   # valida, grava na agenda e lê (-Last 0 só grava)
```

JID é o identificador do contato ou do grupo no WhatsApp: `...@s.whatsapp.net` para contato,
`...@g.us` para grupo. LID é o identificador do WhatsApp terminado em `@lid`, que não mostra o
telefone. `-To` aceita os três.

Outras flags: `-Last N` · `-Full` (não corta mensagem longa) · `-Refresh` (refaz o índice de nomes) ·
`-Instance` (sem ele vale `EVOLUTION_INSTANCE`; troque só se o usuário pedir).

## Regra da pessoa certa: o exit code manda

| Exit | Saída | O que fazer |
|---|---|---|
| **0** | `# Nome (final 1234 · lid) · ...` + 1 linha por mensagem | Responder. Se veio a linha `» achei pelo nome do WhatsApp`, dizer quem foi lido. |
| **2** | `PERGUNTAR: ...` | **Não concluir nada.** Repassar a pergunta ao usuário (as candidatas ou o pedido do número). Quando ele mandar o número, rodar `-To <número> -Remember "<nome que ele usou>"` (grava e lê) e avisar em 1 linha que gravou. |
| **1** | `ERRO: ...` | Dizer o motivo. Número sem WhatsApp: pedir para revisar o contato, **nunca** tentar outra variação por conta própria. |

- Nunca trocar o nome pedido por um parecido ("Carlo" não é "Carlos") nem escolher uma candidata sozinho.
- Conferir no cabeçalho **quem** foi lido antes de concluir.
- `⚠ instância ...: dados podem estar defasados` → avisar que a conversa pode estar incompleta.

## Como ler a saída

- `Eu:` = o dono da conta. Horário de Brasília (UTC-3).
- `[áudio 0:45]` = áudio não transcrito · `[documento X.pdf]` · `[imagem] legenda`.
- `↪ "..."` = respondeu citando essa mensagem · `reagiu 👍 a "..."`.
- `[editada no celular, a API não guarda o texto novo]` = a API perdeu o texto novo. **Não inventar**;
  se importar, perguntar ao usuário.
- `[conteúdo cifrado, não legível pela API]` · `[apagada]`.
- `… N mensagens mais antigas cortadas` → repetir com `-Since` numa janela menor.

## Gasto medido (15/09/2026, Evolution 2.3.7)

| Leitura | Pelo MCP | Por esta skill |
|---|---|---|
| 30 mensagens de uma conversa | ~40 KB estimados (50 brutas) | 4.924 caracteres |
| Quem falou comigo em 1 dia | `find_chats` = 788 KB | 1.290 caracteres |

## Agenda e índice (fora do git)

- **Agenda:** `~/.config/evolution-blindado/contatos.json`, no formato de
  `${CLAUDE_SKILL_DIR}/contatos.exemplo.json`. Campos `nome`, `apelidos`, `telefone`, `lid`,
  `contexto`. Pode ser editada à mão; o `-Remember` grava sozinho.
- **Índice de nomes:** `~/.config/evolution-blindado/cache/chats-index-<instancia>.json`, válido por
  6 h, **sem texto de mensagem**.
- **Credencial:** `EVOLUTION_BASE_URL` e `EVOLUTION_API_KEY` do ambiente ou de
  `~/.config/evolution-blindado/.env`. Nunca exiba a apikey.

## Armadilhas que o motor já trata (não refazer na mão)

- Muitas conversas ficam em `@lid` (numa conta medida, 472 de 629): buscar pelo telefone acha 0. O
  motor lê pelo LID **e** pelo telefone.
- O filtro de data do servidor devolve 0 em janela recente: o motor filtra sozinho.
- O mesmo nome de empresa pode aparecer no nome de várias pessoas: por isso a pergunta.
- Só 81 de 472 conversas `@lid` traziam nome no chat; o motor tira o nome também da última mensagem
  recebida (mais 232). Quem segue sem nome só se acha por número ou agenda.

> Autoteste (sem rede): `pwsh -NoProfile -File "${CLAUDE_SKILL_DIR}/scripts/wa-read.selftest.ps1"`.
