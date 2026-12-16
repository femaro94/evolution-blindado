---
name: whatsapp-enviar-audio
description: Envia áudio como mensagem de voz pelo WhatsApp via Evolution API (sendWhatsAppAudio), por script e sem MCP. Use quando pedirem para mandar ou enviar um áudio, mensagem de voz, gravação, fala ou TTS (voz gerada a partir de um texto) pelo WhatsApp ou pelo zap.
---

# Enviar áudio (mensagem de voz) no WhatsApp

> É uma tarefa mecânica: um modelo mais leve dá conta.
> Envie áudio por este motor, nunca por uma tool de envio do MCP. Pelo MCP, o áudio em base64 (o
> arquivo convertido em texto para ir dentro do pedido, cerca de 33% maior) passa pelo contexto do
> modelo. Pelo motor, o arquivo nunca passa pelo modelo e a resposta é uma linha só.
> Se `${CLAUDE_SKILL_DIR}` aparecer sem ser trocado por um caminho (Codex), use a pasta onde está este SKILL.md.

Antes de enviar, leia `${CLAUDE_SKILL_DIR}/../whatsapp-enviar-texto/REFERENCIA.md`: credenciais,
erros e o 413.

## Comando

```
pwsh -NoProfile -File "${CLAUDE_SKILL_DIR}/../whatsapp-enviar-texto/scripts/wa-send.ps1" -To "<NUMERO_COM_DDD>" -Audio "<caminho/fala.mp3>"
```

`-Audio` aceita caminho local ou URL https (mp3, ogg...). A conversão para base64 é feita dentro do
script: nunca carregue o áudio para o contexto. O áudio chega como mensagem de voz, não como arquivo
anexado. Áudio de TTS: gere e salve o arquivo antes, depois passe o caminho.

## Parâmetros

- `-To`: número em qualquer formato ou JID (o identificador do contato ou do grupo no WhatsApp:
  `...@s.whatsapp.net` para contato, `...@g.us` para grupo).
- `-Instance`: de qual número sai (sem ele vale `EVOLUTION_INSTANCE`).
- `-DryRun`: mostra destino e tamanho, sem enviar.

## Antes de enviar

- **Efeito externo real. Confirme destinatário e conteúdo antes de enviar**, com o usuário (o
  áudio certo). Exceção: envio para o seu próprio número ou `-DryRun`.
- Só troque de `-Instance` se o usuário pedir.
- Saída esperada: `OK [instância] -> <jid> | áudio (... KB, chega como mensagem de voz) | id=...`. Em `ERRO:`,
  leia o motivo na REFERENCIA.
