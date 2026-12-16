<p align="center">
  <img src="assets/banner.jpg" alt="Banner do evolution-blindado: à esquerda, o nome do projeto e a frase &quot;percebe, reinicia, avisa.&quot;; à direita, um escudo azul translúcido entre balões de conversa, envolto por um anel de luz." width="100%">
</p>

# evolution-blindado

**Mande e leia WhatsApp pelo Claude Code e pelo Codex, com um vigia que percebe quando a sessão da Evolution API morre em silêncio.**

A sessão do WhatsApp na Evolution API pode continuar dizendo `open` com o socket (a conexão aberta entre a Evolution e o WhatsApp) morto, ou seguir enviando enquanto parou de receber.

Numa instância de produção, durante um apagão de 15 horas, o monitor antigo rodou cerca de 300 vezes e marcou sucesso em todas.

O evolution-blindado olha a idade da última mensagem recebida. Silêncio além do piso (o limite de silêncio tolerado), sozinho, só gera alarme. Para curar, ele espera um sinal a mais que confirme a queda, como a sonda de grupo (uma consulta aos participantes de um grupo) responder "Connection Closed". Outros sinais são, por exemplo, uma instância de referência (outra conexão no mesmo container) seguir recebendo ou um lote só de mensagens enviadas. O container é a caixa do Docker onde a Evolution roda. Confirmada a queda, ele guarda o log, reinicia o container e avisa por um canal que não depende da instância vigiada.

<p align="center">
  <img src="assets/queda-silenciosa.gif" alt="Animação: um tubo transparente leva balões de conversa através de um pote com uma luz acesa até uma tigela; de repente os balões param todos no mesmo instante, a luz do pote continua acesa e a cena escurece aos poucos." width="720">
  <br>
  <em>A queda silenciosa: o status continua dizendo <code>open</code> e as mensagens param de chegar.</em>
</p>

**Ir para:** [Instalar](#instalar) · [Por que existe](#a-queda-silenciosa) · [O que ele não faz](#o-que-ele-não-faz)

## In English

Evolution API can keep reporting `open` while the socket is dead, or keep sending while it has stopped receiving. On one production instance, during a 15-hour outage, the old monitor ran about 300 times and reported success every time. evolution-blindado gives Claude Code and Codex an MCP server with 127 Evolution API tools and 4 WhatsApp skills. It also ships a watchdog that checks the age of the last received message. Silence past the threshold, on its own, only raises an alarm; when an extra signal confirms the outage (such as the group probe, a reference instance or a batch of only sent messages), it saves the log, restarts the container and alerts you through a channel that does not depend on the watched instance. Independent project, not affiliated with Evolution API or the Evolution Foundation. MIT license for this repository's code; bundled dependencies keep their own licenses. Docs in Brazilian Portuguese.

## A queda silenciosa

Uma instância de produção, uma automação recebendo mensagens, um monitor verde. Então vieram 4 quedas em 8 dias, com apagões de 2h20, 8h, 15h e cerca de 1h15. Nas quatro, quem percebeu foi uma pessoa, não o monitor. A duração de cada apagão era, na prática, o tempo até alguém olhar. Numa medição posterior, a mesma instância caiu 10 vezes em 5 dias.

Três quedas mostram por que as soluções óbvias não bastam:

| Queda | O que aconteceu | O que virou regra |
|---|---|---|
| O monitor mentiu | 478 conversas congelaram no mesmo segundo e nenhum evento chegou à automação por 15 horas. O monitor rodou cerca de 300 vezes nesse apagão e marcou sucesso em todas. | uma sonda só vale se ela quebra quando a coisa quebra |
| O monitor viu, e não bastou | Em outro apagão de 15 horas, o vigia detectou em cerca de 6 minutos e avisou 8 vezes. Ninguém reiniciou. | detectar não resolve: precisa de autocura |
| O aviso morreu junto | Numa cura real, o aviso tentou sair pela Evolution recém-reiniciada e voltou "Connection Closed". E um erro de expressão no passo de aviso fez 0 de 10 avisos de cura chegarem, sem que ninguém soubesse. | o aviso não sai pela instância vigiada e é testado antes de ligar o vigia |

**O custo.** Numa queda de cerca de 2 horas, um grupo movimentado perdeu cerca de 2.000 mensagens, e o WhatsApp reentregou só as mensagens de uns 6 minutos. Não conte com reentrega ao curar.

**Não é o seu servidor.** Nenhum modo de falha medido teve relação com CPU, RAM, rede ou hospedagem. Trocar de servidor alugado (VPS) não resolve.

## Por que o monitor diz que está tudo bem

> Uma sonda só vale se ela quebra quando a coisa quebra.

Nas quedas medidas apareceram dois modos principais (um terceiro, o Bad MAC, teve 1 caso e está em [O que ele não faz](#o-que-ele-não-faz)). Na **morte total**, o envio e as consultas ao grupo devolvem "Connection Closed". No **zumbi parcial**, envio e consultas funcionam e só param de chegar as mensagens recebidas. As sondas comuns (as checagens automáticas que perguntam à Evolution se a conexão está viva) respondem assim:

| Sonda comum | O que responde no apagão | Por quê |
|---|---|---|
| `connectionState` | `open` | lê uma variável em memória que só muda num evento que não dispara no zumbi. Não é bug, é construção. |
| `whatsappNumbers` | 200 | é servida do banco local e não toca o socket |
| `group/participants` | 404 "Connection Closed" na morte total, mas 200 com a lista completa no zumbi parcial | pega um modo e perde o outro |
| contar mensagens enviadas | "6 minutos fora" quando eram 34 | a falha comum é "envia OK, para de receber" |

**O que quebra quando a coisa quebra:** a idade da mensagem recebida mais nova, comparada com o relógio. Some a isso uma operação que toque o socket, para pegar a morte total, porque o modo muda de uma queda para outra.

**O que cura:** reiniciar o **container** curou as quedas medidas de morte total e de zumbi parcial em 6 s a cerca de 1 min, sem precisar ler o QR code de novo no celular. No único caso de Bad MAC, não curou. Reiniciar só a instância pela API (`POST /instance/restart`) falhou nas 4 vezes testadas. No relato público de problema (issue) da Evolution no GitHub com o mesmo sintoma (#2257), a única cura relatada por várias pessoas também é o restart do container.

## O que vem no pacote

| Peça | Para quem | O que faz |
|---|---|---|
| Servidor MCP (o padrão que liga ferramentas externas a agentes como o Claude Code e o Codex) | quem quer mandar e ler WhatsApp pelo agente | 127 ferramentas (tools) da Evolution API no Claude Code e no Codex. As 15 ações destrutivas (apagar, desconectar, reiniciar, bloquear, revogar convite, sair de grupo, remover participante) foram feitas para pedir confirmação antes. No teste com `delete_message`, os dois agentes exigiram aprovação. |
| 4 skills (instruções prontas que ensinam o agente a fazer uma tarefa, como mandar um PDF) | idem | `whatsapp-enviar-texto`, `whatsapp-enviar-pdf`, `whatsapp-enviar-audio` e `whatsapp-ler-conversas`, com motores em PowerShell 7. O arquivo é lido dentro do script: a mídia não passa pelo contexto do modelo. |
| Vigia antiqueda | quem opera a Evolution API no servidor | roda no servidor, não na máquina do agente. Percebe a queda, guarda o log, reinicia o container e avisa. |
| Guia antiqueda | quem opera e quem quer entender | modos de falha, reinício manual, endurecimento (ajustes para cair menos e expor menos) e limites, em [docs/guia-anti-queda.md](docs/guia-anti-queda.md) |

A credencial entra por variável de ambiente; os motores das skills também aceitam `~/.config/evolution-blindado/.env`. Nenhuma chave fica gravada nos arquivos do plugin.

<p align="center">
  <img src="assets/auto-cura.gif" alt="Animação: um pequeno farol vira o feixe, que fica âmbar, para o tubo e o pote; uma caixinha de cobre se abre e se fecha, e o pote se acende por dentro. Os balões de conversa perto da tigela se desfazem em faíscas e balões novos entram pelo tubo, vindos da esquerda. Um avião de papel sobe por um fio próprio, separado do tubo, e o feixe volta a ficar claro." width="640">
  <br>
  <em>A autocura: o vigia percebe a queda, reinicia o container e mensagens novas voltam a chegar.</em>
</p>

### Como o vigia trabalha

1. A cada 3 minutos, lê a idade da última mensagem **recebida**. Mensagem enviada não conta como sinal de vida.
2. Compara essa idade com um piso que muda com a hora: 30 min no horário ativo e 150 min quando a última mensagem recebida chegou entre 1h00 e 4h59. Esses números foram calibrados em 7 dias e cerca de 93 mil mensagens de uma instância; outra instância precisa recalibrar.
3. Só alarma depois de 2 checagens seguidas com falha.
4. Antes de reiniciar, guarda num arquivo o log da última hora (com `docker logs --since` ou o comando equivalente), para a prova da queda ficar registrada. Descarta linhas acima de 400 caracteres (senão a mídia, que vai para o log como um texto enorme em base64, ocupa tudo). Antes de gravar, mascara os identificadores de contato e de grupo do WhatsApp (JIDs), as sequências de 10 ou mais dígitos e o valor de campos como `apikey`, `token` e `password`. Número escrito com separador e chave fora desses campos passam sem máscara.
5. Reinicia o container, com freios: no máximo 1 restart por hora; depois de 3 sem cura, desiste e chama uma pessoa.
6. Só declara "voltou" com prova positiva: o horário da última mensagem recebida avançou (com `soEnvia: true`, para instância que só envia, a prova é a sonda de grupo voltar a responder).
7. Avisa por webhook (um endereço web que recebe o aviso) ou por outra instância em outro servidor, e recusa a configuração que manda avisar pela própria instância vigiada.

Silêncio além do piso, sozinho, só gera alarme. O vigia reinicia sozinho quando há um sinal a mais, em casos como estes:

- a sonda de grupo recebe "Connection Closed" (exige `grupoJid`);
- uma instância de referência no mesmo container recebe e a vigiada não, ou as duas param de receber além do piso, fora da madrugada (exige `referencia`);
- o lote de mensagens lido vem todo de enviadas.

Há outros casos, como uma resposta da Evolution em formato desconhecido (um erro 502 ou 503 sem texto, por exemplo). Outro é um erro HTTP 500 na sonda de grupo cujo corpo não traga o campo `error`; com o campo, o vigia trata como grupo inacessível e só alarma. A configuração de exemplo vem com `referencia` e `grupoJid` nulos. O guia explica os casos da lista e o que ainda falta conferir na versão 2.3.8 da Evolution.

O vigia nunca usa `connectionState`, `whatsappNumbers`, `fetchAllGroups` nem envio periódico de mensagem como sonda.

## De onde vêm as regras

As regras da tabela abaixo vêm de incidentes medidos. Nem todas as regras do vigia vêm daí. Algumas são preventivas, como procurar "Connection Closed" só nos campos de erro, descartar horário no futuro e as três regras novas (lote vazio, erro HTTP 401, 403 ou 404 e `soEnvia`).

| Regra do vigia | Nasceu de |
|---|---|
| olhar a idade da última mensagem recebida, não o status | o monitor marcou sucesso cerca de 300 vezes em 15 h de apagão |
| contar só mensagem recebida | um aviso disse 6 min fora quando eram 34 |
| piso que muda com a hora | em 7 dias e cerca de 93 mil mensagens, as 5 lacunas acima de 25 min no horário ativo foram todas apagão; de madrugada, o silêncio legítimo chegou a 105 min |
| piso adaptativo, não fixo | com o piso fixo de 3 h da versão anterior, a detecção veio 2h17 depois da morte (e a cura, 6 s depois da detecção) |
| comparar com outra instância só depois de um silêncio mínimo | sem esse mínimo, o container foi reiniciado de madrugada com 8,5 min de silêncio |
| caminho próprio para o container inteiro surdo | um apagão de cerca de 30 min em horário de pico precisou de mão humana, porque a versão anterior só alarmava |
| falha de rede do lado do vigia nunca reinicia | uma falha de DNS (a consulta que transforma o nome de um servidor em endereço) do lado do monitor já reiniciou um container saudável |
| a tentativa só conta com restart confirmado | 3 respostas de erro do painel (a ferramenta web que gerencia os containers no servidor) com código HTTP 5xx esgotavam as tentativas com zero restart real |
| "voltou" só com prova | sem essa regra, o vigia entrava em loop de 1 restart por hora |
| aviso fora da instância vigiada, testado na instalação | "Connection Closed" no aviso; 0 de 10 avisos de cura chegaram |
| guardar o log antes, com filtro de 400 caracteres | a captura pelo painel cobria só cerca de 22 s; sem o filtro, cerca de 24 s |
| reiniciar o container, não a instância | a API falhou 4 de 4; o container curou em 6 s a cerca de 1 min |
| curar, não só alarmar | detectou em cerca de 6 min, avisou 8 vezes e ficou 15 h fora |

**Teste.** Neste README, "origem" é a instalação de produção onde as quedas foram medidas. Fora dela, no projeto de onde este pacote saiu, um teste roda o código real do vigia que rodou em produção, com o relógio congelado. Ele enfrenta 10 cenários, a maioria reconstruída de incidentes medidos. O de texto com "Connection Closed" é preventivo, e o de operação normal é o controle: nele o vigia não deve alarmar nem curar. A v4.1 passa nos 10; a versão anterior falha em 7. Os 3 cenários restantes também passam na versão anterior: servem para pegar uma mudança que volte a quebrar o que já funcionava (regressão), não para provar as correções.

Neste repositório, os 10 cenários estão reescritos com dados fictícios em `vigia/test/nucleo.test.mjs`. Ao lado deles há casos novos para os freios e para três regras que não existiam na v4.1: lote vazio, erro HTTP 401, 403 ou 404 e `soEnvia`. Para rodar, sem rede real:

```
node --test vigia/test/nucleo.test.mjs vigia/test/vigia.test.mjs
```

**Produção.** A lógica do vigia (v4.1) rodou em produção em 2026, a partir de setembro, com 20 execuções por hora e 0 erros no dia da publicação.

**O que é novo neste pacote.** A lógica saiu do n8n (a ferramenta de automação onde o vigia rodava) para um núcleo que só decide, sem tocar em rede nem no Docker (`vigia/nucleo.mjs`). Ela também ganhou um executor para systemd ou cron, os agendadores de tarefas do Linux (`vigia/vigia.mjs`), testado com uma Evolution falsa e um Docker falso. Esse executor ainda não rodou em produção.

## Pré-requisitos

| Para usar | Precisa |
|---|---|
| Servidor MCP | Node 18 ou mais novo |
| Skills (motores) | PowerShell 7 (`pwsh`), no Windows, no Linux ou no macOS |
| Vigia | Node 18 ou mais novo, Linux com Docker e acesso ao terminal do servidor onde o Docker roda (para usar systemd ou cron) |
| Tudo | uma Evolution API sua (endereço, chave e nome da instância) e o Claude Code ou o Codex |

Sem acesso ao terminal do servidor do Docker, o MCP, os motores e as skills funcionam; o vigia não.

Não é para quem usa a API oficial da Meta.

## Instalar

No Windows, antes de tudo:

```
git config --global core.longpaths true
```

**Claude Code:**

```
claude plugin marketplace add femaro94/evolution-blindado
claude plugin install evolution-blindado@femaroia
```

**Codex:**

```
codex plugin marketplace add femaro94/evolution-blindado
codex plugin add evolution-blindado@femaroia
```

<p align="center">
  <img src="assets/instalacao.gif" alt="Animação: um painel de vidro com duas linhas se acende, um fio leva o sinal até uma esfera, que se ilumina e começa a soltar balões de conversa." width="720">
  <br>
  <em>A instalação: dois comandos para cada agente (Claude Code ou Codex), depois as variáveis de ambiente.</em>
</p>

### Variáveis

O MCP lê `EVOLUTION_BASE_URL` e `EVOLUTION_API_KEY`; as skills leem essas duas e `EVOLUTION_INSTANCE` (as três do [`.env.example`](.env.example)). `EVOLUTION_INSTANCE` é a instância padrão das skills.

Windows:

```
setx EVOLUTION_BASE_URL "https://evolution.exemplo.com"
setx EVOLUTION_API_KEY "cole-sua-chave"
setx EVOLUTION_INSTANCE "minha_instancia"
```

Depois, feche e reabra o terminal.

Linux e macOS, no arquivo de configuração do terminal (por exemplo `~/.bashrc` ou `~/.zshrc`):

```
export EVOLUTION_BASE_URL="https://evolution.exemplo.com"
export EVOLUTION_API_KEY="cole-sua-chave"
export EVOLUTION_INSTANCE="minha_instancia"
```

Se `EVOLUTION_BASE_URL` e `EVOLUTION_API_KEY` não estiverem no ambiente, os motores das skills procuram em `~/.config/evolution-blindado/.env`.

### Conferir

```
claude plugin list
codex plugin list
codex mcp list
```

O `codex mcp list` mostra as variáveis mascaradas.

### Chamar as skills pelo nome

No Codex, o agente também escolhe a skill sozinho quando o pedido casa com ela. Numa máquina com muitas skills, chame pelo nome. Ainda não foi conferido se uma skill que ficou fora da lista inicial do Codex é achada assim.

Nos dois agentes, o nome leva o prefixo do plugin, `evolution-blindado:`. Sem o prefixo (`$whatsapp-ler-conversas`), a skill não carregou no Codex de uma máquina que já tinha outras skills com o mesmo nome. Numa máquina sem esse conflito, a forma sem prefixo não foi conferida.

| Skill | O que faz | Claude Code | Codex |
|---|---|---|---|
| `whatsapp-enviar-texto` | envia texto | `/evolution-blindado:whatsapp-enviar-texto` | `$evolution-blindado:whatsapp-enviar-texto` |
| `whatsapp-enviar-pdf` | envia PDF, documento, imagem ou vídeo | `/evolution-blindado:whatsapp-enviar-pdf` | `$evolution-blindado:whatsapp-enviar-pdf` |
| `whatsapp-enviar-audio` | envia áudio como mensagem de voz | `/evolution-blindado:whatsapp-enviar-audio` | `$evolution-blindado:whatsapp-enviar-audio` |
| `whatsapp-ler-conversas` | lê conversas em texto compacto | `/evolution-blindado:whatsapp-ler-conversas` | `$evolution-blindado:whatsapp-ler-conversas` |

A chamada pelo nome foi conferida com `whatsapp-ler-conversas` nos dois agentes. As outras três aparecem com o mesmo prefixo na lista de skills de cada agente. No terminal do Codex, `/skills` também lista as skills.

### Plano B: sem plugin

Clone o repositório e use a pasta do clone no lugar de `<pasta-do-clone>`.

1. **Skills:** copie as 4 pastas de `skills/` juntas para `~/.claude/skills/` (Claude Code) e para `~/.agents/skills/` (Codex). As skills de PDF e de áudio usam o motor da skill de texto.
2. **MCP no Claude Code:**

   ```
   claude mcp add --transport stdio --scope user evolution -- node <pasta-do-clone>/mcp/dist/server.mjs
   ```

   Sem `--env`, o servidor herda as variáveis do ambiente. Num teste contra uma Evolution falsa, ele conectou e a requisição com a chave foi aceita. Também dá para passá-las com `--env`, como abaixo. **Atenção: assim a chave fica gravada em texto puro no `~/.claude.json`.** Prefira o comando acima.

   ```
   claude mcp add --env EVOLUTION_BASE_URL=https://evolution.exemplo.com --env EVOLUTION_API_KEY=cole-sua-chave --transport stdio --scope user evolution -- node <pasta-do-clone>/mcp/dist/server.mjs
   ```

3. **MCP no Codex**, no `~/.codex/config.toml`:

   ```toml
   [mcp_servers.evolution]
   command = "node"
   args = ["<pasta-do-clone>/mcp/dist/server.mjs"]
   env_vars = ["EVOLUTION_BASE_URL", "EVOLUTION_API_KEY"]
   startup_timeout_sec = 20
   default_tools_approval_mode = "prompt"
   ```

   `env_vars` é uma lista de **nomes**: o valor da chave não entra no arquivo. O `codex mcp add --env` grava a chave em texto puro no `config.toml`; prefira o bloco acima.

No plano B do Claude Code não existe o freio de confirmação das 15 ações destrutivas: ele vem do plugin.

## Instalar o vigia (no servidor)

O vigia não vem pelo plugin. Ele roda no servidor onde está o Docker da Evolution, uma vez a cada 3 minutos. Como root (o usuário administrador do Linux):

```
git clone https://github.com/femaro94/evolution-blindado.git /opt/evolution-blindado
install -m 600 /opt/evolution-blindado/.env.example /etc/evolution-vigia.env        # editar
install -m 600 /opt/evolution-blindado/vigia/config.exemplo.json /etc/evolution-vigia.json   # editar
set -a; . /etc/evolution-vigia.env; set +a
node /opt/evolution-blindado/vigia/vigia.mjs --config /etc/evolution-vigia.json --testar-aviso
node /opt/evolution-blindado/vigia/vigia.mjs --config /etc/evolution-vigia.json --simular
cp /opt/evolution-blindado/vigia/evolution-vigia.service /opt/evolution-blindado/vigia/evolution-vigia.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now evolution-vigia.timer
```

O que editar:

- `/etc/evolution-vigia.env`: `EVOLUTION_BASE_URL` e `EVOLUTION_API_KEY` da Evolution vigiada. Se um aviso for por WhatsApp, a chave dele vai numa variável deste arquivo, e o **nome** dessa variável vai em `apiKeyEnv`.
- `/etc/evolution-vigia.json`: `alvo` (a instância vigiada), `reinicio` e `avisos`. Os pisos do exemplo foram calibrados numa instância; com pouco tráfego, recalibre (o guia ensina).

**Teste o aviso antes de confiar nele.** Foi o aviso que falhou calado da outra vez: 0 de 10 avisos de cura chegaram e ninguém sabia. O `--testar-aviso` manda uma mensagem de teste por todos os canais e só sai com 0 se todos responderem com sucesso (código HTTP 2xx). Ligue o timer (o agendamento do systemd que roda o vigia a cada 3 minutos) só depois disso. O `--simular` roda um ciclo sem reiniciar e sem avisar, e mostra a decisão.

Como o vigia reinicia, conforme `reinicio.modo`:

| `reinicio.modo` | Comando que o vigia roda |
|---|---|
| `container` | `docker restart <nome>` |
| `compose` | `docker compose -f <arquivo> restart <servico>` |
| `swarm` | `docker service update --force <servico>` (Swarm é o modo do Docker que roda serviços, `docker service`; no painel sobre Swarm usado na origem, o serviço se chamava `<projeto>_<servico>`) |

Ele nunca roda `docker rm`, `compose down`, `--force-recreate` nem apaga volume: a sessão mora no banco da Evolution.

Operação:

- **Cron, no lugar do timer:**

  ```
  */3 * * * * flock -n /tmp/evolution-vigia.lock node /opt/evolution-blindado/vigia/vigia.mjs --config /etc/evolution-vigia.json
  ```

  O cron não lê o `/etc/evolution-vigia.env`. Sem `EVOLUTION_BASE_URL` e `EVOLUTION_API_KEY` no ambiente, o vigia sai com erro; carregue as variáveis antes do `node`.
- **Um vigia por container** (a instância alvo e, se quiser, uma de referência no mesmo container). Mais containers pedem outras unidades do systemd (arquivos como o `evolution-vigia.service` e o `evolution-vigia.timer`, que dizem como e quando rodar o vigia), com outra configuração.
- **Fuso:** o vigia usa `fusoHoras` (padrão -3). Os motores das skills ficam fixos em UTC-3.
- **Vigia do vigia:** `"heartbeat": { "url": "..." }` faz uma chamada ao fim de cada ciclo completo. Foi desenhado e **não foi testado em produção**.
- **Retrato na hora:** `--capturar` mostra a idade da última mensagem recebida, o piso e a sonda, e grava o log; `--capturar --rapido` só mostra.
- O `evolution-vigia.service` chama `/usr/bin/node` e espera o clone em `/opt/evolution-blindado`. Se for outro lugar, ajuste a linha `ExecStart` (o comando que ele roda).
- Cada ciclo escreve 1 linha de resumo na saída padrão (o texto normal do programa), sem telefone e sem chave, que vai para o journal (o log do systemd). Alertas, captura e falhas de aviso saem em linhas extras na saída de erro (a saída que o programa reserva para erros); sem canal de aviso, o texto do alarme também sai lá.

## Ferramentas e proteções

127 ferramentas (tools): 91 declaradas diretamente e 4 famílias de chatbot (Typebot, Dify, Flowise e EvolutionBot) com 9 ferramentas geradas para cada uma.

| Família | Quantidade | O que cobre (exemplos) |
|---|---:|---|
| `instancia` | 8 | `list_instances`, `instance_status`, `create_instance`, `get_qrcode`, `restart_instance`, `logout_instance`, `delete_instance` |
| `mensagem` | 13 | `send_text`, `send_media`, `send_audio` (vira mensagem de voz), `send_ptv`, `send_location`, `send_contact`, `send_reaction`, `send_poll`, `send_list`, `send_buttons`, `send_template`, `send_sticker`, `send_status` |
| `chat` | 24 | `check_whatsapp_number`, `find_chats`, `find_contacts`, `find_messages`, `mark_as_read`, `archive_chat`, `delete_message`, `update_message`, `send_typing`, perfil e privacidade (`fetch_profile`, `update_block_status` e outras) |
| `grupo` | 16 | `create_group`, `list_groups`, `find_group_infos`, `group_participants`, `update_participant`, convites (`group_invite_code`, `revoke_invite_code`), `leave_group` |
| `config` | 6 | `set_webhook` e `find_webhook`, `set_settings` e `find_settings`, `set_proxy` e `find_proxy` |
| `integracao` | 58 | chatbots Typebot, Dify, Flowise e EvolutionBot (criar, listar, detalhar, atualizar, apagar, configurações, status e sessões), OpenAI, Chatwoot, eventos por WebSocket, RabbitMQ e SQS |
| `avancado` | 2 | `raw_request` (para chamar endereços da API que as outras ferramentas não cobrem) e `send_fake_call` |

Proteções:

- **Confirmação antes das 15 ações destrutivas.** No Claude Code, um hook do plugin (um gatilho que roda antes da ação) pede aprovação. No Codex, o servidor vem com aprovação `prompt` em todas as ferramentas. Numa instalação de teste, contra uma Evolution falsa, os dois agentes barraram o `delete_message` por falta de aprovação, e nenhuma requisição destrutiva chegou ao servidor. No Claude Code, isso valeu no modo de permissão padrão, mesmo com a ferramenta liberada na linha de comando (`--allowedTools`).
- **Validação** de toda entrada contra o formato que a ferramenta aceita. Número ou verdadeiro/falso que chega como texto ("50", "true"), como os modelos de linguagem costumam mandar, é convertido e validado.
- **Mascaramento de segredos:** campos como `apiKey`, `token`, `password` e `secret` voltam mascarados (`***` mais os 4 últimos caracteres). O valor desses campos não volta inteiro para a conversa; segredo em campo com outro nome não é mascarado.
- **Tempo limite de 30 s** por requisição e mensagens de erro legíveis.
- **Guarda do `raw_request`:** bloqueia caminhos destrutivos conhecidos, mesmo codificados na URL, e a remoção ou o rebaixamento de participante. Não é lista de permissão: outros endereços de escrita da API continuam acessíveis.

## Guia antiqueda

O [guia antiqueda](docs/guia-anti-queda.md) tem o que não coube aqui:

- modos de falha;
- reinício manual nos três modos;
- o caso Bad MAC;
- endurecimento da instalação, isto é, ajustes para ela cair menos e expor menos (imagem fixada, `LOG_LEVEL`, salvamento no banco, índices, swap, erro 413, firewall, rotação de log);
- receita de coleta de log;
- como calibrar o piso na mão;
- armadilhas do n8n;
- lista completa de limites.

## O que ele não faz

Ficar no ar 100% do tempo não existe com uma biblioteca não oficial do WhatsApp. O vigia encurta a queda; ele não devolve o que se perdeu nela.

- **Não detecta o modo 463**, em que a mensagem é enviada com sucesso e nunca é entregue. Esse modo foi relatado em issue pública e não foi medido na origem.
- **Bad MAC** (a instância fica `open` e envia, mas descarta o que recebe; o log mostra `Session error: Bad MAC`). O restart do container não curou. Foram precisos logout e a leitura de um QR code novo (1 caso medido).
- **O restart derruba todas as instâncias do container.** Curar uma já derrubou a sessão sadia de outra. Instância crítica merece um container só para ela.
- **Aviso pelo WhatsApp no mesmo servidor não cobre a morte do container inteiro.** Use um webhook ou uma instância em outro servidor.
- **Nenhum dos três modos de reinício do vigia rodou em produção.** Na origem, o restart automático foi pedido à API do painel sobre Swarm, não por comando do Docker. Os argumentos dos três modos são provados nos testes.
- **O freio antes de ação destrutiva não é garantido** no modo do Claude Code que pula permissões (ainda não conferido), e não existe no plano B do Claude Code.
- **A autocura depende da configuração.** Sem `referencia` e sem `grupoJid`, um zumbi parcial que ainda tem mensagens recebidas no histórico só gera alarme.
- **O vigia do vigia (heartbeat) foi desenhado e não foi testado em produção.** O canal de aviso por e-mail não foi implantado.
- **Os números do piso valem para a instância onde foram medidos.** Com pouco tráfego, o piso de 30 min vira uma metralhadora de falso positivo: recalibre.
- **Trocar a versão não bastou.** Atualizar o Baileys (a biblioteca não oficial do WhatsApp que a Evolution usa) para a 7.0.0-rc14 fechou uma falha de segurança, mas a instância voltou a cair 16 h depois. A versão 2.3.8 da Evolution reduz um gatilho conhecido do zumbi, e há relatos de zumbi nela; o vigia continua necessário.
- **O que é novo só rodou nos testes.** A lógica é a v4.1 que rodou em produção. Ela ganhou três regras novas (lote vazio, erro HTTP 401, 403 ou 404 e `soEnvia`) e um ajuste na leitura das últimas mensagens. Essas mudanças e o executor só rodaram nos testes.
- **Na versão 2.3.8, não foi conferido numa Evolution real se a consulta do vigia traz as mensagens mais novas de todas as conversas.**

### O que ficou de fora de propósito

| Fora | Por quê |
|---|---|
| scripts `install.sh` e `install.ps1` | 2 comandos por agente resolvem |
| template do vigia para n8n | o restart sairia do n8n com controle do servidor ou por API de painel; sem restart, só detecta, e detecção sem cura já deu 15 h fora |
| vigia em container ao lado (sidecar) | exigiria montar o socket do Docker (o canal de controle do Docker: quem tem acesso a ele manda no servidor) num container; systemd e cron cobrem quem tem acesso ao terminal do servidor |
| adaptador de API de painel | o modo `swarm` cobre os painéis sobre Swarm |
| vários containers numa configuração | um vigia por container cobre o caso medido |
| calibrador automático do piso | o guia ensina o método manual |
| validador de números em lote | fora do propósito deste pacote |
| vídeo MP4 no repositório | o README não depende dele e ele pesaria no cache do plugin |

## Segurança

- **Nunca cole log em chat, issue ou repositório, nem anexe a pasta `incidentes/` numa issue pública.** Log pode ter conversa pessoal e, com `LOG_LEVEL` detalhado, a chave de acesso geral da Evolution (a apikey global) em texto claro. A máscara do vigia reduz o dano; ela não garante que texto de conversa suma.
- **O vigia precisa de acesso ao Docker, o que equivale a controlar o servidor.** Rode como serviço do sistema e nunca exponha o socket do Docker.
- O `/etc/evolution-vigia.env` e o `/etc/evolution-vigia.json` são criados com permissão 600 (`install -m 600`: só o dono do arquivo lê e grava), e o estado e os logs de incidente também são gravados assim (0600).
- No Linux e no macOS, deixe a agenda e o `.env` das skills com permissão restrita (rode para os arquivos que existirem):

  ```
  chmod 600 ~/.config/evolution-blindado/contatos.json ~/.config/evolution-blindado/.env
  ```

- Em exemplo, teste ou issue, use só valores fictícios, como `https://evolution.exemplo.com`, `cole-sua-chave` e `minha_instancia`.

---

O objetivo é simples: da próxima vez que a API disser `open` e as mensagens pararem, quem percebe não precisa ser uma pessoa.

**Afiliação.** O evolution-blindado funciona **com** a Evolution API. É um projeto independente, sem afiliação com a Evolution API nem com a Evolution Foundation.

**Licença.** O código deste repositório é MIT, Copyright (c) 2026 femaroia. Veja o [LICENSE](LICENSE). As dependências empacotadas no MCP (`mcp/dist/server.mjs`) mantêm as licenças delas: MIT, BSD-3-Clause e ISC, com o texto de cada uma em `mcp/dist/LICENCAS-TERCEIROS.txt`.

Feito por [femaroia](https://femaroia.com/).
