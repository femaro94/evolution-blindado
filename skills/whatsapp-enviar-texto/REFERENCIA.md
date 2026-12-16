# Referência do envio de WhatsApp (Evolution)

> Bloco comum às skills `whatsapp-enviar-texto`, `whatsapp-enviar-pdf` e `whatsapp-enviar-audio`.
> Leia antes de enviar por qualquer uma delas.
>
> Existe porque abrir uma skill não carrega as outras duas: com o mesmo texto repetido nas três, as
> três desatualizam juntas. Fonte única: corrija aqui e vale para as três.

## Credenciais e instância

| Variável | Para quê | Exemplo |
|---|---|---|
| `EVOLUTION_BASE_URL` | endereço do servidor Evolution | `https://evolution.exemplo.com` |
| `EVOLUTION_API_KEY` | apikey do servidor | `cole-sua-chave` |
| `EVOLUTION_INSTANCE` | instância de onde sai a mensagem | `minha_instancia` |

- URL e apikey vêm do ambiente. Se faltar alguma, o motor lê `~/.config/evolution-blindado/.env`
  (linhas `EVOLUTION_BASE_URL=...` e `EVOLUTION_API_KEY=...`). O caminho é fixo de propósito: a
  pasta do plugin muda a cada versão.
- A instância vem de `-Instance` ou de `EVOLUTION_INSTANCE`. Sem os dois, o motor para com `ERRO:`:
  não existe instância padrão.
- Só troque de instância se o usuário pedir: instância errada envia pelo número errado, e instância
  de outro servidor dá `HTTP 404`.
- **Nunca exiba a apikey** na resposta, nem a escreva em skill, commit ou log.

## Normalização do número

`-To` aceita qualquer formato. O motor tira o que não é dígito e os zeros à esquerda, garante o
`55` e confirma pelo `whatsappNumbers` (só leitura) qual variação do número existe. De 11 a 28 o
motor testa só a variação com o 9; do 29 em diante (todo DDD fora de SP, RJ e ES) testa também a
variação sem o 9. Se nenhuma variação tem WhatsApp, o motor para: não chuta. Número fora desse
padrão (menos de 10 dígitos, ou 12 ou mais sem o 55) vai como veio, sem confirmação: passe sempre
com DDD.

**Grupo:** passe o JID (o identificador do contato ou do grupo no WhatsApp: `...@s.whatsapp.net`
para contato, `...@g.us` para grupo); não há número a normalizar. JID de contato também vai direto,
sem confirmação.

`-NoValidate` pula a confirmação e usa a primeira variação. Use só com número já conferido.

## Armadilhas de mídia (valem para qualquer arquivo)

- **`-FileName` é obrigatório quando `-File` é URL.** O nome só é deduzido de arquivo local; com
  URL vira `documento.pdf`, e como o tipo sai do nome, uma imagem por URL chega como documento.
  Não dá erro, só chega errado.
- **O tipo sai da extensão:** `.mp4` `.mov` `.m4v` `.webm` viram vídeo; `.png` `.jpg` `.jpeg`
  `.webp` viram imagem; o resto vai como documento. `-AsDocument` força documento.
- **O arquivo vai em base64** (convertido em texto para ir dentro do pedido, cerca de 33% maior):
  é esse tamanho que chega ao servidor.

## Erros comuns

| Saída | O que fazer |
|---|---|
| `ERRO: instância ausente` | Passe `-Instance` ou defina `EVOLUTION_INSTANCE`. |
| `ERRO: credenciais ausentes` | Defina `EVOLUTION_BASE_URL` e `EVOLUTION_API_KEY` ou crie `~/.config/evolution-blindado/.env`. |
| `ERRO: nenhum número tem WhatsApp` | O contato não tem WhatsApp nesse número. **Revise o contato, não chute outro.** |
| `apikey recusada (HTTP 401/403)` | apikey inválida ou instância de outra conta. |
| `HTTP 404: a instância ... não existe?` | Confira `-Instance` e se `EVOLUTION_BASE_URL` aponta o servidor certo. |
| `HTTP 400: o servidor recusou o pedido` | Mídia ou URL inválida, número malformado, campo faltando. |
| `HTTP 429` | O servidor pediu para parar. O motor **não insiste**: espere antes de tentar de novo e não envie em sequência. |
| `sem resposta do envio ... NÃO reenviei` | Timeout num envio: a mensagem **pode ter chegado**. Confira no WhatsApp antes de mandar de novo. Servidor lento: aumente `-TimeoutSec`. |
| `HTTP 413: arquivo grande demais` | O proxy recusou o tamanho e o motor não repete: siga "O erro 413" abaixo. |
| `HTTP <código>` (outro erro 4xx: recusa do pedido do lado do servidor) | O motor não repete: leia o detalhe que vem junto. |
| `falhou após 10 tentativas` | Erro de conexão ou erro 5xx (falha do lado do servidor) repetido (o motor tenta de novo sozinho só nesses casos): servidor fora do ar, tente depois. |

## O erro 413 (arquivo grande)

`HTTP 413 Request Entity Too Large` vem do proxy na frente da Evolution (por exemplo o nginx), não
do WhatsApp. Com `client_max_body_size` de ~1 MB, toda mídia acima de ~700 KB falha, porque o base64
infla o arquivo em ~33%. O 413 é permanente: repetir não resolve.

Saídas, em ordem:

1. **Mandar a mídia por URL.** Publique o arquivo numa URL https temporária e passe a URL em
   `-File` (sempre com `-FileName`) ou em `-Audio`. A Evolution baixa o arquivo do lado do servidor,
   sem passar pelo proxy. Só faça isso se o conteúdo puder ficar acessível a quem tiver o link.
2. **Diminuir o arquivo:** comprimir ou dividir (um PDF pode ir em partes).
3. **Aumentar o `client_max_body_size` do proxy** (no nginx, em
   `/etc/nginx/sites-available/<seu-site>.conf`, com `nginx -t` antes de recarregar). É o conserto
   óbvio, mas não é o medido aqui: [NÃO VERIFICADO].
