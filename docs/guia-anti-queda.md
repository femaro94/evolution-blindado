# Guia antiqueda da Evolution API

Para quem roda a Evolution API em Docker e não é especialista. Este guia explica por que a sessão
do WhatsApp cai sem ninguém perceber e o que cura cada tipo de queda. Também mostra como reiniciar
na mão sem perder a sessão e como deixar a instalação mais estável e mais segura.

O vigia deste repositório detecta a queda e alarma. Ele reinicia o container sozinho só quando o
motivo é curável, por exemplo:

- a consulta de teste a um grupo (campo `grupoJid` da config, o arquivo de configuração do vigia)
  volta "Connection Closed";
- uma segunda instância, no mesmo container e usada como referência (campo `referencia`), recebe
  enquanto a vigiada não recebe;
- o lote de até 50 mensagens que o Evolution devolve vem todo de enviadas [NÃO VERIFICADO na
  2.3.8: se esse lote traz as mais novas].

Silêncio além do piso (o tempo máximo sem receber, seção 9), sozinho, só alarma. A config de
exemplo vem sem grupo e sem referência, e aí os dois primeiros motivos ficam desligados (seção 12).

Este guia serve para quando o vigia desiste (ele para depois de 3 reinícios sem cura e avisa uma
pessoa) ou só alarma, e para quem não usa o vigia.

A versão 4.1 da regra de decisão rodou em produção de 02/09/2026 a 12/09/2026, reiniciando pelo
painel de hospedagem (o site que administra os containers do servidor). Ela rodava dentro do n8n
(uma ferramenta de automação que roda fluxos, chamados workflows). O Evolution estava na 2.3.7, com o Baileys (a biblioteca do WhatsApp que ele usa por
dentro) trocado pela versão de teste 7.0.0-rc14 (seção 12).

O núcleo deste repositório (`vigia/nucleo.mjs`, a parte que decide se reinicia) saiu dela. Não
rodaram em produção:

- o executor (`vigia/vigia.mjs`, a parte que consulta o Evolution e reinicia);
- 3 regras novas do núcleo:
  - a consulta que volta sem nenhuma mensagem só alarma;
  - o erro HTTP 401, 403 ou 404 (chave errada, sem permissão ou instância não encontrada) só alarma;
  - a opção `soEnvia`, para instância que só envia e não tem mensagem recebida para medir.

Fato que depende de data traz a data. Os números medidos vêm de uma instalação de produção; valem
para ela e servem de ponto de partida para a sua. Os da seção 11 vêm de fontes públicas consultadas em 15/12/2026.
São as versões publicadas no GitHub, com a lista de dependências de cada uma (o package.json), as issues (relatos de problema) e os avisos de segurança.
Outras fontes são os PRs (pedidos de alteração de código) e o registro npm (o catálogo público de onde se instalam bibliotecas de JavaScript, como o Baileys).

**Sumário**

1. O problema
2. Por que as sondas mentem
3. Modos de falha: o que cura e o que não cura
4. Reinício manual
5. Bad MAC: logout e QR novo
6. Apikey errada esvazia o Manager
7. Endurecimento
8. Receita de coleta de log
9. Calibrar o piso na mão
10. Armadilhas do n8n
11. Ecossistema em 15/12/2026
12. Limites declarados

---

## 1. O problema

- Numa instância de produção, a sessão caiu 4 vezes em 8 dias, com apagões de 2h20, 8 horas, 15
  horas e cerca de 1h15. Nos quatro, quem percebeu foi uma pessoa, não o monitor.
- Durante o apagão de 15 horas, o monitor antigo rodou cerca de 300 vezes e marcou sucesso em todas.
- Num apagão, 478 conversas congelaram no mesmo segundo e nenhum evento chegou à automação por 15
  horas.
- Trocar de VPS (o servidor virtual alugado onde o Docker roda) não resolve: nenhum modo de falha
  medido teve relação com CPU, RAM, rede ou hospedagem.
- Ficar no ar 100% do tempo não é possível com biblioteca não oficial do WhatsApp. Vigiar e curar
  sozinho é parte permanente da operação, não remendo.
- Atualizar para a 2.3.8 ajuda, mas não basta: há zumbi relatado nela (seção 11).

"Zumbi" aqui é a sessão que segue com status `open` (o Evolution diz que ela está conectada) e para
de receber mensagens.

## 2. Por que as sondas mentem

Sonda é a verificação automática que pergunta se a instância está viva. Regra: uma sonda só vale se
ela quebra quando a coisa quebra.

| Sonda comum | Por que mente |
|---|---|
| `connectionState` | Continua `open` com o socket (a conexão aberta entre o Evolution e o WhatsApp) morto. Ela lê uma variável em memória escrita só no evento `connection.update`, que não dispara no zumbi. Não é bug, é construção. |
| `whatsappNumbers` | Responde 200 (o código de "deu certo") durante o apagão, porque é servida do banco local e não toca o socket. |
| `group/participants` | Pega a morte total (404 "Connection Closed"), mas devolve 200 com a lista completa no zumbi parcial. |
| Workflow ativo com execução em sucesso | Não prova nada: ficou verde com metade do grafo (os nós do workflow e as ligações entre eles) desconectada. |
| Mensagem enviada | Não é sinal de vida: a falha comum é "envia OK, para de receber". Contar as enviadas fez um aviso dizer 6 minutos fora quando eram 34. |
| Ping do próprio socket | Qualquer frame recebido (cada pacote que chega por essa conexão) zera o relógio de vida, inclusive a resposta do ping. Um socket que responde ping e não entrega mensagem nunca dispara a detecção interna. Por isso o vigia fica fora do Evolution. |

O que funcionou: **frescor de evento**. Compare o horário da mensagem **recebida** mais nova com o
relógio.

Cuidados com o frescor:

- Meça se a hora da última mensagem recebida avançou desde a checagem anterior, e não só há quanto
  tempo ela chegou. Se o WhatsApp não reenviar as mensagens paradas durante a queda (a reentrega),
  o último evento fica velho até chegar mensagem nova, e uma instância já curada parece surda. Isso causou um reinício desnecessário logo depois de uma cura
  manual.
- Na 2.3.7, `findMessages` ignora o filtro `{"key":{"fromMe":false}}`: o `false` vira "sem filtro" e
  só o `true` funciona. Peça um lote (o vigia pede 50) e separe as recebidas no seu código.
- O modo de queda alterna entre uma queda e outra. Cubra os dois: frescor para o zumbi parcial e uma
  operação que toque o socket (como `group/participants`) para a morte total.

Não use como sonda:

- `fetchAllGroups`: é pesada e apontada como possível gatilho de queda. Para checar um grupo, use
  `findGroupInfos` com o JID dele (o identificador do grupo no WhatsApp, terminado em @g.us).
- Envio periódico de mensagem: é sinal de spam e risco de banimento.

## 3. Modos de falha: o que cura e o que não cura

| Modo | Sintoma | O que cura | O que NÃO cura |
|---|---|---|---|
| Zumbi parcial | envia e consulta normal, para de receber; `connectionState` = `open`; `group/participants` responde 200 | reiniciar o **container** (6 s a cerca de 1 min, sem QR) | `/instance/restart`, `/instance/connect` |
| Zumbi por instância | uma instância surda, outra no mesmo container recebendo | reiniciar o container (derruba a sadia junto) | `/instance/restart`, `/instance/connect` |
| Morte total | `group/participants` e envio devolvem "Connection Closed"; `connectionState` = `open` | reiniciar o container (cerca de 20 s, sem QR) | `/instance/restart`, `/instance/connect` |
| 463 | recebe normal; o envio volta `success:true` com status PENDING e nunca entrega | não documentado | não documentado |
| Bad MAC | `open`, envia normal, descarta o que recebe (`Session error: Bad MAC` no log) | logout e QR novo, conferindo o webhook (o endereço para onde o Evolution manda cada evento) e as configurações antes e depois (seção 5) | reiniciar o container |
| Vínculo com grupo | 403 ou 404 forbidden só naquele grupo (a instância saiu ou foi removida) | recolocar a instância no grupo (só uma pessoa faz; o vigia não) | reiniciar |
| Rede de quem vigia | `EAI_AGAIN`, `ETIMEDOUT` e afins do lado do monitor | consertar a rede do lado do monitor | reiniciar (derruba tudo à toa) |
| Grafo do n8n cortado | workflow ativo e em sucesso com metade do grafo solta | religar a ligação no n8n (só uma pessoa faz; o vigia não) | reiniciar o Evolution |

- Reiniciar o container curou as quedas medidas de zumbi e de morte total em 6 s a cerca de 1 min,
  sem pedir QR. No caso de Bad MAC, não curou (seção 5).
- A issue pública [#2257](https://github.com/evolution-foundation/evolution-api/issues/2257) (o
  relato de problema aberto no GitHub do projeto) tem o mesmo sintoma. Nela, a única cura relatada
  por várias pessoas também é reiniciar o container; ninguém explica o mecanismo. Em 15/12/2026
  ela segue aberta, sem movimento desde 15/01/2026.
- O zumbi pode ser de uma instância só: uma ficou surda enquanto outra, no mesmo container, recebia
  centenas de mensagens por minuto.
- Reiniciar o container derruba todas as instâncias dele: curar uma derrubou a sessão sadia da outra.
- Uma falha de rede do lado de quem vigia já reiniciou um container saudável, que recebia 40 a 61
  mensagens a cada 5 min. Era o `EAI_AGAIN`, quando o monitor não consegue achar o endereço do
  servidor pelo nome. Erro de rede do monitor alarma se insistir, mas nunca deve
  virar reinício.
- `ECONNREFUSED` e respostas com o texto "Bad Gateway" ou "Service Unavailable" o vigia também trata
  como rede: alarma e não reinicia. Mas podem ser o Evolution fora do ar, e aí consertar a rede do
  monitor não cura (seção 12).

## 4. Reinício manual

### 4.1 Antes

1. Confira o modo na tabela da seção 3. Status `open` não prova nada.
2. Avise quem usa: o reinício derruba todas as instâncias do container.
3. Guarde o log. Reiniciar pode apagar a prova, e a captura pelo painel entregava cerca de 500
   linhas, que cobriam só uns 22 s. O log tem conversa e telefones: veja os cuidados na seção 8.

### 4.2 Os 3 modos

Swarm é o modo do Docker que roda serviços (`docker service`); se você usa um painel de hospedagem,
confira com `docker service ls`.

| Como o Evolution roda | Guardar o log antes | Reiniciar |
|---|---|---|
| Container solto | `docker logs --since 60m <nome>` | `docker restart <nome>` |
| Docker Compose | `docker compose -f <arquivo> logs --no-color --since 60m <servico>` | `docker compose -f <arquivo> restart <servico>` |
| Swarm | `docker service logs --since 60m <servico>` | `docker service update --force <servico>` |

Exemplo com nomes fictícios (container `evolution_api`, arquivo em `/opt/evolution`):

```sh
# Container solto
docker logs --since 60m evolution_api > antes-do-reinicio.log 2>&1
docker restart evolution_api

# Docker Compose
docker compose -f /opt/evolution/docker-compose.yml logs --no-color --since 60m evolution_api > antes-do-reinicio.log 2>&1
docker compose -f /opt/evolution/docker-compose.yml restart evolution_api

# Swarm
docker service logs --since 60m evolution_api > antes-do-reinicio.log 2>&1
docker service update --force evolution_api
```

Na origem, num painel que roda sobre Swarm, o serviço se chamava `<projeto>_<servico>`; confira o
nome do seu com `docker service ls`.

Na instalação de origem, o modo testado em produção foi o reinício do serviço pelo painel sobre
Swarm. `docker restart` e `docker compose restart` não rodaram lá.

### 4.3 Nunca

- **Nunca** rode `docker rm`, `docker compose down` nem `--force-recreate`, e nunca apague volume.
  A sessão do WhatsApp mora no banco do Evolution: o reinício a reconstrói a partir dele, e perder o banco
  significa ler o QR de novo. Faça backup diário do banco fora do servidor.
- **Não use `/instance/restart` como cura.** Reiniciar só a instância pela API
  (`POST /instance/restart`) falhou nas 4 vezes testadas, e `GET /instance/connect` devolve `open` e não
  faz nada. O próprio PR do conserto da 2.3.8 (o pedido de alteração de código no GitHub) diz que
  reiniciar a instância não ajuda.
- **Nada de reinícios em sequência.** Quando a conexão fecha, o Evolution reconecta na hora, sem
  atraso nem teto, e um reinício empilhado sobre a reconexão pode virar várias quedas. Por isso o
  vigia faz no máximo 1 reinício por hora.

### 4.4 Depois

1. **Prove que voltou.** A cura só está provada quando a hora da última mensagem recebida avança.
   Silêncio não é recuperação, e `open` também não.
2. **Confira o webhook** com `/webhook/find`:
   URL, eventos e a opção `base64` (que manda a mídia junto, convertida em texto). Desconectar e
   reconectar a instância manteve tudo isso, mas sem `base64` a transcrição de áudio morre calada.
3. **Não conte com reentrega.** Numa queda o Evolution reentregou o atraso, nas seguintes não. Numa
   queda de cerca de 2 horas, um grupo movimentado perdeu cerca de 2.000 mensagens; o WhatsApp
   reentregou só uns 6 minutos.
4. Se o reinício não curou, veja a seção 5 antes de insistir.

## 5. Bad MAC: logout e QR novo

Sintoma: a instância está `open`, envia normal, mas descarta o que recebe; no log aparece
`Session error: Bad MAC`. Num caso medido, reiniciar o container **não** curou; logout e QR novo
curaram, preservando webhook e configurações.

1. Anote o webhook (`/webhook/find`) e as configurações da instância.
2. Faça logout da instância e leia o QR novo no aparelho.
3. Confira webhook e configurações de novo.

## 6. Apikey errada esvazia o Manager

O Manager (a tela web do próprio Evolution) mostra a lista de instâncias vazia quando a apikey (a chave
de acesso à API) está errada, sem avisar "chave inválida". Antes de achar que as instâncias
sumiram, confira a chave.

## 7. Endurecimento

Endurecer aqui é ajustar a instalação para cair menos e expor menos.

### 7.1 Imagem fixada por tag e digest

Versão recomendada: **2.3.8**. Fixe a versão pela tag e pelo digest (o código sha256 que identifica
exatamente aquela imagem e não muda).

```yaml
image: evoapicloud/evolution-api:v2.3.8@sha256:b2712c06caf333c7a7ade3bbbdd25f70c32abb74537ec75f786c24c99675deb3
```

- A tag leva o "v". Nunca use `:latest`.
- Em 15/12/2026, `latest` aponta para a 2.3.8, com o mesmo digest. Quando sair a 2.4.0 final, ela
  deve andar de novo, e no Swarm, que sempre tenta `docker pull`, quem usa `latest` pode subir uma
  2.4 num reinício.
- Em 15/12/2026, a 2.4.0-rc2 (versão de teste, ainda não final) e o código em desenvolvimento
  trazem uma trava de licença: a API responde erro 503 até ser ativada.
- A 2.3.8 saiu em 23/11/2026 e conserta um gatilho conhecido do zumbi: instâncias que ficam `open`,
  enviam e param de receber, ou recebem com horas de atraso.
- Mesmo assim, **o vigia continua necessário**: há zumbi relatado na 2.3.8 (seção 11). E **as
  medições do vigia são da 2.3.7**: nada deste guia foi medido em produção na 2.3.8.

### 7.2 LOG_LEVEL

`LOG_LEVEL=ERROR,WARN,INFO`: o log caiu de cerca de 1.400 para cerca de 51 linhas por minuto (96%) e
a apikey global deixou de aparecer em cada linha. Antes eram 46 a 145 MB por dia.

Isso não limpa o log: a issue [#2835](https://github.com/evolution-foundation/evolution-api/issues/2835),
aberta em 06/12/2026 e reproduzida na 2.3.8, mostra a mensagem crua (conteúdo e identificadores) no
log do container em qualquer `LOG_LEVEL`.

### 7.3 Salvamento no banco e a armadilha

Desligar o salvamento de atualizações de mensagem e de histórico (`DATABASE_SAVE_MESSAGE_UPDATE=false`,
`DATABASE_SAVE_DATA_HISTORIC=false`) corta as confirmações de entrega e leitura (os ACKs), o maior
volume num grupo grande. Confira os nomes exatos no `.env.example` da sua versão [NÃO VERIFICADO].

**Armadilha:** não desligue `DATABASE_SAVE_DATA_NEW_MESSAGE` enquanto a sonda de frescor ler
`findMessages` (o vigia deste repositório lê). Sem gravar mensagem, a hora da última mensagem
guardada congela e o vigia vê um silêncio que não existe. Com instância de referência, ele reinicia
em vão até desistir nas 3 tentativas; sem ela, só alarma.

### 7.4 Índices (alternativa)

Com o salvamento ligado, cada mensagem recebida disparou uma contagem (`COUNT`) na tabela `Message`.
A tabela não tinha índice adequado, o atalho que o banco usa para achar linhas sem ler a tabela
inteira. Cada consulta levou 149 ms e varreu cerca de 275 mil linhas para devolver 0, cerca de 25
vezes por minuto. É agravante real, não causa provada do zumbi. Saída: desligar o
salvamento (7.3) ou criar, na tabela `Message`, os índices `("instanceId", (key->>'remoteJid'), status)`
e `("instanceId", (key->>'id'))`.

### 7.5 Swap (opcional)

Swap é memória extra no disco, usada quando a RAM acaba. Ele não foi o problema: numa VPS de 8 GB
não houve falta de memória (OOM) em 30 dias, e o Evolution usava cerca de 300 MB. Limitar a memória
do n8n, que crescia, rende mais. Se quiser swap mesmo assim, use 4 GB e `vm.swappiness=10` (o
sistema passa a usar o swap só quando a RAM aperta). Os comandos não podem duplicar a linha no
`/etc/fstab`, o arquivo que liga discos e swap ao iniciar. Na origem, o swap ficou como recomendação
e não foi aplicado.

### 7.6 Erro 413 no proxy: envie a mídia por URL

Um proxy é o servidor que fica na frente do Evolution e repassa os pedidos, como o Nginx. Um proxy
com limite de tamanho de pedido (`client_max_body_size`) de cerca de 1 MB fez toda mídia acima de
cerca de 700 KB falhar com HTTP 413. O base64 (o arquivo convertido em texto para ir dentro do
pedido) infla o arquivo em cerca de 33%. O 413 é permanente: repetir não resolve. Solução usada:
mandar a mídia por URL, e o Evolution baixa do lado do servidor. Em servidor sem esse teto, um PDF
de 4,7 MB passou. Aumentar o `client_max_body_size` é o conserto óbvio, mas não foi o
aplicado na origem nem foi testado.

### 7.7 Firewall na ordem segura

Use o firewall (o filtro que decide quais portas do servidor aceitam conexão vinda da internet)
para deixar o painel de hospedagem e o banco fora da internet. Só as portas 80 e 443 (as da web,
HTTP e HTTPS) ficam abertas. **Antes** de fechar a porta do painel, reaponte a autocura para o
domínio ou para o nome interno do serviço na rede do Docker. Fechar primeiro quebra a autocura em
silêncio. Abra primeiro o caminho novo e só depois feche o velho.

### 7.8 Rotação do log

Use o driver de log `json-file` do Docker (o padrão, que grava o log em arquivo). Configure a
rotação em 3 arquivos de 10 MB (`max-size=10m`, `max-file=3`, cerca de 30 MB) e some a coleta a cada
5 min da seção 8. Armadilha: se a coleta parar, a rotação apaga a prova.

### 7.9 Não existe variável mágica

Não existe variável de ambiente mágica contra o zumbi. `CONFIG_SESSION_PHONE_VERSION` sumiu desde a
2.3.1, e o keepAlive (o sinal periódico que mantém a conexão viva) e os tempos-limite são fixos no
código da 2.3.7.

### 7.10 Fuso

A VPS roda em UTC (horário universal, 3 horas à frente de Brasília). Declare o fuso em todo aviso
e relatório.

## 8. Receita de coleta de log

Por quê: reiniciar pode apagar a prova, e a janela de log do painel (as últimas linhas) cobre poucos
segundos. O log `json-file` do Docker guarda mais que essa janela, e o reinício sem recriar o
container não o apaga. O vigia deste repositório guarda o log antes de cada reinício automático; a
receita abaixo serve para ter o histórico também fora dos reinícios.

Receita usada na origem:

1. A cada 5 min, `docker logs --since` do container, a partir do horário da última coleta.
2. Descarte as linhas acima de 400 caracteres. Sem esse filtro, as mídias despejadas em base64
   enchem as linhas que o painel guarda, e só se enxergam uns 24 s de log.
3. Um arquivo por dia, com retenção de 7 dias.
4. Rotação do `json-file` em 3 arquivos de 10 MB (seção 7.8).

Exemplo para o modo container solto. Ele foi montado a partir da receita e não foi testado assim
[NÃO VERIFICADO]. O script guarda o horário de cada coleta, e a seguinte lê a partir dele:

```sh
#!/bin/sh
# /usr/local/sbin/evolution-coleta.sh
umask 077
pasta=/var/log/evolution-coleta
agora=$(date -u +%Y-%m-%dT%H:%M:%SZ)
desde=$(cat "$pasta/ultima-coleta" 2>/dev/null || echo 5m)
docker logs --since "$desde" evolution_api 2>&1 | awk 'length($0) <= 400' >> "$pasta/$(date +%Y%m%d).log"
echo "$agora" > "$pasta/ultima-coleta"
```

Ponha estas duas linhas no agendador do sistema (cron), com `crontab -e` como root:

```cron
*/5 * * * * /usr/local/sbin/evolution-coleta.sh
0 4 * * * find /var/log/evolution-coleta -name '*.log' -mtime +6 -delete
```

Crie a pasta antes com `install -d -m 700 /var/log/evolution-coleta` e dê ao script permissão de
execução (`chmod 700`). Uma linha escrita no instante da coleta pode sair repetida na seguinte. Nos
modos Compose e Swarm, troque o `docker logs` pelo comando de log da tabela da seção 4.2.

**Cuidados.** O log pode conter conversa pessoal e telefones em qualquer `LOG_LEVEL` e, com
`LOG_LEVEL` verboso, a apikey global em texto claro. Nunca cole log em chat, issue ou repositório.
Guarde os arquivos com permissão restrita.

## 9. Calibrar o piso na mão

O vigia alarma quando o silêncio (tempo desde a última mensagem **recebida**) passa de um piso. Esse
alarme, sozinho, não reinicia, porque pode ser número desvinculado. Com instância de referência no
mesmo container, o piso também decide o reinício: o diferencial (a referência recebeu e a vigiada
não) vale a partir de 1/3 do piso. A regra das duas paradas (as duas instâncias sem receber) vale
além do piso e fora da madrugada. Nessa regra, a madrugada é contada pela hora de agora (1h00 a 4h59
no fuso da config), e não pela hora da última recebida.

A hora que decide o piso é a do último evento, ou seja, a do início do silêncio, e não a de agora.

Os padrões do campo `piso` na [config de exemplo](../vigia/config.exemplo.json) são 30 min no
horário ativo e 150 min de madrugada. Para o piso, madrugada é quando a última recebida caiu entre
1h00 e 4h59, no fuso da config. Esses padrões vieram desta medição numa instância:

- 7 dias e cerca de 93 mil mensagens;
- no horário ativo, o p99 do silêncio (99% dos silêncios foram menores que ele) foi 1 min e o p99,9
  foi 4 min;
- as 5 lacunas acima de 25 min foram todas apagão confirmado;
- de madrugada, o silêncio legítimo chegou a 105 min.

Esses números valem para aquela instância. Outra instância precisa recalibrar: com pouco tráfego, o
piso de 30 min dispara alarme falso o tempo todo. Sem piso nenhum, a regra que comparava as
instâncias reiniciou o container de madrugada com 8,5 min de silêncio, numa noite com silêncios
naturais de 22 a 26 min. A madrugada precisa de piso próprio porque lá o silêncio legítimo chegou a
105 min.

Método manual:

1. Junte os horários das mensagens **recebidas** (não das enviadas) de pelo menos 7 dias.
2. Calcule o silêncio entre uma recebida e a seguinte e separe por faixa de horário (dia e
   madrugada).
3. Em cada faixa, veja o p99, o p99,9 e o maior silêncio.
4. Confira os silêncios grandes contra os apagões conhecidos: apagão não conta como silêncio
   legítimo.
5. Ponha o piso de cada faixa acima do silêncio legítimo dela e grave no campo `piso` da sua config.

## 10. Armadilhas do n8n

- Metade das "quedas" da automação não era o Evolution: era o workflow do n8n com ligações cortadas
  pelo salvamento automático, ainda ativo e com as execuções em sucesso. Foram 2 ocorrências, uma
  com 2 dias em silêncio. Reiniciar o Evolution não resolve; religue a ligação.
- Nó desabilitado aparece no histórico da execução passando o item adiante: a cadeia "parece" ter
  rodado.

## 11. Ecossistema em 15/12/2026

Os fatos desta seção valem para a data do título; confira antes de decidir.

- **Versões.** A última estável é a 2.3.8, publicada em 23/11/2026. Não existe 2.4.0 final; a
  versão de teste mais recente é a 2.4.0-rc2, de 17/05/2026.
- **Baileys.** Baileys é a biblioteca não oficial do WhatsApp que o Evolution usa por dentro. A
  2.3.7, a 2.3.8 e a 2.4.0-rc2 usam o Baileys 7.0.0-rc.9; a 2.3.8 aplica uma correção pontual
  (patch) que responde ao `<status>` que o WhatsApp passou a mandar. O Baileys 7.0.0 estável saiu em
  01/12/2026 e, em 15/12/2026, o mais novo é o 7.2.3. Nenhuma versão publicada do Evolution usa o
  Baileys 7.0.0 estável ou mais novo.
- **Zumbi na 2.3.8.** O PR do conserto
  ([#2788](https://github.com/evolution-foundation/evolution-api/pull/2788), aceito em 23/11/2026)
  marca como não testado o caso de uma instância pareada passar da janela de cerca de 50 min. A
  issue [#2909](https://github.com/evolution-foundation/evolution-api/issues/2909), aberta em
  14/12/2026 com a v2.3.8, relata entrada parada por cerca de 47 min com `connectionState` = `open`.
  Na [#2790](https://github.com/evolution-foundation/evolution-api/issues/2790), um relato de
  01/12/2026 diz que a 2.3.8 resolveu; outros dois, de 06/12/2026 e 14/12/2026, dizem que não, um
  deles com entrada parada por cerca de 22 h.
- **Segurança.** O CVE-2026-48063 (registro público de falha de segurança; crítico, publicado em
  20/05/2026) atinge o Baileys abaixo de 7.0.0-rc12, faixa da rc.9. Em 04/12/2026 o Baileys publicou
  mais 6 avisos (3 altos, 2 médios e 1 baixo) para versões até 7.0.1, corrigidos na 7.0.2. Pela
  ordem das versões, a rc.9 está na faixa. Se o patch da 2.3.8 mitiga algum deles não foi verificado; pelo conteúdo, ele só
  trata o `<status>`. Um dos avisos é queda provocada de fora por download de mídia e por mensagem
  de protocolo malformada (stanza). É mais um motivo para vigiar também o container fora do ar, não
  só o zumbi (seção 12).
- **Issues abertas.** A [#2597](https://github.com/evolution-foundation/evolution-api/issues/2597)
  (modo 463) segue sem mudança desde 06/08/2026; a #2257 (seção 3), desde 15/01/2026.
- **Modo 428.** O socket fecha em 200 a 600 ms antes de emitir o QR. A issue do Baileys
  ([#2677](https://github.com/WhiskeySockets/Baileys/issues/2677)) foi fechada em 14/08/2026 pelo bot
  de inatividade, não por correção. O conserto existe no Baileys 7.0.0, que nenhuma versão publicada
  do Evolution usa.
- **Leia o histórico da issue.** Nesse ecossistema, uma issue "fechada" muitas vezes foi fechada
  pelo bot de inatividade, sem conserto.

## 12. Limites declarados

- **Autocura depende da config.** Silêncio além do piso, sozinho, só alarma. O vigia reinicia
  sozinho em casos como estes:
  - a sonda de grupo recebe "Connection Closed" (exige `grupoJid`);
  - a instância de referência recebe e a vigiada não (exige `referencia`);
  - o lote de até 50 mensagens que o Evolution devolve vem todo de enviadas [NÃO VERIFICADO na
    2.3.8: se esse lote traz as mais novas].

  A config de exemplo vem com `referencia` e `grupoJid` nulos. Com ela, um zumbi parcial que ainda
  tem mensagens recebidas no histórico só gera alarme.
- **Container ou processo do Evolution fora do ar.** Se a leitura volta `ECONNREFUSED` ou uma
  resposta com o texto "Bad Gateway" ou "Service Unavailable", o vigia trata como falha de rede do
  lado dele. Ele alarma e nunca reinicia. Um erro 502 ou 503 sem esse texto conta como resposta em
  formato desconhecido, que é motivo curável e pode levar a reinício.
- **Modo 463:** não foi medido na instalação de origem, o que cura não está documentado, e o vigia
  não pega esse modo, porque ele só mede mensagem recebida.
- **Grafo do n8n cortado:** o vigia também não pega.
- **Bad MAC com o vigia:** o vigia reinicia o container, que não cura, em dois casos: com instância
  de referência ou com o lote de até 50 mensagens todo de enviadas. Este segundo caso não foi
  verificado na 2.3.8 (ver acima). Ele desiste depois de 3 tentativas e avisa uma pessoa. Sem referência, o silêncio só alarma. Isso é
  inferido do código, não medido.
- **Overlay do Baileys, sem promessa de cura.** Trocar o Baileys da imagem por uma versão mais nova
  (3 linhas sobre a v2.3.7, `npm install baileys@7.0.0-rc14`) fechou o CVE-2026-48063. A instância
  subiu sem QR, com cerca de 14 s fora. Mas o rc14 **não** impediu o zumbi: a instância caiu 16 h
  depois da troca. Se fizer overlay, nunca use o rc10 (precisa de git na imagem) nem nada abaixo do
  rc12 (CVE). Em 15/12/2026, o rc14, como toda versão até 7.0.1, segue na faixa dos 6 avisos de
  04/12/2026 (3 altos), corrigidos na 7.0.2 (seção 11).
- **Reiniciar derruba o container inteiro:** todas as instâncias dele caem junto.
- **Aviso pelo WhatsApp no mesmo servidor não cobre a morte do container inteiro.** O aviso não pode
  sair pela instância que morre: numa cura real, ele tentou sair pelo Evolution recém-reiniciado e
  voltou "Connection Closed". Use um canal fora desse servidor: um webhook (um endereço web que
  recebe o aviso), ou o WhatsApp por uma instância em outro servidor.
- **Modos de reinício:** `docker restart` e `docker compose restart` não rodaram em produção na
  origem (seção 4.2).
- **Versão:** as medições do vigia são da 2.3.7.
- **Mensagens da queda:** o que chegou durante a queda pode não voltar (seção 4.4).
- **Números:** piso e tempos de cura valem para a instância medida; a sua precisa de medição própria.
